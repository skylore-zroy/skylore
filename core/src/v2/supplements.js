'use strict'
const {need,id,now,digest,str,event,message,binding,get}=require('./common')
const retention=require('./retention')
const valid=ok=>need(ok,'STALE_SUBMISSION')
const last=r=>r.history.at(-1)?.target||r.origin
const work=(b,t)=>b.steps.filter(w=>w.taskId===t.taskId&&w.kind==='work')
const shape=w=>digest([w.title,w.acceptance,w.domain,w.mode])
function ref(w,planRev=w.planRev,stepRev=w.stepRev){
  return {stepId:w.stepId,planRev,stepRev,ownerId:w.ownerId,bindingRev:w.bindingRev,
    key:w.key,assignmentId:w.assignmentId,scopeHash:shape(w)}
}
function source(b,t,i,w){
  const m=b.messages.find(x=>x.messageId===i.sourceMessageId)
  valid(i.taskId===t.taskId&&i.linkedTaskId===t.taskId&&i.intent==='supplement'&&i.state==='linked'&&
    w&&i.memberId===w.ownerId&&i.bindingRev===w.bindingRev&&i.planRev<=(w.effectivePlanRev??w.planRev)&&i.stepRev<w.stepRev&&
    m?.channel==='request'&&m.senderId==='user'&&m.stepId===w.stepId&&m.taskId===t.taskId&&
    m.recipientIds.length===1&&m.recipientIds[0]===i.memberId&&m.text===i.text)
  return {inboxId:i.inboxId,sourceMessageId:i.sourceMessageId,inboxRev:i.inboxRev,
    sourceHash:digest([i,m]),origin:ref(w,i.planRev,i.stepRev),history:[]}
}

// The original receipt is never retargeted. Reconstruct every projection, including
// superseded steps, from the receipts and their ordered, single-destination routes.
function read(b,t,changing=false,adding=null,committing=null){
  const steps=work(b,t),index=new Map(steps.map(w=>[w.stepId,w]))
  const items=b.inbox.filter(i=>i.state!=='deferred'&&i!==adding&&i.intent==='supplement'&&i.stepId&&(i.taskId===t.taskId||i.linkedTaskId===t.taskId))
  const routes=t.supplementRoutes
  if(routes||t.supplementHash)valid(Array.isArray(routes)&&routes.length===items.length&&digest(routes)===t.supplementHash)
  const projections=new Map(),seen=new Set()
  const approvals=new Map(t.decisions.filter(d=>d.supplementBasis).map(d=>[d.decisionId,retention.authorized(b,t,d)]))
  const result=items.map((i,n)=>{
    const original=source(b,t,i,index.get(i.stepId))
    const r=routes?routes[n]:original
    valid(!seen.has(i.inboxId)&&r&&Array.isArray(r.history)&&digest({...r,history:[]})===digest(original))
    seen.add(i.inboxId)
    let current=r.origin,retired=false
    function project(target){
      const w=index.get(target.stepId)
      const m=w&&b.messages.find(x=>x.messageId===w.assignmentId)
      valid(w&&target.planRev<=(w.effectivePlanRev??w.planRev)&&target.stepRev<w.stepRev&&
        digest(ref(w,target.planRev,target.stepRev))===digest(target)&&m?.channel==='assignment'&&
        m.stepId===w.stepId&&m.taskId===t.taskId&&m.text===w.title&&m.recipientIds.length===1&&m.recipientIds[0]===w.ownerId)
      if(!projections.has(w))projections.set(w,[])
      projections.get(w).push({rev:target.stepRev,text:i.text})
      return w
    }
    let w=project(current)
    for(const move of r.history){
      const d=t.decisions.find(x=>x.decisionId===move.decisionId)
      valid(!retired&&d&&digest(d)===move.decisionHash&&move.fromStepId===current.stepId&&
        w.state==='superseded'&&w.stepRev===move.fromStepRev&&w.planRev===move.fromPlanRev&&
        d.toPlanRev>current.planRev&&move.planRev===d.toPlanRev&&
        ['carry','confirm','withdraw','replace'].includes(move.action))
      const approved=approvals.get(d.decisionId)||[]
      if(move.action!=='carry'&&move!==committing&&(d.supplementBasis||move.commandHash)){
        const receipt=b.commands.find(c=>c.hash===move.commandHash)?.result
        valid(move.answerHash&&move.holdHash&&receipt?.confirmationHash===digest(move)&&
          receipt.inboxId===i.inboxId&&receipt.taskId===t.taskId&&receipt.action===move.action)
      }
      if(move.action==='withdraw'||move.action==='replace'){
        valid(!move.target&&move.confirmationId)
        if(move.action==='replace')valid(items.some(x=>x.inboxId===move.replacementId&&x.replaces===i.inboxId))
        retired=true
      }else{
        valid(move.target?.planRev===move.planRev)
        if(move.action==='carry')valid(current.scopeHash===move.target.scopeHash&&current.key===move.target.key&&
          current.ownerId===move.target.ownerId&&current.bindingRev===move.target.bindingRev&&approved.includes(w.stepId))
        else valid(move.confirmationId)
        current=move.target
        w=project(current)
      }
    }
    valid(changing||retired||w.state!=='superseded')
    if(!retired)require('./conditions').local(i.text)
    return {r,i,w,retired}
  })
  for(const w of steps){
    const rows=(projections.get(w)||[]).sort((a,b)=>a.rev-b.rev)
    valid(digest(rows.map(x=>x.text))===digest(w.supplements||[]))
  }
  return result
}
function seal(t){
  t.supplementHash=digest(t.supplementRoutes)
}
function prepare(b,t,adding){
  // Upgrade direct pre-0.22.3 supplements only when their original links validate.
  const rows=read(b,t,false,adding)
  if(!t.supplementRoutes)t.supplementRoutes=rows.map(x=>x.r)
  seal(t)
}
function attach(b,t,i,w){
  require('./conditions').local(i.text)
  w.supplements=[...(w.supplements||[]),i.text]
  w.stepRev++
  if(w.carry)w.carry.hash=require('./plan-history').basis(w)
  t.supplementRoutes.push(source(b,t,i,w))
  seal(t)
}
function entries(rows,w){
  return rows.filter(x=>!x.retired&&x.w===w).sort((a,b)=>last(a.r).stepRev-last(b.r).stepRev).map(({i,r})=>({
    inboxId:i.inboxId,inboxRev:i.inboxRev,sourceMessageId:i.sourceMessageId,planRev:i.planRev,stepRev:i.stepRev,
    text:i.text,...(r.history.length?{origin:r.origin,sourceHash:r.sourceHash,history:r.history}:{}),
    ...(i.replaces?{replaces:i.replaces}:{})}))
}
function begin(b,t,previous,decision,meta,allow,proof){
  if(!previous.length)return
  const keys=work(b,t).filter(x=>x.state!=='superseded').map(x=>x.key)
  t.supplementRoutes=previous.map(x=>x.r)
  seal(t)
  retention.capture(b,decision,meta,previous,proof,allow,keys)
  const plan={keys,decisionId:decision.decisionId,decisionHash:digest(decision),allow}
  t.supplementTransition={plan,hash:digest(plan)}
}
function same(b,t,from,target,plan,approved){
  const current=work(b,t).filter(w=>w.state!=='superseded')
  const keys=steps=>steps.map(w=>w.key).sort()
  const deps=w=>w.dependsOn.map(edge=>b.steps.find(x=>x.stepId===edge.producerStepId)?.key).sort()
  return target&&target.planRev===t.planRev&&!target.activeAttemptId&&!from.activeAttemptId&&
    from.ownerId===target.ownerId&&from.bindingRev===target.bindingRev&&shape(from)===shape(target)&&
    digest(keys(current))===digest([...plan.keys].sort())&&digest(deps(from))===digest(deps(target))&&
    current.filter(x=>shape(x)===shape(from)).length===1&&plan.allow&&approved.includes(from.stepId)
}
function addMove(b,t,r,d,action,target,info={}){
  const from=work(b,t).find(w=>w.stepId===last(r).stepId)
  valid(from?.state==='superseded')
  const move={fromStepId:from.stepId,fromStepRev:from.stepRev,fromPlanRev:from.planRev,planRev:t.planRev,decisionId:d.decisionId,
    decisionHash:digest(d),action,at:now(),...info}
  if(target){
    move.target=ref(target)
    const i=b.inbox.find(x=>x.inboxId===r.inboxId)
    target.supplements=[...(target.supplements||[]),i.text]
    target.stepRev++
  }
  r.history.push(move)
  seal(t)
  event(b,'supplement.'+action,{taskId:t.taskId,inboxId:r.inboxId,stepId:target?.stepId,planRev:t.planRev})
}
function options({p,b},t){
  return work(b,t).filter(w=>w.planRev===t.planRev&&!w.activeAttemptId&&
    ['queued','waiting_dependency','waiting_decision'].includes(w.state)).map(w=>{
      const m=get(p,w.ownerId)
      need(binding(p,m)===w.bindingRev,'BINDING_CHANGED')
      return {...ref(w),name:m.name}
    })
}
function pending(ctx,t,committing=null){
  const {b}=ctx
  const next=read(b,t,true,null,committing).find(x=>!x.retired&&x.w.state==='superseded')
  if(!next){
    delete t.supplementTransition
    t.hold=null
    t.phase=t.designPending?'design':'executing'
    return
  }
  const {w,i}=next,targets=options(ctx,t),d=decision(t)
  const names=targets.map((v,k)=>{
    const step=b.steps.find(x=>x.stepId===v.stepId)
    return [k+1,v.key,v.name,step.title.slice(0,100),step.acceptance?.slice(0,100)]
  })
  const reason=['补充归属待确认，当前计划暂不派发。原步骤 '+JSON.stringify(w.key)+'，收件 '+i.inboxId,
    '请核对完整裁决与理由，当前声明不足以自动沿用。',JSON.stringify([d.decision.slice(0,300),d.reason.slice(0,300)]),
    JSON.stringify(i.text.slice(0,180))+(i.text.length>180?'…（请核对原收件）':''),
    ...names.map(n=>JSON.stringify(n)),
    targets.length?'说明要转交的步骤名称或编号，或明确撤销这项补充。':'没有可接收的步骤。确认取消此条件时输入「撤销」，否则保留挂起。'].join('\n')
  t.hold={kind:'supplement',decisionId:id(),requiresUser:true,inboxId:i.inboxId,reason,targets}
  t.supplementTransition.holdHash=digest(t.hold)
  t.phase='waiting_decision'
}
function decision(t){
  const transition=t.supplementTransition
  valid(transition&&transition.hash===digest(transition.plan))
  const d=t.decisions.at(-1)
  valid(d&&d.toPlanRev===t.planRev&&d.decisionId===transition.plan.decisionId&&digest(d)===transition.plan.decisionHash)
  return d
}
function remap(ctx,t,transition){
  const {b}=ctx
  const rows=read(b,t,true)
  if(!rows.length)return
  // An older host might have stopped after resolve but before plan. Never
  // manufacture a declaration of continuity for this partially upgraded state.
  if(!t.supplementTransition&&!t.supplementRoutes&&t.decisions.at(-1)?.toPlanRev===t.planRev)
    begin(b,t,rows,t.decisions.at(-1),{},false)
  const d=decision(t),approved=retention.authorized(b,t,d)
  for(const {r,w,retired} of rows){
    if(retired||w.state!=='superseded')continue
    const target=work(b,t).find(x=>x.state!=='superseded'&&x.key===w.key)
    if(same(b,t,w,target,t.supplementTransition.plan,approved))addMove(b,t,r,d,'carry',target)
  }
  if(read(b,t,true).some(x=>!x.retired&&x.w.state==='superseded')){
    for(const w of work(b,t))if(w.planRev===t.planRev&&['queued','waiting_dependency'].includes(w.state))
      transition(b,w,'waiting_decision')
  }
  pending(ctx,t)
}
function answer(ctx,t,text,proof){
  const {p,b}=ctx,h=t.hold,d=decision(t)
  need(proof?.hold===digest(h)&&proof.hold===t.supplementTransition.holdHash,'STALE_REVISION')
  const next=read(b,t,true).find(x=>!x.retired&&x.w.state==='superseded')
  valid(next&&next.i.inboxId===h.inboxId&&digest(h.targets)===digest(options(ctx,t)))
  const {i,r}=next
  const named=h.targets.filter(v=>[v.name,v.key].some(k=>text.trim()===k||['交给','转给','转交给','继续交给'].some(verb=>text.trim()===verb+k)))
  const match=named.length===1?[null,'确认',String(h.targets.indexOf(named[0])+1)]:/^(确认|替代)\s+([1-9]\d*)(?:\s+([\s\S]+))?$/u.exec(text.trim())
  const info={confirmationId:h.decisionId,answerHash:digest(text),holdHash:proof.hold,commandHash:proof.commandHash}
  if(/^(?:撤销|取消)(?:这项|本次)?(?:补充)?[。！]?$/u.test(text.trim()))addMove(b,t,r,d,'withdraw',null,info)
  else{
    need(match&&!!match[3]===(match[1]==='替代'),'INVALID_TARGET')
    const target=h.targets[Number(match[2])-1]
    need(target,'INVALID_TARGET')
    const w=b.steps.find(x=>x.stepId===target.stepId)
    if(match[1]==='确认')addMove(b,t,r,d,'confirm',w,info)
    else{
      const body=str(match[3],2400)
      const m=message(p,b,'user',body,{taskId:t.taskId,stepId:w.stepId,channel:'request',recipientIds:[w.ownerId]})
      const replacement={inboxId:id(),sourceMessageId:m.messageId,state:'linked',text:body,intent:'supplement',
        taskId:t.taskId,linkedTaskId:t.taskId,stepId:w.stepId,stepRev:w.stepRev,planRev:t.planRev,memberId:w.ownerId,
        bindingRev:w.bindingRev,inboxRev:2,receivedAt:now(),replaces:i.inboxId}
      b.inbox.push(replacement)
      addMove(b,t,r,d,'replace',null,{...info,replacementId:replacement.inboxId})
      attach(b,t,replacement,w)
      event(b,'inbox.linked',{taskId:t.taskId,stepId:w.stepId,inboxId:replacement.inboxId})
    }
  }
  const move=r.history.at(-1)
  // The immutable command receipt is appended by Host in this same write transaction.
  pending(ctx,t,move)
  return {taskId:t.taskId,inboxId:i.inboxId,action:move.action,replacementId:move.replacementId,confirmationHash:digest(move)}
}
module.exports={prepare,attach,read,entries,begin,remap,answer}
