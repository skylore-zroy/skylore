'use strict'
const {need,digest}=require('./common')
const links=require('./supplements')

// The durable assignment and the linked inbox items are the sources.
// Never infer acceptance or supplements from a worker's reply or memory.
function assignment(b,t,w,rows=links.read(b,t)){
  const row=b.messages.find(m=>m.messageId===w.assignmentId)
  need(row&&row.channel==='assignment'&&row.taskId===t.taskId&&row.stepId===w.stepId&&
    row.recipientIds.length===1&&row.recipientIds[0]===w.ownerId&&row.text===w.title,'STALE_SUBMISSION')
  const supplements=links.entries(rows,w)
  return {...(t.adoption?{legacyInputs:w.legacyInputs,legacyInputHash:digest(t.adoption.manifest.references.filter(r=>w.legacyInputs?.includes(r.id)))}:{}),stepId:w.stepId,key:w.key,planRev:w.planRev,ownerId:w.ownerId,bindingRev:w.bindingRev,
    assignmentId:row.messageId,assignment:w.revisedAssignment||row.text,acceptance:w.revisedAcceptance||w.acceptance,mode:w.mode,domain:w.domain,
    ...(w.correctionIds?.length?{corrections:require('./guidance').refs(b,w)}:{}),
    supplements,feedback:w.feedback,remaining:w.continuation?.remaining,
    dependencies:w.dependsOn.map(d=>({stepId:d.producerStepId,contractRev:d.requiredContractRev}))}
}
function scope(b,t,selected){
  require('./contract').validate(b,t)
  const steps=b.steps.filter(w=>w.taskId===t.taskId&&w.kind==='work'&&w.state!=='superseded'&&
    (!selected||selected.has(w.stepId)))
  if(selected)need(selected.size===steps.length,'STALE_SUBMISSION')
  need(steps.length&&steps.every(w=>w.state==='succeeded'),'MISSING_EVIDENCE')
  const rows=links.read(b,t)
  const stepRequirements=steps.map(w=>{
    const a=b.attempts.find(x=>x.attemptId===w.activeAttemptId)
    if(w.carry||t.amendment)need(require('./plan-history').current(t,w),'STALE_SUBMISSION')
    const basis=assignment(b,t,w,rows)
    need(a&&a.stepId===w.stepId&&a.taskId===t.taskId&&a.planRev===w.planRev&&
      (!basis.supplements.length||a.assignmentHash&&a.bindingRev===w.bindingRev)&&
      (!a.assignmentHash||a.assignmentHash===digest(basis)),'STALE_SUBMISSION')
    return {...basis,stepRev:w.stepRev,contractRev:w.resultContractRev,attemptId:a.attemptId,evidenceId:w.evidenceId}
  })
  // Include dispositions even when no current step receives the old text.
  if(rows.some(x=>x.r.history.length))stepRequirements[0].supplementHistoryHash=t.supplementHash
  const acceptanceHash=digest({legacyManifestHash:t.adoption?.manifestHash,taskId:t.taskId,planRev:t.planRev,contractRev:t.contractRev,...require('./plan-history').requirements(t),...(t.amendment?{historyHash:t.historyHash}:{}),prerequisites:t.prerequisites,domains:t.domains,decisions:t.decisions,stepRequirements})
  return {stepRequirements,acceptanceHash}
}
function supplementRefs(basis){
  return basis.supplements.map(({text,...ref},index)=>({...ref,index,stepId:basis.stepId}))
}
module.exports={assignment,scope,supplementRefs}
