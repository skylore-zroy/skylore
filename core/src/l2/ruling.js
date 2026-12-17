'use strict'
// Link the question to the exact stopped attempt. Reuse its evidence, task
// and dispatch queue. There is no second conversation or polling process.
const {one,need,str,event,digest}=require('../v2/common')
const repair=require('./repair')
const {safeText}=require('../v2/context')
function ask(t,w,s,receipt){
  if(!w||w.kind!=='work'||w.mode!=='work'||w.activeAttemptId!==s.l2Mail.attemptId||
    !['reconciling','failed','blocked'].includes(w.state))return
  const rows=t.rulings??=[]
  if(rows.some(r=>r.attemptId===w.activeAttemptId&&r.status==='pending'))return
  rows.push({id:receipt.id,planRev:t.planRev,stepId:w.stepId,attemptId:w.activeAttemptId,
    projectStepId:s.stepId,status:'pending',askedAt:receipt.at})
}
function live(b,t,r){
  if(r.status!=='pending'||r.planRev!==t.planRev)return false
  const w=b.steps.find(s=>s.taskId===t.taskId&&s.stepId===r.stepId)
  if(!w||w.activeAttemptId!==r.attemptId)return false
  return w.state==='failed'||w.state==='reconciling'||w.state==='blocked'&&
    b.issues.some(q=>q.attemptId===r.attemptId&&q.state==='escalated')
}
function answer(ctx,t,{id,text}){
  const {b,p}=ctx
  const r=one(t.rulings||[],'id',str(id,256))
  need(live(b,t,r),'STALE_REVISION')
  const w=one(b.steps,'stepId',r.stepId),a=one(b.attempts,'attemptId',r.attemptId)
  const s=one(b.steps,'stepId',r.projectStepId),e=one(b.evidence,'evidenceId',s.evidenceId)
  need(s.taskId===t.taskId&&s.ownerId===p.leaderId&&s.state==='succeeded'&&s.l2Mail?.sourceId===w.stepId&&
    s.l2Mail.attemptId===a.attemptId&&s.planRev===t.planRev&&e.stepId===s.stepId&&e.sha256===s.resultHash&&
    digest(e.body)===e.sha256&&!t.paused&&!w.pauseAfterCheck&&!w.issuePaused,'STALE_REVISION')
  const reply=str(safeText(str(text,2400),true).trim(),2400)
  let q=b.issues.find(x=>x.attemptId===a.attemptId)
  if(w.state==='failed'){
    need(!q&&repair.stopped(b,a),'RECONCILE_REQUIRED')
    const proof=one(b.evidence,'evidenceId',a.reconciliation.impactRefs[0])
    const partial=b.messages.find(m=>m.messageId===a.incompleteResponse?.messageId)?.text
    q=require('../v2/issues').report(ctx,t,w,a,partial||'上次恢复未成功，保留已有成果。',
      {reason:'原会话恢复失败，用户已答复。',remaining:w.continuation?.remaining||'仅处理未完成部分。'},
      {...a.reconciliation,evidence:proof.body})
  }else{
    need(w.state==='blocked'&&q?.state==='escalated'&&q.issueId===w.issueId&&q.receipt&&
      q.planRev===t.planRev&&q.stepRev===w.stepRev&&q.plannerId===p.plannerId,'RECONCILE_REQUIRED')
    ;(q.earlierDecisions??=[]).push(q.receipt)
    delete q.receipt
    if(q.outage){
      need(repair.stopped(b,a),'RECONCILE_REQUIRED')
      q.candidates=repair.facts(ctx,t,w,a).candidates
      q.outage=false
    }
    q.state='pending'
    const c=require('../v2/flow').insert(ctx,t,'coordinate','依据用户答复接续原任务',[],q.plannerId)
    c.issueId=q.issueId
    q.coordinateStepId=c.stepId
  }
  // A response ends Project's timeout authority even if a previously
  // dispatched staffing question is still in flight. Never infer approval.
  for(const row of b.l2Staff||[])if(row.taskId===t.taskId&&row.decisionId===r.id&&row.status==='pending')
    row.userAnsweredAt=Date.now()
  q.userRuling={id:r.id,text:reply}
  Object.assign(r,{status:'answered',answeredAt:Date.now(),issueId:q.issueId})
  event(b,'l2.ruling.answered',{taskId:t.taskId,stepId:w.stepId,decisionId:r.id})
  require('./mail').note(ctx,t,{id:'answer/'+r.id,operation:'ruling',stepId:w.stepId,text:'用户已答复，Delivery 在原任务处理。'})
  require('../v2/flow').refresh(b,t)
  return {id:r.id,status:r.status,stepId:w.stepId}
}
module.exports={ask,live,answer}
