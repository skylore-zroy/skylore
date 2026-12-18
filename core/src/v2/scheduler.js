'use strict'
const core=require('../core'), adapters=require('../connect')
const {identity,setSources,board,one,id,get,now,position,binding,need,digest,event}=require('./common')
const flow=require('./flow'),memory=require('./context'),ledger=require('./ledger')
const {checkAnswer,IncompleteReply}=require('../completion')
const requirements=require('./requirements')
const contract=require('./contract')
const trace=require('./trace')
const issues=require('./issues')
const adoption=require('./adoption')
const keyOf=(pid,tid)=>JSON.stringify([pid,tid])
const epoch=t=>t.adoption?.ownerRev||t.executorRev
const controls=require('./member-control'),guidance=require('./guidance')
const mailbox=require('./mailbox')
const {resources,overlaps,write,MAX_CONCURRENT}=require('./resources')
function held(db){
  return db.boards.flatMap(b=>b.steps.filter(flow.active).map(s=>({pid:b.projectId,s})))
}
// Preserve the reservation (including the old inode) until release, and
// include the current destination after an atomic rename or alias change.
function heldKeys(db,{pid,s}){
  if(!s.resources?.writes?.length)return s.keys
  const p=db.projects.find(p=>p.id===pid),m=p?.members.find(m=>m.id===s.ownerId)
  if(!m)return [...s.keys,'workspace:unconfined']
  return [...new Set([...s.keys,...resources(p,m,null,s).filter(write)])]
}
function verifyWriteReservation(ctx,s,m,profile){
  if(!s.resources?.writes?.length)return
  const keys=resources(ctx.p,m,profile,s).filter(write)
  need(!keys.includes('workspace:unconfined')&&digest(keys)===digest(s.keys.filter(write)),'WRITE_SCOPE_CHANGED')
  for(const lock of held(ctx.db)){
    if(lock.s===s)continue
    const other=heldKeys(ctx.db,lock)
    need(!keys.some(k=>other.some(v=>overlaps(k,v))),'WRITE_SCOPE_CHANGED')
  }
}
const instances=require('./instances')
function blockers(ctx,s,profiles){
  return instances.choose(ctx,s,profiles,blockedAt).busy
}
function blockedAt(ctx,s,profiles){
  const {p,b,db}=ctx,m=p.members.find(m=>m.id===s.ownerId)
  if(!m)return [{code:'binding_changed'}]
  const profile=profiles.find(x=>x.id===m.provider)
  if(!profile||!core.boundRoom(p,m)||binding(p,m)!==s.bindingRev||
    position(p,m)!==flow.seat[s.kind])return [{code:'binding_changed'}]
  const keys=resources(p,m,profile,s),all=held(db).map(lock=>({...lock,keys:heldKeys(db,lock)}))
  const busy=[]
  if(s.mailbox&&Date.parse(s.mailbox.retryAt)>Date.now())busy.push({code:'mailbox_wait'})
  if(db.legacyLeases.length)busy.push({code:'legacy_busy',redacted:true})
  if(all.length>=MAX_CONCURRENT)busy.push({code:'capacity',redacted:true})
  for(const k of keys){
    const locked=all.filter(x=>x.keys.some(j=>overlaps(k,j)))
    if(locked.length)busy.push({code:k.startsWith('environment:')?'environment_busy':write(k)?'write_scope':'binding_busy',
      resourceLabel:k.startsWith('environment:')?'共享环境':write(k)?'写入范围':'成员绑定',redacted:locked.some(x=>x.pid!==p.id),
      stepIds:locked.filter(x=>x.pid===p.id).map(x=>x.s.stepId)})
  }
  return busy
}
function waitReasons(ctx,t,s,profiles,primary){
  // Under L2 alternates require consent. A free alternate cannot clear
  // the original member's wait or suppress Delivery's one-time notice.
  const candidates=t.l2?[s.ownerId]:[...new Set([s.ownerId,...(s.alternates||[])])]
  const busy=candidates.map(mid=>{
    const blocks=mid===s.ownerId&&primary?primary:
      blockers(ctx,{...s,ownerId:mid,bindingRev:t.roster.find(r=>r.id===mid)?.rev},profiles)
    const codes=new Set(blocks.map(x=>x.redacted?'resource_busy':x.code))
    if(t.l2&&blocks.some(x=>x.stepIds?.some(id=>ctx.b.steps.some(w=>w.stepId===id&&w.state==='reconciling'))))
      codes.add('reconciling')
    return {actor:trace.anon(s,mid),codes:[...codes]}
  })
  return busy.every(x=>x.codes.length)?busy:[]
}
const ordered=(a,b)=>a.readySeq-b.readySeq||a.stepId.localeCompare(b.stepId)
function queue(ctx,s,profiles){
  const {p,b}=ctx,block=blockers(ctx,s,profiles)
  const hidden=block.some(x=>x.redacted)
  const prior=b.steps.filter(x=>x.state==='queued'&&x.ownerId===s.ownerId&&ordered(x,s)<0&&
    b.tasks.some(t=>t.taskId===x.taskId&&t.executor))
  return {reason:hidden?'resource_busy':block[0]?.code||'ready',redacted:hidden,asOf:now(),
    ...(hidden||block.some(x=>x.code==='binding_changed')?{}:{queueRev:b.rev,rank:prior.length+1,aheadStepIds:[...new Set([...block.flatMap(x=>x.stepIds||[]),...prior.map(x=>x.stepId)])]})}
}
function current(ctx,s,a){
  const t=one(ctx.b.tasks,'taskId',s.taskId),m=get(ctx.p,s.ownerId)
  need(s.activeAttemptId===a.attemptId&&['starting','running'].includes(s.state)&&a.status===s.state&&
    !controls.stopping(s)&&guidance.current(t,s)&&s.bindingRev===binding(ctx.p,m)&&a.bindingRev===s.bindingRev,'STALE_REVISION')
  return {t,m}
}
function uncertain(b,s,a,reason){
  if(!flow.active(s)||s.activeAttemptId!==a.attemptId)return
  if(controls.stopping(s))controls.stopped(b,s,a,a.latePartial)
  delete a.latePartial
  if(s.pausePending){delete s.pausePending;s.pauseAfterCheck=true}
  a.status='unknown';a.deliveryState='unknown';a.reason=reason;a.unknownAt=now()
  // The uncertain attempt keeps only its own reservations. Ready siblings can run.
  for(const m of b.messages)for(const d of m.deliveries||[])if(d.attemptId===a.attemptId&&d.state==='sent'){
    d.state='unknown';d.at=a.unknownAt
  }
  for(const m of b.messages.filter(m=>m.attemptId===a.attemptId&&!m.sealed))m.incompleteReason='upstream_gap'
  flow.transition(b,s,'reconciling')
  trace.mark(b,s,a,'unknown')
  event(b,'attempt.unknown',{attemptId:a.attemptId,stepId:s.stepId})
}
function started(b,s,a,kind){
  need(a.dispatchAt,'NO_DISPATCH')
  a.lastActivityAt=now()
  if(a.startEvidence)return
  s.startedAt=a.startedAt=a.lastActivityAt
  a.startEvidence={kind,at:a.startedAt}
  a.status='running'
  flow.transition(b,s,'running')
  event(b,'step.started',{taskId:s.taskId,stepId:s.stepId,attemptId:a.attemptId,kindOfEvidence:kind})
}
function close(ctx,t,s,a,result){
  const {p,b}=ctx
  checkAnswer(result.text)
  const output={text:memory.answerText(result.text,true),meta:result.meta||{},verified:result.verified}
  const notes=p.l2&&(t.l2||t.question)&&!s.l2Mail?output.meta:null
  if(notes&&(notes.memory!=null||notes.checkpoint!=null)){
    output.meta={...notes}
    delete output.meta.memory;delete output.meta.checkpoint
  }
  need(typeof result.text==='string'&&output.text,'EMPTY_RESULT')
  started(b,s,a,a.status==='unknown'?'reconciled':'result')
  memory.updateStream(p,b,s,a,{text:output.text,final:true})
  for(const m of b.messages.filter(x=>x.attemptId===a.attemptId&&!x.sealed))memory.seal(b,m)
  a.outputUnits=result.outputUnits??result.text.length
  if(t.l2&&s.l2Mail)require('../l2/dispatch').complete(ctx,t,s,a,output)
  else flow.complete(ctx,t,s,a,output)
  if(s.pausePending){
    delete s.pausePending
    if(s.state==='succeeded'){s.awaitingRelease=true;s.stepRev++}
    else if(['queued','waiting_dependency'].includes(s.state))flow.transition(b,s,'paused')
    flow.refresh(b,t)
  }
  a.status=a.partialEvidenceId?'waiting':s.state==='blocked'?'blocked':'succeeded'
  a.deliveryState='acknowledged';a.finishedAt=now();a.lastActivityAt=a.finishedAt
  if(t.l2&&!s.l2Mail)require('../l2/dispatch').after(ctx,t,s,a,output)
  for(const mid of a.inputRefs||[]){
    const mail=one(b.messages,'messageId',mid)
    guidance.checkDelivery(b,s,a,mail,true)
    mail.deliveries=[{deliveryId:mail.deliveries?.[0]?.deliveryId||id(),recipientId:s.ownerId,state:'acknowledged',at:a.finishedAt,attemptId:a.attemptId}]
  }
  guidance.acknowledge(ctx,t,s,a)
  memory.acknowledge(b,a.ack)
  if(notes)require('../l2/knowledge').capture(ctx,t,s,a,notes)
  trace.mark(b,s,a,'finished',{status:a.status,resultHash:s.resultHash,files:trace.files(p,s),
    issueId:s.issueId,receipt:s.kind==='coordinate'?b.issues?.find(q=>q.coordinateStepId===s.stepId)?.receipt?.action:undefined})
  event(b,a.status==='waiting'?'attempt.waiting':'attempt.completed',{stepId:s.stepId,attemptId:a.attemptId})
}
// A turn/start receipt proves acceptance even if the connection dropped
// before first output. Never turn a confirmed native turn into an unsent job.
function mayMarkUnsent(b,a){
  return !a.startEvidence&&!a.incompleteResponse&&!a.pendingIssue&&!a.proof?.requested&&!a.proof?.endedAt&&!a.proof?.firstActivityAt&&
    !(b.trace||[]).some(r=>r.taskId===a.taskId&&r.attemptId===a.attemptId&&
      ['native.turn','native.output','native.op.start','native.op.end','native.end','native.invalid'].includes(r.kind))
}
function reconcile(ctx,s,proof){
  const {b}=ctx,a=one(b.attempts,'attemptId',s.activeAttemptId)
  const blocked=s.state==='blocked'&&s.blockedReason
  need((s.state==='reconciling'||blocked)&&proof?.attemptId===a.attemptId,'RECONCILE_REQUIRED')
  if(blocked)need(!['succeeded','not_sent'].includes(proof.outcome),'RECONCILE_REQUIRED')
  const {outcome,effects,terminated}=proof
  if(s.syncId||s.kind==='coordinate')need(outcome!=='succeeded','RECONCILE_REQUIRED')
  if(s.kind==='review'&&outcome==='succeeded')
    need(require('../l0/claude-receipt').verified(proof,s,a),'RECONCILE_REQUIRED')
  if(controls.stopping(s))need(outcome!=='succeeded','RECONCILE_REQUIRED')
  if(a.incompleteResponse)need(!['not_sent','succeeded'].includes(outcome),'RECONCILE_REQUIRED')
  if(outcome==='not_sent')need(mayMarkUnsent(b,a)&&effects==='none','RECONCILE_REQUIRED')
  const ok=terminated===true&&['none','cleared'].includes(effects)&&typeof proof.evidence==='string'&&!!proof.evidence.trim()
  const ref=proof.evidence&&require('./common').evidence(b,a.taskId,s.stepId,a.attemptId,memory.safeText(proof.evidence,true),'reconciliation')
  a.reconciliation={outcome,effects,terminated,checkedAt:now(),proofRev:++s.proofRev,impactRefs:ref?[ref.evidenceId]:[],
    attemptId:a.attemptId,inputHash:a.inputHash,planRev:a.planRev,bindingRev:a.bindingRev}
  s.stepRev++
  event(b,'attempt.checked',{attemptId:a.attemptId,stepId:s.stepId,proofRev:s.proofRev,outcome})
  if(!ok)return
  if(a.pendingIssue)need(['failed','cancelled'].includes(outcome),'RECONCILE_REQUIRED')
  if(outcome==='succeeded'&&proof.result){
    if(s.pauseAfterCheck){delete s.pauseAfterCheck;s.pausePending=true}
    close(ctx,one(b.tasks,'taskId',s.taskId),s,a,proof.result)
    // Retire only a conclusively unsent alert for the recovered attempt.
    for(const row of b.steps){
      const letter=row.l2Mail
      if(row.taskId!==s.taskId||row.state!=='failed'||letter?.type!=='alert'||
        letter.sourceId!==s.stepId||letter.attemptId!==a.attemptId)continue
      if(mailbox.unsent(b.attempts.find(x=>x.attemptId===row.activeAttemptId)))
        flow.transition(b,row,'superseded')
    }
  }else if(outcome==='not_sent'&&!a.startEvidence||outcome==='failed'||outcome==='cancelled'){
    a.status=outcome==='not_sent'?'abandoned':outcome
    if(outcome==='not_sent'){
      a.deliveryState='not_sent'
      for(const m of b.messages)for(const d of m.deliveries||[])if(d.attemptId===a.attemptId)d.state='not_sent'
    }
    a.finishedAt=now()
    if(controls.stopping(s)){
      controls.settle(ctx,one(b.tasks,'taskId',s.taskId),s,a)
      return
    }
    flow.transition(b,s,'failed')
    if(a.pendingIssue){
      const t=one(b.tasks,'taskId',a.taskId)
      issues.report(ctx,t,s,a,a.pendingIssue.text,a.pendingIssue,proof)
      delete a.pendingIssue
    }
  }
}
function actions(s){
  const current=controls.options(s)
  if(current)return current
  if(s.awaitingRelease||s.pausePending&&s.state==='running')return ['step.continue']
  if(s.kind==='work'&&s.mode==='work'&&s.state==='running')return ['step.pause']
  if(s.state==='queued'||s.state==='waiting_dependency')return ['step.pause']
  if(s.state==='paused')return ['step.continue']
  if(s.issueId&&s.kind==='work'&&s.state==='blocked')return []
  if(s.state==='reconciling'||s.state==='blocked'&&s.blockedReason)return ['attempt.reconcile']
  if(s.state==='failed'&&s.proofRev)return ['step.restart']
  return []
}
function control(ctx,op,x,proof,cid,workspace){
  const s=one(ctx.b.steps,'stepId',x.stepId),ex=x.expected||{}
  const t=one(ctx.b.tasks,'taskId',s.taskId)
  if(x.memberId!=null||x.taskId!=null)need(ex.attemptId===s.activeAttemptId&&ex.proofRev===s.proofRev,'STALE_REVISION')
  need(guidance.current(t,s)&&s.stepRev===ex.stepRev&&s.planRev===ex.planRev&&
    s.bindingRev===ex.bindingRev&&(ex.attemptId||null)===s.activeAttemptId&&s.proofRev===(ex.proofRev||0),'STALE_REVISION')
  need(s.bindingRev===binding(ctx.p,get(ctx.p,s.ownerId)),'BINDING_CHANGED')
  need(actions(s).includes(op),'RECONCILE_REQUIRED')
  controls.target(s,x,['step.interrupt','step.terminate'].includes(op))
  if(op==='step.interrupt'||op==='step.terminate'||op==='step.pause'&&
    (x.memberId!=null||s.state==='starting'||s.state==='running'&&s.kind!=='work'||s.state==='waiting_decision'))
    return controls.request(ctx,t,s,op,x,cid,workspace)
  if(op==='step.continue'&&s.control?.status==='paused')return controls.resume(ctx,t,s,x,cid)
  if(op==='attempt.reconcile'){
    reconcile(ctx,s,proof)
    if(t.l2&&s.state==='failed'&&proof.outcome==='failed')
      require('../l2/dispatch').transport(ctx,t,s,one(ctx.b.attempts,'attemptId',s.activeAttemptId))
    guidance.flush(ctx,t)
    flow.refresh(ctx.b,t)
  }
  else if(op==='step.pause'&&s.state==='running'){
    s.pausePending=true;s.stepRev++
    event(ctx.b,'step.pause_requested',{taskId:t.taskId,stepId:s.stepId})
  }else if(op==='step.pause')flow.transition(ctx.b,s,'paused')
  else if(op==='step.continue'&&(s.pausePending||s.awaitingRelease)){
    delete s.pausePending;delete s.awaitingRelease;s.stepRev++
    event(ctx.b,'step.released',{taskId:t.taskId,stepId:s.stepId})
    flow.refresh(ctx.b,t)
  }
  else{
    if(op==='step.restart'){
      const a=one(ctx.b.attempts,'attemptId',s.activeAttemptId)
      need(s.proofRev&&a.reconciliation?.proofRev===s.proofRev&&a.reconciliation.terminated,'RECONCILE_REQUIRED')
      delete s.pauseAfterCheck
      if(s.blockedReason){
        if(s.syncId&&t.changeGate?.id===s.syncId){
          const c=one(ctx.b.corrections,'correctionId',s.syncId)
          c.status='syncing';delete c.reason
        }
        delete s.blockedReason;delete s.evidenceId;delete s.resultHash;delete s.resultContractRev
      }
      s.retryOf=s.activeAttemptId;s.activeAttemptId=null;s.proofRev=0
    }
    flow.transition(ctx.b,s,'waiting_dependency')
    flow.refresh(ctx.b,t)
  }
  if(op==='step.continue'||op==='step.pause')require('./intervention').record(ctx,t,s,op,x.text)
  return {taskId:t.taskId,stepId:s.stepId,state:s.state,stepRev:s.stepRev,pausePending:!!s.pausePending}
}
class Scheduler{
  constructor(store,options){
    this.store=store;this.o=options;this.hostId=id()
    this.permits=new Map();this.active=new Map();this.busy=false
    this.stopped=false
  }
  grant(pid,taskId,rev){
    this.permits.set(keyOf(pid,taskId),{pid,tid:taskId,rev})
    this.kick()
  }
  kick(){
    if(this.stopped||this.busy)return
    this.busy=true
    queueMicrotask(()=>{
      try{this.pump()}catch(e){this.o.error?.(e)}finally{this.busy=false;this.o.reservations?.settled()}
    })
  }
  wakeAt(at){
    if(this.stopped||this.wakeTime<=at)return
    clearTimeout(this.timer)
    this.wakeTime=at
    this.timer=setTimeout(()=>{delete this.wakeTime;this.kick()},Math.max(1,at-Date.now()))
    this.timer.unref?.()
  }
  pick(db,onWait){
    if(this.stopped)return
    const full=held(db).length>=MAX_CONCURRENT
    for(const b of db.boards){
      const pid=b.projectId
      if(!this.o.trusted(pid))continue
      const base=board(db,pid),profiles=this.o.profiles(db)
      const waiting=b.steps.filter(s=>s.state==='queued'&&this.permits.has(keyOf(pid,s.taskId))).sort(ordered)
      for(const s of waiting){
        if(full&&!s.waitSignature)continue
        const t=one(b.tasks,'taskId',s.taskId)
        if(t.caller&&require('../l2/caller').local(t,s))continue
        if(!flow.allowed(t,s)||!guidance.current(t,s))continue
        if(t.executor!==this.hostId||this.permits.get(keyOf(pid,s.taskId)).rev!==epoch(t))continue
        const ctx=this.o.route?.(base,t.taskId)||base
        if(t.adoption){
          if(t.adoption.state!=='started')continue
          try{adoption.check(ctx,t,profiles,s)}catch{continue}
        }
        const due=Date.parse(s.mailbox?.retryAt)
        if(due>Date.now()){this.wakeAt(due);continue}
        const {slot,busy}=instances.choose(ctx,s,profiles,blockedAt)
        let available
        // Only Delivery-listed interchangeable owners, before first claim,
        // and never after a direct message, pause or previous attempt.
        if(busy.length){
          if(!t.l2&&!s.carry&&s.alternates?.length&&!s.activeAttemptId&&!s.retryOf&&!s.intervention&&!s.supplements?.length&&
            !s.feedback&&busy.every(x=>x.code==='binding_busy')){
            available=s.alternates.find(mid=>!blockers(ctx,{...s,ownerId:mid,
              bindingRev:t.roster.find(r=>r.id===mid)?.rev},profiles).length)
          }
          if(!available){
            if(onWait&&flow.ready(b,t,s)){
              const reasons=waitReasons(ctx,t,s,profiles,busy)
              if(reasons.length)onWait(b,s,reasons)
            }
            continue
          }
        }
        if(s.submissionId){
          try{flow.checkReview(ctx,t,s)}catch{continue}
        }
        if(!flow.ready(b,t,s))continue
        // Optional process-wide reservations are asynchronous. Probe again
        // under the synchronous Store lock before consuming a granted slot.
        const ticket=this.o.reservations?.candidate(ctx,slot,available,profiles)
        if(this.o.reservations&&!ticket){
          if(s.waitSignature)onWait?.(b,s,[])
          continue
        }
        return {ctx,s,t,available,ticket,instanceSessionId:slot.instanceSessionId}
      }
    }
  }
  pump(){
    if(!this.permits.size&&!this.active.size)return
    let db=this.store.load()
    // Other windows publish requests. Only the owner signals its own attempt.
    if(this.active.size)for(const b of db.boards)for(const s of b.steps){
      if(controls.stopping(s)&&s.control.status==='requested')this.active.get(s.activeAttemptId)?.abort()
    }
    for(const [key,{tid,pid,rev}] of this.permits){
      const t=db.boards.find(b=>b.projectId===pid)?.tasks.find(t=>t.taskId===tid)
      if(!t||t.executor!==this.hostId||epoch(t)!==rev||['answered','delivery_ready'].includes(t.phase))this.permits.delete(key)
    }
    if(db.boards.some(b=>b.tasks.some(t=>t.l2)))db=require('../l2/service').tick(this,db)
    for(;;){
      // A new alias can block the last ready job after a sibling reserved.
      // Probe without writing, then sample again under the store lock even
      // when there is no job to claim. Never infer a wait at completion.
      let changed=false
      const next=this.pick(db,(_b,s,reasons)=>{if(s.waitSignature!==digest(reasons))changed=true})
      if(!next&&!changed)break
      const job=this.store.change(db=>{
        const candidate=this.pick(db,(b,w,reasons)=>{
          trace.waiting(b,w,reasons)
          const t=one(b.tasks,'taskId',w.taskId)
          if(reasons.length&&t.l2&&w.kind==='work'){
            const count=b.steps.length
            require('../l2/dispatch').stalled(board(db,b.projectId),t,w)
            if(b.steps.length!==count)queueMicrotask(()=>this.kick())
          }
        })
        if(!candidate)return null
        const {ctx,s,t,available,ticket}=candidate,{p,b}=ctx
        if(t.l2)require('../l2/consent').expire(t,s)
        trace.waiting(b,s,[])
        const m=get(p,available||s.ownerId)
        if(available){
          const mail=one(b.messages,'messageId',s.assignmentId)
          need(mail.deliveries[0].state==='not_sent','STALE_REVISION')
          mail.recipientIds=[available];mail.deliveries[0].recipientId=available
          event(b,'step.assigned',{stepId:s.stepId,taskId:t.taskId,previous:s.ownerId,memberId:available})
          s.ownerId=available;s.bindingRev=binding(p,m);s.access=core.memberAccess(p,m)
        }
        if(s.submissionId)flow.checkReview(ctx,t,s)
        const profile=one(this.o.profiles(db),'id',m.provider)
        if(candidate.instanceSessionId)s.instanceSessionId=candidate.instanceSessionId
        s.keys=resources(p,m,profile,s)
        const at=now()
        const a={attemptId:ticket||id(),stepId:s.stepId,taskId:t.taskId,planRev:s.planRev,bindingRev:s.bindingRev,hostId:this.hostId,ownerRev:epoch(t),
          pid:process.pid,status:'starting',deliveryState:'not_sent',claimedAt:at,reservedAt:at,readyAt:s.readyAt,access:this.o.executionAccess?.(p,m,profile)??s.access,lastActivityAt:at,requestId:id(),retryOf:s.retryOf,
          continuationOf:s.continuation?.attemptId,
          ordinal:b.attempts.filter(x=>x.stepId===s.stepId).length+1}
        this.o.claimed?.(ctx,s,a,t,m,profile)
        b.attempts.push(a)
        s.activeAttemptId=a.attemptId;delete s.startedAt
        flow.transition(b,s,'starting')
        const boundId=profile.kind==='codex'&&core.boundRoom(p,instances.physical(m,s))?.codexThread?.id
        trace.mark(b,s,a,'reserved',{configured:a.access,readyAt:s.readyAt,resourceHash:digest(s.keys),
          ...(boundId?{bindingRef:trace.anon(s,['binding',a.bindingRev]),boundSession:trace.anon(s,boundId)}:{}),
          files:trace.files(p,s),retryOf:a.retryOf,continuationOf:a.continuationOf,
          dependencies:s.dependsOn.map(d=>({stepId:d.producerStepId,rev:d.artifactRev,sha256:d.sha256}))})
        // Observe the ready siblings while the reservation is still locked,
        // including both eligible workers for interchangeable jobs.
        for(const w of b.steps)if(w.state==='queued'&&w.taskId===t.taskId&&flow.allowed(t,w)&&flow.ready(b,t,w)){
          trace.waiting(b,w,waitReasons(ctx,t,w,this.o.profiles(db)))
        }
        return {pid:p.id,aid:a.attemptId}
      })
      if(!job)break
      this.o.reservations?.claimed(job.aid)
      const abort=new AbortController()
      this.active.set(job.aid,abort)
      if(this.o.reservations)this.o.changed(job.pid)
      this.execute(job,abort.signal).catch(err=>this.o.error?.(err)).finally(()=>{
        this.active.delete(job.aid)
        this.o.changed(job.pid)
        this.kick()
      })
      db=this.store.load()
    }
  }
  async execute({pid,aid},signal){
    const access=(fn,readOnly=false)=>{
      const run=db=>{
        const base=board(db,pid),a=one(base.b.attempts,'attemptId',aid),s=one(base.b.steps,'stepId',a.stepId)
        const ctx=this.o.route?.(base,a.taskId)||base
        if(ctx!==base)ctx.authority=base
        const t=one(ctx.b.tasks,'taskId',a.taskId)
        need(a.hostId===this.hostId&&t.executor===this.hostId&&epoch(t)===a.ownerRev,'OWNER_CHANGED')
        setSources(ctx.p,this.o.profiles(db))
        return fn(ctx,s,a)
      }
      return readOnly?run(this.store.load()):this.store.change(run)
    }
    const mutate=fn=>access(fn)
    const checked=(fn,readOnly=false)=>access((ctx,s,a)=>{
      need(!signal.aborted&&this.o.trusted(pid),'NOT_AUTHORIZED')
      const {t,m}=current(ctx,s,a)
      if(t.adoption)adoption.check(ctx,t,this.o.profiles(ctx.db),s)
      return fn(ctx,s,a,t,m)
    },readOnly)
    let result
    try{
      const job=checked((ctx,s,a,t,m)=>{
        const {p,b}=ctx
        if(s.kind==='work')issues.checkRepair(b,t,s,a)
        m=instances.physical(m,s)
        const link=core.boundRoom(p,m)?.codexThread
        const profile=one(this.o.profiles(ctx.db),'id',m.provider)
        const allowFork=!t.adoption&&profile.kind==='codex'&&mailbox.mayFork(b,s,link)
        // A fork can only inherit verified completed turns. Do not depend on
        // cached acknowledgements of the parent when preparing that envelope.
        const pack=memory.pack(p,b,t,s,allowFork?null:link?.id,true,s.l2Mail?[]:this.o.notes?.(p,b,m,t.taskId),a.access)
        if(s.kind==='work')a.assignmentHash=digest(requirements.assignment(b,t,s))
        const mails=b.messages.filter(x=>x.taskId===t.taskId&&x.recipientIds.includes(m.id)&&
          (guidance.mailFor(s,x)||(!s.continuation||t.l2&&s.issueId)&&x.messageId===s.assignmentId&&
            (!s.continuation||x.deliveries[0]?.state==='not_sent'||x.deliveries[0]?.state==='unknown'&&x.deliveries[0]?.attemptId===s.retryOf)||
            !s.l2Mail&&x.channel==='handoff'&&(x.deliveries[0]?.state==='not_sent'||s.retryOf&&x.deliveries[0]?.attemptId===s.retryOf)))
        a.inputRefs=mails.map(x=>x.messageId);a.ack=pack.ack
        const selected=pack.materials.notes
        a.memoryRev=memory.memoryRev(b,p,m,selected)
        return {p,b,t,s,a,m,profile,link,allowFork,materials:pack.materials,selected,mails,signal}
      },true)
      const ref={requestId:job.a.requestId,providerId:job.m.provider,
        attemptId:aid,stepId:job.s.stepId,taskId:job.t.taskId,memberId:job.m.id,model:job.profile.model||job.m.codexModel||null,
        granularity:adapters.isCLI(job.profile)?'native_step':'request'}
      const api={
        prepare:this.o.claimed?()=>checked((ctx,s,a,t,m)=>{
          need(!this.stopped&&!a.preparingAt&&flow.allowed(t,s)&&flow.ready(ctx.b,t,s),'STALE_REVISION')
          verifyWriteReservation(ctx,s,m,job.profile)
          a.preparingAt=now()
        }):undefined,
        dispatch:(accountScope=null,inputUnits)=>{
          checked(({p,b,db},s,a,t,m)=>{
            if(this.o.claimed)need(!this.stopped&&a.preparingAt,'STOPPING')
            need(job.a.memoryRev===memory.memoryRev(b,p,m,job.selected),'MEMORY_CHANGED')
            need(!a.dispatchAt,'DUPLICATE_DISPATCH')
            verifyWriteReservation({p,db},s,m,job.profile)
            need(flow.allowed(t,s)&&flow.ready(b,t,s),'STALE_REVISION')
            if(t.adoption)need(digest(job.materials.required.legacyManifest)===t.adoption.manifestHash,'STALE_ARTIFACT')
            // A local revision may commit while the connection prepares
            // an unaffected job. Check both sealed versions before sending.
            const carried=s.kind==='work'&&job.t.planRev!==t.planRev
            if(carried){
              need(s.carry&&guidance.current(t,s)&&job.t.historyHash&&
                digest(t.planHistory.filter(r=>r.planRev<=job.t.planRev))===job.t.historyHash,'STALE_SUBMISSION')
              contract.validate(job.b,job.t,job.s,job.materials.required)
              contract.validate(b,t,s)
            }else contract.validate(b,t,s,job.materials.required)
            if(s.correctionIds?.length||t.initialGuidance?.length){
              const guidancePacket=guidance.packet(b,t,s)
              for(const [key,value] of Object.entries(guidancePacket))need(digest(value)===digest(job.materials.required[key]),'STALE_SUBMISSION')
            }
            if(s.kind==='coordinate'){
              a.issueHash=digest(issues.packet(b,t,s))
              need(a.issueHash===digest(job.materials.required.issue),'STALE_REVISION')
            }
            if(s.kind==='resolve'){
              if(job.materials.required.designRequest)
                a.designRequestHash=digest(job.materials.required.designRequest)
              a.resolutionHash=contract.resolution(b,t)
              need(a.resolutionHash===contract.resolution(job.b,job.t),'STALE_REVISION')
            }
            if(s.submissionId)flow.checkReview({p,b,db},t,s)
            if(s.kind==='work'){
              issues.checkRepair(b,t,s,a)
              const basis=requirements.assignment(b,t,s),packet=job.materials.required
              a.assignmentHash=digest(basis)
              need(a.assignmentHash===job.a.assignmentHash,'STALE_SUBMISSION')
              if(basis.supplements.length){
                const refs=requirements.supplementRefs(basis)
                need(packet.taskId===t.taskId&&packet.planRev===(carried?job.t.planRev:t.planRev)&&
                  (packet.originalAssignment||packet.assignment||(packet.assignmentRef==='goal'&&packet.goal))===basis.assignment&&
                  (job.s.revisedAcceptance||job.s.acceptance)===basis.acceptance&&digest(packet.supplements||[])===digest(basis.supplements.map(x=>x.text))&&
                  digest(packet.supplementRefs||[])===digest(refs),'STALE_SUBMISSION')
              }
            }
            if(s.kind==='delivery'||s.kind==='review'||s.kind==='projectRepair'){
              const current=t.l2&&s.l2Review?require('../l2/review').scope(b,t,s):requirements.scope(b,t),packet=job.materials.required
              a.acceptanceHash=current.acceptanceHash
              need(current.acceptanceHash===packet.acceptanceHash&&
                (!s.l2Review||digest([current.reviewScope])===digest([packet.reviewScope]))&&
                digest(current.stepRequirements)===digest(packet.stepRequirements||[]),'STALE_SUBMISSION')
            }
            need(digest(one(this.o.profiles(db),'id',m.provider))===digest(job.profile),'BINDING_CHANGED')
            const {inputRefs,ack,memoryRev}=job.a
            if(p.l2&&job.materials.notes.length)
              a.l2NotesSeen=job.materials.notes.map(({id,revision})=>({id,revision}))
            Object.assign(a,{sender:identity(p,m.id),inputRefs,ack:job.materials.notesOmitted?null:ack,
              memoryRev,inputHash:digest([job.materials,inputRefs,s.dependsOn,s.bindingRev])})
            if(ack)ack.proofRefs=ack.proofRefs.filter(id=>!job.materials.sentProofs||job.materials.sentProofs.includes(id))
            ref.accountScope=accountScope
            a.inputUnits=inputUnits;a.dispatchAt=now();a.deliveryState='sent'
            mailbox.delivered(b,s,a)
            trace.mark(b,s,a,'dispatch',{inputHash:a.inputHash,issueId:s.issueId})
            event(b,'step.dispatched',{taskId:s.taskId,stepId:s.stepId,attemptId:a.attemptId})
            for(const mid of a.inputRefs||[]){
              const row=one(b.messages,'messageId',mid)
              guidance.checkDelivery(b,s,a,row,false)
              row.deliveries=[{deliveryId:row.deliveries?.[0]?.deliveryId||id(),recipientId:s.ownerId,attemptId:a.attemptId,state:'sent',at:a.dispatchAt}]
            }
            if(job.profile.kind!=='echo')ledger.record(b,ref,{},1)
          })
          this.o.changed(pid)
        },
        native:x=>checked(({p,b},s,a,t,m)=>{
          m=instances.physical(m,s)
          trace.native(b,s,a,x,core.boundRoom(p,m)?.codexThread?.id)
          this.o.nativeProof?.(p,m,a,x)
        }),
        verify:()=>checked(()=>true,true),
        activity:()=>{
          checked(({b},s,a)=>started(b,s,a,'activity'))
          this.o.changed(pid)
        },
        saveBranch:job.allowFork?thread=>checked((ctx,s,a,t,m)=>{
          mailbox.branch(ctx,s,a,m,job.link,thread)
          const next=resources(ctx.p,m,job.profile,s)
          need(!held(ctx.db).some(x=>x.s!==s&&x.s.keys.some(k=>next.some(j=>overlaps(j,k)))),'THREAD_BUSY')
          s.keys=next
        }):undefined,
        save:thread=>checked(({db,p,b},s,a,t,m)=>{
          const room=core.boundRoom(p,instances.physical(m,s)),initial=!room.codexThread
          core.saveNative(db,p,room,m,thread)
          if(initial)room.v2InitialThreadId=thread.id
          need(binding(p,m)===s.bindingRev,'BINDING_CHANGED')
          const next=resources(p,m,job.profile,s)
          need(!held(db).some(x=>x.s!==s&&x.s.keys.some(k=>next.some(j=>overlaps(j,k)))),'THREAD_BUSY')
          s.keys=next
        }),
        stream:part=>{
          checked(({p,b},s,a)=>{
            const revision=b.rev
            memory.updateStream(p,b,s,a,part)
            if(b.rev!==revision&&typeof part.text==='string'&&part.text.trim())started(b,s,a,'output')
          })
          this.o.changed(pid)
        },
        tool:body=>checked(({b},s,a)=>{
          started(b,s,a,'activity')
          return memory.compactTool(b,s,a.attemptId,body)
        }),
        usage:(raw,revision=2,actualModel)=>mutate(({b})=>{
          const fact=ledger.record(b,{...ref,actualModel:typeof actualModel==='string'?actualModel.slice(0,120):null},raw,revision)
          ledger.priceFact(b,fact,this.o.prices?.())
          return fact
        })
      }
      if(this.o.reservations)for(const key of ['save','saveBranch']){
        const save=api[key]
        if(save)api[key]=async thread=>{
          await this.o.reservations.thread(aid,thread.id)
          return save(thread)
        }
      }
      result=await this.o.execute(job,api)
      if(result.meta?.issue){
        const meta=result.meta
        need(job.s.kind==='work'&&job.s.mode==='work'&&!meta.blocked&&!meta.action&&!meta.jobs&&!meta.verdict&&!meta.waitFor&&
          !meta.status&&!meta.objection&&!meta.proposal&&!meta.changesGoal&&!meta.changesPermissions&&!meta.changesAuthorization&&
          !meta.mail&&(!meta.taskId||meta.taskId===job.t.taskId),'INVALID_CONTROL')
        const details=issues.details(meta.issue)
        const currentAttempt=checked((ctx,s,a)=>structuredClone(a),true)
        if(job.t.l2&&job.profile.kind!=='openai'&&job.profile.kind!=='deepseek'&&
          !(job.profile.kind==='codex'&&job.s.access==='readOnly'&&currentAttempt.proof?.threadSandbox==='readOnly')){
          // Give Delivery the incident while impact verification is pending.
          // No acknowledgement here permits execution of the original work.
          checked((ctx,s,a,t)=>{
            a.l2Pending=true
            a.pendingIssue={...details,text:memory.answerText(result.text,true)}
            require('../l2/dispatch').alert(ctx,t,s,a,'技术问题待核查 · '+details.reason)
          })
          this.o.changed(pid)
          this.kick()
        }
        const proof=await issues.issuesProof(this.o,job.s,currentAttempt,details,job.profile)
        result.verified=proof
        if(!proof||!proof.terminated||!['cleared','none'].includes(proof.effects)||!proof.evidence){
          checked((ctx,s,a)=>{a.pendingIssue={...details,text:memory.answerText(result.text,true)}})
          need(false,'RECONCILE_REQUIRED')
        }
      }
      checked((ctx,s,a,t)=>{
        need(a.dispatchAt,'NO_DISPATCH')
        if(t.l2&&result.verified){delete a.l2Pending;delete a.pendingIssue}
        if(result.window)a.window=result.window
        close(ctx,t,s,a,result)
        if(t.l2&&s.l2Mail?.type==='staff')
          require('../l2/service').admit(ctx.authority||ctx,t,this.o.profiles(ctx.db))
      })
    }catch(e){
      const deferred=mutate(({p,b},s,a)=>{
        if(s.activeAttemptId!==aid||!['starting','running'].includes(s.state))return
        if(e instanceof IncompleteReply&&a.dispatchAt){
          a.incompleteResponse={reason:e.code,receivedChars:e.receivedChars}
          if(e.windowUsage)a.window={...e.windowUsage,providerId:a.sender.provider,memberId:s.ownerId,measuredAt:now()}
          // Flush even if the last stream notification was throttled. No
          // result, control block, proof or acknowledged input is produced.
          const part=memory.updateStream(p,b,s,a,{text:e.fragment,fragment:true})
          if(part){
            a.incompleteResponse.messageId=part.messageId
            if(part.text.trim())started(b,s,a,'output')
          }
          for(const m of b.messages)if(m.attemptId===aid&&!m.sealed)memory.seal(b,m,e.code)
        }
        const stopping=controls.stopping(s)
        if(stopping&&typeof result?.text==='string')a.latePartial=result.text.slice(0,80000)
        uncertain(b,s,a,stopping?'USER_CONTROL':e.code||'UNCONFIRMED')
        const t=one(b.tasks,'taskId',s.taskId)
        if(!a.dispatchAt&&(!a.preparingAt||mailbox.busy(a.reason)&&mayMarkUnsent(b,a)))
          reconcile({p,b},s,{attemptId:aid,outcome:'not_sent',terminated:true,effects:'none',evidence:'host:before-dispatch'})
        if(stopping){flow.refresh(b,t);return true}
        if(mailbox.unsent(a)&&(!t.l2||!s.l2RecoveryAttempted&&(s.mailbox?.tries||0)<2)&&!signal.aborted&&!this.stopped&&!s.pauseAfterCheck&&
          s.keys?.some(k=>k.startsWith('thread:'))&&get(p,s.ownerId).provider==='codex'&&
          s.bindingRev===binding(p,get(p,s.ownerId))&&guidance.current(t,s)){
          mailbox.defer(b,s,a,this.o.mailboxDelay)
          flow.transition(b,s,'waiting_dependency')
          flow.refresh(b,t)
          return true
        }
        delete s.mailbox
        if(t.l2&&!this.stopped&&!signal.aborted&&!s.pauseAfterCheck)
          require('../l2/dispatch').transport({p,b},t,s,a)
      })
      if(!deferred)this.o.error?.(e)
    }
  }
  stopClaiming(){
    clearTimeout(this.timer)
    this.stopped=true
  }
  close(){
    this.stopClaiming()
    for(const ac of this.active.values())ac.abort()
    if(this.active.size)this.store.change(db=>{
      for(const b of db.boards)for(const s of b.steps)if(['starting','running'].includes(s.state)&&this.active.has(s.activeAttemptId))
        uncertain(b,s,one(b.attempts,'attemptId',s.activeAttemptId),'CLOSED')
    })
  }
}
module.exports={Scheduler,queue,blockers,control,actions,held,uncertain,resources,mayMarkUnsent,reconcile}
