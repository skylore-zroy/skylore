'use strict'
// Shared helpers for OS-07 Windows verification. Every case uses a temporary
// tree with Chinese and space paths, an isolated profile/home/install root, an
// explicit --home and --fixture, and its own environment. Only processes
// started by the case under its recorded ownership are stopped; evidence
// summaries never record credentials, secrets or raw message bodies.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path')
const assert=require('node:assert/strict')
const {setTimeout:delay}=require('node:timers/promises')
const {execFile}=require('node:child_process')
const {promisify}=require('node:util')
const exec=promisify(execFile)
const core=path.resolve(__dirname,'../../../..'),repo=path.resolve(core,'..')
const windows=process.platform==='win32'
const probePath=path.join(__dirname,'probe.cjs')
const tempPrefix='skylore-os07-'
const sessionKeys=['SKYLORE_CONVERSATION_ID','CLAUDE_CODE_SESSION_ID','CODEX_THREAD_ID','SKYLORE_START_GENERATION']

async function until(test,label,ms=windows?120000:30000){
  const end=Date.now()+ms
  do{
    const result=await test()
    if(result)return result
    await delay(40)
  }while(Date.now()<end)
  assert.fail('Timed out waiting for '+label)
}
function gone(pid){
  assert.ok(Number.isSafeInteger(pid)&&pid>1)
  try{process.kill(pid,0);return false}
  catch(e){
    if(e.code==='ESRCH')return true
    if(e.code==='EPERM')return false
    throw e
  }
}
function samePath(a,b){
  const x=path.resolve(a),y=path.resolve(b)
  return windows?x.toLowerCase()===y.toLowerCase():x===y
}
function cleanEnv(){
  const env={}
  for(const [key,value] of Object.entries(process.env)){
    if(value===undefined)continue
    const lower=key.toLowerCase()
    if(lower==='path'||lower.startsWith('skylore_')||lower==='node_options')continue
    if(sessionKeys.some(name=>name.toLowerCase()===lower))continue
    env[key]=value
  }
  return env
}
function baseEnv(area,profile){
  const env=cleanEnv()
  const reserved=new Set(['systemroot','windir','comspec','pathext','userprofile','home',
    'localappdata','appdata','codex_home','temp','tmp','tmpdir','skylore_home'])
  for(const key of Object.keys(env))if(reserved.has(key.toLowerCase()))delete env[key]
  if(windows){
    const system=process.env.SystemRoot||'C:\\Windows'
    const temp=area.folder('临时 目录')
    const local=path.join(profile,'AppData','Local'),roaming=path.join(profile,'AppData','Roaming')
    const codex=path.join(profile,'.codex')
    for(const dir of [local,roaming,codex])fs.mkdirSync(dir,{recursive:true,mode:0o700})
    Object.assign(env,{
      SystemRoot:system,WINDIR:system,
      ComSpec:env.ComSpec||path.join(system,'System32','cmd.exe'),
      PATHEXT:env.PATHEXT||process.env.PATHEXT||'.COM;.EXE;.BAT;.CMD',
      USERPROFILE:profile,HOME:profile,LOCALAPPDATA:local,APPDATA:roaming,CODEX_HOME:codex,
      TEMP:temp,TMP:temp,TMPDIR:temp,SKYLORE_HOME:area.home,
      PATH:[path.dirname(process.execPath),path.join(system,'System32'),
        path.join(system,'System32','WindowsPowerShell','v1.0')].join(';')
    })
  }else{
    const temp=area.folder('temp')
    Object.assign(env,{HOME:profile,CODEX_HOME:path.join(profile,'.codex'),
      SKYLORE_HOME:area.home,TMPDIR:temp,
      PATH:[path.dirname(process.execPath),'/usr/bin','/bin'].join(path.delimiter)})
  }
  return env
}
function area(t,{name='chain',projects=['中文 项目 & 甲','中文 项目 & 乙'],autoCleanup=true}={}){
  const base=windows?os.tmpdir():'/private/tmp'
  const dir=fs.realpathSync.native(fs.mkdtempSync(path.join(base,tempPrefix+name+'-')))
  const home=path.join(dir,'独立 后台')
  function folder(rel){
    const target=path.join(dir,rel)
    fs.mkdirSync(target,{recursive:true,mode:0o700})
    return fs.realpathSync.native(target)
  }
  const user=folder('用户 主目录')
  const roots=projects.map(folder)
  const state={dir,home,user,roots,project:roots[0],project2:roots[1],folder,
    windows,cli:path.join(core,'l0','cli.mjs'),core,repo,
    probePath,probeLog:path.join(home,'probe-calls.jsonl'),reviseMarker:path.join(home,'probe-revise.marker'),
    env:null,probeEnv:null,quittingError:null}
  state.env=baseEnv(state,user)
  state.probeEnv={
    NODE_OPTIONS:'--require="'+probePath.replace(/\\/g,'/')+'"',
    SKYLORE_OS07_PROBE:'1',SKYLORE_OS07_ROOT:state.roots[0],SKYLORE_OS07_HOME:state.home
  }
  state.enableProbe=function(){Object.assign(state.env,state.probeEnv)}
  state.callRaw=async function(...command){
    const args=[state.cli,'--home',state.home,'--fixture','--headless',...command]
    let stdout='',stderr='',code=0
    try{
      const result=await exec(process.execPath,args,{cwd:state.dir,env:state.env,
        timeout:windows?180000:90000,maxBuffer:8*1024*1024,windowsHide:true})
      stdout=result.stdout;stderr=result.stderr
    }catch(e){
      if(e.stdout===undefined)throw e
      stdout=e.stdout||'';stderr=e.stderr||'';code=typeof e.code==='number'?e.code:1
    }
    const lines=String(stdout).trim().split(/\r?\n/).filter(Boolean)
    let value={}
    try{value=JSON.parse(lines[lines.length-1]||'{}')}catch{value={ok:false,error:'INVALID_OUTPUT'}}
    return {code,value,stdout:String(stdout),stderr:String(stderr)}
  }
  state.call=async function(...command){
    const result=await state.callRaw(...command)
    if(!result.value.ok){
      throw Object.assign(new Error('CLI '+String(command[0])+' failed: '+result.value.error),
        {code:result.value.error,value:result.value,stderr:result.stderr})
    }
    return result.value.data
  }
  state.quit=async function(){
    const raw=await state.callRaw('status')
    if(!raw.value.ok||raw.value.data?.state==='offline'||
       !fs.existsSync(path.join(state.home,'runtime.json')))return
    const status=raw.value.data
    assert.equal(status.fixture,true)
    const stopped=await state.call('quit')
    assert.equal(stopped.instanceId,status.instanceId)
    assert.equal(stopped.released,true)
    assert.deepEqual(stopped.unconfirmed,[])
    const pids=[status.pid,status.ownerPid,...status.projects.map(row=>row.pid)].filter(Boolean)
    await until(()=>pids.every(gone),'owned daemon/worker exit')
    assert.equal((await state.call('status')).state,'offline')
    assert.equal(fs.existsSync(path.join(state.home,'runtime.json')),false)
  }
  state.probeCalls=function(){
    if(!fs.existsSync(state.probeLog))return []
    return fs.readFileSync(state.probeLog,'utf8').trim().split(/\r?\n/).filter(Boolean)
      .map(line=>JSON.parse(line))
  }
  state.cleanup=async function(){
    if(fs.existsSync(path.join(state.home,'runtime.json'))){
      try{await state.quit()}catch(e){state.quittingError=e}
    }
    if(!fs.existsSync(path.join(state.home,'runtime.json')))fs.rmSync(state.dir,{recursive:true,force:true})
  }
  if(autoCleanup){
    t.after(async()=>{
      await state.cleanup()
      assert.ok(!fs.existsSync(path.join(state.home,'runtime.json')),
        'owned daemon must be stopped before cleanup')
    })
  }
  return state
}
function writeSummary(name,summary){
  const dir=process.env.SKYLORE_OS07_EVIDENCE
  if(!dir)return null
  fs.mkdirSync(dir,{recursive:true,mode:0o700})
  const safe={...summary,host:process.platform,arch:process.arch,node:process.version,
    recordedAt:new Date().toISOString()}
  const file=path.join(dir,name+'.json')
  fs.writeFileSync(file,JSON.stringify(safe,null,2)+'\n',{mode:0o600})
  return file
}
module.exports={core,repo,windows,tempPrefix,probePath,until,gone,samePath,area,writeSummary}
