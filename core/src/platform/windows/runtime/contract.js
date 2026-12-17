'use strict'
// Mapping from the OS-03 primitives to the OS-01 platform contract documented
// in docs/platform/OS-01.md. Selected only for process.platform === 'win32' by
// core/src/platform/index.js; configuration never chooses this module.
const fs=require('node:fs'),os=require('node:os'),net=require('node:net')
const {spawn}=require('node:child_process')
const {check,error,codeOf}=require('./errors')
const paths=require('./paths')
const security=require('./security')
const lock=require('./lock')
const pipe=require('./pipe')
const processTree=require('./process')
const {assertWindows,defaultAdapter}=require('./adapters')

function createContract({
  adapter=defaultAdapter(),spawnImpl=spawn,netImpl=net,env=process.env,cwd=process.cwd()
}={}){
  const fsImpl=adapter.fs,p=adapter.path

  function defaultHome(){
    return paths.defaultHome({
      env,platform:process.platform,homedir:os.homedir(),cwd
    })
  }
  function privateDir(dir,create=true){
    return security.privateDir(dir,{create:create!==false,adapter})
  }
  function ownerAccepted(acl){
    const sid=adapter.userSid()
    return acl.ownerSid===sid||acl.ownerSid===security.ADMINISTRATORS_SID
  }
  // Read-only ownership check for pre-existing project directories: no
  // private-ACL requirement, but reject links/reparse points and foreign owners.
  function ownedDirectory(dir,st){
    try{
      if(!st||!st.isDirectory()||st.isSymbolicLink())return false
      const acl=adapter.readAcl(dir)
      return !acl.reparse&&ownerAccepted(acl)
    }catch{return false}
  }
  function checkedFile(file,privateOnly=true){
    const st=fsImpl.lstatSync(file,{throwIfNoEntry:false})
    if(!st)return undefined
    check(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1,'UNSAFE_FILE')
    let acl
    try{acl=adapter.readAcl(file)}
    catch(e){if(e?.code==='UNSAFE_FILE')throw e;throw error('UNSAFE_FILE',e)}
    check(!acl.reparse&&acl.container===false,'UNSAFE_FILE')
    if(privateOnly){
      security.verifyAcl(acl,{userSid:adapter.userSid(),code:'UNSAFE_FILE',kind:'file'})
    }else check(ownerAccepted(acl),'UNSAFE_FILE')
    return st
  }
  // Called by platform/common/files.createPrivate before any private bytes are
  // written; the temporary file is already open with wx.
  function protectFile(file,fd){
    assertWindows(adapter)
    const st=fsImpl.lstatSync(file)
    check(st.isFile()&&!st.isSymbolicLink(),'UNSAFE_FILE')
    adapter.hardenAcl(file,{kind:'file'})
    security.verifyAcl(adapter.readAcl(file),{userSid:adapter.userSid(),code:'UNSAFE_FILE',kind:'file'})
    return true
  }
  // Windows has no portable directory fsync in Node; file fsync + atomic
  // rename already provide the persistence step used by core/src/store.js.
  function syncDir(dir){
    const st=fsImpl.lstatSync(dir,{throwIfNoEntry:false})
    check(st&&st.isDirectory()&&!st.isSymbolicLink(),'UNSAFE_DIRECTORY')
    return true
  }
  function exclusively(file,options={}){
    const opts=options||{}
    check(typeof opts==='object'&&!Array.isArray(opts),'INVALID_OPTIONS')
    const target={
      adapter,
      home:opts.home!==undefined?opts.home:p.dirname(file)
    }
    if(opts.instanceId!==undefined)target.instanceId=opts.instanceId
    if(opts.processStart!==undefined)target.processStart=opts.processStart
    const release=lock.exclusively(file,target)
    if(p.basename(file)==='controller.lock'){
      // We now exclusively own the controller lock, so any pre-existing
      // runtime.json belongs to a previous dead/reused controller. Remove it
      // so a crash-restart window never exposes a stale endpoint whose
      // instance/pid disagrees with the new lock while the daemon starts up.
      const stale=p.join(target.home,'runtime.json')
      let st
      try{st=fsImpl.lstatSync(stale,{throwIfNoEntry:false})}catch{st=undefined}
      if(st&&!st.isDirectory())try{fsImpl.rmSync(stale,{force:true})}catch{}
    }
    return release
  }
  function launch({root,home,fixture,headless,env:launchEnv}={}){
    check(typeof root==='string'&&root.length>0,'ROOT_REQUIRED')
    const args=[p.join(root,'src','l0','daemon.js')]
    if(fixture)args.push('--fixture')
    // Use exactly the environment supplied by the shared layer; never merge
    // process.env back in or inject extra variables, so stripped conversation
    // identifiers cannot return and home/generation remain caller-controlled.
    const env={...(launchEnv||{})}
    return spawnImpl(process.execPath,args,{
      cwd:root,detached:true,stdio:'ignore',windowsHide:true,shell:false,env
    })
  }
  async function listen(home,instanceId,onClient){
    check(typeof instanceId==='string'&&instanceId.length>0,'INVALID_INSTANCE')
    const resolved=security.privateDir(home,{create:false,adapter})
    const socket=pipe.pipePath(resolved,adapter.userSid(),{platform:paths.platformFor(adapter)})
    const server=await pipe.listenPipe(socket,onClient,{adapter,netImpl})
    let closed=false
    return {
      socket,
      close(){
        if(closed)return
        closed=true
        try{server.close()}catch{}
      }
    }
  }
  function validateEndpoint(home,record){
    check(record&&typeof record==='object'&&!Array.isArray(record)&&typeof record.socket==='string','UNSAFE_ENDPOINT')
    const resolved=security.privateDir(home,{create:false,adapter})
    pipe.assertPipePath(record.socket)
    const expected=pipe.pipePath(resolved,adapter.userSid(),{platform:paths.platformFor(adapter)})
    check(record.socket===expected,'UNSAFE_ENDPOINT')
    check(lock.validInstanceId(record.instanceId),'UNSAFE_ENDPOINT')
    check(Number.isInteger(record.pid)&&record.pid>1&&record.pid<=0x7fffffff,'UNSAFE_ENDPOINT')
    if(record.fixture!==undefined)check(typeof record.fixture==='boolean','UNSAFE_ENDPOINT')
    if(record.dock!==undefined)check(typeof record.dock==='boolean','UNSAFE_ENDPOINT')
    lock.verifyController({home:resolved,instanceId:record.instanceId,pid:record.pid,adapter})
  }
  function connect(record){
    check(record&&typeof record==='object','UNSAFE_ENDPOINT')
    pipe.assertPipePath(record.socket)
    return netImpl.createConnection(record.socket)
  }
  // Only a definite "no such process" is gone; permission/query failures are
  // not treated as gone.
  function isGone(pid){
    if(!Number.isInteger(pid)||pid<=1)return false
    try{return adapter.processInfo(pid)===null}
    catch{return false}
  }
  // Capture the creation time the first time a ChildProcess is observed.
  // Reclamation must use this evidence, never a PID-only lookup at shutdown
  // time (which could describe a different process after PID reuse).
  const trackedChildren=new WeakMap()
  function trackChild(child){
    if(!child||typeof child!=='object')throw error('INVALID_PID')
    if(trackedChildren.has(child))return trackedChildren.get(child)
    // A real ChildProcess may have no pid yet when spawn fails asynchronously;
    // there is nothing to track and its error/close events still propagate.
    if(child.pid===undefined&&typeof child.once==='function')return null
    if(!Number.isInteger(child.pid)||child.pid<=1)throw error('INVALID_PID')
    if(child.exitCode!=null||child.signalCode!=null)return null
    let info
    try{info=adapter.processInfo(child.pid)}
    catch(e){throw error('PROCESS_UNKNOWN',e)}
    if(!info||info.pid!==child.pid)throw error('PROCESS_UNKNOWN')
    const processStart=processTree.normalizeStart(info.creationTime)
    if(!processStart)throw error('PROCESS_UNKNOWN')
    const entry=Object.freeze({pid:child.pid,processStart})
    trackedChildren.set(child,entry)
    return entry
  }
  async function terminate(child,signal,group=false){
    if(!child||!Number.isInteger(child.pid)||child.pid<=1)return
    if(child.exitCode!=null||child.signalCode!=null)return
    const tracked=trackedChildren.get(child)
    if(!tracked)throw error('PROCESS_UNVERIFIED')
    if(tracked.pid!==child.pid)throw error('PROCESS_CHANGED')
    const report=await processTree.terminateTree({
      pid:tracked.pid,processStart:tracked.processStart,adapter,
      protectPids:[process.pid],timeoutMs:8000,pollMs:120
    })
    if(!report||report.ok!==true||report.rootGone!==true||(report.errors&&report.errors.length)){
      const reason=report?.reason
      const failure=error(typeof reason==='string'&&/^[A-Z][A-Z0-9_]{1,80}$/.test(reason)?reason:'STOP_FAILED')
      failure.report=report
      throw failure
    }
    return report
  }

  return {
    defaultHome,privateDir,ownedDirectory,checkedFile,protectFile,syncDir,
    exclusively,launch,listen,validateEndpoint,connect,isGone,trackChild,terminate,
    // Test/DI helpers; not part of the required OS-01 surface.
    _adapter:adapter,_codeOf:codeOf
  }
}

let defaultContract
function getDefaultContract(){
  if(!defaultContract)defaultContract=createContract()
  return defaultContract
}
const contract={}
for(const name of ['defaultHome','privateDir','ownedDirectory','checkedFile','protectFile','syncDir',
  'exclusively','launch','listen','validateEndpoint','connect','isGone','trackChild','terminate']){
  contract[name]=(...args)=>getDefaultContract()[name](...args)
}

module.exports={createContract,contract}
