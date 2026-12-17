'use strict'
// OS-03-wire entry tests: flat exports, public selector resolution and launch
// wiring. These run on any host with real temporary files; Windows-native
// behavior lives in native.test.js and is skipped elsewhere.
const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path')
const {spawnSync}=require('node:child_process')
const {runtime}=require('../../../../src/platform/common/contract')
const {
  fs: tfs,path: tpath,createWiring,makeSocketDir,createMappedNet,createSimulatedAdapter,makeHome
}=require('./support.cjs')
const {createWindowsAdapter,CONTRACT_METHODS}=require('../../../../src/platform/windows/adapter')

const coreDir=path.resolve(__dirname,'../../../..')
const windowsDir=path.resolve(coreDir,'src/platform/windows')

test('Windows entry flat-exports the full OS-01 contract and OS-05 clients without this binding',t=>{
  const {entry,home}=createWiring(t)
  assert.equal(runtime(entry),entry)
  for(const name of CONTRACT_METHODS){
    assert.equal(typeof entry[name],'function',name)
    assert.equal(entry[name],entry._contract[name],'entry '+name)
  }
  for(const name of ['findCLI','executable','spawnClient'])
    assert.equal(typeof entry[name],'function',name)
  assert.equal(entry.implementation.platform,'win32')
  assert.equal(typeof entry.pipe.pipePath,'function')
  assert.equal(typeof entry.lock.acquire,'function')
  assert.equal(typeof entry.security.verifyAcl,'function')

  const {defaultHome,privateDir,ownedDirectory,checkedFile,syncDir}=entry
  assert.equal(defaultHome(),home)
  assert.equal(privateDir(home,true),home)
  assert.equal(ownedDirectory(home,tfs.lstatSync(home)),true)
  assert.equal(checkedFile(tpath.join(home,'missing.json')),undefined)
  assert.equal(syncDir(home),true)
  assert.equal(entry.findCLI('skylore-no-such-client'),'')
  assert.equal(entry.executable('relative-tool'),false)
})

test('Windows platform modules never load shared local, Store, Host or connect modules',()=>{
  const files=[]
  const walk=dir=>{
    for(const name of fs.readdirSync(dir)){
      const full=path.join(dir,name)
      const st=fs.lstatSync(full)
      if(st.isDirectory())walk(full)
      else if(name.endsWith('.js')||name.endsWith('.cjs'))files.push(full)
    }
  }
  walk(windowsDir)
  assert.ok(files.length>10,'expected Windows source files')
  const forbidden=/(?:^|\/)(?:local|store|host|connect)(?:\.js)?$|(?:^|\/)(?:l0|l1|l2|l3|v2|v3)\//
  for(const file of files){
    const text=fs.readFileSync(file,'utf8')
    for(const match of text.matchAll(/require\((['"])([^'"]+)\1\)/g)){
      const spec=match[2]
      assert.ok(!forbidden.test(spec),file+' requires '+spec)
    }
  }
  const index=fs.readFileSync(path.join(windowsDir,'index.js'),'utf8')
  assert.match(index,/require\('\.\/adapter'\)/)
})

test('public selector loads windows/index.js on win32 and only falls back when it is absent',()=>{
  const common=`
    const assert=require('node:assert/strict')
    const path=require('node:path')
    Object.defineProperty(process,'platform',{value:'win32'})
  `
  const selected=spawnSync(process.execPath,['-e',common+`
    const platform=require('./src/platform/index.js')
    for(const name of ['defaultHome','privateDir','ownedDirectory','checkedFile','protectFile','syncDir',
      'exclusively','launch','listen','validateEndpoint','connect','isGone','trackChild','terminate',
      'findCLI','executable','spawnClient']){
      assert.equal(typeof platform[name],'function',name)
    }
    assert.equal(platform.implementation&&platform.implementation.platform,'win32')
    process.stdout.write(JSON.stringify({ok:true,selected:'windows/index.js'}))
  `],{cwd:coreDir,encoding:'utf8',env:{...process.env,SKYLORE_PLATFORM:'darwin'}})
  assert.equal(selected.status,0,selected.stderr)
  assert.deepEqual(JSON.parse(selected.stdout),{ok:true,selected:'windows/index.js'})

  const fallback=spawnSync(process.execPath,['-e',common+`
    const fs=require('node:fs')
    const original=fs.existsSync
    fs.existsSync=function(file){
      if(String(file)===path.join(${JSON.stringify(coreDir)},'src','platform','windows','index.js'))return false
      return original.apply(this,arguments)
    }
    const platform=require('./src/platform/index.js')
    for(const name of ['defaultHome','privateDir','exclusively','launch','listen','validateEndpoint',
      'connect','isGone','trackChild','terminate']){
      assert.equal(typeof platform[name],'function',name)
    }
    assert.equal(platform.findCLI,undefined)
    assert.equal(platform.executable,undefined)
    process.stdout.write(JSON.stringify({ok:true,selected:'runtime/contract.js'}))
  `],{cwd:coreDir,encoding:'utf8'})
  assert.equal(fallback.status,0,fallback.stderr)
  assert.deepEqual(JSON.parse(fallback.stdout),{ok:true,selected:'runtime/contract.js'})
})

test('wired entry launch spawns the daemon detached with only the supplied environment',()=>{
  const {adapter}=createSimulatedAdapter()
  const socketDir=makeSocketDir({after(){}})
  const calls=[]
  const fakeSpawn=(command,args,options)=>{
    calls.push({command,args,options})
    return {pid:43210}
  }
  try{
    const wiring=createWindowsAdapter({
      adapter,
      spawnImpl:fakeSpawn,
      netImpl:createMappedNet(socketDir),
      env:{SKYLORE_HOME:'/tmp/隔离 家'},
      cwd:'/tmp/工作 目录'
    })
    const root='/tmp/中文 项目/core'
    const home='/tmp/隔离 家'
    const saved=process.env.SKYLORE_CONVERSATION_ID
    process.env.SKYLORE_CONVERSATION_ID='must-not-leak'
    try{
      const child=wiring.entry.launch({
        root,home,fixture:true,headless:true,
        env:{SKYLORE_HOME:home,SKYLORE_START_GENERATION:'3',SKYLORE_CONVERSATION_ID:undefined}
      })
      assert.equal(child.pid,43210)
      assert.equal(calls.length,1)
      assert.equal(calls[0].command,process.execPath)
      assert.deepEqual(calls[0].args,[path.join(root,'src','l0','daemon.js'),'--fixture'])
      assert.equal(calls[0].options.cwd,root)
      assert.equal(calls[0].options.detached,true)
      assert.equal(calls[0].options.windowsHide,true)
      assert.equal(calls[0].options.stdio,'ignore')
      assert.equal(calls[0].options.shell,false)
      assert.deepEqual(calls[0].options.env,{
        SKYLORE_HOME:home,SKYLORE_START_GENERATION:'3',SKYLORE_CONVERSATION_ID:undefined
      })
      assert.equal(Object.hasOwn(calls[0].options.env,'PATH'),false)
      wiring.entry.launch({root,fixture:false,env:{}})
      assert.deepEqual(calls[1].args,[path.join(root,'src','l0','daemon.js')])
      assert.deepEqual(calls[1].options.env,{})
    }finally{
      if(saved===undefined)delete process.env.SKYLORE_CONVERSATION_ID
      else process.env.SKYLORE_CONVERSATION_ID=saved
    }
  }finally{
    fs.rmSync(socketDir,{recursive:true,force:true})
  }
})
