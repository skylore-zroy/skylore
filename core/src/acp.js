'use strict'
const {limit,IncompleteReply,finishCode}=require('./completion')
// The local ACP process owns its tools. Resolve only the current session's requests.
function chatACP(child,cwd,prompt,signal,stream,onActivity,{access='native',approve}={}){
 return new Promise((resolve,reject)=>{
   let pending=0,session='',reply='',buffer='',closed=false
   const write=packet=>{if(child.stdin.writable)child.stdin.write(JSON.stringify({jsonrpc:'2.0',...packet})+'\n')}
   const ask=(id,method,params)=>{pending=id;write({id,method,params})}
   const kill=mode=>{
     if(child.pid&&child.exitCode===null&&child.signalCode===null){
       try{if(process.platform==='win32')child.kill(mode);else process.kill(-child.pid,mode)}catch{}
     }
   }
   function finish(error){
     if(closed)return
     closed=true
     signal.removeEventListener('abort',abort)
     if(child.stdin.writable)child.stdin.end()
     kill('SIGTERM')
     const timer=setTimeout(()=>kill('SIGKILL'),1400)
     timer.unref()
     child.once('close',()=>clearTimeout(timer))
     if(error)reject(error instanceof Error?error:Error(error))
     else if(!reply.trim())reject(Error('本地 Agent 未返回文本。'))
     else resolve(reply.trim())
   }
   function abort(){
     if(session)write({method:'session/cancel',params:{sessionId:session}})
     finish(signal.reason?.name==='TimeoutError'?'请求超时':'已停止本次对话')
   }
   let approvals=Promise.resolve()
   async function permission({id,params}){
     if(closed)return
     const options=params?.options
     let outcome={outcome:'cancelled'}
     if(session&&pending===3&&params?.sessionId===session&&Array.isArray(options)){
       const once=options.find(x=>x?.kind==='allow_once')
       const allow=once||(access==='full'&&options.find(x=>x?.kind==='allow_always'))
       const tool=params.toolCall
       if(allow&&typeof allow.optionId==='string'&&tool?.title){
         const granted=access==='full'||await approve?.({kind:'调用工具',detail:JSON.stringify({title:tool.title,locations:tool.locations,arguments:tool.rawInput},null,2)})
         if(granted===true)outcome={outcome:'selected',optionId:allow.optionId}
       }
     }
     if(!closed)write({id,result:{outcome}})
   }
   function onPacket(packet){
     if(packet.method){
       if(packet.id!=null){
         if(packet.method==='session/request_permission')approvals=approvals.then(()=>permission(packet)).catch(()=>finish('无法处理本机工具授权。'))
         else write({id:packet.id,error:{code:-32601,message:'Method not supported'}})
         return
       }
       if(packet.method!=='session/update'||!session||packet.params?.sessionId!==session)return
       onActivity?.()
       const event=packet.params.update
       if(event?.sessionUpdate==='agent_message_chunk'&&event.content?.type==='text'&&typeof event.content.text==='string'){
         reply+=event.content.text
         if(reply.length>limit)return finish(new IncompleteReply('RESPONSE_TOO_LONG',reply))
         stream(reply)
       }
       return
     }
     if(packet.id!==pending)return
     if(packet.error)return finish(packet.error.code===-32000?'请先在本机完成该 Agent 的登录，再重试。':'本机 ACP 调用失败，请检查登录状态和程序版本。')
     if(pending===1){
       if(packet.result?.protocolVersion!==1)return finish('不支持该 ACP 协议版本')
       ask(2,'session/new',{cwd,mcpServers:[]})
     }else if(pending===2){
       session=packet.result?.sessionId
       if(!session||typeof session!=='string')return finish('未能建立本地会话')
       ask(3,'session/prompt',{sessionId:session,prompt:[{type:'text',text:prompt}]})
     }else if(pending===3){
       const reason=packet.result?.stopReason
       finish(reason==='end_turn'||reason==='stop'?null:new IncompleteReply(finishCode(reason),reply))
     }
   }
   child.on('error',()=>finish('不能启动本机 ACP 程序。'))
   child.stdin.on('error',()=>finish('本机 ACP 输入已关闭。'))
   child.on('close',()=>finish('本机 ACP 进程提前退出，请检查登录状态或启动参数。'))
   child.stderr.resume()
   child.stdout.setEncoding('utf8')
   child.stdout.on('data',chunk=>{
     if(closed)return
     buffer+=chunk
     let index
     while(!closed&&(index=buffer.indexOf('\n'))>=0){
       const line=buffer.slice(0,index).trim()
       buffer=buffer.slice(index+1)
       if(!line)continue
       try{onPacket(JSON.parse(line))}catch{return finish('本机程序没有返回有效的 ACP 消息。')}
     }
     if(buffer.length>4000000)finish('本地消息过长')
   })
   if(signal.aborted)return abort()
   signal.addEventListener('abort',abort,{once:true})
   ask(1,'initialize',{protocolVersion:1,clientCapabilities:{}})
 })
}
module.exports={chatACP}

