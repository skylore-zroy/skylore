'use strict'

const {Mailbox, createMonitor, fromBoard} = require('../l1')
const delivery = require('../l1/delivery')
const {need, str, get, one, id, digest, event} = require('../v2/common')
const {safeText} = require('../v2/context')

const BATCH = 32
const TEXT = 16000
const topics = new Map(Object.entries({
  alert:'report', consult:'question', reply:'report', request:'question', decision:'notice', staff:'notice'
}))
const clock = ctx => ctx.now ?? Date.now()

function scope({p,b},t,stepId) {
  need(p.id===b.projectId && b.tasks.includes(t), 'NOT_AUTHORIZED')
  if (stepId!=null) need(one(b.steps,'stepId',str(stepId,256)).taskId===t.taskId,'INVALID_TARGET')
}

// Borrow the caller's transaction. L2 recipients read from their local inbox.
// Keeping this L1 mailbox separate from b.communication prevents a connected
// transport from sending the same input again on a second model turn.
function local(ctx,t,stepId) {
  scope(ctx,t,stepId)
  const {p,b}=ctx
  const view={projectId:p.id,tasks:b.tasks,communication:b.l2Mail}
  const db={projects:[p],boards:[view]}
  const box=new Mailbox({load:()=>db,change:fn=>fn(db)},p.id,{
    now:()=>clock(ctx),retryDelays:[],
    route:(_,m)=>({sessionId:'inbox/'+m.id,routeRev:1})
  })
  return {box,view}
}

function project(m,d) {
  return {id:m.messageId,taskId:m.taskId,stepId:m.stepId,from:m.senderId,to:d.recipientId,
    kind:m.topic,text:m.text,createdAt:m.createdAt,readAt:d.status==='completed'?d.updatedAt:null,
    deliveryId:d.deliveryId,planRev:m.planRev}
}

function record(ctx,t,{id,from,to,kind,text,stepId=null}) {
  const {box,view}=local(ctx,t,stepId)
  const result=box.post({messageId:id,taskId:t.taskId,senderId:from,recipientIds:[to],
    kind:topics.get(kind)??kind,text:str(text,TEXT)})
  const data=view.communication
  const m=one(data.messages,'messageId',id)
  if (result.duplicate) {
    // Different L2 topics can share an L1 kind. Both the topic and its step
    // must still match before treating a replay as the same request.
    need(m.topic===kind && m.stepId===stepId,'MESSAGE_ID_REUSE')
  } else {
    Object.assign(m,{topic:kind,stepId})
    ctx.b.l2Mail=data
    event(ctx.b,'l2.mail.posted',{taskId:t.taskId,stepId,messageId:id,memberId:to})
  }
  return {...project(m,one(data.deliveries,'deliveryId',result.deliveryIds[0])),duplicate:result.duplicate}
}

// The task owner can inspect all mail. A member only gets their own unprocessed
// messages, oldest first, without advancing a cursor or dropping the overflow.
function history(ctx,t) {
  const {messages,deliveries}=local(ctx,t).box.history(t.taskId)
  const byId=new Map(deliveries.map(d=>[d.messageId,d]))
  return messages.map(m=>project(m,byId.get(m.messageId)))
}
function inbox(ctx,t,memberId,messageId) {
  get(ctx.p,memberId)
  const {messages,deliveries}=local(ctx,t).box.history(t.taskId)
  const unread=new Map(deliveries.filter(d=>d.recipientId===memberId && d.status==='queued' &&
    (messageId===undefined || d.messageId===messageId))
    .map(d=>[d.messageId,d]))
  const rows=[]
  let budget=2*TEXT
  for (const m of messages) {
    const d=unread.get(m.messageId)
    if (!d) continue
    if (m.topic==='alert'&&ctx.b.steps.some(s=>s.taskId===t.taskId&&s.stepId===m.stepId&&s.state==='superseded')) continue
    if (rows.length===BATCH || m.text.length>budget) break
    rows.push(project(m,d))
    budget-=m.text.length
  }
  return rows
}

// An explicit acknowledgement completes only the selected local reads. It
// provides no evidence of native acceptance, execution or task completion.
function ack(ctx,t,memberId,ids) {
  get(ctx.p,memberId)
  need(Array.isArray(ids) && ids.length<=BATCH,'INVALID_INPUT')
  const wanted=new Set(ids.map(key=>str(key,512)))
  const {deliveries}=local(ctx,t).box.history(t.taskId)
  const matches=deliveries.filter(d=>d.recipientId===memberId && wanted.has(d.messageId))
  need(matches.length===wanted.size,'NOT_FOUND')
  const pending=matches.filter(d=>d.status!=='completed')
  if (!pending.length) return 0
  const now=clock(ctx)
  for (const d of pending) {
    const attemptId=id()
    const claimed=delivery.claim(d,{attemptId,now,sessionId:d.sessionId,routeRev:d.routeRev})
    Object.assign(d,delivery.record(claimed,{attemptId,now,kind:'completed'}))
  }
  event(ctx.b,'l2.mail.read',{taskId:t.taskId,memberId,messageIds:pending.map(d=>d.messageId)})
  return pending.length
}

function note(ctx,t,{id,operation,text,stepId=null}) {
  scope(ctx,t,stepId)
  const {p,b}=ctx
  const noticeId=digest([p.id,t.taskId,'l2',str(id,512)])
  str(operation,80)
  text=str(safeText(str(text,400),true).replace(/\s+/g,' ').trim(),400)
  const existing=b.l2Notes?.find(n=>n.noticeId===noticeId)
  if (existing) {
    need(existing.operation===operation && existing.stepId===stepId && existing.text===text,'NOTICE_ID_REUSE')
    return {...existing}
  }
  const row={noticeId,id,kind:'system_notice',operation,text,at:clock(ctx),projectId:p.id,taskId:t.taskId,stepId}
  b.l2Notes??=[]
  b.l2Notes.push(row)
  event(b,'l2.notice',{taskId:t.taskId,stepId,noticeId})
  return {...row}
}

function connected({p,b}) {
  return new Mailbox({load:()=>({projects:[p],boards:[b]})},p.id)
}

// status.read is a snapshot, not a subscription. Keep unresolved alerts visible
// across polls, with a stable key and occurrence time even after a restart.
function monitor(ctx,t) {
  scope(ctx,t)
  const {b}=ctx
  const matches=x=>x.taskId===t.taskId
  const steps=b.steps.filter(matches)
  const rows=fromBoard({...b,steps}).concat(connected(ctx).observations().filter(matches))
  const byAttempt=new Map(steps.filter(s=>s.activeAttemptId).map(s=>[s.activeAttemptId,s.stepId]))
  const byDelivery=new Map(rows.map(r=>[r.deliveryId,r]))
  const quietMs=ctx.quietMs??300000
  return createMonitor({quietMs}).scan(rows,clock(ctx)).map(signal=>{
    const row=byDelivery.get(signal.deliveryId)
    const at=signal.reason==='quiet' ? (row.lastProgressAt??row.updatedAt??row.createdAt)+quietMs : row.updatedAt
    const stepId=byAttempt.get(signal.attemptId)??steps.find(s=>s.stepId===signal.deliveryId)?.stepId
    return {...signal,at:at??signal.at,stepId}
  })
}

const special=new Map(Object.entries({
  'step.assigned':'transferred','mailbox.waiting':'writer_busy',
  'mailbox.sent':'retry','mailbox.forked':'session_changed'
}))
const time=value=>typeof value==='string'?Date.parse(value):value

function notes(ctx,t) {
  const {b,p}=ctx
  const projectId=p.id,taskId=t.taskId
  const signals=monitor(ctx,t)
  const links=new Map()
  const items=new Map()
  const add=n=>{ if (!items.has(n.noticeId)) items.set(n.noticeId,n) }
  for (const n of b.l2Notes||[]) if (n.taskId===taskId && n.projectId===projectId) add({...n})
  for (const e of b.events) {
    if (e.taskId!==taskId || !special.has(e.kind) || e.repair || e.transferId) continue
    const eventId=e.mailId||e.eventId
    signals.push({projectId,taskId,eventId,reason:special.get(e.kind),stepId:e.stepId,
      attemptId:e.attemptId,recipientId:e.memberId,at:time(e.at)})
  }
  for (const m of b.l2Mail?.messages||[]) {
    if (m.taskId===taskId && m.kind==='correction')
      signals.push({projectId,taskId,eventId:m.messageId,reason:'correction',stepId:m.stepId,at:m.createdAt})
  }
  for (const signal of signals) {
    const {reason,stepId,attemptId,deliveryId}=signal
    const id=signal.eventId||attemptId||deliveryId
    links.set(digest([projectId,taskId,reason,id]),{id,stepId,attemptId,deliveryId})
  }
  for (const n of connected(ctx).notices(taskId,signals)) add({...n,...links.get(n.noticeId)})

  // Issue evidence outlives the rolling board event buffer. Link to it without
  // copying private reports, tool output or partial artifacts into the feed.
  for (const q of b.issues||[]) {
    if (q.taskId!==taskId) continue
    function issue(operation,at,text,evidenceId) {
      if (!Number.isFinite(time(at))) return
      const noticeId=digest([projectId,taskId,operation,q.issueId])
      add({noticeId,id:q.issueId,projectId,taskId,stepId:q.stepId,issueId:q.issueId,evidenceId,
        kind:'system_notice',operation,at:time(at),text})
    }
    issue('issue_opened',q.createdAt,'成员已报告技术问题，交 Delivery 核查。',q.impactId)
    if (q.state==='escalated') issue('escalate',q.receipt?.at,'Delivery 已提交需要决策的问题。',q.receipt?.evidenceId)
    if (q.state==='resolved') issue('resolved',q.resolvedAt,'补差已完成，原步骤记录已保留。',q.receipt?.evidenceId)
  }
  return [...items.values()].sort((a,b)=>a.at-b.at)
}

module.exports={TEXT,record,inbox,ack,history,note,monitor,notes}
