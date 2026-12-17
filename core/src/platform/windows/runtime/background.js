'use strict'
// Start the user-level controller detached from the caller, verify the
// process identity (PID + CreationDate), wait for readiness, and on timeout
// reclaim only the process tree whose identity was captured after spawn.
const {check,error,codeOf}=require('./errors')
const {assertWindows,defaultAdapter}=require('./adapters')
const processTree=require('./process')

async function startBackground({
  command,args=[],cwd,env,
  adapter=defaultAdapter(),timeoutMs=20000,pollMs=80,
  probe,sleep,now=Date.now
}={}){
  assertWindows(adapter)
  check(typeof command==='string'&&command.length>0,'COMMAND_REQUIRED')
  check(Array.isArray(args)&&args.every(x=>typeof x==='string'),'INVALID_ARGS')
  const sleepFn=sleep||(ms=>adapter.sleep(ms))
  const child=adapter.spawnDetached(command,args,{cwd,env})
  check(child&&Number.isInteger(child.pid)&&child.pid>1,'SPAWN_FAILED')
  if(typeof child.unref==='function')child.unref()

  let processStart=null
  function captureIdentity(){
    let info
    try{info=adapter.processInfo(child.pid)}
    catch{return null}
    if(!info||info.pid!==child.pid)return null
    const start=processTree.normalizeStart(info.creationTime)
    return start||null
  }
  processStart=captureIdentity()
  for(let i=0;!processStart&&i<4;i++){
    await sleepFn(25)
    processStart=captureIdentity()
  }

  let ready=true,lastError=null
  if(typeof probe==='function'){
    ready=false
    const deadline=now()+timeoutMs
    while(now()<deadline){
      try{
        if(await probe({pid:child.pid,processStart})){ready=true;break}
      }catch(e){lastError=e}
      await sleepFn(Math.min(pollMs,Math.max(10,deadline-now())))
    }
  }
  if(!ready){
    let cleanup={attempted:false}
    if(processStart){
      try{
        cleanup={attempted:true,...await processTree.terminateTree({
          pid:child.pid,processStart,adapter,timeoutMs:4000,pollMs:80,now
        })}
      }catch(e){
        cleanup={attempted:true,ok:false,reason:codeOf(e)}
      }
    }
    const failure=error('START_TIMEOUT',lastError||undefined)
    failure.lastError=lastError?codeOf(lastError):null
    failure.pid=child.pid
    failure.processStart=processStart
    failure.ready=false
    failure.cleanup=cleanup
    throw failure
  }
  if(!processStart){
    // Without CreationDate the child cannot be safely reclaimed later.
    const failure=error('PROCESS_UNKNOWN')
    failure.pid=child.pid
    failure.processStart=null
    failure.ready=ready
    throw failure
  }
  return {
    pid:child.pid,processStart,ready:true,
    async stop(options={}){
      return processTree.terminateTree({
        pid:child.pid,processStart,adapter,...options
      })
    }
  }
}

module.exports={startBackground}
