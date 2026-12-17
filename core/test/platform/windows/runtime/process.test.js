'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {runtime,createSimulatedAdapter}=require('./support.cjs')
const processTree=runtime.process

function rig(){return createSimulatedAdapter()}

test('process identity compares full FILETIME strings without precision loss',()=>{
  const a='133700000000000001',b='133700000000000002'
  assert.equal(Number(a),Number(b)) // JS numbers would collide; strings must not
  assert.equal(processTree.sameStart(a,b),false)
  assert.equal(processTree.sameStart(a,a),true)
  assert.equal(processTree.sameStart('000'+a,a),true)
  assert.equal(processTree.sameStart(null,a),false)
  assert.equal(processTree.createdAfterOrSame(b,a),true)
  assert.equal(processTree.createdAfterOrSame(a,b),false)
  assert.equal(processTree.createdAfterOrSame(a,a),true)
  assert.equal(processTree.createdAfterOrSame('',a),false)
  assert.equal(processTree.normalizeStart(12),'12')
})

test('probeProcess distinguishes alive, stale, gone, unverified and query failure',()=>{
  const {adapter,table}=rig()
  table.add(70001,{creationTime:'133700000000000001'})
  assert.equal(processTree.probeProcess(70001,'133700000000000001',adapter).state,'alive')
  assert.equal(processTree.probeProcess(70001,'100',adapter).state,'stale')
  assert.equal(processTree.probeProcess(70001,null,adapter).state,'unverified')
  table.remove(70001)
  assert.equal(processTree.probeProcess(70001,'133700000000000001',adapter).state,'gone')
  const original=adapter.processInfo
  adapter.processInfo=pid=>{
    if(pid===70002)throw runtime.error('PS_FAILED')
    return original(pid)
  }
  const failed=processTree.probeProcess(70002,'1',adapter)
  assert.equal(failed.state,'unknown')
  assert.equal(failed.reason,'PS_FAILED')
  assert.equal(processTree.probeProcess('bad','1',adapter).state,'unknown')
})

test('processStartOf caches only the current process and fails closed on missing identity',()=>{
  const {adapter,table}=rig()
  let calls=0
  const original=adapter.processInfo
  adapter.processInfo=pid=>{calls++;return original(pid)}
  assert.equal(processTree.processStartOf(process.pid,adapter),'1000')
  assert.equal(processTree.processStartOf(process.pid,adapter),'1000')
  assert.equal(calls,1)
  table.add(70003,{creationTime:'900'})
  assert.equal(processTree.processStartOf(70003,adapter),'900')
  assert.equal(processTree.processStartOf(70003,adapter),'900')
  assert.equal(calls,3)
  table.remove(70003)
  assert.throws(()=>processTree.processStartOf(70003,adapter),{code:'PROCESS_UNKNOWN'})
  table.add(70004,{creationTime:''})
  assert.throws(()=>processTree.processStartOf(70004,adapter),{code:'PROCESS_UNKNOWN'})
})

test('collectTree orders descendants before parents and excludes unrelated, reused and protected PIDs',()=>{
  const snapshot=[
    {pid:100,parentPid:1,creationTime:'1000'},
    {pid:101,parentPid:100,creationTime:'1001'},
    {pid:102,parentPid:101,creationTime:'1002'},
    {pid:103,parentPid:100,creationTime:'1001'},
    {pid:200,parentPid:1,creationTime:'900'},
    {pid:104,parentPid:100,creationTime:'500'},
    {pid:105,parentPid:100,creationTime:'1001'},
    {pid:106,parentPid:105,creationTime:'1001'},
    {pid:107,parentPid:100,creationTime:''}
  ]
  const tree=processTree.collectTree(snapshot,100,'1000',{protectPids:[105]})
  assert.equal(tree.present,true)
  assert.deepEqual(tree.order.map(x=>x.pid).sort(),[100,101,102,103])
  assert.equal(tree.order.at(-1).pid,100)
  const index=pid=>tree.order.findIndex(x=>x.pid===pid)
  assert.ok(index(102)<index(101))
  assert.ok(index(101)<index(100))
  assert.ok(index(103)<index(100))
  assert.deepEqual(tree.skipped.map(x=>[x.pid,x.reason]).sort(),[
    [104,'CREATION_ORDER'],[105,'PROTECTED'],[107,'CREATION_MISSING']
  ])
  assert.equal(tree.order.some(x=>x.pid===106),false)
  assert.equal(tree.order.some(x=>x.pid===200),false)

  const changed=processTree.collectTree(snapshot,100,'999')
  assert.equal(changed.present,false)
  assert.equal(changed.changed,true)
  assert.deepEqual(changed.order,[])

  const missing=processTree.collectTree(snapshot,999,'1')
  assert.equal(missing.present,false)
  assert.equal(missing.changed,false)

  const cyclic=[
    {pid:10,parentPid:20,creationTime:'100'},
    {pid:20,parentPid:10,creationTime:'101'}
  ]
  const cyc=processTree.collectTree(cyclic,10,'100')
  assert.deepEqual(cyc.order.map(x=>x.pid),[20,10])
})

test('terminateTree kills verified descendants before the root and leaves unrelated processes alone',async()=>{
  const {adapter,table}=rig()
  table.add(80000,{parentPid:1,creationTime:'10000'})
  table.add(80001,{parentPid:80000,creationTime:'10001'})
  table.add(80002,{parentPid:80001,creationTime:'10002'})
  table.add(80003,{parentPid:1,creationTime:'9000'})
  table.add(80004,{parentPid:80000,creationTime:'10001'})
  table.add(80005,{parentPid:80000,creationTime:'10001'})
  const killOrder=[]
  const originalKill=adapter.killProcess
  adapter.killProcess=pid=>{killOrder.push(pid);return originalKill(pid)}
  const report=await processTree.terminateTree({
    pid:80000,processStart:'10000',adapter,
    protectPids:[process.pid,80005],timeoutMs:1000,pollMs:1,
    sleep:async()=>{}
  })
  assert.equal(report.ok,true)
  assert.equal(report.rootGone,true)
  assert.deepEqual(report.errors,[])
  const killed=report.killed.map(x=>x.pid)
  assert.equal(killed.at(-1),80000)
  assert.ok(killed.includes(80001))
  assert.ok(killed.includes(80002))
  assert.ok(killed.includes(80004))
  assert.ok(killOrder.indexOf(80002)<killOrder.indexOf(80001))
  assert.ok(killOrder.indexOf(80001)<killOrder.indexOf(80000))
  assert.equal(table.get(80003)!==null,true)
  assert.equal(table.get(80005)!==null,true)
  assert.equal(table.get(80000),null)
  assert.ok(report.skipped.some(x=>x.pid===80005&&x.reason==='PROTECTED'))
})

test('terminateTree refuses unverified roots, protects self and honours PID reuse',async()=>{
  const {adapter,table}=rig()
  table.add(80010,{parentPid:1,creationTime:'20000'})
  const mismatch=await processTree.terminateTree({
    pid:80010,processStart:'19999',adapter,sleep:async()=>{},pollMs:1
  })
  assert.equal(mismatch.ok,false)
  assert.equal(mismatch.reason,'PROCESS_CHANGED')
  assert.deepEqual(mismatch.killed,[])
  assert.ok(table.get(80010))
  await assert.rejects(()=>processTree.terminateTree({
    pid:process.pid,processStart:'1000',adapter,sleep:async()=>{}
  }),{code:'PROCESS_PROTECTED'})
  await assert.rejects(()=>processTree.terminateTree({
    pid:80010,processStart:'20000',adapter,protectPids:[80010],sleep:async()=>{}
  }),{code:'PROCESS_PROTECTED'})
  const gone=await processTree.terminateTree({
    pid:80999,processStart:'1',adapter,sleep:async()=>{},pollMs:1
  })
  assert.equal(gone.ok,true)
  assert.equal(gone.rootGone,true)
  assert.deepEqual(gone.killed,[])

  table.add(80020,{parentPid:1,creationTime:'30000'})
  table.add(80021,{parentPid:80020,creationTime:'29000'}) // parent PID was reused
  const reused=await processTree.terminateTree({
    pid:80020,processStart:'30000',adapter,sleep:async()=>{},pollMs:1
  })
  assert.equal(reused.ok,true)
  assert.deepEqual(reused.killed.map(x=>x.pid),[80020])
  assert.ok(table.get(80021))
})

test('terminateTree re-verifies before kill and reports changed or failed children',async()=>{
  const {adapter,table}=rig()
  table.add(80040,{parentPid:1,creationTime:'40000'})
  table.add(80041,{parentPid:80040,creationTime:'40001'})
  table.add(80042,{parentPid:80040,creationTime:'40001'})
  const originalInfo=adapter.processInfo
  adapter.processInfo=pid=>{
    if(pid===80041)return {...originalInfo(pid),creationTime:'49999'} // replaced after snapshot
    return originalInfo(pid)
  }
  const report=await processTree.terminateTree({
    pid:80040,processStart:'40000',adapter,sleep:async()=>{},pollMs:1,
    maxRounds:1
  })
  assert.equal(report.killed.some(x=>x.pid===80041),false)
  assert.ok(report.skipped.some(x=>x.pid===80041&&x.reason==='PROCESS_CHANGED'))
  assert.equal(report.ok,true)
  assert.ok(table.get(80041)) // replaced/unrelated process untouched

  const {adapter:adapter2,table:table2}=rig()
  table2.add(80050,{parentPid:1,creationTime:'50000'})
  table2.add(80051,{parentPid:80050,creationTime:'50001'})
  adapter2.killProcess=pid=>{
    if(pid===80051)throw runtime.error('EACCES')
    return table2.killProcess(pid)
  }
  const failed=await processTree.terminateTree({
    pid:80050,processStart:'50000',adapter:adapter2,sleep:async()=>{},pollMs:1,
    maxRounds:1
  })
  assert.ok(failed.errors.some(x=>x.pid===80051&&x.code==='EACCES'))
  assert.equal(failed.killed.some(x=>x.pid===80050),true)
  assert.ok(table2.get(80051))
  assert.equal(failed.ok,false)
  assert.equal(failed.reason,'DESCENDANTS_REMAIN')
  assert.equal(failed.remaining.some(x=>x.pid===80051),true)

  const {adapter:adapter3}=rig()
  adapter3.listProcesses=()=>{throw runtime.error('PS_FAILED')}
  const queryFailed=await processTree.terminateTree({
    pid:80060,processStart:'60000',adapter:adapter3,sleep:async()=>{}
  })
  assert.equal(queryFailed.ok,false)
  assert.equal(queryFailed.reason,'PS_FAILED')
})

test('terminateTree fails closed when a descendant CreationDate is missing and kills nothing',async()=>{
  const {adapter,table}=rig()
  table.add(80100,{parentPid:1,creationTime:'10000'})
  table.add(80101,{parentPid:80100,creationTime:''})
  table.add(80102,{parentPid:80101,creationTime:'10002'})
  table.add(80103,{parentPid:1,creationTime:'9999'})
  const killsBefore=table.kills.length
  const report=await processTree.terminateTree({
    pid:80100,processStart:'10000',adapter,sleep:async()=>{},pollMs:1,timeoutMs:1000
  })
  assert.equal(report.ok,false)
  assert.equal(report.reason,'DESCENDANT_UNVERIFIED')
  assert.equal(report.rootGone,false)
  assert.deepEqual(report.killed,[])
  assert.equal(table.kills.length,killsBefore)
  assert.ok(table.get(80100))
  assert.ok(table.get(80101))
  assert.ok(table.get(80102))
  assert.ok(report.skipped.some(x=>x.pid===80101&&x.reason==='CREATION_MISSING'))
})

test('terminateTree reclaims a descendant that appears in the final pre-root snapshot',async()=>{
  const {adapter,table}=rig()
  table.add(80110,{parentPid:1,creationTime:'10000'})
  let calls=0
  const originalList=adapter.listProcesses
  adapter.listProcesses=()=>{
    calls++
    if(calls===2)table.add(80111,{parentPid:80110,creationTime:'10001'})
    return originalList()
  }
  const report=await processTree.terminateTree({
    pid:80110,processStart:'10000',adapter,sleep:async()=>{},pollMs:1,timeoutMs:1000
  })
  assert.equal(report.ok,true,JSON.stringify(report))
  assert.equal(report.rootGone,true)
  assert.ok(report.killed.some(x=>x.pid===80111))
  assert.equal(report.killed.at(-1).pid,80110)
  assert.equal(table.get(80111),null)
  assert.equal(table.get(80110),null)
})

test('terminateTree re-snapshots to reclaim children spawned during shutdown',async()=>{
  const {adapter,table}=rig()
  table.add(80070,{parentPid:1,creationTime:'70000'})
  table.add(80071,{parentPid:80070,creationTime:'70001'})
  const originalKill=adapter.killProcess
  let injected=false
  adapter.killProcess=pid=>{
    const result=originalKill(pid)
    if(pid===80071&&!injected){
      injected=true
      table.add(80072,{parentPid:80070,creationTime:'70002'})
    }
    return result
  }
  const report=await processTree.terminateTree({
    pid:80070,processStart:'70000',adapter,sleep:async()=>{},pollMs:1,timeoutMs:1000
  })
  assert.equal(report.ok,true)
  assert.ok(report.killed.some(x=>x.pid===80071))
  assert.ok(report.killed.some(x=>x.pid===80072))
  assert.equal(report.killed.at(-1).pid,80070)
  assert.equal(table.get(80070),null)
  assert.equal(table.get(80072),null)
})

test('terminatePid checks CreationDate before killing and maps missing/replaced/failed cases',async()=>{
  const {adapter,table}=rig()
  table.add(80080,{parentPid:1,creationTime:'80000'})
  const live=await processTree.terminatePid(80080,'80000',{adapter})
  assert.deepEqual(live,{ok:true,killed:true})
  assert.equal(table.get(80080),null)
  assert.deepEqual(await processTree.terminatePid(80080,'80000',{adapter}),{ok:true,killed:false,reason:'GONE'})
  table.add(80081,{parentPid:1,creationTime:'80001'})
  const changed=await processTree.terminatePid(80081,'1',{adapter})
  assert.equal(changed.ok,false)
  assert.equal(changed.reason,'PROCESS_CHANGED')
  assert.ok(table.get(80081))
  const failed=await processTree.terminatePid(80081,'80001',{adapter,kill:()=>{throw runtime.error('EACCES')}})
  assert.equal(failed.ok,false)
  assert.equal(failed.reason,'EACCES')
})
