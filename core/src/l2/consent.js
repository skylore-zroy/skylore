'use strict'
// A transfer request is bound to one original task, assignment and pair of
// members. Approval to add a member is never accepted as a transfer grant.
const {need,one,get,id,position,binding,now,event,message,digest}=require('../v2/common')
const core=require('../core')
const mail=require('./mail')
function step(ctx,t,request){
  const s=one(ctx.b.steps,'stepId',request.stepId)
  need(t.l2&&ctx.b.tasks.includes(t)&&s.taskId===t.taskId&&s.ownerId===request.from,'STALE_REVISION')
  return s
}
function target(ctx,t,mid){
  const m=get(ctx.p,mid)
  need(position(ctx.p,m)==='worker'&&t.roster.some(r=>r.id===mid&&r.rev===binding(ctx.p,m)),'INVALID_TARGET')
  return m
}
function propose(ctx,t,input){
  const s=step(ctx,t,input),from=get(ctx.p,input.from),to=target(ctx,t,input.to)
  need(from.id!==to.id&&s.kind==='work'&&['repair','queue'].includes(input.type),'INVALID_TARGET')
  const key=digest([input.type,t.taskId,t.planRev,s.stepId,s.stepRev,input.issueId??null,to.id])
  const rows=t.transfers??=[]
  const old=rows.find(r=>r.key===key)
  if(old)return old
  need(!rows.some(r=>r.stepId===s.stepId&&r.status==='pending'),'PENDING_TRANSFER')
  const r={...structuredClone(input),id:id(),key,taskId:t.taskId,planRev:t.planRev,stepRev:s.stepRev,
    fromName:from.name,toName:to.name,at:Date.now(),status:'pending',bindingRev:binding(ctx.p,to)}
  rows.push(r)
  mail.note(ctx,t,{id:r.id,stepId:s.stepId,operation:'transfer.request',
    text:('请求换人 · '+from.name+' → '+to.name+(input.meta?.recheck?'，原报告人复验':'')+' · '+input.reason).slice(0,360)})
  return r
}
function decide(ctx,t,{id:requestId,approve}){
  need(typeof approve==='boolean','INVALID_INPUT')
  const r=one(t.transfers||[],'id',requestId)
  if(r.status!=='pending'){
    need(r.status===(approve?'approved':'rejected'),'STALE_APPROVAL')
    return r
  }
  const s=step(ctx,t,r)
  need(t.planRev===r.planRev&&s.stepRev===r.stepRev&&!t.paused&&!t.hold,'STALE_APPROVAL')
  r.status=approve?'approved':'rejected'
  r.decidedAt=Date.now()
  r.decidedBy='user'
  if(approve)need(binding(ctx.p,target(ctx,t,r.to))===r.bindingRev,'BINDING_CHANGED')
  if(r.type==='repair')require('../v2/issues').decide(ctx,t,r,approve)
  else if(approve){
    const {p,b}=ctx
    need(canMove(s),'STALE_APPROVAL')
    const m=get(p,r.to),prior=one(b.messages,'messageId',s.assignmentId)
    need(prior.deliveries[0]?.state==='not_sent'&&prior.recipientIds[0]===r.from,'STALE_APPROVAL')
    prior.supersededByTransfer=r.id
    const row=message(p,b,p.plannerId,s.title,{taskId:t.taskId,stepId:s.stepId,channel:'assignment',
      recipientIds:[m.id],deliveries:[{deliveryId:id(),at:now(),recipientId:m.id,state:'not_sent'}]})
    s.assignmentId=row.messageId
    delete s.instanceSessionId
    s.ownerId=m.id;s.access=core.memberAccess(p,m);s.bindingRev=r.bindingRev;s.stepRev++
    event(b,'step.assigned',{stepId:s.stepId,taskId:t.taskId,previous:r.from,memberId:m.id,transferId:r.id})
  }
  if(!approve||r.type!=='repair')mail.note(ctx,t,{id:r.id+'/result',stepId:s.stepId,operation:'transfer.decision',
    text:(approve?'换人已批准':'换人已拒绝')+' · '+r.fromName+' → '+r.toName})
  return r
}
function canMove(s){
  return s.kind==='work'&&s.state==='queued'&&!s.activeAttemptId&&!s.carry&&!s.retryOf&&
    !s.intervention&&!s.continuation&&!s.supplements?.length&&!s.feedback
}
function expire(t,s){
  for(const r of t.transfers||[])if(r.status==='pending'&&r.type==='queue'&&r.stepId===s.stepId)r.status='expired'
}
module.exports={propose,decide,canMove,expire}
