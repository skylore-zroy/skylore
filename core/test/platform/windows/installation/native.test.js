'use strict'
// Native Windows checks for OS-05 source entries, Chinese/space paths,
// missing dependencies and uninstall data boundaries. Skipped on every other
// host and never replaced by simulation.
const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {spawnSync}=require('node:child_process')
const skip=process.platform!=='win32'
const coreDir=path.resolve(__dirname,'../../../../')
const repoRoot=path.resolve(coreDir,'..')
const installer=path.join(coreDir,'tools','windows','install-entry.ps1')
const uninstaller=path.join(coreDir,'tools','windows','uninstall-entry.ps1')
const sourceCmd=path.join(repoRoot,'skylore.cmd')
const sourcePs1=path.join(repoRoot,'skylore.ps1')
const cli=path.join(coreDir,'l0','cli.mjs')

function tempRoot(t){
  const dir=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'skylore-os05-install-中文 空格-')))
  t.after(()=>{try{fs.rmSync(dir,{recursive:true,force:true})}catch{}})
  return dir
}
function rmJunction(target){
  try{
    const st=fs.lstatSync(target)
    if(!st.isSymbolicLink())return
    try{fs.rmdirSync(target)}catch{fs.unlinkSync(target)}
  }catch{}
}
function capture(env,file,args,{cwd,input,timeout=120000}={}){
  const result=spawnSync(file,args,{cwd,env,input,timeout,encoding:'utf8',windowsHide:true})
  if(result.error)throw result.error
  return {code:result.status,out:result.stdout||'',err:result.stderr||''}
}
function area(t,{withClaude=false,withNode=true}={}){
  const root=tempRoot(t)
  const user=path.join(root,'用户 主目录')
  const local=path.join(user,'AppData','Local'),appData=path.join(user,'AppData','Roaming')
  const codex=path.join(user,'.codex'),home=path.join(root,'隔离 后台')
  const project=path.join(root,'中文 项目'),project2=path.join(root,'中文 项目 & 测试')
  const temp=path.join(root,'临时 目录'),installDir=path.join(root,'安装 目录')
  for(const dir of [user,local,appData,codex,temp,project,project2])fs.mkdirSync(dir,{recursive:true})
  if(withClaude)fs.mkdirSync(path.join(user,'.claude'),{recursive:true})
  const systemRoot=process.env.SystemRoot||'C:\\Windows'
  const env={...process.env,USERPROFILE:user,HOME:user,LOCALAPPDATA:local,APPDATA:appData,
    CODEX_HOME:codex,SKYLORE_HOME:home,TEMP:temp,TMP:temp}
  for(const key of Object.keys(env))if(key.toLowerCase()==='path')delete env[key]
  const parts=[path.join(systemRoot,'System32'),path.join(systemRoot,'System32','WindowsPowerShell','v1.0')]
  if(withNode)parts.unshift(path.dirname(process.execPath))
  env.PATH=parts.join(';')
  for(const key of ['SKYLORE_CONVERSATION_ID','CLAUDE_CODE_SESSION_ID','CODEX_THREAD_ID'])delete env[key]
  const state={root,user,home,codex,local,appData,project,project2,installDir,env,
    command:path.join(installDir,'skylore-team.cmd'),
    ps1:path.join(installDir,'skylore-team.ps1'),
    mjs:path.join(installDir,'skylore-team.mjs'),
    manifest:path.join(installDir,'install.json'),
    codexSkill:path.join(codex,'skills','skylore'),
    claudeSkill:path.join(user,'.claude','skills','skylore')}
  state.ps=path.join(systemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')
  state.afterCleanup=()=>{
    if(fs.existsSync(path.join(home,'runtime.json'))){
      try{capture(env,process.execPath,[cli,'--home',home,'--fixture','--headless','quit'],{cwd:root,timeout:30000})}catch{}
    }
    if(fs.existsSync(state.manifest)){
      try{capture(env,state.ps,['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass',
        '-File',uninstaller,'-InstallDir',installDir],{cwd:state.root,timeout:60000})}catch{}
    }
    for(const target of [state.codexSkill,state.claudeSkill])rmJunction(target)
  }
  t.after(()=>{state.afterCleanup();try{fs.rmSync(root,{recursive:true,force:true})}catch{}})
  return state
}
function psScript(state,lines,{env=state.env,timeout=120000}={}){
  const script=[
    "$ErrorActionPreference='Stop'",
    '$utf8=New-Object System.Text.UTF8Encoding($false)',
    '[Console]::OutputEncoding=$utf8',
    '$OutputEncoding=$utf8',
    ...lines
  ].join('\n')
  return capture(env,state.ps,['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass',
    '-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{cwd:state.root,timeout})
}
function lastLine(result){
  assert.equal(result.out.includes('\uFFFD'),false,
    'stdout must be valid UTF-8 without replacement characters: '+JSON.stringify(result.out))
  return result.out.trim().split(/\r?\n/).filter(Boolean).pop()||''
}
function parseResult(result){
  return JSON.parse(lastLine(result))
}
function requireOk(result){
  const value=parseResult(result)
  assert.equal(value.ok,true,JSON.stringify(value))
  return value.data
}
function entryCall(state,entry,tail,{stdin=false,env=state.env}={}){
  const scriptEnv={...env,SKYLORE_TEST_ENTRY:entry}
  const lines=[]
  if(stdin)lines.push('$body=$env:SKYLORE_TEST_BODY')
  lines.push('$out = '+(stdin?'$body | ':'')+
    '& $env:SKYLORE_TEST_ENTRY --home $env:SKYLORE_TEST_HOME --fixture --headless '+tail)
  lines.push('$code=$LASTEXITCODE')
  lines.push('[Console]::Out.Write((@($out) -join "`n"))')
  lines.push('exit $code')
  return psScript(state,lines,{env:scriptEnv})
}

test('native Windows: root source entries run isolated fixture lifecycle with Chinese paths and UTF-8 stdin',{skip},t=>{
  const state=area(t)
  const env={...state.env,SKYLORE_TEST_HOME:state.home,SKYLORE_TEST_PROJECT:state.project,
    SKYLORE_TEST_PROJECT2:state.project2,SKYLORE_TEST_KEY:'os05-source-key',
    SKYLORE_TEST_BODY:JSON.stringify({goal:'Windows 源码入口派工与送审',acceptance:['隔离交付']})}
  state.env=env
  const connections=requireOk(entryCall(state,sourceCmd,'connections'))
  assert.equal(Array.isArray(connections),true)
  assert.ok(connections.some(item=>item.id==='fixture'))
  const details=requireOk(entryCall(state,sourceCmd,'connections --details'))
  assert.ok(details.every(item=>item.source==='fixture'&&!item.discovered))
  assert.equal(fs.existsSync(state.home),false)

  const opened=requireOk(entryCall(state,sourcePs1,'open $env:SKYLORE_TEST_PROJECT'))
  const projectId=opened.projectId
  assert.ok(projectId)
  assert.equal(opened.root,fs.realpathSync.native(state.project))
  const status1=requireOk(entryCall(state,sourceCmd,'status'))
  const status2=requireOk(entryCall(state,sourcePs1,'status'))
  assert.equal(status1.state,'ready')
  assert.equal(status1.fixture,true)
  assert.equal(status1.dock,false)
  assert.equal(status1.instanceId,status2.instanceId)
  assert.ok(status1.pid>1)
  assert.equal(status1.projects.some(p=>p.projectId===projectId),true)
  const daemonPid=status1.pid

  env.SKYLORE_TEST_PROJECT_ID=projectId
  const lead=requireOk(entryCall(state,sourcePs1,
    '--id $env:SKYLORE_TEST_KEY lead $env:SKYLORE_TEST_PROJECT_ID -',{stdin:true}))
  assert.equal(lead.committed,true)
  assert.ok(lead.taskId)
  env.SKYLORE_TEST_TASK=lead.taskId
  const waited=requireOk(entryCall(state,sourceCmd,'wait $env:SKYLORE_TEST_PROJECT_ID $env:SKYLORE_TEST_TASK'))
  assert.equal(waited.phase,'delivery_ready')
  assert.ok(waited.steps.some(step=>step.kind==='review'&&step.state==='succeeded'))
  assert.ok(waited.steps.some(step=>step.kind==='delivery'&&step.state==='succeeded'))
  assert.ok(waited.result)
  const receipt=requireOk(entryCall(state,sourceCmd,'receipt $env:SKYLORE_TEST_PROJECT_ID $env:SKYLORE_TEST_KEY'))
  assert.equal(receipt.committed,true)

  const second=requireOk(entryCall(state,sourcePs1,'open $env:SKYLORE_TEST_PROJECT2'))
  assert.ok(second.projectId&&second.projectId!==projectId)
  assert.equal(second.root,fs.realpathSync.native(state.project2))

  const stopped=requireOk(entryCall(state,sourceCmd,'quit'))
  assert.equal(stopped.released,true)
  assert.equal(requireOk(entryCall(state,sourceCmd,'status')).state,'offline')
  let alive=false
  try{process.kill(daemonPid,0);alive=true}catch{}
  assert.equal(alive,false)
  const bad=entryCall(state,sourceCmd,'not-a-command')
  assert.notEqual(bad.code,0)
  assert.equal(parseResult(bad).ok,false)
  assert.equal(parseResult(bad).error,'UNSUPPORTED_COMMAND')

  // Without node.exe in PATH both source entries fail closed with exit 127.
  const noNode={...env}
  for(const key of Object.keys(noNode))if(key.toLowerCase()==='path')delete noNode[key]
  noNode.PATH=[path.join(process.env.SystemRoot||'C:\\Windows','System32'),
    path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0')].join(';')
  for(const entry of [sourceCmd,sourcePs1]){
    const missing=entryCall(state,entry,'status',{env:noNode})
    assert.equal(missing.code,127)
    assert.match(missing.out+'\n'+missing.err,/node\.exe was not found/i)
  }
})

test('native Windows: installer rejects missing node.exe before writing and uninstall preserves unrelated data',{skip},t=>{
  const missing=area(t,{withClaude:true,withNode:false})
  const missingInstall=path.join(missing.root,'未写入 安装目录')
  const rejected=capture(missing.env,missing.ps,['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass',
    '-File',installer,'-InstallDir',missingInstall],{cwd:repoRoot,timeout:120000})
  assert.notEqual(rejected.code,0)
  assert.match(rejected.err,/node\.exe was not found/i)
  assert.equal(fs.existsSync(missingInstall),false)
  assert.equal(fs.existsSync(missing.codexSkill),false)

  // Missing source dependencies report the documented message instead of a
  // provider error, and fail before creating the install directory or junction.
  const fakeSource=area(t,{withClaude:false,withNode:true})
  const fakeRoot=path.join(fakeSource.root,'模拟 源码')
  const fakeCore=path.join(fakeRoot,'core')
  const fakeTools=path.join(fakeCore,'tools','windows')
  fs.mkdirSync(fakeTools,{recursive:true})
  const fakeInstaller=path.join(fakeTools,'install-entry.ps1')
  fs.copyFileSync(installer,fakeInstaller)
  const runFake=(installDir)=>capture(fakeSource.env,fakeSource.ps,['-NoLogo','-NoProfile','-NonInteractive',
    '-ExecutionPolicy','Bypass','-File',fakeInstaller,'-InstallDir',installDir],{cwd:fakeRoot,timeout:120000})
  const missingCliDir=path.join(fakeSource.root,'缺 CLI 安装')
  const noCli=runFake(missingCliDir)
  assert.notEqual(noCli.code,0)
  assert.match(noCli.err,/Skylore install: missing core\/l0\/cli\.mjs/)
  assert.equal(fs.existsSync(missingCliDir),false)
  assert.equal(fs.existsSync(fakeSource.codexSkill),false)
  fs.mkdirSync(path.join(fakeCore,'l0'),{recursive:true})
  fs.writeFileSync(path.join(fakeCore,'l0','cli.mjs'),'// placeholder for preflight test\n')
  const missingSkillDir=path.join(fakeSource.root,'缺 Skill 安装')
  const noSkill=runFake(missingSkillDir)
  assert.notEqual(noSkill.code,0)
  assert.match(noSkill.err,/Skylore install: missing core\/skills\/skylore/)
  assert.equal(fs.existsSync(missingSkillDir),false)
  assert.equal(fs.existsSync(fakeSource.codexSkill),false)

  const state=area(t,{withClaude:false,withNode:true})
  fs.mkdirSync(state.installDir,{recursive:true})
  fs.writeFileSync(path.join(state.installDir,'keep.txt'),'保留 数据')
  const legacy=path.join(state.user,'.local','bin','skylore')
  fs.mkdirSync(path.dirname(legacy),{recursive:true})
  fs.writeFileSync(legacy,'原有入口')
  const installed=capture(state.env,state.ps,['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass',
    '-File',installer,'-InstallDir',state.installDir],{cwd:repoRoot,timeout:120000})
  assert.equal(installed.code,0,installed.err)
  const installedCommand=lastLine(installed)
  assert.equal(installedCommand,state.command)
  assert.equal(fs.existsSync(installedCommand),true,'installed command path must exist on disk')
  for(const file of [state.command,state.ps1,state.mjs,state.manifest])assert.equal(fs.existsSync(file),true,file)
  assert.equal(fs.readFileSync(path.join(state.installDir,'keep.txt'),'utf8'),'保留 数据')
  assert.equal(fs.readFileSync(legacy,'utf8'),'原有入口')
  assert.equal(fs.lstatSync(state.codexSkill).isSymbolicLink(),true)
  assert.equal(fs.existsSync(state.claudeSkill),false)

  // A modified manifest format fails closed without deleting anything.
  const manifestText=fs.readFileSync(state.manifest,'utf8')
  fs.writeFileSync(state.manifest,JSON.stringify({...JSON.parse(manifestText),kind:'other'}))
  const badManifest=capture(state.env,state.ps,['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass',
    '-File',uninstaller,'-InstallDir',state.installDir],{cwd:state.root,timeout:60000})
  assert.notEqual(badManifest.code,0)
  assert.equal(fs.existsSync(state.command),true)
  assert.equal(fs.existsSync(state.codexSkill),true)
  fs.writeFileSync(state.manifest,manifestText)

  const removed=capture(state.env,state.ps,['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass',
    '-File',uninstaller,'-InstallDir',state.installDir],{cwd:state.root,timeout:60000})
  assert.equal(removed.code,0,removed.err)
  const result=parseResult(removed)
  assert.equal(result.ok,true)
  assert.equal(result.installDir,state.installDir,'uninstall JSON must preserve the UTF-8 install path')
  assert.ok(Array.isArray(result.removed))
  for(const pathValue of [state.command,state.ps1,state.mjs,state.manifest,state.codexSkill]){
    assert.ok(result.removed.includes(pathValue),'removed must include '+pathValue)
  }
  for(const file of [state.command,state.ps1,state.mjs,state.manifest])assert.equal(fs.existsSync(file),false,file)
  assert.equal(fs.existsSync(state.codexSkill),false)
  assert.equal(fs.readFileSync(path.join(state.installDir,'keep.txt'),'utf8'),'保留 数据')
  assert.equal(fs.existsSync(state.installDir),true)
  assert.equal(fs.readFileSync(legacy,'utf8'),'原有入口')
  assert.equal(fs.existsSync(state.user),true)
  const missingManifest=capture(state.env,state.ps,['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass',
    '-File',uninstaller,'-InstallDir',state.installDir],{cwd:state.root,timeout:60000})
  assert.notEqual(missingManifest.code,0)
})
