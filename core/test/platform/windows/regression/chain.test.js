'use strict'
// Shared-host fixture CLI chain. On macOS this exercises the shared runtime
// through the Darwin backend; on native Windows the same file runs through the
// real Windows backend. Installation, named pipes, client discovery on the
// installed entry and uninstall are covered separately by native.test.js.
const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path')
const {area,until,gone,samePath,writeSummary,core,windows}=require('./support.cjs')
const {timeout}=require('../resilience/support.cjs')

test('fixture CLI chain runs concurrent starts, isolated projects, dispatch, item review, revise, delivery, restart and quit',{timeout},async t=>{
  const h=area(t,{name:'chain',projects:['中文 项目 & 甲','中文 项目 & 乙']})
  h.enableProbe()

  const starts=await Promise.all(Array.from({length:4},()=>h.call('start')))
  const first=starts[0]
  assert.ok(starts.every(row=>row.fixture&&!row.dock&&row.state==='ready'&&
    row.pid===first.pid&&row.instanceId===first.instanceId),'4 concurrent starts must elect one daemon')
  const daemonPid=first.pid

  const opens=await Promise.all(Array.from({length:3},()=>h.call('open',h.roots[0])))
  const project=opens[0]
  assert.ok(opens.every(row=>samePath(row.root,h.roots[0])&&row.projectId===project.projectId&&
    row.pid===project.pid&&row.workerEpoch===project.workerEpoch),'3 concurrent opens must share one project worker')
  const second=await h.call('open',h.roots[1])
  assert.notEqual(second.projectId,project.projectId)
  assert.ok(samePath(second.root,h.roots[1]))

  const connections=await h.call('connections')
  assert.ok(connections.some(row=>row.id==='fixture'))
  const details=await h.call('connections','--details')
  assert.ok(details.every(row=>row.source==='fixture'&&row.discovered===false&&
    row.login==='not_applicable'))

  const command=['--id','os07-chain-task','task',project.projectId,'完整业务链 · 中文 空格']
  const submitted=await h.call(...command)
  assert.equal(submitted.committed,true)
  assert.ok(submitted.taskId)
  const duplicate=await h.call(...command)
  assert.equal(duplicate.taskId,submitted.taskId)
  assert.equal(duplicate.committed,true)

  const done=await h.call('wait',project.projectId,submitted.taskId)
  assert.equal(done.phase,'delivery_ready')
  assert.ok(done.result)
  for(const kind of ['work','review','delivery','handoff','summary']){
    assert.ok(done.steps.some(step=>step.kind===kind&&step.state==='succeeded'),'step '+kind)
  }
  assert.ok(done.reviews.some(row=>row.verdict==='revise'),'review revision must be recorded')
  assert.ok(done.reviews.some(row=>row.verdict==='pass'),'review pass must be recorded')
  const workStep=done.steps.find(step=>step.kind==='work')
  const workAttempts=done.attempts.filter(attempt=>attempt.stepId===workStep.stepId)
  assert.equal(workAttempts.length,2,'revision must rerun the same work step once')
  assert.notEqual(workAttempts[0].attemptId,workAttempts[1].attemptId)

  const calls=h.probeCalls()
  assert.ok(calls.some(call=>call.kind==='review'&&call.revise===true),'probe must force one revision')
  const workCalls=calls.filter(call=>call.kind==='work')
  assert.equal(workCalls.length,2)
  assert.ok(workCalls.some(call=>call.hasContinuation&&call.continuationMatched&&
    call.feedbackMatched),'rework must receive prior completedResult and review feedback')

  const bAsk=await h.call('--id','os07-chain-task','ask',second.projectId,'乙项目独立问题')
  assert.notEqual(bAsk.taskId,submitted.taskId)
  const bDone=await h.call('wait',second.projectId,bAsk.taskId)
  assert.equal(bDone.phase,'answered')
  assert.ok(bDone.result)
  const foreign=await h.callRaw('read',project.projectId,bAsk.taskId)
  assert.equal(foreign.value.ok,false)
  assert.equal(foreign.value.error,'NOT_FOUND')
  const before=await h.call('read',project.projectId,submitted.taskId)
  const beforeB=await h.call('receipt',second.projectId,'os07-chain-task')
  assert.equal(beforeB.taskId,bAsk.taskId)

  const restarted=await h.call('restart',project.projectId)
  assert.ok(restarted.workerEpoch>project.workerEpoch)
  const statusAfter=await h.call('status')
  assert.equal(statusAfter.instanceId,first.instanceId)
  assert.equal(statusAfter.projects.find(row=>row.projectId===second.projectId).pid,second.pid)
  const after=await h.call('read',project.projectId,submitted.taskId)
  assert.equal(after.phase,'delivery_ready')
  assert.deepEqual(after.result,before.result)
  assert.deepEqual(after.attempts,before.attempts)
  const receipt=await h.call('receipt',project.projectId,'os07-chain-task')
  assert.equal(receipt.taskId,submitted.taskId)
  assert.equal(receipt.committed,true)

  const finalStatus=await h.call('status')
  const pids=[finalStatus.pid,finalStatus.ownerPid,
    ...finalStatus.projects.map(row=>row.pid)].filter(Boolean)
  const stopped=await h.call('quit')
  assert.equal(stopped.released,true)
  assert.deepEqual(stopped.unconfirmed,[])
  await until(()=>pids.every(gone),'owned daemon and worker exit')
  assert.equal((await h.call('status')).state,'offline')
  assert.equal(fs.existsSync(path.join(h.home,'runtime.json')),false)
  if(windows){
    assert.equal(fs.existsSync(path.join(h.home,'controller.lock')),false)
    for(const root of h.roots){
      assert.equal(fs.existsSync(path.join(root,'.skylore','worker.lock')),false)
    }
  }
  assert.equal((await h.call('status')).state,'offline')

  const summary={
    status:'pass',backend:windows?'windows':'darwin-shared',starts:4,opens:3,projects:2,
    reviews:done.reviews.map(row=>row.verdict),workAttempts:workAttempts.length,
    reviseObserved:true,continuationMatched:true,deliveryReady:true,resultPreserved:true,
    isolationVerified:true,receiptIdempotent:true,processesExited:true
  }
  const evidence=writeSummary('chain',summary)
  if(evidence)summary.evidenceRecorded=true
  t.diagnostic('4 starts / 3 opens -> 1 daemon + 1 worker; 2 projects isolated; review revise reused completedResult; delivery, restart, quit passed')
})
