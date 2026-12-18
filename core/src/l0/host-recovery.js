'use strict'

const {board,need,one,get,binding,digest,event,now}=require('../v2/common')
const core=require('../core')
const {mayMarkUnsent,uncertain,reconcile}=require('../v2/scheduler')
const flow=require('../v2/flow')
const mailbox=require('../v2/mailbox')
const guidance=require('../v2/guidance')
const control=require('../v2/member-control')
const state=require('./state')
const {physical,extras}=require('../v2/instances')

function route(ctx,taskId){
  const task=taskId&&ctx.b.tasks.find(t=>t.taskId===taskId)
  if(!task||task.adoption)return ctx
  const p=state.routed(ctx.p,task.roster)
  // saveNative requires a consistent graph. Rooms are owned by the Store,
  // but each task sees only its frozen member routing, even on late saves.
  const db={...ctx.db,projects:ctx.db.projects.map(row=>row===ctx.p?p:row)}
  return {...ctx,p,db}
}
function policy(config,profiles,workspace,capacitySince=()=>0){
  const {workerEpoch,instanceId}=config
  return {
    route,notes:state.notes,nativeProof:state.nativeProof,
    authorized({p,b},t,commandId){
      if(t.adoption)return
      for(const r of t.roster){
        const m=get(p,r.id)
        if(!r.sessionId)Object.assign(r,state.pin(p,m))
        const provider=profiles.find(x=>x.id===m.provider)
        if(provider)r.profileHash??=digest(provider)
      }
      t.l0Grant={workerEpoch,instanceId,workspace,hostId:t.executor,ownerRev:t.executorRev,commandId}
      const inbox=one(b.inbox,'inboxId',t.inboxId)
      const request=one(b.messages,'messageId',inbox.sourceMessageId)
      const pin=one(t.roster,'id',inbox.memberId)
      if(t.caller)request.source='caller'
      else Object.assign(request,{sessionId:pin.sessionId,routeRev:pin.routeRev})
    },
    claimed({p,b},s,a,t,m,profile){
      const pin=one(t.roster,'id',m.id)
      need(t.l0Grant?.workerEpoch===workerEpoch&&b.l0Worker?.instanceId===instanceId,'OWNER_CHANGED')
      need(pin.sessionId&&pin.profileHash===digest(profile),'BINDING_CHANGED')
      if(t.l2&&m.id===p.plannerId&&!s.l2Mail){
        const advice=require('../v2/capacity').advise(p,b,Date.now(),capacitySince())
        if(advice.length)a.capacityAdvice=advice
      }
      const seat=physical(m,s),slots=extras(m)
      a.instanceNumber=slots.find(x=>x.sessionId===s.instanceSessionId)?.instanceNumber||1
      if(profile.kind==='claude'&&slots.length){
        a.claudeSessionId=seat.currentSessionId
        a.resumeClaude=b.attempts.some(x=>x.claudeSessionId===a.claudeSessionId&&x.status==='succeeded')
      }
      Object.assign(a,{workerEpoch,instanceId,sessionId:s.instanceSessionId||pin.sessionId,routeRev:pin.routeRev,
        memberId:m.id,roomId:seat.boundRoomId,providerId:m.provider,model:m.codexModel||profile.model||null})
      const inbox=one(b.inbox,'inboxId',t.inboxId)
      const assignment=s.assignmentId&&one(b.messages,'messageId',s.assignmentId)
      s.deliveryId??=assignment?.deliveries?.[0]?.deliveryId||s.stepId
      a.deliveryId=s.deliveryId
      a.messageId=assignment?.messageId||inbox.sourceMessageId
    }
  }
}
function authentic(ctx,t,workspace,workerEpoch){
  const g=t.l0Grant
  return g&&g.workspace===workspace&&g.workerEpoch<workerEpoch&&g.hostId===t.executor&&
    g.ownerRev===t.executorRev&&ctx.b.commands.some(c=>c.workspace===workspace&&
      c.id===g.commandId&&c.result.taskId===t.taskId)
}
function untouched(b,t,s,a){
  const g=t.l0Grant
  return a.hostId===g.hostId&&a.workerEpoch===g.workerEpoch&&a.instanceId===g.instanceId&&a.ownerRev===g.ownerRev&&
    a.status==='starting'&&s.state==='starting'&&a.bindingRev===s.bindingRev&&a.planRev===s.planRev&&
    a.taskId===s.taskId&&a.stepId===s.stepId&&a.deliveryState==='not_sent'&&
    !a.preparingAt&&!a.dispatchAt&&!a.inputHash&&!a.resultRef&&mayMarkUnsent(b,a)&&
    !b.messages.some(row=>row.attemptId===a.attemptId||row.deliveries?.some(d=>d.attemptId===a.attemptId))
}
function verifiedResult(b,s){
  const a=b.attempts.find(a=>a.attemptId===s.activeAttemptId)
  const e=b.evidence.find(x=>x.evidenceId===s.evidenceId)
  return a?.status==='succeeded'&&a.deliveryState==='acknowledged'&&a.resultRef===s.evidenceId&&
    e?.attemptId===a.attemptId&&e.taskId===s.taskId&&e.stepId===s.stepId&&
    e.sha256===s.resultHash&&digest(e.body)===e.sha256
}
function ready(ctx,t,s,profiles){
  const {p,b}=ctx
  const pin=t.roster.find(r=>r.id===s.ownerId)
  const m=p.members.find(x=>x.id===s.ownerId)
  const profile=m&&profiles.find(v=>v.id===m.provider)
  if(!pin?.sessionId||!profile||pin.profileHash!==digest(profile)||s.bindingRev!==binding(p,m)||
    s.bindingRev!==pin.rev||!flow.allowed(t,s)||!guidance.current(t,s))return false
  // Pending mail postpones the summary. Restore ownership so the original
  // caller can answer it. Dispatch still checks flow.ready before finishing.
  const check=t.l2&&s.kind==='summary'?flow.dependenciesReady:flow.ready
  if(!check(b,t,s))return false
  if(!s.mailbox)return true
  const a=b.attempts.find(x=>x.attemptId===s.retryOf)
  const thread=core.boundRoom(p,physical(m,s))?.codexThread
  return thread&&s.mailbox.route===digest(thread.id)&&mailbox.unsent(a)&&mayMarkUnsent(b,a)&&
    a.stepId===s.stepId&&a.taskId===t.taskId&&a.planRev===s.planRev&&
    a.bindingRev===s.bindingRev&&a.sessionId===(s.instanceSessionId||pin.sessionId)&&a.workerEpoch<=t.l0Grant.workerEpoch
}
// Per-project kernel lock has already excluded all older writers. Persist
// claims, negative delivery evidence and ownership transfer in one transaction.
// An old PID alone, absence of dispatchAt or a clean shutdown is insufficient.
function recover(host,config,profiles,workspace){
  const {projectId,root,workerEpoch,instanceId}=config
  const {store,scheduler}=host
  const grants=store.change(db=>{
    const ctx=board(db,projectId),{p,b}=ctx,resume=[]
    need(db.projects.length===1&&db.boards.length===1&&p.root===root&&p.l0,'PROJECT_MISMATCH')
    need(workerEpoch>(b.l0Worker?.workerEpoch||0),'OWNER_CHANGED')
    b.l0Worker={workerEpoch,instanceId,hostId:scheduler.hostId,pid:process.pid,openedAt:now()}
    for(const t of b.tasks){
      const steps=flow.stepsOf(b,t)
      const authorized=authentic(ctx,t,workspace,workerEpoch)
      for(const s of steps.filter(s=>['starting','running','pausing'].includes(s.state))){
        const a=one(b.attempts,'attemptId',s.activeAttemptId)
        const unsent=authorized&&untouched(b,t,s,a)
        const stopping=control.stopping(s)
        uncertain(b,s,a,unsent?'BEFORE_PREPARATION':'HOST_LOST')
        if(unsent){
          reconcile(ctx,s,{attemptId:a.attemptId,outcome:'not_sent',terminated:true,effects:'none',
            evidence:'l0:exclusive-owner-before-connection:'+a.workerEpoch})
          if(!stopping){
            s.retryOf=a.attemptId
            s.activeAttemptId=null
            s.proofRev=0
            flow.transition(b,s,s.pauseAfterCheck?'paused':'waiting_dependency')
            delete s.pauseAfterCheck
          }
          flow.refresh(b,t)
        }
        if(t.l2&&authorized&&!unsent&&!stopping&&!s.pauseAfterCheck&&!t.paused)
          require('../l2/dispatch').transport(route(ctx,t.taskId),t,s,a)
        event(b,'recovery.attempt',{taskId:t.taskId,stepId:s.stepId,attemptId:a.attemptId,
          workerEpoch,action:unsent?'not_sent':'reconcile'})
      }
      if(authorized&&t.l2&&t.caller&&t.hold?.requiresUser&&!t.paused&&!t.adoption)
        require('../l2/review').restore(route(ctx,t.taskId),t)
      if(!authorized||t.paused||t.adoption||t.hold?.requiresUser&&!t.hold.userAnswer||
        ['answered','delivered','delivery_ready'].includes(t.phase)||steps.some(s=>flow.active(s)&&(!t.l2||s.state!=='reconciling')))continue
      const queued=flow.stepsOf(b,t).filter(s=>s.state==='queued')
      const pending=t.l2&&(t.transfers?.some(r=>r.status==='pending')||
        require('../l2/staff').pending(ctx,t).length||steps.some(s=>s.state==='reconciling'||s.state==='blocked'||s.state==='failed'))
      if(!queued.length&&!pending)continue
      const routed=route(ctx,t.taskId)
      if(steps.some(s=>s.state==='succeeded'&&!verifiedResult(b,s))||!queued.every(s=>ready(routed,t,s,profiles))){
        event(b,'recovery.withheld',{taskId:t.taskId,workerEpoch})
        continue
      }
      t.executor=scheduler.hostId
      t.executorRev++
      Object.assign(t.l0Grant,{workerEpoch,instanceId,hostId:t.executor,ownerRev:t.executorRev})
      event(b,'recovery.resumed',{taskId:t.taskId,workerEpoch})
      resume.push([t.taskId,t.executorRev])
    }
    return resume
  })
  for(const [tid,rev] of grants)scheduler.grant(projectId,tid,rev)
}
module.exports={recover,policy,route,verifiedResult}
