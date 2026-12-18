'use strict'
const core=require('../core'), hiring=require('../hiring')
const adoption=require('./adoption')
const {issuesProof}=require('./issues')
const selection=require('./selection')
const supplements=require('./supplements')
const contract=require('./contract')
const conditions=require('./conditions')
const {setSources,need,id,now,str,one,digest,get,binding,position,board,event,message}=require('./common')
const memory=require('./context'),ledger=require('./ledger'),flow=require('./flow')
const {Scheduler,queue,blockers,actions,control,held,uncertain,mayMarkUnsent}=require('./scheduler')
const records=require('./records'),intervention=require('./intervention'),mailbox=require('./mailbox')
const intent=require('./intent')
const reads=new Set(['adoption.preview.read','execution.trace.read','records.read','record.open','usage.stages','progress.read','project.open','task.read','timeline.read','stream.read','memory.read','evidence.open','command.read','usage.read'])
const guidance=require('./guidance')
const controls=new Set(['step.interrupt','step.terminate','step.pause','step.continue','step.restart','attempt.reconcile'])
const adoptionOps=new Set(['adoption.commit','adoption.recheck','adoption.start'])
const runOps=new Set(['step.interrupt','adoption.start','task.continue','inbox.submit','inbox.resolve','decision.answer','step.continue','step.restart','task.resume'])
const commandKey=(op,x)=>digest({op,payload:x})
const expunge=(o,keys)=>Object.fromEntries(Object.entries(o).filter(([k])=>!keys.includes(k)))
function filteredInbox(b,steps){
  return b.inbox.map(i=>{
    const step=steps.find(s=>s.taskId===i.linkedTaskId&&['brief','answer'].includes(s.kind))
    return {...i,managerQueue:i.intent!=='supplement'&&step?.queue?.reason!=='ready'?step?.queue:undefined}
  })
}
function snapshot(ctx,env,profiles){
  const {p,b,db}=ctx
  const proofFor=require('./trace').snapshotPermissions(b)
  const privateView=!!(env.trusted&&b.access?.viewId===env.viewId&&b.access?.workspace===env.workspace)
  const steps=b.steps.map(s=>{
    const view=expunge(s,['keys','access'])
    view.effectivePlanRev=s.effectivePlanRev??s.planRev
    if(s.revisedAssignment)view.title=s.revisedAssignment
    if(s.revisedAcceptance)view.acceptance=s.revisedAcceptance
    if(s.mailbox)view.mailbox=expunge(s.mailbox,['route'])
    view.lane=records.lane(flow.seat[s.kind])
    view.allowedActions=env.trusted&&p.members.some(m=>m.id===s.ownerId&&binding(p,m)===s.bindingRev)?
      actions(s).filter(a=>a!=='attempt.reconcile'||env.canReconcile):[]
    if(b.tasks.find(t=>t.taskId===s.taskId)?.adoption?.state==='pending_start')view.allowedActions=[]
    view.checkpointValid=false
    if(s.blockedReason)view.disabledReason=s.blockedReason
    if(s.state==='reconciling'){
      const attempt=b.attempts.find(a=>a.attemptId===s.activeAttemptId)
      const reasons={MISSING_PROPOSALS:'缺少必需的独立领域提案，请核实原编排',
        DECISION_REQUIRED:'缺少定稿结论或理由，请核实原裁决'}
      view.disabledReason=attempt?.incompleteResponse?'答复不完整，片段仅供核实，请核查执行与影响':
        reasons[attempt?.reason]||'送达和影响待核实'
    }
    if(s.state==='failed'&&mailbox.unsent(b.attempts.find(a=>a.attemptId===s.activeAttemptId)))
      view.disabledReason='成员会话占用，消息未发出。可仅重新投递这一步'
    if(s.state==='failed'&&b.attempts.find(a=>a.attemptId===s.activeAttemptId)?.reason==='CONTEXT_TOO_LARGE')
      view.disabledReason='必要材料超出限制，请拆分任务'
    if(s.state==='queued'&&b.tasks.find(t=>t.taskId===s.taskId)?.paused){
      view.blockers=[{code:'task_paused'}]
      return view
    }
    if(s.state==='queued'){
      if(s.submissionId){
        try{flow.checkReview(ctx,one(b.tasks,'taskId',s.taskId),s)}catch{
          view.blockers=[{code:'stale_submission'}];view.allowedActions=[];return view
        }
      }
      view.queue=queue(ctx,s,profiles)
      if(s.mailbox){
        const when=new Date(s.mailbox.retryAt).toLocaleTimeString('zh-CN',{hour12:false})
        view.disabledReason='成员会话占用，消息已保留。'+(Date.parse(s.mailbox.retryAt)>Date.now()?when+' 自动重试':'等待投递')
        view.queue.reason='mailbox_wait'
      }
      view.blockers=blockers(ctx,s,profiles).map(k=>k.redacted?{redacted:true,code:'resource_busy'}:k)
    }
    return view
  })
  const members=core.publicView(db,p.id,profiles).project.members.map(m=>({
    id:m.id,alias:m.alias,avatarId:m.avatarId,themeColor:m.themeColor,name:m.name,role:m.role,provider:m.provider,
    providerIconKey:profiles.find(x=>x.id===m.provider)?.kind||'unknown',position:position(p,m),bindingRev:binding(p,get(p,m.id)),
    bound:!!m.boundRoomId,model:m.codexModel||profiles.find(x=>x.id===m.provider)?.model||null}))
  const tasks=b.tasks.map(t=>{
    const list=steps.filter(s=>s.taskId===t.taskId)
    const imported=t.adoption&&adoption.preview(ctx,t,profiles).adoption
    return {...expunge(t,['executor','counter','roster','adoption']),...require('./plan-history').requirements(t),...(imported?{adoption:imported}:{}),blockers:list.flatMap(s=>s.blockers),
      countsByState:list.reduce((a,s)=>({...a,[s.state]:(a[s.state]||0)+1}),{}),
      requiresResume:!!imported?.recheckHash||!t.paused&&list.some(s=>s.state==='queued')&&!list.some(flow.active)&&t.executor!==env.hostId}
  })
  return {projectId:p.id,projectRev:db.revision,scopeRev:b.scopeRev,managerId:p.leaderId,members,
    legacyTasks:p.tasks.map(({id:taskId,title,status})=>({taskId,title,status,adopted:b.tasks.some(t=>t.taskId===taskId&&!!t.adoption)})),
    corrections:guidance.snapshot(b),issues:b.issues||[],capabilities:{intervention:1,permissionProof:1,adoption:1,protocol:2,revision:2,canSubmit:env.trusted,canReconcile:!!env.canReconcile,canResume:false,
      privateAccount:env.trusted,canSteer:false},tasks:tasks.filter(t=>!t.question),questions:tasks.filter(t=>t.question),steps,
    attempts:b.attempts.map(a=>{
      const view=expunge(a,['hostId','ack','pendingIssue','requestId','window','pid','memoryRev','sender','proof'])
      const proof=proofFor(a)
      if(proof)view.proof=proof
      return view
    }),
    inbox:filteredInbox(b,steps),messages:b.messages.map(x=>({...expunge(x,['parts']),lane:x.lane||records.lane(x.identityAtSend?.position)})),events:b.events,snapshotCursor:b.events.at(-1)?.cursor,
    evidence:b.evidence.map(x=>expunge(x,['body','summary'])),
    drafts:b.drafts.filter(d=>d.workspace===env.workspace&&!d.submitted).map(d=>expunge(d,['workspace'])),
    selection:selection.read(ctx,env.workspace),
    usage:ledger.summary(b),accessState:privateView?'allowed':'denied',
    grantedProviderId:privateView?b.access?.providerId:undefined}
}
function manager(p,x){
  const direct=x.intent==='supplement'&&x.stepId
  need(direct||p.leaderId&&x.memberId===p.leaderId,'TARGET_REQUIRED')
  const m=get(p,x.memberId)
  need(core.boundRoom(p,m),'TARGET_REQUIRED')
  need(binding(p,m)===x.bindingRev,'BINDING_CHANGED')
  return m
}
function saveDraft(ctx,x,env){
  const {p,b}=ctx,k=x.key
  need(k&&typeof x.text==='string'&&x.text.length<=16000,'INVALID_INPUT')
  const m=get(p,k.memberId)
  need(binding(p,m)===k.bindingRev,'BINDING_CHANGED')
  if(k.taskId)one(b.tasks,'taskId',k.taskId)
  if(k.stepId)need(one(b.steps,'stepId',k.stepId).taskId===k.taskId,'INVALID_TARGET')
  const key={surface:str(k.surface,32),intent:str(k.intent,32),memberId:m.id,bindingRev:k.bindingRev,taskId:k.taskId,stepId:k.stepId}
  const old=x.draftId&&one(b.drafts,'draftId',x.draftId)
  need(old?old.workspace===env.workspace&&digest(old.key)===digest(key):x.baseRev===0,'INVALID_DRAFT')
  const conflict=!!old&&(old.draftRev!==x.baseRev||!!old.submitted)
  const d=old&&!conflict?old:{draftId:id(),workspace:env.workspace,key,draftRev:0}
  Object.assign(d,{text:x.text,draftRev:d.draftRev+1,writerId:env.viewId})
  if(d!==old)b.drafts.push(d)
  return {draftId:d.draftId,draftRev:d.draftRev,writerId:d.writerId,conflict}
}
function directLane(x){return x.stepId?'agent':'project'}
function accept(ctx,x,cid,env){
  const {p,b}=ctx,m=manager(p,x),text=str(x.text)
  need(['new_task','question','needs_target','supplement'].includes(x.intent),'TARGET_REQUIRED')
  if(x.intent==='supplement')need(x.taskId&&x.planRev,'TARGET_REQUIRED')
  else need(!x.taskId&&!x.stepId,'INVALID_TARGET')
  let draftKey
  if(x.draftId||x.draftRev!=null){
    const d=one(b.drafts,'draftId',x.draftId)
    need(d.workspace===env.workspace&&d.key.memberId===m.id&&d.key.intent===x.intent&&d.key.bindingRev===x.bindingRev&&
      d.key.taskId===x.taskId&&d.key.stepId===x.stepId&&x.draftRev===d.draftRev,'STALE_REVISION')
    if(d.submitted)throw Object.assign(Error('此版本已提交，保留当前输入并查回原命令'),{code:'DRAFT_CLAIMED',originalCommandId:d.submitted})
    need(d.text===text,'STALE_REVISION')
    draftKey=d.key;d.submitted=cid;d.text=''
  }
  const start=x.intent==='new_task'&&intent.explicit(text,x.startIntent)
  const accepted=x.intent==='new_task'&&!start?'needs_target':x.intent
  if(x.caller!==undefined)need(start&&p.l2&&p.l0,'INVALID_TARGET')
  const lane=directLane(x)
  const source=message(p,b,'user',text,{lane,commandId:cid,planRev:x.planRev,recipientIds:[m.id],channel:'request',stepId:x.stepId})
  const i={commandId:cid,lane,inboxId:id(),sourceMessageId:source.messageId,state:accepted==='needs_target'?'needs_target':'received',
    text,intent:accepted,startIntent:start?x.startIntent||'explicit_text':undefined,taskId:x.taskId,stepId:x.stepId,stepRev:x.stepRev,planRev:x.planRev,memberId:m.id,bindingRev:x.bindingRev,inboxRev:1,receivedAt:now()}
  b.inbox.push(i)
  event(b,'inbox.received',{inboxId:i.inboxId})
  return {lane,startDisposition:intent.disposition(accepted),stepId:x.stepId,planRev:x.planRev,inboxId:i.inboxId,state:i.state,sourceMessageId:i.sourceMessageId,memberId:m.id,bindingRev:i.bindingRev,
    draftKey,projectId:p.id,draftId:x.draftId,acceptedDraftRev:x.draftRev}
}
function team(ctx,x,profiles){
  const {p,b}=ctx,items=x.items
  need(Array.isArray(items)&&items.length>0&&items.length<=32,'INVALID_TEAM')
  const errors=[],reuse=[],fresh=[],seen=new Set()
  for(const [index,item] of items.entries()){
    try{
      const name=str(item?.name,24).trim()
      need(!seen.has(name),'DUPLICATE')
      seen.add(name)
      const existing=p.members.find(m=>m.name===name)
      if(existing){
        need((!item.provider||existing.provider===item.provider)&&(!item.role||existing.role===item.role)&&
          (!item.model||item.model===(existing.codexModel||profiles.find(v=>v.id===existing.provider)?.model))&&
          (!item.template||item.template===position(p,existing)),'MEMBER_MISMATCH')
        reuse.push({name,memberId:existing.id,provider:existing.provider,role:existing.role,position:position(p,existing),
          model:existing.codexModel||profiles.find(v=>v.id===existing.provider)?.model||null,bound:!!existing.boundRoomId,access:core.memberAccess(p,existing)})
      }else{
        const [value]=hiring.normalize([item],get(p,p.leaderId),profiles)
        need(value.template==='worker'||!p[value.template==='review'?'reviewerId':'plannerId']&&!fresh.some(v=>v.template===value.template),'SEAT_TAKEN')
        fresh.push({...value,access:core.memberAccess(p,value)})
      }
    }catch(e){errors.push({index,reason:e.code||'INVALID_MEMBER'})}
  }
  const plan={reuse,items:fresh,itemErrors:errors,missing:['leaderId','plannerId','reviewerId'].filter(k=>!p[k]&&
    !fresh.some(m=>m.template==='planner'&&k==='plannerId'||m.template==='review'&&k==='reviewerId'))}
  return {...plan,previewHash:digest([p.id,b.scopeRev,p.members,p.leaderId,p.plannerId,p.reviewerId,p.codexAccess,items,plan,profiles.map(x=>[x.id,x.kind,x.model,x.url,x.exe])])}
}
function read(ctx,op,x,env,profiles){
  const {b,p}=ctx
  switch(op){
    case 'adoption.preview.read':return adoption.preview(ctx,x,profiles)
    case 'execution.trace.read':return require('./trace').read(ctx,x)
    case 'records.read':case 'record.open':return records.page(ctx,x,op==='record.open')
    case 'progress.read':return records.progress(snapshot(ctx,env,profiles),x)
    case 'usage.stages':return records.stages(b,x)
    case 'project.open':return snapshot(ctx,env,profiles)
    case 'task.read':{const v=snapshot(ctx,env,profiles);return one([...v.tasks,...v.questions],'taskId',x.taskId)}
    case 'command.read':{
      const c=b.commands.find(c=>c.id===x.commandId&&c.workspace===env.workspace)
      return c?{status:'committed',receipt:c.result,inbox:c.result.inboxId?snapshot(ctx,env,profiles).inbox.find(i=>i.inboxId===c.result.inboxId):undefined}:{status:'unknown'}
    }
    case 'stream.read':return memory.streamRead(b,x)
    case 'memory.read':{
      if(x.memberId)get(p,x.memberId)
      if(x.taskId)one(b.tasks,'taskId',x.taskId)
      return x.query?memory.retrieve(b,x.taskId,x.memberId,str(x.query,2000),[],12000,true):memory.visible(b,x.taskId,x.memberId)
    }
    case 'usage.read':{
      if(!x.private)return ledger.summary(b,x)
      need(b.access?.viewId===env.viewId&&b.access?.workspace===env.workspace,'NOT_AUTHORIZED')
      const result=ledger.summary(b,x,true,ctx.db.boards)
      result.windows=b.attempts.filter(a=>a.window&&a.window.providerId===b.access.providerId&&
        result.rows.some(r=>r.attemptId===a.attemptId)).map(a=>({...a.window,attemptId:a.attemptId,taskId:a.taskId,stepId:a.stepId}))
      // The secret-derived local discriminator never leaves the host.
      for(const key of ['rows','samples'])result[key]=result[key].map(row=>expunge(row,['accountScope','wallet']))
      if(result.accountState==='unknown'){result.rows=[];result.windows=[]}
      return result
    }
    case 'timeline.read':{
      const list=b.messages.filter(m=>(!x.taskId||m.taskId===x.taskId)&&
        (!x.memberId||m.senderId===x.memberId||m.recipientIds.includes(x.memberId))&&
        (!x.peerId||m.deliveries?.some(d=>d.state==='acknowledged'&&
          (m.senderId===x.memberId&&d.recipientId===x.peerId||m.senderId===x.peerId&&d.recipientId===x.memberId))))
      return x.anchorMessageId&&!list.some(m=>m.messageId===x.anchorMessageId)?[]:list.map(m=>expunge(m,['parts']))
    }
    case 'evidence.open':{
      const e=one(b.evidence,'evidenceId',x.evidenceId)
      need(e.sha256===digest(e.body),'EVIDENCE_CHANGED')
      return e
    }
    default:need(false,'UNSUPPORTED')
  }
}
function mutate(ctx,op,x,cid,env,profiles,proof){
  const {p,b}=ctx
  setSources(p,profiles)
  adoption.guard(ctx,op,x,profiles)
  if(adoptionOps.has(op))return adoption.apply(ctx,op,x,cid,profiles,proof)
  if(op==='attempt.reconcile'&&proof?.outcome==='succeeded'){
    const s=one(b.steps,'stepId',x.stepId)
    adoption.check(ctx,one(b.tasks,'taskId',s.taskId),profiles,s)
  }
  if(controls.has(op))return control(ctx,op,x,proof,cid,env.workspace)
  switch(op){
    case 'draft.save':return saveDraft(ctx,x,env)
    case 'selection.save':return selection.save(ctx,env.workspace,x)
    case 'inbox.submit':return accept(ctx,x,cid,env)
    case 'inbox.resolve':{
      const i=one(b.inbox,'inboxId',x.inboxId)
      need(i.state==='needs_target'&&['new_task','question','supplement'].includes(x.intent),'STALE_REVISION')
      need(x.intent==='supplement'?!!x.taskId&&!!x.planRev:!x.taskId,'INVALID_TARGET')
      manager(p,i)
      if(x.intent==='new_task'){
        if(!intent.explicit(i.text,x.startIntent))return {inboxId:i.inboxId,state:i.state,startDisposition:'needs_target'}
        i.startIntent=x.startIntent||'explicit_text'
      }
      Object.assign(i,{intent:x.intent,state:'received',taskId:x.taskId,planRev:x.planRev})
      const taskId=flow.link(ctx,i)
      if(i.local)intervention.reply(ctx,one(b.tasks,'taskId',taskId),i,snapshot(ctx,env,profiles))
      return {inboxId:i.inboxId,state:i.state,taskId,startDisposition:intent.disposition(i.intent)}
    }
    case 'task.pause':case 'task.continue':return intervention.task(ctx,one(b.tasks,'taskId',x.taskId),op,x)
    case 'task.resume':{
      const t=one(b.tasks,'taskId',x.taskId)
      if(x.recheckHash){
        adoption.recheck(ctx,t,x,profiles,proof)
        return {taskId:t.taskId,manifestHash:t.adoption.manifestHash}
      }
      need(!t.paused&&t.planRev===x.planRev&&!flow.stepsOf(b,t).some(flow.active)&&flow.stepsOf(b,t).some(s=>s.state==='queued'),'STALE_REVISION')
      return {taskId:t.taskId}
    }
    case 'decision.answer':{
      const t=one(b.tasks,'taskId',x.taskId)
      need(t.planRev===x.planRev&&t.hold?.requiresUser&&t.hold.decisionId===x.decisionId&&!t.hold.userAnswer,'STALE_REVISION')
      if(t.hold.kind==='correction')return guidance.decide(ctx,t,x,cid)
      if(t.hold.kind==='supplement')return supplements.answer(ctx,t,str(x.text,2400),proof)
      if(t.hold.kind==='design'||proof?.design){
        const holdHash=contract.confirmation(b,t,x)
        need(proof?.design===holdHash&&proof.commandHash===commandKey('decision.answer',{
          taskId:t.taskId,planRev:t.planRev,decisionId:t.hold.decisionId,text:x.text}),'STALE_REVISION')
        t.hold.confirmation={commandId:cid,holdHash,commandHash:proof.commandHash}
      }
      if(conditions.isChange(t.hold)||proof?.change){
        need(conditions.isChange(t.hold)&&proof?.change===digest(t.hold),'STALE_REVISION')
        conditions.pending(b,t,false)
        t.hold.changeCommandId=cid
      }
      t.hold.userAnswer=str(x.text,2400)
      flow.insert(ctx,t,'resolve','依据用户答复裁决')
      if(t.hold.clarificationId)return {taskId:t.taskId,clarificationHash:conditions.receipt(t.hold,cid,proof.commandHash)}
      if(t.hold.kind==='design')return {taskId:t.taskId,designConfirmationHash:digest(t.hold.confirmation)}
      return {taskId:t.taskId}
    }
    case 'member.rename':{
      const m=get(p,x.memberId)
      need(binding(p,m)===x.bindingRev,'BINDING_CHANGED')
      const copy=structuredClone(p)
      m.alias=core.setAppearance(copy,m.id,{alias:x.alias}).alias
      delete m.fallbackAlias
      return {memberId:m.id,alias:m.alias}
    }
    case 'team.preview':{
      const plan=team(ctx,x,profiles)
      if(plan.itemErrors.length)return plan
      const grant={previewHash:plan.previewHash,grantId:id(),expiresAt:Date.now()+300000,viewId:env.viewId}
      b.grants=b.grants.filter(g=>g.expiresAt>Date.now())
      b.grants.push(grant)
      return {...plan,...grant}
    }
    case 'team.confirm':{
      const g=one(b.grants,'grantId',x.grantId),plan=team(ctx,x,profiles)
      need(g.viewId===env.viewId&&g.expiresAt>Date.now()&&x.previewHash===g.previewHash&&
        plan.previewHash===g.previewHash&&!g.consumed&&!plan.itemErrors.length,'STALE_PREVIEW')
      const added=plan.items.map(item=>core.putMember(p,{...item,codexModel:item.model,binding:'new'},profiles).id)
      g.consumed=true
      return {added,reused:plan.reuse.map(x=>x.memberId)}
    }
    case 'memory.put':case 'memory.revoke':return memory.edit(b,p,x,op==='memory.revoke')
    case 'account.grant':
      need(one(profiles,'id',x.providerId).kind!=='echo','UNSUPPORTED')
      ledger.permission(b,x.providerId,proof?.scope??null)
      Object.assign(b.access,{workspace:env.workspace,viewId:env.viewId})
      return {scopeRev:b.scopeRev}
    case 'account.revoke':
      ledger.permission(b,null)
      return {scopeRev:b.scopeRev}
    case 'usage.attach':
      ledger.attach(b,x.scopeRev,proof,ctx.db.boards)
      return {scopeRev:b.scopeRev}
    case 'account.refresh':
      ledger.sample(b,x.scopeRev,x.providerId,proof)
      return {scopeRev:b.scopeRev}
    default:need(false,'UNSUPPORTED')
  }
}
module.exports={snapshot,board}


class Host{
  constructor(store,options){
    this.store=store
    this.o=options
    this.refreshes=new Map()
    this.scheduler=new Scheduler(store,options)
  }
  env(pid,view){
    const trusted=this.o.trusted(pid)&&view.valid()
    return {...view,trusted,hostId:this.scheduler.hostId,canReconcile:!!this.o.verify}
  }
  project(pid,view){
    const env=this.env(pid,view)
    if(!env.trusted||pid!==view.projectId)return null
    const db=this.store.load()
    return snapshot(board(db,pid,false),env,this.o.profiles(db))
  }
  async request(msg,view){
    const {commandId:cid,op,projectId:pid,payload:x={}}=structuredClone(msg)
    need(msg.v===2&&msg.type==='command'&&pid===view.projectId&&msg.viewId===view.viewId,'WRONG_VIEW')
    str(cid,128);str(op,64)
    need(x&&typeof x==='object'&&!Array.isArray(x)&&JSON.stringify(x).length<=100000,'INVALID_INPUT')
    const env=this.env(pid,view)
    need(env.trusted,'NOT_AUTHORIZED')
    const before=board(this.store.load(),pid,false)
    const profiles=this.o.profiles(before.db)
    if(op==='evidence.open'){
      const e=read(before,op,x,env,profiles)
      if(e.kind==='tool'){
        need(await this.o.confirm?.(op,'仅供本机查看。脱敏工具原件 '+e.sha256),'NOT_AUTHORIZED')
        need(this.env(pid,view).trusted,'NOT_AUTHORIZED')
        return read(board(this.store.load(),pid,false),op,x,env,profiles)
      }
      return e
    }
    const checkAccount=async()=>{
      const {b}=before
      need(b.access?.viewId===env.viewId&&b.access.workspace===env.workspace&&b.scopeRev===x.scopeRev,'NOT_AUTHORIZED')
      const profile=one(profiles,'id',b.access.providerId)
      const scope=await this.o.accountScope?.(profile)??null
      const live=board(this.store.load(),pid,false)
      need(this.env(pid,view).trusted&&live.b.scopeRev===x.scopeRev&&scope===b.access.accountScope&&
        digest(one(this.o.profiles(live.db),'id',profile.id))===digest(profile),'SCOPE_CHANGED')
      return live
    }
    if(op==='usage.read'&&x.private)return read(await checkAccount(),op,x,env,profiles)
    if(reads.has(op))return read(before,op,x,env,profiles)
    const hash=commandKey(op,x)
    const prior=ctx=>{
      const {b,p}=ctx
      const old=b.commands.find(c=>c.id===cid)
      if(!old)return
      need(old.workspace===env.workspace,'NOT_AUTHORIZED')
      need(old.hash===hash,'ID_REUSE')
      // A pinned command can be queried after changing the default session.
      if(op==='inbox.submit')manager(this.o.route?.(ctx,old.result.taskId)?.p||p,x)
      return old.result
    }
    const stored=prior(before)
    if(stored)return stored
    adoption.guard(before,op,x,profiles)
    let proof
    if(op==='task.resume'&&x.recheckHash){
      const t=one(before.b.tasks,'taskId',x.taskId)
      need(t.adoption&&await this.o.confirm?.(op,[t.title,t.taskId,'原件已变更，按当前清单仅核验受影响的步骤和下游。',x.recheckHash].join('\n')),'NOT_AUTHORIZED')
      proof={recheckHash:x.recheckHash}
    }
    if(adoptionOps.has(op))proof=await adoption.authorize(before,op,x,profiles,this.o)
    if(['team.confirm','step.restart','decision.answer','account.grant'].includes(op)){
      let detail
      if(op==='team.confirm'){
        const plan=team(before,x,profiles)
        need(plan.previewHash===x.previewHash&&!plan.itemErrors.length,'STALE_PREVIEW')
        detail=[...plan.items.map(m=>['新增',m.name,m.role,m.template,m.provider,m.model,m.access]),
          ...plan.reuse.map(m=>['复用',m.name,m.role,m.position,m.provider,m.model,m.access])].map(row=>row.join(' · ')).join('\n')
      }else if(op==='decision.answer'){
        const t=one(before.b.tasks,'taskId',x.taskId)
        need(t.planRev===x.planRev&&t.hold?.requiresUser&&t.hold.decisionId===x.decisionId&&!t.hold.userAnswer,'STALE_REVISION')
        conditions.pending(before.b,t,false)
        if(conditions.isChange(t.hold))proof={change:digest(t.hold),commandHash:hash}
        if(t.hold.kind==='design')proof={design:contract.confirmation(before.b,t,x),commandHash:hash}
        if(t.hold.kind==='supplement')proof={hold:digest(t.hold),commandHash:hash}
        detail=[t.title,t.hold?.reason,x.text].join('\n')
      }else if(op==='step.restart'){
        const s=one(before.b.steps,'stepId',x.stepId)
        detail=[s.title,get(before.p,s.ownerId).name,'保留成功步骤。重新执行可能产生费用。'].join('\n')
      }else detail=one(profiles,'id',x.providerId).name
      if(op!=='decision.answer'||!this.o.directAnswer&&before.b.tasks.find(t=>t.taskId===x.taskId)?.hold?.kind!=='correction')need(await this.o.confirm?.(op,detail),'NOT_AUTHORIZED')
    }
    if(op==='account.grant'){
      const profile=one(profiles,'id',x.providerId)
      proof={scope:await this.o.accountScope?.(profile)??null,profileHash:digest(profile)}
    }
    if(op==='attempt.reconcile'){
      const s=one(before.b.steps,'stepId',x.stepId)
      need((s.state==='reconciling'||s.state==='blocked'&&s.blockedReason)&&!this.scheduler.active.has(s.activeAttemptId)&&s.control?.status!=='requested','RECONCILE_REQUIRED')
      const a=one(before.b.attempts,'attemptId',s.activeAttemptId)
      proof=await this.o.verify?.(s,a,{mayMarkUnsent:mayMarkUnsent(before.b,a)})
      need(proof,'RECONCILE_REQUIRED')
    }
    const refreshId=op==='account.refresh'?id():null
    if(['usage.attach','account.refresh'].includes(op)){
      need(before.b.access?.viewId===env.viewId&&before.b.access.workspace===env.workspace&&before.b.scopeRev===x.scopeRev,'NOT_AUTHORIZED')
      if(refreshId)this.refreshes.set(pid,refreshId)
      await checkAccount()
    }
    if(op==='usage.attach'){
      need(before.b.access&&before.b.scopeRev===x.scopeRev,'NOT_AUTHORIZED')
      proof=await this.o.readCharge?.()
      need(proof,'NO_ATTRIBUTION')
      await checkAccount()
    }
    if(op==='account.refresh'){
      need(before.b.access?.providerId===x.providerId&&before.b.scopeRev===x.scopeRev,'NOT_AUTHORIZED')
      need(this.refreshes.get(pid)===refreshId,'SCOPE_CHANGED')
      proof=await this.o.refresh(one(profiles,'id',x.providerId),before.b.access.accountScope)
      await checkAccount()
      need(this.refreshes.get(pid)===refreshId,'SCOPE_CHANGED')
    }
    need(this.env(pid,view).trusted,'NOT_AUTHORIZED')
    let schedule
    const result=this.store.change(db=>{
      const base=board(db,pid)
      const taskId=x.taskId||base.b.steps.find(s=>s.stepId===x.stepId)?.taskId
      const ctx=this.o.route?.(base,taskId)||base
      const old=prior(ctx)
      if(old)return old
      const {b,p}=ctx
      if(op==='account.grant')need(proof.profileHash===digest(one(this.o.profiles(db),'id',x.providerId))&&
        b.scopeRev===before.b.scopeRev,'SCOPE_CHANGED')
      let result=mutate(ctx,op,x,cid,env,this.o.profiles(db),proof)
      if(op==='inbox.submit'&&result.state==='received'){
        const i=one(b.inbox,'inboxId',result.inboxId)
        result.taskId=flow.link(ctx,i)
        const t=one(b.tasks,'taskId',result.taskId)
        if(x.caller!==undefined)require('../l2/caller').begin(ctx,t,x.caller)
        result.planRev=t.planRev
        if(i.state==='deferred')result.deferred=true
        if(this.o.directAnswer&&i.intent==='supplement'&&!i.stepId&&t.hold?.kind==='change'){
          // The user's signed-in submission is already an instruction to
          // consider this change. It never constitutes design authorization.
          t.hold.changeCommandId=cid
          t.hold.userAnswer=i.text
          t.hold.requiresUser=false
          result.changeHash=digest([i.inboxId,t.taskId,t.planRev,t.hold.decisionId,i.text])
          flow.insert(ctx,t,'resolve','处理用户补充并核实影响')
        }
        if(i.local)intervention.reply(ctx,t,i,snapshot(ctx,env,this.o.profiles(db)))
      }
      if(result.taskId&&runOps.has(op)){
        const t=one(b.tasks,'taskId',result.taskId)
        if(!t.paused&&t.phase!=='answered'&&(!t.hold||result.changeHash||op==='decision.answer'||op==='task.resume'||op==='task.continue')&&!(op==='inbox.submit'&&x.stepId)){
          if(t.adoption)need(t.adoption.state==='started','ADOPTION_REQUIRED')
          const switching=t.executor!==this.scheduler.hostId
          // A control from a second window cannot steal a live request.
          const transfer=!t.adoption||!t.executor||['task.resume','task.continue'].includes(op)
          if(!switching||transfer&&!flow.stepsOf(b,t).some(flow.active)){
            if(switching){
              if(t.adoption){
                t.adoption.ownerRev++
                for(const step of flow.stepsOf(b,t))if(['paused','queued','waiting_dependency','waiting_decision'].includes(step.state))step.stepRev++
              }else t.executorRev=(t.executorRev||0)+1
              t.executor=this.scheduler.hostId
            }
            if(t.adoption)result.ownerRev=t.adoption.ownerRev
            this.o.authorized?.(ctx,t,cid)
            schedule={taskId:t.taskId,rev:t.adoption?.ownerRev||t.executorRev}
          }
        }
        flow.refresh(b,t)
      }
      result=JSON.parse(JSON.stringify({...result,commandId:cid}))
      b.commands.push({id:cid,workspace:env.workspace,hash,result})
      if(op!=='adoption.commit'&&op!=='adoption.recheck')event(b,op+'.committed')
      return result
    })
    this.o.changed(pid)
    if(schedule)this.scheduler.grant(pid,schedule.taskId,schedule.rev)
    else if(controls.has(op))this.scheduler.kick()
    return result
  }
  verifyIssue(s,a,detail,profile){
    return issuesProof(this.o,s,a,detail,profile)
  }
  legacyStart(pid,tid){
    const token=id()
    this.store.change(db=>{
      adoption.legacy(db,pid,tid)
      need(!held(db).length&&!db.legacyLeases.length,'BUSY','有绑定正在运行或等待核查，旧入口暂不可执行')
      db.legacyLeases.push({pid,token,owner:process.pid})
    })
    return token
  }
  legacyEnd(token){
    this.store.change(db=>{db.legacyLeases=db.legacyLeases.filter(x=>x.token!==token)})
    this.scheduler.kick()
  }
  // A window may resume only a proven unsent envelope from a dead owner.
  // Never revive old failed steps, paused cards, or other projects on startup.
  recoverMail(pid,dead){
    if(!this.o.trusted(pid)||this.scheduler.stopped)return
    const pending=db=>{
      const {p,b}=board(db,pid,false)
      if(!p.root||!this.o.folderOpen?.(p.root))return []
      return b.tasks.filter(t=>{
        if(t.adoption||t.hold||t.paused||!t.executor||['answered','delivered','delivery_ready'].includes(t.phase))return false
        const steps=flow.stepsOf(b,t),queued=steps.filter(s=>s.state==='queued')
        if(steps.some(flow.active)||!queued.length)return false
        return queued.every(s=>{
          if(!s.mailbox||!s.retryOf||s.activeAttemptId||!flow.allowed(t,s)||!flow.ready(b,t,s))return false
          const a=b.attempts.find(x=>x.attemptId===s.retryOf),m=p.members.find(x=>x.id===s.ownerId)
          const room=m&&core.boundRoom(p,require('./instances').physical(m,s))
          return m&&room?.codexThread&&s.mailbox.route===digest(room.codexThread.id)&&
            mailbox.unsent(a)&&a.hostId===t.executor&&a.ownerRev===t.executorRev&&a.stepId===s.stepId&&
            a.taskId===t.taskId&&guidance.current(t,s)&&a.planRev===s.planRev&&a.bindingRev===s.bindingRev&&
            s.bindingRev===binding(p,m)&&mayMarkUnsent(b,a)&&dead(a.pid)
        })
      })
    }
    if(!pending(this.store.load()).length)return
    const jobs=this.store.change(db=>pending(db).map(t=>{
      const {b}=board(db,pid)
      t.executor=this.scheduler.hostId;t.executorRev++
      event(b,'mailbox.resumed',{taskId:t.taskId})
      return [t.taskId,t.executorRev]
    }))
    for(const [tid,rev] of jobs)this.scheduler.grant(pid,tid,rev)
  }
  recover(){
    const dead=pid=>{
      if(!Number.isInteger(pid)||pid<=0)return false
      try{process.kill(pid,0);return false}catch(e){return e.code==='ESRCH'}
    }
    const stale=a=>['starting','running'].includes(a.status)&&dead(a.pid)
    if(this.store.load().boards.some(b=>b.attempts.some(stale)))this.store.change(db=>{
      for(const b of db.boards)for(const a of b.attempts.filter(stale)){
        const s=one(b.steps,'stepId',a.stepId)
        uncertain(b,s,a,'HOST_LOST')
      }
    })
    for(const b of this.store.load().boards)if(b.steps.some(s=>s.mailbox&&s.state==='queued'))
      this.recoverMail(b.projectId,dead)
  }
  close(){this.scheduler.close()}
}
module.exports.Host=Host
