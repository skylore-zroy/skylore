'use strict'
const {join,resolve}=require('node:path')
const fs=require('node:fs')
const {randomUUID}=require('node:crypto')
const assert=require('node:assert/strict')
const {spawn,execFile}=require('node:child_process')
const {promisify}=require('node:util')
const {once}=require('node:events')
const {setTimeout:delay}=require('node:timers/promises')
const base=process.cwd()
const home=join(base,'runtime')
assert.match(base,/^\/private\/tmp\/skylore-api02-[a-zA-Z0-9]{6}$/)
assert.equal(process.env.HOME,base)
assert.equal(process.env.SKYLORE_HOME,home)
assert.equal(fs.readdirSync(base).length,0)
const {overflow,scenario}=require('./seed.cjs')
const cli=resolve(__dirname,'../../l0/cli.mjs')
const daemon=resolve(__dirname,'../../src/l0/daemon.js')
const call=promisify(execFile)
function folder(name){const dir=join(base,name);fs.mkdirSync(dir,{mode:0o700});return dir}
async function invoke(env,...args){
  let raw
  try {
    raw=(await call(process.execPath,[cli,'--fixture','--no-start','--home',home,...args],
      {env:{...process.env,...env},timeout:38000,maxBuffer:2**21})).stdout
  }catch(e){if(!e.stdout)throw e;raw=e.stdout}
  const r=JSON.parse(raw)
  if(!r.ok)throw Object.assign(Error(r.error),{code:r.error})
  return r.data
}
const run=(...args)=>invoke({},...args)
const rpc=(op,x={},pid)=>run('rpc',op,JSON.stringify(x),...(pid?[pid]:[]))
const status=()=>rpc('status.read')
const project=(s,id)=>s.projects.find(p=>p.projectId===id)
const progress=(p,x={},cid=randomUUID())=>run('--id',cid,'rpc','task.command',JSON.stringify({
  v:2,type:'command',op:'progress.read',commandId:cid,projectId:p.projectId,viewId:p.viewId,payload:x
}),p.projectId)
const read=(p,taskId)=>rpc('task.read',{taskId},p.projectId)
const letters=(p,taskId,offset=0)=>rpc('l2.read',{taskId,offset},p.projectId)
const keys=r=>Object.keys(r).sort().join(',')
const checkError=async(promise,code)=>assert.rejects(promise,{code})
const log=(name,value)=>console.log(name,JSON.stringify(value))
async function until(check){
  for(let i=0;i<95;i++){
    const result=await check()
    if(result)return result
    await delay(70)
  }
  throw Error('Timed out waiting for fixture')
}
async function verify(){
  const large=folder('overflow'),review=folder('review')
  const lost=folder('outage')
  const bulk=overflow(large),revised=await scenario(review),outage=await scenario(lost,true)
  const child=spawn(process.execPath,[daemon,'--fixture'],{stdio:['ignore','ignore','inherit']})
  const exited=once(child,'exit')
  try{
    await until(async()=>{assert.equal(child.exitCode,null);return (await run('status')).state==='ready'})
    const empty=await status()
    const watch=rpc('events.subscribe',{cursor:empty.cursor})
    const p=await run('open',large)
    const watched=await watch
    assert.ok(watched.cursor.seq>empty.cursor.seq)
    assert.ok(Array.isArray(watched.projects)&&!watched.events)
    assert.equal(p.projectId,bulk.projectId)
    const q=await run('open',review)
    assert.equal(q.projectId,revised.projectId)
    const r=await run('open',lost)
    assert.equal(r.projectId,outage.projectId)
    const idle=await status()
    const before=Date.now()
    const timeoutSnapshot=await rpc('events.subscribe',{cursor:idle.cursor})
    assert.deepEqual(timeoutSnapshot.cursor,idle.cursor)
    assert.ok(Date.now()-before>=14500)
    log('idle subscribe',{sameCursor:true,waitedAtLeast14500ms:true})
    await verifyReads(p,q,bulk,revised)
    await verifyOutage(r,outage.taskId)
    await verifyScope()
    await run('stop',r.projectId)
    await checkError(read(r,outage.taskId),'PROJECT_OFFLINE')
    assert.equal(project(await status(),r.projectId).state,'closed')
    log('closed',{read:'PROJECT_OFFLINE',state:'closed'})
  }finally{
    if(child.exitCode===null) child.kill('SIGTERM')
    const kill=setTimeout(()=>child.kill('SIGKILL'),10000)
    try{const [code]=await exited;assert.equal(code,0)}finally{clearTimeout(kill)}
  }
  assert.equal((await run('status')).state,'offline')
  console.log('PASS isolated fixture stopped')
}
function storeDigest(p){
  assert.ok(p.root.startsWith(base+'/'))
  const hash=require('node:crypto').createHash('sha256')
  for(const file of ['team-v2.json','team-v2.json.journal'])hash.update(fs.readFileSync(join(p.root,'.skylore',file)))
  return hash.digest('hex')
}
async function verifyReads(p,q,bulk,revised){
  const initial=await status()
  const saved=storeDigest(p),savedQ=storeDigest(q)
  const summary=project(initial,p.projectId)
  assert.equal(initial.fixture,true)
  assert.equal(summary.tasks.length,60)
  assert.deepEqual(summary.tasks.map(t=>t.taskId),bulk.ids.slice(-60))
  assert.equal(summary.tasks[0].displayNo,'T03')
  assert.equal(summary.tasks.at(-1).displayNo,'T62')
  assert.equal(project(initial,q.projectId).tasks[0].displayNo,'T01')
  assert.equal((await rpc('status.read',{projectId:p.projectId})).projects.length,3)
  const old=bulk.ids[0],first=await read(p,old)
  assert.ok(!('displayNo' in first)&&first.steps.some(s=>s.state==='queued'))
  const after=await status()
  assert.ok(after.cursor.seq>initial.cursor.seq)
  assert.equal(project(after,p.projectId).projectRev,summary.projectRev)
  const delta=after.cursor.seq-initial.cursor.seq
  const notified=await rpc('events.subscribe',{cursor:initial.cursor})
  assert.deepEqual(notified.cursor,after.cursor)
  assert.equal(notified.projects.length,3)
  assert.ok(!('events' in notified))
  log('status+events',{projects:initial.projects.length,summary:summary.tasks.length,range:'T03..T62',
    changedSeqOnTaskRead:delta,changedRev:false,fullSnapshot:true})
  await checkError(rpc('progress.read',{},p.projectId),'UNSUPPORTED_OPERATION')
  await checkError(progress({...p,viewId:randomUUID()}),'WRONG_VIEW')
  const all=await progress(p)
  assert.deepEqual(all.items.map(t=>t.taskId),bulk.ids)
  assert.equal((await progress(p,{limit:1,offset:1})).items.length,62)
  const narrow=await progress(p,{taskId:old})
  assert.equal(narrow.items.length,1)
  const item=narrow.items[0]
  assert.equal(item.taskId,old)
  assert.ok(!('displayNo' in item))
  assert.ok(item.steps.every(s=>first.steps.some(x=>x.stepId===s.stepId)))
  await checkError(progress(q,{taskId:old}),'NOT_FOUND')
  await checkError(read(q,old),'NOT_FOUND')
  await checkError(letters(q,old),'NOT_FOUND')
  log('progress',{direct:'UNSUPPORTED_OPERATION',wrongView:'WRONG_VIEW',items:all.items.length,selected:narrow.items.length,
    earlyPhase:item.phase,
    earlyQueued:item.steps.filter(s=>s.state==='queued').length,item:keys(item),step:keys(item.steps[0]),crossProject:'NOT_FOUND'})
  const mine=await invoke({CODEX_THREAD_ID:'demo-a'},'mine',p.projectId)
  assert.equal(mine.total,62)
  assert.equal(mine.tasks.length,60)
  assert.deepEqual(mine.tasks.map(t=>t.taskId),bulk.ids.slice(-60))
  assert.equal((await invoke({SKYLORE_CONVERSATION_ID:'demo-a'},'mine',p.projectId)).total,0)
  await checkError(rpc('l2.mine',{ref:'not-a-hash'},p.projectId),'INVALID_INPUT')
  log('mine',{sameCallerTotal:mine.total,returned:mine.tasks.length,fields:keys(mine.tasks[0]),otherEnvironmentName:0})
  const pages=[]
  for(const offset of [0,12,24,25])pages.push(await letters(p,old,offset))
  assert.deepEqual(pages.map(v=>v.letters.length),[12,12,1,0])
  const rows=pages.flatMap(v=>v.letters)
  assert.equal(new Set(rows.map(l=>l.id)).size,25)
  assert.ok(rows.every(l=>l.taskId===old&&l.readAt===null&&l.from==='user'&&
    first.steps.some(s=>s.stepId===l.stepId&&s.kind==='l2Project')&&Number.isFinite(l.createdAt)))
  assert.equal(pages[0].total,25)
  assert.equal(pages[0].notices.length,60)
  assert.ok(!pages[0].notices.some(n=>n.id==='note-0'))
  assert.deepEqual(pages[0].notices,pages[2].notices)
  assert.deepEqual((await run('inbox',p.projectId,old)).letters,pages[0].letters)
  await checkError(letters(p,old,-1),'INVALID_OFFSET')
  await checkError(rpc('l2.read',{taskId:old,limit:1},p.projectId),'INVALID_INPUT')
  assert.deepEqual((await letters(p,old)).letters,pages[0].letters)
  log('mail',{total:rows.length,pages:pages.map(v=>v.letters.length),unread:rows.filter(l=>l.readAt===null).length,
    notices:pages[0].notices.length,letter:keys(rows[0]),invalidOffset:'INVALID_OFFSET',limit:'INVALID_INPUT'})
  const task=await read(q,revised.taskId)
  const inbox=await letters(q,revised.taskId)
  const work=task.steps.filter(s=>s.kind==='work')
  const attempts=task.attempts.filter(a=>a.stepId===work[0].stepId)
  assert.deepEqual(task.reviews.map(r=>r.verdict),['revise','pass'])
  assert.ok(task.reviews.every(r=>keys(r)==='planRev,submissionId,verdict'))
  assert.equal(task.phase,'delivery_ready')
  assert.equal(work.length,1)
  assert.equal(attempts.length,2)
  assert.notEqual(attempts[0].attemptId,attempts[1].attemptId)
  assert.ok(task.steps.every(s=>!('dependsOn' in s)&&!('submissionId' in s)))
  assert.ok(task.steps.some(s=>s.kind==='summary'&&s.source==='handoff'&&!s.memberId))
  assert.ok(!task.attempts.some(a=>a.memberId===q.managerId))
  assert.deepEqual(inbox.reviews,task.reviews)
  assert.deepEqual(inbox.letters.map(l=>l.kind),['consult','reply'])
  assert.ok(inbox.letters.every(l=>l.readAt&&task.steps.some(s=>s.stepId===l.stepId&&s.memberId===l.to)
    &&!l.sourceStepId&&!l.replyTo))
  assert.ok(task.result)
  log('review',{phase:task.phase,taskFields:keys(task),step:keys(work[0]),attempt:keys(attempts[0]),
    review:keys(task.reviews[0]),verdicts:task.reviews.map(r=>r.verdict),sameStepAttempts:attempts.length,
    retryOf:attempts[1].retryOf??null,letters:inbox.letters.map(l=>l.kind),localAttemptsVisible:false})
  const reviewProgress=await progress(q)
  const reviewMine=await invoke({CODEX_THREAD_ID:'demo-a'},'mine',q.projectId)
  assert.deepEqual(reviewMine.tasks.map(t=>t.taskId),[revised.taskId])
  const capture=require('./capture.cjs')({initial,notified,q,progress:reviewProgress,task,inbox,mine:reviewMine})
  assert.doesNotMatch(capture,/sessionId|viewId|workerEpoch|caller":|resultHash|bindingRev|allowedActions|projectRequests|\/private\/|[a-f0-9]{64}/)
  fs.writeFileSync(join(base,'reads.json'),capture,{flag:'wx',mode:0o600})
  const final=await status()
  assert.equal(storeDigest(p),saved)
  assert.equal(storeDigest(q),savedQ)
  assert.equal(project(final,p.projectId).projectRev,summary.projectRev)
  assert.equal(project(final,q.projectId).projectRev,project(initial,q.projectId).projectRev)
  log('read-only',{checkpointAndJournal:'unchanged',projectRevs:'unchanged',mailAcknowledgedByReads:0})
}
async function verifyOutage(p,taskId){
  const t=await read(p,taskId)
  const a=t.attempts.find(x=>x.reason==='FIXTURE_LOST')
  assert.equal(a.status,'unknown')
  assert.equal(a.deliveryState,'unknown')
  const s=t.steps.find(x=>x.stepId===a.stepId)
  assert.equal(s.state,'reconciling')
  const state=(await progress(p,{taskId})).items[0].steps.find(x=>x.stepId===s.stepId)
  assert.equal(state.reason,'reconciling')
  assert.ok(t.notices.some(n=>n.stepId===s.stepId&&n.operation==='alert'))
  const row=project(await status(),p.projectId)
  assert.ok(row.attempts.some(x=>x.attemptId===a.attemptId&&x.state==='unknown'))
  log('outage',{project:row.state,step:s.state,attempt:a.status,reason:a.reason,next:state.next,
    notices:t.notices.map(n=>n.operation),result:!!t.result})
}
async function verifyScope(){
  const p=await run('open',folder('scope'))
  const pid=p.projectId
  const lead=(env,goal)=>invoke(env,'lead',pid,JSON.stringify({goal,plan:'按离线夹具生成和验证看板数据'}))
  const codex={CODEX_THREAD_ID:'demo-a'}
  const shared={SKYLORE_CONVERSATION_ID:'demo-b'}
  const a=await lead(codex,'执行离线检查甲')
  const active=await until(async()=>{
    const item=project(await status(),pid)
    return item.attempts.some(x=>x.taskId===a.taskId&&x.state==='started')&&item
  })
  const b=await lead(shared,'执行离线检查乙')
  const question=await run('ask',pid,'请解释样例')
  const noCaller=await run('task',pid,'执行离线检查丙')
  const mine=env=>invoke(env,'mine',pid)
  assert.deepEqual((await mine(codex)).tasks.map(t=>t.taskId),[a.taskId])
  assert.deepEqual((await mine(shared)).tasks.map(t=>t.taskId),[b.taskId])
  assert.deepEqual((await mine({...shared,...codex})).tasks.map(t=>t.taskId),[b.taskId])
  assert.equal((await mine({})).state,'task_id_required')
  assert.equal((await mine({DSH_SESSION_ID:'demo-b'})).state,'task_id_required')
  const s=project(await status(),pid)
  const listed=await progress(p)
  assert.equal(s.tasks.length,4)
  assert.deepEqual(s.tasks.map(t=>t.displayNo??null),['T01','T02',null,null])
  assert.deepEqual(listed.items.map(t=>t.taskId),[a.taskId,b.taskId,noCaller.taskId])
  assert.ok(!('displayNo' in await read(p,noCaller.taskId)))
  await checkError(progress(p,{taskId:question.taskId}),'NOT_FOUND')
  await checkError(letters(p,question.taskId),'L2_NOT_ENABLED')
  log('scope',{summary:s.tasks.length,formalTasks:listed.items.length,numbers:s.tasks.map(t=>t.displayNo??null),
    codexEnv:1,explicitConversation:1,noRef:'task_id_required',dshSessionOnly:'task_id_required',
    active:keys(active.attempts[0]),questionProgress:'NOT_FOUND',questionMail:'L2_NOT_ENABLED'})
  await until(async()=>project(await status(),pid).tasks.every(t=>['delivery_ready','answered'].includes(t.phase)))
}
verify().catch(e=>{console.error(e);process.exitCode=1})
