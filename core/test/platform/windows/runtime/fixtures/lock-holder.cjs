'use strict'
// Child fixture for lock contention/crash tests.
// argv: mode(sim|sim-race|native) file instanceId holdMs
const path=require('node:path')
const fs=require('node:fs')
const runtime=require('../../../../../src/platform/windows/runtime')
const {createSimulatedAdapter}=require('../support.cjs')
const mode=process.argv[2]
const file=process.argv[3]
const instanceId=process.argv[4]
const holdMs=Number(process.argv[5]||0)
const barrier=process.argv[6]
if(barrier){
  fs.writeFileSync(path.join(barrier,'ready-'+instanceId),'1')
  const wait=new Int32Array(new SharedArrayBuffer(4))
  const go=path.join(barrier,'go')
  const deadline=Date.now()+10000
  while(!fs.existsSync(go)&&Date.now()<deadline)Atomics.wait(wait,0,0,5)
  if(!fs.existsSync(go)){
    console.log(JSON.stringify({ok:false,code:'BARRIER_TIMEOUT'}))
    process.exit(5)
  }
}
let adapter
if(mode==='sim'){
  adapter=createSimulatedAdapter().adapter
}else if(mode==='sim-race'){
  adapter=createSimulatedAdapter().adapter
  // In the simulated cross-process race every existing lock owner is treated
  // as alive; this mirrors real Windows where the owner PID is observable.
  const original=adapter.processInfo
  adapter.processInfo=pid=>original(pid)||{pid,parentPid:1,creationTime:'1000',name:'sim-other'}
}else if(mode==='sim-stale-race'){
  // argv: mode file instanceId holdMs barrier stalePid -> stalePid is argv[7].
  const stalePid=Number(process.argv[7])
  if(!Number.isInteger(stalePid)||stalePid<=1){
    console.log(JSON.stringify({ok:false,code:'INVALID_STALE_PID'}))
    process.exit(2)
  }
  adapter=createSimulatedAdapter().adapter
  // The stale owner PID exited and is verified gone in every contender (not a
  // reused live PID); any other PID (including a live winner in a sibling
  // process) is treated as alive with the default creation time, mirroring an
  // observable Windows process table.
  const original=adapter.processInfo
  adapter.processInfo=pid=>{
    if(pid===stalePid)return null
    return original(pid)||{pid,parentPid:1,creationTime:'1000',name:'sim-other'}
  }
}else if(mode==='native'){
  adapter=runtime.adapters.defaultAdapter()
}else{
  console.log(JSON.stringify({ok:false,code:'INVALID_MODE'}))
  process.exit(2)
}
try{
  if(mode==='sim-stale-race'&&adapter.processInfo(Number(process.argv[7]))!==null){
    console.log(JSON.stringify({ok:false,code:'STALE_OWNER_NOT_GONE'}))
    process.exit(2)
  }
  const lock=runtime.lock.acquire({
    file,home:path.dirname(file),instanceId,adapter,retries:4
  })
  const extra=mode==='sim-stale-race'?{staleOwnerGone:true,stalePid:Number(process.argv[7])}:{}
  console.log(JSON.stringify({ok:true,pid:process.pid,record:lock.record,...extra}))
  const finish=()=>{
    const released=lock.release()
    process.exit(released?0:4)
  }
  if(!Number.isFinite(holdMs)||holdMs<=0)setTimeout(finish,60000)
  else setTimeout(finish,holdMs)
}catch(e){
  console.log(JSON.stringify({ok:false,code:runtime.errors.codeOf(e)}))
  process.exitCode=3
}
