'use strict'
// OS-03-wire lifecycle tests: start, authenticated request/receipt/status,
// quit/exit cleanup, lock contention and unrelated-process protection.
// Runs on any host with real temporary files and real local sockets/processes;
// Windows ACL/process tables are simulated outside native Windows.
const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path')
const {spawn}=require('node:child_process')
const {randomUUID,randomBytes}=require('node:crypto')
const {error}=require('../../../../src/platform/common/errors')
const {
  runtime,createWiring,waitUntil,waitForLine,makeSocketDir,sid
}=require('./support.cjs')
const {createController,readEndpoint,request}=require('../../../../src/platform/windows/adapter')
const pipe=runtime.pipe,lock=runtime.lock,security=runtime.security

function fakeChild(pid){return {pid,exitCode:null,signalCode:null,kill(){throw new Error('child.kill must not be used')}}}

test('wired controller starts, serves receipt/status requests and quits releasing lock and endpoint',async t=>{
  const {adapter,table,home,netImpl,entry,contract}=createWiring(t,{homeName:'接线 中文 路径'})
  const instanceId=randomUUID(),secret=randomBytes(32).toString('hex')
  const calls=[]
  const dispatch=req=>{
    calls.push({op:req.op,commandId:req.commandId,payload:req.payload})
    if(req.op==='demo.echo')return {committed:true,value:req.payload.value}
    throw error('UNSUPPORTED_OPERATION')
  }
  const controller=await createController({
    home,instanceId,secret,fixture:true,dock:false,
    adapter,contract,dispatch
  })
  t.after(async()=>{try{await controller.stop()}catch{}})
  assert.equal(controller.state,'ready')
  assert.equal(controller.home,home)
  assert.equal(controller.socket,pipe.pipePath(home,sid,{platform:'posix'}))

  const lockFile=path.join(home,'controller.lock')
  const endpointFile=path.join(home,'runtime.json')
  const loadedLock=lock.readLock(lockFile,{adapter})
  assert.equal(loadedLock.record.instanceId,instanceId)
  assert.equal(loadedLock.record.home,home)
  assert.equal(loadedLock.record.processStart,table.get(process.pid).creationTime)
  const stored=security.readJSON(endpointFile,undefined,{adapter})
  assert.deepEqual(stored,{instanceId,socket:controller.socket,secret,pid:process.pid,fixture:true,dock:false})

  const record=readEndpoint(home,{adapter,contract,fixture:true})
  assert.deepEqual(record,stored)
  const hello=await request(home,{op:'hello'},{adapter,contract,fixture:true,netImpl})
  assert.equal(hello.protocolRev,1)
  assert.equal(hello.state,'ready')
  assert.equal(hello.cursor.instanceId,instanceId)
  const status1=await request(home,{op:'status.read'},{adapter,contract,fixture:true,netImpl})
  assert.equal(status1.state,'ready')
  assert.equal(status1.instanceId,instanceId)
  assert.equal(status1.pid,process.pid)
  assert.deepEqual(status1.projects,[])
  assert.equal(status1.cursor.instanceId,instanceId)
  assert.ok(status1.cursor.seq>=1)

  // Inspect the full receipt shape through the public contract.connect path.
  const rawReply=await new Promise((resolve,reject)=>{
    const client=contract.connect({socket:record.socket})
    const timer=setTimeout(()=>{client.destroy();reject(new Error('receipt timeout'))},5000)
    client.on('error',reject)
    client.on('connect',()=>client.write(pipe.encode({
      v:1,type:'request',requestId:'req-raw-1',auth:secret,instanceId,
      commandId:'cmd-raw-1',op:'demo.echo',payload:{value:'原始 回执'}
    })))
    pipe.receive(client,reply=>{clearTimeout(timer);client.end();resolve(reply)})
  })
  assert.equal(rawReply.v,1)
  assert.equal(rawReply.type,'receipt')
  assert.equal(rawReply.ok,true)
  assert.equal(rawReply.requestId,'req-raw-1')
  assert.equal(rawReply.instanceId,instanceId)
  assert.deepEqual(rawReply.data,{committed:true,value:'原始 回执'})
  assert.equal(calls.length,1)
  assert.equal(calls[0].commandId,'cmd-raw-1')

  const echoed=await request(home,{
    op:'demo.echo',commandId:'cmd-2',payload:{value:'值 与 空格'}
  },{adapter,contract,fixture:true,netImpl})
  assert.deepEqual(echoed,{committed:true,value:'值 与 空格'})
  assert.equal(calls.length,2)
  const status2=await request(home,{op:'status.read'},{adapter,contract,fixture:true,netImpl})
  assert.ok(status2.cursor.seq>status1.cursor.seq)
  await assert.rejects(()=>request(home,{op:'demo.missing'},{adapter,contract,fixture:true,netImpl}),
    {code:'UNSUPPORTED_OPERATION'})

  const quit=await request(home,{op:'runtime.quit',payload:{source:'test'}},{
    adapter,contract,fixture:true,netImpl
  })
  assert.equal(typeof quit.operationId,'string')
  assert.equal(quit.quitGeneration,1)
  const report=await controller.stop()
  assert.equal(controller.state,'stopped')
  assert.equal(report.state,'stopped')
  assert.equal(report.endpointRemoved,true)
  assert.equal(report.released,true)
  assert.equal(report.operationId,quit.operationId)
  assert.equal(await controller.stop(),report)
  assert.equal(fs.existsSync(endpointFile),false)
  assert.equal(fs.existsSync(lockFile),false)
  const lastStop=JSON.parse(fs.readFileSync(path.join(home,'last-stop.json'),'utf8'))
  assert.equal(lastStop.instanceId,instanceId)
  assert.equal(lastStop.operationId,quit.operationId)
  assert.equal(lastStop.quitGeneration,1)
  assert.equal(lastStop.released,true)
  assert.deepEqual(lastStop.unconfirmed,[])

  const connectionsBefore=netImpl.stats.connections
  await assert.rejects(()=>request(home,{op:'status.read'},{adapter,contract,fixture:true,netImpl}),
    {code:'OFFLINE'})
  assert.equal(netImpl.stats.connections,connectionsBefore,'no connect after OFFLINE')

  // A fresh controller can reuse the same home after a clean exit.
  const next=await createController({
    home,instanceId:randomUUID(),secret:randomBytes(32).toString('hex'),
    fixture:true,dock:false,adapter,contract,dispatch
  })
  const nextStatus=await request(home,{op:'status.read'},{adapter,contract,fixture:true,netImpl})
  assert.equal(nextStatus.instanceId,next.instanceId)
  await next.stop()
  assert.equal(fs.existsSync(lockFile),false)
})

test('contending controller fails LOCKED without deleting valid lock or killing unrelated processes',async t=>{
  const {adapter,table,home,netImpl,entry,contract}=createWiring(t,{homeName:'竞争 中文 路径'})
  const dispatch=()=>({ok:true})
  const controller=await createController({
    home,instanceId:randomUUID(),secret:randomBytes(32).toString('hex'),
    fixture:true,dock:false,adapter,contract,dispatch
  })
  t.after(async()=>{try{await controller.stop()}catch{}})
  table.add(62000,{parentPid:1,creationTime:'7777',name:'unrelated.exe'})
  const lockFile=path.join(home,'controller.lock')
  const endpointFile=path.join(home,'runtime.json')
  const lockRaw=fs.readFileSync(lockFile,'utf8')
  const endpointRaw=fs.readFileSync(endpointFile,'utf8')

  await assert.rejects(()=>createController({
    home,instanceId:randomUUID(),secret:randomBytes(32).toString('hex'),
    fixture:true,dock:false,adapter,contract,dispatch
  }),{code:'LOCKED'})
  assert.equal(fs.readFileSync(lockFile,'utf8'),lockRaw)
  assert.equal(fs.readFileSync(endpointFile,'utf8'),endpointRaw)
  const status=await request(home,{op:'status.read'},{adapter,contract,fixture:true,netImpl})
  assert.equal(status.instanceId,controller.instanceId)
  assert.equal(table.get(62000).creationTime,'7777')
  assert.equal(table.kills.includes(62000),false)

  // trackChild uses first-seen creation time; terminate reclaims only the
  // tracked tree and never falls back to killing an unverified PID.
  table.add(62100,{parentPid:1,creationTime:'8000',name:'tracked.exe'})
  table.add(62101,{parentPid:62100,creationTime:'8001',name:'child.exe'})
  const tracked=fakeChild(62100)
  assert.deepEqual(entry.trackChild(tracked),{pid:62100,processStart:'8000'})
  const report=await entry.terminate(tracked,'SIGKILL')
  assert.equal(report.ok,true)
  assert.equal(report.rootGone,true)
  assert.ok(report.killed.some(item=>item.pid===62100))
  assert.ok(report.killed.some(item=>item.pid===62101))
  assert.equal(table.get(62100),null)
  assert.equal(table.get(62101),null)
  assert.equal(table.get(62000).creationTime,'7777')
  assert.equal(table.kills.includes(62000),false)

  await assert.rejects(()=>entry.terminate(fakeChild(62000),'SIGKILL'),{code:'PROCESS_UNVERIFIED'})
  assert.ok(table.get(62000))
  assert.equal(table.kills.includes(62000),false)
  await controller.stop()
  assert.ok(table.get(62000),'controller stop must not kill unrelated processes')
})

test('controller process exit cleanup removes only its own endpoint and lock',async t=>{
  const root=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'skylore-os03w-exit-'))
  t.after(()=>{try{fs.rmSync(root,{recursive:true,force:true})}catch{}})
  const home=path.join(root,'家 目录 中文')
  const sockets=makeSocketDir(t)
  const fixture=path.join(__dirname,'fixtures','controller-exit.cjs')
  const child=spawn(process.execPath,[fixture,home,sockets],{
    stdio:['pipe','pipe','pipe'],windowsHide:true
  })
  t.after(()=>{try{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL')}catch{}})
  let stderr=''
  child.stderr.on('data',chunk=>{stderr+=chunk})
  const ready=JSON.parse(await waitForLine(child.stdout))
  assert.equal(ready.ready,true,stderr)
  assert.equal(fs.existsSync(path.join(home,'runtime.json')),true)
  assert.equal(fs.existsSync(path.join(home,'controller.lock')),true)
  fs.writeFileSync(path.join(home,'keep.txt'),'保留')
  fs.writeFileSync(path.join(home,'other.lock'),'foreign')
  const exit=new Promise(resolve=>child.once('exit',(code,signal)=>resolve({code,signal})))
  child.stdin.end()
  const result=await exit
  assert.equal(result.code,0)
  await waitUntil(()=>!fs.existsSync(path.join(home,'runtime.json'))&&
    !fs.existsSync(path.join(home,'controller.lock')))
  assert.equal(fs.readFileSync(path.join(home,'keep.txt'),'utf8'),'保留')
  assert.equal(fs.readFileSync(path.join(home,'other.lock'),'utf8'),'foreign')
})
