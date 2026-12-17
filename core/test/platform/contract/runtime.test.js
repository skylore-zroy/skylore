'use strict'
const {test}=require('node:test'),assert=require('node:assert/strict')
const fs=require('node:fs'),os=require('node:os'),path=require('node:path')
const {randomUUID,randomBytes}=require('node:crypto')
const {spawn,spawnSync}=require('node:child_process')
const {once}=require('node:events')
const {PassThrough}=require('node:stream')
const {runtime}=require('../../../src/platform/common/contract')
const platform=require('../../../src/platform')
const local=require('../../../src/l0/local')
const darwin={skip:process.platform!=='darwin'}
function area(t){
  const base=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'skylore-os01-')))
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}))
  return base
}

test('backend is selected by the host, required methods are checked, Windows module loads without native I/O',()=>{
  const win=require('../../../src/platform/windows/runtime/contract').contract
  assert.equal(runtime(win),win)
  assert.equal(runtime(platform),platform)
  if(process.platform==='darwin')assert.equal(platform,require('../../../src/platform/darwin'))
  for(const key of ['privateDir','protectFile','exclusively','listen','connect','validateEndpoint','launch','isGone','terminate']){
    assert.throws(()=>runtime({...platform,[key]:null}),{code:'INVALID_PLATFORM'})
  }
})

test('wire encoding stays length-prefixed, fragmented UTF-8 works and invalid frames never dispatch',()=>{
  const value={v:1,op:'status.read',text:'中文 空格'},frame=local.encode(value)
  assert.equal(frame.readUInt32BE(),frame.length-4)
  const input=new PassThrough(),seen=[]
  local.receive(input,x=>seen.push(x))
  for(const byte of frame)input.write(Buffer.of(byte))
  input.write(frame)
  assert.deepEqual(seen,[value])
  assert.throws(()=>local.encode('x'.repeat(1024*1024)),{code:'FRAME_SIZE'})
  for(const bad of [Buffer.alloc(4),Buffer.from([0,16,0,1]),Buffer.from([0,0,0,1,255]),
    Buffer.from([0,0,0,1,123]),Buffer.concat([frame,frame])]){
    const socket=new PassThrough()
    local.receive(socket,x=>seen.push(x))
    socket.write(bad)
    assert.ok(socket.destroyed)
  }
  assert.deepEqual(seen,[value])
})

test('private records reject corruption, insecure permissions, links, and malformed launch generation',darwin,t=>{
  const base=area(t),home=platform.privateDir(path.join(base,'home'))
  const record=path.join(home,'runtime.json'),link=path.join(base,'alias')
  assert.throws(()=>local.endpoint(home),{code:'OFFLINE'})
  fs.symlinkSync(home,link)
  assert.throws(()=>platform.privateDir(link,false),{code:'UNSAFE_DIRECTORY'})
  fs.chmodSync(home,0o755)
  assert.throws(()=>platform.privateDir(home,false),{code:'UNSAFE_DIRECTORY'})
  fs.chmodSync(home,0o700)
  fs.writeFileSync(record,'{',{mode:0o600})
  assert.throws(()=>local.endpoint(home),{code:'CORRUPT_RUNTIME_FILE'})
  local.writeJSON(record,{v:1})
  fs.chmodSync(record,0o644)
  assert.throws(()=>local.readJSON(record),{code:'UNSAFE_RUNTIME_FILE'})
  assert.ok(platform.checkedFile(record,false).isFile())
  fs.chmodSync(record,0o600)
  const hard=path.join(home,'hard')
  fs.linkSync(record,hard)
  assert.throws(()=>local.readJSON(record),{code:'UNSAFE_RUNTIME_FILE'})
  assert.throws(()=>platform.exclusively(record),{code:'UNSAFE_RUNTIME_FILE'})
  fs.unlinkSync(hard)
  fs.symlinkSync(record,hard)
  assert.throws(()=>local.readJSON(hard),{code:'UNSAFE_RUNTIME_FILE'})
  assert.throws(()=>platform.exclusively(hard),{code:'UNSAFE_RUNTIME_FILE'})
  const index=path.join(home,'runtime-index.json'),initial=local.readIndex(home,true)
  for(const bad of [null,{...initial,version:2},{...initial,locks:{}},{...initial,quitGeneration:-1},
    {...initial,quitGeneration:'1'},{...initial,fixture:0}]){
    local.writeJSON(index,bad)
    assert.throws(()=>local.readIndex(home,true),{code:'INVALID_INDEX'})
  }
  local.writeJSON(index,{...initial,fixture:false})
  assert.throws(()=>local.readIndex(home,true),{code:'MODE_MISMATCH'})
})

test('Darwin endpoint validates every identity field, preserves non-sockets, cleans up a short fallback directory',darwin,async t=>{
  const base=area(t),home=platform.privateDir(path.join(base,'中文 空格'.repeat(16)))
  const id=randomUUID(),server=await platform.listen(home,id,s=>s.end())
  const record=path.join(home,'runtime.json')
  const good={instanceId:id,pid:process.pid,fixture:true,dock:false,socket:server.socket,secret:randomBytes(32).toString('hex')}
  try{
    assert.ok(Buffer.byteLength(server.socket)<100)
    assert.notEqual(path.dirname(server.socket),home)
    local.writeJSON(record,good)
    assert.equal(local.endpoint(home).instanceId,id)
    for(const patch of [{secret:''},{instanceId:'other'},{socket:0},{pid:0},{pid:1.5},{dock:null},{fixture:1},
      {socket:path.join(base,'control.sock')},{socket:'//remote/pipe'}]){
      local.writeJSON(record,{...good,...patch})
      assert.throws(()=>local.endpoint(home),{code:'UNSAFE_ENDPOINT'})
    }
    local.writeJSON(record,good)
    fs.chmodSync(server.socket,0o666)
    assert.throws(()=>local.endpoint(home),{code:'UNSAFE_SOCKET'})
  }finally{server.close()}
  assert.equal(fs.existsSync(server.socket),false)
  assert.equal(fs.existsSync(path.dirname(server.socket)),false)
  const short=platform.privateDir(fs.mkdtempSync('/private/tmp/os01-'))
  t.after(()=>fs.rmSync(short,{recursive:true,force:true}))
  const occupied=path.join(short,'control.sock')
  fs.writeFileSync(occupied,'preserve',{mode:0o600})
  await assert.rejects(platform.listen(short,randomUUID(),()=>{}),{code:'UNSAFE_SOCKET'})
  assert.equal(fs.readFileSync(occupied,'utf8'),'preserve')
})

test('Darwin lifetime lock survives contention, release and holder death without unlinking the inode',darwin,async t=>{
  const file=path.join(area(t),'controller.lock')
  const code="const release=require(process.argv[1]).exclusively(process.argv[2]);process.stdout.write('held');setInterval(()=>{},10000)"
  const argv=['-e',code,require.resolve('../../../src/platform'),file]
  const holder=spawn(process.execPath,argv,{stdio:['ignore','pipe','pipe']})
  t.after(()=>{if(holder.exitCode===null&&holder.signalCode===null)holder.kill('SIGKILL')})
  const exit=once(holder,'exit')
  await once(holder.stdout,'data')
  assert.equal(platform.isGone(holder.pid),false)
  for(const pid of [0,-1,null,'0',Number.MAX_SAFE_INTEGER])assert.equal(platform.isGone(pid),false)
  const inode=fs.statSync(file).ino
  assert.throws(()=>platform.exclusively(file),{code:'LOCKED'})
  const contender=spawnSync(process.execPath,argv,{timeout:3000,encoding:'utf8'})
  assert.notEqual(contender.status,0)
  assert.match(contender.stderr,/LOCKED/)
  await platform.terminate(holder,'SIGKILL')
  await exit
  assert.equal(platform.isGone(holder.pid),true)
  const release=platform.exclusively(file)
  release();release()
  assert.equal(fs.statSync(file).ino,inode)
  platform.exclusively(file)()
})

test('written requests are never replayed after disconnect or an unmatched receipt',darwin,async t=>{
  const home=platform.privateDir(area(t))
  const instanceId=randomUUID(),secret=randomBytes(32).toString('hex')
  const requests=[]
  const server=await platform.listen(home,instanceId,client=>{
    client.on('error',()=>client.destroy())
    local.receive(client,req=>{
      requests.push({id:req.commandId,authentic:req.auth===secret&&req.instanceId===instanceId})
      if(req.commandId==='lost-reply')return client.destroy()
      client.end(local.encode({v:1,type:'receipt',ok:true,requestId:req.requestId,instanceId:randomUUID(),data:{}}))
    })
  })
  try{
    local.writeJSON(path.join(home,'runtime.json'),{instanceId,secret,socket:server.socket,pid:process.pid,fixture:true,dock:false})
    const exec=require('node:util').promisify(require('node:child_process').execFile)
    for(const id of ['lost-reply','other-instance']){
      const argv=[path.resolve(__dirname,'../../../l0/cli.mjs'),'--home',home,'--fixture','--headless','--no-start',
        '--id',id,'rpc','templates.save','{}']
      await assert.rejects(exec(process.execPath,argv,{timeout:5000}),e=>{
        assert.deepEqual(JSON.parse(e.stdout),{ok:false,error:'DELIVERY_UNKNOWN',commandId:id})
        return true
      })
    }
    assert.deepEqual(requests,[{id:'lost-reply',authentic:true},{id:'other-instance',authentic:true}])
  }finally{server.close()}
})

test('quit is pinned to the observed instance and rejects a mismatched stop generation',darwin,async t=>{
  const exec=require('node:util').promisify(require('node:child_process').execFile)
  const cli=path.resolve(__dirname,'../../../l0/cli.mjs')
  const home=platform.privateDir(area(t)),file=path.join(home,'runtime.json')
  const instanceId=randomUUID(),operationId=randomUUID(),secret=randomBytes(32).toString('hex')
  let replace=true,quitCount=0
  const server=await platform.listen(home,instanceId,client=>{
    client.on('error',()=>client.destroy())
    local.receive(client,req=>{
      const ok=data=>client.end(local.encode({v:1,type:'receipt',ok:true,instanceId,requestId:req.requestId,data}))
      if(req.op==='status.read'){
        if(replace)local.writeJSON(file,{...record,instanceId:randomUUID()})
        return ok({state:'ready',instanceId})
      }
      quitCount++
      local.writeJSON(path.join(home,'last-stop.json'),{instanceId,operationId,quitGeneration:1,released:true,unconfirmed:[]})
      fs.unlinkSync(file)
      ok({operationId,quitGeneration:2})
    })
  })
  const record={instanceId,secret,socket:server.socket,pid:process.pid,fixture:true,dock:false}
  try{
    for(const code of ['STALE_INSTANCE','STOP_FAILED']){
      local.writeJSON(file,record)
      await assert.rejects(exec(process.execPath,[cli,'--home',home,'--fixture','--headless','quit'],{timeout:5000}),
        e=>JSON.parse(e.stdout).error===code)
      assert.equal(quitCount,replace?0:1)
      replace=false
    }
  }finally{server.close()}
})
