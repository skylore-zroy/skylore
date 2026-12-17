'use strict'
// Native Windows full-chain verification only. Skipped on every other host and
// never replaced by simulation. It installs into an isolated temporary root,
// starts the real user-mode background through the installed PowerShell entry,
// exercises the real named pipe, probes clients, isolates two projects, runs a
// fixture task through item review, rework and delivery, restarts, quits and
// uninstalls while preserving unrelated user data and processes.
const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),net=require('node:net')
const {spawn,spawnSync,execFile}=require('node:child_process')
const {randomUUID}=require('node:crypto')
const {area,until,samePath,writeSummary,core,repo}=require('./support.cjs')
const {timeout}=require('../resilience/support.cjs')
const skip=process.platform!=='win32'
const systemRoot=process.env.SystemRoot||'C:\\Windows'
const ps=path.join(systemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')
const installer=path.join(core,'tools','windows','install-entry.ps1')
const uninstaller=path.join(core,'tools','windows','uninstall-entry.ps1')
const runtime=require('../../../../src/platform/windows/runtime')
const {createWindowsAdapter,readEndpoint}=require('../../../../src/platform/windows/adapter')

const entryScript=[
  "$ErrorActionPreference='Stop'",
  '$utf8=New-Object System.Text.UTF8Encoding($false)',
  '[Console]::OutputEncoding=$utf8',
  '$OutputEncoding=$utf8',
  '$argv=@(ConvertFrom-Json -InputObject $env:SKYLORE_TEST_ARGS)',
  '$out=& $env:SKYLORE_TEST_ENTRY @argv',
  '$code=$LASTEXITCODE',
  '[Console]::Out.Write((@($out) -join "`n"))',
  'exit $code'
].join('\n')
const encodedEntry=Buffer.from(entryScript,'utf16le').toString('base64')

function runPs(env,file,args,{cwd=repo,timeout=180000}={}){
  const result=spawnSync(ps,['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass',
    '-File',file,...args],{cwd,env,encoding:'utf8',timeout,windowsHide:true,maxBuffer:16*1024*1024})
  if(result.error)throw result.error
  return {code:result.status,out:result.stdout||'',err:result.stderr||''}
}
function entryEnv(state,entry,args){
  return {...state.env,SKYLORE_TEST_ENTRY:entry,SKYLORE_TEST_ARGS:JSON.stringify(args)}
}
function entryCall(state,entry,args){
  const result=spawnSync(ps,['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass',
    '-EncodedCommand',encodedEntry],{cwd:state.dir,env:entryEnv(state,entry,args),encoding:'utf8',
    timeout:180000,windowsHide:true,maxBuffer:16*1024*1024})
  if(result.error)throw result.error
  return {code:result.status,out:result.stdout||'',err:result.stderr||''}
}
function entryCallAsync(state,entry,args){
  return new Promise(resolve=>{
    execFile(ps,['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass',
      '-EncodedCommand',encodedEntry],{cwd:state.dir,env:entryEnv(state,entry,args),
      encoding:'utf8',timeout:180000,windowsHide:true,maxBuffer:16*1024*1024},(error,stdout,stderr)=>{
      if(error&&typeof error.code!=='number')return resolve({code:1,out:stdout||'',err:stderr||error.message})
      resolve({code:error?error.code:0,out:stdout||'',err:stderr||''})
    })
  })
}
function parseOut(result){
  assert.equal(result.out.includes('\uFFFD'),false,'entry output must be valid UTF-8')
  const lines=result.out.trim().split(/\r?\n/).filter(Boolean)
  return JSON.parse(lines[lines.length-1]||'{}')
}
function requireOk(result,label){
  assert.equal(result.code,0,label+' exited '+result.code+': '+result.err)
  const value=parseOut(result)
  assert.equal(value.ok,true,label+': '+JSON.stringify(value))
  return value.data
}
function rawPipe(socket,value,timeoutMs=15000){
  return new Promise((resolve,reject)=>{
    const client=net.createConnection(socket)
    let reply=null
    const timer=setTimeout(()=>{client.destroy();reject(Error('named pipe timeout'))},timeoutMs)
    client.on('error',e=>{if(reply)return;clearTimeout(timer);reject(e)})
    client.on('close',()=>{clearTimeout(timer);resolve(reply)})
    client.on('connect',()=>client.write(runtime.pipe.encode(value)))
    runtime.pipe.receive(client,packet=>{reply=packet;try{client.end()}catch{}})
  })
}
function removeJunction(target){
  try{
    const st=fs.lstatSync(target)
    if(!st.isSymbolicLink())return
    try{fs.rmdirSync(target)}catch{fs.unlinkSync(target)}
  }catch{}
}

test('native Windows: installed entry runs full isolated chain with install, concurrent start, pipe probe, clients, dispatch, review revise, delivery, quit and uninstall',{skip,timeout},async t=>{
  const h=area(t,{name:'full',projects:['中文 项目 & 甲','中文 项目 & 乙'],autoCleanup:false})
  h.enableProbe()
  const installDir=path.join(h.dir,'安装 目录')
  const installManifest=path.join(installDir,'install.json')
  const entryCmd=path.join(installDir,'skylore-team.cmd')
  const entryPs1=path.join(installDir,'skylore-team.ps1')
  const entryMjs=path.join(installDir,'skylore-team.mjs')
  const codexSkill=path.join(h.env.CODEX_HOME,'skills','skylore')
  const claudeSkill=path.join(h.user,'.claude','skills','skylore')
  const keepFile=path.join(installDir,'keep.txt')
  const legacy=path.join(h.user,'.local','bin','skylore')
  fs.mkdirSync(installDir,{recursive:true})
  fs.mkdirSync(path.join(h.user,'.claude','skills'),{recursive:true})
  fs.mkdirSync(path.dirname(legacy),{recursive:true})
  fs.writeFileSync(keepFile,'保留 用户数据')
  fs.writeFileSync(legacy,'原有入口')
  const adapter=runtime.adapters.createSystemAdapter()
  let unrelated=null,unrelatedPid=null,unrelatedInfo=null
  t.after(async()=>{
    if(unrelatedPid){
      try{
        const current=adapter.processInfo(unrelatedPid)
        if(current&&unrelatedInfo&&runtime.process.sameStart(current.creationTime,unrelatedInfo.creationTime)){
          adapter.killProcess(unrelatedPid)
        }
      }catch{}
    }
    try{
      if(fs.existsSync(path.join(h.home,'runtime.json')))await h.quit().catch(()=>{})
    }catch{}
    try{
      if(fs.existsSync(installManifest))runPs(h.env,uninstaller,['-InstallDir',installDir],{cwd:repo,timeout:60000})
    }catch{}
    removeJunction(codexSkill)
    removeJunction(claudeSkill)
    try{fs.rmSync(h.dir,{recursive:true,force:true})}catch{}
  })

  const installed=runPs(h.env,installer,['-InstallDir',installDir],{cwd:repo,timeout:180000})
  assert.equal(installed.code,0,installed.err)
  assert.equal(installed.out.includes('\uFFFD'),false)
  const installedPath=installed.out.trim().split(/\r?\n/).filter(Boolean).pop()
  assert.equal(installedPath,entryCmd)
  for(const file of [entryCmd,entryPs1,entryMjs,installManifest]){
    assert.equal(fs.existsSync(file),true,file)
  }
  assert.equal(JSON.parse(fs.readFileSync(installManifest,'utf8')).kind,'skylore-windows-install')
  assert.equal(fs.readFileSync(keepFile,'utf8'),'保留 用户数据')
  assert.equal(fs.readFileSync(legacy,'utf8'),'原有入口')
  assert.equal(fs.lstatSync(codexSkill).isSymbolicLink(),true)
  assert.equal(fs.lstatSync(claudeSkill).isSymbolicLink(),true)

  const base=['--home',h.home,'--fixture','--headless']
  const connections=requireOk(entryCall(h,entryPs1,[...base,'connections']),'connections')
  assert.ok(Array.isArray(connections)&&connections.some(row=>row.id==='fixture'))
  const details=requireOk(entryCall(h,entryCmd,[...base,'connections','--details']),'connections --details')
  assert.ok(Array.isArray(details)&&details.some(row=>row.id==='fixture'))
  assert.ok(details.every(row=>row.source==='fixture'&&row.discovered===false&&
    row.login==='not_applicable'))
  assert.equal(fs.existsSync(h.home),false,'client probing must not create the private home')

  const startResults=await Promise.all(Array.from({length:4},()=>entryCallAsync(h,entryPs1,[...base,'start'])))
  const started=startResults.map((result,index)=>requireOk(result,'start '+(index+1)))
  assert.ok(started.every(row=>row.fixture&&!row.dock&&row.state==='ready'&&
    row.pid===started[0].pid&&row.instanceId===started[0].instanceId),
  '4 concurrent installed-entry starts must share one daemon instance')
  const daemonPid=started[0].pid

  const wiring=createWindowsAdapter({adapter,env:{SKYLORE_HOME:h.home},cwd:h.dir})
  const record=readEndpoint(h.home,{adapter,contract:wiring.contract,fixture:true})
  assert.equal(record.instanceId,started[0].instanceId)
  assert.equal(record.pid,daemonPid)
  assert.equal(record.fixture,true)
  assert.equal(record.dock,false)
  assert.match(record.socket,/^\\\\\.\\pipe\\skylore-[a-f0-9]{24}$/)
  assert.equal(fs.existsSync(path.join(h.home,'controller.lock')),true)

  await assert.rejects(()=>runtime.pipe.sendRequest({
    pipe:record.socket,secret:'0'.repeat(64),instanceId:record.instanceId,op:'status.read',
    payload:{},commandId:'os07-bad-secret',timeoutMs:15000
  }),{code:'NOT_AUTHORIZED'})
  const requestId='os07-stale-request'
  const stale=await rawPipe(record.socket,{
    v:1,type:'request',requestId,auth:record.secret,instanceId:randomUUID(),
    commandId:'os07-stale-command',op:'project.open',payload:{root:h.roots[1]}
  })
  assert.equal(stale&&stale.type,'error')
  assert.equal(stale.ok,false)
  assert.equal(stale.error,'STALE_INSTANCE')
  assert.equal(stale.committed,false)
  assert.equal(stale.requestId,requestId)
  assert.equal(stale.instanceId,record.instanceId)
  const afterStale=requireOk(entryCall(h,entryPs1,[...base,'status']),'status after stale pipe')
  assert.equal(afterStale.projects.length,0,'rejected pipe requests must not dispatch')

  const openedA=requireOk(entryCall(h,entryPs1,[...base,'open',h.roots[0]]),'open A')
  assert.ok(openedA.projectId)
  assert.ok(samePath(openedA.root,h.roots[0]))
  const openedB=requireOk(entryCall(h,entryCmd,[...base,'open',h.roots[1]]),'open B via .cmd')
  assert.ok(openedB.projectId&&openedB.projectId!==openedA.projectId)
  assert.notEqual(openedB.pid,openedA.pid)
  const status=requireOk(entryCall(h,entryPs1,[...base,'status']),'status with two projects')
  assert.equal(status.projects.length,2)
  assert.equal(status.fixture,true)
  assert.equal(status.dock,false)

  const taskArgs=[...base,'--id','os07-full-task','task',openedA.projectId,'完整链任务 · 中文 空格']
  const submitted=requireOk(entryCall(h,entryPs1,taskArgs),'task A')
  assert.equal(submitted.committed,true)
  assert.ok(submitted.taskId)
  const duplicate=requireOk(entryCall(h,entryCmd,taskArgs),'duplicate task A')
  assert.equal(duplicate.taskId,submitted.taskId)
  assert.equal(duplicate.committed,true)
  const waited=requireOk(entryCall(h,entryCmd,[...base,'wait',openedA.projectId,submitted.taskId]),'wait A')
  assert.equal(waited.phase,'delivery_ready')
  assert.ok(typeof waited.result==='string'&&waited.result.length>0)
  for(const kind of ['work','review','delivery','handoff','summary']){
    assert.ok(waited.steps.some(step=>step.kind===kind&&step.state==='succeeded'),'step '+kind)
  }
  assert.ok(waited.reviews.some(row=>row.verdict==='revise'),'revision must be recorded')
  assert.ok(waited.reviews.some(row=>row.verdict==='pass'),'review pass must be recorded')
  const workStep=waited.steps.find(step=>step.kind==='work')
  const workAttempts=waited.attempts.filter(attempt=>attempt.stepId===workStep.stepId)
  assert.equal(workAttempts.length,2,'rework must rerun the same work step once')
  assert.notEqual(workAttempts[0].attemptId,workAttempts[1].attemptId)
  const calls=h.probeCalls()
  assert.ok(calls.some(call=>call.kind==='review'&&call.revise===true))
  assert.ok(calls.some(call=>call.kind==='delivery'&&call.rework===true))
  const workCalls=calls.filter(call=>call.kind==='work')
  assert.equal(workCalls.length,2)
  assert.ok(workCalls.some(call=>call.hasContinuation&&call.continuationMatched&&
    call.feedbackMatched))

  const asked=requireOk(entryCall(h,entryPs1,[...base,'--id','os07-full-task','ask',
    openedB.projectId,'乙项目独立问题']),'ask B')
  assert.ok(asked.taskId&&asked.taskId!==submitted.taskId)
  const bWaited=requireOk(entryCall(h,entryCmd,[...base,'wait',openedB.projectId,asked.taskId]),'wait B')
  assert.equal(bWaited.phase,'answered')
  const foreign=entryCall(h,entryPs1,[...base,'read',openedB.projectId,submitted.taskId])
  const foreignValue=parseOut(foreign)
  assert.equal(foreignValue.ok,false)
  assert.equal(foreignValue.error,'NOT_FOUND')
  const receiptB=requireOk(entryCall(h,entryPs1,[...base,'receipt',openedB.projectId,'os07-full-task']),'receipt B')
  assert.equal(receiptB.taskId,asked.taskId)
  const before=requireOk(entryCall(h,entryPs1,[...base,'read',openedA.projectId,submitted.taskId]),'read A')
  const beforeStatus=requireOk(entryCall(h,entryPs1,[...base,'status']),'status before restart')
  const pidB=beforeStatus.projects.find(row=>row.projectId===openedB.projectId).pid
  const restarted=requireOk(entryCall(h,entryPs1,[...base,'restart',openedA.projectId]),'restart A')
  assert.ok(restarted.workerEpoch>openedA.workerEpoch)
  const afterStatus=requireOk(entryCall(h,entryPs1,[...base,'status']),'status after restart')
  assert.equal(afterStatus.instanceId,started[0].instanceId)
  assert.equal(afterStatus.pid,daemonPid)
  assert.equal(afterStatus.projects.find(row=>row.projectId===openedB.projectId).pid,pidB)
  const after=requireOk(entryCall(h,entryCmd,[...base,'read',openedA.projectId,submitted.taskId]),'read A after restart')
  assert.equal(after.phase,'delivery_ready')
  assert.deepEqual(after.result,before.result)
  assert.deepEqual(after.attempts,before.attempts)
  const receiptA=requireOk(entryCall(h,entryPs1,[...base,'receipt',openedA.projectId,'os07-full-task']),'receipt A')
  assert.equal(receiptA.taskId,submitted.taskId)
  assert.equal(receiptA.committed,true)

  unrelated=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{
    stdio:'ignore',windowsHide:true,detached:true
  })
  unrelated.unref()
  unrelatedPid=unrelated.pid
  unrelatedInfo=await until(()=>adapter.processInfo(unrelatedPid)||null,'unrelated process',15000)

  const finalStatus=requireOk(entryCall(h,entryPs1,[...base,'status']),'final status')
  const ownedPids=[finalStatus.pid,finalStatus.ownerPid,
    ...finalStatus.projects.map(row=>row.pid)].filter(Boolean)
  const stopped=requireOk(entryCall(h,entryPs1,[...base,'quit']),'quit')
  assert.equal(stopped.released,true)
  assert.deepEqual(stopped.unconfirmed,[])
  await until(()=>ownedPids.every(pid=>adapter.processInfo(pid)===null),
    'owned daemon and worker exit',60000)
  assert.equal(requireOk(entryCall(h,entryPs1,[...base,'status']),'offline status').state,'offline')
  assert.equal(fs.existsSync(path.join(h.home,'runtime.json')),false)
  assert.equal(fs.existsSync(path.join(h.home,'controller.lock')),false)
  for(const root of h.roots){
    assert.equal(fs.existsSync(path.join(root,'.skylore','worker.lock')),false)
  }
  const surviving=adapter.processInfo(unrelatedPid)
  assert.ok(surviving,'unrelated process must survive quit')
  assert.equal(runtime.process.sameStart(surviving.creationTime,unrelatedInfo.creationTime),true)

  const removed=runPs(h.env,uninstaller,['-InstallDir',installDir],{cwd:h.dir,timeout:120000})
  assert.equal(removed.code,0,removed.err)
  assert.equal(removed.out.includes('\uFFFD'),false)
  const result=JSON.parse(removed.out.trim().split(/\r?\n/).filter(Boolean).pop())
  assert.equal(result.ok,true)
  assert.equal(result.installDir,installDir)
  for(const target of [entryCmd,entryPs1,entryMjs,installManifest,codexSkill,claudeSkill]){
    assert.ok(result.removed.includes(target),'uninstall must report '+target)
  }
  for(const file of [entryCmd,entryPs1,entryMjs,installManifest]){
    assert.equal(fs.existsSync(file),false,file)
  }
  assert.equal(fs.existsSync(codexSkill),false)
  assert.equal(fs.existsSync(claudeSkill),false)
  assert.equal(fs.readFileSync(keepFile,'utf8'),'保留 用户数据')
  assert.equal(fs.existsSync(installDir),true)
  assert.equal(fs.readFileSync(legacy,'utf8'),'原有入口')
  assert.equal(fs.existsSync(h.user),true)

  writeSummary('full-chain',{
    status:'pass',installed:true,clientsProbed:true,concurrentStarts:4,
    daemonSingleInstance:true,pipeRecordValidated:true,pipeBadSecretRejected:true,
    pipeStaleInstanceRejected:true,projects:2,projectsIsolated:true,taskDispatched:true,
    itemReview:true,reviseObserved:true,continuationMatched:true,deliveryReady:true,
    receiptIdempotent:true,restartPreserved:true,ownedProcessesExited:true,
    unrelatedProcessPreserved:true,uninstalled:true,userDataPreserved:true
  })
  t.diagnostic('install -> clients -> 4 starts -> pipe auth -> 2 projects -> task -> review revise/rework -> delivery -> restart -> quit -> uninstall passed')
})
