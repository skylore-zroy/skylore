'use strict'
const {randomUUID:id,createHash}=require('node:crypto')
const core=require('../core'),appearance=require('../appearance')
const now=()=>new Date().toISOString()
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?
  Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v
const digest=v=>createHash('sha256').update(typeof v==='string'?v:JSON.stringify(canonical(v))).digest('hex')
const fail=(code,message=code)=>{throw Object.assign(Error(message),{code})}
const need=(ok,...args)=>{if(!ok)fail(...args)}
const str=(s,max=16000)=>{need(typeof s==='string'&&s.trim()&&s.length<=max&&!s.includes('\0'),'INVALID_INPUT');return s}
const one=(xs,key,value)=>xs.find(x=>x[key]===value)||fail('NOT_FOUND')
const get=(p,mid)=>one(p.members,'id',mid)
const position=(p,m)=>core.teamPosition(p,m)
function binding(p,m){
  const room=p.rooms.find(r=>r.id===m.boundRoomId)
  const physical=room?.codexThread?.id
  const thread=physical&&room.v2Route?.current===physical?room.v2Route.origin:physical
  // First creation on the already authorised empty binding is not a rebind.
  const target=thread&&thread!==room.v2InitialThreadId?thread:null
  return digest([m.id,m.provider,m.boundRoomId,target,m.codexModel,m.role,m.rules,core.memberAccess(p,m),position(p,m),p.root])
}
function board(db,pid,create=true){
  const p=one(db.projects,'id',pid)
  let b=db.boards.find(x=>x.projectId===pid)
  if(!b){
    b={projectId:pid,rev:0,scopeRev:1,commands:[],drafts:[],selections:[],inbox:[],tasks:[],steps:[],
      attempts:[],events:[],messages:[],memories:[],evidence:[],receipts:[],grants:[],usage:[],charges:[],samples:[],access:null}
    if(create)db.boards.push(b)
  }
  return {p,b,db}
}
function event(b,kind,info={}){
  const e={kind,eventId:id(),at:now(),cursor:'v2-'+(++b.rev),...info}
  b.events.push(e)
  if(b.events.length>500)b.events.shift()
  return e
}
const sources=new WeakMap()
function setSources(p,profiles){sources.set(p,profiles)}
function connectionFor(p,m){return sources.get(p)?.find(x=>x.id===m.provider)}
function configuredModel(p,m){return m.codexModel||connectionFor(p,m)?.model||null}
function identity(p,mid){
  if(mid==='user')return {name:'用户',position:'user'}
  const m=get(p,mid)
  const kind=connectionFor(p,m)?.kind||'unknown'
  // Resolve defaults and collisions in exactly the same roster order as publicView.
  const alias=one(appearance.views(p.members),'id',mid).alias
  return {name:m.name,alias,role:m.role,position:position(p,m),provider:m.provider,
    providerKind:kind,providerIconKey:kind,model:configuredModel(p,m)}
}
function message(p,b,mid,text,info={}){
  const m={messageId:id(),senderId:mid,identityAtSend:identity(p,mid),recipientIds:[],channel:'answer',
    text,createdAt:now(),sealed:true,...info}
  b.messages.push(m)
  event(b,'message.added',{messageId:m.messageId,taskId:m.taskId})
  return m
}
function evidence(b,taskId,stepId,attemptId,body,kind='result'){
  const e={evidenceId:id(),kind,taskId,stepId,attemptId,sha256:digest(body),body,at:now()}
  b.evidence.push(e)
  return e
}
module.exports={setSources,configuredModel,id,now,digest,fail,need,str,one,get,position,binding,board,event,message,identity,evidence}
