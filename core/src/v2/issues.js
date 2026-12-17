'use strict'
const {digest,need,id,now,str,event,evidence,one,get,binding}=require('./common')
const {safeText}=require('./context')
const requirements=require('./requirements')
const repair=require('../l2/repair')
const flow=()=>require('./flow')
const openFor=(b,t)=>(b.issues||[]).filter(x=>x.taskId===t.taskId&&x.state!=='resolved')
function details(raw){
  need(raw&&typeof raw==='object'&&!Array.isArray(raw),'INVALID_CONTROL')
  const reason=safeText(str(raw.reason,1000),true),remaining=safeText(str(raw.remaining,2400),true)
  need(reason&&remaining,'INVALID_CONTROL')
  return {reason,remaining}
}
function report(ctx,t,s,a,text,raw,verified){
  const {b,p}=ctx
  need(verified?.attemptId===a.attemptId&&verified.terminated===true&&['none','cleared'].includes(verified.effects)&&
    verified.evidence&&s.kind==='work'&&s.mode==='work'&&s.activeAttemptId===a.attemptId,'RECONCILE_REQUIRED')
  const issues=b.issues??=[]
  const existing=issues.find(x=>x.attemptId===a.attemptId)
  if(existing)return existing
  const partial=evidence(b,t.taskId,s.stepId,a.attemptId,text,'partial')
  const check=evidence(b,t.taskId,s.stepId,a.attemptId,safeText(verified.evidence,true),'reconciliation')
  const q={issueId:id(),issueRev:1,taskId:t.taskId,planRev:t.planRev,stepId:s.stepId,attemptId:a.attemptId,
    ownerId:s.ownerId,plannerId:t.roles.plannerId,state:'pending',...details(raw),createdAt:now(),
    partialId:partial.evidenceId,impactId:check.evidenceId}
  if(t.l2===true)Object.assign(q,repair.facts(ctx,t,s,a))
  need(q.plannerId===p.plannerId,'BINDING_CHANGED')
  s.issueId=q.issueId
  s.blockedReason=q.reason
  flow().transition(b,s,'blocked')
  q.stepRev=s.stepRev
  q.assignmentHash=digest(requirements.assignment(b,t,s))
  issues.push(q)
  const c=flow().insert(ctx,t,'coordinate',t.l2===true?'核对技术问题与补差人选':'核对技术问题与原人补差',[],q.plannerId)
  c.issueId=q.issueId;q.coordinateStepId=c.stepId
  event(b,'issue.opened',{taskId:t.taskId,stepId:s.stepId,issueId:q.issueId})
  flow().refresh(b,t)
  return q
}
function packet(b,t,c){
  const q=one(b.issues,'issueId',c.issueId),w=one(b.steps,'stepId',q.stepId)
  const a=one(b.attempts,'attemptId',q.attemptId)
  need(q.state==='pending'&&q.taskId===t.taskId&&q.planRev===t.planRev&&q.coordinateStepId===c.stepId&&
    w.state==='blocked'&&q.stepRev===w.stepRev&&a.stepId===w.stepId&&w.activeAttemptId===q.attemptId&&
    w.issueId===q.issueId&&q.ownerId===w.ownerId&&q.plannerId===c.ownerId,'STALE_REVISION')
  const assignment=requirements.assignment(b,t,w)
  need(digest(assignment)===q.assignmentHash,'STALE_SUBMISSION')
  if(t.l2===true){
    need(q.assignmentId===w.assignmentId&&digest([q.resources])===digest([w.resources]),'STALE_SUBMISSION')
    need(a.status==='blocked'&&a.deliveryState==='acknowledged'||repair.stopped(b,a),'RECONCILE_REQUIRED')
  }
  const proof=[q.partialId,q.impactId].map((key,i)=>{
    const e=one(b.evidence,'evidenceId',key)
    need(e.kind===(i?'reconciliation':'partial')&&e.taskId===t.taskId&&e.stepId===q.stepId&&
      e.attemptId===q.attemptId&&digest(e.body)===e.sha256,'EVIDENCE_CHANGED')
    return {kind:e.kind,text:e.body,sha256:e.sha256}
  })
  const data={...q,assignment,proof}
  if(t.l2===true&&q.outage)data.candidates=q.candidates.filter(m=>m.id===q.ownerId)
  return data
}
function validate(ctx,t,c,a,meta,declining=false){
  const {b,p}=ctx,q=one(b.issues,'issueId',c.issueId)
  need(a.issueHash===digest(packet(b,t,c))&&meta.issueId===q.issueId&&meta.issueRev===q.issueRev&&
    meta.stepId===q.stepId&&meta.attemptId===q.attemptId&&meta.planRev===q.planRev&&
    ['repair','escalate'].includes(meta.action)&&!meta.jobs&&(t.l2===true||!meta.to)&&!meta.blocked&&!meta.changesGoal&&
    !meta.changesPermissions&&!meta.changesAuthorization,'STALE_REVISION')
  const w=one(b.steps,'stepId',q.stepId)
  need(binding(p,get(p,w.ownerId))===w.bindingRev&&p.plannerId===q.plannerId,'BINDING_CHANGED')
  const target=t.l2===true&&!declining?repair.target(ctx,t,w,q,meta):null
  const escalate=meta.action==='escalate'||!(t.l2&&q.userRuling)&&b.issues.filter(x=>x.stepId===w.stepId).length>3
  return {q,w,target,escalate}
}
function accept(ctx,t,c,a,meta){
  // A transport outage is never authority for a transfer, even when
  // Delivery names another member. Escalate unresolved recovery to Project.
  const source=one(ctx.b.issues,'issueId',c.issueId)
  if(t.l2===true&&source.outage&&['repair','escalate'].includes(meta.action)&&
    (meta.action==='escalate'||meta.recheck||Object.hasOwn(meta,'to')&&meta.to!==source.reporter||
      one(ctx.b.steps,'stepId',source.stepId).l2RecoveryAttempted)){
    meta={...meta,action:'escalate'}
    delete meta.to;delete meta.recheck
  }
  const decision=validate(ctx,t,c,a,meta)
  const {q,w,target,escalate}=decision
  if(!escalate&&target&&target.id!==w.ownerId){
    const proposal={type:'repair',stepId:w.stepId,from:w.ownerId,to:target.id,reason:q.reason,issueId:q.issueId,meta}
    const request=require('../l2/consent').propose(ctx,t,proposal)
    q.state='awaiting_approval';q.approvalId=request.id
    a.transferHash=repair.transferHash(request)
    return
  }
  commit(ctx,t,c,a,meta,decision)
}
function decide(ctx,t,request,approve){
  const {b,p}=ctx,{id,type,stepId,from,to,issueId,meta}=request
  const q=one(b.issues,'issueId',issueId),c=one(b.steps,'stepId',q.coordinateStepId)
  const a=one(b.attempts,'attemptId',c.activeAttemptId),e=one(b.evidence,'evidenceId',c.evidenceId)
  need(t.l2===true&&typeof approve==='boolean'&&type==='repair'&&q.state==='awaiting_approval'&&
    t.transfers?.includes(request)&&request.decidedBy==='user'&&request.status===(approve?'approved':'rejected')&&
    q.approvalId===id&&a.transferHash===repair.transferHash(request)&&
    c.kind==='coordinate'&&c.state==='succeeded'&&c.issueId===q.issueId&&c.taskId===t.taskId&&
    c.planRev===t.planRev&&a.stepId===c.stepId&&a.status==='succeeded'&&a.deliveryState==='acknowledged'&&
    a.bindingRev===c.bindingRev&&c.bindingRev===binding(p,get(p,c.ownerId))&&
    e.kind==='result'&&e.attemptId===a.attemptId&&e.evidenceId===a.resultRef&&
    e.sha256===c.resultHash&&digest(e.body)===e.sha256,'STALE_REVISION')
  // Restore the exact packet sent to Delivery before checking its receipt.
  q.state='pending';delete q.approvalId
  const decision=validate(ctx,t,c,a,meta,!approve)
  need((!approve||decision.target?.id===to)&&decision.w.ownerId===from&&!decision.escalate,'STALE_REVISION')
  if(approve)commit(ctx,t,c,a,meta,decision,id)
  else{
    ;(q.declined??=[]).push({approvalId:id,memberId:to,attemptId:a.attemptId,stepId:c.stepId,at:now()})
    q.candidates=q.candidates.filter(x=>x.id!==to)
    const next=flow().insert(ctx,t,'coordinate','用户未同意换人，重新安排补差',[],q.plannerId)
    next.issueId=q.issueId;q.coordinateStepId=next.stepId;q.issueRev++
    event(b,'issue.declined',{taskId:t.taskId,issueId,stepId,memberId:to})
  }
  flow().refresh(b,t)
}
function commit(ctx,t,c,a,meta,{q,w,target,escalate},approvalId){
  const {b}=ctx
  q.receipt={stepId:c.stepId,attemptId:a.attemptId,evidenceId:c.evidenceId,at:now(),action:meta.action,
    issueRev:q.issueRev,planRev:q.planRev,inputHash:a.issueHash,...(approvalId?{approvalId}:{})}
  q.issueRev++
  const info={stepId:w.stepId,taskId:t.taskId,issueId:q.issueId}
  event(b,'issue.accepted',info)
  if(escalate){
    q.state='escalated';event(b,'issue.escalated',info)
    return
  }
  q.state='accepted'
  w.continuation={attemptId:q.attemptId,partialEvidenceId:q.partialId,remaining:q.remaining,reason:q.reason}
  w.retryOf=q.attemptId;w.activeAttemptId=null;w.proofRev=0
  w.feedback=one(b.evidence,'evidenceId',c.evidenceId).body
  if(t.l2===true){
    if(q.outage||q.userRuling&&repair.stopped(b,one(b.attempts,'attemptId',q.attemptId))){
      w.l2RecoveryAttempted=true
      if(q.recoverySource)w.recoverySource=structuredClone(q.recoverySource)
    }
    repair.route(ctx,t,w,q,a,target,meta.recheck===true)
  }
  delete w.blockedReason
  flow().transition(b,w,w.issuePaused||t.l2===true&&w.pauseAfterCheck?'paused':'waiting_dependency')
  if(t.l2===true)delete w.pauseAfterCheck
  delete w.issuePaused
}
// A later issue can share the final repair with an earlier one. Replay the
// edges from the first outstanding report instead of assuming a direct retry.
function checkRepair(b,t,w,a){
  const pending=openFor(b,t).filter(q=>q.stepId===w.stepId)
  if(t.l2===true&&w.repairFor)repair.handoff(b,t,w)
  if(!w.issueId&&!pending.length)return []
  const check=ok=>need(ok,'RECONCILE_REQUIRED')
  const find=(rows,field,value)=>{
    const matches=rows.filter(x=>x[field]===value)
    check(value&&matches.length===1)
    return matches[0]
  }
  const current=x=>x.taskId===t.taskId&&x.planRev===t.planRev
  const proof=(ref,attempt,kind)=>{
    const e=find(b.evidence,'evidenceId',ref)
    check(e.kind===kind&&e.taskId===t.taskId&&e.stepId===attempt.stepId&&
      e.attemptId===attempt.attemptId&&e.body&&digest(e.body)===e.sha256)
    return e
  }
  check(current(w)&&w.activeAttemptId===a.attemptId&&w.issueId&&pending.length&&
    a.retryOf&&a.retryOf===w.retryOf&&a.continuationOf&&a.continuationOf===w.continuation?.attemptId)
  const reports=new Map()
  for(const q of pending){
    const r=q.receipt,original=find(b.attempts,'attemptId',q.attemptId)
    const rev=t.l2===true?1+(q.declined?.length||0)+(q.earlierDecisions?.length||0):1
    check(q.issueId&&current(q)&&q.state==='accepted'&&(t.l2===true||q.ownerId===w.ownerId)&&q.plannerId===t.roles.plannerId&&
      q.issueRev===rev+1&&r?.action==='repair'&&r.issueRev===rev&&r.planRev===t.planRev&&
      r.stepId===q.coordinateStepId&&Number.isFinite(Date.parse(r.at))&&!reports.has(q.attemptId))
    const c=find(b.steps,'stepId',r.stepId),ack=find(b.attempts,'attemptId',r.attemptId)
    check(original.status==='blocked'&&original.deliveryState==='acknowledged'||(t.l2===true?repair.stopped(b,original):
      ['failed','cancelled'].includes(original.status)&&original.reconciliation?.terminated===true&&
      ['none','cleared'].includes(original.reconciliation.effects)&&original.reconciliation.attemptId===q.attemptId))
    check(current(c)&&c.kind==='coordinate'&&c.issueId===q.issueId&&c.ownerId===q.plannerId&&
      c.state==='succeeded'&&c.activeAttemptId===r.attemptId&&c.evidenceId===r.evidenceId&&
      current(ack)&&ack.stepId===c.stepId&&c.bindingRev&&ack.bindingRev===c.bindingRev&&ack.status==='succeeded'&&
      ack.deliveryState==='acknowledged'&&ack.resultRef===r.evidenceId&&ack.issueHash&&ack.issueHash===r.inputHash)
    check(proof(r.evidenceId,ack,'result').sha256===c.resultHash)
    proof(q.partialId,original,'partial')
    proof(q.impactId,original,'reconciliation')
    if(t.l2===true){
      const child=repair.verify(b,t,w,q,ack)
      if(child)check(child.state==='succeeded'&&require('../l2/review').approved(t,child))
    }
    reports.set(q.attemptId,q)
  }
  const attempts=b.attempts.filter(x=>x.stepId===w.stepId)
  const first=attempts.findIndex(x=>reports.has(x.attemptId))
  check(first>=0&&attempts.at(-1)===a&&new Set(attempts.map(x=>x.attemptId)).size===attempts.length)
  let retry,continuation,partialId,latest
  const initial=reports.get(attempts[first].attemptId)
  let owner=initial.ownerId,assignment=initial.assignmentId
  for(let i=first;i<attempts.length;i++){
    const x=attempts[i]
    const rev=t.l2===true?t.roster.find(r=>r.id===owner)?.rev:w.bindingRev
    check(current(x)&&rev&&x.bindingRev===rev&&x.ordinal===i+1&&x.attemptId)
    if(i>first)check(x.retryOf===retry&&x.continuationOf===continuation)
    if(x===a)break
    if(reports.has(x.attemptId)){
      latest=reports.get(x.attemptId)
      reports.delete(x.attemptId)
      if(t.l2===true){
        check(latest.ownerId===owner&&latest.assignmentId===assignment)
        if(!latest.receipt.recheck){
          owner=latest.receipt.memberId
          assignment=latest.receipt.assignmentId
        }
      }
      partialId=latest.partialId
      retry=continuation=x.attemptId
    }else if(x.status==='waiting'&&x.deliveryState==='acknowledged'){
      proof(x.partialEvidenceId,x,'partial')
      partialId=x.partialEvidenceId
      continuation=x.attemptId
    }else{
      const p=x.reconciliation
      check(['failed','cancelled','abandoned'].includes(x.status)&&p?.attemptId===x.attemptId&&
        p.terminated===true&&['none','cleared'].includes(p.effects)&&p.impactRefs?.length)
      proof(p.impactRefs[0],x,'reconciliation')
      retry=x.attemptId
    }
  }
  check(!reports.size&&latest?.issueId===w.issueId&&partialId===w.continuation.partialEvidenceId)
  if(t.l2===true)check(w.ownerId===owner&&w.assignmentId===assignment&&w.bindingRev===a.bindingRev)
  return pending
}
function resolved(b,t,w,a){
  for(const q of checkRepair(b,t,w,a)){
    q.state='resolved';q.issueRev++;q.resolvedAt=now();q.repairAttemptId=a.attemptId
    if(t.l2===true&&q.receipt.recheck){
      q.repairAttemptId=one(b.steps,'stepId',q.receipt.repairStepId).activeAttemptId
      q.recheckAttemptId=a.attemptId
    }
    event(b,'issue.resolved',{stepId:w.stepId,taskId:t.taskId,issueId:q.issueId})
  }
  delete w.issueId
  if(t.l2===true)delete w.recoverySource
}
// Only transport facts or a host verification can clear the impact gate.
async function issuesProof(options,s,a,detail,profile){
  if(['openai','deepseek'].includes(profile.kind)||profile.kind==='codex'&&s.access==='readOnly'&&a.proof?.threadSandbox==='readOnly')
    return {attemptId:a.attemptId,effects:'none',terminated:true,evidence:'host:completed-text-only-or-verified-readonly'}
  const proof=await options.verifyIssue?.(s,a,detail)
  if(proof?.attemptId===a.attemptId&&proof.terminated===true&&['none','cleared'].includes(proof.effects)&&proof.evidence)return proof
}
module.exports={issuesProof,details,report,packet,accept,decide,checkRepair,resolved,openFor}
