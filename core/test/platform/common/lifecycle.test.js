'use strict'
const {test}=require('node:test'),assert=require('node:assert/strict')
const {isolated,until,timeout}=require('./fixture.cjs')

test('cold CLI race converges on one controller and worker, duplicate commands commit once',{timeout},async t=>{
  const {call,root,quit}=isolated(t)
  assert.equal((await call('status')).state,'offline')
  const starts=await Promise.all(Array.from({length:4},()=>call('start')))
  assert.ok(starts.every(s=>s.fixture&&!s.dock&&s.state==='ready'&&s.pid===starts[0].pid&&
    s.instanceId===starts[0].instanceId))
  const projects=await Promise.all(Array.from({length:3},()=>call('open',root)))
  const [first]=projects,pid=first.projectId
  assert.ok(projects.every(p=>p.root===root&&p.projectId===pid&&p.pid===first.pid&&p.workerEpoch===first.workerEpoch))
  const command=['--id','same-request','task',pid,'只交付一次']
  const receipts=await Promise.all([call(...command),call(...command),call(...command)])
  const taskId=receipts[0].taskId
  for(const r of receipts)assert.deepEqual(r,receipts[0])
  const done=await call('wait',pid,taskId)
  assert.equal(done.phase,'delivery_ready')
  assert.equal(done.reviews.length,1)
  assert.equal(done.attempts.length,7)
  assert.ok(done.attempts.every(a=>a.status==='succeeded'&&a.deliveryState==='acknowledged'))
  assert.equal(new Set(done.attempts.map(a=>a.stepId)).size,7)
  const s=await call('status')
  assert.equal(s.projects.length,1)
  assert.deepEqual(s.projects[0].tasks.map(t=>t.taskId),[taskId])
  assert.equal(s.instanceId,starts[0].instanceId)
  await quit()
  t.diagnostic('4 starts / 3 opens / 3 submissions -> 1 owner / 1 worker / 1 task / 7 attempts')
})

test('project-scoped receipts and task reads remain isolated across worker restart',{timeout},async t=>{
  const {root,folder,call}=isolated(t)
  const [a,b]=await Promise.all([call('open',root),call('open',folder('中文 项目 & 乙'))])
  assert.notEqual(a.projectId,b.projectId)
  assert.notEqual(a.pid,b.pid)
  const id='shared-command'
  const submit=(p,text)=>call('--id',id,'ask',p.projectId,text)
  const [x,y]=await Promise.all([submit(a,'甲的合成问题'),submit(b,'乙的合成问题')])
  assert.notEqual(x.taskId,y.taskId)
  const read=(p,r)=>call('read',p.projectId,r.taskId)
  for(const [p,r,foreign] of [[a,x,y],[b,y,x]]){
    await assert.rejects(read(p,foreign),{code:'NOT_FOUND'})
    assert.equal((await call('receipt',p.projectId,id)).taskId,r.taskId)
    await until(async()=>(await read(p,r)).phase==='answered','answer')
  }
  const before=await read(b,y),prior=await read(a,x)
  const next=await call('restart',a.projectId)
  assert.ok(next.workerEpoch>a.workerEpoch)
  assert.equal((await call('status')).projects.find(p=>p.projectId===b.projectId).pid,b.pid)
  assert.deepEqual((await read(a,x)).attempts,prior.attempts)
  assert.deepEqual((await read(b,y)).attempts,before.attempts)
  const second=await call('--id','another-question','ask',a.projectId,'同项目不同任务')
  assert.notEqual(second.taskId,x.taskId)
  await until(async()=>(await read(a,second)).phase==='answered','second answer')
  assert.deepEqual(await read(a,x),prior)
  assert.equal((await call('receipt',a.projectId,id)).taskId,x.taskId)
})
