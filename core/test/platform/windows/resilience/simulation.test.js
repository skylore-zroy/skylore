'use strict'
// OS-06 Windows controller-layer simulation. Real temporary files and real
// sockets/named pipes run against the injected Windows adapter where ACL and
// Win32_Process are simulated on non-Windows hosts; native.test.js covers the
// real Windows system adapter.
const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path')
const {randomUUID,randomBytes}=require('node:crypto')
const {createWiring,waitUntil,runtime}=require('../contract/support.cjs')
const {createController,readEndpoint,request}=require('../../../../src/platform/windows/adapter')
const pipe=runtime.pipe

function rawSend(netImpl,socket,data,timeout=4000){
  return new Promise((resolve,reject)=>{
    const client=netImpl.createConnection(socket)
    let reply=null
    const timer=setTimeout(()=>{client.destroy();reject(new Error('raw timeout'))},timeout)
    client.on('error',()=>{})
    client.on('close',()=>{clearTimeout(timer);resolve(reply)})
    client.on('connect',()=>client.write(Buffer.isBuffer(data)?data:pipe.encode(data)))
    pipe.receive(client,value=>{reply=value;try{client.end()}catch{}})
  })
}

test('simulated Windows controllers: concurrent starts elect one owner and leave independent homes and processes parallel',async t=>{
  const {adapter,table,home,netImpl,contract}=createWiring(t,{homeName:'并发 启动 中文 路径'})
  table.add(62000,{parentPid:1,creationTime:'7777',name:'unrelated.exe'})
  const dispatch=req=>({op:req.op,value:req.payload?.value})
  const attempts=await Promise.allSettled(Array.from({length:4},()=>createController({
    home,instanceId:randomUUID(),secret:randomBytes(32).toString('hex'),fixture:true,dock:false,
    adapter,contract,dispatch
  })))
  const wins=attempts.filter(a=>a.status==='fulfilled')
  const losses=attempts.filter(a=>a.status==='rejected')
  assert.equal(wins.length,1)
  assert.equal(losses.length,3)
  for(const loss of losses)assert.equal(loss.reason.code,'LOCKED')
  const controller=wins[0].value
  t.after(async()=>{try{await controller.stop()}catch{}})
  assert.equal(controller.state,'ready')
  const lockFile=path.join(home,'controller.lock')
  const endpointFile=path.join(home,'runtime.json')
  const lockRaw=fs.readFileSync(lockFile,'utf8')
  const endpointRaw=fs.readFileSync(endpointFile,'utf8')
  const lockRecord=JSON.parse(lockRaw)
  assert.equal(lockRecord.instanceId,controller.instanceId)
  assert.equal(lockRecord.home,home)
  assert.equal(JSON.parse(endpointRaw).instanceId,controller.instanceId)
  const status=await request(home,{op:'status.read'},{adapter,contract,fixture:true,netImpl})
  assert.equal(status.instanceId,controller.instanceId)
  assert.equal(fs.readFileSync(lockFile,'utf8'),lockRaw)
  assert.equal(fs.readFileSync(endpointFile,'utf8'),endpointRaw)
  assert.equal(table.get(62000).creationTime,'7777')
  assert.equal(table.kills.includes(62000),false)

  const other=createWiring(t,{homeName:'独立 并行 中文 路径'})
  const second=await createController({
    home:other.home,instanceId:randomUUID(),secret:randomBytes(32).toString('hex'),
    fixture:true,dock:false,adapter:other.adapter,contract:other.contract,dispatch
  })
  t.after(async()=>{try{await second.stop()}catch{}})
  assert.notEqual(second.instanceId,controller.instanceId)
  assert.notEqual(second.socket,controller.socket)
  const secondStatus=await request(other.home,{op:'status.read'},{
    adapter:other.adapter,contract:other.contract,fixture:true,netImpl:other.netImpl
  })
  assert.equal(secondStatus.instanceId,second.instanceId)

  const stopped=await controller.stop()
  assert.equal(stopped.released,true)
  assert.equal(stopped.endpointRemoved,true)
  assert.equal(fs.existsSync(endpointFile),false)
  assert.equal(fs.existsSync(lockFile),false)
  const still=await request(other.home,{op:'status.read'},{
    adapter:other.adapter,contract:other.contract,fixture:true,netImpl:other.netImpl
  })
  assert.equal(still.instanceId,second.instanceId)
  await second.stop()
})

test('simulated Windows named pipe: lost frames, bad auth and partial writes keep one dispatch and clean ownership',async t=>{
  const {adapter,home,netImpl,contract}=createWiring(t,{homeName:'管道 断开 中文 路径'})
  const calls=[]
  const controller=await createController({
    home,instanceId:randomUUID(),secret:randomBytes(32).toString('hex'),fixture:true,dock:false,
    adapter,contract,dispatch:async req=>{
      calls.push({op:req.op,commandId:req.commandId,payload:req.payload})
      return {echo:req.payload}
    }
  })
  t.after(async()=>{try{await controller.stop()}catch{}})
  const record=readEndpoint(home,{adapter,contract,fixture:true})
  const requestId='req-lost-1'
  const body={v:1,type:'request',requestId,auth:record.secret,instanceId:record.instanceId,
    commandId:'lost-frame',op:'demo.echo',payload:{text:'丢失 回执',space:'中文 值'}}
  const client=netImpl.createConnection(record.socket)
  const closed=new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{client.destroy();reject(new Error('drop timeout'))},4000)
    client.on('error',()=>{})
    client.once('connect',()=>client.write(pipe.encode(body),()=>setTimeout(()=>client.destroy(),40)))
    client.once('close',()=>{clearTimeout(timer);resolve()})
  })
  await closed
  await waitUntil(()=>calls.length===1,'lost frame dispatch',5000)
  assert.deepEqual(calls[0],{op:'demo.echo',commandId:'lost-frame',payload:body.payload})

  await assert.rejects(()=>pipe.sendRequest({
    pipe:record.socket,secret:'0'.repeat(64),instanceId:record.instanceId,op:'demo.echo',
    payload:{value:'x'},commandId:'bad-secret',netImpl
  }),{code:'NOT_AUTHORIZED'})
  await assert.rejects(()=>pipe.sendRequest({
    pipe:record.socket,secret:record.secret,instanceId:randomUUID(),op:'demo.echo',
    payload:{value:'x'},commandId:'bad-instance',netImpl
  }),{code:'BAD_REPLY'})
  const stale=await rawSend(netImpl,record.socket,{...body,requestId:'req-stale',instanceId:randomUUID(),
    commandId:'bad-raw-instance'})
  assert.equal(stale.type,'error')
  assert.equal(stale.ok,false)
  assert.equal(stale.error,'STALE_INSTANCE')
  assert.equal(stale.committed,false)
  assert.equal(stale.requestId,'req-stale')
  assert.equal(stale.instanceId,record.instanceId)
  assert.equal(calls.length,1)

  const partial=netImpl.createConnection(record.socket)
  await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{partial.destroy();reject(new Error('partial timeout'))},4000)
    partial.on('error',()=>{})
    partial.once('connect',()=>partial.write(Buffer.from([0,0]),()=>setTimeout(()=>{partial.destroy();resolve()},30)))
  })
  await new Promise(resolve=>setTimeout(resolve,80))
  assert.equal(calls.length,1)
  assert.equal(controller.state,'ready')

  const echoed=await request(home,{op:'demo.echo',commandId:'after-loss',payload:{value:'正常 通信'}},{
    adapter,contract,fixture:true,netImpl
  })
  assert.deepEqual(echoed,{echo:{value:'正常 通信'}})
  assert.deepEqual(calls.map(c=>c.commandId),['lost-frame','after-loss'])

  const quit=await request(home,{op:'runtime.quit',payload:{source:'os06-sim'}},{
    adapter,contract,fixture:true,netImpl
  })
  const report=await controller.stop()
  assert.equal(report.operationId,quit.operationId)
  assert.equal(report.released,true)
  assert.equal(report.endpointRemoved,true)
  assert.equal(fs.existsSync(path.join(home,'runtime.json')),false)
  assert.equal(fs.existsSync(path.join(home,'controller.lock')),false)
  const next=await createController({
    home,instanceId:randomUUID(),secret:randomBytes(32).toString('hex'),
    fixture:true,dock:false,adapter,contract,dispatch:()=>({echo:{}})
  })
  assert.equal(next.state,'ready')
  await next.stop()
})
