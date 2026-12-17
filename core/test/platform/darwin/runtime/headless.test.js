'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {promisify}=require('node:util')
const exec=promisify(require('node:child_process').execFile)
const {digest}=require('../../../../src/v2/common')
const {exclusively,endpoint}=require('../../../../src/l0/local')
const cli=path.resolve(__dirname,'../../../../l0/cli.mjs')
function isolated(t){
  const dir=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'skylore-os02-')))
  const home=path.join(dir,'独立 后台'),root=path.join(dir,'隔离 项目')
  fs.mkdirSync(root,{mode:0o700})
  const env={HOME:dir,SKYLORE_HOME:home,CODEX_HOME:path.join(dir,'codex'),TMPDIR:dir,PATH:'/usr/bin:/bin'}
  async function call(...args){
    const argv=[cli,'--home',home,'--fixture','--headless',...args]
    let stdout
    try{({stdout}=await exec(process.execPath,argv,{cwd:dir,env,timeout:42000}))}
    catch(e){if(!e.stdout)throw e;stdout=e.stdout}
    const reply=JSON.parse(stdout)
    if(!reply.ok)throw Object.assign(Error(reply.error),{code:reply.error})
    return reply.data
  }
  t.after(async()=>{
    const stop=await call('quit')
    assert.ok(stop.released||stop.state==='offline')
    fs.rmSync(dir,{recursive:true,force:true})
  })
  return {dir,home,root,call}
}
test('fixture CLI inspects a legacy copy and replays a sealed import without touching its source or acquiring execution',async t=>{
  const {home,root:source,call}=isolated(t)
  const original=path.resolve(__dirname,'../../../fixtures/legacy-v1.json')
  const file=path.join(source,'team-v1.json'),bytes=fs.readFileSync(original)
  fs.copyFileSync(original,file,fs.constants.COPYFILE_EXCL)
  fs.chmodSync(file,0o400)
  const manifest=()=>{
    const {dev,ino,size,mode,mtimeNs,ctimeNs}=fs.lstatSync(file,{bigint:true})
    return {names:fs.readdirSync(source),dev,ino,size,mode,mtimeNs,ctimeNs,bytes:fs.readFileSync(file)}
  }
  const before=manifest()
  assert.deepEqual(before.bytes,bytes)
  const start=await call('start')
  assert.ok(!start.dock&&start.fixture)
  const inspect=()=>call('--no-start','rpc','import.inspect',JSON.stringify({source}))
  const info=await inspect()
  assert.equal(info.version,1)
  assert.equal(info.executable,false)
  const project=JSON.parse(bytes).projects[0]
  assert.equal(info.projects[0].projectId,project.id)
  const params={source,sourceHash:info.sourceHash,projectId:project.id}
  const stage=()=>call('--no-start','--id','legacy-export','rpc','import.stage',JSON.stringify(params))
  const result=await stage()
  assert.equal(result.executable,false)
  const dest=path.join(home,'staging',result.stageId)
  const copy=path.join(dest,'snapshot.json'),snapshot=JSON.parse(fs.readFileSync(copy))
  assert.equal(digest(snapshot),result.snapshotHash)
  assert.equal(snapshot.executable,false)
  assert.equal(snapshot.project.id,project.id)
  assert.deepEqual(snapshot.project.rooms,project.rooms)
  assert.deepEqual(snapshot.project.members.map(m=>m.boundRoomId),project.members.map(m=>m.boundRoomId))
  assert.equal(Object.hasOwn(snapshot,'connections'),false)
  for(const name of ['snapshot.json','receipt.json','.skylore'])
    assert.equal(fs.statSync(path.join(dest,name)).mode&0o777,0o400)
  assert.ok((await call('quit')).released)
  assert.notEqual((await call('start')).instanceId,start.instanceId)
  assert.deepEqual(await stage(),result)
  assert.deepEqual(await inspect(),info)
  assert.deepEqual((await call('status')).projects,[])
  assert.deepEqual(manifest(),before)
  assert.deepEqual(fs.readFileSync(original),bytes)
})
test('headless restart restores a switched session, receipt, attempts and role knowledge and releases both locks',async t=>{
  const {home,root,call}=isolated(t)
  const [first,second]=await Promise.all([call('start'),call('start')])
  assert.equal(first.instanceId,second.instanceId)
  assert.ok(first.fixture&&!first.dock)
  const socket=endpoint(home).socket
  const {projectId:pid,workerEpoch,managerId}=await call('open',root)
  const locks=[path.join(home,'controller.lock'),path.join(root,'.skylore','worker.lock')]
  for(const lock of locks)assert.throws(()=>exclusively(lock),{code:'LOCKED'})
  const old=await call('sessions',pid,managerId)
  const base={memberId:managerId,bindingRev:old.bindingRev,expectedRouteRev:old.routeRev,choice:{action:'create'}}
  const {previewHash}=await call('rpc','sessions.preview',JSON.stringify(base),pid)
  const switched=await call('--id','switch','rpc','sessions.commit',JSON.stringify({...base,previewHash}),pid)
  assert.notEqual(switched.sessionId,old.currentSessionId)
  const note=await call('remember',pid,'工程师','fact','离线记录','采用样例编号 02')
  const {taskId}=await call('--id','offline-job','task',pid,'验证会话恢复')
  const result=await call('wait',pid,taskId)
  assert.equal(result.phase,'delivery_ready')
  const receipt=await call('receipt',pid,'offline-job')
  const stop=await call('quit')
  assert.equal(stop.instanceId,first.instanceId)
  assert.ok(stop.released)
  assert.deepEqual(stop.unconfirmed,[])
  assert.equal((await call('status')).state,'offline')
  for(const file of [socket,path.join(home,'runtime.json')])assert.ok(!fs.existsSync(file))
  for(const lock of locks){assert.ok(fs.existsSync(lock));exclusively(lock)()}
  assert.notEqual((await call('start')).instanceId,first.instanceId)
  const restored=await call('open',root)
  assert.equal(restored.projectId,pid)
  assert.ok(restored.workerEpoch>workerEpoch)
  const current=await call('sessions',pid,managerId)
  assert.equal(current.currentSessionId,switched.sessionId)
  assert.equal(current.previousSessionId,old.currentSessionId)
  assert.equal(current.routeRev,switched.routeRev)
  assert.deepEqual(await call('receipt',pid,'offline-job'),receipt)
  assert.deepEqual((await call('read',pid,taskId)).attempts,result.attempts)
  assert.equal((await call('recall',pid,'工程师')).entries[0].id,note.id)
})
