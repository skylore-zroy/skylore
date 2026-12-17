'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {runtime,createSimulatedAdapter}=require('./support.cjs')
const background=runtime.background

test('startBackground spawns detached, captures identity, waits for readiness and exposes safe stop',async()=>{
  const {adapter,table}=createSimulatedAdapter({sleep:async()=>{}})
  const spawns=[]
  let unrefCalled=false
  adapter.spawnDetached=(command,args,options)=>{
    spawns.push({command,args,options})
    table.add(60001,{parentPid:process.pid,creationTime:'5000'})
    table.add(60002,{parentPid:60001,creationTime:'5001'})
    return {pid:60001,unref(){unrefCalled=true}}
  }
  const probes=[]
  const started=await background.startBackground({
    command:'C:\\Program Files\\nodejs\\node.exe',
    args:['C:\\Skylore 项目\\core\\src\\l0\\daemon.js','--home','C:\\Users\\测试 用户\\home'],
    cwd:'C:\\Skylore 项目',
    env:{SKYLORE_HOME:'C:\\Users\\测试 用户\\home'},
    adapter,timeoutMs:100,sleep:async()=>{},
    probe:async context=>{probes.push(context);return probes.length>=2}
  })
  assert.equal(started.pid,60001)
  assert.equal(started.processStart,'5000')
  assert.equal(started.ready,true)
  assert.equal(unrefCalled,true)
  assert.equal(spawns.length,1)
  assert.equal(spawns[0].command,'C:\\Program Files\\nodejs\\node.exe')
  assert.deepEqual(spawns[0].args,['C:\\Skylore 项目\\core\\src\\l0\\daemon.js','--home','C:\\Users\\测试 用户\\home'])
  assert.equal(spawns[0].options.cwd,'C:\\Skylore 项目')
  assert.equal(spawns[0].options.env.SKYLORE_HOME,'C:\\Users\\测试 用户\\home')
  assert.equal(probes.length,2)
  assert.deepEqual(probes[0],{pid:60001,processStart:'5000'})
  const stopped=await started.stop({sleep:async()=>{},pollMs:1,timeoutMs:500})
  assert.equal(stopped.ok,true)
  assert.deepEqual(stopped.killed.map(x=>x.pid).sort(),[60001,60002])
  assert.equal(table.get(60001),null)
  assert.equal(table.get(60002),null)
})

test('startBackground timeout reclaims only the verified child tree',async()=>{
  const {adapter,table}=createSimulatedAdapter({sleep:async()=>{}})
  adapter.spawnDetached=()=>{
    table.add(60010,{parentPid:process.pid,creationTime:'6000'})
    table.add(60011,{parentPid:60010,creationTime:'6001'})
    table.add(60012,{parentPid:60011,creationTime:'6002'})
    table.add(60013,{parentPid:1,creationTime:'100'}) // unrelated
    return {pid:60010,unref(){}}
  }
  await assert.rejects(()=>background.startBackground({
    command:'node.exe',args:['daemon.js'],adapter,timeoutMs:20,pollMs:1,
    sleep:async()=>{},
    probe:async()=>{throw runtime.error('OFFLINE')}
  }),error=>{
    assert.equal(error.code,'START_TIMEOUT')
    assert.equal(error.lastError,'OFFLINE')
    assert.equal(error.pid,60010)
    assert.equal(error.processStart,'6000')
    assert.equal(error.ready,false)
    assert.equal(error.cleanup.attempted,true)
    assert.equal(error.cleanup.ok,true)
    assert.ok(error.cleanup.killed.some(x=>x.pid===60010))
    assert.ok(error.cleanup.killed.some(x=>x.pid===60012))
    return true
  })
  assert.equal(table.get(60010),null)
  assert.equal(table.get(60011),null)
  assert.equal(table.get(60012),null)
  assert.ok(table.get(60013))
})

test('startBackground fails closed when the child identity cannot be captured',async()=>{
  const {adapter,table}=createSimulatedAdapter({sleep:async()=>{}})
  adapter.spawnDetached=()=>({pid:60020,unref(){}})
  table.add(60020,{parentPid:process.pid,creationTime:'7000'})
  const original=adapter.processInfo
  adapter.processInfo=pid=>{
    if(pid===60020)throw runtime.error('PS_FAILED')
    return original(pid)
  }
  let killed=false
  adapter.killProcess=()=>{killed=true;return true}
  await assert.rejects(()=>background.startBackground({
    command:'node.exe',args:[],adapter,timeoutMs:20,sleep:async()=>{},
    probe:async()=>true
  }),error=>{
    assert.equal(error.code,'PROCESS_UNKNOWN')
    assert.equal(error.pid,60020)
    assert.equal(error.processStart,null)
    return true
  })
  assert.equal(killed,false)
  assert.ok(table.get(60020))
})

test('startBackground validates command, args and spawn result',async()=>{
  const {adapter}=createSimulatedAdapter({sleep:async()=>{}})
  await assert.rejects(()=>background.startBackground({command:'',adapter}),{code:'COMMAND_REQUIRED'})
  await assert.rejects(()=>background.startBackground({command:'x',args:['ok',1],adapter}),{code:'INVALID_ARGS'})
  adapter.spawnDetached=()=>null
  await assert.rejects(()=>background.startBackground({command:'x',args:[],adapter}),{code:'SPAWN_FAILED'})
  adapter.spawnDetached=()=>({pid:0,unref(){}})
  await assert.rejects(()=>background.startBackground({command:'x',args:[],adapter}),{code:'SPAWN_FAILED'})
  await assert.rejects(()=>background.startBackground({command:'x',args:[],adapter:{platform:'darwin'}}),{code:'WINDOWS_REQUIRED'})
})
