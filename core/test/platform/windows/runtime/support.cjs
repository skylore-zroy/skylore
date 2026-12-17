'use strict'
// Test support for OS-03. The simulated adapter runs real filesystem
// operations in a temporary directory on the host while modelling Windows
// ACL checks explicitly (independent of POSIX uid/mode semantics) and
// modelling Win32_Process through an in-memory table. It is strictly
// test-only: native Windows behaviour is exercised by native.test.js when
// process.platform === 'win32'.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const runtime=require('../../../../src/platform/windows/runtime')
const {error}=runtime.errors
const sid='S-1-5-21-3623811015-3361044348-30300820-1013'
const FULL=runtime.security.FULL_CONTROL_MASK

function tempDir(t,prefix='skylore-os03-'){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),prefix))
  try{fs.chmodSync(dir,0o700)}catch{}
  t.after(()=>{try{fs.rmSync(dir,{recursive:true,force:true})}catch{}})
  return dir
}

function createProcessTable({firstPid=50000}={}){
  const rows=new Map()
  let nextPid=firstPid
  const kills=[]
  const table={
    rows,kills,
    add(pid,{parentPid=1,creationTime='1000',name='node.exe'}={}){
      rows.set(pid,{pid,parentPid,creationTime:String(creationTime),name})
      return pid
    },
    next(extra={}){
      const pid=nextPid++
      table.add(pid,extra)
      return pid
    },
    remove(pid){return rows.delete(pid)},
    get(pid){const row=rows.get(pid);return row?{...row}:null},
    list(){return [...rows.values()].map(row=>({...row})).sort((a,b)=>a.pid-b.pid)},
    processInfo(pid){return table.get(pid)},
    listProcesses(){return table.list()},
    killProcess(pid){
      const row=rows.get(pid)
      if(!row)throw error('ESRCH')
      kills.push(pid)
      rows.delete(pid)
      return true
    }
  }
  // The current test process is a live lock owner when processStart is omitted.
  table.add(process.pid,{parentPid:1,creationTime:'1000',name:'node-test.exe'})
  return table
}

function createSimulatedAdapter({table=createProcessTable(),sleep,spawnDetached,aclOverrides}={}){
  // Explicit simulated ACL records override the default "protected by sid".
  // Defaults make raw files/directories created inside temporary test homes
  // readable across processes (including fixture child processes) on every
  // host without borrowing POSIX mode bits or process.getuid().
  const acls=aclOverrides instanceof Map?aclOverrides:new Map()
  const keyOf=target=>{
    let resolved=path.resolve(target)
    try{resolved=fs.realpathSync.native(target)}catch{}
    resolved=resolved.replace(/^\\\\\?\\/,'')
    return process.platform==='win32'?resolved.toLowerCase():resolved
  }
  const fullAcl=()=>({
    protected:true,reparse:false,
    ownerSid:sid,
    rules:[{sid,type:'Allow',rights:FULL,inherited:false}]
  })
  const adapter={
    platform:'win32',windowsPaths:false,fs,path,
    _simAcl:acls,
    simulateAcl(target,patch={}){
      const st=fs.lstatSync(target)
      const reparse=st.isSymbolicLink()
      const current=adapter.readAcl(target)
      const next={...current,...patch}
      if(patch.reparse===true&&patch.protected===undefined)next.protected=false
      if(next.protected===true&&patch.rules===undefined){
        next.rules=[{sid,type:'Allow',rights:FULL,inherited:false}]
        if(patch.ownerSid===undefined)next.ownerSid=sid
        if(patch.reparse===undefined)next.reparse=false
      }
      if(next.protected===false&&patch.rules===undefined)next.rules=[]
      if(!Array.isArray(next.rules))next.rules=[]
      if(typeof next.container!=='boolean')next.container=!reparse&&st.isDirectory()
      acls.set(keyOf(target),next)
      return adapter.readAcl(target)
    },
    userSid(){return sid},
    hardenAcl(target,{kind}={}){
      const st=fs.lstatSync(target)
      if(st.isSymbolicLink())throw error('REPARSE_POINT')
      const override=acls.get(keyOf(target))
      if(override&&override.reparse)throw error('UNSAFE_FILE')
      if(override&&override.ownerSid&&override.ownerSid!==sid &&
        override.ownerSid!=='S-1-5-32-544')throw error('UNSAFE_FILE')
      try{fs.chmodSync(target,kind==='dir'||st.isDirectory()?0o700:0o600)}catch{}
      const isDir=st.isDirectory()
      acls.set(keyOf(target),{
        protected:true,reparse:false,container:isDir,ownerSid:sid,
        rules:[{sid,type:'Allow',rights:FULL,inherited:false}]
      })
      return true
    },
    readAcl(target){
      const st=fs.lstatSync(target)
      const reparse=st.isSymbolicLink()
      const isDir=!reparse&&st.isDirectory()
      if(reparse){
        return {
          protected:false,reparse:true,container:false,
          ownerSid:'S-1-5-21-999',rules:[]
        }
      }
      const override=acls.get(keyOf(target))
      if(override){
        return {
          protected:override.protected===true,
          reparse:override.reparse===true,
          container:typeof override.container==='boolean'?override.container:isDir,
          ownerSid:typeof override.ownerSid==='string'?override.ownerSid:sid,
          rules:Array.isArray(override.rules)?override.rules.map(r=>({...r})):[]
        }
      }
      return {
        ...fullAcl(),container:isDir
      }
    },
    processInfo:pid=>table.processInfo(pid),
    listProcesses:()=>table.listProcesses(),
    killProcess:pid=>table.killProcess(pid),
    spawnDetached:spawnDetached||(()=>{throw error('SPAWN_NOT_CONFIGURED')}),
    sleep:sleep||(ms=>new Promise(resolve=>setTimeout(resolve,ms)))
  }
  return {adapter,table,sid}
}

function setSimulatedAcl(adapter,target,patch={}){
  if(!adapter||typeof adapter.simulateAcl!=='function'){
    throw new Error('simulated adapter required')
  }
  return adapter.simulateAcl(target,patch)
}

// Create a directory/file link on hosts where possible; on Windows hosts
// without symlink privilege, fall back to a simulated reparse point so the
// reparse-point rejection paths remain covered without requiring admin rights.
function makeSymlink(adapter,target,link,{kind='file'}={}){
  try{
    if(kind==='dir'){
      fs.symlinkSync(target,link,process.platform==='win32'?'junction':'dir')
    }else{
      fs.symlinkSync(target,link,'file')
    }
    if(!fs.lstatSync(link).isSymbolicLink()){
      try{fs.unlinkSync(link)}catch{try{fs.rmdirSync(link)}catch{}}
      throw new Error('LINK_NOT_REPARSE')
    }
    return 'symlink'
  }catch(e){
    if(kind==='dir'){
      fs.mkdirSync(link,{recursive:true})
      setSimulatedAcl(adapter,link,{reparse:true,protected:false,rules:[]})
      return 'reparse'
    }
    fs.copyFileSync(target,link)
    setSimulatedAcl(adapter,link,{reparse:true,protected:false,rules:[]})
    return 'reparse'
  }
}

function makeHome(t,adapter,name='中文 路径 项目'){
  const base=tempDir(t)
  const home=path.join(base,name)
  return runtime.security.privateDir(home,{create:true,adapter})
}

function makeFakeSocket(){
  const {EventEmitter}=require('node:events')
  const socket=new EventEmitter()
  socket.destroyed=false
  socket.destroy=()=>{socket.destroyed=true;socket.emit('destroy')}
  socket.off=socket.removeListener.bind(socket)
  return socket
}

module.exports={fs,path,os,runtime,paths:runtime.paths,sid,FULL,tempDir,createProcessTable,createSimulatedAdapter,setSimulatedAcl,makeSymlink,makeHome,makeFakeSocket}
