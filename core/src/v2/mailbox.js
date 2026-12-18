'use strict'
// Durable unread markers live in the same checksummed transaction as steps,
// deliveries and receipts. A step is the envelope, never copy its prompt or tools.
const core=require('../core')
const {binding,need,event,now,id,digest}=require('./common')
const busy=code=>code==='CODEX_WRITER_BUSY'||code==='CODEX_THREAD_ACTIVE'
function unsent(a){
  return !!a&&busy(a.reason)&&!a.dispatchAt&&!a.startEvidence&&a.deliveryState==='not_sent'&&
    a.status==='abandoned'&&a.reconciliation?.outcome==='not_sent'&&a.reconciliation.terminated&&a.reconciliation.effects==='none'
}
function mayFork(b,s,link){
  if(!link||!s.retryOf)return false
  const prev=b.attempts.find(a=>a.attemptId===s.retryOf)
  return unsent(prev)&&prev.reason==='CODEX_WRITER_BUSY'&&prev.stepId===s.stepId&&
    prev.taskId===s.taskId&&(!prev.memberId||prev.memberId===s.ownerId)&&(!s.instanceSessionId||prev.sessionId===s.instanceSessionId)&&
    prev.bindingRev===s.bindingRev&&prev.planRev===s.planRev&&s.keys?.includes('thread:'+link.id)&&
    (!s.mailbox||s.mailbox.route===digest(link.id))
}
function defer(b,s,a,delay){
  need(unsent(a)&&s.activeAttemptId===a.attemptId,'RECONCILE_REQUIRED')
  const prior=s.mailbox,tries=(prior?.tries||0)+1
  const wait=delay??Math.min(300000,3000*2**Math.min(tries-1,7))
  const m=s.mailbox={id:prior?.id||id(),since:prior?.since||now(),tries,reason:a.reason,
    route:digest(s.keys.find(k=>k.startsWith('thread:')).slice(7)),
    retryAt:new Date(Date.now()+wait).toISOString()}
  s.retryOf=a.attemptId;s.activeAttemptId=null;s.proofRev=0
  event(b,'mailbox.waiting',{taskId:s.taskId,stepId:s.stepId,mailId:m.id,retryAt:m.retryAt})
}
function delivered(b,s,a){
  if(!s.mailbox)return
  a.mailId=s.mailbox.id
  event(b,'mailbox.sent',{taskId:s.taskId,stepId:s.stepId,mailId:a.mailId,attemptId:a.attemptId})
  delete s.mailbox
}
// Keep the logical room, its original binding revision and the old thread as
// a selectable bookmark. Only this verified automatic fork inherits the route.
function branch(ctx,s,a,m,parent,thread){
  const {p,b,db}=ctx,seat=require('./instances').physical(m,s),room=core.boundRoom(p,seat),old=room?.codexThread
  need(!a.dispatchAt&&old&&old.id===parent.id&&old.id===thread.forkedFromId&&old.cwd===thread.cwd&&
    thread.through&&!thread.skipped&&thread.id!==old.id&&!core.nativeOwner(db,thread.id)&&
    mayFork(b,s,old),'BINDING_CHANGED')
  const origin=room.v2Route?.current===old.id?room.v2Route.origin:old.id
  const bookmark=core.addRoom(p,Array.from(old.title||room.name||m.name).slice(0,20).join(''),m.id)
  bookmark.codexThread=old
  if(room.l0Native){bookmark.l0Native=room.l0Native;delete room.l0Native}
  if(p.l0&&Array.isArray(m.sessions))m.sessions.push({sessionId:bookmark.id,roomId:bookmark.id,providerId:'codex',model:old.model||'',contextMode:'resume',createdAt:bookmark.createdAt})
  delete room.codexThread
  core.saveNative(db,p,room,m,thread)
  room.v2Route={origin,current:thread.id}
  need(binding(p,m)===s.bindingRev,'BINDING_CHANGED')
  event(b,'mailbox.forked',{taskId:s.taskId,stepId:s.stepId,attemptId:a.attemptId,memberId:m.id})
}
// Local Codex can read large payloads in pieces. Keep the full immutable
// original outside the repository, with a short index on the wire.
function compact(dir,options,messages,job){
  if(options.prompt.length<=18000)return
  const raw=messages[1].content
  const packet=JSON.parse(raw)
  let indexed=false
  for(const [i,r] of (packet.records||[]).entries()){
    if(!r.tools?.length)continue
    r.toolIndex={count:r.tools.length,ref:'records['+i+'].tools'}
    delete r.tools
    indexed=true
  }
  if(!indexed&&options.prompt.length<=120000)return
  const fs=require('node:fs'),path=require('node:path')
  const root=path.join(dir,'mailbox')
  fs.mkdirSync(root,{recursive:true,mode:0o700})
  const file=path.join(root,id()+'.json')
  fs.writeFileSync(file,raw,{flag:'wx',mode:0o600})
  const {taskId,planRev,goal}=job.materials.required
  const index={file,sha256:digest(raw),bytes:Buffer.byteLength(raw)}
  const concise=JSON.stringify({...packet,mailbox:index})
  const body=concise.length<=118000?concise:JSON.stringify({taskId,planRev,stage:job.s.kind,
    goal:goal?.slice(0,1200),mailbox:index})
  options.prompt=messages[0].content+'\n\n'+body+
    '\n完整任务材料在本机 mailbox.file 指向的 UTF-8 JSON 文件中。验收条件、派工、工作结果以原文为准。含 toolIndex 时工具记录按需查阅，无需通读日志。仅有索引时先读取并分段核对必要材料。文件仅供本轮读取，无法读取时报告 blocked，不得猜测或确认通过。'
  return ()=>{try{fs.unlinkSync(file)}catch(e){if(e.code!=='ENOENT')console.warn('skylore mailbox cleanup',e.code)}}
}
module.exports={busy,unsent,mayFork,defer,delivered,branch,compact}
