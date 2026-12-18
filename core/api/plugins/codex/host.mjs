// Temporary Codex profile for the local launcher and integration probes.
import { spawn, execFileSync } from 'node:child_process'
import { createInterface } from 'node:readline'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync, realpathSync, symlinkSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { once } from 'node:events'

export const root = fileURLToPath(new URL('.', import.meta.url))
export const dist = existsSync(join(root,'marketplace/.agents/plugins/marketplace.json')) ? root : resolve(root,'../../dist/codex')
export const pluginId = 'skylore-board@skylore-board-local'

export function isolated() {
  const base=mkdtempSync('/private/tmp/sky06-')
  const folder = path => {
    const dir = join(base,path)
    mkdirSync(dir,{recursive:true,mode:0o700})
    return dir
  }
  const env = { HOME:base, TMPDIR:folder('tmp'), CODEX_HOME:folder('codex'), PATH:process.env.PATH,
    LANG:'en_US.UTF-8', XDG_CACHE_HOME:folder('cache'), XDG_CONFIG_HOME:folder('config') }
  return {base,folder,env,clean:()=>rmSync(base,{recursive:true,force:true})}
}

export async function stop(child) {
  if (!child?.pid || child.exitCode!==null || child.signalCode!==null) return
  const exit=once(child,'exit')
  child.stdin?.end()
  const term=setTimeout(()=>child.kill('SIGTERM'),500)
  const kill=setTimeout(()=>child.kill('SIGKILL'),6000)
  try {await exit} finally {clearTimeout(term);clearTimeout(kill)}
}

function client(child) {
  let serial=0
  const pending=new Map(), methods=[]
  const lines=createInterface({input:child.stdout})
  const send=msg=>child.stdin.write(JSON.stringify(msg)+'\n')
  child.stdin.on('error',()=>{})
  lines.on('line',line=>{
    let m
    try {m=JSON.parse(line)} catch {return}
    if (m.method || !pending.has(m.id)) return
    const {resolve,reject,method,timer}=pending.get(m.id)
    pending.delete(m.id)
    clearTimeout(timer)
    if (m.error) reject(new Error(method+' rejected'))
    else resolve(m.result)
  })
  const end=()=>{
    for (const p of pending.values()) {clearTimeout(p.timer);p.reject(new Error('Codex stopped'))}
    pending.clear()
  }
  child.on('exit',end)
  child.on('error',end)
  function call(method,params) {
    methods.push(method)
    return new Promise((resolve,reject)=>{
      const id=++serial
      const timer=setTimeout(()=>{pending.delete(id);reject(new Error(method+' timed out'))},35000)
      pending.set(id,{timer,resolve,reject,method})
      send({id,method,params})
    })
  }
  return {call,methods,notify:method=>send({method})}
}

// Use one ephemeral thread for routing, never a turn, login or existing conversation.
export async function launch(run, workspace, {runtime,cliPath,fixture=false,market=join(dist,'marketplace')}) {
  workspace=realpathSync.native(workspace)
  const cwd=run.base
  symlinkSync(realpathSync.native(cliPath),join(run.folder('.local/bin'),'skylore-team'))
  const program=process.env.CODEX_BIN || 'codex'
  const options={cwd,env:run.env}
  const cli=(...args)=>{
    try {return execFileSync(program,args,{...options,encoding:'utf8',timeout:25000,stdio:['ignore','pipe','pipe']})}
    catch {throw Error('Codex CLI failed at '+args.slice(0,2).join(' '))}
  }
  const version=cli('--version').trim()
  cli('plugin','marketplace','add',market)
  const installed=JSON.parse(cli('plugin','add',pluginId,'--json'))
  if (installed.pluginId!==pluginId || !JSON.parse(cli('plugin','list','--json')).installed.some(p=>p.pluginId===pluginId && p.enabled))
    throw Error('Local plugin was not enabled')
  const child=spawn(program,['app-server','--stdio'],{...options,stdio:['pipe','pipe','ignore']})
  const io=client(child)
  try {
    await io.call('initialize',{clientInfo:{name:'skylore_local_board',version:'1.0.0'},capabilities:{experimentalApi:true}})
    io.notify('initialized')
    const {thread}=await io.call('thread/start',{cwd:workspace,ephemeral:true})
    const threadId=thread.id
    if (!threadId || !thread.cwd || realpathSync.native(thread.cwd)!==workspace) throw Error('Workspace mismatch')
    const binding={thread:createHash('sha256').update(threadId).digest('hex'),workspace,runtime:resolve(runtime),fixture}
    writeFileSync(join(run.base,'.skylore-board.json'),JSON.stringify(binding),{mode:0o600,flag:'wx'})
    const {data}=await io.call('mcpServerStatus/list',{threadId})
    const row=data.find(r=>r.pluginId===pluginId && r.tools?.skylore_board)
    if (!row) throw Error('Local MCP tool unavailable')
    const server=row.name, tool=row.tools.skylore_board
    const uri=tool._meta?.ui?.resourceUri
    if (uri!=='ui://skylore-board/tasks-v1.html') throw Error('Unexpected resource URI')
    const {contents}=await io.call('mcpServer/resource/read',{threadId,server,uri})
    if (contents[0]?.mimeType!=='text/html;profile=mcp-app') throw Error('Unexpected resource type')
    const read=(taskIds=[])=>io.call('mcpServer/tool/call',{threadId,server,tool:tool.name,arguments:{taskIds}})
    return {resource:contents[0],read,tool,version,methods:io.methods,close:()=>stop(child)}
  } catch (error) {await stop(child);throw error}
}
