'use strict'
const test=require('node:test')
const {create,assert,gate,job,standard,fixture}=require('../../helper.cjs')
const {capacity,advise,hint}=require('../../../src/v2/capacity')
const {binding,digest}=require('../../../src/v2/common')
const {blockers}=require('../../../src/v2/scheduler')
const {resources}=require('../../../src/v2/resources')
const {policy}=require('../../../src/l0/host-recovery')
const {initialize}=require('../../../src/l0/state-sessions')
const {addRoom}=require('../../../src/core')
const {extras}=require('../../../src/v2/instances')

function team(db){
  const p=db.projects[0]
  p.l0=p.l2=true
  for(const m of p.members)initialize(p,m)
  const review=p.members.find(m=>m.id===p.reviewerId)
  // A historical route must never be counted as spare capacity.
  review.sessions.push({roomId:'old',sessionId:'old',providerId:review.provider})
  const room=addRoom(p,'Review 2',review.id)
  review.sessions.push({sessionId:room.id,roomId:room.id,instanceOf:review.currentSessionId,
    providerId:review.provider,instanceNumber:2,contextMode:'fresh',createdAt:room.createdAt})
  return review
}
test('两个小项同时交给同一 Review 的不同会话，逆序完成后提交号和证据仍独立',async t=>{
  const jobs=[job('信箱'),job('重试','戊样本')]
  const first=gate(),second=gate(),runs=[]
  t.after(()=>{first.resolve();second.resolve()})
  const h=create(t,async j=>{
    const {s,m}=j
    if(s.kind==='review'){
      runs.push([m.id,m.currentSessionId,s.submissionId,s.l2Review.keys[0]])
      await (runs.length===1?first:second).promise
      return {text:'通过 '+s.l2Review.keys[0],meta:{submissionId:s.submissionId,verdict:'pass'}}
    }
    if(s.kind==='delivery'&&s.l2Review.stage==='final')return {text:'完成',meta:{action:'finish'}}
    return standard(j,jobs)
  },{},team)
  await h.submit('开发两个独立功能')
  await h.until(()=>runs.length===2)
  const {p,b}=h.ctx(),m=p.members.find(x=>x.id===p.reviewerId)
  assert.deepEqual(runs.map(x=>x[0]),[m.id,m.id])
  assert.deepEqual(runs.map(x=>x[1]),[m.currentSessionId,extras(m)[0].sessionId])
  assert.equal(new Set(runs.map(x=>x[2])).size,2)
  assert.equal(b.steps.filter(s=>s.kind==='review'&&s.state==='running').length,2)
  second.resolve()
  await h.until(()=>h.ctx().b.tasks[0].submissions.some(sub=>sub.submissionId===runs[1][2]&&sub.verdict==='pass'))
  first.resolve()
  const v=await h.idle()
  assert.deepEqual(h.errors,[])
  assert.equal(v.tasks[0].phase,'delivery_ready')
  assert.equal(runs.length,2)
  assert.equal(v.tasks[0].submissions.filter(s=>s.verdict==='pass').length,2)
  for(const s of h.ctx().b.steps.filter(s=>s.kind==='review')){
    const evidence=h.ctx().b.evidence.find(x=>x.evidenceId===s.evidenceId)
    assert.equal(evidence.body,'通过 '+s.l2Review.keys[0])
  }
})
test('空闲实例只接独立步骤，不能绕开原会话、文件和环境占用',()=>{
  const db=fixture('start-v1'),m=team(db),p=db.projects[0],profile=db.connections.find(q=>q.id===m.provider)
  const b={projectId:p.id,tasks:[{taskId:'T',l2:true}],steps:[]}
  Object.assign(db,{boards:[b],legacyLeases:[]})
  const empty={writes:[],environments:[]}
  const s={ownerId:m.id,kind:'review',bindingRev:binding(p,m),resources:empty,taskId:'T'}
  const locked={...s,state:'running',keys:resources(p,m,profile,{resources:{writes:['src'],environments:['sim']}})}
  b.steps.push(locked)
  const why=x=>blockers({p,b,db},{...s,...x},db.connections).map(r=>r.code)
  assert.deepEqual(why({}),[])
  for(const x of [{retryOf:'a'},{continuation:{}},{l2Mail:{}},{feedback:'修改'}])assert.ok(why(x).includes('binding_busy'))
  assert.ok(why({resources:{...empty,writes:['src/file']}}).includes('write_scope'))
  assert.ok(why({resources:{...empty,environments:['sim']}}).includes('environment_busy'))
  b.steps.push({...locked,keys:resources(p,m,profile,{...s,instanceSessionId:extras(m)[0].sessionId})})
  assert.ok(why({}).includes('binding_busy'))
})
test('Claude 实例持有独立的持久会话 ID，后续只续接自己的会话',()=>{
  const db=fixture('start-v1'),m=team(db),p=db.projects[0],profile={kind:'claude'}
  const b={attempts:[],inbox:[{inboxId:'req'}],l0Worker:{instanceId:'host'}}
  const t={l2:true,l0Grant:{workerEpoch:1},inboxId:'req',roster:[{id:m.id,sessionId:m.currentSessionId,profileHash:digest(profile)}]}
  const api=policy({instanceId:'host',workerEpoch:1})
  function claim(instanceSessionId){
    const a={}
    api.claimed({p,b},{instanceSessionId},a,t,m,profile)
    b.attempts.push({...a,status:'succeeded'})
    return a
  }
  const id=extras(m)[0].sessionId
  assert.equal(claim(id).resumeClaude,false)
  assert.equal(claim().resumeClaude,false)
  const a=claim(id)
  assert.equal(a.resumeClaude,true)
  assert.equal(a.claudeSessionId,id)
  assert.equal(a.instanceNumber,2)
  assert.equal(a.sessionId,a.roomId)
  assert.equal(claim().claudeSessionId,m.currentSessionId)
})
test('Delivery 只报告持续的岗位排队，忽略重试、暂停、依赖和冲突，增员后重新计时',()=>{
  const now=Date.now(),at=n=>new Date(now-n*1000).toISOString()
  const m={id:'review',name:'审核',currentSessionId:'one',sessions:[]},p={members:[m]}
  const b={steps:[],attempts:[],trace:[],tasks:[{taskId:'t',l2:true}]}
  function wait(id,sec,end,codes=['binding_busy']){
    const row={stepId:id,taskId:'t',stepRev:1,planRev:1}
    b.steps.push({...row,ownerId:'review',kind:'review',state:end?'succeeded':'queued',waitSignature:'yes',stepRev:end?5:1})
    b.trace.push({...row,kind:'queue.wait',at:at(sec),reasons:[{codes}]})
    if(end)b.trace.push({...row,kind:'queue.release',at:at(end)})
  }
  wait('a',299)
  assert.deepEqual(capacity(p,b,now),[])
  assert.equal(capacity(p,b,now+1000).length,1)
  for(const code of ['resource_busy','write_scope','environment_busy','capacity','reconciling','mailbox_wait'])
    wait(code,501,null,['binding_busy',code])
  wait('retry',450)
  b.steps.at(-1).retryOf='old'
  wait('dependency',530)
  b.steps.at(-1).state='waiting_dependency'
  wait('stale',1599,1000)
  wait('other',229,110)
  assert.deepEqual(advise(p,b,now),[])
  wait('b',230,110)
  const advice=advise(p,b,now)
  assert.equal(advice[0].delays,2)
  assert.match(hint(advice),/审核.*299秒/)
  b.attempts.push({dispatchAt:at(1),capacityAdvice:advice})
  assert.equal(hint(advise(p,b,now)),'')
  b.tasks[0].paused=true
  assert.deepEqual(capacity(p,b,now),[])
  b.tasks[0].paused=false
  assert.deepEqual(capacity(p,b,now,now-120000),[])
  m.sessions.push({instanceOf:'one',createdAt:at(1)})
  assert.deepEqual(capacity(p,b,now),[])
})
