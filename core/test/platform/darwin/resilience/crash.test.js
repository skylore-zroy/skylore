'use strict'
const {test}=require('node:test'),assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),net=require('node:net')
const {execFileSync}=require('node:child_process')
const {randomUUID}=require('node:crypto')
const {isolated,until,gone,core,timeout}=require('../../common/fixture.cjs')
const {endpoint,encode,receive,exclusively}=require('../../../../src/l0/local')
const {Store}=require('../../../../src/store')
const {digest}=require('../../../../src/v2/common')
const darwin={skip:process.platform!=='darwin',timeout}
const json=file=>JSON.parse(fs.readFileSync(file,'utf8'))
function log(home){
  const file=path.join(home,'calls.jsonl')
  return fs.existsSync(file)?fs.readFileSync(file,'utf8').trim().split('\n').map(s=>JSON.parse(s)):[]
}
function owned(pid,module){
  assert.ok(Number.isSafeInteger(pid)&&pid>1&&pid!==process.pid)
  const argv=execFileSync('/bin/ps',['-ww','-p',String(pid),'-o','command='],
    {encoding:'utf8',env:{LC_ALL:'en_US.UTF-8'}})
  assert.ok(argv.includes(path.join(core,module)),'unexpected process image')
}
async function crash(r,p){
  const live=await r.call('status')
  const record=endpoint(r.home)
  assert.ok(live.fixture&&record.fixture&&!live.dock&&live.pid===record.pid&&live.instanceId===record.instanceId)
  assert.ok(path.dirname(record.socket)===r.home)
  let pid=live.pid
  if(p){
    const row=live.projects.find(x=>x.projectId===p.projectId)
    assert.ok(row.root===r.root&&row.workerEpoch===p.workerEpoch&&row.pid===p.pid)
    assert.equal(json(path.join(r.root,'.skylore','worker-owner.json')).pid,row.pid)
    pid=row.pid
  }
  owned(pid,p?'src/l0/worker-guard.js':'src/l0/daemon.js')
  process.kill(pid,'SIGKILL')
  await until(()=>gone(pid),'faulted process exit')
  if(p)await until(async()=>(await r.call('status')).projects.some(x=>x.projectId===p.projectId&&x.state==='crashed'),'worker loss')
}
async function checkFence(home,old){
  const {socket,secret,instanceId}=endpoint(home)
  const requestId=randomUUID()
  const reply=await new Promise((resolve,reject)=>{
    const client=net.createConnection(socket)
    client.once('error',reject)
    client.setTimeout(4000,()=>client.destroy(Error('stale generation check timed out')))
    receive(client,packet=>{client.end();resolve(packet)})
    client.once('connect',()=>client.write(encode({v:1,type:'request',requestId,instanceId,auth:secret,
      commandId:'old-generation',op:'project.stop',projectId:old.projectId,workerEpoch:old.workerEpoch})))
  })
  assert.equal(reply.requestId,requestId)
  assert.equal(reply.error,'STALE_WORKER')
}
async function barrier(r,p,phase){
  const file=path.join(r.home,'barrier.json')
  await until(()=>fs.existsSync(file),phase)
  const hit=json(file)
  assert.equal(hit.name,phase)
  assert.equal(hit.pid,p.pid)
  return hit
}
for(const phase of ['accepted','claimed','received','work-committed']){
  test('real fixture worker crash at '+phase+' preserves delivery identity over two restarts',darwin,async t=>{
    const r=isolated(t,{probe:phase}),{call,root,home}=r
    const p=await call('open',root),pid=p.projectId
    const peer=phase==='received'&&await call('open',r.folder('独立 项目 乙'))
    const session=await call('sessions',pid,p.managerId)
    const work=phase==='work-committed'
    const submit=call('--id','fault-case',work?'task':'ask',pid,work?'执行离线任务验证接续':'核对离线样例')
      .then(data=>({data}),e=>({error:e.code,committed:e.committed}))
    const hit=await barrier(r,p,phase)
    const before=log(home)
    if(work){
      const s=Store.read(path.join(root,'.skylore')).boards[0].evidence.find(row=>row.evidenceId===hit.evidenceId)
      assert.equal(digest(s.body),hit.resultHash)
      assert.equal(s.attemptId,hit.attemptId)
    }
    await crash(r,p)
    if(peer){
      const fresh=await call('--id','fault-case','ask',peer.projectId,'乙项目不受甲的故障影响')
      assert.notEqual(fresh.taskId,hit.taskId)
      assert.equal((await call('wait',peer.projectId,fresh.taskId)).phase,'answered')
      assert.equal((await call('status')).projects.find(x=>x.projectId===peer.projectId).pid,peer.pid)
    }
    const submitted=await submit
    if(phase==='accepted')assert.deepEqual(submitted,{error:'DELIVERY_UNKNOWN',committed:'unknown'})
    else assert.equal(submitted.data.taskId,hit.taskId)
    const read=()=>call('read',pid,hit.taskId)
    let epoch=p.workerEpoch
    for(let n=0;n<2;n++){
      const active=await call('restart',pid)
      assert.ok(active.workerEpoch>epoch)
      epoch=active.workerEpoch
      await checkFence(home,p)
      assert.equal((await call('sessions',pid,p.managerId)).currentSessionId,session.currentSessionId)
      const found=await call('receipt',pid,'fault-case')
      assert.equal(found.taskId,hit.taskId)
      assert.equal(found.committed,true)
      const task=phase==='received'?await read():await call('wait',pid,hit.taskId)
      const a=task.attempts[0]
      if(phase==='received'){
        assert.equal(task.attempts.length,1)
        assert.equal(a.attemptId,hit.attemptId)
        assert.ok(a.dispatchAt)
        assert.equal(a.status,'unknown')
        assert.equal(a.deliveryState,'unknown')
        assert.equal(task.steps[0].state,'reconciling')
        assert.ok(active.needsReconcile>0)
        assert.ok(json(path.join(home,'runtime-index.json')).locks.some(x=>x.id===hit.attemptId))
      }else if(work){
        assert.equal(task.phase,'delivery_ready')
        const w=task.steps.find(s=>s.stepId===hit.stepId)
        assert.equal(w.attemptId,hit.attemptId)
        assert.equal(w.resultHash,hit.resultHash)
        assert.equal(w.state,'succeeded')
        assert.equal(task.reviews.length,1)
        assert.equal(task.attempts.length,7)
        assert.ok(task.attempts.some(a=>a.workerEpoch>p.workerEpoch))
      }else{
        assert.equal(task.phase,'answered')
        assert.equal(task.attempts.length,phase==='claimed'?2:1)
        if(phase==='claimed'){
          const retry=task.attempts[1]
          assert.equal(a.deliveryState,'not_sent')
          assert.equal(a.attemptId,hit.attemptId)
          assert.equal(retry.retryOf,a.attemptId)
          assert.equal(retry.deliveryId,hit.deliveryId)
          assert.notEqual(retry.attemptId,a.attemptId)
        }
      }
      const b=Store.read(path.join(root,'.skylore')).boards[0]
      assert.equal(b.commands.filter(c=>c.id==='fault-case').length,1)
      assert.equal(b.tasks.length,1)
      if(work){
        const evidence=b.evidence.find(row=>row.evidenceId===hit.evidenceId)
        assert.equal(evidence.attemptId,hit.attemptId)
        assert.equal(digest(evidence.body),hit.resultHash)
      }
    }
    await r.quit()
    const after=log(home)
    assert.equal(before.length,work?3:phase==='received'?1:0)
    assert.equal(after.length,work?7:1)
    assert.equal(new Set(after.map(c=>c.stepId)).size,after.length)
    assert.deepEqual(after.slice(0,before.length),before)
    t.diagnostic(phase+' / fixture calls '+before.length+' -> '+after.length+' / 1 command / 2 restarts')
  })
}

test('early ACP exit after initialize preserves the unresolved attempt and its original session',darwin,async t=>{
  const {root,call,home}=isolated(t,{probe:'child-exit'})
  const p=await call('open',root)
  const session=await call('sessions',p.projectId,p.managerId)
  const {taskId}=await call('--id','lost-acp','ask',p.projectId,'不重发客户端已接收的输入')
  const read=()=>call('read',p.projectId,taskId)
  await until(async()=>(await read()).steps[0]?.state==='reconciling','unconfirmed ACP result')
  const child=Number(fs.readFileSync(path.join(home,'child.pid'),'utf8'))
  assert.ok(gone(child))
  assert.equal((await call('status')).projects[0].pid,p.pid)
  const first=await read()
  assert.equal(first.attempts.length,1)
  const [a]=first.attempts
  assert.ok(a.dispatchAt)
  assert.equal(a.status,'unknown')
  assert.equal(a.deliveryState,'unknown')
  assert.equal(a.sessionId,session.currentSessionId)
  await call('restart',p.projectId)
  assert.deepEqual((await read()).attempts,first.attempts)
  assert.equal(log(home).filter(x=>x.taskId===taskId&&x.kind==='answer').length,1)
})

test('controller death disconnects its worker, reaps an unresponsive ACP client and preserves uncertainty',darwin,async t=>{
  const r=isolated(t,{probe:'child'}),{call,home,root}=r
  const p=await call('open',root),s=await call('status')
  const {taskId}=await call('--id','offline-acp','ask',p.projectId,'断线后不得重投')
  const file=path.join(home,'child.pid')
  const child=await until(()=>fs.existsSync(file)&&Number(fs.readFileSync(file,'utf8')),'ACP child')
  owned(child,'test/l0/worker/stubborn.cjs')
  const started=Date.now()
  await crash(r)
  await until(()=>gone(child)&&gone(p.pid),'controller descendants',8000)
  assert.ok(Date.now()-started<10000,'child lived until the fixture safety timeout')
  for(const lock of [path.join(home,'controller.lock'),path.join(root,'.skylore','worker.lock')])exclusively(lock)()
  const next=await call('start')
  assert.notEqual(next.instanceId,s.instanceId)
  const restored=next.projects.find(x=>x.projectId===p.projectId)
  assert.ok(restored.workerEpoch>p.workerEpoch)
  assert.equal((await call('receipt',p.projectId,'offline-acp')).taskId,taskId)
  const row=await call('read',p.projectId,taskId)
  assert.equal(row.attempts.length,1)
  assert.equal(row.steps[0].state,'reconciling')
  assert.equal(log(home).length,1)
  await r.quit()
  t.diagnostic('daemon SIGKILL -> worker IPC disconnect -> ACP exit, both locks reacquired, no redispatch')
})
