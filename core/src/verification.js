'use strict'
// Only the editor host holds the SSH challenge. Never take a URL from the webview.
const {randomUUID}=require('node:crypto')
const challenge=/(?:^|[\s"'`(<])(https:\/\/login\.tailscale\.com\/a\/[a-zA-Z0-9_-]{8,128})(?=$|[\s"'`)>])/u
function extract(text){return typeof text==='string'?challenge.exec(text)?.[1]:undefined}
function redact(text){return text.replace(/https:\/\/login\.tailscale\.com\/a\/[a-zA-Z0-9_-]+/g,'[Tailscale 验证链接已隐藏]')}
// SSH may wait for the user before the command completes. Only emit whole lines
// while it runs. Never buffer a terminal transcript or pass it to the webview.
function watchSSH(show){
 const tails=new Map()
 return (method,p)=>{
   const item=p.item
   if(method==='item/commandExecution/outputDelta'&&tails.has(p.itemId)){
     const data=tails.get(p.itemId)+(p.delta||'')
     const end=Math.max(data.lastIndexOf('\n'),data.lastIndexOf('\r'))
     const url=extract(data.slice(0,end+1))
     tails.set(p.itemId,data.slice(end+1).slice(-512))
     if(url)show(url)
     return
   }
   if(item?.type!=='commandExecution'||!item.id)return
   const ssh=/(?:^|[\s'"/])ssh(?:\s|$)/.test(item.command||'')
   if(method==='item/started'&&ssh)tails.set(item.id,'')
   if(method==='item/completed'&&(ssh||tails.has(item.id))){
     const url=extract(item.aggregatedOutput)||extract(tails.get(item.id))
     tails.delete(item.id)
     if(url)show(url)
   }
 }
}
function verifier(refresh){
 const live=new Map(),used=new Map()
 function clear(room){
   clearTimeout(live.get(room)?.timer)
   live.delete(room)
 }
 function show(room,turn,url){
   if(!turn||!url||extract(url)!==url||live.get(room)?.url===url)return
   clear(room)
   const timer=setTimeout(()=>{clear(room);refresh()},300000)
   timer.unref?.()
   live.set(room,{id:randomUUID(),turn,url,timer})
   refresh()
 }
 function current(room){
   if(!room||room.privateTo)return
   const user=room.messages.findLast(row=>row.from==='user'&&row.mode!=='steer')
   if(!user)return
   const item=live.get(room.id)
   if(item&&item.turn===user.turn)return item
   // The user may already have pasted a URL in a fenced command. No shell needed.
   const url=extract(user.text)
   if(url&&used.get(room.id)!==user.id)return {id:user.id,url,pasted:true}
 }
 function cards(project){
   return project.rooms.flatMap(room=>{
     const item=current(room)
     return item?[{room:room.id,id:item.id,pasted:!!item.pasted}]:[]
   })
 }
 async function open(room,id,launch){
   const item=current(room)
   if(!item||item.id!==id||item.opening)return false
   const user=room.messages.findLast(row=>row.from==='user'&&row.mode!=='steer')
   used.set(room.id,user.id)
   item.opening=true
   let ok=false
   try{ok=await launch(item.url)}catch{}finally{
     item.opening=false
     if(!ok&&used.get(room.id)===user.id)used.delete(room.id)
     if(ok&&live.get(room.id)===item)clear(room.id)
   }
   return !!ok
 }
 return {show,cards,open,clear,dispose(){for(const room of live.keys())clear(room);used.clear()}}
}
module.exports={extract,redact,watchSSH,verifier}
