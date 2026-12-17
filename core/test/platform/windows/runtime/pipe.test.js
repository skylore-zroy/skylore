'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {EventEmitter}=require('node:events')
const {fs,path,runtime,createSimulatedAdapter,makeHome,makeFakeSocket,sid,setSimulatedAcl}=require('./support.cjs')
const pipe=runtime.pipe
const security=runtime.security
const secret='a'.repeat(64)

test('pipe names are local, fixed-length, derived from home and user SID',()=>{
  const home='C:\\Users\\测试 用户\\Skylore Home'
  const p1=pipe.pipePath(home,sid)
  const p2=pipe.pipePath('c:\\users\\测试 用户\\skylore home\\',sid)
  assert.equal(p1,p2)
  assert.equal(p1.startsWith('\\\\.\\pipe\\skylore-'),true)
  assert.equal(p1.length,41)
  assert.match(p1,pipe.PIPE_PATTERN)
  assert.equal(p1.slice(pipe.PIPE_PREFIX.length).includes('\\'),false)
  assert.notEqual(p1,pipe.pipePath('C:\\Users\\测试 用户\\Other',sid))
  assert.notEqual(p1,pipe.pipePath(home,'S-1-5-21-1-2-3-1002'))
  assert.equal(pipe.pipePath('C:\\Users\\Café',sid),pipe.pipePath('C:\\Users\\Cafe\u0301',sid))
  assert.equal(pipe.assertPipePath(p1),true)
  for(const bad of [
    '\\\\server\\pipe\\skylore-'+'a'.repeat(24),
    '\\\\.\\pipe\\other-'+'a'.repeat(24),
    '\\\\.\\pipe\\skylore-'+'A'.repeat(24),
    '\\\\.\\pipe\\skylore-short',
    'not-a-pipe',
    null
  ])assert.throws(()=>pipe.assertPipePath(bad),{code:'UNSAFE_ENDPOINT'},String(bad))
})

test('endpoint records require matching home, SID, pipe, secret, instance, PID and fixture flag',()=>{
  const home='C:\\Users\\测试 用户\\.skylore\\l2-development'
  const info={instanceId:'inst-1',pipe:pipe.pipePath(home,sid),secret,pid:process.pid,fixture:false,dock:true}
  assert.deepEqual(pipe.validateEndpointRecord(info,{home,userSid:sid,fixture:false}),info)
  assert.throws(()=>pipe.validateEndpointRecord(info,{home,userSid:sid,fixture:true}),{code:'MODE_MISMATCH'})
  const cases=[
    {...info,pipe:pipe.pipePath('C:\\Users\\另一个',sid)},
    {...info,secret:'b'.repeat(63)},
    {...info,secret:'Z'.repeat(64)},
    {...info,instanceId:''},
    {...info,pid:0},
    {...info,pid:1.5},
    {...info,fixture:'no'},
    {...info,dock:'yes'},
    {...info,extra:1,pipe:'\\\\.\\pipe\\skylore-'+'a'.repeat(24)}
  ]
  for(const bad of cases)assert.throws(()=>pipe.validateEndpointRecord(bad,{home,userSid:sid}),{code:'UNSAFE_ENDPOINT'})
  assert.throws(()=>pipe.validateEndpointRecord(null,{home,userSid:sid}),{code:'UNSAFE_ENDPOINT'})
})

test('endpoint reads private runtime.json only while controller.lock matches',t=>{
  const {adapter}=createSimulatedAdapter()
  const home=makeHome(t,adapter)
  const file=path.join(home,'runtime.json')
  assert.throws(()=>pipe.endpoint(home,{adapter}),{code:'OFFLINE'})
  const record={
    instanceId:'inst-1',
    pipe:pipe.pipePath(home,sid,{platform:'posix'}),
    secret,pid:process.pid,fixture:true,dock:false
  }
  security.writeJSON(file,record,{adapter})
  // runtime.json without its controller lock cannot be a live controller.
  assert.throws(()=>pipe.endpoint(home,{adapter}),{code:'OFFLINE'})
  const held=runtime.lock.acquire({
    file:path.join(home,'controller.lock'),home,instanceId:'inst-1',adapter
  })
  try{
    assert.deepEqual(pipe.endpoint(home,{adapter,fixture:true}),record)
    assert.throws(()=>pipe.endpoint(home,{adapter,fixture:false}),{code:'MODE_MISMATCH'})
    assert.deepEqual(pipe.endpoint(home,{adapter}),record)
    security.writeJSON(file,{...record,instanceId:'inst-other'},{adapter})
    assert.throws(()=>pipe.endpoint(home,{adapter}),{code:'UNSAFE_ENDPOINT'})
    security.writeJSON(file,{...record,pid:process.pid+1},{adapter})
    assert.throws(()=>pipe.endpoint(home,{adapter}),{code:'UNSAFE_ENDPOINT'})
    security.writeJSON(file,record,{adapter})
    assert.deepEqual(pipe.endpoint(home,{adapter}),record)
  }finally{held.release()}
  assert.throws(()=>pipe.endpoint(home,{adapter}),{code:'OFFLINE'})
})

test('endpoint validation fails closed on wrong pipe, corrupt JSON, unsafe ACL or unknown lock',t=>{
  const {adapter,table}=createSimulatedAdapter()
  const home=makeHome(t,adapter)
  const file=path.join(home,'runtime.json')
  const base={
    instanceId:'inst-1',
    pipe:pipe.pipePath(home,sid,{platform:'posix'}),
    secret,pid:process.pid,fixture:false
  }
  security.writeJSON(file,{...base,pipe:pipe.pipePath('/tmp/other-home',sid,{platform:'posix'})},{adapter})
  assert.throws(()=>pipe.endpoint(home,{adapter}),{code:'UNSAFE_ENDPOINT'})

  fs.writeFileSync(file,'{broken')
  assert.throws(()=>pipe.endpoint(home,{adapter}),{code:'CORRUPT_RUNTIME_FILE'})

  security.writeJSON(file,base,{adapter})
  setSimulatedAcl(adapter,file,{protected:false})
  assert.throws(()=>pipe.endpoint(home,{adapter}),{code:'UNSAFE_RUNTIME_FILE'})
  setSimulatedAcl(adapter,file,{protected:true})
  const held=runtime.lock.acquire({
    file:path.join(home,'controller.lock'),home,instanceId:'inst-1',adapter
  })
  try{
    assert.deepEqual(pipe.endpoint(home,{adapter}),base)
    const original=adapter.processInfo
    adapter.processInfo=pid=>{if(pid===process.pid)throw runtime.error('PS_FAILED');return original(pid)}
    assert.throws(()=>pipe.endpoint(home,{adapter}),{code:'LOCK_UNCONFIRMED'})
    adapter.processInfo=original
    const row=table.get(process.pid)
    table.remove(process.pid)
    assert.throws(()=>pipe.endpoint(home,{adapter}),{code:'OFFLINE'})
    table.add(process.pid,{parentPid:row.parentPid,creationTime:row.creationTime,name:row.name})
    assert.deepEqual(pipe.endpoint(home,{adapter}),base)
  }finally{held.release()}
})

test('encode and receive implement the 4-byte length framing with strict bounds',()=>{
  const message={v:1,type:'request',requestId:'r1',auth:secret,instanceId:'i1',commandId:'c1',op:'status.read',payload:{中文:'值 1'}}
  const bytes=pipe.encode(message)
  assert.equal(bytes.readUInt32BE(0),bytes.length-4)
  assert.deepEqual(JSON.parse(bytes.subarray(4).toString('utf8')),message)
  assert.throws(()=>pipe.encode(undefined),{code:'FRAME_SIZE'})
  assert.throws(()=>pipe.encode({x:'a'.repeat(pipe.MAX_FRAME)}),{code:'FRAME_SIZE'})

  const socket=makeFakeSocket();const got=[]
  pipe.receive(socket,value=>got.push(value))
  socket.emit('data',bytes.subarray(0,2))
  assert.equal(got.length,0)
  socket.emit('data',bytes.subarray(2,7))
  socket.emit('data',bytes.subarray(7))
  assert.deepEqual(got,[message])
  assert.equal(socket.listenerCount('data'),0)
  assert.equal(socket.destroyed,false)
})

test('receive destroys malformed, oversized, non-UTF8 and concatenated frames',()=>{
  const cases=[]
  const zero=Buffer.alloc(4)
  cases.push(zero)
  const huge=Buffer.alloc(4);huge.writeUInt32BE(pipe.MAX_FRAME+1)
  cases.push(huge)
  const invalidUtf8=Buffer.alloc(6);invalidUtf8.writeUInt32BE(2);invalidUtf8[4]=0xff;invalidUtf8[5]=0xfe
  cases.push(invalidUtf8)
  const badJson=Buffer.from('{bad')
  cases.push(Buffer.concat([Buffer.from([0,0,0,4]),badJson]))
  const good=pipe.encode({ok:true})
  cases.push(Buffer.concat([good,Buffer.from('x')])) // trailing bytes in the same chunk
  for(const chunk of cases){
    const socket=makeFakeSocket()
    let called=false
    pipe.receive(socket,()=>{called=true})
    socket.emit('data',chunk)
    assert.equal(socket.destroyed,true)
    assert.equal(called,false)
  }
  const stringSocket=makeFakeSocket()
  pipe.receive(stringSocket,()=>{})
  stringSocket.emit('data','not-a-buffer')
  assert.equal(stringSocket.destroyed,true)
  assert.throws(()=>pipe.receive(null,()=>{}),{code:'INVALID_SOCKET'})
})

test('authorize requires correct secret first, then instance, then payload shape',()=>{
  const req={v:1,type:'request',requestId:'req-1',auth:secret,instanceId:'inst-1',
    commandId:'cmd-1',op:'status.read',payload:{}}
  const ok=pipe.authorize(req,secret,'inst-1')
  assert.equal(ok.requestId,'req-1')
  assert.equal(ok.op,'status.read')
  assert.deepEqual(pipe.authorize({...req,payload:undefined},secret,'inst-1').payload,{})
  assert.throws(()=>pipe.authorize({...req,auth:'b'.repeat(64)},secret,'inst-1'),{code:'NOT_AUTHORIZED'})
  assert.throws(()=>pipe.authorize({...req,auth:'short'},secret,'inst-1'),{code:'NOT_AUTHORIZED'})
  assert.throws(()=>pipe.authorize({...req,v:2},secret,'inst-1'),{code:'NOT_AUTHORIZED'})
  assert.throws(()=>pipe.authorize({...req,type:'receipt'},secret,'inst-1'),{code:'NOT_AUTHORIZED'})
  assert.throws(()=>pipe.authorize({...req,requestId:''},secret,'inst-1'),{code:'NOT_AUTHORIZED'})
  assert.throws(()=>pipe.authorize({...req,instanceId:'other'},secret,'inst-1'),{code:'STALE_INSTANCE'})
  assert.throws(()=>pipe.authorize({...req,payload:[]},secret,'inst-1'),{code:'INVALID_PAYLOAD'})
  assert.equal(pipe.equalSecret(secret,secret),true)
  assert.equal(pipe.equalSecret(secret,secret.slice(0,-1)+'b'),false)
})

function fakeNet(onClient){
  const created=[],connections=[]
  return {
    created,connections,
    netImpl:{
      createConnection(pipeName){
        const client=new EventEmitter()
        client.pipeName=pipeName
        client.destroyed=false
        client.ended=false
        client.writes=[]
        client.setTimeout=(ms,fn)=>{client.timeoutMs=ms;client.onTimeout=fn;return client}
        client.write=bytes=>{client.writes.push(bytes);return true}
        client.end=()=>{client.ended=true;return client}
        client.destroy=()=>{
          if(client.destroyed)return client
          client.destroyed=true
          setImmediate(()=>client.emit('close'))
          return client
        }
        connections.push(client)
        created.push(pipeName)
        if(onClient)onClient(client)
        return client
      }
    }
  }
}

function readRequest(bytes){
  const length=bytes.readUInt32BE(0)
  return JSON.parse(bytes.subarray(4,4+length).toString('utf8'))
}

test('sendRequest round-trips receipts and maps server errors with committed state',async()=>{
  const home='C:\\Users\\测试 用户\\home'
  const pipeName=pipe.pipePath(home,sid)
  let request
  const fake=fakeNet(client=>{
    setImmediate(()=>client.emit('connect'))
    client.write=bytes=>{
      client.writes.push(bytes)
      request=readRequest(bytes)
      setImmediate(()=>client.emit('data',pipe.encode({
        v:1,type:'receipt',requestId:request.requestId,instanceId:request.instanceId,
        ok:true,data:{echo:request.payload,op:request.op}
      })))
      return true
    }
  })
  const result=await pipe.sendRequest({
    pipe:pipeName,secret,instanceId:'inst-1',op:'project.open',
    payload:{root:'C:\\项目 甲'},projectId:'p1',workerEpoch:2,
    commandId:'cmd-1',requestId:'req-1',timeoutMs:1000,netImpl:fake.netImpl
  })
  assert.deepEqual(result,{echo:{root:'C:\\项目 甲'},op:'project.open'})
  assert.equal(request.v,1)
  assert.equal(request.type,'request')
  assert.equal(request.auth,secret)
  assert.equal(request.instanceId,'inst-1')
  assert.equal(request.requestId,'req-1')
  assert.equal(request.commandId,'cmd-1')
  assert.equal(request.projectId,'p1')
  assert.equal(request.workerEpoch,2)
  assert.equal(fake.connections[0].destroyed,true)

  const errorNet=fakeNet(client=>{
    setImmediate(()=>client.emit('connect'))
    client.write=bytes=>{
      const req=readRequest(bytes)
      setImmediate(()=>client.emit('data',pipe.encode({
        v:1,type:'error',requestId:req.requestId,instanceId:req.instanceId,
        ok:false,error:'DELIVERY_UNKNOWN',committed:'unknown'
      })))
      return true
    }
  })
  await assert.rejects(pipe.sendRequest({
    pipe:pipeName,secret,instanceId:'inst-1',op:'x',netImpl:errorNet.netImpl
  }),{code:'DELIVERY_UNKNOWN',committed:'unknown'})
  assert.throws(()=>pipe.sendRequest({pipe:'\\\\server\\pipe\\x',secret,instanceId:'i',op:'x'}),{code:'UNSAFE_ENDPOINT'})
})

test('sendRequest maps connect errors to OFFLINE and post-write failures to DELIVERY_UNKNOWN',async()=>{
  const pipeName=pipe.pipePath('C:\\Users\\x',sid)
  const run=(setup)=>pipe.sendRequest({
    pipe:pipeName,secret,instanceId:'inst-1',op:'status.read',timeoutMs:50,netImpl:fakeNet(setup).netImpl
  })
  await assert.rejects(run(client=>setImmediate(()=>client.emit('error',Object.assign(new Error('missing'),{code:'ENOENT'})))),{code:'OFFLINE'})
  await assert.rejects(run(client=>setImmediate(()=>client.emit('error',Object.assign(new Error('refused'),{code:'ECONNREFUSED'})))),{code:'OFFLINE'})
  await assert.rejects(run(client=>setImmediate(()=>client.emit('error',Object.assign(new Error('eof'),{code:'ECONNRESET'})))),{code:'OFFLINE'})
  await assert.rejects(run(client=>setImmediate(()=>client.onTimeout?.()??client.emit('timeout'))),{code:'TIMEOUT'})
  await assert.rejects(run(client=>{
    setImmediate(()=>client.emit('connect'))
    setTimeout(()=>client.onTimeout(),5)
  }),{code:'DELIVERY_UNKNOWN'})
  await assert.rejects(run(client=>{
    setImmediate(()=>client.emit('connect'))
    setImmediate(()=>client.emit('close'))
  }),{code:'DELIVERY_UNKNOWN'})
})

test('sendRequest rejects mismatched or malformed replies and destroys the connection',async()=>{
  const pipeName=pipe.pipePath('C:\\Users\\x',sid)
  const run=(replyFor)=>pipe.sendRequest({
    pipe:pipeName,secret,instanceId:'inst-1',op:'status.read',requestId:'req-1',timeoutMs:100,netImpl:fakeNet(client=>{
      setImmediate(()=>client.emit('connect'))
      client.write=bytes=>{
        const req=readRequest(bytes)
        setImmediate(()=>client.emit('data',replyFor(req)))
        return true
      }
    }).netImpl
  })
  await assert.rejects(run(req=>pipe.encode({ok:true,requestId:'other',instanceId:req.instanceId,data:{}})),{code:'BAD_REPLY'})
  await assert.rejects(run(req=>pipe.encode({ok:true,requestId:req.requestId,instanceId:'other',data:{}})),{code:'BAD_REPLY'})
  await assert.rejects(run(()=>pipe.encode({ok:false,requestId:'req-1',instanceId:'inst-1',error:'not lower'})),{code:'LOCAL_FAILURE'})
  await assert.rejects(run(()=>Buffer.from('garbage')),{code:'DELIVERY_UNKNOWN'})
})

test('listenPipe validates names, reports PIPE_BUSY and never unlinks a filesystem node',async()=>{
  const adapter=createSimulatedAdapter().adapter
  const pipeName=pipe.pipePath('C:\\Users\\x',sid)
  assert.throws(()=>pipe.listenPipe('bad',()=>{}, {adapter}),{code:'UNSAFE_ENDPOINT'})
  const listening=[]
  let mode='ok'
  const netImpl={
    createServer(handler){
      return {
        once(event,cb){
          if(event==='error')this.onError=cb
        },
        listen(name,cb){
          listening.push(name)
          if(mode==='busy')this.onError(Object.assign(new Error('busy'),{code:'EADDRINUSE'}))
          else cb()
        }
      }
    }
  }
  const server=await pipe.listenPipe(pipeName,()=>{},{adapter,netImpl})
  assert.ok(server)
  assert.deepEqual(listening,[pipeName])
  mode='busy'
  await assert.rejects(()=>pipe.listenPipe(pipeName,()=>{},{adapter,netImpl}),{code:'PIPE_BUSY'})
  assert.throws(()=>pipe.listenPipe(pipeName,'not-a-function',{adapter,netImpl}),{code:'INVALID_HANDLER'})
  if(process.platform!=='win32'){
    assert.throws(()=>pipe.listenPipe(pipeName,()=>{}),{code:'WINDOWS_REQUIRED'})
  }
})

test('requestEndpoint validates controller identity before sending any credentials',async t=>{
  const {adapter}=createSimulatedAdapter()
  const home=makeHome(t,adapter)
  const record={
    instanceId:'inst-endpoint',pipe:pipe.pipePath(home,sid,{platform:'posix'}),
    secret,pid:process.pid,fixture:true
  }
  security.writeJSON(path.join(home,'runtime.json'),record,{adapter})
  const held=runtime.lock.acquire({
    file:path.join(home,'controller.lock'),home,instanceId:'inst-endpoint',adapter
  })
  const fake=fakeNet(client=>{
    setImmediate(()=>client.emit('connect'))
    client.write=bytes=>{
      const req=readRequest(bytes)
      assert.equal(req.auth,secret)
      assert.equal(req.instanceId,'inst-endpoint')
      setImmediate(()=>client.emit('data',pipe.encode({
        v:1,type:'receipt',requestId:req.requestId,instanceId:req.instanceId,ok:true,data:{ok:1}
      })))
      return true
    }
  })
  try{
    assert.deepEqual(await pipe.requestEndpoint(home,{op:'status.read'},{
      adapter,fixture:true,netImpl:fake.netImpl
    }),{ok:1})
    assert.deepEqual(fake.created,[record.pipe])
    const sent=fake.created.length
    // Instance mismatch must be rejected before createConnection/writing.
    security.writeJSON(path.join(home,'runtime.json'),{...record,instanceId:'inst-other'},{adapter})
    await assert.rejects(()=>pipe.requestEndpoint(home,{op:'status.read'},{
      adapter,fixture:true,netImpl:fake.netImpl
    }),{code:'UNSAFE_ENDPOINT'})
    assert.equal(fake.created.length,sent)
    security.writeJSON(path.join(home,'runtime.json'),record,{adapter})
  }finally{held.release()}
  await assert.rejects(()=>pipe.requestEndpoint(home,{op:'status.read'},{
    adapter,fixture:true,netImpl:fake.netImpl
  }),{code:'OFFLINE'})
  assert.equal(fake.created.length,1)
  assert.throws(()=>pipe.endpoint('/no/such/home',{adapter}),{code:'ENOENT'})
})
