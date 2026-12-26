// Local MCP App, user-opened only. The host, never the webview, owns the loopback URL.
// A board opens only for the single Project whose valid binding matches the
// native session the trusted host adapter reports. No project picker, no
// fallback to a default project and no guessed identity from paths or titles.
import {execFile} from 'node:child_process'
import {createHash,randomBytes} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {homedir,tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {promisify} from 'node:util'
const run=promisify(execFile)
const uri='ui://skylore-local/board-1.html'
const resource={uri,name:'Skylore 1.0 看板',mimeType:'text/html;profile=mcp-app'}
const ui={visibility:['app']}
const fixed={readOnlyHint:true,destructiveHint:false,openWorldHint:false}
const schema=properties=>({type:'object',properties,additionalProperties:false,required:Object.keys(properties)})
const panel={type:'string',pattern:'^[a-f0-9]{48}$'}
// A continuity hint, never a credential. The trusted thread and local
// resolver must independently agree on every open, recovery and read.
const continuity=(thread,found)=>createHash('sha256')
  .update(JSON.stringify([thread,found.project,found.generation])).digest('hex')
const reconnectTool={name:'skylore_reconnect',title:'重新连接当前看板',
  description:'Restore reading the same Project panel after a transport interruption.',
  inputSchema:schema({panel,binding:{type:'string',pattern:'^[a-f0-9]{64}$'}}),
  annotations:fixed,_meta:{ui}}
const deployTools=[
  {name:'skylore_deploy_status',title:'读取待部署包',description:'List local packages for this panel only.',
    inputSchema:schema({panel}),annotations:fixed,_meta:{ui}},
  {name:'skylore_deploy',title:'确认本机部署或回退',description:'Apply selected local packages or roll back the last batch after explicit user confirmation.',
    inputSchema:{...schema({panel,op:{type:'string',enum:['apply','rollback']},revision:{type:'string',pattern:'^r[a-f0-9]{24}$'},
      ids:{type:'array',maxItems:2,minItems:1,uniqueItems:true,items:{type:'string',pattern:'^[a-f0-9]{16}$'}}}),required:['panel','op','revision']},
    annotations:{...fixed,readOnlyHint:false,destructiveHint:true},_meta:{ui}}
]
const tools=[
  {name:'skylore_task_archive',title:'归档或恢复任务',description:'Change task visibility in this project after a user click.',
    inputSchema:schema({panel,project:{type:'string'},task:{type:'string',minLength:1},archived:{type:'boolean'}}),
    annotations:{...fixed,readOnlyHint:false},_meta:{ui}},
  {name:'skylore_feedback',title:'反馈给 Project',description:'Submit one private note or an explicit acceptance on an open user item after an explicit click.',
    inputSchema:{type:'object',properties:schema({panel,project:{type:'string'},report:{type:'string'},request:{type:'string'},body:{type:'string',maxLength:4000},acceptance:{type:'boolean'}}).properties,
      additionalProperties:false,required:['panel','project','report','request','body']},
    annotations:{...fixed,readOnlyHint:false},_meta:{ui}},
  {name:'skylore_workspace',title:'读取工作区',description:'Read branch and HEAD for a registered workspace.',
    inputSchema:schema({panel,workspace:{type:'string'}}),annotations:fixed,_meta:{ui}},
  {name:'skylore_panel',title:'Skylore 1.0 看板',description:'Open the local Skylore 1.0 development board for the current Project session. No model messages.',
    inputSchema:{type:'object',properties:{},additionalProperties:false},annotations:fixed,
    _meta:{ui:{...ui,resourceUri:uri},'openai/ui':{entrypoints:[{type:'global'},{type:'thread'}]}}},
  {name:'skylore_sync',title:'读取看板',description:'Sync the open Skylore panel.',
    inputSchema:schema({panel,route:{type:'string',pattern:'^(view|close|wait/[0-9]{1,18})$'}}),
    annotations:fixed,_meta:{ui}},
  {name:'skylore_attach',title:'打开原会话',description:'Attach the selected interactive terminal after an explicit click.',
    inputSchema:{type:'object',properties:{panel,instance:{type:'string',pattern:'^[a-z0-9_-]{1,80}$'},revision:{type:'string',maxLength:96},
      window:{type:'string',enum:['system','terminal','ghostty']},
      reference:{type:'string',pattern:'^(original|[a-f0-9]{32})$'},mode:{type:'string',enum:['native','text']}},additionalProperties:false,required:['panel','instance','revision','window']},
    annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false},_meta:{ui}}
]
const ok=data=>({content:[],_meta:{skylore:data}})
const denied={isError:true,content:[{type:'text',text:'连接未确认，请重新打开 Skylore 1.0 看板。'}]}
const deniedHost={isError:true,content:[{type:'text',text:'当前 Codex 宿主未提供会话标识，无法确认 Project 看板。请在 Codex 桌面应用的会话中打开，并确认插件为最新版本。'}]}
const deniedBinding={isError:true,content:[{type:'text',text:'当前 Codex 会话没有可确认的唯一 Project 看板。请在已绑定的 Project 会话中打开，或在本会话内执行 skylore --project <Project> project-thread bind 完成绑定。'}]}
const deniedStale={isError:true,_meta:{skylore:{state:'stale'}},content:[{type:'text',text:'看板连接已失效：当前会话的 Project 绑定已变化或已打开新看板，请重新打开 Skylore 1.0 看板。'}]}
const deniedVersion={isError:true,_meta:{skylore:{state:'version'}},content:[{type:'text',
  text:'看板服务版本不一致，请关闭旧看板，稍后从当前安装重新打开 Skylore 1.0 看板。无需结束任务。'}]}
const exact=(obj,...keys)=>!!obj && typeof obj==='object'&&!Array.isArray(obj)&&
  Object.keys(obj).length===keys.length&&keys.every(k=>Object.hasOwn(obj,k))
// The Git bundle opts in at build time. Never take executable paths from webview input.
const gitEdition=true
const executable=home=>gitEdition
  ?process.platform==='win32'?join(process.env.LOCALAPPDATA,'Skylore/git/bin/skylore.exe'):join(home,'.local/share/skylore-git/bin/skylore')
  :join(home,'.local/bin/skylore')
const hostEnv=home=>gitEdition && process.platform==='win32'
  ?{HOME:home,USERPROFILE:home,LOCALAPPDATA:process.env.LOCALAPPDATA,APPDATA:process.env.APPDATA,
    SystemRoot:process.env.SystemRoot,PATH:join(process.env.SystemRoot,'System32'),TEMP:tmpdir(),TMP:tmpdir()}
  :{HOME:home,PATH:'/usr/bin:/bin:/usr/sbin:/sbin',TMPDIR:tmpdir(),LANG:'en_US.UTF-8'}
async function locate(signal,project,home,client){
  const env=hostEnv(home)
  // The local package verifier runs node --check. Reuse the plugin's Node
  // runtime without inheriting arbitrary PATH entries from the shell.
  if(client==='codex' && process.execPath.endsWith('/node')&&!process.execPath.includes(':'))env.PATH+=':'+dirname(process.execPath)
  let stdout
  try{
    ({stdout}=await run(executable(home),['--project',project,'board','--url-only'],
      {cwd:home,env,signal,timeout:13000,maxBuffer:1024}))
  }catch(error){
    // The version guard fails the lookup before any URL exists. Surface it as
    // a user-visible mismatch, never as raw stderr, an address or a retry.
    if(typeof error?.stderr==='string'&&error.stderr.includes('SKYLORE_BOARD_VERSION_MISMATCH'))
      throw Object.assign(Error('board version mismatch'),{versionMismatch:true})
    throw error
  }
  const url=stdout.trim()
  if(!/^http:\/\/127\.0\.0\.1:[0-9]{1,5}\/#[a-f0-9]{64}$/.test(url))throw Error('No local viewer')
  const [base,key]=url.split('#')
  return {base,key}
}
// Resolve the native session through the local read-only CLI. Only the host
// adapter's trusted session ID reaches this function; tool arguments and
// process environment are never consulted. Anything but one exact match denies.
async function resolve(client,threadId,signal){
  if(typeof threadId!=='string'||!threadId||threadId.length>256)return null
  const home=homedir()
  let stdout
  try{
    ({stdout}=await run(executable(home),['board-context','resolve','--client',client,'--session',threadId],
      {cwd:home,env:hostEnv(home),signal,timeout:8000,maxBuffer:2048}))
  }catch{return undefined}
  const text=stdout.trim()
  if(!text||text==='null')return null
  let found
  try{found=JSON.parse(text)}catch{return null}
  if(!exact(found,'project','generation')||typeof found.project!=='string'||!/^[a-z0-9_-]{1,80}$/.test(found.project)||
     typeof found.generation!=='string'||!/^[a-f0-9]{16}$/.test(found.generation))return null
  return {project:found.project,generation:found.generation}
}
export function viewer({client='codex'}={}){
  if(!['codex','dsh'].includes(client))throw Error('Unknown host client')
  const sessions=new Map()
  function issue(thread,found,previous){
    const id=randomBytes(24).toString('hex')
    sessions.set(id,{...found,thread,previous,until:Date.now()+900000,stop:new AbortController()})
    return ok(client==='codex'?{panel:id,binding:continuity(thread,found)}:{panel:id})
  }
  function drop(id){
    const s=sessions.get(id)
    if(s){s.stop.abort();sessions.delete(id)}
  }
  // Async boolean for host adapters that must decide whether to show the entry
  // before opening. Never returns or reveals binding details.
  async function canOpen(threadId,signal){
    try{return !!(await resolve(client,threadId,signal))}catch{return false}
  }
  async function handle(p,signal){
    try{
      const thread=p._meta?.threadId??null
      if(typeof thread!=='string'||!thread||thread.length>256)return deniedHost
      const a=p.arguments===undefined?{}:p.arguments
      for(const [id,s] of sessions)if(s.until<Date.now())drop(id)
      if(p.name==='skylore_panel'){
        // No project or session may be chosen through tool arguments.
        if(!exact(a)||sessions.size>=48)return denied
        const found=await resolve(client,thread,signal)
        if(!found||signal?.aborted)return deniedBinding
        for(const [id,s] of sessions)if(s.thread===thread)drop(id)
        return issue(thread,found)
      }
      if(client==='codex'&&p.name==='skylore_reconnect'){
        if(!exact(a,'panel','binding')||typeof a.panel!=='string'||!/^[a-f0-9]{48}$/.test(a.panel)||
            typeof a.binding!=='string'||!/^[a-f0-9]{64}$/.test(a.binding))return denied
        const found=await resolve(client,thread,signal)
        if(found===undefined||signal?.aborted)return denied
        if(!found||continuity(thread,found)!==a.binding)return deniedStale
        // Never displace a newer explicit open. Repeated requests after a
        // lost response reuse the same handle, without copying write state.
        for(const [id,live] of sessions){
          if(live.thread!==thread)continue
          if((id!==a.panel&&live.previous!==a.panel)||continuity(thread,live)!==a.binding)return deniedStale
          return ok({panel:id,binding:a.binding})
        }
        if(sessions.has(a.panel)||sessions.size>=48)return denied
        return issue(thread,found,a.panel)
      }
      const s=sessions.get(a?.panel)
      // Closing is always safe cleanup for its own thread, even after the
      // binding went away or the panel was already dropped. Another thread
      // can never close a panel it does not own.
      if(p.name==='skylore_sync'&&exact(a,'panel','route')&&a.route==='close'){
        if(s&&s.thread!==thread)return denied
        drop(a.panel);return ok({closed:true})
      }
      if(!s||s.thread!==thread)return denied
      let route,body
      if(p.name==='skylore_sync'&&exact(a,'panel','route')&&typeof a.route==='string'&&
           /^(view|wait\/[0-9]{1,18})$/.test(a.route)){
        route=a.route
      }else if(client==='codex'&&s.members&&p.name==='skylore_deploy_status'&&exact(a,'panel')){
        route='deploy'
        body=JSON.stringify({op:'status'})
      }else if(client==='codex'&&p.name==='skylore_deploy'&&s.deploy&&a.revision===s.deploy.revision){
        // Only accept the opaque ids offered to this panel. Rust rechecks the
        // revision, package integrity and rollback state under its own lock.
        if(a.op==='apply'&&exact(a,'panel','op','revision','ids')&&Array.isArray(a.ids)&&
            a.ids.length>=1&&a.ids.length<=2&&a.ids.every(id=>s.deploy.allowed.has(id))&&
            new Set(a.ids.map(id=>s.deploy.allowed.get(id))).size===a.ids.length){
          body=JSON.stringify({op:'apply',revision:a.revision,ids:a.ids})
        }else if(a.op==='rollback'&&exact(a,'panel','op','revision')&&s.deploy.rollback){
          body=JSON.stringify({op:'rollback',revision:a.revision})
        }else return denied
        route='deploy'
        s.deploy=null
      }else if(p.name==='skylore_feedback'&&exact(a,'panel','project','report','request','body',...('acceptance' in a?['acceptance']:[]))&&a.project===s.project&&
         typeof a.report==='string'&&s.items?.has(a.report)&&typeof a.request==='string'&&/^[a-f0-9-]{36}$/.test(a.request)&&
         typeof a.body==='string'&&a.body.length<=4000&&(!('acceptance' in a)||a.acceptance===true)&&
         // Acceptance carries no free text; ordinary feedback keeps a non-empty body.
         (a.acceptance===true?a.body==='':a.body.trim().length>0)){
        route='feedback'
        body=JSON.stringify({project:s.project,report:a.report,request:a.request,body:a.body,...(a.acceptance===true?{acceptance:true}:{})})
      }else if(p.name==='skylore_task_archive'&&exact(a,'panel','project','task','archived')&&
          a.project===s.project&&typeof a.task==='string'&&s.tasks?.has(a.task)&&typeof a.archived==='boolean'){
        route='task-archive'
        body=JSON.stringify({project:s.project,task:a.task,archived:a.archived})
      }else if(p.name==='skylore_workspace'&&exact(a,'panel','workspace')&&typeof a.workspace==='string'&&s.workspaces?.has(a.workspace)){
        route='workspace'
        body=JSON.stringify({workspace:a.workspace})
      }else if(p.name==='skylore_attach'&&!a.command&&!a.path&&!a.args&&(!Object.hasOwn(a,'mode')||['native','text'].includes(a.mode))&&exact(a,'panel','instance','revision','window',...('mode' in a?['mode']:[]),...('reference' in a?['reference']:[]))&&
          ('reference' in a ? a.mode==='native'&&typeof a.reference==='string'&&s.history?.get(JSON.stringify([a.instance,a.reference]))===a.revision : s.members?.get(a.instance)===a.revision)&&
          typeof a.instance==='string'&&/^[a-z0-9_-]{1,80}$/.test(a.instance)&&typeof a.revision==='string'&&a.revision.length<=96&&
          ['system','terminal','ghostty'].includes(a.window)){
        route='open'
        body=JSON.stringify({instance:a.instance,revision:a.revision,window:a.window,...(a.reference?{reference:a.reference}:{}),...(a.mode?{mode:a.mode}:{})})
      }else return denied
      // Every read, feedback and operation re-verifies the same binding
      // generation. A rebind, unbind or switch drops the panel first.
      const before=await resolve(client,thread,signal)
      if(before===undefined||signal?.aborted)return denied
      if(!before||before.project!==s.project||before.generation!==s.generation){drop(a.panel);return deniedStale}
      s.until=Date.now()+900000
      const abort=AbortSignal.any([signal??new AbortController().signal,s.stop.signal,AbortSignal.timeout(18500)])
      // Reads and wait polls may re-acquire the same project's board address
      // after the listener's on-demand process exits; operations still need a
      // live address that was confirmed by a prior view.
      if(!s.host && route!=='view' && !(route.startsWith('wait/') && s.items))return denied
      s.host??=locate(abort,s.project,homedir(),client)
      let r
      try{
        const {base,key}=await s.host
        r=await fetch(base+route,{method:'POST',headers:{'X-Skylore':key},body,redirect:'error',signal:abort})
      }catch(error){
        // A failed lookup is never cached; the next call tries again.
        s.host=null
        // The CLI refuses a listener whose version it cannot confirm. Map that
        // to the explicit user-visible mismatch instead of a bare denial; the
        // raw stderr, address and key never reach the model or the panel.
        if(error?.versionMismatch)return deniedVersion
        return denied
      }
      if(!r.ok){if(r.status===403)s.host=null;return denied}
      const result=await r.json()
      if(sessions.get(a.panel)!==s||abort.aborted)return denied
      // A late response is dropped if the binding changed while it was in flight.
      const after=await resolve(client,thread,signal)
      if(after===undefined||signal?.aborted)return denied
      if(!after||after.project!==s.project||after.generation!==s.generation||sessions.get(a.panel)!==s||abort.aborted){drop(a.panel);return deniedStale}
      if(route==='deploy'){
        s.deploy=null
        if(!result.error){
          if(!/^r[a-f0-9]{24}$/.test(result.revision)||!Array.isArray(result.candidates))return denied
          const allowed=new Map(result.candidates.filter(c=>c.compatible===true&&/^[a-f0-9]{16}$/.test(c.id)&&
            ['codex','core'].includes(c.component)).map(c=>[c.id,c.component]))
          s.deploy={revision:result.revision,allowed,rollback:!!result.rollback}
        }
      }
      if(route==='view'){
        if(result.project!==s.project)return denied
        s.tasks=new Set([...(result.organization?.tasks||[]).map(t=>t.id),...(result.events||[]).map(e=>e.task),
          ...(result.progress||[]).map(p=>p.task),...(result.archived_tasks||[])].filter(Boolean))
        s.items=new Set((result.attention||[]).filter(i=>i.target==='user').map(i=>i.report))
        s.workspaces=new Set((result.organization?.workspaces||[]).map(w=>w.id))
        s.history=new Map(result.members.flatMap(m=>(m.conversations||[]).filter(c=>c.native_open?.available).map(c=>[JSON.stringify([m.id,c.reference]),c.revision])))
        s.members=new Map(result.members.filter(x=>x.live||x.can_resume).map(x=>[x.id,x.revision]))
      }
      return ok({data:result})
    }catch{return denied}
  }
  return {tools:client==='codex'?[...tools,reconnectTool,...deployTools]:tools,resource,handle,canOpen,dispose:()=>{for(const id of sessions.keys())drop(id)},read:()=>({contents:[{...resource,
    text:readFileSync(new URL('./panel.html',import.meta.url),'utf8'),
    _meta:{ui:{csp:{resourceDomains:[],connectDomains:[]}}}}]})}
}
