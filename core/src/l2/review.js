'use strict'
const {need,one,id,digest,now,str,event}=require('../v2/common')
const requirements=require('../v2/requirements')
const flow=()=>require('../v2/flow')
const valid=condition=>need(condition,'STALE_SUBMISSION')
const workers=(b,t)=>flow().workFor(b,t)
const related=obj=>obj.relatedKeys?.length?{relatedKeys:obj.relatedKeys}:{}
const item=w=>({stage:'item',keys:[w.key],...related(w)})
const keysOf=steps=>steps.map(w=>w.key)

function instructions(t,s){
  if(t.l2!==true||!s.l2Review)return
  if(s.kind==='projectRepair')return '你是 Project。核对 required.reviewScope.repair 的退回原因、前次尝试和本次证据，给出可执行的新方案、保留项和复验方法。正文交 Delivery 安排原人补差。'
  if(s.l2Review.stage==='solution')return '按 Project 本轮方案安排原执行者定向补差，说明复验方法。返回 {"action":"rework","affected":["步骤名"]}，列出 required.reviewScope.keys 全部退回项。'
  const prefix='只读核对，禁止写入和占用独占环境。仅按 required.reviewScope.keys 复核指定小项，其余依赖只作依据。'
  if(s.kind==='review')return prefix+(s.l2Review.relatedKeys?.length?'一并核对上轮退回关联的依赖修复和验证记录，保留其他有效结论。':'')+
    (s.l2Review.stage==='joint'?'只核验 reason 指明的跨项风险和交界场景。':'独立核验验收标准和技术风险。复审聚焦变更、退回项和受影响的依赖，沿用仍有效的证据。')+
    '比对本次送审版本、原件指纹与可复验证据。正文区分阻塞问题和可选建议。退修须说明违反的要求或实质风险、位置和复现条件。必要证据缺失时列明缺口，风格偏好和非阻塞优化仅供参考。返回 {"submissionId":"本次送审ID","verdict":"pass"}，退修用 verdict="revise" 并附 affected 步骤名数组。'
  if(s.l2Review.stage==='final')return '只读检查各小项的通过记录和交界风险，不重复整体验收。独立项直接返回 {"action":"finish"}。仅共享接口、数据兼容、运行状态耦合或端到端验收需要联验时，返回 {"action":"joint","affected":["步骤名1","步骤名2"],"reason":"具体风险和交界复验场景"}。'
  if(s.l2Review.stage==='repair'&&s.l2Review.relatedKeys?.length)return '你负责协调跨项退修。依据审核原文，将 required.reviewScope.relatedKeys 的关联缺陷纳入本次 keys 的补差与复验。安排原执行者修复，必要时协调相关同事，更新受影响的验证记录和清单，保留已通过成果，避免重做。正文写明安排，返回 {"action":"rework","affected":["步骤名"]}，affected 只列 keys 全部退回项。'
  if(s.l2Review.stage==='repair')return prefix+'依据独立审核退回原因，正文安排原执行者仅补差并说明复验办法。返回 {"action":"rework","affected":["步骤名"]}，包含全部退回项。'
  return prefix+'你负责判断是否已具备送审条件。依据执行人的交付摘要、产物引用、自测结论和已知缺口快速决定。已定方案之外的实现选择由执行者负责。技术核验交给 Review，通常无需重读实现、重跑测试或另设检查项。材料齐备即送审，返回 {"action":"submit"}。若为文件包，附已核验的 artifactSha256。明确缺交、证据冲突或执行人报告未完成时才补差，返回 {"action":"rework","affected":["步骤名"]} 并在正文列明差额。'
}
function insert(ctx,t,kind,info,deps){
  const title=info.stage==='project'?'Project 制定整改方案 '+info.round+'/3':
    info.stage==='solution'?'Delivery 落实整改方案 '+info.round+'/3':
    kind==='review'?(info.stage==='joint'?'联合复核':'独立复核'):
    ({item:'核对并送审',repair:'按退回意见安排补差',joint:'复核整改后联合送审',final:'核对已审结果，判断是否需要联合审核'})[info.stage]
  return flow().insert(ctx,t,kind,title+(info.stage==='final'?'':' · '+info.keys.join('、')),deps,undefined,info)
}
// Bind the reviewer when planning, but freeze a submission only once the
// work and every dependency have verifiable results. No synthetic Delivery run.
function checkpoint(ctx,t,w){
  if(w.reviewRoute==='delivery')return insert(ctx,t,'delivery',item(w),[w])
  return insert(ctx,t,'review',{...item(w),direct:true,sourceStepId:w.stepId},[w])
}
function readyItem(b,t,s){
  if(s.kind!=='review'||!s.l2Review?.direct||s.submissionId)return
  const info=s.l2Review
  valid(info.stage==='item'&&info.keys.length===1&&s.dependsOn.length===1&&
    info.sourceStepId===s.dependsOn[0].producerStepId)
  const w=one(workers(b,t),'stepId',info.sourceStepId)
  valid(w.key===info.keys[0]&&w.reviewRoute!=='delivery'&&!approved(t,w))
  const attempt=one(b.attempts,'attemptId',w.activeAttemptId)
  submit(b,t,s,attempt.artifactSha256)
  event(b,'review.submitted',{taskId:t.taskId,stepId:s.stepId,sourceStepId:w.stepId,submissionId:s.submissionId,route:'direct'})
}
// Explicit upgrade of an idle, paused task. Keep old receipts and never
// replace a claimed, special, individually paused or already reviewed step.
function upgrade(ctx,t,coordinated){
  const {b}=ctx
  valid(t.l2===true&&t.paused&&!t.hold&&!t.changeGate&&!t.adoption&&!flow().stepsOf(b,t).some(flow().active))
  const rows=workers(b,t)
  need(Array.isArray(coordinated)&&coordinated.every(key=>rows.some(w=>w.key===key)),'INVALID_SCOPE')
  for(const s of flow().stepsOf(b,t)){
    if(s.kind!=='delivery'||s.planRev!==t.planRev||s.l2Review?.stage!=='item'||s.activeAttemptId||
      s.submissionId||s.retryOf||s.control||s.intervention||!['queued','waiting_dependency'].includes(s.state)||
      b.attempts.some(a=>a.stepId===s.stepId))continue
    const [w]=selected(rows,s.l2Review.keys)
    valid(s.dependsOn.length===1&&s.dependsOn[0].producerStepId===w.stepId)
    if(w.reviewRoute||approved(t,w)||w.rejectedSubmissionId)continue
    w.reviewRoute=coordinated.includes(w.key)?'delivery':'direct'
    if(w.reviewRoute==='delivery')continue
    flow().transition(b,s,'superseded')
    const next=checkpoint(ctx,t,w)
    event(b,'review.rerouted',{taskId:t.taskId,stepId:next.stepId,previousStepId:s.stepId,sourceStepId:w.stepId})
  }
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
    if(!approved(t,w))pending=checkpoint(ctx,t,w)
  }
  for(const [sub,affected] of repairs)
    pending=insert(ctx,t,'delivery',{stage:'repair',keys:keysOf(affected),sourceStepId:sub.reviewStepId,...related(sub)},affected)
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
  checkpoint(ctx,t,w)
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
  if(info.stage==='project'){
    const source=one(b.steps,'stepId',info.sourceStepId)
    valid((source.kind==='delivery'||source.kind==='review'&&source.l2Review?.direct&&source.ownerId===t.roles.reviewerId)&&source.planRev===t.planRev)
    reviewScope.repair={
      finding:feedback(b,t,source).slice(0,4000),
      items:chosen.map(w=>({key:w.key,memberRounds:w.l2Reworks||0,projectRounds:w.l2ProjectReworks||0,
        latestResult:proof(b,t,w).body.slice(0,1200),
        previous:(w.previousEvidence||[]).slice(-6).map(evidenceId=>{
          const e=one(b.evidence,'evidenceId',evidenceId)
          valid(e.taskId===t.taskId&&e.stepId===w.stepId&&e.sha256===digest(e.body))
          return {evidenceId,summary:e.body.slice(0,200)}
        })}))
    }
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
  return {...(s.l2Review.direct?{route:'direct',sourceStepId:s.l2Review.sourceStepId}:{}),stage,keys,reason,versions,planRev:t.planRev,reviewerId:t.roles.reviewerId,acceptanceHash,evidenceManifest,
    evidenceManifestHash:reviewScope.evidenceManifestHash,artifactSource:artifact?(s.l2Review.direct?'worker_report':'planner_report'):'host_digest',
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
  const direct=!joint&&list.length===1&&sub.route==='direct'&&source.kind==='review'&&
    source.l2Review?.direct&&source.stepId===sub.reviewStepId&&source.ownerId===t.roles.reviewerId
  valid(source.planRev===t.planRev&&(direct||source.kind==='delivery'&&source.ownerId===t.roles.plannerId&&
    (single||source.l2Review.stage==='final'||joint&&source.l2Review.stage==='joint')))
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
// A rejected original is not a failed repair. Count only a new assignment
// to a named item. An invalidated downstream result never spends its budget.
const limit=3
function feedback(b,t,s){
  const info=s.l2Review,text=proof(b,t,s).body
  if(!['repair','solution'].includes(info.stage))return text
  const finding=proof(b,t,one(b.steps,'stepId',info.sourceStepId)).body
  return (info.stage==='solution'?'Project 方案 '+info.round+'/3\n':'')+finding+'\n'+text
}
function notice(ctx,t,s,operation,text){
  require('./mail').note(ctx,t,{id:operation+'/'+s.stepId,stepId:s.stepId,operation,text:text.slice(0,380)})
}
function escalate(ctx,t,s,info,targets,ids,reason){
  const failures=Math.max(...targets.map(w=>w.l2ProjectReworks||0))
  const label=info.keys.join('、').slice(0,160)
  if(failures>=limit){
    t.phase='waiting_decision'
    t.hold={decisionId:id(),kind:'rework',requiresUser:true,affected:ids,sourceStepId:s.stepId,
      reason:label+' 已完成成员 3 轮整改和 Project 3 轮方案，复验仍未通过。请确认后续处理。\n'+reason.slice(0,1500)}
    notice(ctx,t,s,'review.paused',label+' · Project 三轮方案仍未通过，等待用户裁决。')
    return
  }
  const next=insert(ctx,t,'projectRepair',{stage:'project',round:failures+1,keys:info.keys,
    sourceStepId:s.stepId,joint:info.joint,...related(info)},targets)
  t.phase='executing'
  notice(ctx,t,next,'review.escalated',label+' · 成员已整改三轮，交 Project 制定方案 '+(failures+1)+'/3。')
  return next
}
// Upgrade only the old, machine-generated single-item timeout. Keep the
// rest of the task parked until the original caller supplies a solution.
function restore(ctx,t){
  const {b}=ctx,h=t.hold
  if(!t.l2||!t.caller||t.paused||t.adoption||t.phase!=='waiting_decision'||!h?.requiresUser||
    Object.keys(h).some(k=>!['affected','decisionId','reason','requiresUser'].includes(k))||
    !h.reason?.startsWith('连续整改超过三轮，请确认范围。'))return
  const steps=flow().stepsOf(b,t)
  if(steps.some(flow().active))return
  const source=steps.findLast(s=>s.kind==='delivery'&&s.planRev===t.planRev&&s.state==='succeeded')
  const info=source?.l2Review
  if(info?.stage!=='item'||info.keys.length!==1||source.ownerId!==t.roles.plannerId)return
  const work=workers(b,t),w=work.find(w=>w.key===info.keys[0])
  if(!w||w.state!=='succeeded'||w.l2Reworks!==limit||w.l2ProjectReworks||w.previousEvidence?.length!==limit||
    digest(flow().closure(work,info.keys))!==digest(h.affected))return
  try{
    if(h.reason!=='连续整改超过三轮，请确认范围。'+proof(b,t,source).body.slice(0,800))return
    scope(b,t,{l2Review:{stage:'project',keys:info.keys,sourceStepId:source.stepId}})
  }catch{return}
  const next=escalate(ctx,t,source,info,[w],h.affected,h.reason)
  t.hold={...h,kind:'legacyRework',requiresUser:false,projectStepId:next.stepId}
  flow().refresh(b,t)
}
function releaseLegacy(ctx,t,s){
  const {b}=ctx
  valid(t.hold.projectStepId===s.stepId)
  // A reviewer that finished during the old global hold left evidence but
  // no recorded verdict. Never infer a pass from prose. Resubmit only that
  // outstanding, unchanged submission, without replaying the original work.
  const steps=flow().stepsOf(b,t)
  for(const prior of steps.filter(r=>r.kind==='review'&&r.state==='superseded'&&
    r.planRev===t.planRev&&r.l2Review?.stage==='item'&&r.evidenceId)){
    const sub=one(t.submissions,'submissionId',prior.submissionId)
    if(sub.verdict||t.submissions.some(x=>x.replaces===sub.submissionId))continue
    const [w]=selected(workers(b,t),prior.l2Review.keys)
    if(!matches(sub,w)||approved(t,w)||t.hold.affected.includes(w.stepId))continue
    check(b,t,prior,sub)
    const next=insert(ctx,t,'review',prior.l2Review,[w])
    submit(b,t,next,sub.artifactKind==='package'?sub.artifactSha256:null,sub.submissionId)
  }
  event(b,'review.migrated',{taskId:t.taskId,stepId:s.stepId,decisionId:t.hold.decisionId})
  t.hold=null
}
function solution(ctx,t,s,meta){
  const info=s.l2Review
  valid(t.l2&&info?.stage==='project'&&s.ownerId===t.roles.agentId)
  need(!meta.verdict&&!meta.action&&!meta.jobs&&!meta.to&&!meta.objection&&!meta.proposal,'INVALID_CONTROL')
  const targets=selected(workers(ctx.b,t),info.keys)
  valid(info.round===1+Math.max(...targets.map(w=>w.l2ProjectReworks||0))&&info.round<=limit)
  if(t.hold?.kind==='legacyRework')releaseLegacy(ctx,t,s)
  insert(ctx,t,'delivery',{...info,stage:'solution',sourceStepId:s.stepId},targets)
  notice(ctx,t,s,'review.solution',info.keys.join('、')+' · Project 已提交方案 '+info.round+'/3，交 Delivery 安排补差。')
}
function reopen(ctx,t,s,info,reason){
  const {b}=ctx,steps=workers(b,t)
  const ids=flow().closure(steps,info.keys)
  const impacted=steps.filter(w=>ids.includes(w.stepId))
  need(!impacted.some(w=>flow().active(w)||['terminated','blocked'].includes(w.state)),'RECONCILE_REQUIRED')
  const done=impacted.filter(w=>w.state==='succeeded')
  const targets=selected(done,info.keys)
  for(const w of done)proof(b,t,w)
  if(info.stage==='solution'){
    const project=one(b.steps,'stepId',info.sourceStepId)
    valid(project.kind==='projectRepair'&&project.planRev===t.planRev&&project.l2Review.round===info.round&&
      digest(project.l2Review.keys)===digest(info.keys)&&info.round<=limit)
  }else if(targets.some(w=>w.l2Reworks>=limit)){
    return escalate(ctx,t,s,info,targets,ids,reason)
  }
  for(const w of done){
    if(targets.includes(w)){
      if(info.stage==='solution'&&w.l2Reworks>=limit)w.l2ProjectReworks=(w.l2ProjectReworks||0)+1
      else w.l2Reworks=(w.l2Reworks||0)+1
    }
    ;(w.previousEvidence??=[]).push(w.evidenceId)
    w.continuation={attemptId:w.activeAttemptId,resultEvidenceId:w.evidenceId,resultHash:w.resultHash,
      reason:'保留已验证成果。只按退回意见补差，重验受影响部分。'}
    w.feedback=reason
    if(targets.includes(w)&&info.relatedKeys?.length){
      const deps=selected(steps,info.relatedKeys)
      w.relatedKeys=info.relatedKeys
      w.continuation.remaining='在本项内按审核和 Delivery 意见补差并复验，涉及 '+info.relatedKeys.join('、')+'。保留已通过成果，更新受影响的验证记录。'
      // Reserve overlapping resources without resetting passed dependencies.
      if(w.resources)for(const key of ['writes','environments']){
        const extra=deps.flatMap(d=>d.resources?.[key]||[])
        w.resources[key]=[...new Set([...w.resources[key],...extra])]
      }
    }
    w.planRev=t.planRev
    delete w.approvedSubmissionId;delete w.rejectedSubmissionId;delete w.carry;delete w.effectivePlanRev
    delete w.startedAt;delete w.evidenceId;delete w.resultHash;delete w.resultContractRev
    delete w.retryOf;w.activeAttemptId=null;w.proofRev=0
    flow().transition(b,w,'waiting_dependency')
    checkpoint(ctx,t,w)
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
    const affected=selected(workers(b,t),meta.affected).filter(w=>!info.relatedKeys?.includes(w.key))
    need(affected.length,'INVALID_SCOPE')
    need(affected.every(w=>info.keys.includes(w.key))&&
      (!['repair','solution'].includes(info.stage)||info.keys.length===affected.length),'INVALID_SCOPE')
    return reopen(ctx,t,s,{...info,keys:keysOf(affected),joint:info.stage==='joint'?info:info.joint},feedback(b,t,s))
  }
  need(!['repair','solution'].includes(info.stage)&&meta.action==='submit','REVIEW_REQUIRED')
  const next=insert(ctx,t,'review',{...info,sourceStepId:s.stepId},selected(workers(b,t),info.keys))
  submit(b,t,next,meta.artifactSha256)
}
function verdict(ctx,t,s,a,sub,meta){
  const {b}=ctx,steps=workers(b,t)
  need(!meta.action&&!meta.jobs&&!meta.to&&!meta.objection&&!meta.proposal&&
    (meta.verdict==='revise'||!meta.affected?.length),'INVALID_CONTROL')
  Object.assign(sub,{verdict:meta.verdict,reviewStepId:s.stepId,evidenceId:s.evidenceId,reviewedAt:now()})
  if(meta.verdict==='revise'){
    const named=selected(steps,meta.affected)
    const deps=named.filter(w=>!sub.keys.includes(w.key))
    // The frozen submission is the boundary. An unrelated or stale item
    // cannot be reopened merely by naming it in a reviewer response.
    need(deps.every(w=>matches(sub,w)&&approved(t,w)),'INVALID_SCOPE')
    if(deps.length)sub.relatedKeys=keysOf(deps)
    const targets=named.filter(w=>sub.keys.includes(w.key))
    const affected=targets.length?targets:selected(steps,sub.keys)
    sub.affected=keysOf(affected)
    for(const w of affected)w.rejectedSubmissionId=sub.submissionId
    const info={stage:'repair',keys:sub.affected,sourceStepId:s.stepId,...related(sub)}
    if(sub.stage==='joint')info.joint={stage:'joint',keys:sub.keys,reason:sub.reason}
    // A concurrently edited plan may supersede this version. Leave the
    // finding on the original result until the amendment reconciles it.
    if(sub.route==='direct'&&!t.changeGate&&!deps.length){
      valid(sub.stage==='item'&&s.l2Review.direct&&affected.length===1&&affected[0].stepId===sub.sourceStepId)
      reopen(ctx,t,s,info,proof(b,t,s).body)
    }else insert(ctx,t,'delivery',info,affected)
  }
  a.l2VerdictHash=digest(sub)
  if(meta.verdict==='pass'){
    if(sub.stage==='item')one(steps,'key',sub.keys[0]).approvedSubmissionId=sub.submissionId
    if(sub.stage==='joint'||steps.length===1&&!pendingFinal(b,t))finish(ctx,t,sub,sub.route==='direct'?s.stepId:s.l2Review.sourceStepId)
  }
}
module.exports={instructions,readyItem,upgrade,plan,append,approved,released,scope,include,check,deliver,verdict,resubmit,solution,restore}
