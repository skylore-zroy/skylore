'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),os=require('node:os'),path=require('node:path')
const {randomUUID}=require('node:crypto')
const {setTimeout:sleep}=require('node:timers/promises')
const {promisify}=require('node:util')
const run=promisify(require('node:child_process').execFile)
const wake=require('../../../src/l0/project-wake')
const cli=path.resolve(__dirname,'../../../l0/cli.mjs')
const desktop=import('../../../src/l0/dsh-wake.mjs')
function rig(t){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'wake-dsh-'))
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}))
  const thread='session-'+randomUUID(),pid=randomUUID(),tid=randomUUID()
  const source=['SKYLORE_CONVERSATION_ID',thread]
  const task={caller:{ref:wake.ref(pid,thread,'dsh')},taskId:tid,planRev:1,phase:'executing',steps:[]}
  const project={projectId:pid,workerEpoch:1,projectRev:2,state:'ready',tasks:[task]}
  const received=[]
  const agent={id:thread,status:'running',session:{header:{id:thread}},followup:m=>received.push(m)}
  const ctx={agents:{get:id=>id===thread?agent:undefined,withoutInitiator:fn=>fn()},sessions:{flush:async s=>s===agent.session},
    sessionController:{resolveAgent:async id=>id===thread?{agent}:{error:{code:'session/not-found'}}},
    workspaceRegistry:{archivedSessionIds:[]}}
  return {home,pid,tid,thread,source,task,project,received,ctx,agent}
}
test('DSH 自动使用原发起标识，兼容旧版注入和实例授权的指纹',t=>{
  const {home,pid,thread,task,source}=rig(t)
  assert.deepEqual(wake.origin({DSH_SESSION_ID:thread,CODEX_THREAD_ID:randomUUID()}),source)
  assert.deepEqual(wake.origin({SKYLORE_CONVERSATION_ID:thread}),source)
  assert.equal(wake.providerOf(['SKYLORE_CONVERSATION_ID',randomUUID()]),undefined)
  assert.equal(wake.origin({DSH_SESSION_ID:'session-invalid'}),undefined)
  assert.throws(()=>wake.register(home,pid,task,['SKYLORE_CONVERSATION_ID','session-'+randomUUID()]),{code:'WRONG_CONVERSATION'})
  assert.throws(()=>new wake.Monitor(home,async()=>task,undefined,'dsh'),{code:'INVALID_TARGET'})
})
test('DSH 异常和决策发到下一步，交付等下一轮，重启去重且不影响 Codex',async t=>{
  const {home,pid,tid,thread,task,source,project,ctx,received,agent}=rig(t)
  const {notify}=await desktop
  const routes=[]
  for(const name of ['steer','followup'])agent[name]=m=>{routes.push(name);received.push(m)}
  wake.register(home,pid,task,source)
  const scan=()=>new wake.Monitor(home,async()=>task,(_home,id,text,kinds)=>notify(ctx,id,text,new AbortController().signal,kinds),'dsh').scan([project])
  task.steps=[{state:'reconciling',incidentId:randomUUID()}]
  const codex=new wake.Monitor(home,async()=>task,async()=>{received.push('wrong provider')})
  await codex.scan([project])
  await Promise.all([scan(),scan()])
  await scan()
  assert.equal(received.length,1)
  assert.equal(received[0].source.kind,'schedule')
  assert.ok(received[0].content[0].text.includes(pid+' '+tid))
  assert.ok(!received[0].content[0].text.includes(thread))
  assert.equal(wake.report(home,pid,tid).provider,'dsh')
  assert.equal(wake.report(home,pid,tid).latest[0].state,'queued')
  task.steps=[];task.pendingDecision=true
  ctx.sessions.flush=async()=>false
  await scan()
  task.phase='delivery_ready';task.result='秘密原文'
  ctx.sessions.flush=async()=>{throw Error('uncertain')}
  await scan();await scan()
  assert.deepEqual(wake.report(home,pid,tid).latest.map(r=>[r.kind,r.state]),
    [['critical','queued'],['decision','queued_warning'],['completed','unknown']])
  assert.equal(received.length,3)
  assert.deepEqual(routes,['steer','steer','followup'])
  assert.ok(!JSON.stringify(received).includes('秘密原文'))
})
test('DSH 同批异常与决策只插入一次，插入结果未知时不另发或重试',async t=>{
  const {home,pid,tid,source,task,project,ctx,agent,received}=rig(t)
  const {notify}=await desktop
  agent.steer=message=>{received.push(message);throw Error('admission uncertain')}
  task.pendingDecision=true
  task.steps=[{state:'failed',incidentId:randomUUID()}]
  wake.register(home,pid,task,source)
  const scan=()=>new wake.Monitor(home,async()=>task,(_,id,text,kinds)=>
    notify(ctx,id,text,new AbortController().signal,kinds),'dsh').scan([project])
  await scan();await scan()
  assert.equal(received.length,1)
  assert.match(received[0].content[0].text,/重大异常待核查、需要 Project 决策/)
  assert.deepEqual(wake.report(home,pid,tid).latest.map(r=>r.state),['unknown','unknown'])
})
test('DSH 旧客户端缺少 steer 时保留一次普通投递，文本无法提升优先级',async t=>{
  const {ctx,agent,thread,received}=rig(t)
  const {notify}=await desktop
  const signal=new AbortController().signal
  assert.equal(await notify(ctx,thread,'notice',signal,['critical']),'queued')
  agent.steer=()=>{throw Error('unexpected steer')}
  assert.equal(await notify(ctx,thread,'重大异常待核查',signal,['completed']),'queued')
  assert.equal(received.length,2)
})
test('DSH 离线期间已恢复的事件、归档、已删除、错会话不投递',async t=>{
  const {home,pid,thread,task,source,project,ctx,received}=rig(t)
  const {notify}=await desktop
  wake.register(home,pid,task,source)
  await new wake.Monitor(home,async()=>task,async()=>received.push('stale'),'dsh').scan([project])
  const send=()=>notify(ctx,thread,'test',new AbortController().signal)
  ctx.workspaceRegistry.archivedSessionIds=[thread]
  assert.equal(await send(),'unavailable')
  ctx.workspaceRegistry.archivedSessionIds=[]
  ctx.sessionController.resolveAgent=async()=>({error:{code:'session/not-found'}})
  assert.equal(await send(),'unavailable')
  ctx.sessionController.resolveAgent=async()=>({agent:{id:'wrong'}})
  assert.equal(await send(),'unavailable')
  assert.deepEqual(received,[])
})
test('DSH 暂停期间的待核查异常不通知，恢复时若已处理也不补发',async t=>{
  const {home,pid,tid,project,task,source}=rig(t)
  const sent=[]
  Object.assign(task,{paused:true,phase:'waiting_decision',steps:[
    {state:'reconciling',incidentId:randomUUID(),allowedActions:['attempt.reconcile']}]})
  wake.register(home,pid,task,source)
  const scan=()=>new wake.Monitor(home,async()=>task,async(_,id,body)=>{sent.push(body);return 'queued'},'dsh').scan([project])
  await scan();await scan()
  assert.equal(sent.length,0)
  assert.equal(wake.report(home,pid,tid).latest.length,0)
  Object.assign(task,{paused:false,phase:'executing',steps:[]})
  await scan();assert.equal(sent.length,0)
  task.phase='delivery_ready';task.result='done'
  await scan();await scan()
  assert.equal(sent.length,1)
  assert.deepEqual(wake.report(home,pid,tid).latest.map(e=>e.kind),['completed'])
})
test('DSH 真实 CLI 与本地事件订阅在隔离项目完成 lead、mine 和一次性回执',async t=>{
  const {ctx,thread,received}=rig(t)
  const {listen}=await desktop
  const dir=fs.mkdtempSync('/private/tmp/sky-dsh-')
  const home=path.join(dir,'h'),root=path.join(dir,'demo')
  fs.mkdirSync(root)
  const env={...process.env,DSH_SESSION_ID:thread}
  delete env.SKYLORE_CONVERSATION_ID
  const call=async(...args)=>{
    const r=await run(process.execPath,[cli,'--home',home,'--fixture','--headless',...args],{env,timeout:39000})
    return JSON.parse(r.stdout).data
  }
  t.after(async()=>{try{await call('quit')}finally{fs.rmSync(dir,{recursive:true,force:true})}})
  const {projectId:pid}=await call('open',root)
  const release=listen(ctx,{home,fixture:true})
  try{
    const {taskId:tid}=await call('lead',pid,JSON.stringify({goal:'隔离测试 DSH 事件唤醒',plan:'使用测试连接验证原会话回执'}))
    assert.ok(JSON.stringify(await call('mine',pid)).includes(tid))
    let receipt
    for(let i=0;i<70;i++){
      receipt=await call('wake-status',pid,tid)
      if(receipt.latest?.some(r=>r.state==='queued'))break
      await sleep(180)
    }
    assert.equal(receipt.provider,'dsh')
    assert.equal(receipt.latest?.[0]?.kind,'completed')
    assert.equal(receipt.latest?.[0]?.state,'queued')
    await call('wake-bind',pid,tid)
    await sleep(400)
    assert.equal(received.length,1)
    assert.equal(JSON.stringify(await call('read',pid,tid)).includes(thread),false)
  }finally{release()}
})
