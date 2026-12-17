'use strict'
// Codex app-server over stdio. The extension never edits the Codex database or its rollouts.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {spawn}=require('node:child_process'),{createInterface}=require('node:readline')
const {catalog,modelArgs}=require('./codex')
const verification=require('./verification')
const context=require('./turn-context')
const {limit,IncompleteReply}=require('./completion')
// The member's stored choice is the only override. Omission preserves local Codex defaults.
function executionOptions(p,turn=false){
 const access=p.access||'native'
 if(access==='native')return {}
 const full=access==='full',read=access==='readOnly'
 const ask=access==='autoReview'||access==='onRequest'
 if(!full&&!read&&!ask)throw Error('未知的成员权限，请检查设置。')
 // Empty bindings have no turn. chat() validates the turn before starting the server.
 if(ask&&turn&&typeof p.approve!=='function')throw Error('缺少当前成员的审批通道。')
 const policy=turn?{sandboxPolicy:full?{type:'dangerFullAccess'}:read?{type:'readOnly',networkAccess:false}:{type:'workspaceWrite'}}:
   {sandbox:full?'danger-full-access':read?'read-only':'workspace-write'}
 return {...policy,approvalPolicy:ask?'on-request':'never',approvalsReviewer:access==='autoReview'?'auto_review':'user'}
}
const validId=id=>typeof id==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)
function summary(thread){
 if(!validId(thread?.id)||!path.isAbsolute(thread.cwd||'')||thread.ephemeral)throw Error('Codex 对话不存在或不可保存')
 return {id:thread.id,title:(thread.name||'未命名对话 · '+thread.id.slice(-6)).slice(0,100),cwd:thread.cwd,
   status:thread.status?.type||'',model:thread.model||'',updatedAt:thread.updatedAt||0}
}
function reason(e){
 const t=e?.message||''
 if(/already has an active writer/i.test(t))return 'Codex 原对话正由另一个窗口管理。请先让桌面端释放该对话，再重试。'
 if(/in-progress turn|in progress|active turn|busy/i.test(t))return 'Codex 原对话正在回复，请稍后再试。'
 if(/model.*not supported|model.*not found/i.test(t))return '当前 Codex 入口不支持选定模型。'
 if(/no rollout|not found|unknown thread|not loaded|does not exist/i.test(t))return '找不到原 Codex 对话。请检查当前账号、归档状态及绑定，对话未切换。'
 if(/quota|usage limit|rate limit/i.test(t))return 'Codex 用量受限，请检查账号额度。'
 if(/unauthori|login|authentication/i.test(t))return '请检查本机 Codex 登录状态。'
 if(/timed? out|timeout|disconnect|network|connection|dns|sending request/i.test(t))return 'Codex 网络连接失败，请检查本机服务连接并在原记录中核实发送状态。'
 return 'Codex 未能完成请求，请检查本机 Codex 或原对话状态。'
}
async function withServer(exe,signal,run,{cwd=os.tmpdir(),home,extraArgs=[],model='',onChild}={}){
 signal.throwIfAborted()
 const info=catalog(home)
 const args=['app-server','--listen','stdio://',...modelArgs('',model?{...info,configured:model}:info),...extraArgs]
 const proc=spawn(exe,args,{cwd,stdio:'pipe',shell:false,windowsHide:true,
   env:{...process.env,...(home?{CODEX_HOME:home}:{}),PATH:[path.dirname(exe),process.env.PATH,'/opt/homebrew/bin','/usr/local/bin'].filter(Boolean).join(path.delimiter)}})
 onChild?.(proc)
 proc.stderr.resume()
 const reader=createInterface({input:proc.stdout,crlfDelay:Infinity})
 let seq=0,dead=false,watch,interrupt,review
 const pending=new Map(),policyReplies=new Set()
 let duplicatePolicyReply=false
 const fail=error=>{
   if(dead)return
   dead=true
   for(const {reject} of pending.values())reject(error)
   pending.clear()
   watch?.(null,error)
 }
 const send=msg=>{if(!proc.stdin.destroyed&&proc.stdin.writable)proc.stdin.write(JSON.stringify(msg)+'\n')}
 const request=(method,params={})=>new Promise((resolve,reject)=>{
   if(dead)return reject(Error('Codex 连接已关闭'))
   const id=++seq
   pending.set(id,{method,resolve,reject})
   send({jsonrpc:'2.0',method,id,params})
 })
 const abort=()=>{
   if(interrupt)send({jsonrpc:'2.0',id:++seq,method:'turn/interrupt',params:interrupt})
   fail(Error(signal.reason?.name==='TimeoutError'?'Codex 请求超时，请检查原对话。':'已停止本次对话'))
 }
 signal.addEventListener('abort',abort,{once:true})
 proc.on('error',()=>fail(Error('无法启动本机 Codex 程序')))
 proc.stdin.on('error',()=>fail(Error('无法连接本机 Codex 服务')))
 proc.on('close',()=>fail(Error('Codex 服务已退出，请检查本机版本。')))
 reader.on('line',line=>{
   let m
   try{m=JSON.parse(line)}catch{return}
   if(m.method&&m.id!=null){
     // Only the active execution turn can present a native permission request.
     if(review&&approvalMethods.has(m.method)){
       const handler=review
       Promise.resolve().then(()=>handler(m)).then(result=>{
         if(!dead&&!signal.aborted&&handler===review)send({id:m.id,jsonrpc:'2.0',result})
       },()=>{if(!dead&&!signal.aborted)send({id:m.id,jsonrpc:'2.0',result:denied(m.method)})})
       return
     }
     send({id:m.id,jsonrpc:'2.0',error:{code:-32601,message:'Unsupported client request'}});return
   }
   if(m.method){watch?.(m);return}
   const item=pending.get(m.id)
   if(!item){
     if(policyReplies.has(m.id))duplicatePolicyReply=true
     return
   }
   if(['turn/start','thread/resume'].includes(item.method))policyReplies.add(m.id)
   pending.delete(m.id)
   if(m.error){
     const error=Error(reason(m.error))
     // Only an explicit resume rejection is safe to branch from. Never repeat turn/start.
     if(item.method==='thread/resume'&&/already has an active writer/i.test(m.error.message))error.code='CODEX_WRITER_BUSY'
     if(item.method==='turn/steer'){
       error.message=m.error.code===-32601?'当前 Codex 版本不支持运行中补充，请更新 Codex。':'Codex 未接受补充，本轮可能已结束。请核对后再发送。'
       error.steerRejected=true
     }
     item.reject(error)
   }
   else item.resolve(m.result)
 })
 try{
   await request('initialize',{clientInfo:{name:'skylore',title:'skylore',version:require('../package.json').version},capabilities:{}})
   send({jsonrpc:'2.0',method:'initialized',params:{}})
   return await run({request,duplicatePolicy:()=>duplicatePolicyReply,watch:fn=>{watch=fn},interrupt:params=>{interrupt=params},review:fn=>{review=fn}})
 }finally{
   signal.removeEventListener('abort',abort)
   watch=undefined;review=undefined
   reader.close()
   proc.stdin.end()
   const kill=setTimeout(()=>{if(proc.exitCode==null)proc.kill('SIGTERM')},1000)
   kill.unref()
   proc.once('close',()=>clearTimeout(kill))
 }
}
async function inspect(exe,id,options={}){
 if(!validId(id))throw Error('无效的 Codex 对话 ID')
 return withServer(exe,AbortSignal.timeout(18000),async({request})=>{
   const result=await request('thread/read',{threadId:id,includeTurns:false})
   if(result?.thread?.id!==id)throw Error('返回的 Codex 对话与选择不一致')
   return summary(result.thread)
 },options)
}
async function list(exe,{cursor,searchTerm,sectionName}={},options={}){
 return withServer(exe,AbortSignal.timeout(18000),async({request})=>{
   const result=await request('thread/list',{archived:false,useStateDbOnly:false,limit:50,sourceKinds:['vscode','cli','exec','appServer'],cursor:cursor||undefined,searchTerm:searchTerm||undefined})
   // A newly named, empty thread can already belong to a section before it appears in Recents.
   let extra=[]
   if(sectionName&&!cursor)try{
     const section=await require('./sections').lookup(request,sectionName)
     if(section){
       const page=await request('thread/list',{archived:false,sectionId:section.id,limit:100,searchTerm:searchTerm||undefined})
       extra=page.data.filter(t=>t.section?.id===section.id)
     }
   }catch{} // A client without sections can still use its ordinary thread picker.
   const unique=new Map([...extra,...result.data].filter(t=>!t.ephemeral&&validId(t.id)&&path.isAbsolute(t.cwd||'')).map(t=>[t.id,t]))
   return {items:[...unique.values()].map(t=>({...summary(t),sectionName:t.section?.name||''})),next:result.nextCursor||''}
 },options)
}


function visibleTurns(turns){
 const rows=[]
 for(const turn of turns||[])for(const item of turn.items||[]){
   let text=''
   if(item.type==='userMessage')text=(item.content||[]).filter(c=>c.type==='text').map(c=>c.text).join('\n')
   if(item.type==='agentMessage'&&(!item.phase||item.phase==='final_answer'))text=item.text||''
   if(text.trim())rows.push({from:item.type==='userMessage'?'user':'agent',text:text.slice(0,24000),at:(turn.startedAt||0)*1000})
 }
 return rows.slice(-40)
}
async function readHistory(exe,id,options={}){
 if(!validId(id))throw Error('无效的 Codex 对话 ID')
 return withServer(exe,AbortSignal.timeout(20000),async({request})=>{
   const {thread}=await request('thread/read',{threadId:id,includeTurns:true})
   if(thread.id!==id)throw Error('未能读取选定的对话')
   return visibleTurns(thread.turns)
 },options)
}
// Never grant execution rights from model output, saved conversation metadata or a role name.
function fullExecution(params){return params.access==='full'}
function needsApproval(params){return !fullExecution(params)&&params.access!=='readOnly'&&typeof params.approve==='function'}
const approvalMethods=new Set(['item/commandExecution/requestApproval','item/fileChange/requestApproval','item/permissions/requestApproval'])
const denied=method=>method==='item/permissions/requestApproval'?{permissions:{},scope:'turn'}:{decision:'decline'}
function approvals(approve,active,changes){
 // Decisions never persist beyond a single action, or this turn for scoped permissions.
 const handled=new Set()
 let queue=Promise.resolve()
 return m=>{
   const p=m.params||{},method=m.method
   const deny=denied(method)
   if(!approvalMethods.has(method)||!p.itemId||!active(p)||handled.has(m.id))return deny
   handled.add(m.id)
   const run=async()=>{
     if(!active(p))return deny
     const permissions=method==='item/permissions/requestApproval'
     const network=p.networkApprovalContext
     const file=method==='item/fileChange/requestApproval'
     if(!permissions&&p.availableDecisions&&!p.availableDecisions.includes('accept'))return deny
     const kind=permissions?'本轮权限':file?'修改文件':network?'访问网络':'运行命令'
     const fields=permissions?p.permissions:file?{changes:changes.get(p.itemId),grantRoot:p.grantRoot}:
       network?{network}:{command:p.command,cwd:p.cwd,additionalPermissions:p.additionalPermissions}
     if(permissions?(!fields||!Object.keys(fields).length):file?!fields.changes?.length:network?!network.host:!p.command)return deny
     const detail=JSON.stringify(fields,null,2)
     if(/[\u202a-\u202e\u2066-\u2069]/u.test(detail))return deny
     const ok=await approve({kind,detail,reason:typeof p.reason==='string'?p.reason.slice(0,320):'',threadId:p.threadId,turnId:p.turnId})
     if(ok!==true||!active(p))return deny
     return permissions?{permissions:p.permissions,scope:'turn'}:{decision:'accept'}
   }
   const next=queue.then(run)
   queue=next.catch(()=>{})
   return next
 }
}
// Automatic branching still requires the original writer to refuse resume.
// Explicit inheritance may only fork an independently verified complete turn.
// Neither path retries after turn/start.
async function openThread(request,params,onResume){
 const {inherit,link,title,cwd,model,signal,save,saveBranch,sectionName,section,sectionDir,rotate}=params
 const dir=link?.cwd||cwd
 const setup={...executionOptions(params),cwd:dir,...(model?{model}:{})}
 let response,branch=false,through='',skipped=false
 if(inherit){
   if(link||rotate||!validId(inherit.id)||!inherit.through||!save||
     !path.isAbsolute(inherit.cwd||'')||fs.realpathSync(inherit.cwd)!==fs.realpathSync(cwd))
     throw Error('继承来源或工作目录已变化，请重新选择。')
   const lookup=summary((await request('thread/read',{threadId:inherit.id,includeTurns:false})).thread)
   if(lookup.id!==inherit.id||fs.realpathSync(lookup.cwd)!==fs.realpathSync(cwd)||lookup.status==='active')
     throw Error('原生来源已变化或仍在运行，本轮未发送。')
   const {data}=await request('thread/turns/list',{threadId:inherit.id,sortDirection:'desc',limit:1})
   if(data?.[0]?.status!=='completed'||data[0].id!==inherit.through)
     throw Error('原生末轮未完成或已变化，请重新确认继承边界。')
   signal.throwIfAborted()
   response=await request('thread/fork',{...setup,threadId:inherit.id,ephemeral:false,
     excludeTurns:true,lastTurnId:inherit.through})
 }else if(link){
   const lookup=await request('thread/read',{threadId:link.id,includeTurns:false})
   const target=summary(lookup.thread)
   if(target.id!==link.id||(target.cwd!==link.cwd&&fs.realpathSync(target.cwd)!==fs.realpathSync(link.cwd)))throw Error('Codex 对话或工作目录有变化，请重新选择后再发送。')
   if(target.status==='active')throw Object.assign(Error('原 Codex 对话正在运行，请稍后再试。'),{code:'CODEX_THREAD_ACTIVE'})
   if(rotate){
     if(!saveBranch)throw Error('无法保存续篇，已停止发送。')
     signal.throwIfAborted()
     response=await request('thread/start',{...setup,ephemeral:false})
   }else try{
     response=await request('thread/resume',{...setup,threadId:link.id,excludeTurns:true})
   }catch(error){
     if(error.code!=='CODEX_WRITER_BUSY'||!saveBranch)throw error
     const {data}=await request('thread/turns/list',{threadId:link.id,sortDirection:'desc',limit:20})
     // A running turn owned by a different app can appear as interrupted on disk.
     const last=data.find(row=>row.status==='completed')
     if(params.completedForkOnly&&(!last?.id||last!==data[0]))throw error
     if(!last?.id)throw Error('Codex 原对话还没有可继承的完整问答，请等回复完成后再试。')
     through=last.id;skipped=last!==data[0]
     signal.throwIfAborted()
     response=await request('thread/fork',{...setup,threadId:link.id,ephemeral:false,excludeTurns:true,lastTurnId:last.id})
     branch=true
   }
 }else response=await request('thread/start',{...setup,ephemeral:false})
 if(setup.approvalPolicy==='on-request'&&(response.approvalsReviewer!==setup.approvalsReviewer||response.approvalPolicy!==setup.approvalPolicy)){
   throw Error('Codex 未确认所选审批方式，请检查本机策略。')
 }
 if(setup.sandbox==='workspace-write'&&response.sandbox?.type!=='workspaceWrite')throw Error('Codex 未确认项目写入权限，请检查本机策略。')
 if(setup.sandbox==='read-only'&&response.sandbox?.type!=='readOnly')throw Error('Codex 未确认只读设置。')
 if(fullExecution(params)&&response.approvalPolicy&&response.approvalPolicy!=='never')throw Error('Codex 返回的审批策略与完全访问请求不符，未发送。')
 if(fullExecution(params)&&response.sandbox?.type!=='dangerFullAccess')throw Error('Codex 未确认完全访问权限，已暂停执行。请检查本机权限策略。')
 const thread=summary(response.thread)
 if(inherit){
   if(thread.id===inherit.id||response.thread.forkedFromId!==inherit.id)
     throw Error('Codex 未确认继承来源，本轮未发送。')
 }else if(branch){
   if(thread.id===link.id||response.thread.forkedFromId!==link.id)throw Error('Codex 未能确认分支来源，本轮未发送。')
 }else if(rotate){
   if(!link||thread.id===link.id||response.thread.forkedFromId)throw Error('未能建立独立续篇，已停止发送。')
 }else if(link&&thread.id!==link.id)throw Error('Codex 未返回指定的原对话，已停止发送。')
 if(thread.cwd!==dir&&fs.realpathSync(thread.cwd)!==fs.realpathSync(dir))throw Error('Codex 工作目录不一致，未发送。')
 if(thread.status==='active')throw Object.assign(Error('原 Codex 对话正在运行，请稍后再试。'),{code:'CODEX_THREAD_ACTIVE'})
 if(link&&!branch&&!rotate)onResume?.(response)
 if(!link||branch||rotate){
   const depth=branch?(link.depth||0)+1:0
   const suffix=' · skylore'+(depth>1?' '+depth:'')
   const sequence=(link?.sequence||1)+1
   const label=rotate?Array.from(link.title.replace(/ · 续篇 [0-9]+$/,'')).slice(0,60).join('')+' · 续篇 '+sequence:branch?Array.from(link.title.replace(/ · skylore(?: [0-9]+)?$/,'')).slice(0,60).join('')+suffix:String(title||'skylore').slice(0,80)
   await request('thread/name/set',{threadId:thread.id,name:label})
   const record={id:thread.id,cwd:thread.cwd,title:label,model:response.model||thread.model||link?.model||''}
   if(sectionName){
     const sections=require('./sections')
     try{
       const destination=section||await sections.ensure(request,sectionName,sectionDir)
       record.section=await sections.place(request,thread.id,destination)
     }catch{record.pendingSection=sectionName}
   }
   if(inherit)await save({...record,forkedFromId:inherit.id,through:inherit.through,skipped:false})
   else if(rotate)await saveBranch({...record,continuedFromId:link.id,sequence})
   else if(branch)await saveBranch({...record,forkedFromId:link.id,depth,through,skipped})
   else await save(record)
 }
 params.onProof?.({kind:'thread',threadId:thread.id,requested:setup.sandbox,never:setup.approvalPolicy==='never',
   sandbox:response.sandbox?.type,approval:response.approvalPolicy})
 return thread.id
}
function directory({link,cwd}){
 if(link&&(!validId(link.id)||!path.isAbsolute(link.cwd||'')))throw Error('Codex 绑定无效，请重新选择原对话')
 const dir=link?.cwd||cwd
 if(!fs.existsSync(dir))throw Error('Codex 原工作目录不存在，请在 Codex 中检查项目。')
 return dir
}
// Both locations have been handled by this adapter. A disagreement is not
// confirmation. Never fill in an absent return value from the request.
function turnProof({turn,sandbox,approvalPolicy}){
 const agreed=(a,b)=>a===undefined?b:b===undefined||a===b?a:undefined
 return {sandbox:agreed(turn.sandboxPolicy?.type,sandbox?.type),approval:agreed(turn.approvalPolicy,approvalPolicy)}
}
async function chat(exe,params,options={}){
 const outer=params
 const {model,signal,stream=()=>{},prompt,onActivity}=params
 const dir=directory(params)
 const policy=executionOptions(params,true)
 return withServer(exe,signal,async({request,watch,interrupt,review,duplicatePolicy})=>{
   let resumed
   const threadId=await openThread(request,params,r=>{resumed=r})
   outer.beforeTurn?.()
   signal.throwIfAborted()
   let turnId,early=[],done=false,partial='',answer='',usage,steering,overflow
   const changes=new Map(),inspected=new Map(),reviewed=new Set(),publicItems=new Map()
   const verify=params.onVerification?verification.watchSSH(params.onVerification):null
   const display=text=>verify?verification.redact(text):text
   const autoDecision=needsApproval(params)?params.autoDecision:null
   if(needsApproval(params))review(approvals(params.approve,p=>!done&&!signal.aborted&&!!turnId&&p.turnId===turnId&&p.threadId===threadId,changes))
   const uncertain='未确认补充是否送达，请查看 Codex 原对话，避免重复发送。'
   async function steer(text){
     if(done||!turnId||signal.aborted)throw Error('该步骤已结束，补充未发送')
     if(steering)throw Error('上一条补充仍在提交')
     let timer
     const response=request('turn/steer',{threadId,expectedTurnId:turnId,input:[{type:'text',text}]}).then(r=>{
       if(r?.turnId!==turnId)throw Error(uncertain)
       onActivity?.()
     })
     try{
       steering=Promise.race([response,new Promise((_,reject)=>{
         timer=setTimeout(()=>reject(Error(uncertain)),10000)
       })])
       await steering
     }catch(e){throw e.steerRejected?e:Error(uncertain)}
     finally{clearTimeout(timer);steering=undefined}
   }
   const receipt=outer.onProof&&resumed&&fullExecution(params)?context.observe({
     exe,thread:resumed.thread,link:params.link,home:options.home,response:resumed}):null
   return new Promise((resolve,reject)=>{
     const finish=(err,value)=>{
       if(done)return
       done=true;receipt?.close();interrupt(null);watch(undefined)
       const settle=()=>{if(err)reject(err);else resolve(value)}
       // turn/completed may arrive before the final steering acknowledgement.
       if(steering)steering.then(settle,settle)
       else settle()
     }
     function event(m,error){
       if(error)return finish(error)
       const params=m.params||{}
       if(params.threadId!==threadId||done)return
       if(!turnId){early.push(m);return}
       receipt?.watch(m.method,params,turnId)
       if((params.turnId||params.turn?.id)!==turnId)return
       verify?.(m.method,params)
       const op=params.item
       if(['item/started','item/completed'].includes(m.method)&&['fileChange','commandExecution'].includes(op?.type)&&op.id)
         outer.onProof?.({kind:m.method==='item/started'?'op.start':'op.end',operation:op.type,itemId:op.id,
           success:op.status==='completed'&&(op.type==='fileChange'||op.exitCode===0)})
       if(m.method==='item/agentMessage/delta'&&params.delta?.trim()&&publicItems.has(params.itemId))
         outer.onProof?.({kind:'output'})
       if(autoDecision&&m.method==='item/autoApprovalReview/completed'&&params.reviewId&&!reviewed.has(params.reviewId)){
         reviewed.add(params.reviewId)
         autoDecision(params.review?.status==='approved')
       }
       if(m.method==='item/completed'&&params.item?.type==='commandExecution'&&params.item.id){
         const item=params.item
         inspected.set(item.id,item.status==='completed'&&item.exitCode===0)
         if(outer.onTool&&item.aggregatedOutput)outer.onTool(display(item.aggregatedOutput))
       }
       if(m.method==='item/started'&&params.item?.type==='fileChange')changes.set(params.item.id,params.item.changes)
       if(m.method==='item/fileChange/patchUpdated')changes.set(params.itemId,params.changes)
       // Only a matching turn's progress counts. No tool payload or reasoning is forwarded.
       if(m.method?.startsWith('item/')||m.method==='turn/plan/updated'||m.method==='turn/diff/updated'||m.method==='thread/tokenUsage/updated')onActivity?.()
       if(m.method==='thread/tokenUsage/updated'&&params.turnId===turnId){
         const input=params.tokenUsage?.last?.inputTokens,limit=params.tokenUsage?.modelContextWindow
         if(Number.isSafeInteger(input)&&input>=0&&Number.isSafeInteger(limit)&&limit>0){
           const cached=params.tokenUsage.last.cachedInputTokens
           const first=usage?.limit===limit?usage.first:input
           usage={input,limit,first,...(Number.isSafeInteger(cached)&&cached>=0&&cached<=input?{cached}:{})}
         }
       }
       if(outer.onPublic&&m.method==='item/started'&&params.item?.type==='agentMessage'){
         publicItems.set(params.item.id,{channel:params.item.phase==='commentary'?'progress':'answer',text:''})
       }
       if(outer.onPublic&&m.method==='item/completed'&&params.item?.type==='agentMessage'&&params.item.phase==='commentary'){
         outer.onPublic({channel:'progress',item:params.item.id,text:display(params.item.text||''),final:true})
       }
       if(m.method==='item/agentMessage/delta'&&outer.onPublic){
         const x=publicItems.get(params.itemId)
         if(x){
           const next=x.text+(params.delta||'')
           if(x.channel==='answer'&&next.length>limit)overflow||=new IncompleteReply('RESPONSE_TOO_LONG',display(next))
           x.text=next.slice(0,limit)
           outer.onPublic({channel:x.channel,item:x.channel==='progress'?params.itemId:'main',text:display(x.text)})
         }
       }else if(m.method==='item/agentMessage/delta'){
         partial=(partial+(params.delta||'')).slice(-80000)
         stream(display(partial))
       }
       if(m.method==='item/completed'&&params.item?.type==='agentMessage'&&params.item.phase!=='commentary'){
         answer=params.item.text||''
       }
       if(m.method==='turn/completed'){
         const turn=params.turn
         // Freeze completion before any local I/O. Never wait for or backfill late evidence.
         const ended=process.hrtime.bigint(),at=new Date().toISOString()
         if(duplicatePolicy())receipt?.conflict()
         const evidence=turn.status==='completed'?receipt?.finish(turnId):undefined
         outer.onProof?.({kind:'end',completed:turn.status==='completed',threadId,turnId,evidence,ended,at})
         if(turn.status!=='completed')return finish(Error(turn.status==='interrupted'?'Codex 已停止':reason(turn.error)))
         const raw=answer||turn.items?.findLast(item=>item.type==='agentMessage'&&item.phase!=='commentary')?.text||''
         if(raw.length>limit)overflow=new IncompleteReply('RESPONSE_TOO_LONG',display(raw))
         if(overflow){
           if(usage)overflow.windowUsage=usage
           return finish(overflow)
         }
         const result=raw.trim()
         if(!result)return finish(Error('Codex 未返回文字，请查看原对话。'))
         const checks=inspected.size?{count:inspected.size,failed:[...inspected.values()].filter(ok=>!ok).length}:undefined
         finish(null,{text:display(result),turnId,threadId,...(checks?{checks}:{}),...(usage?{usage}:{})})
       }
     }
     watch((m,error)=>{
       // Freeze file growth at notification arrival, even if turn/start's reply is still queued.
       if(m?.method==='turn/completed'&&m.params?.threadId===threadId)receipt?.cutoff()
       event(m,error)
     })
     request('turn/start',{threadId,input:[{type:'text',text:prompt}],...policy})
       .then(result=>{
         const {turn,sandbox,approvalPolicy}=result
         if(context.disagrees(result)||context.disagrees(turn)||
            result.threadId!=null&&result.threadId!==threadId||result.turnId!=null&&result.turnId!==turn?.id)receipt?.conflict()
         if(!turn?.id)return finish(Error('Codex 没有确认本轮对话'))
         turnId=turn.id;interrupt({threadId,turnId})
         outer.onProof?.({kind:'turn',threadId,turnId,requested:policy.sandboxPolicy?.type,requestNever:policy.approvalPolicy==='never',
           ...turnProof({turn,sandbox,approvalPolicy})})
         for(const m of early)event(m)
         early=[]
         if(!done)params.onSteer?.({threadId,turnId,send:steer})
       }).catch(e=>finish(e))
   })
 },{...options,cwd:dir,model,onChild:params.onChild})
}
module.exports={fullExecution,needsApproval,approvals,executionOptions,turnProof,validId,summary,openThread,inspect,list,withServer,visibleTurns,readHistory,chat}

