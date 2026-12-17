'use strict'
// Only user settings determine permissions. Positions and task stages never enter this lookup.
function memberAccess(p,m){
 return m.access||(m.provider==='codex'?p.codexAccess:'')||'native'
}
function accessModesFor(kind){
 if(kind==='codex')return ['native','onRequest','autoReview','full','readOnly']
 if(['claude','dsh','kimiLocal','acp'].includes(kind))return ['native','full']
 return ['native']
}
const EVERYONE='@all'
const broadcastNames=['所有人','全员','全体成员','all']
function toggleRecipient(ids,id){
 if(ids.includes(id))return ids.filter(v=>v!==id)
 return id===EVERYONE||ids.includes(EVERYONE)?[id]:[...ids,id]
}
// One resolver for the composer preview and the extension host.
function projectLead(p){
 return p.members.find(m=>m.id===p.leaderId)||
   p.members.find(m=>m.template==='agent'||['project-lead','代理人'].includes(m.name))||
   p.members.find(m=>/^(总)?指挥/.test(m.name))||
   p.members.find(m=>/^(总)?指挥/.test(m.role))||
   p.members[0]
}
// Explicit task seats take precedence over project seats and member descriptions.
function teamPosition(p,m,assignment){
 const roles=assignment?.agentId&&assignment.reviewerId?assignment:null
 if(m.id===(roles?roles.agentId:projectLead(p)?.id))return 'agent'
 if(m.id===(roles?roles.reviewerId:p.reviewerId))return 'review'
 if(m.id===(roles?roles.plannerId:p.plannerId))return 'planner'
 return /顾问|咨询师|咨询专家|\b(?:advis[oe]r|consultant)\b/i.test(m.name+' '+m.role)?'advisor':'worker'
}
function roleAliases(p){
 if(!p.leaderId||!p.reviewerId)return []
 return [['project-lead',p.leaderId],['代理人',p.leaderId],['delivery-lead',p.plannerId],['策划',p.plannerId],
   ['审核',p.reviewerId],['review-lead',p.reviewerId],['project-lead 审核子 Agent',p.reviewerId]]
   .filter(([name,id])=>id&&p.members.some(m=>m.id===id)&&!p.members.some(m=>m.name===name))
}
function groupMentions(p,text,ranges){
 const candidates=p.members.map(({id,name})=>({id,name}))
 for(const name of broadcastNames)if(!candidates.some(x=>x.name===name))candidates.push({id:EVERYONE,name})
 if(projectLead(p)&&!candidates.some(x=>x.name==='代理人'))candidates.push({id:projectLead(p).id,name:'代理人'})
 if(projectLead(p)&&!candidates.some(m=>m.name==='指挥'))candidates.push({name:'指挥',id:projectLead(p).id})
 for(const [name,id] of roleAliases(p))candidates.push({name,id})
 candidates.sort((a,b)=>b.name.length-a.name.length)
 const ids=[]
 const plain=text.replace(/\x60\x60\x60[\s\S]*?(?:\x60\x60\x60|$)|\x60[^\n\x60]*\x60/g,code=>' '.repeat(code.length))
 for(const hit of plain.matchAll(/(?<![a-zA-Z0-9._%+\/-])[＠@]/gu)){
   const rest=plain.slice(hit.index+hit[0].length)
   const match=candidates.find(m=>rest.startsWith(m.name)&&!/^[\p{L}\p{N}_-]/u.test(rest.slice(m.name.length)))
   if(match){
     if(!ids.includes(match.id))ids.push(match.id)
     ranges?.push({start:hit.index,end:hit.index+1+match.name.length})
   }
   else if(!plain.slice(0,hit.index).trim()||ids.length||/^[\p{L}\p{N}_-]/u.test(rest))return {ids,unknown:true}
 }
 return {ids,unknown:false}
}
function retryBody(p,text){
 const ranges=[]
 groupMentions(p,text,ranges)
 for(const {start,end} of ranges.reverse())text=text.slice(0,start)+text.slice(end)
 return text.trim()
}
// This prefix routes a task directly to the lead without changing its permissions.
const leadPrefix=/^(?:\/授权(?=[\s:：]|$)|(?:我(?:现在)?|本次|本轮)?授权(?:给)?(?:你|代理人|project-lead))[，,。:：\s]*/iu
function asksLead(p,text){return leadPrefix.test(retryBody(p,text))}
function leadInstruction(p,text){return retryBody(p,text).replace(leadPrefix,'').trim()}
function lastActivity(r){return r.messages.at(-1)?.at||r.createdAt||0}
function recentRooms(p){
 return p.rooms.slice().reverse().sort((a,b)=>lastActivity(b)-lastActivity(a))
}
function copyableRooms(p,provider,model=''){
 const claimed=new Set(p.members.map(m=>m.boundRoomId))
 return recentRooms(p).filter(r=>{
   if(!r.privateTo||r.nativeUsedBy||claimed.has(r.id)||!r.messages.length)return false
   const owner=p.members.find(m=>m.id===r.privateTo)
   return (owner?.provider||r.formerProvider)===provider&&
     (provider!=='codex'||(owner?.codexModel||r.formerModel||'')===model)
 })
}
function latestDM(p,id){
 return recentRooms(p).find(r=>r.privateTo===id&&!r.readOnly)
}
function roomTitle(p,r){
 return r.name||r.messages.find(m=>m.from==='user')?.text.replace(/\s+/g,' ').trim().slice(0,32)||((r.formerName||p.members.find(m=>m.id===r.privateTo)?.name||'成员')+' 的记录')
}
// A trigger is tied to the caret, never to the last character of the whole draft.
function composerToken(text,cursor){
 const before=text.slice(0,cursor)
 const slash=before.match(/^\/([a-zA-Z\p{Script=Han}]*)$/u)
 if(slash&&cursor===text.length)return {kind:'actions',query:slash[1],start:0,end:cursor}
 const match=before.match(/[＠@]([^\s@＠，。！？、,;:()[\]{}`]{0,40})$/u)
 if(!match)return
 const prefix=before.slice(0,match.index)
 if(/[a-zA-Z0-9._%+/-]$/.test(prefix)||prefix.split('```').length%2===0||prefix.split('\n').at(-1).replace(/```/g,'').split('`').length%2===0)return
 return {kind:'people',query:match[1],start:match.index,end:cursor}
}
if(typeof module!=='undefined')module.exports={memberAccess,accessModesFor,EVERYONE,broadcastNames,toggleRecipient,retryBody,projectLead,teamPosition,groupMentions,asksLead,leadInstruction,lastActivity,recentRooms,latestDM,roomTitle,composerToken,copyableRooms}
