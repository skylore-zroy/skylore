'use strict'
const core=require('../core')
const {need,get,one,str,binding,digest,event}=require('../v2/common')
const {extras}=require('../v2/instances')
const {fields}=require('./state-files')

function add({p,b},x,commandId,profiles){
  fields(x,['memberId','taskId','origin','approved','number','bindingRev'])
  const t=one(b.tasks,'taskId',str(x.taskId,160))
  const origin=x.origin
  need(p.l2&&t.l2&&t.caller?.ref&&Array.isArray(origin)&&origin.length===2&&
    ['CODEX_THREAD_ID','CLAUDE_CODE_SESSION_ID','SKYLORE_CONVERSATION_ID'].includes(origin[0])&&
    digest([origin[0],p.id,str(origin[1],512)])===t.caller.ref,'PROJECT_REQUIRED')
  need(x.approved===true,'USER_APPROVAL_REQUIRED')
  const m=get(p,str(x.memberId,160)),active=one(m.sessions,'sessionId',m.currentSessionId)
  need(t.roster.some(r=>r.id===m.id&&r.sessionId===active.sessionId&&r.rev===x.bindingRev)&&
    binding(p,m)===x.bindingRev&&m.boundRoomId===active.roomId&&
    active.providerId===m.provider,'BINDING_CHANGED')
  need(['worker','review'].includes(require('../v2/common').position(p,m)),'UNSUPPORTED_CAPABILITY')
  const provider=one(profiles,'id',m.provider)
  need(provider.available!==false&&provider.exe!=='','UNAVAILABLE')
  need(['codex','claude','dsh','fixture'].includes(provider.kind),'UNSUPPORTED_CAPABILITY')
  need(x.number===2+extras(m).length,'STALE_INSTANCE_COUNT')
  const room=core.addRoom(p,(m.name+' · 实例 '+x.number).slice(0,40),m.id)
  const extra={sessionId:room.id,roomId:room.id,instanceOf:active.sessionId,instanceNumber:x.number,
    providerId:m.provider,model:active.model||'',contextMode:'fresh',createdAt:room.createdAt}
  m.sessions.push(extra)
  const result={memberId:m.id,sessionId:room.id,number:x.number,providerId:m.provider,taskId:t.taskId}
  event(b,'instance.added',{...result,commandId,approvedBy:'user',via:'project'})
  return result
}
module.exports={add}
