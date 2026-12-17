'use strict'
// One projection per open project. Files are for people and other clients.
// Only the project worker commits deliveries. No second process or poller.
const fs=require('node:fs'), path=require('node:path')
const {board,one,digest,need,str}=require('../v2/common')
const {codeOf,privateDir}=require('../l0/local')
const {secret}=require('../l0/state-files')
const {route}=require('../l0/host-recovery')
const dispatch=require('./dispatch')
function create({root,projectId,store,host,trusted,changed}){
  const dir=path.join(root,'.skylore','agents')
  const snapshot=()=>board(store.load(),projectId,false)
  const watchers=new Map()
  let timer,closing=false,last,fault
  function directory(){
    need(trusted(projectId)&&privateDir(dir)===dir,'PROJECT_CHANGED')
    return dir
  }
  function sync(requested){
    const ctx=snapshot()
    if(!ctx.p.l2)return {enabled:false}
    const workspace=require('./workspace'),mail=require('./file-mail')
    directory()
    workspace.sync(dir,ctx)
    mail.sync(dir,ctx)
    const linked=new Map((ctx.b.l2Mail?.messages||[]).filter(m=>m.fileKey).map(m=>[m.fileKey,m]))
    const receipts=new Map((ctx.b.l2Mail?.deliveries||[]).filter(d=>d.status==='completed').map(d=>[d.messageId,d]))
    for(const m of linked.values()){
      const done=receipts.get(m.messageId)
      if(done&&m.fileName)mail.consume(dir,ctx,{to:done.recipientId,file:m.fileName,key:m.fileKey},
        {messageId:m.messageId,at:done.updatedAt})
    }
    if(closing)return
    for(const m of ctx.p.members){
      if(watchers.has(m.id))continue
      const folder=path.join(dir,m.id,'mailbox')
      need(path.dirname(path.dirname(folder))===dir&&privateDir(folder,false)===folder,'UNSAFE_DIRECTORY')
      try{
        const w=fs.watch(folder,{persistent:false},(_,name)=>{
          if(!name||name.endsWith('.unread')||name.endsWith('.md'))schedule(true)
        })
        w.on('error',()=>{w.close();watchers.delete(m.id);fault='MAILBOX_WATCH_FAILED'})
        watchers.set(m.id,w)
      }catch{fault='MAILBOX_WATCH_FAILED'}
    }
    const available=t=>dispatch.active(t)&&!t.paused&&t.briefId&&t.executor===host.scheduler.hostId&&
      t.l0Grant?.workerEpoch===ctx.b.l0Worker.workerEpoch
    const tasks=ctx.b.tasks.filter(available)
    if(requested)need(tasks.some(t=>t.taskId===requested),'NO_ACTIVE_PLAN')
    const result={enabled:true,received:[],waiting:0}
    if(!tasks.length)return result
    for(const row of mail.receive(dir,ctx)){
      const prev=linked.get(row.key)
      if(prev)continue
      // Unscoped letters stay on disk until an explicit sync names a task.
      const task=tasks.find(t=>(!requested||t.taskId===requested)&&
        (row.taskId?[t.taskId,t.displayNo].includes(row.taskId):requested===t.taskId))
      if(!task||secret.test(row.text)||row.text.length>12000||!task.roster.some(r=>r.id===row.to)||
        row.from!=='user'&&!task.roster.some(r=>r.id===row.from)){result.waiting++;continue}
      const id=store.change(db=>{
        const base=board(db,projectId,false),t=one(base.b.tasks,'taskId',task.taskId)
        need(available(t)&&t.planRev===task.planRev,'STALE_REVISION')
        const target=route(base,t.taskId)
        const step=dispatch.send(target,t,{key:'file/'+row.key,from:row.from,to:row.to,
          type:'consult',text:str(row.text,12000)})
        const msg=one(base.b.l2Mail.messages,'messageId',step.l2Mail.id)
        Object.assign(msg,{fileKey:row.key,fileName:row.file})
        step.l2Mail.file=true
        return msg.messageId
      })
      result.received.push(id)
    }
    if(result.received.length){host.scheduler.kick();changed()}
    return result
  }
  function update(force=false){
    if(closing)return
    try{
      if(!force){
        const {p,b}=snapshot()
        if(!p.l2)return
        // Ignore token stream appends, status queries and duplicate receipts.
        const key=digest([p.members.map(m=>[m.id,m.name,m.role,m.currentSessionId]),
          b.tasks.map(t=>[t.taskId,t.planRev,t.phase,t.paused,t.rulings?.length]),
          b.steps.map(s=>[s.stepId,s.ownerId,s.stepRev,s.state]),b.l2Mail?.messages.length,b.memories.length,
          (b.l2Knowledge||[]).map(n=>[n.id,n.revision,n.status])])
        if(key===last)return
        last=key
      }
      fault=undefined
      sync()
    }catch(e){last=null;fault=codeOf(e)}
  }
  function schedule(force=false){
    if(closing)return
    if(force)last=null
    if(timer)return
    timer=setTimeout(()=>{timer=null;update()},65)
    timer.unref?.()
  }
  function close(){
    closing=true
    clearTimeout(timer)
    for(const w of watchers.values())w.close()
    try{sync()}catch(e){fault=codeOf(e)}
  }
  return {sync,schedule,update,close,get fault(){return fault}}
}
module.exports={create}
