'use strict'
const {one,get,need,binding,str}=require('./common')
const intents=['new_task','question','supplement','needs_target']
function browse({p,b},x){
  if(x==null)return null
  need(typeof x==='object'&&!Array.isArray(x),'INVALID_TARGET')
  const out={view:x.view||'home'}
  need(['home','team','usage'].includes(out.view),'INVALID_TARGET')
  if(x.taskId)out.taskId=one(b.tasks,'taskId',x.taskId).taskId
  if(x.stepId){
    const s=one(b.steps,'stepId',x.stepId)
    need(s.taskId===out.taskId&&(!x.memberId||x.memberId===s.ownerId),'INVALID_TARGET')
    out.stepId=s.stepId
  }
  for(const key of ['memberId','peerId'])if(x[key])out[key]=get(p,x[key]).id
  for(const key of ['anchor','detailAnchor'])if(x[key])out[key]=str(x[key],128)
  return out
}
function target({p,b},x){
  if(x==null)return null
  need(intents.includes(x.intent)&&x.memberId===p.leaderId&&!x.stepId,'INVALID_TARGET')
  const m=get(p,x.memberId)
  need(m.boundRoomId&&binding(p,m)===x.bindingRev,'BINDING_CHANGED')
  const out={intent:x.intent,memberId:m.id,bindingRev:x.bindingRev}
  if(x.taskId){
    const t=one(b.tasks,'taskId',x.taskId)
    need(x.intent==='supplement'&&!t.question&&t.planRev===x.planRev&&!['delivery_ready','delivered'].includes(t.phase),'STALE_REVISION')
    Object.assign(out,{taskId:t.taskId,planRev:t.planRev})
  }
  return out
}
function read(ctx,workspace){
  const old=ctx.b.selections.find(x=>x.workspace===workspace)?.value
  if(!old)return null
  const value={selectionRev:old.selectionRev||0,browse:null,target:null}
  if(old.targetInvalid)value.targetInvalid=true
  try{value.browse=browse(ctx,Object.hasOwn(old,'browse')?old.browse:old)}catch{}
  if(Object.hasOwn(old,'target')){
    try{value.target=target(ctx,old.target)}catch{value.targetInvalid=true}
    if(old.targetInvalid)value.targetInvalid=true
  }else if(intents.includes(old.surface)){
    value.surface=old.surface
    if(old.surface==='supplement'||old.targetInvalid)value.targetInvalid=true
  }
  const v=value.browse
  return {...value,taskId:v?.taskId,stepId:v?.stepId,anchor:v?.anchor,surface:value.target?.intent||value.surface}
}
function save(ctx,workspace,x){
  const previous=read(ctx,workspace)
  const rev=previous?.selectionRev||0
  const modern=Object.hasOwn(x,'browse')||Object.hasOwn(x,'target')
  if(modern||x.selectionRev!=null)need(x.selectionRev===rev,'STALE_REVISION')
  const value={selectionRev:rev+1,browse:previous?.browse??null}
  if(previous?.target)value.target=previous.target
  if(previous?.targetInvalid)value.targetInvalid=true
  if(previous?.surface)value.surface=previous.surface
  if(!modern||Object.hasOwn(x,'browse'))value.browse=browse(ctx,modern?x.browse:x)
  if(!modern){
    delete value.target;delete value.targetInvalid
    value.surface=intents.includes(x.surface)?x.surface:'new_task'
  }else if(Object.hasOwn(x,'target')){
    value.target=target(ctx,x.target)
    delete value.targetInvalid;delete value.surface
  }
  ctx.b.selections=ctx.b.selections.filter(d=>d.workspace!==workspace)
  ctx.b.selections.push({workspace,value})
  return read(ctx,workspace)
}
module.exports={read,save}
