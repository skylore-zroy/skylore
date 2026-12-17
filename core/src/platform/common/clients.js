'use strict'
const platform=require('..')
const {check,error,codeOf}=require('./errors')

// Allow an OS-03 runtime to boot fixtures before the Windows client module
// is installed. A real lookup must never fall back to another host's PATH.
function clientBackend(backend){
  for(const method of ['findCLI','executable','spawnClient'])
    check(typeof backend[method]==='function','CLIENTS_UNAVAILABLE')
  return backend
}
const findCLI=name=>clientBackend(platform).findCLI(name)
const executable=file=>clientBackend(platform).executable(file)

async function startClient(exe,args,{cwd,home,onChild,group=true},run=child=>child){
  const env={...process.env,...(home?{CODEX_HOME:home}:{})}
  const child=clientBackend(platform).spawnClient(exe,args,{
    cwd,env,stdio:'pipe',shell:false,windowsHide:true,group
  })
  if(child.pid){
    let failed=false
    try{failed=platform.trackChild?.(child)===null}catch{failed=true}
    // Register even an unverified handle so the worker can account for it
    // until close. A failed capture never authorizes a PID-only fallback.
    try{onChild?.(child)}catch{failed=true}
    if(failed){
      child.on('error',()=>{})
      child.stdin.on('error',()=>{})
      child.stdin.end()
      child.stdout?.resume()
      child.stderr?.resume()
      await stopClient(child,{group})
      throw error('CLIENT_TRACK_FAILED')
    }
  }
  // Install protocol/error listeners synchronously, before a failed spawn
  // can emit its asynchronous error event.
  return run(child)
}

function ended(child,group){
  if(group&&platform.activeGroup?.(child))return false
  return !child.pid||child.exitCode!=null||child.signalCode!=null
}
function waitForExit(child,ms,group){
  if(ended(child,group))return Promise.resolve(true)
  return new Promise(resolve=>{
    const done=()=>{
      clearTimeout(timer)
      child.off('close',done)
      resolve(ended(child,group))
    }
    const timer=setTimeout(done,ms)
    child.once('close',done)
  })
}
// A Windows tree operation may still be checking descendants after the
// direct child exited. Always await the result before reporting success.
async function stopClient(child,{group=true,grace=0,forceAfter=1600}={}){
  if(ended(child,group)||grace&&await waitForExit(child,grace,group))return
  for(const signal of ['SIGTERM','SIGKILL']){
    let result
    try{result=await platform.terminate(child,signal,group)}
    catch(e){if(e?.code!=='ESRCH')throw Object.assign(error('STOP_FAILED'),{reason:codeOf(e)})}
    check(result!==false&&result?.ok!==false&&result?.rootGone!==false&&!result?.errors?.length,'STOP_FAILED')
    if(await waitForExit(child,forceAfter,group))return
  }
  throw error('STOP_FAILED')
}
module.exports={clientBackend,findCLI,executable,startClient,stopClient}
