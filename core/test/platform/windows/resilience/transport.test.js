'use strict'
// Cross-platform transport and isolation checks for OS-06. On native Windows
// these use the real named pipe, endpoint record and shared CLI; on other
// hosts they exercise the shared protocol through the host platform entry.
const {test}=require('node:test')
const assert=require('node:assert/strict')
const path=require('node:path')
const {randomUUID}=require('node:crypto')
const {isolated,until,endpoint,dropFrame,windows,timeout}=require('./support.cjs')
const {encode}=require('../../../../src/l0/local.js')

test('a caller lost after writing a request frame recovers only through its receipt',{timeout},async t=>{
  const r=isolated(t),{call,root,home}=r
  const p=await call('open',root)
  const {projectId,workerEpoch,managerId,viewId}=p
  const record=endpoint(home)
  assert.equal(record.fixture,true)
  if(!windows)assert.ok(path.dirname(record.socket)===home)
  const statusBefore=await call('status')
  assert.equal(statusBefore.instanceId,record.instanceId)
  const commandId=randomUUID(),bindingRev=p.members.find(m=>m.id===managerId).bindingRev
  const body={v:1,type:'request',auth:record.secret,instanceId:record.instanceId,requestId:randomUUID(),
    commandId,projectId,workerEpoch,op:'task.command',payload:{v:2,type:'command',projectId,
      viewId,commandId,op:'inbox.submit',payload:{text:'连接关闭后只查回执',intent:'question',
        memberId:managerId,bindingRev}}}
  await dropFrame(record,encode({...body,commandId:'partial-frame',requestId:randomUUID()}),{partial:true})
  const statusAfterPartial=await call('status')
  assert.equal(statusAfterPartial.instanceId,record.instanceId)
  assert.deepEqual(statusAfterPartial.projects[0].tasks,[])

  await dropFrame(record,encode(body))
  const receipt=await until(async()=>{
    const value=await call('receipt',projectId,commandId)
    return value.committed===true&&value
  },'commit after client disconnect',windows?60000:12000)
  const task=await call('wait',projectId,receipt.taskId)
  assert.equal(task.phase,'answered')
  assert.equal(task.attempts.length,1)
  assert.deepEqual((await call('status')).projects[0].tasks.map(x=>x.taskId),[receipt.taskId])
  await call('restart',projectId)
  assert.deepEqual(await call('receipt',projectId,commandId),receipt)
  assert.deepEqual((await call('read',projectId,receipt.taskId)).attempts,task.attempts)
  t.diagnostic('partial frame ignored; complete frame committed once and survived worker restart')
})

test('projects and tasks stay isolated across worker restart with sessions and receipts preserved',{timeout},async t=>{
  const r=isolated(t),{root,folder,call}=r
  const [a,b]=await Promise.all([call('open',root),call('open',folder('中文 项目 & 乙'))])
  assert.notEqual(a.projectId,b.projectId)
  assert.notEqual(a.pid,b.pid)
  const sessionA=await call('sessions',a.projectId,a.managerId)
  const sessionB=await call('sessions',b.projectId,b.managerId)
  const id='shared-command'
  const submit=(p,text)=>call('--id',id,'ask',p.projectId,text)
  const [x,y]=await Promise.all([submit(a,'甲的合成问题'),submit(b,'乙的合成问题')])
  assert.notEqual(x.taskId,y.taskId)
  const read=(p,r)=>call('read',p.projectId,r.taskId)
  for(const [p,row,foreign] of [[a,x,y],[b,y,x]]){
    await assert.rejects(read(p,foreign),{code:'NOT_FOUND'})
    assert.equal((await call('receipt',p.projectId,id)).taskId,row.taskId)
    await until(async()=>(await read(p,row)).phase==='answered','answer',windows?60000:12000)
  }
  const before=await read(b,y),prior=await read(a,x)
  const next=await call('restart',a.projectId)
  assert.ok(next.workerEpoch>a.workerEpoch)
  assert.equal((await call('status')).projects.find(p=>p.projectId===b.projectId).pid,b.pid)
  const afterSessionA=await call('sessions',a.projectId,a.managerId)
  assert.equal(afterSessionA.currentSessionId,sessionA.currentSessionId)
  assert.equal(afterSessionA.routeRev,sessionA.routeRev)
  assert.deepEqual(afterSessionA.sessionIds,sessionA.sessionIds)
  const afterSessionB=await call('sessions',b.projectId,b.managerId)
  assert.equal(afterSessionB.currentSessionId,sessionB.currentSessionId)
  assert.deepEqual((await read(a,x)).attempts,prior.attempts)
  assert.deepEqual((await read(b,y)).attempts,before.attempts)
  const second=await call('--id','another-question','ask',a.projectId,'同项目不同任务')
  assert.notEqual(second.taskId,x.taskId)
  await until(async()=>(await read(a,second)).phase==='answered','second answer',windows?60000:12000)
  assert.deepEqual(await read(a,x),prior)
  assert.equal((await call('receipt',a.projectId,id)).taskId,x.taskId)
  await r.quit()
  assert.equal((await call('status')).state,'offline')
  t.diagnostic('two projects / same command id / restart -> separate tasks, receipts, sessions and workers')
})
