'use strict'
const {id,now,need,one,get,position,binding,message,event,str,digest}=require('./common')
const history=require('./plan-history')
const flow=require('./flow')
const localOnly=text=>/执行偏差|仅(?:修正|修改|调整|纠正)?本步|只改本步|不涉及(?:需求|方案|接口)/u.test(text)&&
  !/共享|共同接口|跨成员|待裁决|验收标准|目标变更/u.test(text)
function level(text){
  if(!/没有未决|无未决|无需裁决|无需确认|已经决定|已明确/u.test(text)&&/待裁决|尚未决定|未决事项|等我决定|等我确认/u.test(text))return 'decision'
  if(localOnly(text))return 'execution'
  if(/需求|验收|修订目标|目标理解/u.test(text))return 'requirement'
  if(/方案|接口|依赖|分工/u.test(text))return 'plan'
  return 'pending'
}
function delivery(b,r){
  const m=b.messages.find(m=>m.messageId===r.messageId)
  const d=m?.deliveries?.find(d=>d.deliveryId===r.deliveryId&&d.recipientId===r.memberId)
  return {...r,state:d?.state||'unknown',attemptId:d?.attemptId,at:d?.at||r.at}
}
function snapshot(b){
  return (b.corrections||[]).map(c=>({...c,sync:c.sync.map(r=>delivery(b,r))}))
}
function refs(b,s){
  return (s.correctionIds||[]).map(key=>{
    const c=one(b.corrections,'correctionId',key)
    const m=one(b.messages,'messageId',c.sourceMessageId)
    const cmd=b.commands.find(x=>x.id===c.commandId)
    need(cmd?.result?.correctionId===key&&cmd.result.stepId===c.stepId&&cmd.result.memberId===c.memberId,'STALE_SUBMISSION')
    if(c.answer){
      const reply=one(b.messages,'messageId',c.decisionMessageId)
      need(reply.senderId==='user'&&reply.taskId===c.taskId&&reply.text===c.answer&&
        b.commands.some(x=>x.id===reply.commandId&&x.result?.decisionId===c.decisionId),'STALE_SUBMISSION')
    }
    need(m.senderId==='user'&&c.text===m.text&&m.taskId===s.taskId&&m.stepId===c.stepId&&
      c.taskId===s.taskId&&m.commandId===c.commandId&&c.sourceHash===digest(m.text),'STALE_SUBMISSION')
    return {correctionId:key,sourceMessageId:m.messageId,text:m.text,sourceHash:c.sourceHash,
      ...(c.answer?{answer:c.answer,decisionMessageId:c.decisionMessageId}:{})}
  })
}
function record({b,p},t,s,row,x){
  // One revision writer per task. Other independent work stays eligible.
  if(t.changeGate?.cancelled&&!s.syncId)delete t.changeGate
  const staged=['review','delivery','handoff','summary'].includes(s.kind)
  const impact=s.kind==='work'?flow.closure(flow.workFor(b,t),[s.key]):staged?[]:[s.stepId]
  const category=level(row.text)
  const c={correctionId:id(),commandId:row.commandId,taskId:t.taskId,stepId:s.stepId,memberId:s.ownerId,
    sourceMessageId:row.messageId,sourceHash:digest(row.text),planRev:t.planRev,createdAt:row.createdAt,text:row.text,
    targetKind:s.kind,level:category,suggestion:'',affectedStepIds:impact,preservedEvidenceIds:[],sync:[],status:'recorded',
    after:x.after==='continue_if_safe'&&!t.paused&&s.state!=='paused'&&!s.userWait&&
      !/暂停|别继续|不要继续|停下|终止|先停|等我/u.test(row.text)?x.after:'pause'}
  ;(b.corrections??=[]).push(c)
  ;(s.correctionIds??=[]).push(c.correctionId)
  if((staged||s.kind==='work'&&s.mode==='work')&&!t.designPending&&(!t.hold||t.hold.kind==='correction')){
    const gate={id:c.correctionId,affected:impact,parallel:s.kind==='work'&&category==='execution'&&c.after==='continue_if_safe'?s.stepId:null}
    if(!t.changeGate)t.changeGate=gate
    else{
      // Stop the second member immediately, serialize only the plan commits.
      ;(t.correctionQueue??=[]).push(gate)
      t.changeGate.parallel=null
    }
  }
  event(b,'correction.recorded',{taskId:t.taskId,stepId:s.stepId,commandId:c.commandId,correctionId:c.correctionId})
  return c.correctionId
}
function notify({p,b},t,c,s,text,notice=false){
  const m=get(p,s.ownerId)
  const d={deliveryId:id(),recipientId:m.id,state:'not_sent',at:now()}
  const r=message(p,b,'user',text,{channel:'correction',taskId:t.taskId,stepId:s.stepId,planRev:t.planRev,
    correctionId:c.correctionId,...(notice?{notice:true}:{}),sourceMessageId:c.sourceMessageId,recipientIds:[m.id],deliveries:[d]})
  c.sync.push({memberId:m.id,position:position(p,m),deliveryId:d.deliveryId,messageId:r.messageId,at:d.at})
}
function mailFor(s,m){
  if(m.channel!=='correction')return false
  const d=m.deliveries?.[0]
  const target=m.stepId===s.stepId||m.stepId===s.previousStepId&&s.correctionIds?.includes(m.correctionId)
  return (target||m.notice&&!s.syncId)&&(d?.state==='not_sent'||d?.state==='unknown'&&s.retryOf&&d.attemptId===s.retryOf)
}
function waitDecision(b,t,c,question){
  need(!t.hold,'DECISION_PENDING')
  c.status='awaiting_decision'
  c.decisionId=id()
  t.hold={kind:'correction',decisionId:c.decisionId,correctionId:c.correctionId,reason:question,requiresUser:true,
    affected:c.affectedStepIds,sourceStepId:c.stepId}
  t.phase='waiting_decision'
  t.changeGate.parallel=null
  event(b,'correction.waiting',{taskId:t.taskId,correctionId:c.correctionId,decisionId:c.decisionId})
}
function schedule(ctx,t,c){
  const {p,b}=ctx
  const recipients=[p.leaderId,p.plannerId]
  for(const mid of recipients){
    const m=p.members.find(x=>x.id===mid)
    if(!m||!require('../core').boundRoom(p,m)||!t.roster.some(x=>x.id===mid&&x.rev===binding(p,m))){
      c.status='blocked';c.reason='负责人缺岗或绑定已更改'
      return
    }
  }
  let prior
  for(const mid of recipients){
    const stage=mid===p.leaderId?'projectSync':'deliverySync'
    // A pending delivery can survive an intervening user decision. Keep its
    // original delivery id and point its dependency at the new answer.
    const waiting=flow.stepsOf(b,t).find(x=>x.syncId===c.correctionId&&x.kind===stage&&
      ['queued','waiting_dependency','waiting_decision'].includes(x.state)&&!x.activeAttemptId)
    if(waiting){
      if(prior)waiting.dependsOn[0].producerStepId=prior.stepId
      prior=waiting
      continue
    }
    const s=flow.insert(ctx,t,stage,stage==='projectSync'?'核对用户纠正与需求影响':'更新本次纠正涉及的方案和执行依据',prior?[prior]:[],mid)
    s.syncId=c.correctionId
    s.correctionIds=[c.correctionId]
    notify(ctx,t,c,s,c.text)
    prior=s
  }
  c.status='syncing'
}
function ready(ctx,t,s,control){
  const {b}=ctx,c=one(b.corrections,'correctionId',control.correctionId)
  if(t.correctionQueue?.some(g=>g.id===c.correctionId)){
    c.queuedCheckpoint=structuredClone(control.checkpoint)
    return
  }
  const cp=control.checkpoint
  c.preservedEvidenceIds=[...new Set([...cp.completedRefs,...cp.impactEvidenceIds,cp.partialEvidenceId,
    ...flow.workFor(b,t).filter(w=>w.state==='succeeded').map(w=>w.evidenceId)].filter(Boolean))]
  c.checkpoint=structuredClone(cp)
  if(s.syncId){
    notify(ctx,t,c,s,c.text)
    c.status='syncing';c.appliedPlanRev=t.planRev
    if(c.after==='continue_if_safe'&&!t.paused&&!t.hold){
      control.status='continued';flow.transition(b,s,'waiting_dependency')
    }
    return
  }
  const coordinated=t.changeGate?.id===c.correctionId
  if(!coordinated||![ctx.p.leaderId,ctx.p.plannerId].includes(s.ownerId))notify(ctx,t,c,s,c.text)
  if(t.changeGate?.id===c.correctionId){
    if(c.level==='decision'||require('./conditions').assess(c.text)!=='none'){
      waitDecision(b,t,c,c.text);return
    }
    schedule(ctx,t,c)
  }else{
    // Before implementation, keep the original user instruction in the
    // brief and subsequent planning packet without launching work from it.
    if(!t.question){
      ;(t.initialGuidance??=[]).push(c.correctionId)
      // No independent development turn. A pre-plan notice goes only to
      // the next authorized step of that lead, with its own receipt.
      for(const mid of new Set([ctx.p.leaderId,ctx.p.plannerId])){
        if(mid===s.ownerId)continue
        const m=ctx.p.members.find(x=>x.id===mid)
        if(!m||!t.roster.some(x=>x.id===mid&&x.rev===binding(ctx.p,m))){
          c.status='blocked';c.reason='负责人缺岗或绑定已更改';return
        }
        notify(ctx,t,c,{stepId:s.stepId,ownerId:mid},c.text,true)
      }
    }
    c.status='syncing';c.appliedPlanRev=t.planRev
  }
  if(c.after==='continue_if_safe'&&!t.hold&&!t.paused&&c.status!=='blocked'){
    control.status='continued'
    flow.transition(b,s,'waiting_dependency')
  }
}
function advance(ctx,t){
  delete t.changeGate
  while(t.correctionQueue?.length){
    const gate=t.correctionQueue.shift(),c=one(ctx.b.corrections,'correctionId',gate.id)
    if(c.status==='blocked')continue
    const s=one(ctx.b.steps,'stepId',c.stepId)
    if(s.state==='terminated'||s.state==='superseded'){
      c.status='blocked';c.reason='原步骤已终止或失效';continue
    }
    if(s.kind==='work')c.affectedStepIds=gate.affected=flow.closure(flow.workFor(ctx.b,t),[s.key])
    c.baseRev=t.planRev
    t.changeGate=gate
    if(c.queuedCheckpoint){
      const control=s.control?.correctionId===gate.id?s.control:{correctionId:gate.id,checkpoint:c.queuedCheckpoint}
      delete c.queuedCheckpoint
      ready(ctx,t,s,control)
    }
    break
  }
}
function decide(ctx,t,x,cid){
  const {b,p}=ctx,c=one(b.corrections,'correctionId',t.hold.correctionId)
  need(c.status==='awaiting_decision'&&c.decisionId===x.decisionId,'STALE_REVISION')
  const text=str(x.text,2400)
  const m=message(p,b,'user',text,{taskId:t.taskId,commandId:cid,planRev:t.planRev,channel:'control',
    recipientIds:[c.memberId,p.leaderId,p.plannerId]})
  c.answer=text;c.decisionMessageId=m.messageId;c.level='pending'
  t.hold=null;t.phase='executing'
  event(b,'correction.decided',{taskId:t.taskId,commandId:cid,correctionId:c.correctionId})
  const target=one(b.steps,'stepId',c.stepId)
  if(/暂停|先停|不要继续|不执行|暂不继续|先别动|等我/.test(text)){
    c.after='pause'
    if(target.control?.correctionId===c.correctionId&&['queued','waiting_dependency','waiting_decision'].includes(target.state)){
      target.control.status='paused'
      flow.transition(b,target,'paused')
    }
  }
  if(c.after==='continue_if_safe'&&target.state==='paused'&&target.control?.correctionId===c.correctionId&&!t.paused){
    target.control.status='continued';flow.transition(b,target,'waiting_dependency')
  }
  schedule(ctx,t,c)
  return {taskId:t.taskId,correctionId:c.correctionId,decisionId:c.decisionId}
}
function allowed(t,s){
  const gate=t.changeGate
  if(!gate)return true
  if(t.correctionQueue?.some(g=>g.affected.includes(s.stepId)))return false
  if(s.syncId)return s.syncId===gate.id&&!t.hold&&!gate.cancelled
  if(s.kind==='work')return !gate.affected.includes(s.stepId)||s.stepId===gate.parallel
  return s.kind==='coordinate'
}
function packet(b,t,s){
  const ids=[...new Set([...(s.correctionIds||[]),...(!s.syncId?t.initialGuidance||[]:[])])]
  if(!ids.length)return
  const list=refs(b,{...s,correctionIds:ids})
  if(!s.syncId)return {corrections:list}
  const c=one(b.corrections,'correctionId',s.syncId)
  const saved=c.preservedEvidenceIds.map(key=>{
    const e=one(b.evidence,'evidenceId',key)
    need(e.taskId===t.taskId&&e.sha256===digest(e.body),'EVIDENCE_CHANGED')
    return {evidenceId:key,kind:e.kind,sha256:e.sha256,text:e.kind==='tool'?undefined:e.body}
  })
  return {...(list.length>1?{corrections:list.slice(1)}:{}),correction:{...list[0],stepId:c.stepId,memberId:c.memberId,level:c.level,suggestion:c.suggestion,
    impact:c.affectedStepIds,checkpoint:c.checkpoint,saved,project:c.project,
    steps:flow.workFor(b,t).map(history.description)}}
}
function checkDelivery(b,s,a,m,receipt){
  if(m.channel!=='correction')return
  const c=one(b.corrections,'correctionId',m.correctionId)
  const r=one(c.sync,'messageId',m.messageId),d=m.deliveries?.[0]
  need(r.memberId===s.ownerId&&m.taskId===s.taskId&&c.taskId===s.taskId&&m.recipientIds.length===1&&
    m.recipientIds[0]===s.ownerId&&d?.recipientId===s.ownerId&&d.deliveryId===r.deliveryId&&
    c.sourceMessageId===m.sourceMessageId&&c.text===m.text&&s.bindingRev===a.bindingRev,'STALE_SUBMISSION')
  if(receipt)need(d.attemptId===a.attemptId&&['sent','unknown'].includes(d.state),'STALE_SUBMISSION')
  else need(mailFor(s,m),'STALE_SUBMISSION')
}
function receive(ctx,t,s,a,meta){
  const {b}=ctx,c=one(b.corrections,'correctionId',s.syncId)
  if(c.status==='blocked'&&c.reason==='用户已终止'){
    flow.transition(b,s,'superseded')
    return
  }
  need(t.changeGate?.id===s.syncId&&(c.baseRev??c.planRev)===t.planRev&&c.status==='syncing','STALE_REVISION')
  const r=meta.correction
  need(r?.correctionId===c.correctionId&&['execution','plan','requirement','decision'].includes(r.level)&&
    !meta.changesGoal&&!meta.changesPermissions&&!meta.changesAuthorization&&!meta.verdict&&!meta.jobs,'INVALID_CONTROL')
  const suggestion=str(r.suggestion,2400)
  if(r.level==='decision'){
    need(!/已决定|已经决定|已确定|无需确认|不需要确认|按此执行/u.test(c.text),'INVALID_CONTROL')
    c.suggestion=suggestion
    need(!c.answer,'INVALID_CONTROL')
    waitDecision(b,t,c,str(r.question,2400));return
  }
  const workers=flow.workFor(b,t)
  if(r.affectedStepIds){
    need(Array.isArray(r.affectedStepIds)&&r.affectedStepIds.length<=workers.length,'INVALID_SCOPE')
    const keys=r.affectedStepIds.map(k=>one(workers,'stepId',k).key)
    const roots=[...keys,...c.affectedStepIds.map(k=>one(workers,'stepId',k).key)]
    if(roots.length)c.affectedStepIds=flow.closure(workers,roots)
    t.changeGate.affected=c.affectedStepIds
  }
  c.suggestion=suggestion
  if(s.kind==='projectSync'){
    need(!(c.level==='requirement'&&r.level!=='requirement'||c.level==='plan'&&r.level==='execution'),'INVALID_SCOPE')
    if(r.level!=='execution')t.changeGate.parallel=null
    c.level=r.level
    c.project={suggestion,evidenceId:s.evidenceId}
    if(c.level==='requirement'){
      need(Array.isArray(r.acceptance)&&r.acceptance.length&&r.acceptance.length<=80,'INVALID_CONTROL')
      c.project.goal=str(r.goal,16000)
      c.project.acceptance=r.acceptance.map(x=>str(x,2400))
    }
    return
  }
  need(c.project&&r.level===c.level,'INVALID_CONTROL')
  if(c.level==='execution'){
    const target=one(b.steps,'stepId',c.stepId)
    if(target.kind==='review')flow.resubmit(b,t,target)
    c.appliedPlanRev=t.planRev
  }
  else{
    const changes=r.changes
    need(Array.isArray(changes)&&(c.targetKind!=='work'||changes.some(x=>x.stepId===c.stepId))&&new Set(changes.map(x=>x.stepId)).size===changes.length,'INVALID_SCOPE')
    for(const x of changes){
      need(Object.keys(x).every(k=>['stepId','assignment','acceptance','dependsOn'].includes(k)),'INVALID_SCOPE')
      need(c.affectedStepIds.includes(x.stepId),'INVALID_SCOPE')
      str(x.assignment,2400);str(x.acceptance,2400)
    }
    if(t.decisions.some(d=>d.design)){
      if(!c.answer&&require('./conditions').current(b,t).status==='required'&&!/明确采用|确认改为|按此执行/u.test(c.text)){
        waitDecision(b,t,c,'原方案保留了用户确认权。请明确本次设计变更的决定。'+suggestion)
        return
      }
      c.designDirection=c.decisionMessageId||c.sourceMessageId
    }
    c.update={...c.project,changes,deliveryEvidenceId:s.evidenceId}
    return flush(ctx,t)
  }
  advance(ctx,t)
  event(b,'correction.revised',{taskId:t.taskId,correctionId:c.correctionId,planRev:t.planRev,affectedStepIds:c.affectedStepIds})
}
function flush(ctx,t){
  if(!t.changeGate)return
  const {b}=ctx,c=one(b.corrections,'correctionId',t.changeGate.id)
  if(!c.update||c.appliedPlanRev||c.status!=='syncing'||t.hold)return
  // Item reviews can finish during a local correction. Commit the next plan
  // after the old review settles so a live submission is never superseded.
  if(t.l2===true&&flow.stepsOf(b,t).some(s=>s.l2Review&&flow.active(s)))return
  const impacted=flow.workFor(b,t).filter(w=>c.affectedStepIds.includes(w.stepId))
  if(impacted.some(w=>flow.active(w)))return
  if(impacted.some(w=>['blocked','terminated'].includes(w.state))){
    c.status='blocked';c.reason='受影响步骤需先核清或已终止';return
  }
  const target=one(b.steps,'stepId',c.stepId)
  if(target.kind!=='work'){
    // The old submission remains evidence only. Transfer the user's pause
    // and guidance to the replacement stage, never its review verdict.
    t.stageGuidance={kind:target.kind,ownerId:target.ownerId,control:target.control,
      correctionIds:target.correctionIds,previousStepId:target.stepId}
  }
  history.amend(ctx,t,c,c.update)
  advance(ctx,t)
  event(b,'correction.revised',{taskId:t.taskId,correctionId:c.correctionId,planRev:t.planRev,affectedStepIds:c.affectedStepIds})
}
function inherit(b,t,s){
  const entry=t.stageGuidance
  if(!entry||entry.kind!==s.kind)return
  need(entry.ownerId===s.ownerId,'BINDING_CHANGED')
  s.control=structuredClone(entry.control)
  s.correctionIds=[...entry.correctionIds]
  s.previousStepId=entry.previousStepId
  if(s.control.status==='paused')flow.transition(b,s,'paused')
  delete t.stageGuidance
}
function acknowledge({b},t,s,a){
  for(const c of b.corrections||[]){
    if(c.taskId!==t.taskId||!c.sync.length)continue
    if(c.status==='blocked'||c.status==='applied')continue
    if(c.appliedPlanRev&&c.sync.every(r=>delivery(b,r).state==='acknowledged')){
      c.status='applied'
      event(b,'correction.applied',{taskId:t.taskId,correctionId:c.correctionId,planRev:c.appliedPlanRev,attemptId:a.attemptId})
    }
  }
}
function terminate(ctx,t,s){
  const {b}=ctx
  const key=s.syncId||s.control?.correctionId||s.correctionIds?.at(-1)
  if(key){
    const c=one(b.corrections,'correctionId',key)
    if(c.status!=='applied'){c.status='blocked';c.reason='用户已终止'}
    if(t.changeGate?.id===key){
      for(const w of flow.stepsOf(b,t))if(w.syncId===key&&!flow.active(w)&&w.state!=='succeeded')flow.transition(b,w,'terminated')
      if(t.hold?.correctionId===key)t.hold=null
      if(s.syncId){
        t.changeGate.cancelled=true
        t.changeGate.parallel=null
        const target=one(b.steps,'stepId',c.stepId)
        if(['queued','waiting_dependency','waiting_decision'].includes(target.state)){
          target.control.status='paused'
          flow.transition(b,target,'paused')
        }
      }else advance(ctx,t)
    }
  }
}
module.exports={checkDelivery,flush,inherit,record,ready,decide,allowed,packet,receive,acknowledge,snapshot,refs,mailFor,terminate,current:history.current}
