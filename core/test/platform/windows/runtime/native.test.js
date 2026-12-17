'use strict'
// Real native Windows integration tests. On every other platform these are
// skipped and reported as skipped; they are NOT replaced by simulation.
const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const net=require('node:net')
const {spawn}=require('node:child_process')
const runtime=require('../../../../src/platform/windows/runtime')
const {security,lock,pipe,process:processTree,background,adapters}=runtime
const skip=process.platform!=='win32'
const fixture=path.join(__dirname,'fixtures','lock-holder.cjs')

function tempRoot(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'skylore-os03-native-中文 空格-'))
  t.after(()=>{try{fs.rmSync(dir,{recursive:true,force:true})}catch{}})
  return dir
}

async function until(fn,timeoutMs=15000,intervalMs=100){
  const deadline=Date.now()+timeoutMs
  while(Date.now()<deadline){
    try{const value=await fn();if(value)return value}catch{}
    await new Promise(resolve=>setTimeout(resolve,intervalMs))
  }
  throw new Error('condition timed out after '+timeoutMs+'ms')
}

function waitForLine(stream,timeoutMs=15000){
  return new Promise((resolve,reject)=>{
    let buffer=''
    const timer=setTimeout(()=>{cleanup();reject(new Error('no output line: '+buffer))},timeoutMs)
    const onData=chunk=>{
      buffer+=chunk.toString('utf8')
      const index=buffer.indexOf('\n')
      if(index>=0){const line=buffer.slice(0,index).trim();cleanup();resolve(line)}
    }
    const onExit=code=>{cleanup();reject(new Error('exited before output: '+code+' '+buffer))}
    const cleanup=()=>{clearTimeout(timer);stream.off('data',onData);stream.off('close',onExit)}
    stream.on('data',onData)
    stream.on('close',onExit)
  })
}

function waitExit(child,timeoutMs=10000){
  return new Promise(resolve=>{
    if(child.exitCode!==null||child.signalCode!==null)return resolve()
    const timer=setTimeout(resolve,timeoutMs)
    child.once('exit',()=>{clearTimeout(timer);resolve()})
  })
}

// Send one raw length-framed request and return the decoded reply unchanged,
// so server-side identity errors can be asserted independently of the client
// reply checks in pipe.sendRequest.
function rawPipeSend(pipeName,frame,timeout=10000){
  return new Promise((resolve,reject)=>{
    const client=net.createConnection(pipeName)
    let reply=null,settled=false
    const timer=setTimeout(()=>{finish(reject,new Error('raw pipe request timed out'))},timeout)
    const finish=(fn,value)=>{if(settled)return;settled=true;clearTimeout(timer);fn(value)}
    client.on('error',()=>{})
    client.on('close',()=>finish(resolve,reply))
    client.on('connect',()=>{
      try{client.write(pipe.encode(frame))}catch(e){finish(reject,e)}
    })
    pipe.receive(client,value=>{reply=value;try{client.end()}catch{client.destroy()}})
  })
}

test('native Windows: private directories, files and ACL verification',{skip},t=>{
  const adapter=adapters.createSystemAdapter()
  const sid=adapter.userSid()
  assert.match(sid,/^S-/)
  const root=tempRoot(t)
  const home=path.join(root,'项目 甲','家 目录')
  const resolved=security.privateDir(home,{adapter})
  assert.equal(fs.statSync(resolved).isDirectory(),true)
  const dirAcl=adapter.readAcl(resolved)
  security.verifyAcl(dirAcl,{userSid:sid,code:'UNSAFE_DIRECTORY',kind:'dir'})
  assert.equal(dirAcl.protected,true)
  assert.equal(dirAcl.reparse,false)
  assert.equal(dirAcl.container,true)
  assert.ok(dirAcl.rules.some(rule=>rule.sid===sid&&rule.type==='Allow'&&!rule.inherited))
  assert.ok(dirAcl.rules.every(rule=>rule.type==='Allow'&&!rule.inherited))
  assert.ok([sid,'S-1-5-32-544'].includes(dirAcl.ownerSid))

  const file=path.join(resolved,'runtime.json')
  security.writeJSON(file,{文本:'中文',n:1},{adapter})
  assert.deepEqual(security.readJSON(file,null,{adapter}),{文本:'中文',n:1})
  const fileAcl=adapter.readAcl(file)
  security.verifyAcl(fileAcl,{userSid:sid,code:'UNSAFE_RUNTIME_FILE',kind:'file'})
  assert.equal(fileAcl.container,false)
  assert.equal(fileAcl.protected,true)
  assert.deepEqual(fs.readdirSync(resolved).filter(name=>name.startsWith('.new-')),[])
})

test('native Windows: lock contention, crash stale verification and orphan preservation',{skip},async t=>{
  const adapter=adapters.createSystemAdapter()
  const root=tempRoot(t)
  const home=security.privateDir(path.join(root,'锁 项目'),{adapter})
  const file=path.join(home,'controller.lock')
  const first=lock.acquire({file,home,instanceId:'native-a',adapter})
  assert.equal(fs.existsSync(file),true)
  const raw=fs.readFileSync(file,'utf8')
  assert.throws(()=>lock.acquire({file,home,instanceId:'native-b',adapter}),{code:'LOCKED'})
  assert.equal(fs.readFileSync(file,'utf8'),raw)
  assert.equal(first.release(),true)
  assert.equal(fs.existsSync(file),false)

  const child=spawn(process.execPath,[fixture,'native',file,'native-holder','60000'],{
    stdio:['ignore','pipe','pipe'],windowsHide:true
  })
  t.after(()=>{try{if(child.exitCode===null)child.kill('SIGKILL')}catch{}})
  let stderr=''
  child.stderr.on('data',chunk=>{stderr+=chunk})
  const line=await waitForLine(child.stdout)
  const held=JSON.parse(line)
  assert.equal(held.ok,true,stderr)
  const heldPid=held.pid
  assert.equal(adapter.processInfo(heldPid).pid,heldPid)
  const heldRaw=fs.readFileSync(file,'utf8')
  assert.throws(()=>lock.acquire({file,home,instanceId:'native-c',adapter}),{code:'LOCKED'})
  assert.equal(fs.readFileSync(file,'utf8'),heldRaw)

  child.kill('SIGKILL')
  await waitExit(child)
  await until(()=>adapter.processInfo(heldPid)===null,10000,100)
  const next=lock.acquire({file,home,instanceId:'native-d',adapter})
  assert.equal(next.record.instanceId,'native-d')
  const orphans=fs.readdirSync(home).filter(name=>name.startsWith('controller.lock.orphan-'))
  assert.equal(orphans.length,1)
  assert.equal(fs.readFileSync(path.join(home,orphans[0]),'utf8'),heldRaw)
  assert.equal(next.release(),true)

  // Concurrent stale takeover: two real contenders race to replace a stale
  // record; exactly one wins, the loser reports LOCKED, and the live lock that
  // the winner published is never moved or overwritten by the loser.
  const stale2=lock.acquire({
    file,home,instanceId:'native-stale',adapter,pid:0x7ffffff0,processStart:'1'
  })
  const stale2Raw=stale2.raw
  const contenders=['native-race-a','native-race-b']
  const results=await Promise.all(contenders.map(id=>{
    const contender=spawn(process.execPath,[fixture,'native',file,id,'1500'],{
      stdio:['ignore','pipe','pipe'],windowsHide:true
    })
    t.after(()=>{try{if(contender.exitCode===null)contender.kill('SIGKILL')}catch{}})
    let err=''
    contender.stderr.on('data',chunk=>{err+=chunk})
    return waitForLine(contender.stdout).then(line=>({
      ...JSON.parse(line),child:contender,stderr:()=>err
    }))
  }))
  const raceWinners=results.filter(r=>r.ok)
  assert.equal(raceWinners.length,1,JSON.stringify(results.map(r=>({ok:r.ok,code:r.code}))))
  assert.equal(results.filter(r=>!r.ok).every(r=>r.code==='LOCKED'),true)
  const live=lock.readLock(file,{adapter})
  assert.equal(live.record.instanceId,raceWinners[0].record.instanceId)
  const orphans2=fs.readdirSync(home).filter(name=>name.startsWith('controller.lock.orphan-'))
  assert.equal(orphans2.length,2)
  assert.equal(orphans2.some(name=>fs.readFileSync(path.join(home,name),'utf8')===stale2Raw),true)
  await Promise.all(results.map(r=>waitExit(r.child)))
  assert.equal(fs.existsSync(file),false)
})

test('native Windows: named pipe auth, framing and concurrent requests',{skip},async t=>{
  const adapter=adapters.createSystemAdapter()
  const sid=adapter.userSid()
  const root=tempRoot(t)
  const home=security.privateDir(path.join(root,'管道 目录'),{adapter})
  const pipeName=pipe.pipePath(home,sid)
  const secret='c'.repeat(64)
  const instanceId='native-inst'
  const dispatched=[]
  const server=await pipe.listenPipe(pipeName,client=>{
    client.on('error',()=>{})
    client.setTimeout(10000,()=>client.destroy())
    pipe.receive(client,req=>{
      const base={v:1,requestId:req?.requestId,instanceId}
      let reply
      try{
        const authorised=pipe.authorize(req,secret,instanceId)
        dispatched.push(authorised.commandId)
        reply={...base,type:'receipt',ok:true,data:{echo:authorised.payload,op:authorised.op,commandId:authorised.commandId}}
      }catch(e){
        reply={...base,type:'error',ok:false,error:runtime.errors.codeOf(e),committed:false}
      }
      try{client.end(pipe.encode(reply))}catch{client.destroy()}
    })
  },{adapter})
  t.after(()=>{try{server.close()}catch{}})
  const payload={中文:'值 1',space:'带 空格'}
  const result=await pipe.sendRequest({
    pipe:pipeName,secret,instanceId,op:'status.read',payload,
    commandId:'native-cmd',timeoutMs:10000
  })
  assert.deepEqual(result.echo,payload)
  assert.equal(result.op,'status.read')
  await assert.rejects(()=>pipe.sendRequest({
    pipe:pipeName,secret:'d'.repeat(64),instanceId,op:'status.read',timeoutMs:10000
  }),{code:'NOT_AUTHORIZED'})
  // The reply carries the server's own instance id, so a client expecting a
  // different (stale) instance rejects it as BAD_REPLY; the raw server frame
  // still has to report STALE_INSTANCE without committing or dispatching.
  await assert.rejects(()=>pipe.sendRequest({
    pipe:pipeName,secret,instanceId:'other-instance',op:'status.read',timeoutMs:10000
  }),{code:'BAD_REPLY'})
  const stale=await rawPipeSend(pipeName,{
    v:1,type:'request',requestId:'stale-req',auth:secret,instanceId:'other-instance',
    commandId:'stale-cmd',op:'status.read',payload:{}
  })
  assert.equal(stale.type,'error')
  assert.equal(stale.ok,false)
  assert.equal(stale.error,'STALE_INSTANCE')
  assert.equal(stale.committed,false)
  assert.equal(stale.requestId,'stale-req')
  assert.equal(stale.instanceId,instanceId)
  assert.deepEqual(dispatched,['native-cmd'])
  assert.throws(()=>pipe.sendRequest({
    pipe:pipeName,secret,instanceId,op:'status.read',payload:[],timeoutMs:10000
  }),{code:'INVALID_PAYLOAD'})
  const results=await Promise.all(Array.from({length:8},(_,i)=>pipe.sendRequest({
    pipe:pipeName,secret,instanceId,op:'status.read',payload:{i},timeoutMs:10000
  })))
  assert.deepEqual(results.map(r=>r.echo.i).sort((a,b)=>a-b),[0,1,2,3,4,5,6,7])
  await new Promise(resolve=>server.close(resolve))
  await assert.rejects(()=>pipe.sendRequest({
    pipe:pipeName,secret,instanceId,op:'status.read',timeoutMs:5000
  }),error=>['OFFLINE','DELIVERY_UNKNOWN'].includes(error.code))
})

test('native Windows: background start, process tree reclaim and unrelated process protection',{skip},async t=>{
  const adapter=adapters.createSystemAdapter()
  const root=tempRoot(t)
  const readyA=path.join(root,'ready-a.txt')
  const script=path.join(root,'spawn-child.js')
  fs.writeFileSync(script,[
    "const {spawn}=require('node:child_process')",
    "const fs=require('node:fs')",
    "const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',windowsHide:true})",
    'fs.writeFileSync(process.env.SKYLORE_READY_FILE,String(child.pid))',
    'setInterval(()=>{},1000)'
  ].join('\n'))
  const started=await background.startBackground({
    command:process.execPath,args:[script],cwd:root,
    env:{...process.env,SKYLORE_READY_FILE:readyA},
    adapter,timeoutMs:15000,pollMs:100,
    probe:({pid})=>{
      try{return adapter.processInfo(pid)!==null&&fs.existsSync(readyA)}catch{return false}
    }
  })
  await until(()=>fs.existsSync(readyA),10000,50)
  const childPid=Number(fs.readFileSync(readyA,'utf8'))
  assert.ok(Number.isInteger(childPid)&&childPid>1)
  assert.equal(adapter.processInfo(started.pid).pid,started.pid)
  assert.equal(adapter.processInfo(childPid).pid,childPid)

  const unrelated=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{
    stdio:'ignore',windowsHide:true,detached:true
  })
  unrelated.unref()
  const unrelatedPid=unrelated.pid
  assert.ok(Number.isInteger(unrelatedPid)&&unrelatedPid>1)
  const unrelatedInfo=await until(()=>adapter.processInfo(unrelatedPid)||null,10000,50)
  t.after(async()=>{
    try{
      if(adapter.processInfo(unrelatedPid))await processTree.terminatePid(unrelatedPid,unrelatedInfo.creationTime,{adapter})
    }catch{}
  })

  const report=await started.stop({timeoutMs:15000,pollMs:150}
  )
  assert.equal(report.ok,true,JSON.stringify(report))
  assert.equal(report.rootGone,true)
  await until(()=>adapter.processInfo(started.pid)===null&&adapter.processInfo(childPid)===null,10000,100)
  const unrelatedAfter=adapter.processInfo(unrelatedPid)
  assert.ok(unrelatedAfter)
  assert.equal(processTree.sameStart(unrelatedAfter.creationTime,unrelatedInfo.creationTime),true)

  // Timeout path must reclaim the verified tree it started.
  const readyB=path.join(root,'ready-b.txt')
  await assert.rejects(()=>background.startBackground({
    command:process.execPath,args:[script],cwd:root,
    env:{...process.env,SKYLORE_READY_FILE:readyB},
    adapter,timeoutMs:3000,pollMs:100,
    probe:async()=>false
  }),error=>{
    assert.equal(error.code,'START_TIMEOUT')
    assert.equal(error.cleanup.attempted,true)
    assert.equal(error.cleanup.ok,true,JSON.stringify(error.cleanup))
    assert.ok(error.pid>1)
    assert.ok(error.processStart)
    return true
  })
  await until(()=>fs.existsSync(readyB),5000,50)
  const childPidB=Number(fs.readFileSync(readyB,'utf8'))
  if(Number.isInteger(childPidB)&&childPidB>1){
    try{if(adapter.processInfo(childPidB))await processTree.terminatePid(childPidB,adapter.processInfo(childPidB).creationTime,{adapter})}catch{}
    await until(()=>adapter.processInfo(childPidB)===null,5000,100)
  }
})

test('native Windows: OS-01 contract adapter surface',{skip},async t=>{
  const {createContract}=runtime.contract
  const contract=createContract()
  const adapter=runtime.adapters.createSystemAdapter()
  for(const name of ['defaultHome','privateDir','ownedDirectory','checkedFile','protectFile','syncDir',
    'exclusively','launch','listen','validateEndpoint','connect','isGone','terminate']){
    assert.equal(typeof contract[name],'function',name)
  }
  const root=tempRoot(t)
  const home=contract.privateDir(path.join(root,'契约 目录'))
  assert.equal(contract.ownedDirectory(home,fs.lstatSync(home)),true)
  const file=path.join(home,'probe.json')
  const fd=fs.openSync(file,'wx',0o600)
  try{
    assert.equal(contract.protectFile(file,fd),true)
    fs.writeFileSync(fd,'{}')
  }finally{fs.closeSync(fd)}
  assert.equal(contract.checkedFile(file).isFile(),true)
  assert.equal(contract.checkedFile(path.join(home,'missing.json')),undefined)
  assert.equal(contract.syncDir(home),true)
  const lockFile=path.join(home,'controller.lock')
  const release=contract.exclusively(lockFile,{home,instanceId:'inst-contract'})
  assert.equal(typeof release,'function')
  const lockState=lock.inspectLock(lockFile,{adapter})
  assert.equal(lockState.record.instanceId,'inst-contract')
  assert.equal(lockState.record.home,home)
  assert.equal(lockState.record.processStart,adapter.processInfo(process.pid).creationTime)
  assert.throws(()=>contract.exclusively(lockFile,{home,instanceId:'other'}),{code:'LOCKED'})
  assert.equal(release(),true)
  assert.equal(release(),true)
  const held=contract.exclusively(lockFile,{home,instanceId:'inst-contract'})

  const sid=adapter.userSid()
  const socket=pipe.pipePath(home,sid)
  const secret='e'.repeat(64)
  const server=await contract.listen(home,'inst-contract',client=>{
    client.on('error',()=>{})
    client.setTimeout(10000,()=>client.destroy())
    pipe.receive(client,req=>{
      const base={v:1,requestId:req?.requestId,instanceId:'inst-contract'}
      try{
        const authorised=pipe.authorize(req,secret,'inst-contract')
        client.end(pipe.encode({...base,type:'receipt',ok:true,data:{echo:authorised.payload}}))
      }catch(e){
        client.end(pipe.encode({...base,type:'error',ok:false,error:runtime.errors.codeOf(e),committed:false}))
      }
    })
  })
  t.after(()=>{try{server.close()}catch{}})
  assert.equal(server.socket,socket)
  const endpoint={socket,instanceId:'inst-contract',pid:process.pid,fixture:false,dock:false}
  contract.validateEndpoint(home,endpoint)
  assert.throws(()=>contract.validateEndpoint(home,{...endpoint,instanceId:'other'}),{code:'UNSAFE_ENDPOINT'})
  assert.throws(()=>contract.validateEndpoint(home,{...endpoint,socket:pipe.pipePath(path.join(root,'另一个'),sid)}),{code:'UNSAFE_ENDPOINT'})
  const raw=contract.connect(endpoint)
  const reply=await new Promise((resolve,reject)=>{
    let buffer=Buffer.alloc(0)
    const timer=setTimeout(()=>{raw.destroy();reject(new Error('pipe contract timeout'))},10000)
    raw.on('error',e=>{clearTimeout(timer);reject(e)})
    raw.on('connect',()=>{
      raw.write(pipe.encode({
        v:1,type:'request',requestId:'req-contract',auth:secret,
        instanceId:'inst-contract',commandId:'cmd-contract',op:'status.read',payload:{ok:1}
      }))
    })
    raw.on('data',chunk=>{
      buffer=Buffer.concat([buffer,chunk])
      if(buffer.length>=4&&buffer.length>=4+buffer.readUInt32BE(0)){
        clearTimeout(timer)
        try{resolve(JSON.parse(buffer.subarray(4,4+buffer.readUInt32BE(0)).toString('utf8')))}
        catch(e){reject(e)}
      }
    })
  })
  raw.destroy()
  assert.equal(reply.ok,true)
  assert.deepEqual(reply.data.echo,{ok:1})
  server.close()
  assert.equal(contract.isGone(process.pid),false)
  assert.equal(contract.isGone(0x7ffffff0),true)

  const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',windowsHide:true})
  t.after(()=>{try{if(child.exitCode===null)child.kill('SIGKILL')}catch{}})
  const tracked=contract.trackChild(child)
  assert.equal(tracked.pid,child.pid)
  assert.ok(tracked.processStart)
  await until(()=>adapter.processInfo(child.pid)||null,10000,50)
  const report=await contract.terminate(child,'SIGKILL')
  assert.equal(report.ok,true,JSON.stringify(report))
  await waitExit(child)
  await until(()=>adapter.processInfo(child.pid)===null,10000,100)
  assert.equal(held(),true)
  assert.throws(()=>contract.validateEndpoint(home,endpoint),{code:'OFFLINE'})
})
