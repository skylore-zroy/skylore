'use strict'
// OS-03-wire error-path tests: authentication failures never dispatch,
// endpoint/lock identity checks are not downgraded, and invalid lock records
// are preserved instead of deleted.
const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path')
const {randomUUID,randomBytes}=require('node:crypto')
const {
  runtime,createWiring,createSimulatedAdapter,makeSocketDir,createMappedNet,sid
}=require('./support.cjs')
const {createController,readEndpoint,request}=require('../../../../src/platform/windows/adapter')
const pipe=runtime.pipe,security=runtime.security

function rawSend(netImpl,socket,data,timeout=4000){
  return new Promise((resolve,reject)=>{
    const client=netImpl.createConnection(socket)
    let reply=null
    const timer=setTimeout(()=>{client.destroy();reject(new Error('timeout'))},timeout)
    client.on('error',()=>{})
    client.on('close',()=>{clearTimeout(timer);resolve(reply)})
    client.on('connect',()=>client.write(Buffer.isBuffer(data)?data:pipe.encode(data)))
    pipe.receive(client,value=>{reply=value;try{client.end()}catch{}})
  })
}

test('authentication failures reject wrong secret/instance and malformed requests before dispatch',async t=>{
  const {adapter,home,netImpl,contract}=createWiring(t,{homeName:'认证 中文 路径'})
  const instanceId=randomUUID(),secret=randomBytes(32).toString('hex')
  const calls=[]
  const controller=await createController({
    home,instanceId,secret,fixture:true,dock:false,
    adapter,contract,dispatch:req=>{calls.push(req.op);return {echo:req.payload}}
  })
  t.after(async()=>{try{await controller.stop()}catch{}})
  const record=readEndpoint(home,{adapter,contract,fixture:true})
  const base={
    v:1,type:'request',requestId:'req-1',auth:secret,instanceId,
    commandId:'cmd-1',op:'demo.echo',payload:{value:'ok'}
  }
  const send=spec=>pipe.sendRequest({
    pipe:record.socket,secret,instanceId,op:'demo.echo',payload:{value:'ok'},netImpl,...spec
  })
  await assert.rejects(()=>send({secret:'0'.repeat(64)}),{code:'NOT_AUTHORIZED'})
  await assert.rejects(()=>send({secret:'short'}),{code:'NOT_AUTHORIZED'})
  // A reply carrying the real instance id is rejected by the client as
  // BAD_REPLY when it expected a different (stale) instance; inspect the raw
  // server error too so the server-side identity error is explicit.
  await assert.rejects(()=>send({instanceId:randomUUID()}),{code:'BAD_REPLY'})
  const stale=await rawSend(netImpl,record.socket,{...base,instanceId:randomUUID()})
  assert.equal(stale.type,'error')
  assert.equal(stale.ok,false)
  assert.equal(stale.error,'STALE_INSTANCE')
  assert.equal(stale.committed,false)
  assert.equal(stale.requestId,'req-1')
  assert.equal(stale.instanceId,instanceId)
  assert.deepEqual(calls,[])

  const noAuth=await rawSend(netImpl,record.socket,{...base,auth:undefined})
  assert.equal(noAuth.type,'error')
  assert.equal(noAuth.ok,false)
  assert.equal(noAuth.error,'NOT_AUTHORIZED')
  assert.equal(noAuth.committed,false)
  assert.equal(JSON.stringify(noAuth).includes(secret),false)
  const badPayload=await rawSend(netImpl,record.socket,{...base,payload:[]})
  assert.equal(badPayload.type,'error')
  assert.equal(badPayload.error,'INVALID_PAYLOAD')
  const badFrame=await rawSend(netImpl,record.socket,Buffer.from([0,0,0,1,255]))
  assert.equal(badFrame,null)
  assert.deepEqual(calls,[])
  assert.equal(controller.state,'ready')

  const good=await send({payload:{value:'正常 请求'}})
  assert.deepEqual(good,{echo:{value:'正常 请求'}})
  assert.deepEqual(calls,['demo.echo'])
})

test('endpoint and controller identity checks reject tampering, dead/reused or unconfirmable owners before connect',async t=>{
  const {adapter,table,home,netImpl,contract}=createWiring(t,{homeName:'身份 中文 路径'})
  const instanceId=randomUUID(),secret=randomBytes(32).toString('hex')
  const controller=await createController({
    home,instanceId,secret,fixture:true,dock:false,
    adapter,contract,dispatch:()=>({ok:true})
  })
  t.after(async()=>{try{await controller.stop()}catch{}})
  const endpointFile=path.join(home,'runtime.json')
  const lockFile=path.join(home,'controller.lock')
  const good=security.readJSON(endpointFile,undefined,{adapter})
  const goodLockRaw=fs.readFileSync(lockFile,'utf8')
  const read=()=>readEndpoint(home,{adapter,contract,fixture:true})
  const connections=()=>netImpl.stats.connections
  assert.equal(read().instanceId,instanceId)

  const otherPipe=pipe.pipePath(path.join(path.dirname(home),'other'),sid,{platform:'posix'})
  const patches=[
    [{socket:otherPipe},'UNSAFE_ENDPOINT'],
    [{socket:'\\\\server\\pipe\\skylore-'+'a'.repeat(24)},'UNSAFE_ENDPOINT'],
    [{socket:'not-a-pipe'},'UNSAFE_ENDPOINT'],
    [{instanceId:randomUUID()},'UNSAFE_ENDPOINT'],
    [{instanceId:'not-a-uuid'},'UNSAFE_ENDPOINT'],
    [{pid:process.pid+1},'UNSAFE_ENDPOINT'],
    [{pid:1},'UNSAFE_ENDPOINT'],
    [{secret:''},'UNSAFE_ENDPOINT'],
    [{secret:'f'.repeat(63)},'UNSAFE_ENDPOINT'],
    [{fixture:'yes'},'UNSAFE_ENDPOINT'],
    [{dock:undefined},'UNSAFE_ENDPOINT']
  ]
  const before=connections()
  for(const [patch,code] of patches){
    security.writeJSON(endpointFile,{...good,...patch},{adapter,code:'UNSAFE_RUNTIME_FILE'})
    assert.throws(read,{code},JSON.stringify(patch))
    await assert.rejects(()=>request(home,{op:'status.read'},{adapter,contract,fixture:true,netImpl}),
      {code})
  }
  assert.equal(connections(),before,'tampered endpoint never connects')
  security.writeJSON(endpointFile,good,{adapter,code:'UNSAFE_RUNTIME_FILE'})
  assert.throws(()=>readEndpoint(home,{adapter,contract,fixture:false}),{code:'MODE_MISMATCH'})
  assert.equal(connections(),before)
  const status=await request(home,{op:'status.read'},{adapter,contract,fixture:true,netImpl})
  assert.equal(status.instanceId,instanceId)

  const originalInfo=adapter.processInfo
  const row=table.get(process.pid)
  adapter.processInfo=pid=>{if(pid===process.pid)throw runtime.errors.error('PS_FAILED');return originalInfo(pid)}
  const afterStatus=connections()
  assert.throws(read,{code:'LOCK_UNCONFIRMED'})
  await assert.rejects(()=>request(home,{op:'status.read'},{adapter,contract,fixture:true,netImpl}),
    {code:'LOCK_UNCONFIRMED'})
  adapter.processInfo=originalInfo
  assert.equal(connections(),afterStatus)

  table.remove(process.pid)
  assert.throws(read,{code:'OFFLINE'})
  await assert.rejects(()=>request(home,{op:'status.read'},{adapter,contract,fixture:true,netImpl}),
    {code:'OFFLINE'})
  table.add(process.pid,{parentPid:row.parentPid,creationTime:row.creationTime,name:row.name})
  assert.doesNotThrow(read)

  table.add(process.pid,{parentPid:row.parentPid,creationTime:'99999',name:'reused.exe'})
  assert.throws(read,{code:'OFFLINE'})
  assert.equal(connections(),afterStatus)
  table.add(process.pid,{parentPid:row.parentPid,creationTime:row.creationTime,name:row.name})
  assert.doesNotThrow(read)

  const lockRecord=JSON.parse(goodLockRaw)
  for(const bad of [
    JSON.stringify({...lockRecord,processStart:'not-a-number'}),
    JSON.stringify({...lockRecord,pid:0}),
    'not-json'
  ]){
    fs.writeFileSync(lockFile,bad)
    assert.throws(read,{code:'LOCK_UNCONFIRMED'})
    assert.equal(fs.readFileSync(lockFile,'utf8'),bad,'invalid lock is preserved')
    assert.equal(connections(),afterStatus)
  }
  fs.unlinkSync(lockFile)
  assert.throws(read,{code:'OFFLINE'})
  fs.writeFileSync(lockFile,goodLockRaw)
  assert.doesNotThrow(read)
})

test('missing or corrupt endpoint records fail before any connection',async t=>{
  const {adapter,contract,netImpl,home}=createWiring(t,{homeName:'缺失 中文 路径'})
  const connections=()=>netImpl.stats.connections
  assert.throws(()=>readEndpoint(home,{adapter,contract,fixture:true}),{code:'OFFLINE'})
  assert.equal(connections(),0)
  fs.writeFileSync(path.join(home,'runtime.json'),'not-json')
  assert.throws(()=>readEndpoint(home,{adapter,contract,fixture:true}),{code:'CORRUPT_RUNTIME_FILE'})
  assert.equal(connections(),0)
  await assert.rejects(()=>request(home,{op:'status.read'},{adapter,contract,fixture:true,netImpl}),
    {code:'CORRUPT_RUNTIME_FILE'})
  assert.equal(connections(),0)
})

test('stop never deletes a modified or unverifiable lock and reports release failure',async t=>{
  const {adapter,home,contract}=createWiring(t,{homeName:'锁 保留 中文 路径'})
  const controller=await createController({
    home,instanceId:randomUUID(),secret:randomBytes(32).toString('hex'),
    fixture:true,dock:false,adapter,contract,dispatch:()=>({ok:true})
  })
  const lockFile=path.join(home,'controller.lock')
  const endpointFile=path.join(home,'runtime.json')
  const bad=JSON.stringify({version:1,kind:'skylore-lock',pid:process.pid,processStart:'bad'})
  fs.writeFileSync(lockFile,bad)
  const report=await controller.stop()
  assert.equal(report.state,'stopped')
  assert.equal(report.endpointRemoved,true)
  assert.equal(report.released,false)
  assert.equal(fs.existsSync(endpointFile),false)
  assert.equal(fs.readFileSync(lockFile,'utf8'),bad)
  assert.equal(await controller.stop(),report)
  assert.equal(fs.readFileSync(lockFile,'utf8'),bad)
})
