'use strict'
const fs=require('node:fs')
const os=require('node:os')
const path=require('node:path')
const {spawn}=require('node:child_process')
const {randomUUID}=require('node:crypto')
const {str,assert}=require('./core')
const {chatACP}=require('./acp')
const {limit,IncompleteReply,finishCode,checkAnswer}=require('./completion')
function executable(file){
 try{fs.accessSync(file,fs.constants.X_OK);return path.isAbsolute(file)&&fs.statSync(file).isFile()}catch{return false}
}
function findCLI(name){
 const home=os.homedir()
 const folders=[...(process.env.PATH||'').split(path.delimiter),path.join(home,'.local/bin'),'/opt/homebrew/bin','/usr/local/bin','/usr/bin',path.join(home,'.bun/bin'),path.join(home,'.npm-global/bin')]
 if(name==='dsh'&&process.platform==='darwin'){
   for(const appDir of ['/Applications',path.join(home,'Applications')])
     folders.push(path.join(appDir,'DeepSeek Harness.app/Contents/Resources/runtime/cli/bin'))
 }
 if(name==='codex')folders.push(path.join(home,'.local/share/codex/bin'))
 if(name==='kimi')folders.push(path.join(home,'.kimi/bin'))
 for(const dir of folders){
   if(!path.isAbsolute(dir))continue
   const file=path.join(dir,name+(process.platform==='win32'?'.exe':''))
   if(executable(file))return file
 }
 return ''
}
function builtins(find=findCLI){
 return [{id:'codex',kind:'codex',name:'Codex CLI',exe:find('codex')},
         {id:'claude',kind:'claude',name:'Claude Code',exe:find('claude')},
         {id:'dsh',kind:'dsh',name:'DeepSeek Harness',exe:find('dsh')},
         {id:'kimi-local',kind:'kimiLocal',name:'Kimi Code',exe:find('kimi')},
         {id:'echo',kind:'echo',name:'离线回声'}]
}
const isCLI=p=>['codex','claude','dsh','kimiLocal','cli','acp'].includes(p.kind)
function urlFor(s){
 let url
 try{url=new URL(str(s,520,'接口地址'))}catch{throw Error('请输入完整的 API Base URL')}
 const local=['localhost','127.0.0.1','[::1]'].includes(url.hostname)
 assert((url.protocol==='https:'||local&&url.protocol==='http:')&&!url.username&&!url.password&&!url.search&&!url.hash,'远程地址须用 HTTPS，密钥请单独保存')
 const base=url.href.replace(/\/+$/,'')
 return base.endsWith('/chat/completions')?base:base+'/chat/completions'
}
function define(data){
 const name=str(data.name,45,'连接名称')
 if(['cli','acp'].includes(data.kind)){
   const exe=str(data.exe,1024,'可执行文件')
   assert(path.isAbsolute(exe)&&fs.statSync(exe).isFile(),'请指定本机可执行文件的绝对路径')
   fs.accessSync(exe,fs.constants.X_OK)
   const args=JSON.parse(data.args||'[]')
   assert(Array.isArray(args)&&args.length<30&&args.every(x=>typeof x==='string'&&x.length<=300&&!x.includes('\0')),'参数应为 JSON 字符串数组')
   return {id:randomUUID(),name,kind:data.kind,exe,args}
 }
 assert(['deepseek','kimi','openai'].includes(data.kind),'不支持的连接类型')
 return {id:randomUUID(),name,kind:data.kind,url:urlFor(data.url),model:str(data.model,120,'模型 ID')}
}
function signalError(signal){
 return signal.reason?.name==='TimeoutError'?'请求超时，请重试':'已停止本次对话'
}
async function chatHTTP(profile,key,messages,signal,stream,request=fetch,onActivity,onUsage){
 const headers={'content-type':'application/json','accept':'text/event-stream, application/json'}
 if(key)headers.authorization='Bearer '+key
 let response
 const body={messages,model:profile.model,stream:true}
 if(onUsage&&profile.kind==='deepseek'&&new URL(profile.url).origin==='https://api.deepseek.com')body.stream_options={include_usage:true}
 try{response=await request(profile.url,{method:'POST',headers,redirect:'error',signal,body:JSON.stringify(body)})}
 catch(e){throw Error(signal.aborted?signalError(signal):'无法连接接口，请检查服务地址和网络。')}
 if(!response.ok){
    await response.body?.cancel()
    const cause={401:'请检查 API 密钥',403:'当前连接无权限',402:'额度不足',404:'请检查地址和模型名称',429:'请求过多，请稍后重试'}
    throw Error('HTTP '+response.status+' · '+(cause[response.status]||'请求失败，请检查连接和模型 ID'))
 }
 onActivity?.()
 const kind=response.headers.get('content-type')||''
 if(!kind.includes('text/event-stream')){
   const json=await response.json()
   if(json.usage)onUsage?.(json.usage,json.model)
   const choice=json?.choices?.[0],text=choice?.message?.content
   // Some compatible JSON endpoints omit finish_reason entirely.
   const fault=json.error||choice?.message?.refusal?'RESPONSE_INCOMPLETE':
     choice&&Object.hasOwn(choice,'finish_reason')?finishCode(choice.finish_reason):null
   if(fault)throw new IncompleteReply(fault,typeof text==='string'?text:'')
   assert(typeof text==='string'&&text.trim(),'服务没有返回有效文本')
   return checkAnswer(text)
 }
 let buffer='',result='',done=false,stopped=false,reasonSeen=false,fault=null,received=0
 const decoder=new TextDecoder()
 function line(s){
   if(!s.startsWith('data:'))return
   const d=s.slice(5).trim()
   if(!d)return
   if(d==='[DONE]'){done=true;return}
   let data
   try{data=JSON.parse(d)}catch{fault||='RESPONSE_INCOMPLETE';return}
   if(data?.usage)onUsage?.(data.usage,data.model)
   const choice=data?.choices?.[0],delta=choice?.delta
   if(!data||data.error||delta?.refusal)fault||='RESPONSE_INCOMPLETE'
   if(delta)onActivity?.()
   const content=delta?.content
   if(typeof content==='string'&&content){
     if(done||stopped)fault||='RESPONSE_INCOMPLETE'
     received+=content.length
     if(received>limit)fault||='RESPONSE_TOO_LONG'
     if(result.length<limit)result+=content.slice(0,limit-result.length)
     if(!fault)stream(result)
   }
   // A later stop or [DONE] cannot cancel an earlier rejection. Drain
   // subsequent frames, including usage-only packets, without growing text.
   if(choice&&Object.hasOwn(choice,'finish_reason')){
     reasonSeen=true
     if(choice.finish_reason!=null){
       fault||=finishCode(choice.finish_reason)
       stopped||=choice.finish_reason==='stop'
     }
   }
 }
 try{
   for await(const bytes of response.body){
     buffer+=decoder.decode(bytes,{stream:true})
     const parts=buffer.split(/\r?\n/);buffer=parts.pop()
     for(const s of parts)line(s)
     assert(buffer.length<2000000,'流式响应格式不正确')
   }
   line(buffer+decoder.decode())
 }catch(e){
   if(!fault&&(signal.aborted||e.code))throw e
   fault||='RESPONSE_INCOMPLETE'
 }
 if(!stopped&&(!done||reasonSeen))fault||='RESPONSE_INCOMPLETE'
 if(fault)throw new IncompleteReply(fault,result,received)
 assert(result.trim(),'接口没有返回文本，请检查模型是否支持 Chat Completions')
 return result
}
function startLocal(exe,args,cwd,onChild){
 const child=spawn(exe,args,{cwd,stdio:'pipe',shell:false,windowsHide:true,detached:process.platform!=='win32',
  env:{...process.env,PATH:[path.dirname(exe),process.env.PATH,'/opt/homebrew/bin','/usr/local/bin'].filter(Boolean).join(path.delimiter)}})
 onChild?.(child)
 return child
}
// Never copy stderr to project history. It may contain prompts, account IDs and tokens.
function explainExit(code,stderr,stdout=''){
 const line=stderr.split(/\r?\n/).filter(s=>/error|fail|invalid|denied|timed out|unsupported|unauthorized|not logged in|quota|unexpected argument|not supported|not inside a trusted/i.test(s)).slice(-8).join(' ')
 const prefix='CLI 退出码 '+code+'。'
 // Claude Code reports some API errors on stdout. Only classify known
 // signatures here, never store that stream or interpolate its contents.
 if(/ECONNRESET|Connection dropped/i.test(stderr+'\n'+stdout))return prefix+'API 连接被重置（ECONNRESET）。请检查本机网络、代理和模型网关。'
 const unsupported=line.match(/['"]([a-z0-9_.-]{1,96})['"] model is not supported/i)
 if(unsupported)return prefix+'当前 Codex CLI 不接受模型 '+unsupported[1]+'。'+(/refresh.*models.*timed out/i.test(line)?'刷新模型列表超时。':'')+'请在右侧编辑成员，检查 Codex 模型或本机账号。'
 if(/model_catalog_json|model catalog/i.test(line))return prefix+'无法加载模型目录，请在终端检查 Codex 版本及模型列表。'
 if(/unexpected argument|unrecognized option|unknown option|unknown flag/i.test(line))return prefix+'本机工具不支持当前启动参数，请检查版本。'
 if(/not inside a trusted|untrusted (directory|project)|trust this project/i.test(line))return prefix+'本机程序尚未信任该目录，请先在终端检查工作目录。'
 if(/not logged in|unauthorized|authentication failed|401\b|invalid.api.key|login required/i.test(line))return prefix+'登录失效，请重新登录对应的本机工具。'
 if(/rate limit|quota|429\b|usage limit/i.test(line))return prefix+'请求受限或用量不足，请检查账号额度。'
 if(/timed out|timeout|network|connection refused|failed to connect|certificate|error sending request/i.test(line))return prefix+'网络连接失败，请检查网络和代理。'
 if(/permission denied|operation not permitted/i.test(line))return prefix+'程序没有所需权限，请检查工作目录和文件访问权限。'
 return prefix+'本地程序未能返回回答，请在终端检查该工具的配置。'
}
function processText(exe,args,cwd,prompt,signal,onActivity,onChild){
 return new Promise((resolve,reject)=>{
   if(signal.aborted)return reject(Error(signalError(signal)))
   const spawned=startLocal(exe,args,cwd,onChild)
   const out=[]
   let bytes=0,tooLarge=false,timer
   const kill=type=>{if(!spawned.pid)return;try{if(process.platform==='win32')spawned.kill(type);else process.kill(-spawned.pid,type)}catch{}}
   const abort=()=>{kill('SIGTERM');timer=setTimeout(()=>kill('SIGKILL'),1600);timer.unref()}
   signal.addEventListener('abort',abort,{once:true})
   spawned.stdout.on('data',b=>{onActivity?.();bytes+=b.length;if(bytes>4e6){if(!tooLarge)abort();tooLarge=true}else out.push(b)})
   let stderr=''
   spawned.stderr.setEncoding('utf8')
   spawned.stderr.on('data',chunk=>{stderr=(stderr+chunk).slice(-16000)})
   spawned.on('error',()=>reject(Error('无法启动本地程序，请确认可执行文件路径和权限。')))
   spawned.on('close',(code,termination)=>{
     signal.removeEventListener('abort',abort);clearTimeout(timer)
     if(signal.aborted)return reject(Error(signalError(signal)))
     if(tooLarge)return reject(Error('CLI 输出超出限制。'))
     if(termination)return reject(Error('CLI 被系统信号 '+termination+' 中断，未收到完整结果。'))
     const output=Buffer.concat(out).toString('utf8')
     if(code!==0)return reject(Error(explainExit(code,stderr,output.slice(-16000))))
     if(output.length>limit)return reject(new IncompleteReply('RESPONSE_TOO_LONG',output))
     resolve(output.trim())
   })
   spawned.stdin.on('error',()=>{});spawned.stdin.end(prompt)
 })
}
async function chatCLI(p,cwd,messages,signal,stream=()=>{},codexModel='',nativeOptions,onActivity,access,approve,onChild,claudeSessionId,resumeClaude){
 const prompt=messages.map(m=>m.role+'\n'+m.content).join('\n\n')
 if(p.kind==='dsh')return processText(p.exe,['headless',...(access==='full'?['--permission-mode','danger-full-access','--approval-policy','never']:[]),'-'],cwd,prompt,signal,onActivity,onChild)
 if(p.kind==='kimiLocal'||p.kind==='acp'){
   const args=p.kind==='kimiLocal'?['acp']:p.args
   signal.throwIfAborted()
   return chatACP(startLocal(p.exe,args,cwd,onChild),cwd,prompt,signal,stream,onActivity,{access,approve})
 }
 if(p.kind==='codex'){
   assert(nativeOptions,'请通过已绑定的 Codex 对话发送')
   // Both callers supply the resolved connection policy. Never silently choose between conflicting copies.
   assert(access==null||nativeOptions.access==null||access===nativeOptions.access,'Codex 连接权限参数不一致，未发送。')
   const result=await require('./native').chat(p.exe,{...nativeOptions,access:access??nativeOptions.access,
     approve:approve??nativeOptions.approve,cwd,model:codexModel,signal,stream,onActivity})
   nativeOptions.trace={threadId:result.threadId,turnId:result.turnId,...(result.checks?{checks:result.checks}:{}),...(result.usage?{usage:result.usage}:{})}
   return result.text
 }
 const args=p.kind==='claude'?['-p',...(claudeSessionId?[resumeClaude?'--resume':'--session-id',claudeSessionId]:[]),...(access==='full'?['--permission-mode','bypassPermissions']:[]),'--output-format','text']:p.args
 return processText(p.exe,args,cwd,prompt,signal,onActivity,onChild)
}
async function call(p,{key,cwd,messages,signal,stream=()=>{},codexModel='',nativeOptions,onActivity,access,approve,onUsage,onChild,claudeSessionId,resumeClaude}){
 if(p.kind==='echo'){
   const last=messages.at(-1).content
   return '【离线回声 · 未调用模型】\n'+last.slice(0,600)
 }
 if(isCLI(p)){
   const answer=await chatCLI(p,cwd,messages,signal,stream,codexModel,nativeOptions,onActivity,access,approve,onChild,claudeSessionId,resumeClaude)
   assert(answer,'CLI 未返回文本。')
   return checkAnswer(answer)
 }
 return chatHTTP(p,key,messages,signal,stream,fetch,onActivity,onUsage)
}
module.exports={explainExit,executable,builtins,isCLI,define,urlFor,chatHTTP,chatCLI,call,signalError}
