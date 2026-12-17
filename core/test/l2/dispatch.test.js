'use strict'
const test=require('node:test')
const {create,assert,job,standard,ctl,gate,delay}=require('../helper.cjs')
const {Approvals}=require('../../src/l0/host-approval')
const {inputs}=require('../../src/v2/adapter')
const {board}=require('../../src/v2/common')
const dispatch=require('../../src/l2/dispatch')
const service=require('../../src/l2/service')
const mail=require('../../src/l2/mail')
const staff=require('../../src/l2/staff')
const seed=db=>{db.projects[0].l2=true;db.connections[0].kind='codex'}
const item=(key,name='丁样本')=>({...job(key,name),writes:[key],environments:[]})
const checked=(_,a)=>({attemptId:a.attemptId,effects:'cleared',terminated:true,evidence:'已核验本地测试进程停止',outcome:'failed'})
function base(j,jobs){
  const s=j.s
  if(s.kind==='review')return {text:'已审查',meta:{submissionId:s.submissionId,verdict:'pass'}}
  if(s.l2Review?.stage==='final')return {text:'完成',meta:{action:'finish'}}
  if(s.kind==='coordinate'){
    const {issueId,issueRev,stepId,attemptId,planRev}=j.materials.required.issue
    return {text:'原成员接续',meta:{action:'repair',issueId,issueRev,stepId,attemptId,planRev}}
  }
  return standard(j,jobs)
}
test('T04/T07: notify before the impact check completes, keep conflicts isolated and never silently substitute',async t=>{
  const approvals=new Approvals(()=>{})
  t.after(()=>approvals.close())
  let first=true,observed=[]
  const h=create(t,j=>{
    if(j.s.key==='F1'&&first){
      first=false
      return {text:'已发现断点落后',meta:{issue:{reason:'需复核断点',remaining:'只补测试'}}}
    }
    if(j.s.kind==='l2Delivery'){
      const payload=JSON.parse(inputs(j)[1].content)
      observed.push(payload.required.letter)
      assert.deepEqual(payload.records||[],[])
      return {text:'请核对上次操作，其他成员继续工作',meta:{action:'observe'}}
    }
    return base(j,j.t.displayNo==='T01'?[item('F1')]:[
      {...item('F2'),alternates:['戊样本']},item('B2','戊样本')])
  },{verify:checked,verifyIssue:approvals.verifyIssue},seed)
  await h.submit('独立合成集成任务甲')
  await h.until(()=>approvals.list().length===1&&observed.length>0)
  assert.ok(observed[0].text.includes('断点'))
  assert.equal(h.calls.includes('coordinate'),false)
  await approvals.respond({challengeId:approvals.list()[0].challengeId,approve:false})
  await h.idle()
  await h.submit('独立合成开发任务乙')
  const busy=await h.idle()
  const step=k=>busy.steps.find(s=>s.key===k)
  assert.equal(step('F1').state,'reconciling')
  assert.equal(step('F2').state,'queued')
  assert.equal(step('F1').ownerId,step('F2').ownerId)
  assert.equal(step('B2').state,'succeeded')
  assert.equal(h.calls.includes('F2'),false)
  for(let i=0;i<4;i++){h.host.scheduler.kick();await delay(1)}
  assert.equal(observed.filter(x=>x.related.key==='F1').length,1)
  assert.equal(observed.filter(x=>x.related.key==='F2').length,1)
  await h.send('attempt.reconcile',ctl(step('F1')))
  const end=await h.idle()
  assert.deepEqual(end.tasks.map(x=>x.phase),['delivery_ready','delivery_ready'])
  assert.equal(h.calls.filter(k=>k==='B2').length,1)
  assert.equal(h.calls.filter(k=>k==='F1').length,2)
})
test('a consultation wakes the named teammate, one reply returns and no third turn is generated',async t=>{
  const h=create(t,j=>{
    if(j.s.key==='A')return {text:'已提交',meta:{mail:{to:'戊样本',text:'接口字段的单位是什么？'}}}
    if(j.s.l2Mail){
      const data=JSON.parse(inputs(j)[1].content)
      assert.deepEqual(data.records,[])
      assert.deepEqual(data.notes,[])
      assert.equal(data.received,undefined)
      assert.equal(data.roster,undefined)
      const msg=data.required.letter
      if(msg.kind==='consult'){assert.equal(j.m.name,'戊样本');return {text:'毫秒'}}
      assert.equal(msg.kind,'reply');assert.equal(j.m.name,'丁样本');assert.equal(msg.text,'毫秒')
      return {text:'已记录'}
    }
    return base(j,[item('A')])
  },{},seed)
  await h.submit('字段一致性检查')
  await h.idle()
  const ctx=h.ctx(),task=ctx.b.tasks[0]
  const letters=mail.history(ctx,task)
  assert.deepEqual(letters.map(x=>x.kind),['consult','reply'])
  assert.ok(letters.every(x=>x.readAt))
  assert.equal(h.calls.filter(x=>x==='l2Worker').length,2)
  assert.equal(task.phase,'delivery_ready')
})
for(const action of ['approve','reject','observe','user-reject'])test('10-minute Project deadline, decision '+action,async t=>{
  const original=Date.now
  let clock=original()
  Date.now=()=>clock
  t.after(()=>{Date.now=original})
  const h=create(t,standard,{execute:async(j,api)=>{
    if(j.s.kind==='work')throw Error('offline simulation')
    api.dispatch()
    if(j.s.l2Mail?.type==='decision')return {text:'原会话仍无法恢复，申请增援',meta:{staff:{name:'验证工程师',role:'测试',reason:'缺少验证人',askedAt:1}}}
    if(j.s.l2Mail?.type==='staff')return {text:'Project 授权意见',meta:{action}}
    return base(j,[item('A')])
  }},seed)
  await h.submit('恢复后仍无法连接')
  await h.idle()
  const req=()=>{const ctx=h.ctx();return staff.history(ctx,ctx.b.tasks[0])[0]}
  assert.equal(req().askedAt,clock)
  assert.equal(req().dueAt,clock+600000)
  clock+=599999
  h.host.scheduler.kick();await h.idle()
  assert.equal(req().status,'pending')
  assert.equal(h.ctx().b.steps.filter(x=>x.kind==='l2Project').length,1)
  if(action==='user-reject'){
    const r=req()
    h.store.change(db=>{
      const ctx=board(db,h.pid)
      staff.decide(ctx,ctx.b.tasks[0],{id:r.id,approve:false},'user')
    })
  }
  clock++
  for(let i=0;i<3;i++){h.host.scheduler.kick();await h.idle()}
  assert.equal(h.ctx().b.steps.filter(x=>x.kind==='l2Project').length,action==='user-reject'?1:2)
  assert.equal(req().status,action==='approve'?'approved':action==='observe'?'pending':'rejected')
  assert.equal(!!req().authorization,action==='approve')
  assert.equal(h.ctx().b.attempts.filter(a=>h.ctx().b.steps.some(s=>s.key==='A'&&a.stepId===s.stepId)).length,2)
  assert.equal(h.ctx().b.tasks[0].transfers?.length||0,0)
})

for(const mode of ['escalated','second-failure','user-reply'])test('Project ruling resumes the original step once: '+mode,async t=>{
  let attempts=0,plans=0,requests=0
  const h=create(t,standard,{execute:async(j,api)=>{
    if(j.s.kind==='plan')plans++
    if(j.s.kind==='work'&&++attempts<=(mode==='escalated'?1:2))throw Error('offline simulation')
    api.dispatch()
    const result=base(j,[item('A')])
    if(j.s.kind==='coordinate'){
      const q=j.materials.required.issue
      if(!q.userRuling&&mode==='escalated')result.meta.action='escalate'
      if(q.userRuling)assert.equal(q.userRuling.text,'保留代码，原工程师接续测试')
    }
    if(j.s.l2Mail?.type==='decision'){
      requests++
      return {text:'是否继续测试？',meta:mode==='user-reply'?{staff:{name:'测试',role:'验证',reason:'缺口'}}:{}}
    }
    return result
  }},seed)
  await h.submit('请示后只接续测试')
  await h.idle()
  const ctx=h.ctx(),task=ctx.b.tasks[0]
  const [r]=service.inspect(ctx,task).rulings
  assert.equal(r?.question,'是否继续测试？')
  assert.equal(requests,1)
  const payload={taskId:task.taskId,id:r.id,text:'保留代码，原工程师接续测试'}
  const answer=()=>h.store.change(db=>{
    const current=board(db,h.pid)
    return require('../../src/l2/ruling').answer(current,current.b.tasks[0],payload)
  })
  assert.equal(answer().stepId,r.stepId)
  assert.throws(answer,/STALE_REVISION/)
  h.host.scheduler.kick()
  await h.idle()
  const end=h.ctx(),original=end.b.tasks[0]
  assert.equal(original.phase,'delivery_ready')
  assert.equal(end.b.steps.filter(s=>s.key==='A').length,1)
  assert.equal(attempts,mode==='escalated'?2:3)
  assert.equal(plans,1)
  assert.equal(service.inspect(end,original).rulings.length,0)
  if(mode==='user-reply')assert.ok(end.b.l2Staff[0].userAnsweredAt)
})
