'use strict'
// Shared by the authenticated local CLI and the scheduler. The controller
// owns deadlines, not the monitor. No command turns a timeout into consent.
const {board,one,need,digest,event,str,binding}=require('../v2/common')
const core=require('../core')
const sessions=require('../l0/state-sessions')
const {fields,secret}=require('../l0/state-files')
const dispatch=require('./dispatch'),consent=require('./consent'),staff=require('./staff'),mail=require('./mail')
const clean=text=>secret.test(text)?'[敏感内容已隐藏]':text
function pending(ctx,t){
  if(!dispatch.active(t))return []
  const transfer=(t.transfers||[]).filter(r=>r.status==='pending'&&r.planRev===t.planRev)
    .map(r=>({challengeId:r.id,taskId:t.taskId,op:'transfer',summary:clean('换人 · '+r.fromName+' → '+r.toName+' · '+r.reason)}))
  const hiring=staff.pending(ctx,t).filter(r=>r.askedAt!=null).map(r=>({
    challengeId:r.id,taskId:t.taskId,op:'staff',askedAt:r.askedAt,dueAt:r.dueAt,
    assessment:r.assessment,summary:clean('Project 请示新增「'+r.name+'」 · '+r.reason+
      (r.assessment?' · '+r.assessment.summary:''))}))
  return transfer.concat(hiring)
}
function inspect(ctx,t){
  if(!t.l2)return {}
  const notes=mail.notes(ctx,t).slice(-60).map(n=>({...n,text:clean(n.text)}))
  const rulings=(t.rulings||[]).filter(r=>require('./ruling').live(ctx.b,t,r)).map(r=>{
    const s=one(ctx.b.steps,'stepId',r.projectStepId)
    return {...r,question:clean(one(ctx.b.evidence,'evidenceId',s.evidenceId).body.slice(0,2400)),
      needsReconcile:one(ctx.b.steps,'stepId',r.stepId).state==='reconciling'}
  })
  return {l2:true,...(t.plan?{plan:clean(t.plan)}:{}),decisions:pending(ctx,t),notices:notes,rulings,
    transfers:(t.transfers||[]).map(({id,status,stepId,type,fromName,toName,at,decidedAt})=>
      ({id,status,stepId,type,fromName,toName,at,decidedAt})),
    staffing:staff.history(ctx,t).map(({id,name,role,status,askedAt,dueAt,decidedBy,memberId,assessment,userAnsweredAt})=>
      ({id,name,role,status,askedAt,dueAt,decidedBy,memberId,assessment,userAnsweredAt})),
    reviews:t.submissions.map(({submissionId,verdict,planRev,route,keys,sourceStepId,reviewStepId})=>
      ({submissionId,verdict,planRev,route:route||'delivery',keys,sourceStepId,reviewStepId}))}
}
// Only narrow, explicitly approved grants are materialised; they do not
// change any step, claim any work, inherit secrets, or reuse a lost thread.
function admit(ctx,t,profiles){
  if(!profiles||!ctx.p.l0||!dispatch.active(t))return
  const {p,b,db}=ctx
  for(const r of b.l2Staff||[]){
    const auth=r.authorization
    if(!auth||r.status!=='approved'||r.memberId||r.taskId!==t.taskId||auth.planRev!==t.planRev)continue
    need(auth.projectId===p.id&&auth.taskId===t.taskId&&auth.requestId===r.id&&auth.name===r.name&&
      auth.role===r.role&&auth.action==='add_member'&&auth.by===r.decidedBy&&
      (auth.by==='user'||auth.by===p.leaderId&&r.askedAt!=null&&r.decidedAt>=r.dueAt),'STALE_STAFF_REQUEST')
    const fixture=!!db.l0.fixture
    const profileId=auth.providerId||sessions.defaultProvider(profiles,fixture).id
    const {provider,model}=sessions.resolve(profiles,fixture,profileId,auth.model)
    need(!p.members.some(m=>m.name===auth.name),'STAFF_NAME_CONFLICT')
    const m=core.putMember(p,{name:auth.name,role:auth.role,provider:provider.id,codexModel:model,
      binding:'new',template:'worker'},profiles)
    sessions.initialize(p,m,provider)
    t.roster.push({id:m.id,rev:binding(p,m),...sessions.pin(p,m),profileHash:digest(provider)})
    r.memberId=m.id
    event(b,'member.added',{taskId:t.taskId,memberId:m.id,authorizationId:auth.id})
    mail.note(ctx,t,{id:auth.id,operation:'staff.added',text:'新增成员「'+m.name+'」已就位，已有任务分工不变。'})
  }
}
function owned(ctx,t,host){
  return dispatch.active(t)&&t.executor===host.scheduler.hostId&&t.l0Grant?.workerEpoch===ctx.b.l0Worker.workerEpoch
}
function request({op,payload:x,store,host,projectId,profiles,commandId:cid}){
  const write=!['l2.read','l2.receipt'].includes(op)
  const run=db=>{
    const base=board(db,projectId,false),{b}=base
    const t=one(b.tasks,'taskId',str(x.taskId,160))
    const ctx=require('../l0/host-recovery').route(base,t.taskId)
    need(t.l2===true,'L2_NOT_ENABLED')
    if(op==='l2.receipt'){
      fields(x,['taskId','messageId'])
      const key=str(x.messageId,160)
      const s=b.steps.find(s=>s.taskId===t.taskId&&s.l2Mail?.id===key)
      need(s,'NOT_FOUND')
      const result={taskId:t.taskId,messageId:key,stepId:s.stepId,state:s.state,memberId:s.ownerId}
      if(s.state==='succeeded'){
        need(require('../l0/host-recovery').verifiedResult(b,s),'RECONCILE_REQUIRED')
        result.text=clean(one(b.evidence,'evidenceId',s.evidenceId).body)
      }
      return result
    }
    if(!write){
      fields(x,['taskId','offset'])
      const offset=x.offset??0
      need(Number.isSafeInteger(offset)&&offset>=0,'INVALID_OFFSET')
      const rows=mail.history(ctx,t)
      const letters=rows.slice(offset,offset+12).map(r=>({...r,text:clean(r.text)}))
      return {taskId:t.taskId,...inspect(ctx,t),letters,total:rows.length}
    }
    const hash=digest([op,projectId,x])
    const existing=b.l0Commands.find(c=>c.commandId===cid)
    if(existing){need(hash===existing.hash,'ID_REUSE');return existing.result}
    need(!b.commands.some(c=>c.id===cid),'ID_REUSE')
    need(owned(ctx,t,host),'OWNER_CHANGED')
    let result
    if(op==='l2.respond'){
      result=require('./caller').respond(ctx,t,x)
      admit(base,t,profiles)
    }else if(op==='l2.answer'){
      fields(x,['taskId','id','text'])
      result=require('./ruling').answer(ctx,t,x)
    }else if(op==='l2.decide'){
      fields(x,['taskId','id','approve'])
      const row=t.transfers?.some(r=>r.id===x.id)?consent.decide(ctx,t,x):staff.decide(ctx,t,x,'user')
      admit(base,t,profiles)
      result={id:row.id,status:row.status}
    }else if(op==='l2.staff'){
      fields(x,['taskId','name','role','reason','providerId','model'])
      const row=dispatch.staffing(ctx,t,{...x,from:'user'})
      result={id:row.id,status:row.status,assessment:row.assessment}
    }else if(op==='l2.send'){
      fields(x,['taskId','memberId','memberIds','text','ref','attemptId'])
      need((x.memberId==null)!==(x.memberIds==null),'INVALID_TARGET')
      const recipients=x.memberIds??[x.memberId]
      need(Array.isArray(recipients)&&recipients.length,'INVALID_TARGET')
      let from='user',source
      if(x.ref!==undefined){
        need(t.caller?.ref&&x.ref===t.caller.ref&&x.attemptId===undefined,'WRONG_CONVERSATION')
        from=ctx.p.leaderId
      }else if(x.attemptId!==undefined){
        const attempt=one(b.attempts,'attemptId',str(x.attemptId,160))
        source=one(b.steps,'stepId',attempt.stepId)
        need(attempt.taskId===t.taskId&&source.taskId===t.taskId&&source.activeAttemptId===attempt.attemptId&&
          source.state==='running'&&attempt.status==='running'&&source.planRev===t.planRev,'STALE_REVISION')
        from=source.ownerId
      }
      const deliveries=[...new Set(recipients)].map(to=>{
        need(to!==from,'INVALID_TARGET')
        const s=dispatch.send(ctx,t,{key:'user/'+digest([cid,to]),from,to,text:str(x.text,12000),
          type:'consult',source,returnReceipt:from!=='user'})
        return {stepId:s.stepId,messageId:s.l2Mail.id,memberId:to}
      })
      result=deliveries.length===1?deliveries[0]:{deliveries}
    }else need(false,'UNSUPPORTED_OPERATION')
    result={...result,committed:true,taskId:t.taskId,commandId:cid}
    b.l0Commands.push({commandId:cid,hash,result})
    return result
  }
  if(!write)return run(store.load())
  const result=store.change(run)
  host.scheduler.kick()
  return result
}
function tick(scheduler,db){
  for(const {tid,pid,rev} of scheduler.permits.values()){
    const ctx=board(db,pid,false),t=ctx.b.tasks.find(t=>t.taskId===tid)
    if(!t?.l2||!dispatch.active(t)||t.paused||t.executor!==scheduler.hostId||rev!==t.executorRev)continue
    const now=Date.now()
    for(const r of staff.pending(ctx,t))if(r.userAnsweredAt==null&&r.dueAt>now)scheduler.wakeAt(r.dueAt)
    const caller=require('./caller')
    if(!dispatch.due(ctx,t,now).length&&!caller.summary(ctx.b,t))continue
    scheduler.store.change(current=>{
      const target=board(current,pid,false),task=one(target.b.tasks,'taskId',tid)
      need(task.executor===scheduler.hostId&&task.executorRev===rev,'OWNER_CHANGED')
      const routed=scheduler.o.route?.(target,tid)||target
      dispatch.escalateDue(routed,task,now)
      if(caller.summary(target.b,task))caller.finish(routed,task)
    })
    scheduler.o.changed(pid)
    db=scheduler.store.load()
  }
  return db
}
module.exports={request,admit,pending,inspect,tick}
