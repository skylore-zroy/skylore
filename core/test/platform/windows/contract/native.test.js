'use strict'
// Native Windows wiring tests. Skipped on every other host; never replaced by
// simulation. These use the real system adapter (ACL, Win32_Process, named
// pipes) and the real shared CLI/daemon through the public platform selector.
const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const net=require('node:net')
const {spawnSync}=require('node:child_process')
const {randomUUID,randomBytes}=require('node:crypto')
const runtime=require('../../../../src/platform/windows/runtime')
const {
  createWindowsAdapter,createController,readEndpoint,request
}=require('../../../../src/platform/windows/adapter')
const skip=process.platform!=='win32'
const coreDir=path.resolve(__dirname,'../../../..')
const cli=path.join(coreDir,'l0','cli.mjs')
const pipe=runtime.pipe,lock=runtime.lock

function tempRoot(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'skylore-os03w-native-中文 空格-'))
  t.after(()=>{try{fs.rmSync(dir,{recursive:true,force:true})}catch{}})
  return dir
}
function waitUntil(fn,timeoutMs=30000,intervalMs=100){
  return new Promise((resolve,reject)=>{
    const deadline=Date.now()+timeoutMs
    const tick=async()=>{
      try{if(await fn())return resolve(true)}catch{}
      if(Date.now()>=deadline)return reject(new Error('condition timeout'))
      setTimeout(tick,intervalMs)
    }
    tick()
  })
}
function runCli(env,args,{timeout=120000}={}){
  const result=spawnSync(process.execPath,[cli,'--home',env.SKYLORE_HOME,'--fixture','--headless',...args],{
    cwd:path.dirname(env.SKYLORE_HOME),env,encoding:'utf8',timeout,windowsHide:true
  })
  if(result.error)throw result.error
  const lines=(result.stdout||'').trim().split(/\r?\n/).filter(Boolean)
  const value=JSON.parse(lines[lines.length-1]||'{}')
  return {code:result.status,value,stdout:result.stdout,stderr:result.stderr}
}
function rawSend(socket,data,timeout=4000){
  return new Promise((resolve,reject)=>{
    const client=net.createConnection(socket)
    let reply=null
    const timer=setTimeout(()=>{client.destroy();reject(new Error('timeout'))},timeout)
    client.on('error',()=>{})
    client.on('close',()=>{clearTimeout(timer);resolve(reply)})
    client.on('connect',()=>client.write(Buffer.isBuffer(data)?data:pipe.encode(data)))
    pipe.receive(client,value=>{reply=value;try{client.end()}catch{}})
  })
}

test('native Windows: wired controller start/request/receipt/status/quit with identity checks',{skip},async t=>{
  const root=tempRoot(t)
  const adapter=require('../../../../src/platform/windows/runtime/adapters').createSystemAdapter()
  const wiring=createWindowsAdapter({
    adapter,env:{SKYLORE_HOME:path.join(root,'家 目录')},cwd:root
  })
  const {entry,contract}=wiring
  const home=path.join(root,'家 目录 中文')
  const instanceId=randomUUID(),secret=randomBytes(32).toString('hex')
  const calls=[]
  const dispatch=req=>{
    calls.push(req.op)
    return {committed:true,echo:req.payload}
  }
  const controller=await createController({
    home,instanceId,secret,fixture:true,dock:false,adapter,contract,dispatch
  })
  t.after(async()=>{try{await controller.stop()}catch{}})
  assert.equal(controller.state,'ready')
  assert.match(controller.socket,/^\\\\\.\\pipe\\skylore-[a-f0-9]{24}$/)
  const lockFile=path.join(home,'controller.lock')
  const endpointFile=path.join(home,'runtime.json')
  const loaded=lock.readLock(lockFile,{adapter})
  assert.equal(loaded.record.instanceId,instanceId)
  assert.equal(loaded.record.home,controller.home)
  assert.ok(loaded.record.processStart)
  const record=readEndpoint(home,{adapter,contract,fixture:true})
  assert.equal(record.socket,controller.socket)
  assert.equal(record.secret,secret)

  const hello=await request(home,{op:'hello'},{adapter,contract,fixture:true})
  assert.equal(hello.protocolRev,1)
  const status=await request(home,{op:'status.read'},{adapter,contract,fixture:true})
  assert.equal(status.state,'ready')
  assert.equal(status.instanceId,instanceId)
  const echoed=await request(home,{
    op:'demo.echo',commandId:'cmd-native-1',payload:{value:'中文 回执'}
  },{adapter,contract,fixture:true})
  assert.deepEqual(echoed,{committed:true,echo:{value:'中文 回执'}})
  assert.deepEqual(calls,['demo.echo'])

  await assert.rejects(()=>pipe.sendRequest({
    pipe:record.socket,secret:'0'.repeat(64),instanceId,op:'demo.echo',
    payload:{value:'x'},commandId:'cmd-native-bad'
  }),{code:'NOT_AUTHORIZED'})
  // A reply carries the controller's own instanceId, so a client that
  // expected a different (stale) instance classifies it as BAD_REPLY before
  // reading the error code. Inspect the raw server frame too so the server's
  // STALE_INSTANCE check, committed:false and absence of dispatch stay explicit.
  const staleRequestId='req-native-stale'
  await assert.rejects(()=>pipe.sendRequest({
    pipe:record.socket,secret,instanceId:randomUUID(),op:'demo.echo',
    payload:{value:'x'},commandId:'cmd-native-bad2',requestId:staleRequestId
  }),{code:'BAD_REPLY'})
  const stale=await rawSend(record.socket,{
    v:1,type:'request',requestId:staleRequestId,auth:secret,instanceId:randomUUID(),
    commandId:'cmd-native-bad3',op:'demo.echo',payload:{value:'x'}
  })
  assert.equal(stale&&stale.type,'error')
  assert.equal(stale.ok,false)
  assert.equal(stale.error,'STALE_INSTANCE')
  assert.equal(stale.committed,false)
  assert.equal(stale.requestId,staleRequestId)
  assert.equal(stale.instanceId,instanceId)
  assert.deepEqual(calls,['demo.echo'])

  const lockRaw=fs.readFileSync(lockFile,'utf8')
  await assert.rejects(()=>createController({
    home,instanceId:randomUUID(),secret:randomBytes(32).toString('hex'),
    fixture:true,dock:false,adapter,contract,dispatch
  }),{code:'LOCKED'})
  assert.equal(fs.readFileSync(lockFile,'utf8'),lockRaw)
  assert.equal(entry.isGone(process.pid),false)

  const quit=await request(home,{op:'runtime.quit',payload:{source:'native-test'}},{
    adapter,contract,fixture:true
  })
  assert.equal(typeof quit.operationId,'string')
  const report=await controller.stop()
  assert.equal(report.released,true)
  assert.equal(report.endpointRemoved,true)
  await waitUntil(()=>!fs.existsSync(endpointFile)&&!fs.existsSync(lockFile))
  const lastStop=JSON.parse(fs.readFileSync(path.join(home,'last-stop.json'),'utf8'))
  assert.equal(lastStop.instanceId,instanceId)
  assert.equal(lastStop.operationId,quit.operationId)
  assert.equal(lastStop.released,true)
  assert.deepEqual(lastStop.unconfirmed,[])
  assert.throws(()=>readEndpoint(home,{adapter,contract,fixture:true}),{code:'OFFLINE'})
})

test('native Windows: shared CLI start/status/hello/quit uses the public Windows entry',{skip},t=>{
  const root=tempRoot(t)
  const home=path.join(root,'后台 家 目录')
  const env={...process.env,SKYLORE_HOME:home}
  for(const key of ['SKYLORE_CONVERSATION_ID','CLAUDE_CODE_SESSION_ID','CODEX_THREAD_ID'])delete env[key]
  const started=runCli(env,['start'])
  assert.equal(started.code,0,started.stderr)
  assert.equal(started.value.ok,true)
  assert.equal(started.value.data.state,'ready')
  const pid=started.value.data.pid
  assert.ok(Number.isInteger(pid)&&pid>1)

  const status=runCli(env,['status'])
  assert.equal(status.code,0,status.stderr)
  assert.equal(status.value.ok,true)
  assert.equal(status.value.data.state,'ready')
  assert.equal(status.value.data.instanceId,started.value.data.instanceId)
  const hello=runCli(env,['--no-start','rpc','hello','{}'])
  assert.equal(hello.code,0,hello.stderr)
  assert.equal(hello.value.ok,true)
  assert.equal(hello.value.data.protocolRev,1)
  const read=runCli(env,['--no-start','rpc','status.read','{}'])
  assert.equal(read.code,0,read.stderr)
  assert.equal(read.value.ok,true)
  assert.equal(read.value.data.instanceId,started.value.data.instanceId)

  const quit=runCli(env,['quit'])
  assert.equal(quit.code,0,quit.stderr)
  assert.equal(quit.value.ok,true)
  assert.equal(quit.value.data.released,true)
  assert.deepEqual(quit.value.data.unconfirmed,[])
  return waitUntil(()=>!fs.existsSync(path.join(home,'runtime.json'))&&
    !fs.existsSync(path.join(home,'controller.lock')),30000,100).then(()=>{
      const adapters=require('../../../../src/platform/windows/runtime/adapters')
      const adapter=adapters.createSystemAdapter()
      assert.equal(adapter.processInfo(pid),null,'daemon exited')
    })
})
