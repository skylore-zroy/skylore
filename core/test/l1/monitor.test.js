'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const {createMonitor,fromBoard}=require('../../src/l1/monitor')

const base={projectId:'p',taskId:'t',deliveryId:'d',recipientId:'r',attemptId:'a',createdAt:0,updatedAt:0}
const sample=(status,fields)=>({...base,status,...fields})
const reasons=batch=>batch.map(item=>item.reason)
function freeze(value){
  if(!value||typeof value!=='object')return value
  for(const child of Object.values(value))freeze(child)
  return Object.freeze(value)
}

test('静默到阈值只提醒一次，心跳不算进展，进展恢复后可重新提醒',()=>{
  const monitor=createMonitor()
  const snapshot=freeze([sample('started',{lastProgressAt:0,updatedAt:299999,text:'secret'})])
  assert.deepEqual(monitor.scan(snapshot,299999),[])
  assert.deepEqual(monitor.scan(snapshot,300000),[
    {projectId:'p',taskId:'t',deliveryId:'d',recipientId:'r',attemptId:'a',
      reason:'quiet',target:'delivery-lead',at:300000}])
  assert.deepEqual(monitor.scan(snapshot,500000),[])
  const update=[sample('progress',{lastProgressAt:500000})]
  assert.deepEqual(monitor.scan(update,500001),[])
  assert.deepEqual(reasons(monitor.scan(update,800000)),['quiet'])
})

test('排队、重试、长任务、审批、完成、时钟回拨均不报静默',()=>{
  const monitor=createMonitor({quietMs:1})
  assert.deepEqual(monitor.scan([
    sample('queued'),sample('retry_wait'),sample('started',{waitReason:'training'}),
    sample('delivered',{waitReason:'approval'}),sample('completed',{exited:true}),
    sample('sending',{updatedAt:1001})
  ],1000),[])
  assert.deepEqual(createMonitor({quietMs:0}).scan([sample('sent')],1000),[])
  assert.throws(()=>createMonitor({quietMs:-1}),RangeError)
})

test('异常不等静默超时，重复快照合并，同一尝试从待核升级到退出会提醒',()=>{
  const m=createMonitor()
  const unknown=sample('unknown',{waitReason:'tool_running',detail:'secret'})
  assert.deepEqual(reasons(m.scan([unknown,unknown],0)),['delivery_unknown'])
  assert.deepEqual(m.scan([unknown],5000),[])
  assert.deepEqual(reasons(m.scan([{...unknown,exited:true}],5001)),['process_exited'])
  assert.deepEqual(reasons(m.scan([sample('failed')],5002)),['delivery_failed'])
  assert.deepEqual(m.scan([sample('completed')],5003),[])
})

test('跨项目、任务、收件人和尝试的提醒独立',()=>{
  const m=createMonitor()
  const rows=[{}, {projectId:'other'},{taskId:'other'},{recipientId:'other'},{attemptId:'next'}]
    .map(x=>sample('failed',x))
  assert.equal(m.scan(rows,1).length,rows.length)
  assert.deepEqual(m.scan(rows,2),[])
})

const iso=ms=>new Date(ms).toISOString()
function fixture(){
  return {projectId:'p',tasks:[{taskId:'t',goal:'secret'}],
    steps:[{stepId:'s',ownerId:'r',taskId:'t',state:'starting',activeAttemptId:'a',
      createdAt:iso(0),changedAt:iso(1),assignmentId:'mail'}],
    attempts:[{stepId:'s',taskId:'t',attemptId:'a',claimedAt:iso(1),dispatchAt:iso(2),
      deliveryState:'sent',lastActivityAt:iso(3),pid:123,proof:{session:'secret'}}],
    messages:[{messageId:'mail',text:'secret',deliveries:[{recipientId:'r',deliveryId:'d'}]}],
    trace:[]}
}
function event(kind,ms,extra){
  return {kind,stepId:'s',taskId:'t',attemptId:'a',at:iso(ms),...extra}
}

test('v2 派发、原生接单、首次输出、工具运行及结束分别投影，不采信旧尝试或别的步骤',()=>{
  const b=fixture(),m=createMonitor({quietMs:10})
  const read=()=>fromBoard(freeze(structuredClone(b)))[0]
  b.trace.push(event('native.turn',4,{attemptId:'older'}),event('native.output',4,{stepId:'other'}))
  assert.deepEqual(read(),sample('sent',{createdAt:1,updatedAt:3,lastProgressAt:2}))
  b.trace.push(event('native.turn',4,{turn:'secret'}))
  b.steps[0].state='running'
  Object.assign(b.attempts[0],{startedAt:iso(5),startEvidence:{kind:'activity'},lastActivityAt:iso(5)})
  assert.equal(read().status,'delivered')
  b.trace.push(event('native.output',6))
  assert.equal(read().status,'started')
  b.trace.push(event('native.op.start',7,{item:'cmd1'}),event('native.op.start',8,{item:'cmd2'}),
    event('native.op.end',9,{item:'cmd1'}))
  assert.equal(read().waitReason,'tool_running')
  assert.deepEqual(m.scan([read()],10000),[])
  b.trace.push(event('native.op.end',10001,{item:'cmd2'}))
  assert.deepEqual(read(),sample('progress',{createdAt:1,updatedAt:10001,lastProgressAt:10001}))
  assert.deepEqual(reasons(m.scan([read()],10011)),['quiet'])
  b.steps[0].state='succeeded'
  assert.deepEqual(fromBoard(b),[])
})

test('v2 技术问题待核、宿主丢失、失败和主动干预分开处理，不读正文也不改板',()=>{
  const b=fixture(),a=b.attempts[0],s=b.steps[0]
  b.messages[0].deliveries=[]
  Object.defineProperty(b.messages[0],'text',{get(){throw Error('must not read message body')}})
  s.state='reconciling'
  Object.assign(a,{deliveryState:'unknown',pendingIssue:{text:'secret'},reason:'RECONCILE_REQUIRED'})
  b.trace.push(event('native.end',5,{completed:true}))
  const m=createMonitor()
  const [row]=fromBoard(b)
  assert.equal(row.deliveryId,'s')
  assert.equal(row.status,'unknown')
  assert.ok(!JSON.stringify(row).includes('secret'))
  assert.deepEqual(reasons(m.scan([row],5)),['delivery_unknown'])
  a.reason='HOST_LOST'
  assert.deepEqual(reasons(m.scan(fromBoard(b),6)),['process_exited'])
  a.reason='NETWORK'
  s.state='failed'
  assert.deepEqual(reasons(m.scan(fromBoard(b),7)),['delivery_failed'])
  a.reason='USER_CONTROL'
  s.state='reconciling'
  freeze(a);freeze(s)
  assert.deepEqual(m.scan(fromBoard(b),1000000),[])
})

test('v2 已知等待、用户暂停、历史完成和普通队列不会触发停工告警',()=>{
  const b=fixture()
  b.tasks[0].paused=true
  b.steps.push({stepId:'s2',ownerId:'r2',taskId:'t2',state:'queued',mailbox:{tries:3}},
    {stepId:'s3',ownerId:'r3',taskId:'t3',state:'queued',waitSignature:'secret'},
    {stepId:'s4',ownerId:'r4',taskId:'t4',state:'terminated'})
  const rows=fromBoard(freeze(b))
  assert.deepEqual(rows.map(x=>x.status),['queued','retry_wait','queued'])
  assert.deepEqual(createMonitor().scan(rows,500000),[])
})

test('v2 持续流式回复刷新进度，已报给 Delivery 的技术问题和待裁决事项不重复告警',()=>{
  const b=fixture(),m=createMonitor({quietMs:10})
  b.steps[0].state='running'
  b.trace.push(event('native.output',4))
  b.events=[event('message.append',100),event('message.append',109,{taskId:'other'})]
  assert.equal(fromBoard(b)[0].lastProgressAt,100)
  assert.deepEqual(m.scan(fromBoard(b),109),[])
  assert.deepEqual(reasons(m.scan(fromBoard(b),110)),['quiet'])
  Object.assign(b.steps[0],{state:'blocked',issueId:'q'})
  assert.equal(fromBoard(b)[0].waitReason,'coordination')
  assert.deepEqual(m.scan(fromBoard(b),500000),[])
  delete b.steps[0].issueId
  b.tasks[0].hold={sourceStepId:'s',requiresUser:true}
  assert.equal(fromBoard(b)[0].waitReason,'decision')
  assert.deepEqual(m.scan(fromBoard(b),500001),[])
})
