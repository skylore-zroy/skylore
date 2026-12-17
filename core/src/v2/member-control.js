'use strict'
const {id,now,str,need,one,event,digest,message,evidence}=require('./common')
const flow=require('./flow'),memory=require('./context')
const guidance=require('./guidance')
const pending=s=>['requested','reconciling'].includes(s.control?.status)
const stopping=s=>pending(s)&&s.control.attemptId===s.activeAttemptId
function options(s){
  if(pending(s))return s.state==='reconciling'?['attempt.reconcile']:[]
  if(s.state==='terminated')return []
  if(s.awaitingRelease||s.state==='paused')return ['step.continue','step.interrupt','step.terminate']
  if(['starting','running','queued','waiting_dependency','waiting_decision'].includes(s.state)&&!s.pausePending)
    return ['step.pause','step.interrupt','step.terminate']
}
function target(s,x,required){
  if(required||x.memberId!=null||x.taskId!=null)
    need(x.memberId===s.ownerId&&s.taskId===x.taskId,'INVALID_TARGET')
}
function claimDraft({b,p},s,x,cid,workspace){
  if(x.draftId==null&&x.draftRev==null)return {}
  const d=one(b.drafts,'draftId',x.draftId)
  const key={surface:'step',intent:'correction',memberId:s.ownerId,bindingRev:s.bindingRev,taskId:s.taskId,stepId:s.stepId}
  need(d.workspace===workspace&&digest(d.key)===digest(key)&&d.draftRev===x.draftRev,'STALE_REVISION')
  if(d.submitted)throw Object.assign(Error('纠正已登记，请查回原命令'),{code:'DRAFT_CLAIMED',originalCommandId:d.submitted})
  need(d.text===x.text,'STALE_REVISION')
  d.submitted=cid;d.text=''
  return {draftId:d.draftId,draftKey:key,acceptedDraftRev:d.draftRev,bindingRev:s.bindingRev}
}
function receipt({p},s){
  return {projectId:p.id,taskId:s.taskId,stepId:s.stepId,memberId:s.ownerId,state:s.state,stepRev:s.stepRev,
    controlId:s.control.controlId,correctionId:s.control.correctionId}
}
function request(ctx,t,s,op,x,cid,workspace){
  const {p,b}=ctx,correct=op==='step.interrupt'
  const text=str(x.text??(correct?'':op==='step.pause'?'暂停':'终止'),correct?16000:2400)
  if(correct)need(x.after===undefined||['pause','continue_if_safe'].includes(x.after),'INVALID_INPUT')
  const draft=correct?claimDraft(ctx,s,x,cid,workspace):{}
  const inFlight=flow.active(s)
  const c={controlId:id(),action:op,status:'requested',commandId:cid,attemptId:s.activeAttemptId,requestedAt:now(),
    checkpoint:s.control?.checkpoint}
  const row=message(p,b,'user',text,{taskId:s.taskId,stepId:s.stepId,planRev:t.planRev,channel:'control',
    commandId:cid,controlId:c.controlId,action:op,recipientIds:[s.ownerId]})
  s.control=c;s.stepRev++;t.controlAt=s.changedAt=row.createdAt
  s.intervention={messageId:row.messageId,text,sha256:digest(text),planRev:t.planRev,stepId:s.stepId}
  if(correct)c.correctionId=guidance.record(ctx,t,s,row,x)
  event(b,'control.requested',{...receipt(ctx,s),commandId:cid,action:op,attemptId:c.attemptId})
  if(!inFlight)settle(ctx,t,s)
  flow.refresh(b,t)
  return {...receipt(ctx,s),...draft}
}
// Abort is not a termination receipt. Keep the reservation until the owner
// exits and the existing reconciliation channel verifies external effects.
function stopped(b,s,a,late){
  const c=s.control
  c.status='reconciling'
  const messages=b.messages.filter(m=>m.attemptId===a.attemptId&&m.streamId)
  const raw=late||messages.findLast(m=>m.channel==='answer')?.text||messages.at(-1)?.text
  for(const m of messages)if(!m.sealed)memory.seal(b,m,'interrupted')
  const body=raw&&memory.safeText(raw,true).trim()
  if(body){
    const e=evidence(b,s.taskId,s.stepId,a.attemptId,body,'partial')
    a.partialEvidenceId=e.evidenceId
    s.continuation={attemptId:a.attemptId,partialEvidenceId:e.evidenceId,reason:'用户干预，片段仅作核查依据',
      remaining:'按最新有效指导核对中断位置，仅处理剩余事项。'}
  }
  c.reason='原轮次已中断，等待核实终止及写入影响'
  event(b,'control.reconciling',{taskId:s.taskId,stepId:s.stepId,attemptId:a.attemptId,controlId:c.controlId})
}
function settle(ctx,t,s,a){
  const {b}=ctx,c=s.control
  const terminate=c.action==='step.terminate'
  const prior=c.checkpoint
  c.status=terminate?'terminated':'paused'
  c.settledAt=now()
  delete c.reason
  const completedRefs=[...new Set([...(prior?.completedRefs||[]),...s.dependsOn.map(d=>d.artifactId),s.evidenceId].filter(Boolean))]
  c.checkpoint={attemptId:a?.attemptId||prior?.attemptId||c.attemptId,
    partialEvidenceId:a?.partialEvidenceId||s.continuation?.partialEvidenceId||prior?.partialEvidenceId,
    completedRefs,remaining:terminate?'':s.continuation?.remaining||s.title,
    impactEvidenceIds:[...new Set([...(prior?.impactEvidenceIds||[]),...(a?.reconciliation?.impactRefs||[])])]}
  if(a){
    s.retryOf=a.attemptId;s.activeAttemptId=null
    delete s.startedAt
  }
  if(terminate){
    delete s.mailbox;delete s.awaitingRelease
    flow.transition(b,s,'terminated')
    guidance.terminate(ctx,t,s)
  }else{
    if(s.awaitingRelease&&c.action==='step.interrupt'){
      delete s.awaitingRelease;delete s.evidenceId;delete s.resultHash;delete s.resultContractRev
      s.activeAttemptId=null
    }
    if(!s.awaitingRelease)flow.transition(b,s,'paused')
    if(c.correctionId)guidance.ready(ctx,t,s,c)
  }
  event(b,'control.'+c.status,{...receipt(ctx,s),attemptId:c.attemptId})
}
function resume(ctx,t,s,x,cid){
  const {b}=ctx
  need(!t.paused&&!pending(s)&&s.control?.status==='paused','STALE_REVISION')
  require('./intervention').record(ctx,t,s,'step.continue',x.text)
  s.control={...s.control,action:'step.continue',status:'continued',commandId:cid,controlId:id(),
    requestedAt:now(),settledAt:now()}
  if(s.awaitingRelease){delete s.awaitingRelease;s.stepRev++}
  else flow.transition(b,s,'waiting_dependency')
  event(b,'control.continued',{...receipt(ctx,s),commandId:cid})
  flow.refresh(b,t)
  return receipt(ctx,s)
}
module.exports={pending,stopping,options,target,request,stopped,settle,resume,receipt}
