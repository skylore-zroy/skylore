// Desktop-only DSH service. Subscribe to Skylore's local read channel. The
// board can be closed or absent. Never start a second writer with headless.
import fs from 'node:fs'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {setTimeout as sleep} from 'node:timers/promises'
import local from './local.js'
import client from './rpc-client.js'
import wake from './project-wake.js'

export const name='skylore-project-wake'
export const inject=['agents','sessions','sessionController','workspaceRegistry']

export async function notify(ctx,thread,text,signal,kinds=[]){
  if(!wake.dshId(thread)||signal.aborted)return 'unavailable'
  const archived=()=>ctx.workspaceRegistry.archivedSessionIds.includes(thread)
  // A reversible resolution failure is safe to retry. After followup starts
  // the outcome may be ambiguous, so never retry admission or switch sessions.
  let agent
  for(const ms of [0,400,1600]){
    if(ms)await sleep(ms,undefined,{signal})
    if(archived()||signal.aborted)return 'unavailable'
    try{
      const result=await ctx.sessionController.resolveAgent(thread)
      if(result.error){
        if(result.error.code==='session/not-found'||result.error.code==='session/subagent-ownership')return 'unavailable'
        continue
      }
      agent=result.agent
      if(agent)break
    }catch{}
  }
  if(signal.aborted||!agent||agent.id!==thread||agent.session?.header?.id!==thread||
     ctx.agents.get(thread)!==agent||agent.session.header.delegationDepth>0||archived())return 'unavailable'
  // Next-step input wakes an idle session too. It does not cancel the current
  // model request or tool. Never re-submit if admission may already have happened.
  const urgent=kinds.some(kind=>kind==='critical'||kind==='decision')
  const message=Object.freeze({role:'user',id:randomUUID(),source:Object.freeze({kind:'schedule'}),
    content:Object.freeze([Object.freeze({type:'text',text})])})
  try{
    if(urgent&&typeof agent.steer==='function')agent.steer(message)
    else agent.followup(message)
    return await ctx.sessions.flush(agent.session)?'queued':'queued_warning'
  }catch{return 'unknown'}
}

export function listen(ctx,{home=local.defaultHome(),rpc=client.rpc,fixture=false}={}){
  // Do not initialize a runtime when only the desktop application is open.
  const lifetime=new AbortController(),signal=lifetime.signal
  let watcher,waiter,pending=false,health,lastState
  const record=state=>{
    if(!health||lastState===state)return
    try{
      local.writeJSON(health,{pid:process.pid,state,at:Date.now(),urgentDelivery:'next-step'})
      lastState=state
    }catch{}
  }
  const request=(...args)=>rpc({home,fixture,signal},...args)
  const monitor=new wake.Monitor(home,
    (project,taskId)=>request('task.read',{taskId},project.projectId,project.workerEpoch),
    (_,thread,text,kinds)=>ctx.agents.withoutInitiator(()=>notify(ctx,thread,text,signal,kinds)),'dsh')
  function interrupt(){
    pending=true
    waiter?.abort()
  }
  const cleanup=()=>{
    lifetime.abort()
    watcher?.close()
    interrupt()
    record('stopped')
  }
  async function run(){
    while(!signal.aborted){
      try{
        local.privateDir(home,false)
        health=path.join(home,'dsh-listener.json')
        const dir=local.privateDir(wake.directory(home,'dsh'))
        if(!watcher){
          watcher=fs.watch(dir,{persistent:false},(event,file)=>{
            if(!file||file.endsWith('.json'))interrupt()
          })
          watcher.on('error',()=>{watcher?.close();watcher=undefined;interrupt()})
        }
        pending=false
        record('ready')
        if(!fs.readdirSync(dir).some(f=>f.endsWith('.json'))){
          waiter=new AbortController()
          await sleep(30000,undefined,{signal:waiter.signal}).catch(()=>{})
          waiter=undefined
          continue
        }
        let frame=await request('status.read')
        const instance=frame.instanceId
        while(!signal.aborted&&frame.state==='ready'&&frame.instanceId===instance){
          pending=false
          monitor.error=undefined
          await monitor.scan(frame.projects)
          if(signal.aborted)return
          record(monitor.error||'ready')
          if(pending)break
          const old=frame.cursor.seq
          waiter=new AbortController()
          try{
            frame=await rpc({home,fixture,signal:waiter.signal},'events.subscribe',{cursor:frame.cursor})
          }catch(e){if(!pending)throw e;break}
          finally{waiter=undefined}
          if(old!==frame.cursor.seq)await sleep(300,undefined,{signal})
        }
      }catch(e){
        if(signal.aborted)return
        record(['ENOENT','ECONNREFUSED','OFFLINE'].includes(e.code)?'offline':local.codeOf(e))
      }
      if(!signal.aborted)await sleep(pending?100:4000,undefined,{signal}).catch(()=>{})
    }
  }
  void run().catch(()=>record('LISTENER_FAILED'))
  return cleanup
}
export function apply(ctx){
  ctx.effect(()=>listen(ctx))
}
