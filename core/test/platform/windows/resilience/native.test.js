'use strict'
// Native Windows verification only. Skipped on every other host and never
// replaced by simulation. These cases use the real system adapter (NTFS ACL,
// Win32_Process, named pipes) and the real isolated fixture background.
const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path')
const net=require('node:net')
const {spawn,spawnSync}=require('node:child_process')
const {randomUUID,randomBytes}=require('node:crypto')
const {isolated,until,gone,core}=require('./support.cjs')
const skip=process.platform!=='win32'
const repo=path.dirname(core)
const runtime=require('../../../../src/platform/windows/runtime')
const {createWindowsAdapter,createController}=require('../../../../src/platform/windows/adapter')

function rawPipe(socket,value,timeout=15000){
  return new Promise((resolve,reject)=>{
    const client=net.createConnection(socket)
    let reply=null
    const timer=setTimeout(()=>{client.destroy();reject(Error('named pipe timeout'))},timeout)
    client.on('error',e=>{if(reply)return;clearTimeout(timer);reject(e)})
    client.on('close',()=>{clearTimeout(timer);resolve(reply)})
    client.on('connect',()=>client.write(runtime.pipe.encode(value)))
    runtime.pipe.receive(client,packet=>{reply=packet;try{client.end()}catch{}})
  })
}

test('native Windows: background single instance, ACL-protected records, named pipe auth and lock conflict',{skip,timeout:600000},async t=>{
  const r=isolated(t)
  const adapter=runtime.adapters.createSystemAdapter()
  const security=runtime.security
  const starts=await Promise.all(Array.from({length:4},()=>r.call('start')))
  const first=starts[0]
  assert.ok(starts.every(s=>s.fixture&&!s.dock&&s.state==='ready'&&
    s.pid===first.pid&&s.instanceId===first.instanceId))
  const daemonPid=first.pid,instanceId=first.instanceId
  assert.equal(gone(daemonPid),false)
  const opens=await Promise.all(Array.from({length:3},()=>r.call('open',r.root)))
  const project=opens[0],projectId=project.projectId,workerPid=project.pid
  assert.ok(opens.every(p=>p.root===r.root&&p.projectId===projectId&&
    p.pid===workerPid&&p.workerEpoch===project.workerEpoch))

  security.privateDir(r.home,{create:false,adapter})
  const record=security.readJSON(path.join(r.home,'runtime.json'),undefined,{adapter})
  assert.equal(record.instanceId,instanceId)
  assert.equal(record.pid,daemonPid)
  assert.equal(record.fixture,true)
  assert.equal(record.dock,false)
  assert.match(record.socket,/^\\\\\.\\pipe\\skylore-[a-f0-9]{24}$/)
  security.regular(path.join(r.home,'controller.lock'),false,{adapter})
  security.privateDir(path.join(r.root,'.skylore'),{create:false,adapter})
  for(const name of ['worker.lock','worker-owner.json','team-v2.json','team-v2.json.journal','team-v1.json.lock']){
    const file=path.join(r.root,'.skylore',name)
    if(fs.existsSync(file))security.regular(file,false,{adapter})
  }

  const wiring=createWindowsAdapter({adapter,env:{SKYLORE_HOME:r.home},cwd:r.root})
  const lockFile=path.join(r.home,'controller.lock')
  const endpointFile=path.join(r.home,'runtime.json')
  const lockRaw=fs.readFileSync(lockFile,'utf8')
  const endpointRaw=fs.readFileSync(endpointFile,'utf8')
  await assert.rejects(()=>createController({
    home:r.home,instanceId:randomUUID(),secret:randomBytes(32).toString('hex'),
    fixture:true,dock:false,adapter,contract:wiring.contract,dispatch:()=>({})
  }),{code:'LOCKED'})
  assert.equal(fs.readFileSync(lockFile,'utf8'),lockRaw)
  assert.equal(fs.readFileSync(endpointFile,'utf8'),endpointRaw)

  const other=r.folder('不应 打开 项目')
  await assert.rejects(()=>runtime.pipe.sendRequest({
    pipe:record.socket,secret:'0'.repeat(64),instanceId,op:'project.open',
    payload:{root:other},commandId:'bad-secret',timeoutMs:15000
  }),{code:'NOT_AUTHORIZED'})
  let status=await r.call('status')
  assert.equal(status.instanceId,instanceId)
  assert.equal(status.projects.length,1)
  assert.equal(status.projects[0].projectId,projectId)
  const requestId='req-native-stale'
  const stale=await rawPipe(record.socket,{v:1,type:'request',requestId,
    auth:record.secret,instanceId:randomUUID(),commandId:'bad-instance',
    op:'project.open',payload:{root:other}})
  assert.equal(stale&&stale.type,'error')
  assert.equal(stale.ok,false)
  assert.equal(stale.error,'STALE_INSTANCE')
  assert.equal(stale.committed,false)
  assert.equal(stale.requestId,requestId)
  assert.equal(stale.instanceId,instanceId)
  status=await r.call('status')
  assert.equal(status.projects.length,1)
  assert.equal(status.projects[0].projectId,projectId)

  const unrelated=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{
    stdio:'ignore',windowsHide:true,detached:true
  })
  unrelated.unref()
  const unrelatedPid=unrelated.pid
  t.after(()=>{try{if(adapter.processInfo(unrelatedPid))adapter.killProcess(unrelatedPid)}catch{}})
  const unrelatedInfo=await until(()=>adapter.processInfo(unrelatedPid)||null,'unrelated process',15000)

  const stopped=await r.call('quit')
  assert.equal(stopped.released,true)
  assert.deepEqual(stopped.unconfirmed,[])
  await until(()=>adapter.processInfo(daemonPid)===null,'daemon exit',30000)
  await until(()=>adapter.processInfo(workerPid)===null,'worker exit',30000)
  assert.equal((await r.call('status')).state,'offline')
  assert.equal(fs.existsSync(endpointFile),false)
  assert.equal(fs.existsSync(lockFile),false)
  assert.equal(fs.existsSync(path.join(r.root,'.skylore','worker.lock')),false)
  const after=adapter.processInfo(unrelatedPid)
  assert.ok(after)
  assert.equal(runtime.process.sameStart(after.creationTime,unrelatedInfo.creationTime),true)
  t.diagnostic('4 starts / 3 opens -> 1 daemon + 1 worker; ACL verified; auth/stale rejected; unrelated process kept')
})

test('native Windows: PowerShell source entry runs isolated fixture lifecycle and preserves completed results across restart',{skip,timeout:600000},async t=>{
  const r=isolated(t)
  const adapter=runtime.adapters.createSystemAdapter()
  const ps=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe')
  const source=path.join(repo,'skylore.ps1')
  assert.equal(fs.existsSync(source),true)
  const baseEnv={...r.env,SKYLORE_TEST_ENTRY:source,SKYLORE_TEST_HOME:r.home,SKYLORE_TEST_PROJECT:r.root}
  function run(tail,extra={}){
    const script=[
      "$ErrorActionPreference='Stop'",
      '$utf8=New-Object System.Text.UTF8Encoding($false)',
      '[Console]::OutputEncoding=$utf8',
      '$OutputEncoding=$utf8',
      '$out = & $env:SKYLORE_TEST_ENTRY --home $env:SKYLORE_TEST_HOME --fixture --headless '+tail,
      '$code=$LASTEXITCODE',
      '[Console]::Out.Write((@($out) -join "`n"))',
      'exit $code'
    ].join('\n')
    const result=spawnSync(ps,['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass',
      '-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{
      cwd:r.dir,env:{...baseEnv,...extra},encoding:'utf8',timeout:180000,windowsHide:true
    })
    if(result.error)throw result.error
    const stdout=result.stdout||''
    const lines=stdout.trim().split(/\r?\n/).filter(Boolean)
    const value=JSON.parse(lines[lines.length-1]||'{}')
    return {code:result.status,value,stdout,stderr:result.stderr||''}
  }
  function ok(result){
    assert.equal(result.code,0,result.stderr+'\n'+result.stdout)
    assert.equal(result.stdout.includes('\uFFFD'),false,'PowerShell entry output must be valid UTF-8')
    assert.equal(result.value.ok,true,JSON.stringify(result.value))
    return result.value.data
  }

  const opened=ok(run('open $env:SKYLORE_TEST_PROJECT'))
  assert.ok(opened.projectId)
  assert.equal(opened.root.toLowerCase(),r.root.toLowerCase())
  // CLI resolves every project command by the generated projectId returned by
  // open, not by the directory path. Only `open` takes the directory path.
  baseEnv.SKYLORE_TEST_PROJECT_ID=opened.projectId
  const status=ok(run('status'))
  assert.equal(status.state,'ready')
  assert.equal(status.fixture,true)
  assert.equal(status.dock,false)
  assert.equal(status.projects.some(p=>p.projectId===opened.projectId),true)
  const daemonPid=status.pid
  const workerPid=opened.pid

  const receipt=ok(run('--id win-complete task $env:SKYLORE_TEST_PROJECT_ID offline-check'))
  assert.equal(receipt.committed,true)
  assert.ok(receipt.taskId)
  const waited=ok(run('wait $env:SKYLORE_TEST_PROJECT_ID $env:SKYLORE_TEST_TASK',{SKYLORE_TEST_TASK:receipt.taskId}))
  assert.equal(waited.phase,'delivery_ready')
  assert.equal(waited.attempts.length,7)
  assert.ok(waited.result)
  assert.ok(waited.steps.some(step=>step.kind==='review'&&step.state==='succeeded'))
  assert.ok(waited.steps.some(step=>step.kind==='delivery'&&step.state==='succeeded'))
  const before=ok(run('read $env:SKYLORE_TEST_PROJECT_ID $env:SKYLORE_TEST_TASK',{SKYLORE_TEST_TASK:receipt.taskId}))
  assert.deepEqual(before.result,waited.result)

  const restarted=ok(run('restart $env:SKYLORE_TEST_PROJECT_ID'))
  assert.ok(restarted.workerEpoch>opened.workerEpoch)
  const statusAfter=ok(run('status'))
  assert.equal(statusAfter.instanceId,status.instanceId)
  assert.equal(statusAfter.pid,daemonPid)
  const found=ok(run('receipt $env:SKYLORE_TEST_PROJECT_ID win-complete'))
  assert.equal(found.taskId,receipt.taskId)
  assert.equal(found.committed,true)
  const after=ok(run('read $env:SKYLORE_TEST_PROJECT_ID $env:SKYLORE_TEST_TASK',{SKYLORE_TEST_TASK:receipt.taskId}))
  assert.equal(after.phase,'delivery_ready')
  assert.deepEqual(after.result,before.result)
  assert.deepEqual(after.attempts,before.attempts)

  const stopped=ok(run('quit'))
  assert.equal(stopped.released,true)
  assert.deepEqual(stopped.unconfirmed,[])
  assert.equal(ok(run('status')).state,'offline')
  await until(()=>adapter.processInfo(daemonPid)===null,'daemon exit',30000)
  await until(()=>adapter.processInfo(workerPid)===null,'worker exit',30000)
  assert.equal(fs.existsSync(path.join(r.home,'runtime.json')),false)
  assert.equal(fs.existsSync(path.join(r.home,'controller.lock')),false)
  assert.equal(fs.existsSync(path.join(r.root,'.skylore','worker.lock')),false)
  t.diagnostic('PowerShell entry full task lifecycle; restart kept result, attempts and receipt; quit exited daemon and worker')
})
