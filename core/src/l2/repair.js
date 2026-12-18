'use strict'
const core=require('../core')
const {need,one,id,now,get,binding,position,digest,message,event}=require('../v2/common')
const flow=()=>require('../v2/flow')
const check=ok=>need(ok,'RECONCILE_REQUIRED')
const same=(a,b)=>digest([a])===digest([b])
const terms=w=>digest([w.revisedAssignment||w.title,w.revisedAcceptance||w.acceptance,w.domain,w.mode])
const recheckScope=q=>'仅复验补差结果，保留已完成成果，不重复实施。复验范围：'+q.remaining
function transferHash(r){
  return digest([r.id,r.type,r.taskId,r.stepId,r.planRev,r.stepRev,r.from,r.to,r.bindingRev,r.reason,r.issueId,r.meta])
}

// A stopped transport failure may enter the same coordination path as a
// finished worker's issue. An unknown send or an unverified exit may not.
function stopped(b,a){
  const r=a.reconciliation
  const unsent=a.status==='abandoned'&&a.deliveryState==='not_sent'&&!a.dispatchAt&&
    !a.startEvidence&&r?.outcome==='not_sent'&&r.effects==='none'
  if(!unsent&&(!['failed','cancelled'].includes(a.status)||r?.outcome!==a.status))return false
  const e=b.evidence.find(x=>x.evidenceId===r?.impactRefs?.[0])
  return r?.terminated===true&&['none','cleared'].includes(r.effects)&&r.attemptId===a.attemptId&&
    e?.kind==='reconciliation'&&e.taskId===a.taskId&&e.stepId===a.stepId&&e.attemptId===a.attemptId&&
    e.body&&digest(e.body)===e.sha256
}
function eligible(p,t,m){
  const room=p.rooms.find(r=>r.id===m.boundRoomId)
  return room?.privateTo===m.id&&!room.readOnly&&position(p,m)==='worker'&&
    t.roster.some(x=>x.id===m.id&&x.rev===binding(p,m))
}
function canTransfer(b,t,w){
  // These routes are pinned to the original recipient or to a sealed plan.
  return !t.adoption&&!t.planHistory?.at(-1)?.correctionId&&!w.carry&&!w.repairFor&&
    !w.issuePaused&&!w.pauseAfterCheck&&!w.supplements?.length&&!w.correctionIds?.length&&
    !b.inbox.some(i=>i.stepId===w.stepId&&i.state==='deferred')&&
    !b.issues.some(q=>q.stepId===w.stepId&&q.state==='accepted'&&q.receipt?.recheck)
}
function facts({b,p},t,w,a){
  check(w.taskId===t.taskId&&w.planRev===t.planRev&&a.stepId===w.stepId&&a.taskId===t.taskId&&
    a.planRev===w.planRev&&a.bindingRev===w.bindingRev&&
    (a.status==='running'&&a.deliveryState==='sent'&&a.dispatchAt||stopped(b,a)))
  const reporter=get(p,w.ownerId)
  need(eligible(p,t,reporter)&&binding(p,reporter)===w.bindingRev,'BINDING_CHANGED')
  const allowed=canTransfer(b,t,w)
  const candidates=p.members.filter(m=>(allowed||m.id===reporter.id)&&eligible(p,t,m)).map(m=>({
    id:m.id,name:m.name,role:m.role,occupiedAtReport:b.steps.some(x=>x!==w&&x.ownerId===m.id&&flow().active(x))
  }))
  const info={reporter:reporter.name,candidates,assignmentId:w.assignmentId,termsHash:terms(w),resources:structuredClone(w.resources)}
  if(a.status!=='running'&&!a.pendingIssue&&w.continuation){
    const c=w.continuation
    const evidenceId=c.partialEvidenceId||c.resultEvidenceId
    const e=one(b.evidence,'evidenceId',evidenceId)
    info.recoverySource={attemptId:c.attemptId,evidenceId,kind:c.partialEvidenceId?'partial':'result',sha256:c.resultHash||e.sha256}
    previous(b,t,{stepId:w.stepId,recoverySource:info.recoverySource})
  }
  return info
}
// A transport failure produces its own evidence. Keep the last useful
// checkpoint separate, with the original attempt and digest intact.
function previous(b,t,{stepId,recoverySource:ref}){
  const e=one(b.evidence,'evidenceId',ref.evidenceId),a=one(b.attempts,'attemptId',ref.attemptId)
  check(e.stepId===stepId&&a.stepId===stepId&&e.taskId===t.taskId&&a.taskId===t.taskId&&
    e.kind===ref.kind&&e.attemptId===a.attemptId&&e.sha256===ref.sha256&&digest(e.body)===e.sha256)
  if(e.kind==='result')check(a.resultRef===e.evidenceId&&a.status==='succeeded'&&a.deliveryState==='acknowledged')
  else check(e.kind==='partial'&&(a.partialEvidenceId===e.evidenceId||
    b.issues.some(q=>q.attemptId===a.attemptId&&q.partialId===e.evidenceId)))
  return {...ref,text:e.body}
}
function target({p,b},t,w,q,meta){
  const keys=['issueId','issueRev','stepId','attemptId','planRev','taskId','action','to','recheck']
  need(Object.keys(meta).every(k=>keys.includes(k))&&
    (!Object.hasOwn(meta,'recheck')||typeof meta.recheck==='boolean'),'INVALID_CONTROL')
  if(meta.action==='escalate'){
    need(!Object.hasOwn(meta,'to')&&!Object.hasOwn(meta,'recheck'),'INVALID_CONTROL')
    return
  }
  const matches=Object.hasOwn(meta,'to')?p.members.filter(m=>m.name===meta.to):[get(p,w.ownerId)]
  const m=matches[0]
  need(matches.length===1&&q.candidates.some(x=>x.id===m.id&&x.name===m.name)&&
    (m.id===w.ownerId||!q.outage&&canTransfer(b,t,w))&&(!meta.recheck||m.id!==w.ownerId),'INVALID_TARGET')
  need(eligible(p,t,m),'BINDING_CHANGED')
  return m
}
function assignment({p,b},t,w,q){
  const row=message(p,b,q.plannerId,w.title,{taskId:t.taskId,stepId:w.stepId,channel:'assignment',
    issueId:q.issueId,recipientIds:[w.ownerId],deliveries:[{deliveryId:id(),at:now(),recipientId:w.ownerId,state:'not_sent'}]})
  w.assignmentId=row.messageId
}
function route(ctx,t,w,q,ack,m,recheck){
  const {p,b}=ctx
  let repair=w
  if(m.id!==q.ownerId){
    check(q.receipt.approvalId)
    if(recheck){
      // The reporter keeps the original task, dependencies and acceptance.
      // Only the gap is a new work item, also subject to independent review.
      const deps=w.dependsOn.map(d=>one(b.steps,'stepId',d.producerStepId))
      repair=flow().insert(ctx,t,'work',q.remaining,deps,m.id)
      repair.key='补差·'+q.issueId
      repair.repairFor=q.issueId
      repair.mode='work'
      repair.resources=structuredClone(w.resources)
      repair.acceptance=w.revisedAcceptance||w.acceptance
      repair.feedback=w.feedback
      w.dependsOn.push({edgeId:id(),kind:'artifact',producerStepId:repair.stepId,
        requiredContractRev:t.contractRev,requiredStatus:'succeeded'})
      w.continuation.remaining=recheckScope(q)
    }else{
      // Keep the original assignment as the acceptance basis. A new
      // envelope to the new binding must not retarget a delivered message.
      w.revisedAssignment??=w.title
      w.title=q.remaining
      delete w.instanceSessionId
      w.ownerId=m.id
      w.bindingRev=binding(p,m)
      w.access=core.memberAccess(p,m)
      delete w.alternates
      delete w.mailbox
    }
    assignment(ctx,t,repair,q)
    if(recheck)require('./review').append(ctx,t,repair)
    event(b,'step.assigned',{taskId:t.taskId,stepId:repair.stepId,previous:q.ownerId,memberId:m.id,
      issueId:q.issueId,attemptId:ack.attemptId,repair:true,recheck})
    require('./mail').note(ctx,t,{id:'repair:'+q.issueId,operation:'transferred',stepId:repair.stepId,
      text:'换人已批准，'+m.name+' 接手「'+w.key+'」的剩余工作，保留已有成果。'+(recheck?'完成后由 '+q.reporter+' 复验。':'')})
  }
  Object.assign(q.receipt,{memberId:m.id,to:m.name,recheck,repairStepId:repair.stepId,assignmentId:repair.assignmentId})
  ack.repairHash=seal(b,q)
}
// Seal the recipient change independently of the mutable delivery state.
// Each retry replays this edge against the actual coordination attempt.
function seal(b,q){
  const rows=[q.assignmentId,q.receipt.assignmentId].map(key=>{
    const m=one(b.messages,'messageId',key)
    return [m.messageId,m.taskId,m.stepId,m.channel,m.senderId,m.recipientIds,m.text]
  })
  const proof=[q.partialId,q.impactId].map(key=>{
    const e=one(b.evidence,'evidenceId',key)
    check(e.taskId===q.taskId&&e.stepId===q.stepId&&e.attemptId===q.attemptId&&digest(e.body)===e.sha256)
    return [e.evidenceId,e.kind,e.sha256]
  })
  return digest([q.issueId,q.attemptId,q.ownerId,q.outage,q.recoverySource,q.reason,q.remaining,q.assignmentHash,q.termsHash,q.resources,q.receipt,rows,proof])
}
function verify(b,t,w,q,ack){
  const r=q.receipt
  check(r&&ack.repairHash&&ack.repairHash===seal(b,q)&&same(w.resources,q.resources)&&
    q.candidates.some(m=>m.id===r.memberId&&m.name===r.to))
  if(r.memberId!==q.ownerId){
    const approval=t.transfers?.find(x=>x.id===r.approvalId)
    check(approval?.status==='approved'&&approval.decidedBy==='user'&&approval.to===r.memberId&&
      approval.from===q.ownerId&&approval.issueId===q.issueId&&ack.transferHash===transferHash(approval))
  }
  if(q.state==='accepted'){
    check(terms(w)===q.termsHash)
    if(q.outage&&q.recoverySource){
      check(same(q.recoverySource,w.recoverySource))
      previous(b,t,w)
    }
    if(w.continuation?.attemptId===q.attemptId)check(w.continuation.reason===q.reason&&
      w.continuation.remaining===(r.recheck?recheckScope(q):q.remaining))
  }
  if(!r.recheck){
    check(r.repairStepId===w.stepId)
    return
  }
  const child=one(b.steps,'stepId',r.repairStepId)
  check(child.repairFor===q.issueId&&child.ownerId===r.memberId&&child.assignmentId===r.assignmentId&&
    child.taskId===t.taskId&&child.kind==='work'&&same(child.resources,q.resources)&&
    w.dependsOn.some(d=>d.producerStepId===child.stepId))
  return child
}
function handoff(b,t,s){
  const q=one(b.issues,'issueId',s.repairFor),r=q.receipt
  check(t.l2===true&&q.taskId===t.taskId&&['accepted','resolved'].includes(q.state)&&r?.recheck)
  const parent=one(b.steps,'stepId',q.stepId),original=one(b.attempts,'attemptId',q.attemptId)
  const ack=one(b.attempts,'attemptId',r.attemptId),c=one(b.steps,'stepId',q.coordinateStepId)
  const proof=one(b.evidence,'evidenceId',r.evidenceId)
  check(verify(b,t,parent,q,ack)===s&&original.stepId===q.stepId&&original.taskId===t.taskId&&
    original.bindingRev===t.roster.find(x=>x.id===q.ownerId)?.rev&&
    (original.status==='blocked'&&original.deliveryState==='acknowledged'||stopped(b,original))&&
    c.kind==='coordinate'&&c.issueId===q.issueId&&c.taskId===t.taskId&&c.state==='succeeded'&&
    c.ownerId===q.plannerId&&ack.stepId===c.stepId&&ack.attemptId===c.activeAttemptId&&
    ack.status==='succeeded'&&ack.deliveryState==='acknowledged'&&ack.issueHash===r.inputHash&&
    ack.bindingRev===c.bindingRev&&ack.resultRef===c.evidenceId&&proof.evidenceId===c.evidenceId&&
    proof.stepId===c.stepId&&proof.taskId===t.taskId&&proof.attemptId===ack.attemptId&&
    proof.kind==='result'&&proof.sha256===c.resultHash&&digest(proof.body)===proof.sha256)
  const e=one(b.evidence,'evidenceId',q.partialId)
  return {issueId:q.issueId,stepId:q.stepId,reporter:q.reporter,reason:q.reason,
    originalAssignment:parent.revisedAssignment||parent.title,
    partialEvidenceId:e.evidenceId,sha256:e.sha256,partial:e.body}
}
module.exports={facts,target,route,handoff,stopped,verify,transferHash,previous}
