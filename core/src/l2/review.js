'use strict'
const {need,one,id,digest,now,str,event}=require('../v2/common')
const requirements=require('../v2/requirements')
const flow=()=>require('../v2/flow')
const valid=condition=>need(condition,'STALE_SUBMISSION')
const workers=(b,t)=>flow().workFor(b,t)
const item=w=>({stage:'item',keys:[w.key]})
const keysOf=steps=>steps.map(w=>w.key)

function instructions(t,s){
  if(t.l2!==true||!s.l2Review)return
  const prefix='只读核对，禁止写入和占用独占环境。仅按 required.reviewScope.keys 复核指定小项，其余依赖只作依据。'
  if(s.kind==='review')return prefix+
    (s.l2Review.stage==='joint'?'只核验 reason 指明的跨项风险和交界场景。':'逐条核对原派工、步骤验收、有效补充、前次反馈及修正。')+
    '比对本次送审版本、原件指纹与可复验证据。正文说明具体依据，问题给出位置、影响和复现条件，缺证不得通过。返回 {"submissionId":"本次送审ID","verdict":"pass"}，退修用 verdict="revise" 并附 affected 步骤名数组。'
  if(s.l2Review.stage==='final')return '只读检查各小项的通过记录和交界风险，不重复整体验收。独立项直接返回 {"action":"finish"}。仅共享接口、数据兼容、运行状态耦合或端到端验收需要联验时，返回 {"action":"joint","affected":["步骤名1","步骤名2"],"reason":"具体风险和交界复验场景"}。'
  if(s.l2Review.stage==='repair')return prefix+'依据独立审核退回原因，正文安排原执行者仅补差并说明复验办法。返回 {"action":"rework","affected":["步骤名"]}，包含全部退回项。'
  return prefix+'核对原派工、步骤验收、补充和最新结果，齐备即送审，返回 {"action":"submit"}。若为文件包，附已核验的 artifactSha256。需要补差返回 {"action":"rework","affected":["步骤名"]} 并在正文列明差额。'
}
function insert(ctx,t,kind,info,deps){
  const title=kind==='review'?(info.stage==='joint'?'联合复核':'独立复核'):
    ({item:'核对并送审',repair:'按退回意见安排补差',joint:'复核整改后联合送审',final:'核对已审结果，判断是否需要联合审核'})[info.stage]
  return flow().insert(ctx,t,kind,title+(info.stage==='final'?'':' · '+info.keys.join('、')),deps,undefined,info)
}
function plan(ctx,t,steps){
  delete t.l2Final
  // A correction can commit just after Review returns an independent item.
  // The queued Delivery step belongs to the old plan, but its finding still
  // applies to the retained result. Carry it into the new plan exactly once.
  const repairs=new Map()
  let pending
  for(const w of steps){
    if(w.rejectedSubmissionId){
      const sub=one(t.submissions,'submissionId',w.rejectedSubmissionId)
      if(w.state==='succeeded'&&matches(sub,w)){
        valid(sub.verdict==='revise'&&sub.affected.includes(w.key))
        if(!repairs.has(sub))repairs.set(sub,[])
        repairs.get(sub).push(w)
        continue
      }
      delete w.rejectedSubmissionId
    }
    if(!approved(t,w))pending=insert(ctx,t,'delivery',item(w),[w])
  }
  for(const [sub,affected] of repairs)
    pending=insert(ctx,t,'delivery',{stage:'repair',keys:keysOf(affected),sourceStepId:sub.reviewStepId},affected)
  // A single new result already has a Delivery submission. A revision which
  // retains all earlier approvals still needs a decision on the new plan.
  if(steps.length===1&&pending)return pending
  return insert(ctx,t,'delivery',{stage:'final',keys:keysOf(steps)},steps)
}
function pendingFinal(b,t){
  return flow().stepsOf(b,t).find(s=>s.kind==='delivery'&&['final','joint'].includes(s.l2Review?.stage)&&s.planRev===t.planRev&&
    ['waiting_dependency','waiting_decision','paused'].includes(s.state))
}
function append(ctx,t,w){
  const final=pendingFinal(ctx.b,t),steps=workers(ctx.b,t)
  need(t.l2===true&&steps.includes(w)&&!final?.l2Review.keys.includes(w.key),'INVALID_SCOPE')
  if(final){
    if(final.l2Review.stage==='final')final.l2Review.keys.push(w.key)
    final.dependsOn.push({edgeId:id(),kind:'artifact',producerStepId:w.stepId,requiredStatus:'succeeded',requiredContractRev:t.contractRev})
    final.stepRev++
  }else{
    // A separate repair turns a single assignment into a multi-item task.
    need(steps.length===2,'INVALID_SCOPE')
    insert(ctx,t,'delivery',{stage:'final',keys:keysOf(steps)},steps)
  }
  insert(ctx,t,'delivery',item(w),[w])
}
function matches(sub,w){
  return sub.evidenceManifest.some(e=>e.stepId===w.stepId&&e.evidenceId===w.evidenceId&&e.attemptId===w.activeAttemptId&&e.sha256===w.resultHash)
}
function approved(t,w){
  if(!w.approvedSubmissionId||w.rejectedSubmissionId||w.state!=='succeeded')return false
  const sub=t.submissions.find(x=>x.submissionId===w.approvedSubmissionId)
  return sub?.verdict==='pass'&&sub.stage==='item'&&sub.keys[0]===w.key&&matches(sub,w)
}
function released(b,t,s,w){
  if(w.kind!=='work'||w.mode!=='work')return true
  const mustPass=s.kind==='work'||s.kind==='delivery'&&['joint','final'].includes(s.l2Review?.stage)
  if(!mustPass)return true
  if(!approved(t,w))return false
  try{
    verifyPass(b,t,one(t.submissions,'submissionId',w.approvedSubmissionId))
    return true
  }catch{return false}
}
function selected(steps,keys){
  need(Array.isArray(keys)&&keys.length&&new Set(keys).size===keys.length,'INVALID_SCOPE')
  const chosen=steps.filter(w=>keys.includes(w.key))
  need(chosen.length===keys.length,'INVALID_SCOPE')
  return chosen
}
function proof(b,t,s){
  const e=one(b.evidence,'evidenceId',s.evidenceId)
  need(s.taskId===t.taskId&&s.state==='succeeded'&&!s.awaitingRelease&&e.kind==='result'&&
    e.taskId===t.taskId&&e.stepId===s.stepId&&e.attemptId===s.activeAttemptId&&
    e.sha256===s.resultHash&&digest(e.body)===e.sha256,'EVIDENCE_CHANGED')
  return e
}
// Include only the targeted artifacts and their transitive inputs. Inputs may
// be added at run time through waitFor or a new repair step in the same task.
function scope(b,t,s){
  const steps=workers(b,t),info=s.l2Review,ids=new Set()
  function visit(w){
    if(ids.has(w.stepId))return
    ids.add(w.stepId)
    for(const dep of w.dependsOn)visit(one(steps,'stepId',dep.producerStepId))
  }
  const chosen=selected(steps,info.keys)
  chosen.forEach(visit)
  need(!require('../v2/issues').openFor(b,t).some(q=>ids.has(q.stepId)),'RECONCILE_REQUIRED')
  const basis=requirements.scope(b,t,ids)
  const reviewScope={...info,stepIds:[...ids],evidenceManifestHash:digest(manifest(b,t,basis.stepRequirements))}
  if(info.sourceStepId){
    const source=one(b.steps,'stepId',info.sourceStepId)
    const {evidenceId,sha256}=proof(b,t,source)
    reviewScope.sourceEvidenceId=evidenceId
    reviewScope.sourceSha256=sha256
  }
  if(info.stage==='final'){
    valid(chosen.length===steps.length)
    reviewScope.passes=passes(b,t,steps)
  }
  return {...basis,reviewScope,acceptanceHash:digest([basis.acceptanceHash,reviewScope])}
}
function include(t,s,x,required){
  if(t.l2!==true)return true
  if(t.l2Final&&['handoff','summary'].includes(s.kind)){
    const {passes,joint,decision}=t.l2Final
    return x.kind==='work'||x.kind==='handoff'||decision.evidenceId===x.evidenceId||
      joint?.evidenceId===x.evidenceId||passes.some(row=>row.evidenceId===x.evidenceId)
  }
  if(!s.l2Review)return true
  const scope=required.reviewScope
  if(scope.stage==='final')return scope.passes.some(row=>row.evidenceId===x.evidenceId)
  return scope.stepIds.includes(x.stepId)||x.stepId===scope.sourceStepId
}

function manifest(b,t,rows){
  return rows.map(row=>{
    const {stepId,attemptId,evidenceId,sha256}=proof(b,t,one(b.steps,'stepId',row.stepId))
    return {stepId,attemptId,evidenceId,sha256}
  })
}
function submission(b,t,s,artifact){
  const {stage,keys,reason}=s.l2Review
  const {stepRequirements,acceptanceHash,reviewScope}=scope(b,t,s)
  const evidenceManifest=manifest(b,t,stepRequirements)
  const versions=stepRequirements.map(({key,planRev,stepRev,contractRev})=>({key,planRev,stepRev,contractRev}))
  if(artifact!=null)need(typeof artifact==='string'&&/^[a-f0-9]{64}$/.test(artifact),'INVALID_ARTIFACT')
  return {stage,keys,reason,versions,planRev:t.planRev,reviewerId:t.roles.reviewerId,acceptanceHash,evidenceManifest,
    evidenceManifestHash:reviewScope.evidenceManifestHash,artifactSource:artifact?'planner_report':'host_digest',
    artifactSha256:artifact||digest(evidenceManifest.map(e=>e.sha256)),artifactKind:artifact?'package':'report'}
}
function submit(b,t,s,artifact,replaces){
  const sub={submissionId:id(),submittedAt:now(),...submission(b,t,s,artifact),replaces}
  t.submissions.push(sub)
  s.submissionId=sub.submissionId
  s.l2SubmissionHash=digest(sub)
  // Several item submissions can coexist. Never use a task-wide cursor to
  // accept a verdict from a queued reviewer.
  t.activeSubmissionId=s.submissionId
  if(sub.stage==='joint')t.phase='review'
}
function resubmit(b,t,s){
  const prior=one(t.submissions,'submissionId',s.submissionId)
  valid(!prior.verdict&&s.kind==='review'&&s.l2SubmissionHash===digest(prior))
  submit(b,t,s,prior.artifactKind==='package'?prior.artifactSha256:null,prior.submissionId)
  s.stepRev++
}
function verifyPass(b,t,sub){
  const review=one(b.steps,'stepId',sub.reviewStepId)
  const attempt=one(b.attempts,'attemptId',review.activeAttemptId)
  valid(review.kind==='review'&&review.submissionId===sub.submissionId&&review.ownerId===t.roles.reviewerId&&
    attempt.taskId===t.taskId&&attempt.stepId===review.stepId&&attempt.resultRef===review.evidenceId&&
    sub.verdict==='pass'&&sub.reviewerId===review.ownerId&&sub.evidenceId===proof(b,t,review).evidenceId&&
    attempt.acceptanceHash===sub.acceptanceHash&&attempt.l2VerdictHash===digest(sub)&&
    sub.evidenceManifestHash===digest(manifest(b,t,sub.evidenceManifest)))
  return {submissionId:sub.submissionId,evidenceId:sub.evidenceId,sha256:review.resultHash}
}
function passes(b,t,steps){
  return steps.map(w=>{
    valid(approved(t,w))
    return {key:w.key,...verifyPass(b,t,one(t.submissions,'submissionId',w.approvedSubmissionId))}
  })
}
function finalRecord(b,t,sub,stepId){
  const list=passes(b,t,workers(b,t))
  const joint=sub.stage==='joint'?verifyPass(b,t,sub):null
  valid(joint||list.some(x=>x.submissionId===sub.submissionId))
  const source=one(b.steps,'stepId',stepId)
  const single=!joint&&list.length===1&&source.l2Review?.stage==='item'&&
    one(b.steps,'stepId',sub.reviewStepId).l2Review.sourceStepId===stepId
  valid(source.planRev===t.planRev&&source.kind==='delivery'&&source.ownerId===t.roles.plannerId&&
    (single||source.l2Review.stage==='final'||joint&&source.l2Review.stage==='joint'))
  const {evidenceId,sha256}=proof(b,t,source)
  return {planRev:t.planRev,acceptanceHash:requirements.scope(b,t).acceptanceHash,
    passes:list,joint,decision:{stepId,evidenceId,sha256}}
}
function check(b,t,s,sub){
  if(s.kind==='review'){
    valid(!sub.verdict&&s.l2Review&&s.planRev===t.planRev&&s.l2SubmissionHash===digest(sub))
    const current=submission(b,t,s,sub.artifactKind==='package'?sub.artifactSha256:null)
    valid(digest(current)===digest(Object.fromEntries(Object.keys(current).map(k=>[k,sub[k]]))))
  }else valid(t.l2Final&&digest(finalRecord(b,t,sub,t.l2Final.decision.stepId))===digest(t.l2Final))
  return sub
}
function finish(ctx,t,sub,decisionStepId){
  t.l2Final=finalRecord(ctx.b,t,sub,decisionStepId)
  t.activeSubmissionId=sub.submissionId
  t.phase='review'
  flow().insert(ctx,t,'handoff','交接已通过复核的最新结果').submissionId=sub.submissionId
}
function reopen(ctx,t,info,reason){
  const {b}=ctx,steps=workers(b,t)
  const ids=flow().closure(steps,info.keys)
  const impacted=steps.filter(w=>ids.includes(w.stepId))
  need(!impacted.some(w=>flow().active(w)||['terminated','blocked'].includes(w.state)),'RECONCILE_REQUIRED')
  const done=impacted.filter(w=>w.state==='succeeded')
  if(done.some(w=>w.l2Reworks>=3)){
    t.phase='waiting_decision'
    t.hold={decisionId:id(),requiresUser:true,affected:ids,reason:'连续整改超过三轮，请确认范围。'+reason.slice(0,800)}
    return
  }
  for(const w of done){
    proof(b,t,w)
    w.l2Reworks=(w.l2Reworks||0)+1
    ;(w.previousEvidence??=[]).push(w.evidenceId)
    w.continuation={attemptId:w.activeAttemptId,resultEvidenceId:w.evidenceId,resultHash:w.resultHash,
      reason:'保留已验证成果。只按退回意见补差，重验受影响部分。'}
    w.feedback=reason
    w.planRev=t.planRev
    delete w.approvedSubmissionId;delete w.rejectedSubmissionId;delete w.carry;delete w.effectivePlanRev
    delete w.startedAt;delete w.evidenceId;delete w.resultHash;delete w.resultContractRev
    delete w.retryOf;w.activeAttemptId=null;w.proofRev=0
    flow().transition(b,w,'waiting_dependency')
    insert(ctx,t,'delivery',item(w),[w])
  }
  for(const s of flow().stepsOf(b,t)){
    if(!['waiting_dependency','queued','paused','waiting_decision'].includes(s.state))continue
    for(const dep of s.dependsOn)if(done.some(w=>w.stepId===dep.producerStepId)&&dep.requiredContractRev!==t.contractRev){
      dep.requiredContractRev=t.contractRev
      if(s.carry)s.carry.hash=require('../v2/plan-history').basis(s)
    }
  }
  if(info.joint)insert(ctx,t,'delivery',info.joint,steps)
  t.phase='executing'
  event(b,'review.rework',{taskId:t.taskId,stepIds:ids,sourceStepId:info.sourceStepId})
}
function deliver(ctx,t,s,meta,text){
  const {b}=ctx,info=s.l2Review
  need(!meta.verdict&&!meta.jobs&&!meta.to&&!meta.objection&&!meta.proposal,'INVALID_CONTROL')
  if(info.stage==='final'){
    if(meta.action==='finish'){
      const last=workers(b,t).at(-1)
      return finish(ctx,t,one(t.submissions,'submissionId',last.approvedSubmissionId),s.stepId)
    }
    need(meta.action==='joint','REVIEW_REQUIRED')
    const selectedSteps=selected(workers(b,t),meta.affected)
    need(selectedSteps.length>=2,'INVALID_SCOPE')
    const joint={stage:'joint',keys:keysOf(selectedSteps),reason:str(meta.reason,1200),sourceStepId:s.stepId}
    const next=insert(ctx,t,'review',joint,selectedSteps)
    return submit(b,t,next,meta.artifactSha256)
  }
  if(meta.action==='rework'){
    const affected=selected(workers(b,t),meta.affected)
    need(affected.every(w=>info.keys.includes(w.key))&&
      (info.stage!=='repair'||info.keys.length===affected.length),'INVALID_SCOPE')
    const feedback=info.stage==='repair'?proof(b,t,one(b.steps,'stepId',info.sourceStepId)).body+'\n'+text:text
    return reopen(ctx,t,{...info,keys:keysOf(affected),joint:info.stage==='joint'?info:info.joint},feedback)
  }
  need(info.stage!=='repair'&&meta.action==='submit','REVIEW_REQUIRED')
  const next=insert(ctx,t,'review',{...info,sourceStepId:s.stepId},selected(workers(b,t),info.keys))
  submit(b,t,next,meta.artifactSha256)
}
function verdict(ctx,t,s,a,sub,meta){
  const {b}=ctx,steps=workers(b,t)
  need(!meta.action&&!meta.jobs&&!meta.to&&!meta.objection&&!meta.proposal&&
    (meta.verdict==='revise'||!meta.affected?.length),'INVALID_CONTROL')
  Object.assign(sub,{verdict:meta.verdict,reviewStepId:s.stepId,evidenceId:s.evidenceId,reviewedAt:now()})
  if(meta.verdict==='revise'){
    const affected=selected(steps,meta.affected)
    need(affected.every(w=>sub.keys.includes(w.key)),'INVALID_SCOPE')
    sub.affected=keysOf(affected)
    for(const w of affected)w.rejectedSubmissionId=sub.submissionId
    const info={stage:'repair',keys:sub.affected,sourceStepId:s.stepId}
    if(sub.stage==='joint')info.joint={stage:'joint',keys:sub.keys,reason:sub.reason}
    insert(ctx,t,'delivery',info,affected)
  }
  a.l2VerdictHash=digest(sub)
  if(meta.verdict==='pass'){
    if(sub.stage==='item')one(steps,'key',sub.keys[0]).approvedSubmissionId=sub.submissionId
    if(sub.stage==='joint'||steps.length===1&&!pendingFinal(b,t))finish(ctx,t,sub,s.l2Review.sourceStepId)
  }
}
module.exports={instructions,plan,append,approved,released,scope,include,check,deliver,verdict,resubmit}
