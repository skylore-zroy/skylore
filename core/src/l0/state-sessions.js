'use strict'
// Session selection is metadata only. Native threads are touched by the
// existing adapter on an authorised turn, never by list, preview or commit.
const fs=require('node:fs')
const core=require('../core'),codex=require('../codex')
const {fields,secret}=require('./state-files')
const {id,digest,need,one,binding,event,get}=require('../v2/common')
const isFixture=x=>x.kind==='fixture'
function offered(profiles,fixture){
  need(Array.isArray(profiles),'UNAVAILABLE')
  return profiles.filter(x=>isFixture(x)===fixture&&x.available!==false&&x.exe!=='')
}
function defaultProvider(profiles,fixture){
  const list=offered(profiles,fixture)
  const provider=fixture?list[0]:profiles.find(x=>x.id==='codex'&&x.kind==='codex')
  need(provider,'UNAVAILABLE')
  return provider
}
function capabilities(x){
  const native=x.kind==='codex'&&x.id==='codex'
  return {providerId:x.id,name:x.name||x.id,customModel:native,canInherit:native,
    models:[...new Set([x.model,...(x.models||[])].filter(m=>typeof m==='string'&&m&&!secret.test(m)))]}
}
function resolve(profiles,fixture,providerId,requested){
  const provider=offered(profiles,fixture).find(x=>x.id===providerId)
  need(provider,'UNSUPPORTED_CAPABILITY')
  const model=requested===undefined?provider.model??'':requested
  need(typeof model==='string'&&(requested===undefined||!!requested)&&!secret.test(model)&&(!model||
    (capabilities(provider).customModel?codex.valid(model):model===provider.model)),'UNSUPPORTED_CAPABILITY')
  return {provider,model}
}
function initialize(p,m,provider){
  if(!m.currentSessionId){
    const room=core.boundRoom(p,m)
    need(room,'BINDING_CHANGED')
    m.mailboxId=id()
    m.currentSessionId=room.id
    m.routeRev=1
    m.sessions=[{sessionId:room.id,roomId:room.id,providerId:m.provider,model:m.codexModel||provider?.model||'',
      contextMode:'resume',createdAt:room.createdAt}]
    m.bindingHistory=[]
  }
  // Keep automatically-created mailbox bookmarks selectable without
  // changing the logical route of the running task.
  for(const r of p.rooms){
    if(r.privateTo!==m.id||r.readOnly||!r.codexThread||m.sessions.some(s=>s.roomId===r.id))continue
    m.sessions.push({sessionId:r.id,roomId:r.id,providerId:'codex',model:r.codexThread.model||'',
      contextMode:'resume',createdAt:r.createdAt})
  }
}
function pin(p,m){
  if(!p?.l0||!m?.boundRoomId)return {}
  return {sessionId:m.currentSessionId||m.boundRoomId,routeRev:m.routeRev||1}
}
function current(m){return one(m.sessions,'sessionId',m.currentSessionId)}
function roomFor(p,m,s){
  const room=one(p.rooms,'id',s.roomId)
  need(room.privateTo===m.id&&!room.readOnly,'BINDING_CHANGED')
  return room
}
// Permissions belong to the member and connection. Never recover an older,
// more permissive setting from the history of an individual conversation.
function accessFor(m,providerId){
  return m.provider===providerId?m.access:m.providerAccess?.find(row=>row.providerId===providerId)?.access
}
function setRoute(m,s,rev){
  const access=accessFor(m,s.providerId)
  if(access)m.access=access
  else delete m.access
  m.provider=s.providerId
  m.codexModel=s.providerId==='codex'?s.model:''
  m.boundRoomId=s.roomId
  m.currentSessionId=s.sessionId
  m.routeRev=rev
}
// Never write a historical view back as the project's default. Share the
// original room objects so stream results and native saves keep their owner.
function routed(p,roster){
  if(!p?.l0||!Array.isArray(roster))return p
  const byId=new Map(roster.map(r=>[r.id,r]))
  const members=p.members.map(m=>{
    const point=byId.get(m.id)
    if(!point?.sessionId||point.sessionId===pin(p,m).sessionId&&point.routeRev===(m.routeRev||1))return m
    const target=one(m.sessions,'sessionId',point.sessionId)
    roomFor(p,m,target)
    const copy={...m}
    setRoute(copy,target,point.routeRev)
    return copy
  })
  return members.every((m,i)=>m===p.members[i])?p:{...p,members}
}
function sources(p,b,m){
  const entries=b.memories.filter(n=>!n.revoked&&!n.taskId&&
    (n.layer==='project'&&!n.memberId||n.layer==='member'&&n.memberId===m.id))
  for(const [id,text] of [['project-v1',p.memory],['member-v1',m.memory]])
    if(text)entries.push({id,text,revision:digest(text)})
  if(p.l2){
    const knowledge=require('../l2/knowledge')
    entries.push(...knowledge.members(b,m.id).map(knowledge.asNote))
  }
  return entries.filter(x=>!secret.test(x.text))
}
function selected(entries,refs){
  need(Array.isArray(refs)&&refs.length&&refs.length<=8,'INVALID_REFERENCES')
  need(new Set(refs.map(x=>x?.entryId)).size===refs.length,'INVALID_REFERENCES')
  const rows=refs.map(ref=>{
    fields(ref,['entryId','revision'])
    const match=entries.find(n=>n.id===ref.entryId&&n.revision===ref.revision)
    need(match,'MEMORY_CHANGED')
    return {id:match.id,revision:match.revision,text:match.text}
  })
  need(JSON.stringify(rows).length<=12000,'CONTEXT_TOO_LARGE')
  return rows
}
function notes(p,b,m,taskId){
  if(!p.l0||!m.currentSessionId)return null
  const s=current(m)
  if(s.contextMode==='resume')return null
  const allowed=sources(p,b,m)
  const rows=[]
  for(const ref of s.references||[]){
    const found=allowed.find(n=>n.id===ref.entryId&&n.revision===ref.revision)
    if(found)rows.push({id:found.id,revision:found.revision,text:found.text})
  }
  if(taskId)for(const n of b.memories){
    if(n.taskId===taskId&&!n.revoked&&(!n.memberId||n.memberId===m.id)&&!secret.test(n.text))
      rows.push({id:n.id,revision:n.revision,text:n.text})
  }
  return rows
}
function nativeProof(p,m,a,x){
  if(!p.l0||m.provider!=='codex'||!['turn','end'].includes(x.kind))return
  const room=core.boundRoom(p,m)
  need(x.threadId&&x.threadId===room?.codexThread?.id&&typeof x.turnId==='string'&&x.turnId.trim(),'BINDING_CHANGED')
  const proof={threadId:x.threadId,turnId:x.turnId,attemptId:a.attemptId}
  const previous=room.l0Native
  const complete=x.kind==='end'&&x.completed===true&&previous?.attemptId===a.attemptId&&
    previous.threadId===x.threadId&&previous.turnId===x.turnId
  room.l0Native={...proof,complete}
}
function boundary(b,room){
  const proof=room.l0Native
  if(!proof?.complete||proof.threadId!==room.codexThread?.id)return
  const a=b.attempts.find(x=>x.attemptId===proof.attemptId)
  if(!a||a.status!=='succeeded'||a.deliveryState!=='acknowledged'||a.memberId!==room.privateTo||
    a.sessionId!==room.id||a.providerId!=='codex')return
  return digest(proof)
}
function nativeSource(p,m){
  if(!p.l0||!m.currentSessionId||m.provider!=='codex')return
  return pendingSource(p,m,current(m))
}
function pendingSource(p,m,session){
  if(!session.inherit||roomFor(p,m,session).codexThread)return
  const source=one(m.sessions,'sessionId',session.sourceSessionId)
  const room=roomFor(p,m,source)
  need(room.codexThread?.id===session.inherit.id&&source.providerId===session.providerId&&
    room.codexThread.cwd===session.inherit.cwd&&digest(room.l0Native||null)===session.throughTurnId,'BINDING_CHANGED')
  return session.inherit
}
function validateNative(p,m,room){
  if(!room.codexThread)return
  const thread=room.codexThread
  need(require('../native').validId(thread.id)&&fs.realpathSync(thread.cwd)===fs.realpathSync(p.root),'WORKSPACE_CHANGED')
  const owner=core.nativeOwner({projects:[p]},thread.id)
  need(!owner||owner.room===room&&owner.mid===m.id,'THREAD_BUSY')
}
function pinned(b,m){
  const out=[]
  for(const s of b.steps){
    if(s.ownerId!==m.id||!['starting','running','pausing','reconciling'].includes(s.state))continue
    const a=one(b.attempts,'attemptId',s.activeAttemptId)
    const r=one(b.tasks,'taskId',s.taskId).roster.find(x=>x.id===m.id)
    const sessionId=a.sessionId||r?.sessionId,routeRev=a.routeRev||r?.routeRev
    need(sessionId&&routeRev,'RECONCILE_REQUIRED')
    out.push({taskId:s.taskId,stepId:s.stepId,attemptId:a.attemptId,sessionId,routeRev})
  }
  return out
}
function operation({p,b,db},{op,payload:x,commandId,profiles,fixture}){
  const list=op==='sessions.list',commit=op==='sessions.commit'
  const keys=list?['memberId']:['memberId','choice','expectedRouteRev','bindingRev']
  if(commit)keys.push('previewHash')
  fields(x,keys)
  const m=get(p,x.memberId)
  initialize(p,m,profiles.find(x=>x.id===m.provider))
  const active=current(m),room=roomFor(p,m,active)
  need(room.id===m.boundRoomId&&active.providerId===m.provider,'BINDING_CHANGED')
  const base={memberId:m.id,currentSessionId:m.currentSessionId,routeRev:m.routeRev,bindingRev:binding(p,m)}
  const previous=m.bindingHistory.at(-1)?.priorSessionId
  const available=sources(p,b,m)
  if(list){
    const sessions=m.sessions.map(s=>{
      const r=roomFor(p,m,s),throughTurnId=boundary(b,r)
      const {sessionId,providerId,model,contextMode,createdAt}=s
      return {sessionId,name:r.name,providerId,...(model?{model}:{}),contextMode,createdAt,...(s.instanceOf?{instanceOf:s.instanceOf,instanceNumber:s.instanceNumber}:{}),current:s===active,...(throughTurnId?{throughTurnId}:{})}
    })
    return {...base,...(previous?{previousSessionId:previous}:{}),sessions,sessionIds:sessions.map(s=>s.sessionId),
      references:available.map(n=>({entryId:n.id,revision:n.revision,title:n.text.slice(0,80)})),
      providers:offered(profiles,fixture).map(capabilities)}
  }
  need(x.expectedRouteRev===base.routeRev,'STALE_REVISION')
  need(x.bindingRev===base.bindingRev,'BINDING_CHANGED')
  const c=x.choice,create=c?.action==='create'
  const warnings=[],pinnedAttempts=pinned(b,m)
  if(pinnedAttempts.length)warnings.push('ATTEMPTS_PINNED')
  let target,refs=[],provider
  if(create){
    const contextMode=c.contextMode??'fresh'
    need(['fresh','handoff','inherit'].includes(contextMode),'UNSUPPORTED_CAPABILITY')
    const extra=contextMode==='handoff'?['references']:contextMode==='inherit'?['sourceSessionId','throughTurnId']:[]
    fields(c,['action','contextMode','providerId','model',...extra])
    const providerId=c.providerId??m.provider
    const selectedProvider=resolve(profiles,fixture,providerId,c.model)
    provider=selectedProvider.provider
    target={providerId,model:selectedProvider.model,contextMode}
    if(contextMode==='handoff'){
      refs=selected(available,c.references)
      target.references=refs.map(n=>({entryId:n.id,revision:n.revision}))
      warnings.push('SELECTED_MEMORY_ONLY')
    }
    if(contextMode==='inherit'){
      need(capabilities(provider).canInherit&&providerId===active.providerId&&
        c.sourceSessionId===active.sessionId,'UNSUPPORTED_CAPABILITY')
      need(c.throughTurnId&&boundary(b,room)===c.throughTurnId,'INCOMPLETE_HISTORY')
      need(!pinnedAttempts.some(a=>a.sessionId===active.sessionId),'BUSY')
      validateNative(p,m,room)
      target.sourceSessionId=active.sessionId
      target.throughTurnId=c.throughTurnId
      target.inherit={id:room.codexThread.id,cwd:room.codexThread.cwd,through:room.l0Native.turnId}
      warnings.push('FORK_ON_FIRST_TURN')
    }else{
      warnings.push('NATIVE_HISTORY_NOT_TRANSFERRED')
      if(contextMode==='fresh')warnings.push('FRESH_CONTEXT')
    }
  }else{
    fields(c,['action','sessionId'])
    need(c.action==='select'||c.action==='switchBack','INVALID_INPUT')
    if(c.action==='switchBack')need(previous&&(!c.sessionId||previous===c.sessionId),'INVALID_INPUT')
    target=one(m.sessions,'sessionId',c.action==='switchBack'?previous:c.sessionId)
    need(!target.instanceOf,'INSTANCE_ONLY')
    need(target!==active,'ALREADY_SELECTED')
    provider=resolve(profiles,fixture,target.providerId,target.model||undefined).provider
    const saved=roomFor(p,m,target)
    validateNative(p,m,saved)
    if(pendingSource(p,m,target))warnings.push('FORK_ON_FIRST_TURN')
    else if(!saved.codexThread)warnings.push('LOCAL_HISTORY_ONLY')
  }
  if(target.providerId!==active.providerId)warnings.push('PROVIDER_CHANGED','TOOL_STATE_NOT_TRANSFERRED','ACCESS_RECHECK_REQUIRED')
  const access=core.memberAccess(p,{provider:target.providerId,access:accessFor(m,target.providerId)})
  const previewHash=digest([p.id,base,c,target,provider,access,refs,pinnedAttempts,warnings,
    create?null:roomFor(p,m,target).codexThread?.id])
  if(!commit)return {...base,previewHash,pinnedAttempts,warnings,contextMode:target.contextMode}
  need(x.previewHash===previewHash,'STALE_PREVIEW')
  if(create){
    const room=core.addRoom(p,'',m.id)
    target.sessionId=room.id;target.roomId=room.id;target.createdAt=room.createdAt
    m.sessions.push(target)
  }
  if(m.provider!==target.providerId){
    m.providerAccess=(m.providerAccess||[]).filter(x=>x.providerId!==m.provider)
    if(m.access)m.providerAccess.push({providerId:m.provider,access:m.access})
  }
  setRoute(m,target,base.routeRev+1)
  core.bindRoom(p,m.id,target.roomId,'',db)
  const result={memberId:m.id,priorSessionId:active.sessionId,...pin(p,m),bindingRev:binding(p,m),
    pinnedAttempts,warnings,contextMode:target.contextMode}
  m.bindingHistory.push({commandId,at:Date.now(),action:c.action,previewHash,...result})
  event(b,'session.changed',{memberId:m.id,sessionId:m.currentSessionId,routeRev:m.routeRev})
  return result
}
module.exports={initialize,defaultProvider,resolve,pin,routed,notes,nativeProof,nativeSource,operation}
