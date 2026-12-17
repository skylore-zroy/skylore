'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const {decodeAttempt,snapshotObservations}=require('../../src/l1/l0')
const {createDelivery,claim,record}=require('../../src/l1/delivery')
const path=require('node:path')
const {examples}=require(path.resolve(process.env.SKYLORE_L0_CONTRACT||
  path.join(__dirname,'../../protocol/l0-management.v1.json')))
const [first,delivered]=examples.events
const {projectId,instanceId,workerEpoch}=first
const scope={instanceId,workerEpoch}, packet={...first.data,projectId,mode:'send'}
test('L0 command.read 已提交不标记接单，真实协议样例逐条映射回执',()=>{
  assert.ok(examples.commandRead.receipt.data.committed)
  assert.throws(()=>decodeAttempt(examples.commandRead.receipt,scope,packet),{code:'NOT_ATTEMPT_EVENT'})
  let d=createDelivery({...packet,now:0})
  d=claim(d,{...packet,now:1})
  const statuses=[]
  for (const frame of examples.events){
    const receipt=decodeAttempt(frame,scope,packet)
    d=record(d,{...receipt,now:frame.at})
    statuses.push(d.status)
    assert.equal(record(d,{...receipt,now:frame.at+1}),d)
  }
  assert.deepEqual(statuses,['sent','delivered','started','progress','completed'])
  assert.equal(d.attempts.length,1)
})
test('旧工作进程、其他会话和失配成员不能确认本次消息，重试状态本身不授权重发',()=>{
  const alter=data=>({...delivered,data:{...delivered.data,...data}})
  assert.throws(()=>decodeAttempt(delivered,{...scope,workerEpoch:workerEpoch+1},packet))
  for(const item of [{sessionId:'wrong'},{memberId:'wrong'},{messageId:'wrong'},{routeRev:81},
    {attemptId:'different'},{recipientId:'other'},{turnId:''}]){
    assert.throws(()=>decodeAttempt(alter(item),scope,packet))
  }
  assert.equal(decodeAttempt(alter({state:'retry_wait'}),scope,packet),null)
  assert.throws(()=>decodeAttempt(examples.sessionChanged,scope,packet))
})
test('状态快照仅产生监测元数据，过期快照不得触发停工误报',()=>{
  const {receipt}=examples.statusRead
  const obs=snapshotObservations(receipt)
  assert.equal(obs[0].deliveryId,packet.deliveryId)
  assert.ok(!JSON.stringify(obs).includes('sessionId'))
  assert.throws(()=>snapshotObservations({...receipt,data:{...receipt.data,stale:true}}))
})
