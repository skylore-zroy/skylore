'use strict'
// This public-CLI test also runs unchanged against the 6d5d788 archive.
const {test}=require('node:test'),assert=require('node:assert/strict')
const fs=require('node:fs'),os=require('node:os'),path=require('node:path')
const {createHash,randomUUID}=require('node:crypto')
const exec=require('node:util').promisify(require('node:child_process').execFile)
const cli=path.resolve(__dirname,'../../../l0/cli.mjs')
function fields(row,names){
  for(const key of names.split(' '))assert.ok(Object.hasOwn(row,key),'missing '+key)
}
function rig(t){
  const dir=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'skylore-os01-read-')))
  const home=path.join(dir,'独立 运行目录'),root=path.join(dir,'中文 项目')
  fs.mkdirSync(root,{mode:0o700})
  const env={...process.env,HOME:dir,CODEX_HOME:dir,SKYLORE_HOME:home}
  for(const key of ['SKYLORE_CONVERSATION_ID','CLAUDE_CODE_SESSION_ID','CODEX_THREAD_ID'])delete env[key]
  async function as(session,...args){
    const argv=[cli,'--home',home,'--fixture','--headless',...args]
    let stdout
    try{({stdout}=await exec(process.execPath,argv,{cwd:dir,timeout:45000,env:{...env,...session}}))}
    catch(e){if(!e.stdout)throw e;stdout=e.stdout}
    const result=JSON.parse(stdout)
    if(!result.ok)throw Object.assign(Error(result.error),{code:result.error})
    return result.data
  }
  const call=(...args)=>as({},...args)
  t.after(async()=>{
    const stop=await call('quit')
    assert.ok(stop.state==='offline'||stop.released)
    fs.rmSync(dir,{recursive:true,force:true})
  })
  return {root,call,as}
}
test('T01 reads preserve event cursors, project identity, receipts, task and session bindings',async t=>{
  const {root,call}=rig(t)
  assert.deepEqual(await call('status'),{state:'offline',projects:[]})
  const start=await call('start')
  fields(start,'instanceId pid ownerPid dock fixture state asOf cursor stale projects')
  assert.equal(start.dock,false)
  assert.equal(start.fixture,true)
  assert.equal(start.cursor.instanceId,start.instanceId)
  assert.ok(Number.isSafeInteger(start.cursor.seq))
  const hello=await call('rpc','hello','{}')
  fields(hello,'protocolRev buildHash state cursor capabilities quitGeneration')
  assert.equal(hello.protocolRev,1)
  const p=await call('open',root),pid=p.projectId
  fields(p,'projectId workerEpoch projectRev scopeRev viewId root managerId name state asOf stale members tasks attempts queued paused inFlight needsReconcile pendingDecision approvals l2 blockedRoutes')
  assert.equal(p.root,fs.realpathSync.native(root))
  for(const member of p.members)fields(member,'id name role provider bindingRev position')
  const events=await call('rpc','events.subscribe',JSON.stringify({cursor:start.cursor}))
  assert.equal(events.cursor.instanceId,start.instanceId)
  assert.ok(events.cursor.seq>start.cursor.seq)
  assert.equal(events.projects[0].projectId,pid)
  const before=await call('sessions',pid,p.managerId)
  fields(before,'memberId currentSessionId routeRev bindingRev sessionIds sessions references providers')
  const active=before.sessions.find(s=>s.current)
  fields(active,'sessionId name providerId contextMode createdAt current')
  assert.equal(active.sessionId,before.currentSessionId)
  const id='os01-read-command'
  assert.deepEqual(await call('receipt',pid,id),{commandId:id,committed:'unknown'})
  const sent=await call('--id',id,'task',pid,'离线验证读取字段')
  fields(sent,'commandId committed projectId taskId memberId inboxId state planRev sourceMessageId bindingRev')
  assert.equal(sent.committed,true)
  const row=(await call('status')).projects[0]
  fields(row.tasks.find(x=>x.taskId===sent.taskId),'taskId phase paused planRev l2')
  for(const a of row.attempts)fields(a,'taskId stepId attemptId memberId recipientId messageId deliveryId sessionId routeRev state lastProgressAt')
  const receipt=await call('receipt',pid,id)
  assert.deepEqual(receipt.receipt,sent)
  assert.equal(receipt.taskId,sent.taskId)
  await call('wait',pid,sent.taskId)
  const task=await call('read',pid,sent.taskId)
  fields(task,'taskId phase paused planRev pendingDecision steps attempts l2 decisions notices rulings transfers staffing reviews result')
  assert.equal(task.phase,'delivery_ready')
  assert.ok(task.attempts.length&&task.steps.length)
  for(const step of task.steps)fields(step,'stepId kind state expected allowedActions memberId sessionId routeRev')
  for(const attempt of task.attempts)fields(attempt,'attemptId stepId memberId sessionId routeRev status deliveryId deliveryState workerEpoch')
  fields(await call('inbox',pid,sent.taskId),'taskId letters total decisions notices rulings transfers staffing reviews')
  const restored=await call('restart',pid)
  assert.ok(restored.workerEpoch>p.workerEpoch)
  assert.equal((await call('sessions',pid,p.managerId)).currentSessionId,before.currentSessionId)
  assert.deepEqual((await call('read',pid,sent.taskId)).attempts,task.attempts)
  assert.deepEqual(await call('receipt',pid,id),receipt)
})

test('T01 progress.read uses the v2 task.command envelope and filters by taskId, excluding questions',async t=>{
  const {root,call,as}=rig(t)
  const {projectId,viewId}=await call('open',root)
  const progress=(payload,overrides={})=>{
    const commandId=randomUUID()
    const msg={v:2,type:'command',op:'progress.read',commandId,projectId,viewId,payload,...overrides}
    return call('--no-start','--id',commandId,'rpc','task.command',JSON.stringify(msg),projectId)
  }
  await assert.rejects(call('rpc','progress.read','{}',projectId),{code:'UNSUPPORTED_OPERATION'})
  await assert.rejects(progress({},{commandId:randomUUID()}),{code:'WRONG_VIEW'})
  await assert.rejects(progress({},{viewId:randomUUID()}),{code:'WRONG_VIEW'})
  const question=await call('ask',projectId,'当前进展如何？')
  const plain=await call('task',projectId,'完成普通任务')
  const lead=await as({SKYLORE_CONVERSATION_ID:'甲'},'lead',projectId,JSON.stringify({goal:'完成正式任务'}))
  await call('wait',projectId,plain.taskId)
  const done=await call('wait',projectId,lead.taskId)
  const summary=(await call('status')).projects[0].tasks
  assert.equal(summary.find(x=>x.taskId===lead.taskId).displayNo,'T02')
  for(const x of [question,plain]){
    const row=summary.find(item=>item.taskId===x.taskId)
    assert.ok(!Object.hasOwn(row,'caller')&&!Object.hasOwn(row,'displayNo'))
  }
  const all=await progress({})
  assert.ok(Number.isFinite(Date.parse(all.asOf)))
  assert.deepEqual(all.items.map(i=>i.taskId),[plain.taskId,lead.taskId])
  const filtered=await progress({taskId:lead.taskId})
  assert.deepEqual(filtered.items,[all.items[1]])
  const item=filtered.items[0]
  fields(item,'taskId title phase planRev updatedAt steps')
  assert.equal(item.title,'完成正式任务')
  assert.equal(item.phase,done.phase)
  assert.equal(item.planRev,done.planRev)
  assert.ok(Number.isFinite(Date.parse(item.updatedAt)))
  assert.ok(!Object.hasOwn(item,'displayNo'))
  assert.ok(item.steps.length>0)
  assert.deepEqual(item.steps.map(s=>s.stepId),done.steps.map(s=>s.stepId))
  for(const step of item.steps){
    fields(step,'stepId ownerId title state reason next updatedAt')
    assert.ok(Number.isFinite(Date.parse(step.updatedAt)))
    assert.equal(step.state,'succeeded')
    assert.equal(step.reason,'succeeded')
    assert.equal(step.next,'已完成')
  }
  await assert.rejects(progress({taskId:question.taskId}),{code:'NOT_FOUND'})
  await assert.rejects(progress({taskId:'T02'}),{code:'NOT_FOUND'})
})

test('T01 mine and l2.mine scope caller tasks by project and conversation and retain formal displayNo',async t=>{
  const {root,call,as}=rig(t)
  const {projectId:pid}=await call('open',root)
  const otherRoot=path.join(path.dirname(root),'第二项目')
  fs.mkdirSync(otherRoot,{mode:0o700})
  const {projectId:other}=await call('open',otherRoot)
  const a={SKYLORE_CONVERSATION_ID:'甲',CLAUDE_CODE_SESSION_ID:'乙',CODEX_THREAD_ID:'丙'}
  const b={CLAUDE_CODE_SESSION_ID:'乙',CODEX_THREAD_ID:'丙'}
  const lead=(session,project,goal)=>as(session,'lead',project,JSON.stringify({goal}))
  const first=await lead(a,pid,'执行甲的任务')
  const second=await lead(b,pid,'执行乙的任务')
  const unbound=await lead({},pid,'执行无会话任务')
  const elsewhere=await lead(a,other,'执行另一项目任务')
  const ref=(name,id,project=pid)=>createHash('sha256').update(JSON.stringify([name,project,id])).digest('hex')
  for(const job of [first,second,unbound])await call('wait',pid,job.taskId)
  await call('wait',other,elsewhere.taskId)
  const status=await call('status')
  const row=(project,job)=>status.projects.find(p=>p.projectId===project).tasks.find(x=>x.taskId===job.taskId)
  for(const [session,project,job,no,hash,title] of [
    [a,pid,first,'T01',ref('SKYLORE_CONVERSATION_ID','甲'),'执行甲的任务'],
    [b,pid,second,'T02',ref('CLAUDE_CODE_SESSION_ID','乙'),'执行乙的任务'],
    [a,other,elsewhere,'T01',ref('SKYLORE_CONVERSATION_ID','甲',other),'执行另一项目任务']
  ]){
    const summary=row(project,job)
    assert.equal(summary.caller.ref,hash)
    assert.equal(summary.displayNo,no)
    const mine=await as(session,'mine',project)
    assert.equal(mine.total,1)
    assert.equal(mine.tasks.length,1)
    const task=mine.tasks[0]
    fields(task,'taskId displayNo phase paused title')
    assert.equal(task.taskId,job.taskId)
    assert.equal(task.displayNo,no)
    assert.equal(task.title,title)
    assert.equal(task.phase,summary.phase)
    assert.equal(task.paused,summary.paused)
    assert.deepEqual(await call('rpc','l2.mine',JSON.stringify({ref:hash}),project),mine)
  }
  assert.equal(row(pid,unbound).caller.ref,null)
  assert.equal(row(pid,unbound).displayNo,'T03')
  assert.deepEqual(await call('mine',pid),{state:'task_id_required',tasks:[]})
  assert.deepEqual(await as({CODEX_THREAD_ID:'甲'},'mine',pid),{total:0,tasks:[]})
  const wrongProject=JSON.stringify({ref:row(pid,first).caller.ref})
  assert.deepEqual(await call('rpc','l2.mine',wrongProject,other),{total:0,tasks:[]})
  await assert.rejects(call('rpc','l2.mine','{"ref":null}',pid),{code:'INVALID_INPUT'})
  const read=await call('read',pid,unbound.taskId)
  assert.equal(read.taskId,unbound.taskId)
  assert.equal(read.caller.ref,null)
  assert.ok(!Object.hasOwn(read,'displayNo'))
})
