'use strict'
const {digest,need,now,event,one,binding,get}=require('./common')
const valid=ok=>need(ok,'STALE_SUBMISSION')
function description(w){
  return {stepId:w.stepId,ownerId:w.ownerId,assignment:w.revisedAssignment||w.title,
    acceptance:w.revisedAcceptance||w.acceptance,dependsOn:w.dependsOn.map(d=>d.producerStepId)}
}
function requirements(t){
  return {goal:t.amendment?.goal||t.goal,acceptance:t.amendment?.acceptance||t.acceptance}
}
function hash(t,h){
  const {planRev,contractRev,goal,acceptance,stepRequirements}=h
  return digest({taskId:t.taskId,planRev,contractRev,goal,acceptance,stepRequirements})
}
function record(b,t,steps,change){
  const history=t.planHistory??=[]
  const last=history.at(-1)
  if(last?.planRev===t.planRev)return
  if(last)valid(t.historyHash===digest(history)&&last.planRev<t.planRev)
  const d=t.decisions.at(-1)
  const origin=b.inbox.find(i=>i.inboxId===t.inboxId)
  const retained=steps.filter(w=>w.planRev!==t.planRev).map(w=>w.stepId)
  const changeInput=d&&b.inbox.find(i=>i.inboxId===d.conditionChange?.inboxId)
  const initial=!last&&!change&&t.initialGuidance?.length?one(b.corrections,'correctionId',t.initialGuidance.at(-1)):null
  const source=change?.sourceMessageId||changeInput?.sourceMessageId||initial?.sourceMessageId||
    (d&&b.messages.find(m=>m.taskId===t.taskId&&m.decisionId===d.decisionId&&m.senderId==='user')?.messageId)||
    (d?.conditionChange?.stepId&&b.messages.find(m=>m.stepId===d.conditionChange.stepId&&m.taskId===t.taskId&&m.channel==='answer')?.messageId)||origin?.sourceMessageId
  const row={planRev:t.planRev,previousPlanRev:last?.planRev??null,contractRev:t.contractRev,createdAt:now(),
    sourceMessageId:source,decisionMessageId:change?.decisionMessageId,
    correctionId:change?.correctionId,reason:change?.text||d?.reason||initial?.text||'首次编排',
    affectedStepIds:change?.affectedStepIds||steps.filter(w=>!retained.includes(w.stepId)).map(w=>w.stepId),
    retainedStepIds:retained,...requirements(t),stepRequirements:steps.map(description)}
  for(const w of steps)if(w.planRev!==t.planRev&&w.effectivePlanRev!==t.planRev){
    w.effectivePlanRev=t.planRev
    w.carry={from:t.planRev-1,hash:basis(w),resultContractRev:w.resultContractRev}
    w.stepRev++
  }
  row.requirementsHash=hash(t,row)
  history.push(structuredClone(row))
  t.historyHash=digest(history)
  event(b,'plan.version',{taskId:t.taskId,planRev:t.planRev,correctionId:row.correctionId,requirementsHash:row.requirementsHash})
}
// Never rewrite the version or identity of a running attempt. A sealed carry
// record covers every intervening local revision and the exact work basis.
function basis(s){
  return digest([s.taskId,s.stepId,s.planRev,s.ownerId,s.bindingRev,s.title,s.acceptance,s.domain,s.mode,s.assignmentId,
    s.revisedAssignment,s.revisedAcceptance,s.supplements,s.resources,s.dependsOn.map(d=>[d.producerStepId,d.requiredContractRev])])
}
function current(t,s){
  if(s.planRev===t.planRev)return true
  if(s.kind!=='work'||s.effectivePlanRev!==t.planRev||!s.carry||s.carry.hash!==basis(s)||
    t.historyHash!==digest(t.planHistory))return false
  const rows=t.planHistory.filter(x=>x.planRev>s.carry.from)
  return rows.length===t.planRev-s.carry.from&&rows.every(h=>h.retainedStepIds.includes(s.stepId)&&
    !h.affectedStepIds.includes(s.stepId)&&h.requirementsHash===hash(t,h))
}
function validate(b,t){
  if(!t.historyHash&&!t.planHistory&&!t.amendment)return
  valid(t.historyHash===digest(t.planHistory))
  const h=t.planHistory?.at(-1)
  if(h?.planRev===t.planRev){
    valid(h.requirementsHash===hash(t,h)&&h.contractRev===t.contractRev&&
      digest([h.goal,h.acceptance])===digest(Object.values(requirements(t))))
  }
  if(h?.correctionId&&h.planRev===t.planRev){
    const active=b.steps.filter(w=>w.taskId===t.taskId&&w.kind==='work'&&w.state!=='superseded')
    valid(digest(active.map(description))===digest(h.stepRequirements))
  }
  for(const r of t.planHistory||[])if(r.correctionId){
    const c=one(b.corrections,'correctionId',r.correctionId)
    const origin=one(b.messages,'messageId',r.sourceMessageId)
    require('./guidance').refs(b,{taskId:t.taskId,correctionIds:[c.correctionId]})
    for(const key of [c.project?.evidenceId,c.update?.deliveryEvidenceId]){
      const e=one(b.evidence,'evidenceId',key),s=one(b.steps,'stepId',e.stepId)
      valid(e.taskId===t.taskId&&s.syncId===c.correctionId&&e.kind==='result'&&s.state==='succeeded'&&
        s.evidenceId===key&&digest(e.body)===e.sha256&&s.resultHash===e.sha256)
    }
    valid(c.taskId===t.taskId&&origin.taskId===t.taskId&&origin.senderId==='user'&&origin.text===c.text&&
      origin.commandId===c.commandId&&c.appliedPlanRev===r.planRev&&r.reason===c.text&&c.sourceMessageId===origin.messageId)
  }
}
// The original design proof still covers only its own revision. A later
// correction must have a distinct, traceable authorization at every hop.
function followsDesign(b,t,rev){
  const rows=t.planHistory?.filter(h=>h.planRev>rev)||[]
  return rows.length===t.planRev-rev&&rows.every((h,i)=>{
    const c=b.corrections?.find(c=>c.correctionId===h.correctionId&&c.taskId===t.taskId)
    return c?.designDirection&&c.designDirection===(c.decisionMessageId||c.sourceMessageId)&&(c.baseRev??c.planRev)===rev+i&&h.previousPlanRev===rev+i&&h.planRev===c.appliedPlanRev
  })
}
function dependencies(steps,w,ids,affected,t){
  need(Array.isArray(ids)&&ids.length<steps.length&&new Set(ids).size===ids.length,'INVALID_DEPENDENCY')
  return ids.map(key=>{
    const dep=one(steps,'stepId',key)
    need(dep!==w,'INVALID_DEPENDENCY')
    return {edgeId:require('./common').id(),kind:'artifact',producerStepId:key,requiredStatus:'succeeded',
      requiredContractRev:affected.has(key)?t.contractRev:dep.resultContractRev||dep.carry?.resultContractRev||t.contractRev-1}
  })
}
function verifyGraph(steps){
  const visited=new Set(),stack=new Set()
  function visit(s){
    need(!stack.has(s),'DEPENDENCY_CYCLE')
    if(visited.has(s))return
    stack.add(s)
    for(const d of s.dependsOn)visit(one(steps,'stepId',d.producerStepId))
    stack.delete(s);visited.add(s)
  }
  steps.forEach(visit)
}
function amend(ctx,t,c,update){
  const {p,b}=ctx,flow=require('./flow'),contract=require('./contract')
  const steps=flow.workFor(b,t),all=flow.stepsOf(b,t)
  const affected=new Set(c.affectedStepIds)
  validate(b,t)
  need(!t.hold&&!t.designPending&&steps.length&&steps.every(w=>w.mode==='work'),'DECISION_PENDING')
  for(const w of steps){
    valid(current(t,w)&&binding(p,get(p,w.ownerId))===w.bindingRev)
    if(affected.has(w.stepId))need(!flow.active(w)&&!['blocked','terminated'].includes(w.state),'RECONCILE_REQUIRED')
  }
  need(!all.some(w=>['delivery','review','summary','handoff','coordinate'].includes(w.kind)&&flow.active(w)),'RECONCILE_REQUIRED')
  if(!t.planHistory)t.historyMissingBefore=t.planRev+1
  const prior=requirements(t)
  const instruction=c.answer?c.text+'\n用户裁决：'+c.answer:c.text
  const goal=c.level==='requirement'?(update.goal||prior.goal)+'\n用户修订：'+instruction:prior.goal
  t.amendment={goal,acceptance:[...(update.acceptance||prior.acceptance),'本版用户要求：'+instruction],correctionId:c.correctionId}
  t.planRev++;t.contractRev++
  c.appliedPlanRev=t.planRev
  delete t.activeSubmissionId;delete t.artifactSha256
  for(const w of steps){
    if(!affected.has(w.stepId)){
      const from=w.carry?.from??(t.planRev-1)
      w.effectivePlanRev=t.planRev
      w.carry={from,hash:basis(w),resultContractRev:w.carry?.resultContractRev||w.resultContractRev||t.contractRev-1}
      w.stepRev++
      continue
    }
    const change=update.changes?.find(x=>x.stepId===w.stepId)
    if(change?.dependsOn)w.dependsOn=dependencies(steps,w,change.dependsOn,affected,t)
    if(!w.correctionIds?.includes(c.correctionId))(w.correctionIds??=[]).push(c.correctionId)
    w.revisedAssignment=(change?.assignment||w.revisedAssignment||w.title)+'\n按本次纠正执行：'+instruction
    w.revisedAcceptance=change?.acceptance||w.revisedAcceptance||w.acceptance
    w.stepRev++;w.planRev=w.effectivePlanRev=t.planRev
    delete w.carry
    if(w.state==='succeeded'){
      (w.previousEvidence??=[]).push(w.evidenceId)
      // Completion supersedes the old interruption. Keep its evidence for
      // audit, but reopen against the exact result this revision replaces.
      w.continuation={attemptId:w.activeAttemptId,resultEvidenceId:w.evidenceId,resultHash:w.resultHash,
        reason:'已完成前一版。保留有效成果，按新派工仅补差，不重复执行。'}
      if(w.control)w.control.checkpoint={attemptId:w.activeAttemptId,completedRefs:[w.evidenceId],
        remaining:w.continuation.reason,impactEvidenceIds:[]}
      delete w.retryOf
      delete w.evidenceId;delete w.resultHash;delete w.resultContractRev;delete w.awaitingRelease
      w.activeAttemptId=null
      flow.transition(b,w,'waiting_dependency')
    }
    for(const d of w.dependsOn)if(affected.has(d.producerStepId))d.requiredContractRev=t.contractRev
  }
  verifyGraph(steps)
  for(const w of steps)for(const d of w.dependsOn){
    const producer=one(steps,'stepId',d.producerStepId)
    if(!affected.has(producer.stepId)&&d.artifactId===producer.evidenceId&&d.artifactId)d.artifactRev=producer.stepRev
  }
  for(const w of all){
    if(w.kind==='work'||['succeeded','superseded','terminated'].includes(w.state))continue
    if(['delivery','review','summary','handoff'].includes(w.kind)){
      flow.transition(b,w,'superseded')
    }else if(w.syncId===c.correctionId)w.effectivePlanRev=t.planRev
  }
  t.phase='executing'
  flow.insert(ctx,t,'delivery','核对最新要求及受影响的成果',steps)
  record(b,t,steps,c)
  contract.seal(t)
}
module.exports={followsDesign,current,validate,requirements,record,amend,description,basis}
