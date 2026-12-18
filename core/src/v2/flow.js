'use strict'
const core=require('../core')
const {need,id,now,str,one,digest,binding,get,position,event,message,evidence}=require('./common')
const {safeText}=require('./context')
const requirements=require('./requirements')
const contract=require('./contract')
const design=require('./design')
const conditions=require('./conditions')
const supplements=require('./supplements')
const trace=require('./trace')
const issues=require('./issues')
const history=require('./plan-history')
const review=require('../l2/review')
const seat={projectSync:'agent',deliverySync:'planner',coordinate:'planner',brief:'agent',answer:'agent',resolve:'agent',plan:'planner',work:'worker',delivery:'planner',
  l2Delivery:'planner',l2Worker:'worker',l2Advisor:'advisor',l2Project:'agent',l2Review:'review',projectRepair:'agent',
  review:'review',handoff:'planner',summary:'agent'}
const active=s=>['starting','running','reconciling','pausing'].includes(s.state)
const stepsOf=(b,t)=>b.steps.filter(s=>s.taskId===t.taskId)
const owner=(p,kind)=>({agent:p.leaderId,planner:p.plannerId,review:p.reviewerId})[seat[kind]]
const success=s=>s.state==='succeeded'
function insert({p,b},t,kind,title,deps=[],mid=owner(p,kind),l2Review){
  // Both the initial plan and a local amendment install a delivery checkpoint.
  if(t.l2===true&&kind==='delivery'&&!l2Review&&!t.designPending&&deps.length&&deps.every(x=>x.kind==='work'))
    return review.plan({p,b},t,deps)
  const m=get(p,mid)
  need(t.roster.some(x=>x.id===mid&&x.rev===binding(p,m))&&position(p,m)===seat[kind],'BINDING_CHANGED')
  const s={taskId:t.taskId,stepId:id(),kind,title,ownerId:mid,bindingRev:binding(p,m),access:core.memberAccess(p,m),
    state:deps.length?'waiting_dependency':'queued',planRev:t.planRev,stepRev:1,activeAttemptId:null,proofRev:0,
    dependsOn:deps.map(x=>({edgeId:id(),kind:'artifact',producerStepId:x.stepId,requiredContractRev:x.resultContractRev||x.carry?.resultContractRev||t.contractRev,requiredStatus:'succeeded'})),blockers:[]}
  if(t.l2===true&&l2Review){
    s.l2Review=l2Review
    s.resources={writes:[],environments:[]}
  }
  b.steps.push(s)
  const e=event(b,deps.length?'step.waiting':'step.queued',{taskId:t.taskId,stepId:s.stepId})
  s.readySeq=deps.length?null:b.rev
  s.createdAt=s.changedAt=e.at
  if(!deps.length)s.readyAt=e.at
  if(kind!=='work')trace.mark(b,s,null,deps.length?'dependency.wait':'ready')
  if(t.stageGuidance)require('./guidance').inherit(b,t,s)
  return s
}
function link(ctx,i){
  const {p,b}=ctx
  need(i.state==='received','STALE_REVISION')
  if(i.intent==='supplement'){
    const t=one(b.tasks,'taskId',i.taskId)
    need(t.planRev===i.planRev&&!['delivery_ready','delivered','answered'].includes(t.phase),'STALE_REVISION')
    need(!t.hold&&!t.changeGate&&!t.question,'DECISION_PENDING')
    i.linkedTaskId=t.taskId
    if(i.stepId){
      const s=one(b.steps,'stepId',i.stepId)
      need(s.taskId===t.taskId&&s.kind==='work'&&s.ownerId===i.memberId&&s.stepRev===i.stepRev&&s.bindingRev===i.bindingRev&&history.current(t,s),'STALE_REVISION')
      if(s.mode==='work'&&s.state==='running'){
        conditions.local(i.text)
        i.state='deferred';i.inboxRev++
        one(b.messages,'messageId',i.sourceMessageId).taskId=t.taskId
        event(b,'inbox.deferred',{taskId:t.taskId,stepId:s.stepId,inboxId:i.inboxId})
        return t.taskId
      }
      need(
        ['queued','waiting_dependency','paused'].includes(s.state),'STALE_REVISION')
      supplements.prepare(b,t,i)
      i.state='linked';i.inboxRev++
      one(b.messages,'messageId',i.sourceMessageId).taskId=t.taskId
      supplements.attach(b,t,i,s)
      event(b,'inbox.linked',{taskId:t.taskId,stepId:s.stepId,inboxId:i.inboxId})
      return t.taskId
    }
    need(!issues.openFor(b,t).length,'RECONCILE_REQUIRED')
    // Never alter an in-flight prompt. Send the change to the manager for a decision.
    t.pending.push(i.text)
    t.hold={decisionId:id(),inboxId:i.inboxId,reason:i.text,requiresUser:true,kind:'change'}
    t.phase='waiting_decision'
  }else{
    const question=i.intent==='question'
    const t={taskId:id(),displayNo:question?null:'T'+String(1+b.tasks.filter(t=>!t.question).length).padStart(2,'0'),
      inboxId:i.inboxId,question,goal:i.text,title:i.text.slice(0,96),phase:'clarify',planRev:1,contractRev:1,
      acceptance:[],decisions:[],proposals:[],pending:[],submissions:[],roles:core.projectRoles(p),
      roster:p.members.map(m=>({id:m.id,rev:binding(p,m)})),createdAt:now()}
    if(p.l2===true&&!question)t.l2=true
    b.tasks.push(t)
    i.linkedTaskId=t.taskId
    if(question&&require('./intervention').localQuestion(i.text))i.local=true
    else insert(ctx,t,question?'answer':'brief',i.text)
  }
  one(b.messages,'messageId',i.sourceMessageId).taskId=i.linkedTaskId
  i.state=i.intent==='question'?'queued':'linked'
  i.inboxRev++
  event(b,'inbox.linked',{taskId:i.linkedTaskId,inboxId:i.inboxId})
  return i.linkedTaskId
}
function transition(b,s,state){
  if(s.state===state)return
  s.state=state;s.stepRev++;s.changedAt=now()
  event(b,'step.'+state,{stepId:s.stepId,taskId:s.taskId,stepRev:s.stepRev})
  if(state==='queued'){s.readySeq=b.rev;s.readyAt=s.changedAt;trace.mark(b,s,null,'ready')}
  if(state==='waiting_dependency')trace.mark(b,s,null,'dependency.wait')
}
function artifact(b,t,d){
  const x=b.steps.find(y=>y.taskId===t.taskId&&y.stepId===d.producerStepId)
  if(!x||x.awaitingRelease||!success(x)||x.resultContractRev!==d.requiredContractRev||!x.evidenceId)return
  const e=b.evidence.find(v=>v.evidenceId===x.evidenceId)
  if(e?.kind==='result'&&e.taskId===x.taskId&&e.stepId===x.stepId&&e.attemptId===x.activeAttemptId&&
    e.sha256===x.resultHash&&digest(e.body)===e.sha256)return x
}
function ready(b,t,s){
  // Let a direct reply reach its recipient before a terminal summary
  // retires the task's permit. Failed or uncertain letters stay inspectable.
  if(t.l2&&s.kind==='summary'&&b.steps.some(x=>x.taskId===t.taskId&&x.l2Mail&&
    ['queued','running','starting'].includes(x.state)))return false
  return dependenciesReady(b,t,s)
}
function dependenciesReady(b,t,s){
  return s.dependsOn.every(d=>{
    const x=artifact(b,t,d)
    return x&&x.evidenceId===d.artifactId&&x.stepRev===d.artifactRev&&x.resultHash===d.sha256&&
      (t.l2!==true||review.released(b,t,s,x))
  })
}
// A manager supplement can arrive even before the initial brief is claimed.
// Only the brief may pass that hold, and its resolution waits for the result.
function allowed(t,s){
  if(!require('./guidance').allowed(t,s)||t.paused||t.adoption&&t.adoption.state!=='started')return false
  if(t.hold?.kind==='legacyRework')return s.kind==='projectRepair'&&s.stepId===t.hold.projectStepId
  // A direct clarification can inform the pending decision. It cannot
  // release the hold, accept a change or resume a paused work item.
  if(t.l2&&s.l2Mail?.type==='consult'&&(s.l2Mail.returnReceipt||s.l2Mail.projectQuestion))return true
  if(s.kind==='coordinate'&&t.hold?.kind==='change')return true
  if(t.designPending&&['delivery','review','handoff','summary'].includes(s.kind))return false
  if(t.designPending&&s.kind==='work'&&s.mode!=='proposal')return false
  return !t.hold||t.hold.kind==='correction'||t.hold.kind!=='supplement'&&(s.kind==='resolve'||s.mode==='proposal'||
    s.kind==='brief'&&t.hold.kind==='change')
}
function refresh(b,t){
  const steps=stepsOf(b,t)
  for(const s of steps){
    if(!['queued','waiting_dependency','waiting_decision'].includes(s.state))continue
    if(t.paused)continue
    if(!allowed(t,s)){
      transition(b,s,'waiting_decision');continue
    }
    if(s.kind==='resolve'&&issues.openFor(b,t).length){
      s.blockers=[{code:'pending_issue'}];transition(b,s,'waiting_dependency');continue
    }
    const pending=s.kind==='resolve'?steps.filter(x=>active(x)||
      (x.kind==='brief'||x.mode==='proposal')&&!success(x)&&!['superseded','blocked'].includes(x.state)):[]
    if(pending.length){
      s.blockers=[{code:'pending_result',stepIds:pending.map(x=>x.stepId)}]
      transition(b,s,'waiting_dependency');continue
    }
    const blocked=[]
    for(const dep of s.dependsOn){
      const x=artifact(b,t,dep)
      if(!x||t.l2===true&&!review.released(b,t,s,x)){
        delete dep.artifactId;delete dep.sha256;delete dep.artifactRev;delete dep.actualContractRev
        blocked.push(dep.producerStepId)
      }else{
        dep.artifactId=x.evidenceId
        dep.sha256=x.resultHash
        dep.artifactRev=x.stepRev
        dep.actualContractRev=x.resultContractRev
      }
    }
    s.blockers=blocked.length?[{code:'needs_result',stepIds:blocked}]:[]
    if(!blocked.length&&t.l2===true)review.readyItem(b,t,s)
    transition(b,s,blocked.length?'waiting_dependency':'queued')
  }
}
function installPlan(ctx,t,jobs,origin){
  const {p,b}=ctx
  need(Array.isArray(jobs)&&jobs.length&&jobs.length<=32,'INVALID_PLAN')
  const proposals=jobs.filter(j=>j.mode==='proposal')
  if(t.designPending||proposals.length){
    // Never run an implementation sibling while any design question is open.
    t.designPending=true
    t.contractFrozen=false
    const domains=[...new Set(t.domains)]
    const named=proposals.some(j=>j.domain)
    contract.coverage(t,proposals.map((j,i)=>({owner:j.to,domain:named?j.domain:domains[i]})))
    need(proposals.every(j=>!j.dependsOn?.length),'INVALID_DEPENDENCY')
  }
  // Prior evidence is reusable only for a frozen, unaffected, identical branch.
  // A changed producer invalidates the complete downstream closure.
  const retained=workFor(b,t).filter(success)
  const invalid=[]
  for(const x of retained){
    const j=jobs.find(j=>(j.key||j.to)===x.key)
    need(artifact(b,t,{producerStepId:x.stepId,requiredContractRev:x.resultContractRev})&&
      binding(p,get(p,x.ownerId))===x.bindingRev&&ready(b,t,x),'STALE_ARTIFACT')
    if(!j&&x.supplements?.length||j&&(j.mode==='proposal'||j.task!==x.title||j.to!==get(p,x.ownerId).name||
      (j.acceptance||(t.l2===true?j.task:null))!==x.acceptance||j.domain!==x.domain||
      t.adoption&&(digest(j.legacyInputs||[])!==digest(x.legacyInputs||[])||digest([require('./resources').scope(j)])!==digest([x.resources]))||
      digest(j.dependsOn||[])!==digest(x.dependsOn.map(d=>one(retained,'stepId',d.producerStepId).key))))invalid.push(x.key)
  }
  if(invalid.length){
    const ids=closure(retained,invalid)
    for(const x of retained)if(ids.includes(x.stepId))transition(b,x,'superseded')
  }
  const saved=retained.filter(success)
  const assigned=new Map()
  for(const job of jobs){
    const key=str(job.key||job.to,80)
    const m=one(p.members,'name',job.to)
    need(!assigned.has(key)&&position(p,m)==='worker'&&core.boundRoom(p,m),'INVALID_PLAN')
    const prior=saved.find(x=>x.key===key)
    if(prior){assigned.set(key,prior);continue}
    const s=insert(ctx,t,'work',str(job.task,2400),[],m.id)
    s.key=key
    if(t.l2&&job.mode!=='proposal'){
      need(job.reviewRoute==null||['direct','delivery'].includes(job.reviewRoute),'INVALID_PLAN')
      s.reviewRoute=job.reviewRoute??'direct'
    }
    if(t.adoption){
      const inputs=[...t.adoption.manifest.reuse,...t.adoption.manifest.remaining]
      s.legacyInputs=job.legacyInputs??inputs.map(x=>x.id)
      need(Array.isArray(s.legacyInputs)&&s.legacyInputs.every(k=>inputs.some(x=>x.id===k)),'STALE_ARTIFACT')
    }
    s.resources=require('./resources').scope(job)
    if(job.alternates){
      need(s.mode!=='proposal'&&job.mode!=='proposal'&&Array.isArray(job.alternates)&&job.alternates.length<=16,'INVALID_PLAN')
      s.alternates=job.alternates.map(name=>{
        const other=one(p.members,'name',name)
        need(position(p,other)==='worker'&&core.boundRoom(p,other)&&
          t.roster.some(r=>r.id===other.id&&r.rev===binding(p,other)),'INVALID_PLAN')
        return other.id
      })
    }
    if(job.domain)s.domain=str(job.domain,80000)
    else if(job.mode==='proposal')s.domain=[...new Set(t.domains)][proposals.indexOf(job)]
    s.mode=job.mode==='proposal'?'proposal':'work'
    s.acceptance=job.acceptance?str(job.acceptance,800):t.l2===true&&s.mode==='work'?s.title:null
    assigned.set(key,s)
  }
  for(const x of saved)if(!assigned.has(x.key))assigned.set(x.key,x)
  const tasks=[...assigned.values()]
  for(const [i,j] of jobs.entries()){
    const s=tasks[i],deps=j.dependsOn||[]
    if(success(s))continue
    need(Array.isArray(deps)&&deps.length<=tasks.length&&new Set(deps).size===deps.length,'INVALID_DEPENDENCY')
    s.dependsOn=deps.map(k=>{
      need(assigned.has(k),'INVALID_DEPENDENCY')
      return {edgeId:id(),kind:'artifact',producerStepId:assigned.get(k).stepId,requiredContractRev:assigned.get(k).resultContractRev||t.contractRev,requiredStatus:'succeeded'}
    })
    const hand=message(p,b,origin.ownerId,s.title,{taskId:t.taskId,stepId:s.stepId,channel:'assignment',recipientIds:[s.ownerId],
      deliveries:[{deliveryId:id(),at:now(),recipientId:s.ownerId,state:'not_sent'}]})
    s.assignmentId=hand.messageId
  }
  if(t.adoption&&!proposals.length){
    for(const item of t.adoption.manifest.remaining){
      const assigned=tasks.filter(s=>s.ownerId===item.ownerId&&s.legacyInputs?.includes(item.id))
      need(assigned.length&&!assigned.some(s=>s.alternates?.length),'INVALID_PLAN')
      if(item.waitFor)need(assigned.every(s=>s.dependsOn.some(d=>tasks.some(w=>w.stepId===d.producerStepId&&w.ownerId===item.waitFor))||
        t.adoption.manifest.reuse.some(r=>r.ownerId===item.waitFor)),'INVALID_DEPENDENCY')
    }
  }
  const visited=new Set()
  const visit=(s,path)=>{
    need(!path.has(s),'DEPENDENCY_CYCLE')
    if(visited.has(s))return
    for(const d of s.dependsOn)visit(one(tasks,'stepId',d.producerStepId),new Set([...path,s]))
    visited.add(s)
  }
  for(const s of tasks)visit(s,new Set())
  if(proposals.length)origin.proposalIds=tasks.filter(x=>x.mode==='proposal').map(x=>x.stepId)
  contract.seal(t)
  insert(ctx,t,'delivery','核对交付依据和完整性',tasks)
  t.phase=t.designPending?'design':'executing'
  supplements.remap(ctx,t,transition)
  require('./intervention').applyWaits(ctx,t,tasks,jobs)
  history.record(b,t,tasks)
  for(const s of tasks)if(s.state==='queued'&&!s.dependsOn.length)trace.mark(b,s,null,'ready')
}
function workFor(b,t){return stepsOf(b,t).filter(x=>x.kind==='work'&&x.state!=='superseded')}
function closure(steps,keys){
  need(Array.isArray(keys)&&keys.length&&keys.every(k=>steps.some(x=>x.key===k)),'INVALID_SCOPE')
  const ids=new Set(steps.filter(x=>keys.includes(x.key)).map(s=>s.stepId))
  for(let i=0;i<steps.length;i++)for(const s of steps)if(s.dependsOn.some(d=>ids.has(d.producerStepId)))ids.add(s.stepId)
  return [...ids]
}
function reopen(ctx,t,keys,reason){
  const {b}=ctx,workers=workFor(b,t),ids=closure(workers,keys)
  need(!workers.some(active),'RECONCILE_REQUIRED')
  t.reworkCount=(t.reworkCount||0)+1
  if(t.reworkCount>3){
    t.phase='waiting_decision'
    t.hold={decisionId:id(),reason:'连续整改超过三轮，请确认范围。'+reason.slice(0,800),requiresUser:true,affected:ids}
    return
  }
  for(const s of workers)if(ids.includes(s.stepId)){
    need(s.state!=='terminated','STALE_REVISION')
    s.planRev=t.planRev
    delete s.carry;delete s.effectivePlanRev
    for(const d of s.dependsOn)if(ids.includes(d.producerStepId))d.requiredContractRev=t.contractRev
    s.feedback=reason;s.retryOf=null;s.proofRev=0
    s.activeAttemptId=null
    delete s.evidenceId;delete s.resultHash;delete s.resultContractRev;delete s.continuation;delete s.startedAt
    transition(b,s,'waiting_dependency')
  }
  for(const s of stepsOf(b,t))if(['review','handoff','summary','delivery'].includes(s.kind)&&!success(s))transition(b,s,'superseded')
  delete t.activeSubmissionId
  t.phase='executing'
  insert(ctx,t,'delivery','核对整改范围和复验证据',workers)
}
function submission(b,t){
  need(!issues.openFor(b,t).length,'RECONCILE_REQUIRED')
  const ws=workFor(b,t)
  need(ws.length&&ws.every(success),'MISSING_EVIDENCE')
  const proofs=ws.map(w=>one(b.evidence,'evidenceId',w.evidenceId))
  need(proofs.every(x=>digest(x.body)===x.sha256),'EVIDENCE_CHANGED')
  const manifest=proofs.map(e=>({stepId:e.stepId,attemptId:e.attemptId,evidenceId:e.evidenceId,sha256:e.sha256}))
  return {...(t.adoption?{legacyManifestHash:t.adoption.manifestHash}:{}),planRev:t.planRev,reviewerId:t.roles.reviewerId,acceptanceHash:requirements.scope(b,t).acceptanceHash,
    evidenceManifest:manifest,evidenceManifestHash:digest(manifest),artifactSource:t.artifactSha256?'planner_report':'host_digest',
    artifactSha256:t.artifactSha256||digest(proofs.map(e=>e.sha256)),artifactKind:t.artifactSha256?'package':'report'}
}
function resubmit(b,t,s){
  if(t.l2===true&&s.l2Review)return review.resubmit(b,t,s)
  const prior=one(t.submissions,'submissionId',s.submissionId)
  need(!prior.verdict&&t.activeSubmissionId===prior.submissionId,'STALE_SUBMISSION')
  const next={submissionId:id(),...submission(b,t),submittedAt:now(),replaces:prior.submissionId}
  t.submissions.push(next)
  t.activeSubmissionId=s.submissionId=next.submissionId
  s.stepRev++
}
function checkReview(ctx,t,s){
  const {p,b}=ctx,sub=one(t.submissions,'submissionId',s.submissionId)
  const scoped=t.l2===true&&s.kind==='review'&&s.l2Review
  need((scoped||!t.changeGate&&sub.submissionId===t.activeSubmissionId)&&p.reviewerId===sub.reviewerId&&
    workFor(b,t).every(w=>w.ownerId!==p.reviewerId)&&!t.hold,'STALE_SUBMISSION')
  const reviewer=get(p,sub.reviewerId),room=core.boundRoom(p,reviewer)
  need(room&&t.roster.some(r=>r.id===reviewer.id&&r.rev===binding(p,reviewer)),'STALE_SUBMISSION')
  core.requireRoles(p,t.roles)
  for(const w of workFor(b,t)){
    const owner=get(p,w.ownerId),target=core.boundRoom(p,owner)
    need(target&&target.id!==room.id&&(!room.codexThread?.id||room.codexThread.id!==target.codexThread?.id),'STALE_SUBMISSION')
  }
  if(t.l2===true)return review.check(b,t,s,sub)
  const current=submission(b,t)
  need(Object.keys(current).every(k=>digest(current[k])===digest(sub[k])),'STALE_SUBMISSION')
  return sub
}
function handoff(p,b,t,s,m,mail){
  if(!mail)return
  if(t.l2)return // dispatch.after sends one targeted L1 letter after completion
  const to=one(p.members,'name',mail.to)
  need(t.roster.some(x=>x.id===to.id&&x.rev===binding(p,to))&&to.id!==m.id,'INVALID_TARGET')
  message(p,b,m.id,safeText(str(mail.text,400)),{taskId:t.taskId,stepId:s.stepId,channel:'handoff',
    recipientIds:[to.id],deliveries:[{deliveryId:id(),at:now(),recipientId:to.id,state:'not_sent'}]})
}
function waitForWork(ctx,t,s,a,text,meta){
  const {p,b}=ctx
  need(s.kind==='work'&&s.mode==='work'&&meta.status==='waiting'&&!meta.blocked&&!meta.objection&&
    !meta.proposal&&!meta.changesGoal&&!meta.changesAuthorization&&!meta.changesPermissions,'INVALID_WAIT')
  const target=one(p.members,'name',str(meta.waitFor,80))
  const candidates=workFor(b,t).filter(x=>x.ownerId===target.id&&history.current(t,x)&&
    x.mode==='work'&&(!meta.waitForKey||x.key===meta.waitForKey))
  need(target.id!==s.ownerId&&candidates.length===1,'INVALID_WAIT')
  const [producer]=candidates
  need(binding(p,target)===producer.bindingRev&&!closure(workFor(b,t),[s.key]).includes(producer.stepId)&&
    !s.dependsOn.some(d=>d.producerStepId===producer.stepId),'INVALID_WAIT')
  const partial=evidence(b,t.taskId,s.stepId,a.attemptId,text,'partial')
  a.partialEvidenceId=partial.evidenceId
  s.continuation={attemptId:a.attemptId,partialEvidenceId:partial.evidenceId,reason:str(meta.reason,1000),
    remaining:str(meta.remaining,2400),producerStepId:producer.stepId}
  s.dependsOn.push({edgeId:id(),kind:'artifact',producerStepId:producer.stepId,requiredContractRev:t.contractRev,requiredStatus:'succeeded'})
  handoff(p,b,t,s,get(p,s.ownerId),meta.mail)
  delete s.startedAt
  transition(b,s,'waiting_dependency')
  refresh(b,t)
}
function complete(ctx,t,s,a,result){
  const {p,b}=ctx
  need(active(s)&&s.activeAttemptId===a.attemptId&&a.planRev===s.planRev&&history.current(t,s),'STALE_REVISION')
  const m=get(p,s.ownerId)
  need(binding(p,m)===s.bindingRev&&position(p,m)===seat[s.kind],'BINDING_CHANGED')
  contract.validate(b,t,s)
  if(s.kind==='resolve')need(a.resolutionHash===contract.resolution(b,t),'STALE_SUBMISSION')
  if(s.kind==='work')need(a.assignmentHash===digest(requirements.assignment(b,t,s)),'STALE_SUBMISSION')
  if(s.kind==='delivery'||s.kind==='review'||s.kind==='projectRepair'){
    const current=t.l2===true&&s.l2Review?review.scope(b,t,s):requirements.scope(b,t)
    need(a.acceptanceHash===current.acceptanceHash,'STALE_SUBMISSION')
  }
  const text=str(result.text,80000),meta=result.meta||{}
  need(!meta.taskId||meta.taskId===t.taskId,'WRONG_TASK')
  need(typeof meta==='object'&&!Array.isArray(meta),'INVALID_CONTROL')
  if(meta.issue){
    need(!meta.action&&!meta.jobs&&!meta.waitFor&&!meta.verdict&&!meta.blocked&&!meta.status&&!meta.objection&&!meta.proposal&&!meta.changesGoal&&!meta.changesPermissions&&
      !meta.changesAuthorization&&!meta.mail&&s.kind==='work'&&s.mode==='work','INVALID_CONTROL')
    if(s.pausePending){s.issuePaused=true;delete s.pausePending}
    return issues.report(ctx,t,s,a,text,meta.issue,result.verified)
  }
  const delayed=b.inbox.filter(i=>i.stepId===s.stepId&&i.state==='deferred')
  if(delayed.length){
    need(s.kind==='work'&&s.mode==='work'&&!meta.blocked&&!meta.objection&&!meta.proposal&&!meta.changesGoal&&
      !meta.changesPermissions&&!meta.changesAuthorization,'RECONCILE_REQUIRED')
    for(const i of delayed){
      supplements.prepare(b,t,i)
      i.state='linked';i.inboxRev++
      supplements.attach(b,t,i,s)
      event(b,'inbox.linked',{taskId:t.taskId,stepId:s.stepId,inboxId:i.inboxId})
    }
    if(meta.status!=='waiting'){
      const partial=evidence(b,t.taskId,s.stepId,a.attemptId,text,'partial')
      a.partialEvidenceId=partial.evidenceId
      s.continuation={attemptId:a.attemptId,partialEvidenceId:partial.evidenceId,reason:'收到定向补充',
        remaining:'只处理新补充并合并前次结果，已完成工作不重做。'}
      transition(b,s,'waiting_dependency');refresh(b,t);return
    }
  }
  if(meta.status==='waiting')return waitForWork(ctx,t,s,a,text,meta)
  need(!['waitFor','waitForKey','remaining'].some(k=>Object.hasOwn(meta,k))&&
    (!Object.hasOwn(meta,'status')||['success','succeeded','completed'].includes(meta.status)),'INVALID_CONTROL')
  const proof=evidence(b,t.taskId,s.stepId,a.attemptId,text)
  s.evidenceId=proof.evidenceId;s.resultHash=proof.sha256;s.resultContractRev=s.carry?.resultContractRev||t.contractRev
  a.resultRef=s.evidenceId
  if(meta.blocked&&s.syncId){
    const c=one(b.corrections,'correctionId',s.syncId)
    c.status='blocked';c.reason=s.blockedReason=str(meta.blocked,1000)
    transition(b,s,'blocked');refresh(b,t);return
  }
  if(meta.blocked&&s.kind==='work'&&!meta.changesGoal&&!meta.changesPermissions&&!meta.changesAuthorization){
    s.blockedReason=str(meta.blocked,1000)
    transition(b,s,'blocked')
    event(b,'step.issue',{taskId:t.taskId,stepId:s.stepId,reason:s.blockedReason})
    refresh(b,t);return
  }
  transition(b,s,'succeeded')
  if(t.hold&&!['brief','resolve','work','coordinate'].includes(s.kind)&&
    !(t.hold.kind==='legacyRework'&&s.stepId===t.hold.projectStepId)) {
    transition(b,s,'superseded');refresh(b,t);return
  }
  const hold=(reason,requiresUser=false,affected=null)=>{
    t.phase='waiting_decision'
    if(t.hold&&s.kind!=='resolve'){
      const h=t.hold
      h.reason+='\n'+safeText(reason).slice(0,2400)
      h.affected=affected&&h.affected?[...new Set([...h.affected,...affected])]:null
      h.requiresUser||=requiresUser
      if(h.requiresUser){
        h.decisionId=id();delete h.userAnswer;delete h.changeCommandId
        for(const x of stepsOf(b,t))if(x.kind==='resolve'&&!success(x))transition(b,x,'superseded')
      }
      return
    }
    requiresUser||=t.planRev>=5
    t.hold={decisionId:id(),reason:safeText(reason).slice(0,2400),requiresUser,affected,sourceStepId:s.stepId}
    if(!requiresUser)insert(ctx,t,'resolve','裁决异议')
  }
  function ask(reason){
    // A concurrent task supplement can already own this hold. Preserve both
    // sources and require a fresh answer to the full displayed question.
    hold(reason,true)
    if(s.kind==='brief')conditions.ask(t,s,a,safeText(reason).slice(0,2400),meta)
  }
  const change=!!(meta.changesGoal||meta.changesAuthorization||meta.changesPermissions)
  if(s.kind==='resolve'&&a.designRequestHash&&meta.blocked)need(false,'DECISION_REQUIRED')
  if(meta.blocked||change&&!meta.objection&&s.kind!=='resolve'&&s.mode!=='proposal'&&!meta.proposal){
    // A blocked report is evidence of a problem, never a consumable artifact.
    transition(b,s,'blocked')
    ask(meta.blocked?str(meta.blocked,1000):text)
    refresh(b,t);return
  }
  switch(s.kind){
    case 'projectSync':case 'deliverySync':require('./guidance').receive(ctx,t,s,a,meta);break
    case 'coordinate':issues.accept(ctx,t,s,a,meta);break
    case 'answer':{
      const i=one(b.inbox,'inboxId',t.inboxId)
      i.state='answered';i.inboxRev++;t.phase='answered'
      break
    }
    case 'brief':
      core.requireRoles(p,t.roles)
      contract.establish(b,t,s,text,meta)
      if(!t.hold)t.phase='design'
      if(meta.needsUser)ask(str(meta.needsUser,1000))
      else if(!t.hold)insert(ctx,t,'plan','编排已确认范围内的工作')
      break
    case 'plan':
      if(meta.objection)hold(str(meta.objection,1200),change)
      else installPlan(ctx,t,meta.jobs,s)
      break
    case 'work':{
      if(t.l2&&typeof meta.artifactSha256==='string'&&/^[a-f0-9]{64}$/.test(meta.artifactSha256))
        a.artifactSha256=meta.artifactSha256
      issues.resolved(b,t,s,a)
      handoff(p,b,t,s,m,meta.mail)
      if(meta.proposal||meta.objection||s.mode==='proposal'){
        const reason=str(meta.objection||text,80000)
        const affected=closure(workFor(b,t),[s.key])
        t.proposals.push({stepId:s.stepId,author:m.id,reason,affected,planRev:t.planRev,evidenceId:s.evidenceId})
        if(s.mode==='proposal')a.proposalHash=design.proposalFingerprint(b,t,s,t.proposals.at(-1))
        hold(reason,change,affected)
      }
      break
    }
    case 'resolve':{
      const h=t.hold
      need(h,'STALE_REVISION')
      if(change&&!h.userAnswer){transition(b,s,'blocked');hold(text,true);break}
      need(meta.decision&&meta.reason,'DECISION_REQUIRED')
      const decisionText=str(meta.decision,2000),reason=str(meta.reason,2000)
      const others=stepsOf(b,t).filter(active)
      need(!others.length,'RECONCILE_REQUIRED')
      const proposalHash=contract.designHash(b,t)
      const ruling=proposalHash&&design.record(b,t,s,a,proposalHash,meta)
      if(ruling?.wait){
        t.hold=structuredClone(ruling.wait)
        t.phase='waiting_decision'
        break
      }
      t.decisions.push({decisionId:h.decisionId,question:h.reason,answer:h.userAnswer,by:m.id,at:now(),
        decision:decisionText,reason,affected:h.affected,fromPlanRev:t.planRev,toPlanRev:t.planRev+1})
      const decision=t.decisions.at(-1)
      const gated=conditions.adopt(b,t,s,a,decision,h,meta)
      if(ruling?.outcome==='approved'){
        decision.design={stepId:s.stepId,resultHash:s.resultHash,proposalHash,rulingHash:a.designRulingHash}
        t.designPending=false;t.contractFrozen=true
      }else if(gated||ruling||t.decisions.some(d=>d.design)){
        // A returned proposal or a later plan revision needs a fresh approval.
        if(ruling)decision.designOutcome=ruling.outcome
        t.designPending=true;t.contractFrozen=false
      }
      supplements.begin(b,t,supplements.read(b,t,true),decision,meta,!h.requiresUser&&!change,proof)
      t.hold=null;t.pending=[];t.planRev++;t.contractRev++;t.reworkCount=0
      if(t.question){insert(ctx,t,'answer','按最新决定回答问题');break}
      for(const x of stepsOf(b,t)){
        if(!success(x))transition(b,x,'superseded')
        if(x.kind==='work'&&success(x)){
          const retained=!x.supplements?.length||t.decisions.at(-1).supplementBasis?.approved.includes(x.stepId)
          const keep=retained&&t.contractFrozen&&x.mode==='work'&&!change&&!h.requiresUser&&
            Array.isArray(h.affected)&&!h.affected.includes(x.stepId)
          if(!keep)transition(b,x,'superseded')
        }
      }
      t.activeSubmissionId=null;t.phase='design'
      if(!t.briefId)insert(ctx,t,'brief',t.goal)
      else{
        contract.seal(t)
        insert(ctx,t,'plan',ruling?.outcome==='returned'?'按退回理由编排各领域修订提案，重新裁决前禁止实施':'按最新裁决重新编排，保留未受影响原件')
      }
      break
    }
    case 'projectRepair':review.solution(ctx,t,s,meta);break
    case 'delivery':
      if(t.l2===true&&s.l2Review){review.deliver(ctx,t,s,meta,text);break}
      if(meta.action==='rework'){reopen(ctx,t,meta.affected,text);break}
      need(meta.action==='submit','REVIEW_REQUIRED')
      if(meta.artifactSha256)need(/^[a-f0-9]{64}$/.test(meta.artifactSha256),'INVALID_ARTIFACT')
      t.artifactSha256=meta.artifactSha256||null
      const sub={submissionId:id(),...submission(b,t),submittedAt:now()}
      t.submissions.push(sub);t.activeSubmissionId=sub.submissionId;t.phase='review'
      insert(ctx,t,'review','独立复核冻结送审记录').submissionId=sub.submissionId
      break
    case 'review':{
      const sub=checkReview(ctx,t,s)
      need(m.id===sub.reviewerId&&!sub.verdict&&meta.submissionId===sub.submissionId,'STALE_SUBMISSION')
      need(['pass','revise'].includes(meta.verdict),'REVIEW_REQUIRED')
      if(t.l2===true&&s.l2Review){review.verdict(ctx,t,s,a,sub,meta);break}
      Object.assign(sub,{verdict:meta.verdict,evidenceId:s.evidenceId,reviewedAt:now()})
      if(meta.verdict==='revise'){reopen(ctx,t,meta.affected,text);break}
      insert(ctx,t,'handoff','交给项目经理').submissionId=sub.submissionId
      break
    }
    case 'handoff':
      need(checkReview(ctx,t,s).verdict==='pass','REVIEW_REQUIRED')
      insert(ctx,t,'summary','汇总证据，等待交付').submissionId=s.submissionId
      break
    case 'summary':
      need(checkReview(ctx,t,s).verdict==='pass','REVIEW_REQUIRED')
      t.phase='delivery_ready'
      break
    default:need(false,'INVALID_STAGE')
  }
  if(s.kind==='work'||t.l2===true&&s.l2Review)require('./guidance').flush(ctx,t)
  refresh(b,t)
}
module.exports={resubmit,closure,reopen,allowed,ready,dependenciesReady,link,insert,refresh,complete,transition,active,stepsOf,checkReview,seat,workFor}
