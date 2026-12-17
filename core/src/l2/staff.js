'use strict'

// A request reserves a name, never a seat or an assignment. Only an explicit
// decision can issue the narrow add-member authorization for the next layer.
const {broadcastNames}=require('../../media/routing')
const {need,str,id,get,one,event}=require('../v2/common')
const {safeText}=require('../v2/context')
const {note}=require('./mail')
const {assess}=require('./roles')

const WAIT_MS=10*60*1000
const closed=new Set(['completed','cancelled','terminated','archived','delivery_ready','delivered','answered'])
const nameKey=s=>s.normalize('NFC').toLowerCase()
const leader=(p,t)=>t.roles?.agentId??t.roles?.leaderId??p.leaderId
const taken=(p,name)=>p.members.some(m=>nameKey(m.name)===nameKey(name))
const member=(p,mid)=>mid==='user'||p.members.some(m=>m.id===mid)

function time(ctx) {
  const value=ctx.now??Date.now()
  need(Number.isSafeInteger(value)&&value>=0&&Number.isSafeInteger(value+WAIT_MS),'INVALID_TIME')
  return value
}
function field(value,max) {
  const s=str(value,max).trim()
  need(!/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(s),'INVALID_INPUT')
  return s
}
function scope({p,b},t) {
  need(p.id===b.projectId&&b.tasks.includes(t),'NOT_AUTHORIZED')
}
function current({p,b},r) {
  const t=b.tasks.find(x=>x.taskId===r.taskId)
  return t && t.planRev===r.planRev && !closed.has(t.phase) && member(p,r.from) &&
    r.projectLeadId===p.leaderId && r.projectLeadId===leader(p,t) && !taken(p,r.name)
}
function history(ctx,t) {
  scope(ctx,t)
  const rows=(ctx.b.l2Staff||[]).filter(r=>r.taskId===t.taskId)
  return structuredClone(rows.map(r=>r.status==='pending'&&!current(ctx,r)?{...r,status:'expired'}:r))
}
function pending(ctx,t) {
  return history(ctx,t).filter(r=>r.status==='pending')
}
// Only the Project conversation handler supplies the fourth argument. A
// model's proposal cannot set the time, link a decision or grant itself work.
function propose(ctx,t,{from,name,role,reason,providerId,model},prompt) {
  scope(ctx,t)
  const {p,b}=ctx
  if (from!=='user') get(p,str(from,256))
  need(!closed.has(t.phase)&&leader(p,t)===p.leaderId,'STALE_STAFF_REQUEST')
  name=field(name,24)
  need(!/[@＠]/u.test(name)&&!broadcastNames.includes(nameKey(name)),'INVALID_INPUT')
  const body={taskId:t.taskId,planRev:t.planRev,projectLeadId:p.leaderId,from,name,role:field(role,48),
    reason:str(safeText(str(reason,1000),true).trim(),1000)}
  if (providerId!=null) body.providerId=field(providerId,256)
  if (model!=null) body.model=field(model,256)
  const rows=b.l2Staff||[]
  // A retransmitted proposal never resets the user's timer, opens another
  // vote after a refusal, or acquires a second grant after an approval.
  const prior=rows.find(r=>Object.keys(body).every(k=>r[k]===body[k])&&
    r.providerId===body.providerId&&r.model===body.model)
  if (prior) {
    need(prior.status!=='pending'||current(ctx,prior),'STALE_STAFF_REQUEST')
    if (!prompt || prior.status!=='pending') return structuredClone(prior)
  } else {
    need(!taken(p,name)&&!rows.some(r=>nameKey(r.name)===nameKey(name)&&
      (r.status==='approved'||r.status==='pending'&&current(ctx,r))),'STAFF_NAME_CONFLICT')
  }
  const now=time(ctx)
  const request=prior||{...body,id:id(),status:'pending',createdAt:now,assessment:assess(p,body,t)}
  if (prompt) {
    const {askedAt,decisionId}=prompt
    need(Number.isSafeInteger(askedAt)&&askedAt>=0&&askedAt<=now,'INVALID_TIME')
    if (decisionId!=null) {
      str(decisionId,256)
      need(!rows.some(r=>r!==request&&r.decisionId===decisionId),'DECISION_ID_REUSE')
    }
    if (request.askedAt!=null) {
      need(request.askedAt===askedAt&&request.decisionId===decisionId,'STALE_STAFF_REQUEST')
      return structuredClone(request)
    }
    need(!prior||askedAt>=prior.createdAt,'INVALID_TIME')
    // With a decision link Project has already posted the question. Without
    // one, keep the inline prompt and timer in the same Store transaction.
    if (decisionId!=null) {
      request.decisionId=decisionId
      event(b,'l2.staff.requested',{taskId:t.taskId,requestId:request.id,decisionId})
    } else {
      note({...ctx,now:askedAt},t,{id:'staff/request/'+request.id,operation:'staff_requested',
        text:'是否同意新增「'+name+'」负责'+body.role+'？'+body.reason.slice(0,80)+' '+(request.assessment?.summary||'')+
          '（10 分钟未答复后，Project 才可决定。）'})
    }
    Object.assign(request,{askedAt,dueAt:askedAt+WAIT_MS})
  } else {
    event(b,'l2.staff.proposed',{taskId:t.taskId,requestId:request.id})
  }
  if (!prior) rows.push(request)
  b.l2Staff=rows
  return structuredClone(request)
}
function decide(ctx,t,input,actor) {
  scope(ctx,t)
  const {p,b}=ctx
  const {approve}=input
  need(typeof approve==='boolean','INVALID_INPUT')
  const request=one(b.l2Staff||[],'id',str(input.id,256))
  need(request.taskId===t.taskId,'NOT_FOUND')
  need(input.decisionId==null||input.decisionId===request.decisionId,'STALE_STAFF_REQUEST')
  if (actor!=='user') {
    need(actor&&actor===p.leaderId&&actor===leader(p,t)&&actor===request.projectLeadId,'NOT_AUTHORIZED')
    get(p,actor)
  }
  const status=approve?'approved':'rejected'
  if (request.status!=='pending') {
    need(request.status===status && request.decidedBy===actor,'STAFF_DECIDED')
    return structuredClone(request)
  }
  need(current(ctx,request),'STALE_STAFF_REQUEST')
  const at=time(ctx)
  need(at>=request.createdAt,'INVALID_TIME')
  need(actor==='user'||request.userAnsweredAt==null&&Number.isSafeInteger(request.askedAt)&&request.dueAt===request.askedAt+WAIT_MS&&
    at>=request.dueAt,'USER_RESPONSE_PENDING')
  const who=actor==='user'?'用户':'Project'
  note(ctx,t,{id:'staff/decision/'+request.id,operation:'staff_'+status,
    text:who+(approve?'已授权新增「':'已拒绝新增「')+request.name+'」。现有分工不变。'})
  Object.assign(request,{status,decidedBy:actor,decidedAt:at})
  if (approve) {
    const {name,role,providerId,model}=request
    request.authorization={id:id(),action:'add_member',projectId:p.id,taskId:t.taskId,
      planRev:t.planRev,requestId:request.id,name,role,by:actor,at}
    if (request.decisionId) request.authorization.decisionId=request.decisionId
    if (providerId) request.authorization.providerId=providerId
    if (model) request.authorization.model=model
  }
  return structuredClone(request)
}
module.exports={propose,decide,pending,history,WAIT_MS}
