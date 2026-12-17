'use strict'
// OS-03-wire controller lifecycle. Wires the OS-01 contract methods into the
// shared daemon flow: private home -> controller.lock (home/instance/process
// creation time) -> named-pipe listen -> private runtime.json -> authenticated
// request/receipt/status -> quit/exit cleanup. The shared daemon keeps its own
// Supervisor; this module only owns endpoint, lock and exit paths and never
// loads l0/local.js, Store, Host or connect.js.
const fsDefault=require('node:fs')
const {randomUUID,randomBytes}=require('node:crypto')
const {check,error,codeOf}=require('../../common/errors')
const pipe=require('../runtime/pipe')
const security=require('../runtime/security')
const {defaultAdapter}=require('../runtime/adapters')
const {validInstanceId,validSecret}=require('./record')

async function createController({
  home,instanceId=randomUUID(),secret=randomBytes(32).toString('hex'),
  fixture=false,dock=false,adapter,contract,netImpl,dispatch,
  installExitCleanup=false,requestTimeoutMs=35000,now=Date.now,
  endpointName='runtime.json',lockName='controller.lock'
}={}){
  check(typeof home==='string'&&home.length>0&&!home.includes('\0'),'INVALID_HOME')
  check(validInstanceId(instanceId),'INVALID_INSTANCE')
  check(validSecret(secret),'INVALID_SECRET')
  check(typeof fixture==='boolean'&&typeof dock==='boolean','INVALID_OPTIONS')
  check(typeof contract==='object'&&typeof contract.privateDir==='function'&&
    typeof contract.exclusively==='function'&&typeof contract.listen==='function'&&
    typeof contract.validateEndpoint==='function','INVALID_PLATFORM')
  const adapterRef=adapter||contract._adapter||defaultAdapter()
  const fs=adapterRef.fs||fsDefault
  const p=adapterRef.path
  const pid=process.pid
  const sockets=new Set()
  let server
  let release
  let resolvedHome
  let record
  let state='starting'
  let seq=0
  let quit
  let quitGeneration=0
  let stopPromise=null
  let lastReport=null
  let exitInstalled=false

  function changed(){seq++}
  function snapshot(){
    return {
      instanceId,pid,ownerPid:dock?process.ppid:null,dock,fixture,state,
      asOf:now(),cursor:{instanceId,seq},stale:false,projects:[],
      ...(quit?{stopping:quit}:{})
    }
  }
  function endpointPath(){return p.join(resolvedHome,endpointName)}
  function lockPath(){return p.join(resolvedHome,lockName)}
  function ownsEndpoint(){
    let raw
    try{raw=fs.readFileSync(endpointPath(),'utf8')}
    catch(e){if(e?.code==='ENOENT')return 'missing';return 'unreadable'}
    let current
    try{current=JSON.parse(raw)}
    catch{return 'unreadable'}
    return current&&current.instanceId===instanceId&&current.socket===record.socket&&
      current.pid===pid&&current.secret===secret?'owned':'foreign'
  }
  function removeOwnedEndpoint(){
    const owner=ownsEndpoint()
    if(owner==='missing')return true
    if(owner!=='owned')return false
    try{fs.unlinkSync(endpointPath());return true}
    catch(e){return e?.code==='ENOENT'}
  }
  function releaseLockQuiet(){
    if(!release)return false
    try{return typeof release.quiet==='function'?release.quiet():release()}
    catch{return false}
  }
  function onExit(){
    try{for(const client of sockets)client.destroy()}catch{}
    try{server?.close()}catch{}
    try{removeOwnedEndpoint()}catch{}
    releaseLockQuiet()
  }
  function installExit(){
    if(exitInstalled)return
    process.once('exit',onExit)
    exitInstalled=true
  }
  function uninstallExit(){
    if(!exitInstalled)return
    process.removeListener('exit',onExit)
    exitInstalled=false
  }

  async function handleRequest(auth){
    if(auth.op==='status.read')return snapshot()
    if(auth.op==='hello'){
      return {protocolRev:1,state,cursor:{instanceId,seq},capabilities:['status'],quitGeneration}
    }
    if(auth.op==='runtime.quit'){
      if(!quit){
        quitGeneration++
        quit={operationId:randomUUID(),quitGeneration}
        state='stopping'
        changed()
        setImmediate(()=>{stop().catch(()=>{})})
      }
      return quit
    }
    check(state==='ready','STOPPING')
    if(typeof dispatch!=='function')throw error('UNSUPPORTED_OPERATION')
    const data=await dispatch(auth)
    changed()
    return data
  }

  function handleClient(client){
    sockets.add(client)
    client.on('error',()=>client.destroy())
    client.on('close',()=>sockets.delete(client))
    try{client.setTimeout(requestTimeoutMs,()=>client.destroy())}catch{}
    pipe.receive(client,req=>{
      const base={
        v:1,type:'receipt',
        requestId:req&&typeof req==='object'?req.requestId:undefined,
        instanceId
      }
      const reply=async()=>{
        try{
          // pipe.authorize verifies the 256-bit secret with timingSafeEqual
          // and the instance id before any handler or side effect runs.
          const auth=pipe.authorize(req,secret,instanceId)
          check(typeof auth.op==='string'&&auth.op.length>0&&auth.op.length<=160,'UNSUPPORTED_OPERATION')
          const data=await handleRequest(auth)
          if(!client.destroyed)client.end(pipe.encode({...base,type:'receipt',ok:true,data}))
        }catch(e){
          const code=codeOf(e)
          const committed=e?.committed!==undefined?e.committed:
            ['DELIVERY_UNKNOWN','FRAME_SIZE'].includes(code)?'unknown':false
          if(!client.destroyed)client.end(pipe.encode({...base,type:'error',ok:false,error:code,committed}))
        }
      }
      reply().catch(()=>client.destroy())
    })
  }

  function stop(){
    if(stopPromise)return stopPromise
    stopPromise=(async()=>{
      if(state!=='stopping'){state='stopping';changed()}
      try{server?.close()}catch{}
      for(const client of sockets){try{client.end()}catch{}}
      const endpointRemoved=removeOwnedEndpoint()
      const lockReleased=release?release()===true:false
      const released=lockReleased&&endpointRemoved
      if(quit){
        try{
          security.writeJSON(p.join(resolvedHome,'last-stop.json'),{
            ...quit,instanceId,at:now(),released,unconfirmed:[]
          },{adapter:adapterRef,code:'UNSAFE_RUNTIME_FILE'})
        }catch{}
      }
      state='stopped'
      uninstallExit()
      lastReport=Object.freeze({
        instanceId,state,at:now(),endpointRemoved,lockReleased,released,operationId:quit?.operationId
      })
      return lastReport
    })()
    return stopPromise
  }

  resolvedHome=contract.privateDir(home,true)
  try{
    release=contract.exclusively(lockPath(),{home:resolvedHome,instanceId})
    server=await contract.listen(resolvedHome,instanceId,handleClient)
    record=Object.freeze({
      instanceId,socket:server.socket,secret,pid,fixture,dock
    })
    security.writeJSON(endpointPath(),record,{adapter:adapterRef,code:'UNSAFE_RUNTIME_FILE'})
    // Validate the just-written endpoint through the public contract before
    // declaring the controller ready. A bad lock/pipe identity fails closed.
    const probe=security.readJSON(endpointPath(),undefined,{adapter:adapterRef,code:'UNSAFE_RUNTIME_FILE'})
    contract.validateEndpoint(resolvedHome,probe)
  }catch(e){
    try{server?.close()}catch{}
    try{removeOwnedEndpoint()}catch{}
    try{release?.quiet?release.quiet():release?.()}catch{}
    throw e
  }
  state='ready'
  changed()
  if(installExitCleanup)installExit()

  return {
    adapter:adapterRef,contract,home:resolvedHome,instanceId,secret,
    socket:record.socket,record,endpointName,lockName,
    get state(){return state},
    get stopPromise(){return stopPromise},
    get lastReport(){return lastReport},
    status:snapshot,
    stop,
    installExitCleanup:installExit,
    uninstallExitCleanup:uninstallExit
  }
}

module.exports={createController}
