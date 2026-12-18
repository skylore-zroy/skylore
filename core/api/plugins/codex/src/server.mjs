import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { createInterface } from 'node:readline'
import { createBoard, createCliGateway } from './data/index.mjs'
import { id } from './data/project.mjs'

const uri='ui://skylore-board/tasks-v1.html', mimeType='text/html;profile=mcp-app'
const html=readFileSync(new URL('./widget.html',import.meta.url),'utf8')
const resource={uri,mimeType,name:'Skylore 任务看板'}
const tool={
  name:'skylore_board',title:'Skylore 任务看板',
  description:'Read the selected Skylore workspace. Omit taskIds for the directory, or expand up to two listed tasks.',
  inputSchema:{type:'object',additionalProperties:false,properties:{
    taskIds:{type:'array',maxItems:2,uniqueItems:true,items:{type:'string',minLength:1,maxLength:192}}
  }},
  annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
  _meta:{ui:{resourceUri:uri}}
}
const jsonError=(code,message)=>({code,message})
const invalid=()=>jsonError(-32602,'Invalid board request')
const unavailable=reason=>({isError:true,content:[{type:'text',text:reason==='scope'?
  '未绑定当前工作区。请用本地看板启动器重新打开。':'当前项目不可用。请检查工作区与连接后刷新。'}],
  structuredContent:{status:reason}})
const home=homedir(), file=join(home,'.skylore-board.json')
const digest=s=>createHash('sha256').update(s).digest('hex')
let binding, pinned
// One process per isolated Codex session. The host creates this binding only after thread/start.
// Never trust the MCP process cwd (the plugin cache), a path argument or a project chosen by a tool.
function scope(threadId) {
  try {
    if (typeof threadId!=='string' || !threadId) return null
    const stat=lstatSync(file)
    if (!stat.isFile() || stat.uid!==process.getuid() || stat.mode&0o077 || stat.size>16384) return null
    const raw=readFileSync(file,'utf8')
    if (binding && digest(raw)!==binding) return null
    const row=JSON.parse(raw)
    if (row.thread!==digest(threadId) || !isAbsolute(row.workspace) ||
        realpathSync.native(row.workspace)!==row.workspace || !isAbsolute(row.runtime) ||
        typeof row.fixture!=='boolean') return null
    binding=digest(raw)
    return row
  } catch { return null }
}

function display(view) {
  const labels={running:'执行中',waiting:'等待',attention:'需关注',ended:'已结束',unknown:'未知'}
  const summary=view.tasks.slice(0,10).map(t=>(t.displayNo || '编号待核实')+' '+(t.phase==='delivery_ready'?'待交付':labels[t.state]))
  const state=view.connection==='ready'?'本地只读快照':'当前状态未知'
  const text=[state,'目录'+(view.coverage==='complete'?'':'可能不完整，已列出')+view.tasks.length+' 项',...summary].join(' · ')
  // Detailed display fields travel only in widget metadata. No raw responses, paths or thread IDs.
  return {content:[{type:'text',text}],structuredContent:{status:view.connection,count:view.tasks.length},
    _meta:{skyloreView:view}}
}

async function read(params,signal) {
  const args=params.arguments===undefined?{}:params.arguments
  if (params.name!==tool.name || !args || typeof args!=='object' || Array.isArray(args) ||
      Object.keys(args).some(k=>k!=='taskIds')) throw invalid()
  const selected=args.taskIds===undefined?[]:args.taskIds
  if (!Array.isArray(selected) || selected.length>2 || selected.some(k=>!id(k)) ||
      new Set(selected).size!==selected.length) throw invalid()
  const threadId=params._meta?.threadId
  const row=scope(threadId)
  if (!row) return unavailable('scope')
  const gateway=createCliGateway({cliPath:join(home,'.local/bin/skylore-team'),home:row.runtime,fixture:row.fixture,
    env:{HOME:home,PATH:process.env.PATH,TMPDIR:process.env.TMPDIR}})
  const board=createBoard(gateway)
  const close=()=>board.close()
  signal.addEventListener('abort',close,{once:true})
  try {
    const project=await gateway.resolveProject(row.workspace,{signal})
    if (!project) return unavailable('offline')
    if (pinned && project!==pinned) return unavailable('scope')
    pinned=project
    let view=await board.sync(project)
    if (view?.connection==='ready') {
      if (selected.some(k=>!view.tasks.some(t=>t.taskId===k))) throw invalid()
      if (selected.length) {
        await Promise.all(selected.map(k=>board.expandTask(project,k)))
        view=board.view(project)
      }
    }
    if (!view || signal.aborted || view.projectId!==project || !view.syncedAt) return unavailable('offline')
    if (!scope(threadId)) return unavailable('scope')
    const end=await gateway.resolveProject(row.workspace,{signal})
    if (end!==project) return unavailable(end?'scope':'offline')
    return display(view)
  } catch (e) {
    if (e?.code===-32602) throw invalid()
    return unavailable('offline')
  } finally {
    signal.removeEventListener('abort',close)
    board.close()
  }
}

async function route({method,params={}},signal) {
  if (!params || typeof params!=='object' || Array.isArray(params)) throw invalid()
  switch (method) {
    case 'initialize': return {
      protocolVersion:['2024-11-05','2025-03-26','2025-06-18','2025-11-25'].includes(params.protocolVersion)
        ?params.protocolVersion:'2025-11-25',
      serverInfo:{name:'skylore-board',version:'1.0.0'},capabilities:{tools:{},resources:{}}
    }
    case 'ping':return {}
    case 'tools/list':return {tools:[tool]}
    case 'resources/list':return {resources:[resource]}
    case 'resources/templates/list':return {resourceTemplates:[]}
    case 'resources/read':
      if (params.uri!==uri) throw jsonError(-32002,'Unknown resource')
      return {contents:[{uri,mimeType,text:html,_meta:{ui:{prefersBorder:true,csp:{connectDomains:[],resourceDomains:[]}}}}]}
    case 'tools/call':return read(params,signal)
    default:throw jsonError(-32601,'Method not found')
  }
}

const running=new Map()
function shutdown() {for (const job of running.values()) job.abort()}
const lines=createInterface({input:process.stdin})
lines.on('close',shutdown)
process.once('SIGTERM',()=>{shutdown();lines.close();process.stdin.destroy()})
const send=(id,body)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,...body})+'\n')
async function request(msg) {
  const controller=new AbortController()
  running.set(msg.id,controller)
  const timer=setTimeout(()=>controller.abort(),20000)
  try {
    const result=await route(msg,controller.signal)
    if (running.has(msg.id)) send(msg.id,{result})
  } catch (e) {
    const error=[-32601,-32602,-32002].includes(e?.code) ? e : jsonError(-32603,'Board unavailable')
    send(msg.id,{error})
  } finally {
    clearTimeout(timer)
    running.delete(msg.id)
  }
}
lines.on('line',line=>{
  let msg
  try {msg=JSON.parse(line)} catch {send(null,{error:jsonError(-32700,'Parse error')});return}
  if (msg?.jsonrpc!=='2.0' || typeof msg.method!=='string') {
    send(null,{error:jsonError(-32600,'Invalid request')});return
  }
  if (msg.id===undefined) {
    if (msg.method==='notifications/cancelled') running.get(msg.params?.requestId)?.abort()
    return
  }
  if (!['string','number'].includes(typeof msg.id) || running.has(msg.id)) {
    send(null,{error:jsonError(-32600,'Invalid request')});return
  }
  void request(msg)
})
