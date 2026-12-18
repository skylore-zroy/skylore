'use strict'

// A native conversation already acting as Project supplies its own brief and
// answers. No connection, model usage row or thread lease for these records.
const {need,str,one,id,digest,event,now}=require('../v2/common')
const {fields,secret}=require('../l0/state-files')
const flow=require('../v2/flow')
const contract=require('../v2/contract')
const guidance=require('../v2/guidance')
const dispatch=require('./dispatch')

const local=(t,s)=>!!t.caller&&flow.seat[s.kind]==='agent'
function ready(b,t,s){
  return local(t,s)&&s.state==='queued'&&s.planRev===t.planRev&&
    guidance.current(t,s)&&flow.allowed(t,s)&&flow.ready(b,t,s)
}
function begin(ctx,t,x){
  need(t.l2&&ctx.p.l0&&!t.question&&!t.caller,'L2_NOT_ENABLED')
  fields(x,['ref','plan','acceptance','domains','prerequisites','designConfirmation'])
  need(x.ref===null||typeof x.ref==='string'&&/^[0-9a-f]{64}$/.test(x.ref),'INVALID_INPUT')
  const {ref,plan,...meta}=x
  t.plan=require('./brief').plan(plan)
  for(const k of ['acceptance','domains','prerequisites'])if(meta[k]!==undefined){
    need(Array.isArray(meta[k])&&meta[k].length<=64,'INVALID_INPUT')
    meta[k].forEach(v=>str(v,4000))
  }
  meta.designConfirmation??='none'
  need(['none','required','uncertain'].includes(meta.designConfirmation),'INVALID_INPUT')
  t.caller={ref}
  const s=flow.stepsOf(ctx.b,t).find(v=>v.kind==='brief')
  record(ctx,t,s,t.goal,meta)
}
function summary(b,t){
  return t.caller&&flow.stepsOf(b,t).find(s=>s.kind==='summary'&&ready(b,t,s))
}
function finish(ctx,t){
  const {b}=ctx,s=summary(b,t)
  need(s,'STALE_REVISION')
  const handoff=flow.stepsOf(b,t).findLast(w=>w.kind==='handoff'&&w.state==='succeeded'&&
    w.planRev===t.planRev&&w.submissionId===s.submissionId)
  need(handoff&&require('../l0/host-recovery').verifiedResult(b,handoff),'STALE_SUBMISSION')
  s.handoffId=handoff.stepId
  record(ctx,t,s,one(b.evidence,'evidenceId',handoff.evidenceId).body,{})
}
function record(ctx,t,s,text,meta){
  const {b}=ctx
  need(s&&ready(b,t,s),'STALE_REVISION')
  const at=now(),a={attemptId:id(),taskId:t.taskId,stepId:s.stepId,planRev:s.planRev,
    bindingRev:s.bindingRev,memberId:s.ownerId,local:true,status:'running',claimedAt:at,
    inputHash:digest([t.caller,s.stepId,s.stepRev,text,meta]),deliveryState:'acknowledged'}
  if(s.kind==='projectRepair')a.acceptanceHash=require('./review').scope(b,t,s).acceptanceHash
  if(s.kind==='resolve'){
    a.resolutionHash=contract.resolution(b,t)
    const request=contract.designRequest(b,t)
    if(request)a.designRequestHash=digest(request)
  }
  const corrections=b.messages.filter(m=>m.taskId===t.taskId&&m.recipientIds.includes(s.ownerId)&&guidance.mailFor(s,m))
  for(const m of corrections)guidance.checkDelivery(b,s,a,m,false)
  b.attempts.push(a)
  s.activeAttemptId=a.attemptId
  flow.transition(b,s,'running')
  if(s.l2Mail)dispatch.complete(ctx,t,s,a,{text,meta})
  else flow.complete(ctx,t,s,a,{text,meta})
  for(const m of corrections)Object.assign(m.deliveries[0],{state:'acknowledged',attemptId:a.attemptId,at})
  guidance.acknowledge(ctx,t,s,a)
  a.status=s.state==='blocked'?'blocked':'succeeded'
  a.finishedAt=now()
  event(b,'project.local',{taskId:t.taskId,stepId:s.stepId,kindOfRecord:s.kind})
}
function requests(ctx,t){
  if(!t.caller)return []
  const {b}=ctx
  return flow.stepsOf(b,t).filter(s=>ready(b,t,s)&&!['brief','summary'].includes(s.kind)).map(s=>{
    const item={stepId:s.stepId,stepRev:s.stepRev,planRev:t.planRev,kind:s.kind}
    if(s.l2Mail)item.letter=dispatch.packet(ctx,t,s)
    else {
      const {materials}=require('../v2/context').pack(ctx.p,b,t,s,null,true,[])
      item.required=materials.required
      item.question=s.kind==='projectRepair'?s.title:t.hold?.reason
      item.userAnswer=t.hold?.userAnswer
      if(s.kind==='resolve')item.proposals=t.proposals.filter(v=>v.planRev===t.planRev)
    }
    return secret.test(JSON.stringify(item))?{stepId:s.stepId,stepRev:s.stepRev,planRev:t.planRev,kind:s.kind,redacted:true}:item
  })
}
function respond(ctx,t,x){
  fields(x,['taskId','ref','stepId','stepRev','planRev','text','meta'])
  need(t.caller&&(!t.caller.ref||t.caller.ref===x.ref),'WRONG_CONVERSATION')
  const s=one(ctx.b.steps,'stepId',str(x.stepId,160)),meta=x.meta??{}
  need(s.taskId===t.taskId&&ready(ctx.b,t,s)&&s.stepRev===x.stepRev&&s.planRev===x.planRev&&
    !['brief','summary'].includes(s.kind),'STALE_REVISION')
  need(typeof meta==='object'&&!Array.isArray(meta),'INVALID_INPUT')
  if(s.l2Mail?.type==='staff')need(['approve','reject'].includes(meta.action),'DECISION_REQUIRED')
  record(ctx,t,s,str(x.text),meta)
  return {stepId:s.stepId,state:s.state}
}
module.exports={local,begin,summary,finish,requests,respond}
