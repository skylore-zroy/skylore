'use strict'
// The Dock owner determines process lifetime. Commands enter through a single
// private, per-user Unix socket. No project or provider is contacted on a poll.
const net=require('node:net'),fs=require('node:fs'),path=require('node:path')
const {randomUUID,randomBytes,createHash}=require('node:crypto')
const {check,error,codeOf,defaultHome,privateDir,exclusively,readJSON,writeJSON,encode,receive}=require('./local')
const {Supervisor}=require('./supervisor')
const {MAX_CONCURRENT}=require('../v2/resources')
const projectOps=new Set(['l2.read','l2.send','l2.staff','l2.decide','l2.answer','l2.sync','l2.receipt','l2.startup',
  'l2.remember','l2.recall','l2.assess','l2.respond','l2.mine',
  'task.command','task.read','command.read','instances.add','instances.list','sessions.list','sessions.preview',
  'sessions.commit','templates.instantiate','members.role','approval.respond','approval.list','project.stop','project.restart'])
const globalOps=new Set(['templates.list','templates.save','import.inspect','import.stage'])
const dock=process.argv.includes('--dock'),fixture=process.argv.includes('--fixture')
const instanceId=randomUUID()
async function main(){
  process.umask(0o077)
  check(!fixture||process.env.SKYLORE_HOME,'TEST_HOME_REQUIRED')
  const home=privateDir(defaultHome())
  const release=exclusively(path.join(home,'controller.lock'))
  process.once('exit',release)
  let seq=0,state='starting',quit,quitting=false
  const waiting=new Set()
  let scheduled=false,dirty=false
  function scheduleWake(){
    if(state!=='ready')return
    dirty=true
    if(scheduled)return
    scheduled=true
    setTimeout(async()=>{
      dirty=false
      try{if(state==='ready')await monitor.scan(supervisor.list())}
      catch(e){monitor.error=codeOf(e)}
      finally{scheduled=false;if(dirty)scheduleWake()}
    },300).unref()
  }
  function changed(){
    seq++
    for(const wake of waiting)wake()
    scheduleWake()
  }
  const supervisor=new Supervisor({home,instanceId,fixture,changed})
  const monitor=new (require('./project-wake').Monitor)(home,
    (p,taskId)=>supervisor.call(p.projectId,p.workerEpoch,'task.read',{taskId},randomUUID()),
    fixture?async()=>'fixture':undefined)
  const expected=process.env.SKYLORE_START_GENERATION
  if(expected!==undefined)check(String(supervisor.index.quitGeneration)===expected,'STALE_START')
  const indexFile=path.join(home,'runtime.json')
  const secret=randomBytes(32).toString('hex')
  const folder=Buffer.byteLength(home+'/control.sock')>98?fs.mkdtempSync('/private/tmp/skylore-'):home
  const socket=path.join(folder,'control.sock')
  const stale=fs.lstatSync(socket,{throwIfNoEntry:false})
  if(stale){
    check(stale.isSocket() && stale.uid===process.getuid(),'UNSAFE_SOCKET')
    fs.unlinkSync(socket)
  }
  const buildHash=createHash('sha256').update(require('../v2/trace').runtimeHash)
    .update(fs.readFileSync(path.resolve(__dirname,'../../protocol/l0-wire.v1.json'))).digest('hex')
  const sockets=new Set()
  const cursor=()=>({instanceId,seq})
  const status=()=>({instanceId,projectWake:true,...(monitor.error?{wakeError:monitor.error}:{}),pid:process.pid,ownerPid:dock?process.ppid:null,dock,fixture,state,maxConcurrent:MAX_CONCURRENT,
    asOf:Date.now(),cursor:cursor(),stale:false,projects:supervisor.list(),...(quit?{stopping:quit}:{})})
  function beginStop(){
    if(!quit){
      const quitGeneration=++supervisor.index.quitGeneration
      quit={operationId:randomUUID(),quitGeneration}
      state='stopping'
      supervisor.accepting=false;changed()
      supervisor.persist()
    }
    if(!quitting){
      quitting=true
      setImmediate(async()=>{
        try{
          const unconfirmed=await supervisor.close()
          writeJSON(path.join(home,'last-stop.json'),{...quit,instanceId,at:Date.now(),released:!unconfirmed.length,unconfirmed})
          server.close()
          for(const client of sockets)client.end()
          fs.rmSync(indexFile,{force:true})
          if(folder!==home)try{fs.rmdirSync(folder)}catch{}
          state='stopped'
          if(dock)process.stdin.pause()
          process.exitCode=unconfirmed.length?1:0
          setTimeout(()=>process.exit(process.exitCode),80).unref()
        }catch(e){
          // Retain ownership if a worker has not yet drained.
          quitting=false
          if(e.code==='DRAIN_PENDING')setTimeout(beginStop,1000)
          else process.stderr.write(codeOf(e)+'\n')
        }
      })
    }
    return quit
  }
  async function handle(req,client){
    check(req && req.auth===secret && req.v===1 && req.type==='request' && typeof req.requestId==='string','NOT_AUTHORIZED')
    check(req.instanceId===instanceId,'STALE_INSTANCE')
    const {op,payload={},commandId,projectId,workerEpoch}=req
    check(payload && typeof payload==='object' && !Array.isArray(payload),'INVALID_PAYLOAD')
    if(op==='hello')return {protocolRev:1,buildHash,state,cursor:cursor(),capabilities:['project','sessions','templates','import','task','status'],quitGeneration:supervisor.index.quitGeneration}
    if(op==='status.read')return status()
    if(op==='wake.refresh'){scheduleWake();return {scheduled:state==='ready'}}
    if(op==='events.subscribe'){
      const last=payload.cursor
      if(state==='ready'&&last?.instanceId===instanceId&&last.seq===seq){
        await new Promise(resolve=>{
          function wake(){
            waiting.delete(wake)
            client.off('close',wake)
            clearTimeout(timer)
            resolve()
          }
          const timer=setTimeout(wake,15000)
          waiting.add(wake)
          client.once('close',wake)
        })
      }
      return status()
    }
    if(op==='runtime.quit')return beginStop()
    check(state==='ready','STOPPING')
    check(typeof commandId==='string'&&commandId.length>0&&commandId.length<=160,'COMMAND_ID_REQUIRED')
    check(!require('./state-files').secret.test(commandId),'SENSITIVE_DATA')
    if(op==='project.open')return supervisor.open(payload)
    if(globalOps.has(op))return require('./state').globalOp({home,op,payload,commandId})
    check(projectOps.has(op),'UNSUPPORTED_OPERATION')
    const row=supervisor.find(projectId)
    check(row.workerEpoch===workerEpoch,'STALE_WORKER')
    if(op==='project.stop'||op==='project.restart'){
      await supervisor.stop(row)
      return op==='project.stop'?supervisor.summary(row):supervisor.open({projectId})
    }
    return supervisor.call(projectId,workerEpoch,op,payload,commandId)
  }
  const server=net.createServer(client=>{
    sockets.add(client)
    client.on('error',()=>client.destroy())
    client.on('close',()=>sockets.delete(client))
    client.setTimeout(35000,()=>client.destroy())
    receive(client,req=>{
      const base={v:1,requestId:req?.requestId,instanceId}
      const reply=async()=>{
        try{
          const data=await handle(req,client)
          client.end(encode({...base,type:'receipt',ok:true,data}))
        }catch(e){
          const code=codeOf(e)
          if(!client.destroyed)client.end(encode({...base,type:'error',ok:false,error:code,
            committed:['DELIVERY_UNKNOWN','FRAME_SIZE'].includes(code)?'unknown':false}))
        }
      }
      reply().catch(()=>client.destroy())
    })
  })
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(socket,resolve)})
  fs.chmodSync(socket,0o600)
  writeJSON(indexFile,{instanceId,socket,secret,pid:process.pid,fixture,dock})
  for(const signal of ['SIGINT','SIGTERM','SIGHUP'])process.on(signal,beginStop)
  if(dock){
    process.stdin.on('end',beginStop)
    process.stdin.resume()
  }
  await supervisor.restore()
  if(!quit){
    state='ready';changed()
    if(dock)process.stdout.write('READY\n')
  }
}
if(require.main===module)main().catch(e=>{
  if(e.code==='LOCKED')process.exit(0)
  process.stderr.write(codeOf(e)+'\n')
  process.exit(1)
})
