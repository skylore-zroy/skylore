'use strict'
// Native Windows installer, entry and fixture lifecycle checks (OS-05).
// Skipped on every other host; not replaced by simulation.
const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {spawnSync}=require('node:child_process')
const skip=process.platform!=='win32'
const coreDir=path.resolve(__dirname,'../../../..')
const repoRoot=path.resolve(coreDir,'..')
const installer=path.join(coreDir,'tools','windows','install-entry.ps1')
const uninstaller=path.join(coreDir,'tools','windows','uninstall-entry.ps1')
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
function area(t,{withClaude=true}={}){
  const root=tempRoot(t)
  const user=path.join(root,'用户 主目录')
  const local=path.join(user,'AppData','Local'),appData=path.join(user,'AppData','Roaming')
  const codex=path.join(user,'.codex'),home=path.join(root,'隔离 后台')
  const project=path.join(root,'中文 项目'),project2=path.join(root,'中文 项目 & 测试')
  const temp=path.join(root,'临时 目录'),installDir=path.join(root,'安装 目录')
  for(const dir of [user,local,appData,codex,temp,project,project2])fs.mkdirSync(dir,{recursive:true})
  if(withClaude)fs.mkdirSync(path.join(user,'.claude'),{recursive:true})
  const systemRoot=process.env.SystemRoot||'C:\\Windows'
  const env={...process.env,
    USERPROFILE:user,HOME:user,LOCALAPPDATA:local,APPDATA:appData,CODEX_HOME:codex,
    SKYLORE_HOME:home,TEMP:temp,TMP:temp
  }
  for(const key of Object.keys(env))if(key.toLowerCase()==='path')delete env[key]
  env.PATH=[path.dirname(process.execPath),path.join(systemRoot,'System32'),
    path.join(systemRoot,'System32','WindowsPowerShell','v1.0')].join(';')
  for(const key of ['SKYLORE_CONVERSATION_ID','CLAUDE_CODE_SESSION_ID','CODEX_THREAD_ID'])delete env[key]
  const state={root,user,home,codex,local,appData,project,project2,installDir,env,systemRoot,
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
    if(fs.existsSync(path.join(state.manifest))){
      try{capture(env,state.ps,['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',uninstaller,'-InstallDir',installDir],{cwd:root,timeout:60000})}catch{}
    }
    for(const target of [state.codexSkill,state.claudeSkill])rmJunction(target)
  }
  t.after(()=>{state.afterCleanup();try{fs.rmSync(root,{recursive:true,force:true})}catch{}})
  return state
}
function install(state,installDir=state.installDir){
  return capture(state.env,state.ps,['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass',
    '-File',installer,'-InstallDir',installDir],{cwd:repoRoot,timeout:120000})
}
function uninstall(state,installDir=state.installDir){
  return capture(state.env,state.ps,['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass',
    '-File',uninstaller,'-InstallDir',installDir],{cwd:repoRoot,timeout:60000})
}
function psScript(state,lines,{timeout=60000}={}){
  const script=[
    "$ErrorActionPreference='Stop'",
    '$utf8=New-Object System.Text.UTF8Encoding($false)',
    '[Console]::OutputEncoding=$utf8',
    '$OutputEncoding=$utf8',
    ...lines
  ].join('\n')
  return capture(state.env,state.ps,['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass',
    '-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{cwd:state.root,timeout})
}
function cmdCall(state,tail){
  return psScript(state,[
    '$out = & $env:SKYLORE_TEST_CMD --home $env:SKYLORE_TEST_HOME --fixture --headless '+tail,
    '$code = $LASTEXITCODE',
    '[Console]::Out.Write((@($out) -join "`n"))',
    'exit $code'
  ])
}
function ps1Call(state,tail,{stdin=false}={}){
  const lines=[]
  if(stdin)lines.push('$body = $env:SKYLORE_TEST_BODY')
  lines.push('$out = '+ (stdin?'$body | ':'') +
    '& $env:SKYLORE_TEST_PS1 --home $env:SKYLORE_TEST_HOME --fixture --headless '+tail)
  lines.push('$code = $LASTEXITCODE')
  lines.push('[Console]::Out.Write((@($out) -join "`n"))')
  lines.push('exit $code')
  return psScript(state,lines)
}
function lastLine(result){
  assert.equal(typeof result.out,'string')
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

test('native Windows: PowerShell installer is idempotent, links Skill and preserves conflicts',{skip},t=>{
  const state=area(t)
  const legacy=path.join(state.user,'.local','bin','skylore')
  fs.mkdirSync(path.dirname(legacy),{recursive:true})
  fs.writeFileSync(legacy,'原有入口')
  const installed=install(state)
  assert.equal(installed.code,0,installed.err)
  const installedCommand=lastLine(installed)
  assert.equal(installedCommand,state.command)
  assert.equal(fs.existsSync(installedCommand),true,'installed command path must exist on disk')
  for(const file of [state.command,state.ps1,state.mjs,state.manifest])assert.equal(fs.existsSync(file),true,file)
  assert.equal(fs.readFileSync(legacy,'utf8'),'原有入口')
  assert.equal(fs.lstatSync(state.codexSkill).isSymbolicLink(),true)
  assert.equal(fs.existsSync(path.join(state.codexSkill,'SKILL.md')),true)
  assert.equal(fs.lstatSync(state.claudeSkill).isSymbolicLink(),true)
  assert.equal(fs.existsSync(path.join(state.claudeSkill,'SKILL.md')),true)
  const manifest=JSON.parse(fs.readFileSync(state.manifest,'utf8'))
  assert.equal(manifest.kind,'skylore-windows-install')
  assert.equal(manifest.sourceRoot.toLowerCase(),repoRoot.toLowerCase())
  assert.equal(manifest.cli.toLowerCase(),cli.toLowerCase())
  const before={}
  for(const file of [state.command,state.ps1,state.mjs])before[file]=fs.readFileSync(file)
  const second=install(state)
  assert.equal(second.code,0,second.err)
  assert.equal(lastLine(second),state.command)
  for(const file of [state.command,state.ps1,state.mjs])assert.deepEqual(fs.readFileSync(file),before[file],file)
  assert.equal(fs.existsSync(path.join(state.codexSkill,'SKILL.md')),true)

  // Existing entry conflict stops before writing anything else.
  const conflictState=area(t),conflictDir=path.join(conflictState.root,'冲突 目录')
  fs.mkdirSync(conflictDir)
  fs.writeFileSync(path.join(conflictDir,'skylore-team.cmd'),'先前安装')
  const conflict=install(conflictState,conflictDir)
  assert.notEqual(conflict.code,0)
  assert.match(conflict.err,/conflict/i)
  assert.equal(fs.readFileSync(path.join(conflictDir,'skylore-team.cmd'),'utf8'),'先前安装')
  assert.equal(fs.existsSync(path.join(conflictDir,'skylore-team.ps1')),false)
  assert.equal(fs.existsSync(path.join(conflictState.codexSkill)),false)

  // Existing non-junction Skill directory conflicts and leaves no install dir.
  const skillState=area(t,{withClaude:false}),skillInstall=path.join(skillState.root,'未写入 目录')
  fs.mkdirSync(path.dirname(skillState.codexSkill),{recursive:true})
  fs.mkdirSync(skillState.codexSkill)
  fs.writeFileSync(path.join(skillState.codexSkill,'mine.txt'),'保留')
  const skillConflict=install(skillState,skillInstall)
  assert.notEqual(skillConflict.code,0)
  assert.match(skillConflict.err,/conflict/i)
  assert.equal(fs.existsSync(skillInstall),false)
  assert.equal(fs.readFileSync(path.join(skillState.codexSkill,'mine.txt'),'utf8'),'保留')
  assert.equal(fs.existsSync(path.join(skillState.user,'.claude')),false)
})

test('native Windows: installed entry drives isolated fixture lifecycle, stdin JSON, restart and quit',{skip},t=>{
  const state=area(t)
  const installed=install(state)
  assert.equal(installed.code,0,installed.err)
  const env={...state.env,SKYLORE_TEST_CMD:state.command,SKYLORE_TEST_PS1:state.ps1,
    SKYLORE_TEST_HOME:state.home,SKYLORE_TEST_PROJECT:state.project,
    SKYLORE_TEST_PROJECT2:state.project2,SKYLORE_TEST_KEY:'os05-win-key'}
  state.env=env
  const connections=requireOk(cmdCall(state,'connections'))
  assert.equal(Array.isArray(connections),true)
  assert.equal(connections.length,2)
  assert.ok(connections.some(item=>item.id==='fixture'))
  const details=requireOk(cmdCall(state,'connections --details'))
  assert.ok(details.every(item=>item.source==='fixture'&&!item.discovered))
  assert.equal(fs.existsSync(state.home),false)

  const opened=requireOk(ps1Call(state,'open $env:SKYLORE_TEST_PROJECT'))
  const projectId=opened.projectId
  assert.ok(projectId)
  assert.equal(opened.root,fs.realpathSync.native(state.project))
  const status1=requireOk(cmdCall(state,'status'))
  const status2=requireOk(cmdCall(state,'status'))
  assert.equal(status1.state,'ready')
  assert.equal(status1.fixture,true)
  assert.equal(status1.dock,false)
  assert.equal(status1.instanceId,status2.instanceId)
  assert.ok(status1.pid>1)
  assert.equal(status1.projects.some(p=>p.projectId===projectId),true)
  assert.equal(fs.existsSync(path.join(state.home,'runtime.json')),true)
  const daemonPid=status1.pid

  env.SKYLORE_TEST_BODY=JSON.stringify({goal:'Windows 派工与送审','acceptance':['隔离交付']})
  env.SKYLORE_TEST_PROJECT_ID=projectId
  const lead=requireOk(ps1Call(state,'--id $env:SKYLORE_TEST_KEY lead $env:SKYLORE_TEST_PROJECT_ID -',{stdin:true}))
  assert.equal(lead.committed,true)
  const taskId=lead.taskId
  assert.ok(taskId)
  const waited=requireOk(cmdCall(state,'wait $env:SKYLORE_TEST_PROJECT_ID '+taskId))
  assert.equal(waited.phase,'delivery_ready')
  assert.ok(waited.steps.some(step=>step.kind==='review'&&step.state==='succeeded'))
  assert.ok(waited.steps.some(step=>step.kind==='delivery'&&step.state==='succeeded'))
  assert.ok(waited.result)
  const receipt=requireOk(cmdCall(state,'receipt $env:SKYLORE_TEST_PROJECT_ID '+env.SKYLORE_TEST_KEY))
  assert.equal(receipt.committed,true)
  const read1=requireOk(cmdCall(state,'read $env:SKYLORE_TEST_PROJECT_ID '+taskId))
  const restarted=requireOk(cmdCall(state,'restart $env:SKYLORE_TEST_PROJECT_ID'))
  assert.ok(restarted.workerEpoch>opened.workerEpoch)
  const read2=requireOk(cmdCall(state,'read $env:SKYLORE_TEST_PROJECT_ID '+taskId))
  assert.deepEqual(read2.result,read1.result)
  assert.deepEqual(read2.attempts,read1.attempts)

  const second=requireOk(ps1Call(state,'open $env:SKYLORE_TEST_PROJECT2'))
  assert.ok(second.projectId&&second.projectId!==projectId)
  assert.equal(second.root,fs.realpathSync.native(state.project2))

  const stopped=requireOk(cmdCall(state,'quit'))
  assert.equal(stopped.released,true)
  assert.equal(requireOk(cmdCall(state,'status')).state,'offline')
  let alive=false
  try{process.kill(daemonPid,0);alive=true}catch{}
  assert.equal(alive,false)
  const bad=cmdCall(state,'not-a-command')
  assert.notEqual(bad.code,0)
  assert.equal(parseResult(bad).ok,false)
  assert.equal(parseResult(bad).error,'UNSUPPORTED_COMMAND')
})

test('native Windows: uninstaller removes only verified entries and conflicts fail closed',{skip},t=>{
  const state=area(t,{withClaude:false})
  const legacy=path.join(state.user,'.local','bin','skylore')
  fs.mkdirSync(path.dirname(legacy),{recursive:true})
  fs.writeFileSync(legacy,'保留的旧入口')
  const installed=install(state)
  assert.equal(installed.code,0,installed.err)
  assert.equal(fs.existsSync(state.claudeSkill),false)
  assert.equal(fs.existsSync(path.join(state.user,'.claude')),false)
  const removed=uninstall(state)
  assert.equal(removed.code,0,removed.err)
  const result=parseResult(removed)
  assert.equal(result.ok,true)
  assert.equal(result.installDir,state.installDir,'uninstall JSON must preserve the UTF-8 install path')
  assert.ok(Array.isArray(result.removed))
  for(const pathValue of [state.command,state.ps1,state.mjs,state.manifest,state.codexSkill]){
    assert.ok(result.removed.includes(pathValue),'removed must include '+pathValue)
  }
  for(const file of [state.command,state.ps1,state.mjs,state.manifest])assert.equal(fs.existsSync(file),false,file)
  assert.equal(fs.existsSync(state.installDir),false)
  assert.equal(fs.existsSync(state.codexSkill),false)
  assert.equal(fs.existsSync(path.join(coreDir,'skills','skylore','SKILL.md')),true)
  assert.equal(fs.readFileSync(legacy,'utf8'),'保留的旧入口')
  assert.equal(fs.existsSync(state.user),true)
  const missing=uninstall(state)
  assert.notEqual(missing.code,0)

  const conflictState=area(t,{withClaude:false})
  const conflictInstall=install(conflictState)
  assert.equal(conflictInstall.code,0,conflictInstall.err)
  fs.writeFileSync(conflictState.command,'用户修改')
  const blocked=uninstall(conflictState)
  assert.notEqual(blocked.code,0)
  assert.match(blocked.err,/modified/i)
  assert.equal(fs.existsSync(conflictState.command),true)
  assert.equal(fs.readFileSync(conflictState.command,'utf8'),'用户修改')
  assert.equal(fs.existsSync(conflictState.manifest),true)
  assert.equal(fs.existsSync(conflictState.codexSkill),true)
  rmJunction(conflictState.codexSkill)
  fs.rmSync(conflictState.installDir,{recursive:true,force:true})
})
