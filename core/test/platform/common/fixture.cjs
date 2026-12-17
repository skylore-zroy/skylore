'use strict'
// A fresh profile and explicit CLI path for every case. No installed entry or
// provider environment is inherited, including from the requesting session.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const assert=require('node:assert/strict')
const {setTimeout:delay}=require('node:timers/promises')
const exec=require('node:util').promisify(require('node:child_process').execFile)
const core=path.resolve(__dirname,'../../..')
const windows=process.platform==='win32'
const timeout=windows?360000:60000
async function until(test,label,ms=windows?90000:12000){
  const end=Date.now()+ms
  do{
    const result=await test()
    if(result)return result
    await delay(35)
  }while(Date.now()<end)
  assert.fail('Timed out waiting for '+label)
}
function gone(pid){
  assert.ok(Number.isSafeInteger(pid)&&pid>1)
  try{process.kill(pid,0);return false}catch(e){if(e.code==='ESRCH')return true;throw e}
}
function isolated(t,{dock=false,probe}={}){
  const tmp=windows?os.tmpdir():'/private/tmp'
  const dir=fs.realpathSync.native(fs.mkdtempSync(path.join(tmp,'skylore-os06-')))
  const home=path.join(dir,'独立 后台')
  function folder(name){
    const root=path.join(dir,name)
    fs.mkdirSync(root,{mode:0o700})
    return fs.realpathSync.native(root)
  }
  const root=folder('中文 项目 & 甲')
  const env={HOME:dir,CODEX_HOME:folder('codex'),SKYLORE_HOME:home,TMPDIR:dir,
    PATH:[path.dirname(process.execPath),'/usr/bin','/bin'].join(path.delimiter)}
  if(windows){
    const system=process.env.SystemRoot
    Object.assign(env,{SystemRoot:system,WINDIR:system,USERPROFILE:dir,TEMP:dir,TMP:dir,
      LOCALAPPDATA:folder('local'),APPDATA:folder('roaming'),PATHEXT:process.env.PATHEXT,
      ComSpec:process.env.ComSpec,PATH:[path.dirname(process.execPath),path.join(system,'System32'),
        path.join(system,'System32','WindowsPowerShell','v1.0')].join(path.delimiter)})
  }
  if(probe){
    assert.equal(process.platform,'darwin')
    assert.ok(!dock)
    env.NODE_OPTIONS='--require='+JSON.stringify(path.join(core,'test/platform/darwin/resilience/probe.cjs'))
    env.OS06_BARRIER=probe
    env.OS06_ROOT=root
  }
  const args=[path.join(core,'l0/cli.mjs'),'--home',home,'--fixture',...(dock?[]:['--headless'])]
  async function call(...command){
    let stdout
    try{({stdout}=await exec(process.execPath,[...args,...command],{cwd:dir,env,timeout:windows?120000:42000}))}
    catch(e){if(!e.stdout||e.code!==1)throw e;stdout=e.stdout}
    const result=JSON.parse(stdout)
    if(!result.ok)throw Object.assign(Error(result.error),{code:result.error,committed:result.committed})
    return result.data
  }
  async function quit(){
    const status=await call('status')
    if(status.state==='offline')return
    assert.equal(status.fixture,true)
    const stopped=await call('quit')
    assert.equal(stopped.instanceId,status.instanceId)
    assert.equal(stopped.released,true)
    assert.deepEqual(stopped.unconfirmed,[])
    const pids=[status.pid,status.ownerPid,...status.projects.map(p=>p.pid)].filter(Boolean)
    await until(()=>pids.every(gone),'owned processes to exit')
    assert.equal((await call('status')).state,'offline')
    assert.ok(!fs.existsSync(path.join(home,'runtime.json')))
  }
  t.after(async()=>{
    await quit()
    // Never remove a directory containing a live or unconfirmed owner.
    assert.ok(!fs.existsSync(path.join(home,'runtime.json')))
    fs.rmSync(dir,{recursive:true,force:true})
  })
  return {dir,root,folder,home,call,quit}
}
module.exports={isolated,until,gone,timeout,core}
