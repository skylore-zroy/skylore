'use strict'
// Only a manager's completed, version-bound resolution can approve a design.
// Do not infer consent by searching for an affirmative substring.
const {need,id,digest}=require('./common')
const conditions=require('./conditions')
const valid=value=>need(value,'STALE_SUBMISSION')
const line=s=>s.trim().replace(/[。.]$/u,'')
const positive=/^(?:批准当前设计定稿|批准当前版本设计定稿|同意当前设计定稿|当前设计批准定稿|页面与接口按独立方案定稿|页面及接口设计定稿)$/u
const rationale=/^(?:已核对当前提案、验收和依赖|完整核对依赖|满足用户验收与先决条件|已核对修订提案和验收|已核对用户确认及当前提案)$/u
const returned=/^(?:(?:两份提案均|全部提案|当前设计)?退回(?:修订)?(?:，未定稿，禁止实施)?)$/u
const deferred=/^暂缓定稿(?:，须等用户明确确认后才能实施|，等待用户确认)?$/u
const keys=['decision','reason','taskId','designStatus','decisionId','planRev','proposalHash']
function declaration(meta){
  const info={}
  for(const k of keys)if(Object.hasOwn(meta,k)){
    if(['string','number'].includes(typeof meta[k]))info[k]=meta[k]
    else info.unknown=true
  }
  if(Object.keys(meta).some(k=>!keys.includes(k)&&
    !(['changesGoal','changesPermissions','changesAuthorization'].includes(k)&&meta[k]===false)))info.unknown=true
  return info
}
function scopeHash(t,rev){
  // The frozen design also belongs to the brief and all prior decisions.
  return digest([t.taskId,t.briefId,t.inboxId,t.goal,t.domains,t.acceptance,t.prerequisites,
    t.decisions.filter(d=>d.fromPlanRev<rev)])
}
function request(t,proposalHash){
  if(proposalHash)return {taskId:t.taskId,planRev:t.planRev,decisionId:t.hold.decisionId,proposalHash}
}
// Legacy answers are accepted only as complete, unambiguous statements on
// the first design submission. Named proposals must identify this exact pair.
function legacyPair(b,t,q,decision){
  const ids=/^采用 ([A-Z]+[0-9]+) 与 ([A-Z]+[0-9]+)，按提案实施$/u.exec(decision)
  if(!ids||ids[1]===ids[2])return false
  const rows=t.proposals.filter(p=>p.planRev===q.planRev)
  if(rows.length!==2)return false
  const tokens=rows.map(p=>b.evidence.find(e=>e.evidenceId===p.evidenceId)?.body.match(/[A-Za-z0-9_-]+/g)||[])
  return [0,1].some(i=>tokens[i].includes(ids[1])&&tokens[1-i].includes(ids[2]))
}
function classify(b,t,q,text,d,confirmed,basis){
  const body=line(text),decision=line(d.decision),reason=line(d.reason)
  if(d.unknown||d.taskId!==undefined&&d.taskId!==q.taskId)return 'uncertain'
  const typed=['designStatus','decisionId','planRev','proposalHash'].some(k=>Object.hasOwn(d,k))
  if(typed&&(d.taskId!==q.taskId||d.decisionId!==q.decisionId||d.planRev!==q.planRev||d.proposalHash!==q.proposalHash))return 'uncertain'
  // A partial pair cannot stand in for a larger or unrelated set of domains.
  if([body,decision].some(x=>x.includes('页面')||x.includes('两领域'))&&
    (new Set(t.domains).size!==2||!t.domains.includes('页面')||!t.domains.includes('接口')||
    t.proposals.filter(p=>p.planRev===q.planRev).length!==2))return 'uncertain'
  let outcome='uncertain'
  if(returned.test(body)&&returned.test(decision)&&
    /^(?:字段顺序冲突，须重新提交提案|须补足验收依据并重新提案|须修订提案后重新提交)$/u.test(reason))outcome='returned'
  if(deferred.test(body)&&deferred.test(decision)&&
    /^尚未收到用户(?:对两项提案的)?确认$/u.test(reason))outcome='deferred'
  const first=!confirmed&&!t.decisions.some(x=>x.fromPlanRev<q.planRev&&(x.design||x.designOutcome))
  if((typed||first)&&rationale.test(reason)&&
    (positive.test(body)&&body===decision||
      !typed&&body==='采用两领域提案'&&decision==='页面与接口按独立方案定稿'||
      !typed&&positive.test(body)&&legacyPair(b,t,q,decision))){
    if(!confirmed&&reason==='已核对用户确认及当前提案')return 'uncertain'
    outcome='approved'
  }
  if(typed&&d.designStatus!==outcome)return 'uncertain'
  if(outcome==='approved'&&!confirmed&&basis.status!=='none')
    return basis.status==='required'?'deferred':'uncertain'
  return outcome
}
function publicResult(b,t,s){
  const a=b.attempts.find(a=>a.attemptId===s.activeAttemptId)
  const e=b.evidence.find(e=>e.evidenceId===s.evidenceId)
  const m=b.messages.findLast(m=>m.attemptId===s.activeAttemptId&&m.channel==='answer'&&m.item==='main')
  valid(a?.taskId===t.taskId&&a.stepId===s.stepId&&a.planRev===s.planRev&&a.bindingRev===s.bindingRev&&
    a.dispatchAt&&a.resultRef===s.evidenceId&&s.taskId===t.taskId&&
    t.roster.some(x=>x.id===s.ownerId&&x.rev===s.bindingRev)&&
    e?.kind==='result'&&e.taskId===t.taskId&&e.attemptId===s.activeAttemptId&&e.stepId===s.stepId&&
    e.sha256===s.resultHash&&digest(e.body)===s.resultHash&&
    m?.sealed&&m.stepId===s.stepId&&m.taskId===t.taskId&&m.senderId===s.ownerId&&m.text===e.body)
  return {a,e,m}
}
function proposalFingerprint(b,t,s,row){
  const {e,m}=publicResult(b,t,s)
  const assignment=b.messages.find(x=>x.messageId===s.assignmentId)
  valid(assignment?.taskId===t.taskId&&assignment.stepId===s.stepId&&assignment.channel==='assignment'&&
    assignment.text===s.title&&assignment.recipientIds.length===1&&assignment.recipientIds[0]===s.ownerId)
  return digest([row,s.key,s.title,s.assignmentId,s.acceptance,s.domain,m.messageId,e.sha256])
}
function wait(b,t,s,r){
  const decisionId=id(),planRev=t.planRev
  const conditionHash=digest(r.conditions)
  // Legacy clients use instruction as an example answer. Current clients bind by decisionId.
  const round=1+b.steps.filter(x=>x.taskId===t.taskId&&x.designRuling?.wait).length
  const instruction='我确认第'+round+'次提交的设计，可以开始实施'
  const title=r.outcome==='deferred'?'暂缓定稿，等待用户确认':'设计裁决不明确或有冲突，待核实'
  const sourceNames={goal:'原目标',acceptance:'验收',prerequisites:'先决条件',supplement:'用户补充',answer:'补充答复',body:'补充裁决正文',decision:'补充裁决',reason:'补充裁决理由'}
  const labels=r.conditions.entries.filter(e=>['required','uncertain'].includes(e.status)).map(e=>{
    const source=b.steps.find(x=>x.stepId===e.stepId).conditionBasis
    const names=source.clarificationId?{...sourceNames,answer:'澄清答复',body:'采纳正文',decision:'采纳裁决',reason:'采纳理由'}:sourceNames
    const fields=[...new Set(source.sources.map(x=>names[x.field]))]
    if(source.clarificationId&&!fields.length)fields.push('澄清裁决声明')
    return 'v'+e.planRev+' '+(fields.join('、')||'结构化确认要求')
  })
  const origin=labels.length?'确认条件来源为'+labels.join('，')+'。':''
  const reason=[origin+title+'。请核对本版全部提案和裁决原文。',r.declaration.decision,r.declaration.reason,
    '如同意，请直接回复是否按这版方案继续。收到明确答复后交经理复裁。'].join('\n')
  return {kind:'design',decisionId,planRev,conditionHash,sourceStepId:s.stepId,proposalHash:r.request.proposalHash,
    requiresUser:true,outcome:r.outcome,instruction,reason}
}
function checkReceipt(b,t,waiting,confirmation,text){
  valid(waiting&&confirmation)
  const {decisionId,planRev}=waiting
  valid(require('./intervention').affirmative(text,true)||text===waiting.instruction)
  const payload={taskId:t.taskId,planRev,decisionId,text}
  const receipt=b.commands.find(c=>c.id===confirmation.commandId)
  valid(receipt&&confirmation.holdHash===digest(waiting)&&confirmation.commandHash===digest({op:'decision.answer',payload})&&
    receipt.hash===confirmation.commandHash&&receipt.result?.commandId===receipt.id&&receipt.result.taskId===t.taskId&&
    receipt.result.designConfirmationHash===digest(confirmation))
}
// Reconstruct the authorization chain without trusting a cached outcome or
// the task's frozen flag. Each pending ruling consumes exactly one receipt.
function history(b,t,rev,hash){
  const basis=conditions.current(b,t,rev)
  let last
  for(const s of b.steps.filter(s=>s.taskId===t.taskId&&s.planRev===rev&&s.kind==='resolve'&&s.state==='succeeded')){
    const {a,e,m}=publicResult(b,t,s),r=s.designRuling
    valid(r?.request&&r.conditions&&digest(r.conditions)===digest(basis)&&r.declaration&&a.designRulingHash===digest(r)&&r.messageId===m.messageId&&
      r.evidenceId===e.evidenceId&&r.resultHash===e.sha256&&r.scopeHash===scopeHash(t,rev)&&
      s.ownerId===t.roles.agentId&&a.status==='succeeded'&&r.request.taskId===t.taskId&&r.request.planRev===rev&&
      r.request.proposalHash===hash&&a.designRequestHash===digest(r.request))
    if(r.wait)valid(r.wait.conditionHash===digest(basis)&&r.wait.proposalHash===hash&&r.wait.planRev===rev)
    if(last){
      checkReceipt(b,t,last.wait,r.confirmation,r.answer)
      valid(r.request.decisionId===last.wait.decisionId&&r.question===last.wait.reason)
    }else valid(!r.confirmation)
    valid(classify(b,t,r.request,e.body,r.declaration,!!r.confirmation,basis)===r.outcome)
    last=r
  }
  return last
}
function checkPending(b,t,hash){
  const last=history(b,t,t.planRev,hash)
  if(!last){valid(t.hold?.kind!=='design'&&!t.hold?.confirmation);return}
  const {userAnswer,confirmation,...rest}=t.hold||{}
  valid(last.wait&&digest(rest)===digest(last.wait))
  if(userAnswer||confirmation){
    checkReceipt(b,t,last.wait,confirmation,userAnswer)
  }
}
function record(b,t,s,a,hash,meta){
  const {e,m}=publicResult(b,t,s)
  const q=request(t,hash),h=t.hold
  valid(a.designRequestHash===digest(q))
  const info=declaration(meta)
  const basis=conditions.current(b,t)
  // contract.validate has checked the previous rulings and receipt in this transaction.
  const outcome=classify(b,t,q,e.body,info,!!h.confirmation,basis)
  const r={request:q,outcome,conditions:basis,declaration:info,messageId:m.messageId,evidenceId:e.evidenceId,
    scopeHash:scopeHash(t,q.planRev),resultHash:e.sha256,
    question:h.reason,answer:h.userAnswer,confirmation:h.confirmation}
  if(outcome==='deferred'||outcome==='uncertain')r.wait=wait(b,t,s,r)
  s.designRuling=r
  a.designRulingHash=digest(r)
  return r
}
function verify(b,t,d,hash){
  const ref=d.design,rev=d.fromPlanRev
  const s=b.steps.find(x=>x.stepId===ref.stepId)
  const r=history(b,t,rev,hash)
  valid(r?.outcome==='approved'&&!r.wait&&s?.designRuling===r&&ref.rulingHash===digest(r)&&ref.proposalHash===hash&&
    d.by===s.ownerId&&d.question===r.question&&d.answer===r.answer&&r.request.decisionId===d.decisionId&&
    d.decision===r.declaration.decision&&d.reason===r.declaration.reason&&ref.resultHash===s.resultHash&&
    d.toPlanRev===rev+1&&(t.planRev===d.toPlanRev||require('./plan-history').followsDesign(b,t,d.toPlanRev))&&t.decisions.at(-1)===d&&t.contractFrozen===true)
}
module.exports={request,proposalFingerprint,checkPending,record,verify}
