'use strict'
// Shared support for OS-03-wire contract tests. Uses real temporary files and
// real Node sockets/processes where possible; Windows ACL/process tables are
// simulated through the OS-03 test adapter on non-Windows hosts. Named pipes
// are mapped to Unix sockets in a private temporary directory only for the
// simulation tests on POSIX hosts; native.test.js uses real Windows pipes.
const nodeFs=require('node:fs'),nodePath=require('node:path'),nodeOs=require('node:os')
const net=require('node:net')
const {createHash}=require('node:crypto')
const runtimeSupport=require('../runtime/support.cjs')
const adapterModule=require('../../../../src/platform/windows/adapter')

const {fs,path,runtime,sid,tempDir,createSimulatedAdapter,makeHome,setSimulatedAcl,makeSymlink}=runtimeSupport

function socketBase(){
  return process.platform==='darwin'?'/private/tmp':nodeOs.tmpdir()
}
function makeSocketDir(t,prefix='skylore-os03w-'){
  const dir=nodeFs.mkdtempSync(nodePath.join(socketBase(),prefix))
  try{nodeFs.chmodSync(dir,0o700)}catch{}
  t.after(()=>{try{nodeFs.rmSync(dir,{recursive:true,force:true})}catch{}})
  return dir
}

// Map \\.\pipe\<name> to a short Unix socket path in the given directory.
function createMappedNet(socketDir){
  const stats={connections:0,listens:[],connectionsByTarget:{}}
  function map(name){
    if(typeof name!=='string')return name
    if(!name.startsWith('\\\\.\\pipe\\'))return name
    // Native Windows has real named pipes; keep the address unchanged.
    if(process.platform==='win32')return name
    const digest=createHash('sha256').update(name).digest('hex').slice(0,24)
    return nodePath.join(socketDir,digest+'.sock')
  }
  return {
    stats,
    map,
    createConnection(name){
      const target=map(name)
      stats.connections++
      stats.connectionsByTarget[target]=(stats.connectionsByTarget[target]||0)+1
      return net.createConnection(target)
    },
    createServer(handler){
      const server=net.createServer(handler)
      const baseListen=server.listen.bind(server)
      server.listen=(name,cb)=>{
        stats.listens.push(name)
        return baseListen(map(name),cb)
      }
      return server
    }
  }
}

function createWiring(t,{homeName='接线 中文 路径',env,dispatch,installExitCleanup=false,requestTimeoutMs,clientOptions}={}){
  const {adapter,table}=createSimulatedAdapter()
  const home=makeHome(t,adapter,homeName)
  const sockets=makeSocketDir(t)
  const netImpl=createMappedNet(sockets)
  const wiring=adapterModule.createWindowsAdapter({
    adapter,netImpl,
    env:env||{SKYLORE_HOME:home},
    cwd:nodePath.dirname(home),
    clientOptions
  })
  return {
    adapter,table,home,sockets,netImpl,wiring,
    entry:wiring.entry,contract:wiring.contract,
    options:{adapter,contract:wiring.contract,netImpl,dispatch,installExitCleanup,requestTimeoutMs}
  }
}

function waitUntil(fn,timeoutMs=8000,intervalMs=25){
  return new Promise((resolve,reject)=>{
    const deadline=Date.now()+timeoutMs
    const tick=async()=>{
      try{
        const value=await fn()
        if(value)return resolve(value)
      }catch{}
      if(Date.now()>=deadline)return reject(new Error('condition timeout'))
      setTimeout(tick,intervalMs)
    }
    tick()
  })
}

function waitForLine(stream,timeoutMs=15000){
  return new Promise((resolve,reject)=>{
    let buffer=''
    const timer=setTimeout(()=>{cleanup();reject(new Error('no line: '+buffer))},timeoutMs)
    const onData=chunk=>{
      buffer+=chunk.toString('utf8')
      const index=buffer.indexOf('\n')
      if(index>=0){const line=buffer.slice(0,index).trim();cleanup();resolve(line)}
    }
    const onEnd=()=>{cleanup();reject(new Error('stream ended before line: '+buffer))}
    const cleanup=()=>{clearTimeout(timer);stream.off('data',onData);stream.off('end',onEnd)}
    stream.on('data',onData)
    stream.on('end',onEnd)
  })
}

module.exports={
  ...runtimeSupport,
  adapterModule,
  socketBase,makeSocketDir,createMappedNet,createWiring,waitUntil,waitForLine
}
