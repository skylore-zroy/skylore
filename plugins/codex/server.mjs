import {viewer} from './panel-v1/entry.mjs'
const skylore=viewer()
import {createInterface} from 'node:readline'
const jsonError=(code,message)=>({code,message})
const invalid=()=>jsonError(-32602,'Invalid board request')
async function route({method,params={}},signal) {
  if (!params || typeof params!=='object' || Array.isArray(params)) throw invalid()
  switch (method) {
    case 'initialize': return {
      protocolVersion:['2024-11-05','2025-03-26','2025-06-18','2025-11-25'].includes(params.protocolVersion)
        ?params.protocolVersion:'2025-11-25',
      serverInfo:{name:'skylore-board',version:'1.0.0'},capabilities:{tools:{},resources:{}}
    }
    case 'ping':return {}
    case 'tools/list':return {tools:skylore.tools}
    case 'resources/list':return {resources:[skylore.resource]}
    case 'resources/templates/list':return {resourceTemplates:[]}
    case 'resources/read':
      if(params.uri===skylore.resource.uri)return skylore.read()
      throw jsonError(-32002,'Unknown resource')
    case 'tools/call':
      if(!skylore.tools.some(t=>t.name===params.name))throw invalid()
      return skylore.handle(params,signal)
    default:throw jsonError(-32601,'Method not found')
  }
}

const running=new Map()
function shutdown() {for (const job of running.values()) job.abort();skylore.dispose()}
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
