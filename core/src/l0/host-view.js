'use strict'

const {binding,position,board,one,need,get,digest}=require('../v2/common')
const {actions}=require('../v2/scheduler')
const {safeText}=require('../v2/context')
const {secret}=require('./state-files')
const {route,verifiedResult}=require('./host-recovery')

function pendingDecision(b,t){
  return !!t.hold?.requiresUser&&!t.hold.userAnswer||!!t.rulings?.some(r=>require('../l2/ruling').live(b,t,r))
}
function projectState(b){
  const attempts=[]
  let queued=0,paused=0,inFlight=0,needsReconcile=0
  const tasks=new Map(b.tasks.map(t=>[t.taskId,t]))
  const runs=new Map(b.attempts.map(a=>[a.attemptId,a]))
  for(const s of b.steps){
    const t=tasks.get(s.taskId)
    if(s.state==='paused'||s.awaitingRelease||t.paused&&s.state==='queued')paused++
    else if(s.state==='queued')queued++
    const retry=s.mailbox&&s.state==='queued'
    if(!retry&&!['starting','running','pausing','reconciling'].includes(s.state))continue
    const a=runs.get(retry?s.retryOf:s.activeAttemptId)
    if(!a){needsReconcile++;continue}
    const state=retry?'retry_wait':s.state==='reconciling'?'unknown':
      a.startEvidence?'started':a.dispatchAt?'sent':'sending'
    if(state==='unknown')needsReconcile++
    else if(!retry)inFlight++
    attempts.push({taskId:s.taskId,stepId:s.stepId,attemptId:a.attemptId,memberId:s.ownerId,recipientId:s.ownerId,
      messageId:a.messageId||t.inboxId,deliveryId:a.deliveryId||s.stepId,sessionId:a.sessionId||'unknown',
      instanceNumber:a.instanceNumber||1,routeRev:a.routeRev??0,state,lastProgressAt:Date.parse(a.lastActivityAt||a.claimedAt),
      ...(retry?{retryAt:Date.parse(s.mailbox.retryAt),waitReason:s.mailbox.reason}:{})})
  }
  return {attempts,queued,paused,inFlight,needsReconcile,pendingDecision:b.tasks.filter(t=>pendingDecision(b,t)).length}
}

function summary(db,config,viewId,draining,access){
  const {projectId,workerEpoch,root}=config
  const {p,b}=board(db,projectId,false)
  const counts=projectState(b)
  const members=p.members.map(m=>{
    const slots=[{sessionId:m.currentSessionId,instanceNumber:1},...require('../v2/instances').extras(m)]
    const instances=slots.map(({sessionId,instanceNumber})=>{
      const run=counts.attempts.find(x=>x.memberId===m.id&&x.sessionId===sessionId)
      return {sessionId,number:instanceNumber,state:run?.state||'idle',taskId:run?.taskId,stepId:run?.stepId}
    })
    return {id:m.id,name:m.name,role:m.role,provider:m.provider,access:access?.(m),bindingRev:binding(p,m),
      position:position(p,m),instanceCount:instances.length,instances}
  })
  // Do not reread transcripts when only output or progress changed. The
  // monitor fetches a fresh task on a possible decision, failure or delivery.
  const signals=new Map()
  for(const s of b.steps)if(['failed','reconciling','blocked'].includes(s.state)||
    s.state==='queued'&&s.ownerId===p.leaderId){
    if(!signals.has(s.taskId))signals.set(s.taskId,[])
    signals.get(s.taskId).push([s.stepId,s.stepRev,s.state,s.activeAttemptId])
  }
  const tasks=b.tasks.slice(-60).map(t=>({taskId:t.taskId,phase:t.phase,paused:!!t.paused,planRev:t.planRev,l2:!!t.l2,
    ...(t.caller?{caller:t.caller,displayNo:t.displayNo,
      wakeRevision:digest([t.phase,t.planRev,t.paused,t.hold?.decisionId,pendingDecision(b,t),signals.get(t.taskId),
        t.rulings?.map(r=>[r.id,r.status])]).slice(0,24)}:{})}))
  return {projectId,workerEpoch,projectRev:db.revision,scopeRev:b.scopeRev,viewId,root,managerId:p.leaderId,
    name:p.name,asOf:Date.now(),stale:false,state:draining?'draining':counts.needsReconcile?'needs_reconcile':'ready',
    members,tasks,...counts}
}

// A direct review and its diagnostic mail belong to the same work attempt.
// Keep separate work attempts distinct, even if the error code is identical.
function incident(b,t,s){
  const source=s.l2Mail?.sourceId?b.steps.find(x=>x.taskId===t.taskId&&x.stepId===s.l2Mail.sourceId):s
  if(!source)return
  if(source.kind==='review'&&source.submissionId){
    const sub=t.submissions?.find(x=>x.submissionId===source.submissionId)
    if(sub?.route==='direct'){
      const proof=sub.evidenceManifest?.find(x=>x.stepId===sub.sourceStepId)
      if(proof?.attemptId)return proof.attemptId
    }
  }
  if(s.l2Mail?.attemptId)return s.l2Mail.attemptId
  let a=b.attempts.find(x=>x.attemptId===s.activeAttemptId)
  const seen=new Set()
  while(a?.retryOf&&!seen.has(a.attemptId)){
    seen.add(a.attemptId)
    const prior=b.attempts.find(x=>x.attemptId===a.retryOf&&x.taskId===t.taskId&&x.stepId===s.stepId)
    if(!prior||prior.deliveryState!=='not_sent')break
    a=prior
  }
  return a?.attemptId
}
function taskRead(db,pid,taskId,canVerify){
  const ctx=route(board(db,pid,false),taskId)
  const {p,b}=ctx,t=one(b.tasks,'taskId',taskId)
  const attempts=b.attempts.filter(a=>a.taskId===taskId&&!a.local).map(a=>({
    attemptId:a.attemptId,stepId:a.stepId,memberId:a.memberId,sessionId:a.sessionId,routeRev:a.routeRev,
    instanceNumber:a.instanceNumber||1,status:a.status,access:a.access,deliveryId:a.deliveryId,deliveryState:a.deliveryState,workerEpoch:a.workerEpoch,
    retryOf:a.retryOf,reason:a.reason,claimedAt:a.claimedAt,preparingAt:a.preparingAt,
    dispatchAt:a.dispatchAt,finishedAt:a.finishedAt
  }))
  const steps=b.steps.filter(s=>s.taskId===taskId).map(s=>{
    const m=get(p,s.ownerId),pin=t.roster.find(r=>r.id===m.id)
    const expected={stepRev:s.stepRev,planRev:s.planRev,bindingRev:s.bindingRev,attemptId:s.activeAttemptId,proofRev:s.proofRev}
    const allowedActions=binding(p,m)===s.bindingRev?actions(s).filter(op=>op!=='attempt.reconcile'||canVerify):[]
    if(t.caller&&require('../l2/caller').local(t,s))
      return {stepId:s.stepId,kind:s.kind,state:s.state,source:s.kind==='summary'?'handoff':'caller',expected,resultHash:s.resultHash}
    return {stepId:s.stepId,kind:s.kind,state:s.state,memberId:m.id,sessionId:s.instanceSessionId||pin?.sessionId,routeRev:pin?.routeRev,
      ...(['reconciling','failed','blocked'].includes(s.state)?{incidentId:incident(b,t,s)}:{}),
      attemptId:s.activeAttemptId,expected,allowedActions,resultHash:s.resultHash}
  })
  const final=b.steps.findLast(s=>s.taskId===taskId&&s.state==='succeeded'&&['summary','answer'].includes(s.kind))
  let result
  if(final){
    need(verifiedResult(b,final),'RECONCILE_REQUIRED')
    result=one(b.evidence,'evidenceId',final.evidenceId).body
  }else if(t.phase==='answered')result=b.messages.findLast(m=>m.taskId===taskId&&m.local&&m.channel==='answer')?.text
  if(result)result=secret.test(result)?'[敏感内容已隐藏]':safeText(result,true)
  return {...(t.l2?require('../l2/service').inspect(ctx,t):{}),
    ...(t.caller?{caller:t.caller,projectRequests:require('../l2/caller').requests(ctx,t),
      decisionQuestion:t.hold?.requiresUser&&!t.hold.userAnswer&&!secret.test(t.hold.reason)?t.hold.reason:undefined}:{}),
    taskId:t.taskId,phase:t.phase,paused:!!t.paused,planRev:t.planRev,decisionId:t.hold?.decisionId,
    pendingDecision:pendingDecision(b,t),steps,attempts,result}
}
module.exports={summary,taskRead}
