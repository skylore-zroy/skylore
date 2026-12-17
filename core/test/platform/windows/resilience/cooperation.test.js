'use strict'
// Scheduling conflict, session permission inheritance and completed-result
// reuse checks for OS-06. Uses the production Host, scheduler, Store and packet
// builder with real temporary files and only a synthetic final transport.
const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),os=require('node:os'),path=require('node:path')
const {randomUUID}=require('node:crypto')
const {Store}=require('../../../../src/store')
const {Host}=require('../../../../src/v2/host')
const {board,digest}=require('../../../../src/v2/common')
const {createAdapter,inputs}=require('../../../../src/v2/adapter')
const {history}=require('../../../../src/l2/mail')
const {connectionGuide}=require('../../../../src/core')
const {until,timeout}=require('./support.cjs')
const job=(key,to,writes,environments=[])=>({key,to,writes,environments,mode:'work',dependsOn:[],
  task:'验证 '+key,acceptance:'核对 '+key+' 的离线结果'})
const item=job('整理','丁样本',['成果 甲.txt'])
const modes=['native','onRequest','readOnly','full','autoReview','native']

function scenario(t,jobs,respond,{adapter=false}={}){
  const base=process.platform==='win32'?os.tmpdir():'/private/tmp'
  const root=fs.realpathSync.native(fs.mkdtempSync(path.join(base,'skylore-os06w-coop-共享 工程-')))
  const dir=path.join(root,'.skylore'),seed=structuredClone(require('../../../fixtures/start-v1.json'))
  const p=seed.projects[0],projectId=p.id
  p.root=root;p.l2=true
  const member={...p.members.at(-1),id:randomUUID(),boundRoomId:randomUUID(),name:'己样本'}
  p.members.push(member)
  p.rooms.push({...p.rooms.at(-1),id:member.boundRoomId,privateTo:member.id,name:'独立样本'})
  const links=new Map()
  if(adapter){
    Object.assign(seed.connections[0],{kind:'codex',id:'codex',exe:process.execPath})
    p.codexAccess='onRequest'
    for(const [i,m] of p.members.entries()){
      m.provider='codex'
      if(i!==1)m.access=modes[i] // planner inherits the project default
      const room=p.rooms.find(r=>r.id===m.boundRoomId)
      room.codexThread={id:randomUUID(),cwd:root}
      links.set(m.id,room.codexThread)
    }
  }
  fs.mkdirSync(dir,{mode:0o700})
  fs.writeFileSync(path.join(dir,'team-v1.json'),JSON.stringify(seed),{mode:0o600})
  const store=new Store(dir),errors=[],runs=[],prompts=[]
  const view={viewId:randomUUID(),workspace:root,projectId,valid:()=>true}
  async function execute(j,api){
    try{
      const {s}=j
      const fallback=()=>({text:'离线完成 '+(s.key||s.kind),meta:{
        brief:{acceptance:['验收离线结果'],domains:['离线'],designConfirmation:'none'},
        plan:{jobs},delivery:s.l2Review?.stage==='repair'?{action:'rework',affected:s.l2Review.keys}:
          s.l2Review?.stage==='final'?{action:'finish'}:{action:'submit',artifactSha256:'a'.repeat(64)},
        review:{submissionId:s.submissionId,verdict:'pass'}
      }[s.kind]||{}})
      const answer=async(messages,request)=>{
        const data=JSON.parse(messages[1].content)
        runs.push({kind:s.kind,key:s.key,stepId:s.stepId,attemptId:j.a.attemptId,member:j.m.name,data})
        return await respond(j,data,request,messages[0].content)||fallback()
      }
      if(!adapter){
        api.dispatch('offline');api.activity()
        return await answer(inputs(j))
      }
      const run=createAdapter({dir,folderOpen:x=>x===root,confirm:async(kind,text)=>{
        prompts.push({kind,text})
        return text.endsWith('允许一次')
      },call:async(profile,request)=>{
        assert.equal(profile.kind,'codex')
        assert.equal(request.cwd,root)
        assert.equal(request.access,modes[p.members.findIndex(m=>m.id===j.m.id)])
        assert.equal(request.nativeOptions.access,request.access)
        assert.deepEqual(request.nativeOptions.link,links.get(j.m.id))
        assert.equal(request.nativeOptions.approve,request.approve)
        request.nativeOptions.beforeTurn()
        api.activity()
        const {text,meta}=await answer(request.messages,request)
        return meta&&Object.keys(meta).length?text+'\n\x60\x60\x60skylore\n'+JSON.stringify(meta)+'\n\x60\x60\x60':text
      }})
      return await run(j,api)
    }catch(e){errors.push(e);throw e}
  }
  const host=new Host(store,{profiles:db=>db.connections,trusted:id=>id===projectId,
    accountScope:async()=>'offline',changed(){},error:e=>errors.push(e),confirm:async()=>true,execute})
  t.after(()=>{host.close();fs.rmSync(root,{recursive:true,force:true})})
  const snap=()=>host.project(projectId,view)
  async function start(){
    const m=snap().members.find(m=>m.id===p.leaderId)
    return host.request({v:2,type:'command',projectId,viewId:view.viewId,commandId:randomUUID(),op:'inbox.submit',
      payload:{intent:'new_task',startIntent:'explicit_action',memberId:m.id,bindingRev:m.bindingRev,text:'执行专项隔离测试'}},view)
  }
  async function wait(condition){
    return until(()=>{
      if(errors.length)throw errors[0]
      const v=snap()
      if(condition(v))return v
      if(!host.scheduler.active.size&&!host.scheduler.busy&&v.tasks.length)
        assert.fail('unexpected idle states '+v.steps.map(s=>[s.key||s.kind,s.state,s.blockedReason].join('/')).join(','))
    },'scheduler state')
  }
  const done=()=>wait(v=>v.tasks[0]?.phase==='delivery_ready'&&!host.scheduler.active.size&&!host.scheduler.busy)
  return {start,wait,done,runs,prompts,root,links,ctx:()=>board(store.load(),projectId,false)}
}

test('scheduler serializes a shared file while a disjoint writer runs concurrently',{timeout},async t=>{
  const jobs=[job('甲','丁样本',['共享 结果 甲.txt']),
    job('乙','戊样本',['共享 结果 甲.txt']),
    job('丙','己样本',['独立 结果 丙.txt'])]
  const gate=Promise.withResolvers(),entered=[],active=new Set()
  let peak=0
  const h=scenario(t,jobs,async({s})=>{
    if(s.kind!=='work')return
    if(s.key!=='丙')assert.ok(!active.has('甲')&&!active.has('乙'))
    entered.push(s.key);active.add(s.key);peak=Math.max(peak,active.size)
    try{
      await gate.promise
      fs.appendFileSync(path.join(h.root,s.resources.writes[0]),s.key,{mode:0o600})
    }finally{active.delete(s.key)}
  })
  try{
    await h.start()
    const snapshot=await h.wait(()=>active.size===2)
    assert.ok(active.has('丙'))
    const queued=snapshot.steps.find(s=>s.kind==='work'&&!active.has(s.key))
    assert.equal(queued.state,'queued')
    assert.ok(queued.blockers.some(b=>b.code==='write_scope'))
    assert.equal(entered.length,2)
  }finally{gate.resolve()}
  await h.done()
  assert.equal(peak,2)
  assert.deepEqual([...entered].sort(),['丙','乙','甲'].sort())
  const read=name=>fs.readFileSync(path.join(h.root,name),'utf8')
  assert.equal(read('独立 结果 丙.txt'),'丙')
  assert.equal(read('共享 结果 甲.txt'),entered.filter(k=>k!=='丙').join(''))
  t.diagnostic('file / peak=2, one conflict queued, each writer entered once under Chinese space paths')
})

test('session permissions inherit project defaults and member overrides with no new tool or approval limits',{timeout},async t=>{
  const messages=[]
  const h=scenario(t,[item],async({s,m},data,request,system)=>{
    assert.ok(system.includes(connectionGuide(request.access)))
    assert.ok(system.includes('沿用连接权限'))
    assert.ok(system.includes('岗位、对话模式和阶段不改变权限'))
    if(s.kind==='work'){
      assert.equal(request.access,'full')
      assert.equal(typeof request.nativeOptions.onTool,'function')
      request.nativeOptions.onTool('离线工具回执')
      assert.equal(await request.approve({kind:'离线工具',detail:'拒绝一次'}),false)
      assert.equal(await request.approve({kind:'离线工具',detail:'允许一次'}),true)
      return {text:'发送咨询',meta:{mail:{to:'戊样本',text:'计时单位？'}}}
    }
    if(s.l2Mail){
      const letter=data.required.letter
      messages.push([letter.kind,m.name,letter.text])
      assert.deepEqual(data.records,[])
      return {text:letter.kind==='consult'?'毫秒':'已记录'}
    }
  },{adapter:true})
  const {taskId}=await h.start()
  await h.done()
  assert.deepEqual(messages,[['consult','戊样本','计时单位？'],['reply','丁样本','毫秒']])
  assert.deepEqual(h.prompts.map(x=>x.kind),['tool','tool'])
  const ctx=h.ctx(),members=ctx.p.members
  const planner=members.find(m=>m.template==='planner')
  assert.equal(Object.hasOwn(planner,'access'),false)
  assert.equal(ctx.p.codexAccess,'onRequest')
  assert.equal(planner.provider,'codex')
  assert.equal(members.find(m=>m.name==='丁样本').access,'full')
  assert.equal(members.find(m=>m.name==='丙样本').access,'readOnly')
  assert.equal(members.find(m=>m.name==='戊样本').access,'autoReview')
  const letters=history(ctx,ctx.b.tasks.find(t=>t.taskId===taskId))
  assert.deepEqual(letters.map(x=>x.kind),['consult','reply'])
  assert.ok(letters.every(x=>x.readAt))
  assert.equal(h.runs.filter(x=>x.kind==='l2Worker').length,2)
  for(const m of ctx.p.members)assert.deepEqual(ctx.p.rooms.find(r=>r.id===m.boundRoomId).codexThread,h.links.get(m.id))
  t.diagnostic('project default onRequest inherited; member full/readOnly/autoReview retained; thread, tools and per-request approval unchanged')
})

test('a scoped revision consumes the prior verified result without repeating an independent step',{timeout},async t=>{
  let returned=false
  const h=scenario(t,[item,job('另项','戊样本',['成果 乙.txt'])],async({s},data)=>{
    if(s.kind==='review'&&s.l2Review.keys.includes(item.key)&&!returned){
      returned=true
      return {text:'只补边界验证',meta:{submissionId:s.submissionId,verdict:'revise',affected:[item.key]}}
    }
    if(s.kind!=='work')return
    if(s.key==='另项')return {text:'独立成果'}
    if(!s.continuation)return {text:'初版成果保留'}
    assert.equal(data.required.continuation.completedResult,'初版成果保留')
    assert.match(data.feedback,/只补边界验证/)
    return {text:'保留初版，已补边界验证'}
  })
  await h.start()
  const v=await h.done()
  const [first,next]=h.runs.filter(r=>r.key===item.key)
  assert.equal(h.runs.filter(r=>r.key==='另项').length,1)
  assert.equal(h.runs.filter(r=>r.key===item.key).length,2)
  assert.equal(next.stepId,first.stepId)
  assert.notEqual(first.attemptId,next.attemptId)
  const prior=next.data.required.continuation
  const evidence=h.ctx().b.evidence.find(e=>e.evidenceId===prior.resultEvidenceId)
  assert.equal(evidence.attemptId,first.attemptId)
  assert.equal(evidence.sha256,digest(prior.completedResult))
  assert.equal(evidence.body,prior.completedResult)
  assert.deepEqual(v.tasks[0].submissions.map(s=>s.verdict).sort(),['pass','pass','revise'])
  t.diagnostic('review revise reused completedResult on the same step; independent step ran once')
})
