'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {fs,path,runtime,createSimulatedAdapter,makeHome,sid,tempDir,setSimulatedAcl,makeSymlink}=require('./support.cjs')
const {createContract}=runtime.contract
const pipe=runtime.pipe

const required=['defaultHome','privateDir','ownedDirectory','checkedFile','protectFile','syncDir',
  'exclusively','launch','listen','validateEndpoint','connect','isGone','terminate']

function setup(t,overrides={}){
  const {adapter,table}=createSimulatedAdapter()
  const calls={spawn:[],connect:[],listen:[],close:0}
  const fakeSpawn=(command,args,options)=>{
    calls.spawn.push({command,args,options})
    return {pid:12345}
  }
  const fakeNet={
    createConnection:target=>{
      calls.connect.push(target)
      return {target,destroy(){}}
    },
    createServer(handler){
      calls.serverHandler=handler
      return {
        once(){},
        listen(name,cb){calls.listen.push(name);cb()},
        close(){calls.close++}
      }
    }
  }
  const contract=createContract({adapter,spawnImpl:fakeSpawn,netImpl:fakeNet,...overrides})
  return {adapter,table,calls,contract}
}

test('OS-01 contract surface exposes all required functions',()=>{
  const {contract}=setup()
  for(const name of required)assert.equal(typeof contract[name],'function',name)
  assert.equal(typeof contract.trackChild,'function','trackChild')
  for(const name of required){
    if(name==='defaultHome')continue
    // The default bound export exists; on POSIX hosts it fails closed.
    assert.equal(typeof runtime.contract.contract[name],'function',name)
  }
  if(process.platform!=='win32'){
    assert.throws(()=>runtime.contract.contract.privateDir('/tmp/x',false),{code:'WINDOWS_REQUIRED'})
  }
})

test('contract defaultHome, privateDir, ownedDirectory, checkedFile, protectFile and syncDir',t=>{
  const {adapter,contract}=setup(t)
  const home=makeHome(t,adapter)
  const contractWithHome=createContract({adapter,env:{SKYLORE_HOME:home},cwd:path.dirname(home)})
  assert.equal(contractWithHome.defaultHome(),home)
  assert.equal(contract.privateDir(home,true),home)
  assert.equal(contract.ownedDirectory(home,fs.lstatSync(home)),true)
  const loose=path.join(path.dirname(home),'宽松 目录')
  fs.mkdirSync(loose)
  setSimulatedAcl(adapter,loose,{protected:false})
  // ownedDirectory is the read-only ownership check, not the private ACL check.
  assert.equal(contract.ownedDirectory(loose,fs.lstatSync(loose)),true)
  assert.equal(adapter.readAcl(loose).protected,false)
  const link=path.join(path.dirname(home),'目录 链接')
  makeSymlink(adapter,home,link,{kind:'dir'})
  assert.equal(contract.ownedDirectory(link,fs.lstatSync(link)),false)
  assert.equal(contract.ownedDirectory(home,{isDirectory:()=>false}),false)
  const broken=createContract({adapter:{...adapter,readAcl(){throw new Error('x')}}})
  assert.equal(broken.ownedDirectory(home,fs.lstatSync(home)),false)

  const file=path.join(home,'record.json')
  assert.equal(contract.checkedFile(file),undefined)
  const fd=fs.openSync(file,'wx')
  try{
    assert.equal(contract.protectFile(file,fd),true)
    fs.writeFileSync(fd,'{}')
  }finally{fs.closeSync(fd)}
  assert.equal(contract.checkedFile(file).isFile(),true)
  assert.equal(contract.checkedFile(file,false).isFile(),true)
  assert.equal(contract.syncDir(home),true)
  assert.throws(()=>contract.syncDir(path.join(home,'missing')),{code:'UNSAFE_DIRECTORY'})

  setSimulatedAcl(adapter,file,{protected:false})
  assert.throws(()=>contract.checkedFile(file),{code:'UNSAFE_FILE'})
  assert.equal(contract.checkedFile(file,false).isFile(),true)
  setSimulatedAcl(adapter,file,{protected:true})
  const linked=path.join(home,'linked.json')
  fs.linkSync(file,linked)
  assert.throws(()=>contract.checkedFile(file),{code:'UNSAFE_FILE'})
  fs.unlinkSync(linked)
  const linkFile=path.join(home,'link.json')
  makeSymlink(adapter,file,linkFile,{kind:'file'})
  assert.throws(()=>contract.checkedFile(linkFile),{code:'UNSAFE_FILE'})
  assert.throws(()=>contract.checkedFile(home),{code:'UNSAFE_FILE'})
  assert.throws(()=>contract.protectFile(linkFile,0),{code:'UNSAFE_FILE'})
})

test('contract exclusively binds home, instance id and process creation time',t=>{
  const {adapter,table,contract}=setup(t)
  const home=makeHome(t,adapter)
  const file=path.join(home,'controller.lock')
  const staleRuntime=path.join(home,'runtime.json')
  fs.writeFileSync(staleRuntime,'{"stale":true}',{mode:0o600})
  const release=contract.exclusively(file,{home,instanceId:'inst-contract'})
  // Acquiring a new controller lock removes the previous controller's stale
  // endpoint record before the new daemon writes its own runtime.json.
  assert.equal(fs.existsSync(staleRuntime),false)
  assert.equal(typeof release,'function')
  assert.equal(fs.existsSync(file),true)
  const loaded=runtime.lock.readLock(file,{adapter})
  assert.equal(loaded.record.instanceId,'inst-contract')
  assert.equal(loaded.record.home,home)
  assert.equal(loaded.record.processStart,table.get(process.pid).creationTime)
  assert.throws(()=>contract.exclusively(file,{home,instanceId:'other'}),{code:'LOCKED'})
  assert.equal(release(),true)
  assert.equal(release(),true)
  const again=contract.exclusively(file,{home,instanceId:'inst-2'})
  assert.equal(runtime.lock.readLock(file,{adapter}).record.instanceId,'inst-2')
  assert.equal(again(),true)
  assert.throws(()=>contract.exclusively(file,'not-options'),{code:'INVALID_OPTIONS'})
})

test('contract validateEndpoint requires pipe identity, controller lock, instance and PID',async t=>{
  const {adapter,table,calls,contract}=setup(t)
  const home=makeHome(t,adapter)
  const instanceId='inst-contract'
  const socket=pipe.pipePath(home,sid,{platform:'posix'})
  const lockFile=path.join(home,'controller.lock')
  const release=contract.exclusively(lockFile,{home,instanceId})
  const record={socket,instanceId,pid:process.pid,fixture:false,dock:false}
  assert.doesNotThrow(()=>contract.validateEndpoint(home,record))
  assert.throws(()=>contract.validateEndpoint(home,{...record,socket:pipe.pipePath('/tmp/other',sid,{platform:'posix'})}),{code:'UNSAFE_ENDPOINT'})
  assert.throws(()=>contract.validateEndpoint(home,{...record,socket:'\\\\server\\pipe\\skylore-'+'a'.repeat(24)}),{code:'UNSAFE_ENDPOINT'})
  assert.throws(()=>contract.validateEndpoint(home,{...record,instanceId:'other'}),{code:'UNSAFE_ENDPOINT'})
  assert.throws(()=>contract.validateEndpoint(home,{...record,pid:process.pid+1}),{code:'UNSAFE_ENDPOINT'})
  assert.throws(()=>contract.validateEndpoint(home,{socket}),{code:'UNSAFE_ENDPOINT'})
  assert.throws(()=>contract.validateEndpoint(home,{}),{code:'UNSAFE_ENDPOINT'})
  assert.throws(()=>contract.validateEndpoint(path.join(path.dirname(home),'missing'),record),{code:'ENOENT'})

  const original=adapter.processInfo
  adapter.processInfo=pid=>{if(pid===process.pid)throw runtime.error('PS_FAILED');return original(pid)}
  assert.throws(()=>contract.validateEndpoint(home,record),{code:'LOCK_UNCONFIRMED'})
  adapter.processInfo=original
  const row=table.get(process.pid)
  table.remove(process.pid)
  assert.throws(()=>contract.validateEndpoint(home,record),{code:'OFFLINE'})
  table.add(process.pid,{parentPid:row.parentPid,creationTime:row.creationTime,name:row.name})
  assert.doesNotThrow(()=>contract.validateEndpoint(home,record))

  const client=contract.connect(record)
  assert.equal(client.target,socket)
  assert.deepEqual(calls.connect,[socket])
  assert.throws(()=>contract.connect({socket:'bad'}),{code:'UNSAFE_ENDPOINT'})

  const handler=()=>{}
  const result=await contract.listen(home,instanceId,handler)
  assert.equal(result.socket,socket)
  assert.deepEqual(calls.listen,[socket])
  assert.equal(calls.serverHandler,handler)
  assert.equal(typeof result.close,'function')
  result.close()
  result.close()
  assert.equal(calls.close,1)
  await assert.rejects(()=>contract.listen(path.join(path.dirname(home),'missing'),'inst',handler),{code:'ENOENT'})
  assert.equal(release(),true)
  assert.throws(()=>contract.validateEndpoint(home,record),{code:'OFFLINE'})
})
test('contract isGone only treats definite absence as gone',()=>{
  const {adapter,table,contract}=setup()
  table.add(61000,{creationTime:'1000'})
  assert.equal(contract.isGone(61000),false)
  table.remove(61000)
  assert.equal(contract.isGone(61000),true)
  assert.equal(contract.isGone(process.pid),false)
  assert.equal(contract.isGone(0),false)
  const original=adapter.processInfo
  adapter.processInfo=pid=>{if(pid===61001)throw runtime.error('PS_FAILED');return original(pid)}
  assert.equal(contract.isGone(61001),false)
})

test('contract launch spawns the daemon detached and hidden with only the supplied env',()=>{
  const {calls,contract}=setup()
  const root=path.join('/tmp','Skylore 项目','core')
  const home=path.join('/tmp','测试 用户','.skylore','l2-development')
  const saved=process.env.SKYLORE_CONVERSATION_ID
  process.env.SKYLORE_CONVERSATION_ID='must-not-leak'
  try{
    const child=contract.launch({
      root,home,fixture:true,headless:true,
      env:{SKYLORE_HOME:home,SKYLORE_START_GENERATION:'7',SKYLORE_CONVERSATION_ID:undefined}
    })
    assert.equal(child.pid,12345)
    assert.equal(calls.spawn.length,1)
    assert.equal(calls.spawn[0].command,process.execPath)
    assert.deepEqual(calls.spawn[0].args,[path.join(root,'src','l0','daemon.js'),'--fixture'])
    assert.equal(calls.spawn[0].options.cwd,root)
    assert.equal(calls.spawn[0].options.detached,true)
    assert.equal(calls.spawn[0].options.windowsHide,true)
    assert.equal(calls.spawn[0].options.stdio,'ignore')
    assert.equal(calls.spawn[0].options.shell,false)
    assert.deepEqual(calls.spawn[0].options.env,{
      SKYLORE_HOME:home,SKYLORE_START_GENERATION:'7',SKYLORE_CONVERSATION_ID:undefined
    })
    assert.equal(Object.hasOwn(calls.spawn[0].options.env,'PATH'),false)
    contract.launch({root,fixture:false,env:{}})
    assert.deepEqual(calls.spawn[1].args,[path.join(root,'src','l0','daemon.js')])
    assert.deepEqual(calls.spawn[1].options.env,{})
    // The supplied environment is passed through verbatim: no process.env
    // merge and no implicit SKYLORE_HOME injection even when home is given.
    contract.launch({root,home,fixture:false,env:{}})
    assert.deepEqual(calls.spawn[2].options.env,{})
    contract.launch({root,home,fixture:false,env:{ONLY:'supplied'}})
    assert.deepEqual(calls.spawn[3].options.env,{ONLY:'supplied'})
    assert.throws(()=>contract.launch({root:'',env:{}}),{code:'ROOT_REQUIRED'})
  }finally{
    if(saved===undefined)delete process.env.SKYLORE_CONVERSATION_ID
    else process.env.SKYLORE_CONVERSATION_ID=saved
  }
})

test('contract tracks first creation time and reclaims the held tree without partial success',async t=>{
  const {adapter,table,contract}=setup(t)
  table.add(61100,{parentPid:1,creationTime:'9000'})
  table.add(61101,{parentPid:61100,creationTime:'9001'})
  let directKill=false
  const child={pid:61100,exitCode:null,signalCode:null,kill(){directKill=true}}

  table.add(61102,{parentPid:1,creationTime:'8900'})
  await assert.rejects(()=>contract.terminate({pid:61102,exitCode:null,signalCode:null,kill(){directKill=true}},'SIGKILL'),
    {code:'PROCESS_UNVERIFIED'})
  assert.ok(table.get(61102))
  assert.equal(directKill,false)

  table.add(61103,{parentPid:1,creationTime:''})
  assert.throws(()=>contract.trackChild({pid:61103,exitCode:null,signalCode:null}),{code:'PROCESS_UNKNOWN'})
  const original=adapter.processInfo
  adapter.processInfo=pid=>{if(pid===61104)throw runtime.error('PS_FAILED');return original(pid)}
  assert.throws(()=>contract.trackChild({pid:61104,exitCode:null,signalCode:null}),{code:'PROCESS_UNKNOWN'})
  adapter.processInfo=original
  assert.throws(()=>contract.trackChild({pid:0,exitCode:null,signalCode:null}),{code:'INVALID_PID'})
  const {EventEmitter}=require('node:events')
  const pending=new EventEmitter()
  assert.equal(contract.trackChild(pending),null)

  const tracked=contract.trackChild(child)
  assert.deepEqual(tracked,{pid:61100,processStart:'9000'})
  const report=await contract.terminate(child,'SIGKILL')
  assert.equal(report.ok,true)
  assert.equal(report.rootGone,true)
  assert.equal(report.killed.some(x=>x.pid===61100),true)
  assert.equal(report.killed.some(x=>x.pid===61101),true)
  assert.equal(table.get(61100),null)
  assert.equal(table.get(61101),null)
  assert.equal(directKill,false)

  table.add(61110,{parentPid:1,creationTime:'9100'})
  const reused={pid:61110,exitCode:null,signalCode:null,kill(){directKill=true}}
  const first=contract.trackChild(reused)
  assert.deepEqual(first,{pid:61110,processStart:'9100'})
  // A later PID reuse must not replace the first captured creation time.
  table.add(61110,{parentPid:1,creationTime:'9200'})
  assert.deepEqual(contract.trackChild(reused),first)
  await assert.rejects(()=>contract.terminate(reused,'SIGKILL'),{code:'PROCESS_CHANGED'})
  assert.equal(table.get(61110).creationTime,'9200')
  assert.equal(directKill,false)

  table.add(61120,{parentPid:1,creationTime:'9300'})
  const unverified={pid:61120,exitCode:null,signalCode:null,kill(){directKill=true}}
  contract.trackChild(unverified)
  adapter.processInfo=pid=>{if(pid===61120)throw runtime.error('PS_FAILED');return original(pid)}
  await assert.rejects(()=>contract.terminate(unverified,'SIGKILL'),e=>{
    assert.equal(e.code,'STOP_FAILED')
    assert.equal(e.report.ok,false)
    assert.ok(e.report.errors.length>0)
    return true
  })
  adapter.processInfo=original
  assert.ok(table.get(61120))
  assert.equal(directKill,false)

  const exited=await contract.terminate({pid:61120,exitCode:0,signalCode:null,kill(){directKill=true}},'SIGKILL')
  assert.equal(exited,undefined)
  assert.equal(directKill,false)
})
