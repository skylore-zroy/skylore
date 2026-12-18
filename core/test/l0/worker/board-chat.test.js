'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const {project,clean}=require('../../../src/l0/board-chat')
function fixture(){
  const t={taskId:'t',planRev:7,l2:true,roster:['p','d','w','r'].map(id=>({id})),
    roles:{agentId:'p',plannerId:'d',reviewerId:'r'}}
  const step={taskId:'t',stepId:'s',stepRev:3,state:'running',ownerId:'w',kind:'work',key:'W-01',
    assignmentId:'a',activeAttemptId:'now'}
  const view={taskId:'t',planRev:7,steps:[{stepId:'s',memberId:'w',kind:'work',state:'running',expected:{stepRev:3}}]}
  const msg={taskId:'t',stepId:'s',sealed:true,channel:'progress',senderId:'w',attemptId:'now',recipientIds:['d'],createdAt:200,text:'已开始测试'}
  const b={steps:[step],attempts:[{taskId:'t',stepId:'s',attemptId:'now',dispatchAt:100}],
    messages:[{...msg,senderId:'d',channel:'assignment',messageId:'a',recipientIds:['w'],text:'执行测试'},msg]}
  return {b,t,view,msg,step}
}
test('预约、送审和结论分别绑定当前审核步骤，预约不生成开工事件',()=>{
  const {b,t,view,step}=fixture()
  const r={kind:'review',ownerId:'r',stepId:'review',taskId:'t',stepRev:1,planRev:7,
    state:'waiting_dependency',dependsOn:[{producerStepId:'s'}],
    l2Review:{direct:true,sourceStepId:step.stepId,stage:'item',keys:[step.key]}}
  const publicStep={stepId:r.stepId,kind:'review',state:r.state,memberId:'r',expected:{stepRev:1}}
  b.steps.push(r);view.steps.push(publicStep)
  const read=()=>project(b,t,view).checkpoints
  assert.deepEqual(read(),[{stepId:'review',sourceStepId:'s',direct:true,stage:'item',submitted:false,verdict:null}])
  assert.ok(!project(b,t,view).routes.some(e=>e.to==='r'))
  r.dependsOn[0].producerStepId='wrong'
  assert.deepEqual(read(),[])
  r.dependsOn[0].producerStepId='s'
  r.submissionId='sub'
  t.submissions=[{submissionId:'sub',planRev:7,reviewerId:'r',stage:'item',sourceStepId:'s'}]
  publicStep.state=r.state='queued'
  assert.equal(read()[0].submitted,true)
  publicStep.state=r.state='succeeded'
  Object.assign(t.submissions[0],{verdict:'revise',reviewStepId:'other'})
  assert.deepEqual(read(),[])
  t.submissions[0].reviewStepId='review'
  assert.equal(read()[0].verdict,'revise')
  r.planRev=6
  assert.deepEqual(read(),[])
})
test('直接咨询只有已完成且匹配该步骤的回执才显示回复时间',()=>{
  const {b,t,view,step}=fixture()
  step.kind=view.steps[0].kind='l2Advisor'
  step.l2Mail={type:'consult',from:'p',returnReceipt:true}
  const a=b.attempts[0]
  const read=()=>project(b,t,view).routes[0]
  assert.equal(read().kind,'consult')
  assert.equal(read().replyAt,undefined)
  step.state=view.steps[0].state='succeeded'
  Object.assign(a,{status:'succeeded',finishedAt:300})
  assert.equal(read().replyAt,300)
  a.stepId='other'
  assert.equal(read().replyAt,undefined)
})
test('看板按当前任务和步骤投影已确认的派工和公开进度',()=>{
  const {b,t,view,msg}=fixture()
  for(const invalid of [{taskId:'other'},{senderId:'p'},{stepId:'absent'},{channel:'tool'},
    {incompleteReason:'cancelled'},{sealed:false},{contentKind:'internal'},{attemptId:'missing'}]){
    b.messages.push({...msg,...invalid,text:'不应显示'})
  }
  const copy=structuredClone(b)
  const result=project(b,t,view)
  assert.deepEqual(b,copy)
  assert.deepEqual(result.routes,[{from:'d',to:'w',kind:'assign',stepId:'s',at:100}])
  assert.deepEqual(result.messages.map(m=>m.text),['已开始测试','执行测试'])
  assert.equal(project(b,t,{...view,taskId:'other'}),undefined)
  assert.equal(project(b,t,{...view,planRev:6}),undefined)
  view.steps[0].expected.stepRev=4
  assert.equal(project(b,t,view),undefined)
})
test('未发出的派工不产生流转，敏感数据与控制指令不投影',()=>{
  const {b,t,view,step}=fixture()
  step.state=view.steps[0].state='queued'
  assert.deepEqual(project(b,t,view).routes,[])
  assert.doesNotMatch(clean('token=abc_123456789'),/abc_/)
  assert.doesNotMatch(clean('已核对 /Users/person/a.txt 与 https://example.test'),/person|example/)
  assert.equal(clean('已完成\n```skylore\ncontrol\n```'),'已完成')
  assert.ok(clean('文'.repeat(4000)).length<=1400)
})
test('退修、送审等交接以实际关联的步骤为准',()=>{
  const {b,t,view,step}=fixture()
  const review={taskId:'t',kind:'review',stepId:'r1',ownerId:'r',stepRev:1,state:'running',
    startedAt:400,l2Review:{sourceStepId:step.stepId}}
  b.steps.push(review)
  view.steps.push({stepId:'r1',kind:'review',state:'running',expected:{stepRev:1},memberId:'r'})
  assert.equal(project(b,t,view).routes.at(-1).from,'w')
  review.l2Review.sourceStepId='missing'
  assert.equal(project(b,t,view).routes.length,1)
})
test('最终交接沿通过审核的提交和原交接单回到 Project，不能按发生时间猜测',()=>{
  const {b,t,view}=fixture()
  t.submissions=[{submissionId:'signed',reviewStepId:'rev',verdict:'pass'}]
  for(const [kind,stepId,ownerId] of [['review','rev','r'],['handoff','give','d'],['summary','end','p']]){
    b.steps.push({taskId:'t',kind,stepId,ownerId,state:'succeeded',planRev:7,stepRev:1,
      changedAt:400,submissionId:'signed',handoffId:kind==='summary'?'give':undefined,dependsOn:[]})
    view.steps.push({kind,stepId,memberId:ownerId,state:'succeeded',expected:{stepRev:1}})
  }
  assert.deepEqual(project(b,t,view).routes.slice(-2).map(r=>[r.from,r.to]),[['r','d'],['d','p']])
  b.steps.find(s=>s.stepId==='give').submissionId='different'
  assert.equal(project(b,t,view).routes.length,1)
})
