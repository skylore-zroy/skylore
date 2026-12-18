'use strict'
// A role owns the assignment and inbox. Extra sessions only supply execution
// capacity for its current binding, not new members or interchangeable owners.
const {need}=require('./common')

function extras(m){
  if(!m?.currentSessionId)return []
  return (m.sessions||[]).filter(q=>q.instanceOf===m.currentSessionId&&q.providerId===m.provider)
}
function physical(m,s){
  if(!s.instanceSessionId)return m
  const slot=extras(m).find(q=>q.sessionId===s.instanceSessionId)
  need(slot&&slot.roomId===slot.sessionId,'BINDING_CHANGED')
  return {...m,boundRoomId:slot.roomId,currentSessionId:slot.sessionId}
}
function eligible(s){
  // Never move a retry, handoff correction or continuation to a fresh context.
  return (s.kind==='review'||s.kind==='work'&&s.mode==='work')&&!s.activeAttemptId&&
    !s.l2Mail&&!s.intervention&&!s.carry&&!s.feedback&&!s.instanceSessionId&&!s.continuation&&!s.retryOf&&!s.control&&!s.mailbox&&!s.recoverySource&&!s.repairFor
}
function choose(ctx,s,profiles,check){
  const busy=check(ctx,s,profiles),primary={slot:s,busy}
  if(!ctx.p.l0||!eligible(s)||!busy.length||busy.some(x=>x.code!=='binding_busy'))return primary
  const m=ctx.p.members.find(m=>m.id===s.ownerId)
  if(!ctx.b.tasks.some(t=>t.taskId===s.taskId&&t.l2&&!t.adoption))return primary
  for(const slot of extras(m)){
    const next={...s,instanceSessionId:slot.sessionId}
    const reasons=check(ctx,next,profiles)
    if(!reasons.length)return {slot:next,busy:[]}
    // Include every occupied slot so an unknown attempt on a secondary
    // session cannot be mistaken for ordinary capacity pressure.
    busy.push(...reasons)
  }
  return primary
}
module.exports={extras,physical,eligible,choose}
