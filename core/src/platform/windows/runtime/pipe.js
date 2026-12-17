'use strict'
// Local named-pipe transport for Windows. The endpoint is stored in the
// ACL-protected runtime.json. Every request carries the 256-bit secret and
// the instanceId; frame format matches core/src/l0/local.js exactly.
const {createHash,randomUUID,timingSafeEqual}=require('node:crypto')
const net=require('node:net')
const {check,error,codeOf}=require('./errors')
const paths=require('./paths')
const security=require('./security')
const lock=require('./lock')
const {assertWindows,defaultAdapter}=require('./adapters')

const PIPE_PREFIX='\\\\.\\pipe\\'
const PIPE_PATTERN=/^\\\\\.\\pipe\\skylore-[a-f0-9]{24}$/
const MAX_FRAME=1024*1024
const SECRET_PATTERN=/^[a-f0-9]{64}$/
const validId=x=>typeof x==='string'&&/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,159}$/.test(x)

// Pipe names may contain any character except backslash and are up to 256
// characters long (Microsoft Learn: Pipe Names). The digest keeps the name
// fixed-length, ASCII and free of backslashes; user SID + home isolate users.
function pipePath(home,userSid,{platform='win32'}={}){
  check(typeof home==='string'&&home.length>0&&!home.includes('\0'),'INVALID_HOME')
  check(typeof userSid==='string'&&/^S-\d-\d+(?:-\d+)+$/.test(userSid),'INVALID_USER_SID')
  const key=paths.homeKey(home,platform==='win32'?'win32':'posix')
  const digest=createHash('sha256')
    .update('skylore-pipe-v1\n').update(key).update('\n').update(userSid)
    .digest('hex').slice(0,24)
  return PIPE_PREFIX+'skylore-'+digest
}

function assertPipePath(pipe){
  check(typeof pipe==='string'&&PIPE_PATTERN.test(pipe),'UNSAFE_ENDPOINT')
  const name=pipe.slice(PIPE_PREFIX.length)
  check(name.length>0&&name.length<=256&&!name.includes('\\'),'UNSAFE_ENDPOINT')
  return true
}

function validateEndpointRecord(info,{home,userSid,fixture,platform='win32'}={}){
  check(info&&typeof info==='object'&&!Array.isArray(info),'UNSAFE_ENDPOINT')
  check(validId(info.instanceId),'UNSAFE_ENDPOINT')
  check(typeof info.pipe==='string','UNSAFE_ENDPOINT')
  assertPipePath(info.pipe)
  const expected=pipePath(home,userSid,{platform})
  check(info.pipe===expected,'UNSAFE_ENDPOINT')
  check(typeof info.secret==='string'&&SECRET_PATTERN.test(info.secret),'UNSAFE_ENDPOINT')
  check(Number.isInteger(info.pid)&&info.pid>1&&info.pid<=0x7fffffff,'UNSAFE_ENDPOINT')
  check(typeof info.fixture==='boolean','UNSAFE_ENDPOINT')
  if(info.dock!==undefined)check(typeof info.dock==='boolean','UNSAFE_ENDPOINT')
  if(fixture!==undefined)check(info.fixture===fixture,'MODE_MISMATCH')
  return info
}

function endpoint(home,{adapter=defaultAdapter(),fixture}={}){
  assertWindows(adapter)
  const resolved=security.privateDir(home,{create:false,adapter})
  const file=adapter.path.join(resolved,'runtime.json')
  const info=security.readJSON(file,undefined,{adapter,code:'UNSAFE_RUNTIME_FILE'})
  if(!info)throw error('OFFLINE')
  let validated
  try{
    validated=validateEndpointRecord(info,{
      home:resolved,userSid:adapter.userSid(),fixture,
      platform:paths.platformFor(adapter)
    })
  }catch(e){
    if(e.code==='MODE_MISMATCH')throw e
    if(e.code==='INVALID_HOME'||e.code==='INVALID_USER_SID')throw error('UNSAFE_ENDPOINT',e)
    throw e
  }
  // Verify the endpoint's controller lock and process identity before any
  // caller can send credentials through this endpoint record.
  lock.verifyController({home:resolved,instanceId:validated.instanceId,pid:validated.pid,adapter})
  return validated
}

function encode(value){
  const text=JSON.stringify(value)
  check(typeof text==='string','FRAME_SIZE')
  const body=Buffer.from(text,'utf8')
  check(body.length>0&&body.length<=MAX_FRAME,'FRAME_SIZE')
  const header=Buffer.alloc(4)
  header.writeUInt32BE(body.length)
  return Buffer.concat([header,body])
}

// One request per authenticated connection. Validate size before allocating.
function receive(socket,handler){
  check(socket&&typeof socket.on==='function'&&typeof handler==='function','INVALID_SOCKET')
  const header=Buffer.alloc(4)
  let offset=0,body
  socket.on('data',function chunk(bytes){
    if(typeof bytes==='string'||bytes==null){socket.destroy();return}
    if(!Buffer.isBuffer(bytes))bytes=Buffer.from(bytes)
    let i=0
    if(!body){
      i=bytes.copy(header,offset)
      offset+=i
      if(offset<4)return
      const n=header.readUInt32BE()
      if(!n||n>MAX_FRAME){socket.destroy();return}
      body=Buffer.alloc(n)
      offset=0
    }
    if(bytes.length-i>body.length-offset){socket.destroy();return}
    offset+=bytes.copy(body,offset,i)
    if(offset===body.length){
      socket.off('data',chunk)
      try{
        const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(body))
        handler(value)
      }catch{socket.destroy()}
    }
  })
}

function equalSecret(a,b){
  if(typeof a!=='string'||typeof b!=='string')return false
  const left=Buffer.from(a,'utf8'),right=Buffer.from(b,'utf8')
  if(left.length!==right.length)return false
  return timingSafeEqual(left,right)
}

function authorize(req,secret,instanceId){
  check(instanceId&&typeof instanceId==='string'&&typeof secret==='string','INVALID_SERVER_STATE')
  check(req&&typeof req==='object'&&!Array.isArray(req),'NOT_AUTHORIZED')
  check(req.v===1&&req.type==='request'&&validId(req.requestId),'NOT_AUTHORIZED')
  check(equalSecret(req.auth,secret),'NOT_AUTHORIZED')
  check(req.instanceId===instanceId,'STALE_INSTANCE')
  const payload=req.payload===undefined?{}:req.payload
  check(payload&&typeof payload==='object'&&!Array.isArray(payload),'INVALID_PAYLOAD')
  return {
    requestId:req.requestId,op:req.op,payload,
    commandId:req.commandId,projectId:req.projectId,workerEpoch:req.workerEpoch
  }
}

function listenPipe(pipe,onConnection,{adapter=defaultAdapter(),netImpl=net}={}){
  assertWindows(adapter)
  assertPipePath(pipe)
  check(typeof onConnection==='function','INVALID_HANDLER')
  const server=netImpl.createServer(onConnection)
  return new Promise((resolve,reject)=>{
    let settled=false
    server.once('error',e=>{
      if(settled)return
      settled=true
      reject(error(e?.code==='EADDRINUSE'?'PIPE_BUSY':'PIPE_LISTEN_FAILED',e))
    })
    server.listen(pipe,()=>{
      if(settled)return
      settled=true
      resolve(server)
    })
  })
}

// Client request with the same error semantics as core/l0/cli.mjs:
// connection failures before writing map to OFFLINE, failures after writing
// map to DELIVERY_UNKNOWN, a malformed or mismatched reply maps to BAD_REPLY.
function sendRequest({
  pipe,secret,instanceId,op,payload={},projectId,workerEpoch,
  commandId=randomUUID(),requestId=randomUUID(),timeoutMs=36000,netImpl=net
}={}){
  assertPipePath(pipe)
  check(typeof secret==='string'&&secret.length>0,'INVALID_SECRET')
  check(validId(instanceId),'INVALID_INSTANCE')
  check(typeof op==='string'&&op.length>0,'INVALID_OPERATION')
  check(payload&&typeof payload==='object'&&!Array.isArray(payload),'INVALID_PAYLOAD')
  check(validId(requestId)&&validId(commandId),'INVALID_REQUEST_ID')
  const bytes=encode({
    v:1,type:'request',requestId,auth:secret,instanceId,
    commandId,op,projectId,workerEpoch,payload
  })
  return new Promise((resolve,reject)=>{
    const client=netImpl.createConnection(pipe)
    let wrote=false,done=false,timer
    const cleanup=()=>{
      if(timer){clearTimeout(timer);timer=null}
      try{client.end()}catch{}
      try{client.destroy()}catch{}
    }
    const finish=(fn,value)=>{
      if(done)return
      done=true
      cleanup()
      fn(value)
    }
    const fail=e=>{
      if(done)return
      done=true
      cleanup()
      if(!wrote){
        const code=e?.code
        if(code==='TIMEOUT'||code==='ETIMEDOUT')return reject(e?.code==='TIMEOUT'?e:error('TIMEOUT',e))
        if(code==='OFFLINE'||code==='ENOENT'||code==='ECONNREFUSED'||code==='ECONNRESET'||code==='EPIPE'||code==='ENOTSOCK'||code==='EBADF'||code==='EADDRNOTAVAIL'){
          return reject(Object.assign(error('OFFLINE'),{cause:e}))
        }
        return reject(error(codeOf(e),e))
      }
      reject(e?.code==='BAD_REPLY'?e:error('DELIVERY_UNKNOWN',e))
    }
    client.setTimeout(timeoutMs,()=>fail(error('TIMEOUT')))
    client.on('error',fail)
    client.on('end',()=>fail(error('OFFLINE')))
    client.on('close',()=>fail(error('OFFLINE')))
    client.on('connect',()=>{
      wrote=true
      try{client.write(bytes)}
      catch(e){fail(e)}
    })
    receive(client,reply=>{
      if(done)return
      if(!reply||typeof reply!=='object'||Array.isArray(reply))return fail(error('BAD_REPLY'))
      if(reply.requestId!==requestId||reply.instanceId!==instanceId)return fail(error('BAD_REPLY'))
      if(reply.ok===true)return finish(resolve,reply.data)
      const code=/^[A-Z][A-Z0-9_]{1,80}$/.test(reply.error||'')?reply.error:'LOCAL_FAILURE'
      const failure=error(code)
      if(reply.committed!==undefined)failure.committed=reply.committed
      finish(reject,failure)
    })
  })
}

async function requestEndpoint(home,spec,{adapter=defaultAdapter(),fixture,netImpl=net,timeoutMs}={}){
  const info=endpoint(home,{adapter,fixture})
  return sendRequest({
    ...spec,
    pipe:info.pipe,secret:info.secret,instanceId:info.instanceId,
    ...(timeoutMs?{timeoutMs}:{}),netImpl
  })
}

module.exports={
  PIPE_PREFIX,PIPE_PATTERN,MAX_FRAME,SECRET_PATTERN,
  pipePath,assertPipePath,validateEndpointRecord,endpoint,
  encode,receive,equalSecret,authorize,listenPipe,sendRequest,requestEndpoint
}
