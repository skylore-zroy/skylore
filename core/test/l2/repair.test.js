'use strict'
const test=require('node:test')
const {assert,create,job,standard,ctl}=require('../helper.cjs')
const {board}=require('../../src/v2/common')
const {inputs}=require('../../src/v2/adapter')
const consent=require('../../src/l2/consent')
const first='戊样本',second='丁样本'
const problem={text:'第 3 版界面已完成，已复现读取第 1 版断点。',meta:{issue:{
  reason:'恢复时没有选中最新断点',remaining:'只修正后端断点选择并补回归测试'}}}
const verified=(_,a)=>({attemptId:a.attemptId,terminated:true,effects:'cleared',evidence:'合成停止和影响证据',outcome:'failed'})
const resources={writes:['src/checkpoint.js'],environments:['offline-rig']}
const jobs=[{...job('集成',first),...resources,acceptance:'恢复到第 3 版'}]
function receipt(j,extra={}){
  const {issueId,issueRev,stepId,attemptId,planRev}=j.materials.required.issue
  return {text:'保留界面，只修复断点选择。用第 3 版数据验证。',meta:{issueId,issueRev,stepId,attemptId,planRev,action:'repair',...extra}}
}
function finish(j,plan=jobs){
  if(j.s.kind==='review')return {text:'已复核当版证据',meta:{submissionId:j.s.submissionId,verdict:'pass'}}
  if(j.s.l2Review?.stage==='final')return {text:'已审核完毕',meta:{action:'finish'}}
  return standard(j,plan)
}
function setup(db){db.projects[0].l2=true}
function change(h,fn){
  return h.store.change(db=>{
    const ctx=board(db,h.pid)
    return fn(ctx,ctx.b.tasks[0])
  })
}
function decide(h,id,approve){
  const result=change(h,(ctx,t)=>consent.decide(ctx,t,{id,approve}))
  h.host.scheduler.kick()
  return result
}
const original=v=>v.steps.find(s=>s.key==='集成')
async function pending(h){
  const v=await h.idle(),q=v.issues[0],w=original(v)
  assert.deepEqual(h.errors,[])
  assert.equal(q.state,'awaiting_approval')
  assert.equal(w.ownerId,q.ownerId)
  assert.equal(w.state,'blocked')
  assert.equal(q.receipt,undefined)
  assert.equal(v.attempts.filter(a=>a.stepId===w.stepId).length,1)
  assert.ok(!v.steps.some(s=>s.repairFor))
  const r=v.tasks[0].transfers.find(r=>r.id===q.approvalId)
  assert.equal(r.status,'pending')
  assert.equal(r.from,q.ownerId)
  assert.equal(r.toName,second)
  return {v,w,q,r}
}
for(const recheck of [false,true])test('L2 核清后申请跨岗，明确批准才派发差额'+(recheck?'并回到报告者复验':''),async t=>{
  const seen=[],reviews=[]
  const plan=[...jobs,{...job('无关',second),writes:['other'],environments:[]}]
  const h=create(t,j=>{
    if(j.s.kind==='coordinate'){
      const packet=JSON.parse(inputs(j)[1].content).required.issue
      assert.equal(packet.reporter,first)
      assert.deepEqual(packet.candidates.map(x=>x.name).sort(),[first,second].sort())
      assert.deepEqual(packet.resources,resources)
      assert.equal(packet.assignment.acceptance,jobs[0].acceptance)
      assert.deepEqual(packet.proof.map(e=>e.kind),['partial','reconciliation'])
      return receipt(j,{to:second,recheck})
    }
    if(j.s.kind==='work'&&j.s.key!=='无关'){
      const req=JSON.parse(inputs(j)[1].content).required
      seen.push({owner:j.m.name,req,step:j.s,attempt:j.a,mails:j.mails})
      if(seen.length===1)return problem
    }
    if(j.s.kind==='review')reviews.push(j.materials.required.stepRequirements)
    return finish(j,plan)
  },{verifyIssue:verified},setup)
  const {taskId}=await h.submit('离线验证跨岗补差')
  const {v,q,r,w}=await pending(h)
  assert.equal(r.meta.recheck,recheck)
  assert.equal(seen.length,1)
  assert.equal(v.steps.find(s=>s.key==='无关').state,'succeeded')
  assert.ok(v.tasks[0].submissions.some(s=>s.keys.includes('无关')&&s.verdict==='pass'))
  assert.ok(!v.tasks[0].submissions.some(s=>s.keys.includes('集成')))
  const old=v.messages.find(m=>m.messageId===q.assignmentId)
  decide(h,r.id,true)
  decide(h,r.id,true)
  const done=await h.idle(),issue=done.issues[0],work=original(done)
  assert.deepEqual(h.errors,[])
  assert.equal(done.tasks[0].phase,'delivery_ready')
  assert.equal(done.tasks.length,1)
  assert.equal(done.tasks[0].taskId,taskId)
  assert.equal(work.stepId,w.stepId)
  assert.equal(issue.state,'resolved')
  assert.equal(issue.receipt.approvalId,r.id)
  assert.equal(issue.receipt.memberId,r.to)
  assert.equal(issue.repairAttemptId,seen[1].attempt.attemptId)
  assert.deepEqual(seen.map(x=>x.owner),recheck?[first,second,first]:[first,second])
  assert.equal(seen[1].req.assignment,problem.meta.issue.remaining)
  assert.equal((seen[1].req.repair||seen[1].req.continuation).partial,problem.text)
  assert.equal((seen[1].req.repair||seen[1].req).originalAssignment,jobs[0].task)
  assert.deepEqual(seen[1].step.resources,resources)
  assert.equal(seen[1].mails.filter(m=>m.channel==='assignment').length,1)
  assert.equal(seen[1].mails.find(m=>m.channel==='assignment').text,problem.meta.issue.remaining)
  assert.deepEqual(done.messages.find(m=>m.messageId===q.assignmentId),old)
  const incoming=done.messages.find(m=>m.messageId===issue.receipt.assignmentId)
  assert.deepEqual(incoming.recipientIds,[r.to])
  assert.equal(incoming.deliveries[0].state,'acknowledged')
  assert.equal(incoming.deliveries[0].attemptId,issue.repairAttemptId)
  assert.equal(done.events.filter(e=>e.kind==='step.assigned'&&e.issueId===q.issueId).length,1)
  assert.equal(reviews.length,recheck?3:2)
  const basis=reviews.flat().find(row=>row.stepId===w.stepId)
  assert.equal(basis.assignment,jobs[0].task)
  assert.equal(basis.acceptance,jobs[0].acceptance)
  if(recheck){
    assert.equal(work.ownerId,q.ownerId)
    assert.match(seen[2].req.assignment,/仅复验/)
    assert.equal(seen[2].req.continuation.partial,problem.text)
    assert.equal(issue.recheckAttemptId,seen[2].attempt.attemptId)
    assert.ok(work.dependsOn.some(d=>d.producerStepId===seen[1].step.stepId&&d.artifactId))
  }else{
    assert.equal(work.ownerId,r.to)
    assert.equal(seen[1].attempt.retryOf,q.attemptId)
    assert.equal(seen[1].attempt.continuationOf,q.attemptId)
  }
})
test('L2 拒绝换人后退回 Delivery，原执行者仅补差，不重用已拒绝请求',async t=>{
  let calls=0
  const h=create(t,j=>{
    if(j.s.kind==='coordinate'){
      if(++calls===1)return receipt(j,{to:second})
      assert.deepEqual(j.materials.required.issue.candidates.map(x=>x.name),[first])
      return receipt(j)
    }
    if(j.s.kind==='work'){
      assert.equal(j.m.name,first)
      if(!j.s.continuation)return problem
      assert.equal(j.materials.required.assignment,problem.meta.issue.remaining)
    }
    return finish(j)
  },{verifyIssue:verified},setup)
  await h.submit('拒绝换人')
  const {r}=await pending(h)
  decide(h,r.id,false)
  const done=await h.idle()
  assert.deepEqual(h.errors,[])
  assert.equal(done.tasks[0].phase,'delivery_ready')
  assert.equal(calls,2)
  assert.equal(done.issues[0].state,'resolved')
  assert.equal(done.issues[0].declined[0].approvalId,r.id)
  assert.equal(original(done).ownerId,r.from)
  assert.throws(()=>decide(h,r.id,true),{code:'STALE_APPROVAL'})
})
test('L2 替换审批依据或接手人绑定后，不派出补差',async t=>{
  const h=create(t,j=>j.s.kind==='coordinate'?receipt(j,{to:second}):j.s.kind==='work'?problem:finish(j),
    {verifyIssue:verified},setup)
  await h.submit('拒绝过期审批')
  const {r}=await pending(h)
  for(const mutate of [
    (ctx,t)=>{t.transfers[0].meta.recheck=true},
    ({b})=>{b.evidence.find(e=>e.evidenceId===b.issues[0].partialId).body='替换'},
    ({b})=>{original(b).resources.writes=['.']},
    ({p})=>{p.members.find(m=>m.id===r.to).role='变更绑定'}
  ]){
    assert.throws(()=>change(h,(ctx,t)=>{mutate(ctx,t);consent.decide(ctx,t,{id:r.id,approve:true})}))
    await pending(h)
  }
})
test('L2 已批跨岗执行异常，核清后沿用原回执仅重试补差',async t=>{
  let n=0
  const h=create(t,j=>{
    if(j.s.kind==='coordinate')return receipt(j,j.materials.required.issue.outage?{}:{to:second})
    if(j.s.kind==='work'){
      if(!j.s.continuation)return problem
      assert.equal(j.m.name,second)
      if(++n===1)throw Error('offline connection lost')
      assert.equal(j.materials.required.recoverySource.text,problem.text)
      assert.equal(j.materials.required.assignment,problem.meta.issue.remaining)
    }
    return finish(j)
  },{verifyIssue:verified,verify:verified},setup)
  await h.submit('重试保留接手记录')
  const {r}=await pending(h)
  decide(h,r.id,true)
  const failed=original(await h.idle())
  assert.equal(failed.state,'reconciling')
  await h.send('attempt.reconcile',ctl(failed))
  const done=await h.idle()
  assert.equal(done.tasks[0].phase,'delivery_ready')
  assert.equal(done.issues.length,2)
  assert.ok(done.issues.every(q=>q.state==='resolved'))
  assert.equal(done.tasks[0].transfers.length,1)
  assert.equal(n,2)
})
test('L2 未核清只提醒 Delivery，告警回复无权换人，核清后才可申请',async t=>{
  let runs=0
  const h=create(t,j=>{
    if(j.s.kind==='work'&&++runs===1)return problem
    if(j.s.kind==='l2Delivery')return {text:'尝试提前换人',meta:{action:'transfer',to:second}}
    if(j.s.kind==='coordinate')return receipt(j,{to:second})
    return finish(j)
  },{verify:verified},db=>{setup(db);db.connections[0].kind='codex'})
  await h.submit('先核查再补差')
  const before=await h.idle()
  assert.equal(original(before).state,'reconciling')
  assert.equal(before.issues.length,0)
  assert.equal(before.tasks[0].transfers?.length||0,0)
  assert.equal(h.calls.filter(x=>x==='l2Delivery').length,1)
  assert.equal(runs,1)
  await h.send('attempt.reconcile',ctl(original(before)))
  const waiting=await h.idle()
  assert.equal(waiting.issues[0].state,'awaiting_approval')
  assert.equal(h.calls.filter(x=>x==='coordinate').length,1)
  assert.equal(runs,1)
  decide(h,waiting.issues[0].approvalId,true)
  assert.equal((await h.idle()).tasks[0].phase,'delivery_ready')
  assert.equal(runs,2)
})
for(const transfer of [false,true])test('L2 断线核清后'+(transfer?'提出换人转交 Project，不得派工':'由原成员原绑定原权限接续'),async t=>{
  const sent=[],owners=[]
  const h=create(t,standard,{execute:async(j,api)=>{
    if(j.s.kind==='work'){
      owners.push([j.m.id,j.m.boundRoomId,j.s.bindingRev,j.s.access])
      if(owners.length===1)throw Error('offline preflight')
    }
    api.dispatch()
    if(j.s.kind==='coordinate'){
      assert.equal(j.materials.required.issue.outage,true)
      assert.deepEqual(j.materials.required.issue.candidates.map(x=>x.name),[first])
      return receipt(j,transfer?{to:second}:{})
    }
    if(j.s.kind==='work')sent.push([j.m.name,j.materials.required.originalAssignment])
    return finish(j)
  }},setup)
  await h.submit('未送达保留原派工')
  const done=await h.idle(),q=done.issues[0]
  const old=done.attempts.find(a=>a.attemptId===q.attemptId)
  assert.equal(old.deliveryState,'not_sent')
  assert.equal(old.status,'abandoned')
  assert.equal(old.reconciliation.effects,'none')
  assert.equal(done.tasks[0].transfers?.length||0,0)
  if(transfer){
    assert.equal(q.state,'escalated')
    assert.equal(q.receipt.action,'escalate')
    assert.ok(done.steps.some(s=>s.kind==='l2Project'))
    assert.deepEqual(sent,[])
  }else{
    assert.equal(q.state,'resolved')
    assert.equal(done.tasks[0].phase,'delivery_ready')
    assert.equal(original(done).l2RecoveryAttempted,true)
    assert.deepEqual(owners[0],owners[1])
    assert.deepEqual(sent,[[first,jobs[0].task]])
  }
})
test('L2 派发前复核用户批准记录，审批失效不得出站',async t=>{
  let sent=0
  const h=create(t,standard,{verifyIssue:verified,execute:async(j,api)=>{
    if(j.s.kind==='work'&&j.m.name===second)change(h,(_,t)=>{t.transfers[0].status='pending'})
    api.dispatch()
    if(j.s.kind==='work'){sent++;return problem}
    if(j.s.kind==='coordinate')return receipt(j,{to:second})
    return finish(j)
  }},setup)
  await h.submit('出站时核对签收')
  const {r}=await pending(h)
  decide(h,r.id,true)
  const done=await h.idle()
  assert.equal(sent,1)
  assert.equal(done.issues[0].state,'accepted')
  assert.equal(done.attempts.find(a=>a.retryOf).deliveryState,'not_sent')
  assert.equal(done.tasks[0].submissions.length,0)
  assert.equal(h.errors.at(-1).code,'RECONCILE_REQUIRED')
})
test('L2 已核清但需要裁决，升级给 Project 并继续保留原成果',async t=>{
  const h=create(t,j=>{
    if(j.s.kind==='work')return problem
    if(j.s.kind==='coordinate')return receipt(j,{action:'escalate'})
    return finish(j)
  },{verifyIssue:verified},setup)
  await h.submit('升级不越权')
  const done=await h.idle()
  assert.deepEqual(h.errors,[])
  assert.equal(done.issues[0].state,'escalated')
  assert.equal(original(done).state,'blocked')
  assert.equal(done.tasks[0].submissions.length,0)
  assert.equal(done.tasks[0].transfers?.length||0,0)
  assert.equal(h.calls.filter(x=>x==='l2Project').length,1)
})
test('L2 原会话恢复再次失败时只上报 Project，不盲重试或换人',async t=>{
  const attempts=[]
  const h=create(t,standard,{execute:async(j,api)=>{
    if(j.s.kind==='work'){
      attempts.push([j.m.id,j.m.boundRoomId,j.s.bindingRev,j.s.access])
      throw Error('offline still unavailable')
    }
    api.dispatch()
    if(j.s.kind==='coordinate')return receipt(j)
    return finish(j)
  }},setup)
  await h.submit('原会话无法恢复')
  const done=await h.idle()
  assert.equal(attempts.length,2)
  assert.deepEqual(attempts[0],attempts[1])
  assert.equal(done.steps.filter(s=>s.kind==='l2Project'&&s.state==='succeeded').length,1)
  assert.equal(done.tasks[0].transfers?.length||0,0)
  assert.equal(done.tasks[0].submissions.length,0)
  assert.notEqual(original(done).state,'succeeded')
})
