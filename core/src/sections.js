'use strict'
// Only organize new native chats. Project membership, cwd, sidebar order and existing bindings stay untouched.
const {validId}=require('./native')
const core=require('./core')
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto')
const local=require('./native')
const pinnedId='01984de2-8f74-7c91-a3b2-5c5e937cf318'
const active=new Map()
const same=(a,b)=>typeof a==='string'&&a.normalize('NFC')===b.normalize('NFC')
function checked(section,name){
 if(!validId(section?.id)||section.id===pinnedId||!same(section.name,name)||/^pinned$/i.test(section.name))throw Error('Codex 分区名称冲突')
 return {id:section.id,name:section.name}
}
async function lookup(request,name){
 const matches=new Map(),seen=new Set()
 let cursor
 do{
   if(seen.has(cursor)||seen.size>=100)throw Error('Codex 分区列表不完整')
   seen.add(cursor)
   const page=await request('threadSection/list',{limit:100,...(cursor?{cursor}:{})})
   if(!Array.isArray(page?.data))throw Error('无法读取 Codex 分区')
   for(const s of page.data)if(same(s.name,name))matches.set(s.id,s)
   cursor=page.nextCursor
 }while(cursor)
 if(matches.size>1)throw Error('Codex 中有多个同名分区，请先区分名称')
 return matches.size?checked(matches.values().next().value,name):null
}
function ensure(request,name,dir){
 if(!name?.trim()||/^pinned$/i.test(name))throw Error('请使用自定义分区名')
 const key=(dir||'')+'\0'+name.normalize('NFC')
 if(active.has(key))return active.get(key)
 const work=(async()=>{
   const found=await lookup(request,name)
   if(found)return found
   // Other VS Code windows may be creating the same section.
   const lock=dir&&path.join(dir,'section-'+crypto.createHash('sha256').update(key).digest('hex')+'.lock')
   let fd
   if(lock){
     try{fd=fs.openSync(lock,'wx',0o600)}
     catch(e){
       if(e.code!=='EEXIST')throw e
       for(let i=0;i<30&&fs.existsSync(lock);i++)await new Promise(r=>setTimeout(r,50))
       const concurrent=await lookup(request,name)
       if(concurrent)return concurrent
       throw Error('分区创建中，请稍后重试')
     }
   }
   try{
     if(lock){const other=await lookup(request,name);if(other)return other}
     const {section}=await request('threadSection/create',{name})
     return checked(section,name)
   }finally{
     if(fd!==undefined){fs.closeSync(fd);fs.rmSync(lock,{force:true})}
   }
 })().finally(()=>active.delete(key))
 active.set(key,work)
 return work
}
async function place(request,threadId,section){
 if(!validId(threadId))throw Error('无效的对话')
 checked(section,section.name)
 await request('thread/section/move',{threadId,sectionId:section.id})
 const {thread}=await request('thread/read',{threadId,includeTurns:false})
 if(thread?.id!==threadId||thread.section?.id!==section.id)throw Error('Codex 尚未确认分区')
 return section
}
// Failed placements never create another chat or submit a model turn.
async function retry(exe,id,name,dir,options={}){
 return local.withServer(exe,AbortSignal.timeout(12000),async({request})=>{
   const {thread}=await request('thread/read',{threadId:id,includeTurns:false})
   if(thread?.id!==id)throw Error('找不到该对话')
   if(thread.section)return checked(thread.section,name)
   return place(request,id,await ensure(request,name,dir))
 },options)
}
async function createEmpty(exe,{store,pid,mid,rid,cwd,model,title,project,access},options={}){
 const signal=AbortSignal.timeout(15000)
 return local.withServer(exe,signal,async({request})=>{
   const section=await ensure(request,project,store.dir)
   let saved
   const save=thread=>{
     saved=store.change(db=>{
       const p=core.required(db.projects,pid,'项目')
       const m=core.required(p.members,mid,'成员')
       const r=core.required(p.rooms,rid,'绑定记录')
       core.assert(p.name===project&&r.privateTo===mid&&!r.codexThread&&m.boundRoomId===rid,'绑定已更改')
       core.assert(core.memberAccess(p,m)===access,'成员权限已更改')
       return core.saveNative(db,p,r,m,thread)
     })
   }
   await local.openThread(request,{signal,cwd,model,title,section,sectionName:project,access,save})
   return saved
 },{...options,cwd,model})
}
module.exports={lookup,ensure,place,retry,createEmpty}
