'use strict'

// This adapter shares the project worker's Store transaction. It has no process,
// CLI, network, timer or model dependency. The only write lock is Store.change.
const {board, binding, need, str, one, id, digest} = require('../v2/common')
const {createDelivery, claim, record} = require('./delivery')
const {createRepair, applyRepair} = require('./repair')
const types = new Set(['notice','question','assignment','report','review','handoff','correction'])
const inFlight = new Set(['sending','sent','delivered','started','progress','unknown'])
const ready = (d, now) => d.status === 'queued' || d.status === 'retry_wait' && d.retryAt <= now
const member = (p, mid) => one(p.members, 'id', mid)
const projectRoute = (p, m) => ({sessionId: m.boundRoomId, routeRev: binding(p,m)})
const recipient = (p, m, route) => {
  const r = route(p, m)
  need(r && typeof r.sessionId === 'string' && r.sessionId.trim(), 'NO_SESSION')
  return {sessionId:r.sessionId, routeRev:r.routeRev}
}
function view(db, projectId, write=false) {
  const {p,b} = board(db, projectId, write)
  const data = b.communication || {version:1, messages:[], deliveries:[], repairs:[]}
  need(data.version === 1, 'UNSUPPORTED_MAILBOX')
  if (write) b.communication = data
  return {p,b,data}
}

function normalize(x) {
  need(types.has(x.kind), 'NOT_BUSINESS_MAIL')
  need(Array.isArray(x.recipientIds) && x.recipientIds.length, 'NO_RECIPIENT')
  const recipientIds = [...new Set(x.recipientIds.map(mid => str(mid,256)))].sort()
  need(x.kind !== 'correction' || x.senderId === 'user', 'CORRECTION_REQUIRES_USER')
  return {messageId:str(x.messageId,512),taskId:str(x.taskId,256),senderId:str(x.senderId,256),
    recipientIds,kind:x.kind,text:str(x.text,120000)}
}
function append({p,b,data}, x, {now,route,retryDelays}) {
  need(x.projectId===undefined || x.projectId===p.id, 'PROJECT_MISMATCH')
  const body = normalize(x)
  const fingerprint = digest(body)
  const prior = data.messages.find(m=>m.messageId===body.messageId)
  if (prior) {
    need(prior.fingerprint === fingerprint, 'MESSAGE_ID_REUSE')
    return {messageId:body.messageId, duplicate:true, deliveryIds:prior.deliveryIds}
  }
  const task=one(b.tasks,'taskId',body.taskId)
  if (body.senderId !== 'user') member(p,body.senderId)
  const deliveries = body.recipientIds.map(recipientId => createDelivery({
    deliveryId:id(),projectId:p.id,taskId:body.taskId,messageId:body.messageId,recipientId,
    ...recipient(p,member(p,recipientId),route),now,retryDelays
  }))
  const deliveryIds = deliveries.map(d=>d.deliveryId)
  data.messages.push({...body,planRev:task.planRev,createdAt:now,fingerprint,deliveryIds})
  data.deliveries.push(...deliveries)
  return {messageId:body.messageId,duplicate:false,deliveryIds}
}
function paused(t) {
  return t.paused || ['paused','cancelled','terminated','archived','completed','answered','delivery_ready'].includes(t.phase)
}

// L0 supplies the current owner / external-writer state. Check it again at
// claim time. A stale route is never silently substituted for the pinned one.
function choose(ctx, recipientId, now, route, seat) {
  const {p,b,data} = ctx
  const rows = data.deliveries.filter(d=>d.recipientId===recipientId)
  const work = rows.filter(d=>ready(d,now))
  if (!work.length) return {wait:'empty'}
  const target = p.members.find(m=>m.id===recipientId)
  if (!target || !seat || seat.externalWriter || seat.available===false) return {wait:'unavailable'}
  const bindingNow = route(p,target)
  const running = rows.filter(d=>inFlight.has(d.status) && d.sessionId===bindingNow?.sessionId)
  const priority = d => one(data.messages,'messageId',d.messageId).kind==='correction'
  work.sort((a,b)=>Number(priority(b))-Number(priority(a)))
  let wait = 'paused'
  for (const d of work) {
    const task = b.tasks.find(t=>t.taskId===d.taskId)
    if (!task || paused(task)) continue
    if (bindingNow?.sessionId!==d.sessionId || bindingNow.routeRev!==d.routeRev ||
        seat.sessionId!=null && seat.sessionId!==d.sessionId ||
        seat.routeRev!=null && seat.routeRev!==d.routeRev) {
      wait='binding_changed'
      continue
    }
    if (running.some(r=>r.status==='unknown')) return {wait:'pending_check'}
    const msg = one(data.messages,'messageId',d.messageId)
    if (msg.planRev!==task.planRev) { wait='plan_changed';continue }
    const busy = running.length || seat.busy
    if (d.mode==='steer' && (!busy || d.targetTurnId!==seat.turnId)) {
      wait='turn_changed'
      continue
    }
    if (busy) {
      if (msg.kind!=='correction') return {wait:wait==='paused'?'busy':wait}
      if (!seat.canSteer || !seat.turnId || seat.taskId!==d.taskId || seat.sessionId!==d.sessionId ||
          running.some(r=>r.taskId!==d.taskId || r.mode==='steer' ||
            r.attempts.at(-1)?.turnId!==seat.turnId)) {
        wait='correction_queued'
        continue
      }
    }
    return {d,msg,mode:busy?'steer':'send'}
  }
  return {wait}
}

class Mailbox {
  constructor(store,projectId,{now=Date.now,route=projectRoute,retryDelays}={}) {
    this.store=store
    this.projectId=str(projectId,256)
    this.clock=now
    this.route=route
    this.retryDelays=retryDelays && Array.from(retryDelays)
  }
  read() { return view(this.store.load(),this.projectId) }
  write(fn) {
    return this.store.change(db=>structuredClone(fn(view(db,this.projectId,true),
      {now:this.clock(),route:this.route,retryDelays:this.retryDelays})))
  }
  post(message) { return this.write((ctx,opt)=>append(ctx,message,opt)) }
  // Recipient lists only include lightweight headers. Only the claimed
  // envelope goes to the transport. Full history stays with the local user.
  inbox(mid) {
    const {p,data}=this.read()
    member(p,mid)
    const index=new Map(data.messages.map(m=>[m.messageId,m]))
    return data.deliveries.filter(d=>d.recipientId===mid).map(d=>{
      const {senderId,kind}=index.get(d.messageId)
      return {deliveryId:d.deliveryId,messageId:d.messageId,taskId:d.taskId,senderId,kind,
        status:d.status,createdAt:d.createdAt,updatedAt:d.updatedAt,retryAt:d.retryAt}
    })
  }
  history(taskId) {
    const {b,data}=this.read()
    one(b.tasks,'taskId',taskId)
    const matches=x=>x.taskId===taskId
    return {messages:data.messages.filter(matches),deliveries:data.deliveries.filter(matches),
      repairs:data.repairs.filter(matches)}
  }
  notices(taskId,signals=[]) {
    return require('./notices').specialNotices(this.projectId,taskId,this.history(taskId),signals)
  }
  claimNext(mid,seat) {
    return this.write((ctx,opt)=>{
      const {wait,d,msg,mode}=choose(ctx,mid,opt.now,opt.route,seat)
      if (wait) return {wait}
      const attemptId=id()
      const next=claim(d,{attemptId,now:opt.now,sessionId:d.sessionId,routeRev:d.routeRev})
      ctx.data.deliveries[ctx.data.deliveries.indexOf(d)]={...next,mode,
        ...(mode==='steer'?{targetTurnId:seat.turnId}:{})}
      const {deliveryId,projectId,recipientId,messageId,taskId,sessionId,routeRev}=d
      return {deliveryId,projectId,recipientId,messageId,taskId,sessionId,routeRev,attemptId,
        planRev:msg.planRev,mode,...(mode==='steer'?{turnId:seat.turnId}:{}),senderId:msg.senderId,kind:msg.kind,text:msg.text}
    })
  }
  receipt(deliveryId,event) {
    return this.write(({data},opt)=>{
      const old=one(data.deliveries,'deliveryId',deliveryId)
      need(!old.targetTurnId || !event.turnId || old.targetTurnId===event.turnId,'TURN_MISMATCH')
      const d=record(old,{...event,now:opt.now})
      data.deliveries[data.deliveries.indexOf(old)]=d
      return {deliveryId,status:d.status,retryAt:d.retryAt}
    })
  }
  cancel(deliveryId) {
    return this.write(({data},opt)=>{
      const d=one(data.deliveries,'deliveryId',deliveryId)
      if (d.status==='cancelled') return false
      need(['queued','retry_wait'].includes(d.status),'ALREADY_DISPATCHED')
      Object.assign(d,{status:'cancelled',updatedAt:opt.now,retryAt:null})
      return true
    })
  }
  // Recovery after a process failure is evidence-driven. Never turn an
  // abandoned sending attempt back into a new queued message on startup.
  pending() {
    const {b,data}=this.read(), now=this.clock()
    const tasks=new Set(b.tasks.filter(t=>!paused(t)).map(t=>t.taskId))
    const recipients=new Set()
    let retryAt=null
    for (const d of data.deliveries) {
      if (!tasks.has(d.taskId)) continue
      if (ready(d,now)) recipients.add(d.recipientId)
      else if (d.status==='retry_wait' && (retryAt===null || d.retryAt<retryAt)) retryAt=d.retryAt
    }
    return {recipients:[...recipients],retryAt}
  }
  observations() {
    const {b,data}=this.read()
    const waiting=new Set(b.tasks.filter(paused).map(t=>t.taskId))
    return data.deliveries.map(d=>{
      const {projectId,taskId,deliveryId,recipientId,status,createdAt,updatedAt}=d
      return {projectId,taskId,deliveryId,recipientId,status,createdAt,updatedAt,
        attemptId:d.attempts.at(-1)?.attemptId,waitReason:waiting.has(taskId)?'paused':undefined}
    })
  }
  openRepair(input) {
    return this.write(({b,p,data})=>{
      need(input.projectId===p.id,'PROJECT_MISMATCH')
      const task=one(b.tasks,'taskId',input.taskId)
      need(input.planRev==null || input.planRev===task.planRev,'STALE_REPAIR')
      // Roles are defaults. The caller may designate other members for this
      // issue. Replies still have to identify the exact participant and round.
      const fresh=createRepair({deliveryId:p.plannerId,projectLeadId:p.leaderId,...input,planRev:task.planRev})
      for (const mid of [fresh.reporterId,fresh.deliveryId,fresh.projectLeadId]) member(p,mid)
      const prev=data.repairs.find(r=>r.issueId===fresh.issueId)
      if (prev) {
        need(prev.openHash===digest(fresh),'ISSUE_ID_REUSE')
        return prev
      }
      const row={...fresh,planRev:task.planRev,openHash:digest(fresh)}
      data.repairs.push(row)
      return row
    })
  }
  // Persist the decision and its outbound message in a single journal frame.
  repair(issueId,event) {
    return this.write((ctx,opt)=>{
      const rows=ctx.data.repairs, prev=one(rows,'issueId',issueId)
      const task=one(ctx.b.tasks,'taskId',prev.taskId)
      if (!prev.history.some(h=>h.eventId===event.eventId))
        need(prev.planRev===task.planRev,'STALE_REPAIR')
      member(ctx.p,event.actorId)
      const {state,message}=applyRepair(prev,event)
      const mail=message ? append(ctx,message,opt) : null
      rows[rows.indexOf(prev)]={...state,openHash:prev.openHash}
      return {state,mail}
    })
  }
}
module.exports={Mailbox}
