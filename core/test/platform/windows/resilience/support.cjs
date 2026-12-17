'use strict'
// Shared support for OS-06 Windows resilience verification. Every case uses an
// isolated temporary directory, an explicit --home and --fixture, and an
// isolated environment that never inherits the requesting session. Crash
// probes load only inside the fixture worker of the case's own temporary tree.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const assert=require('node:assert/strict')
const {setTimeout:delay}=require('node:timers/promises')
const {execFileSync,execFile}=require('node:child_process')
const {promisify}=require('node:util')
const {randomUUID}=require('node:crypto')
const exec=promisify(execFile)
const core=path.resolve(__dirname,'../../../..')
const windows=process.platform==='win32'
const timeout=windows?600000:90000

async function until(test,label,ms=windows?90000:12000){
  const end=Date.now()+ms
  do{
    try{
      const result=await test()
      if(result)return result
    }catch(e){
      if(Date.now()>=end)throw e
    }
    await delay(35)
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

function isolated(t,{probe}={}){
  const tmp=windows?os.tmpdir():'/private/tmp'
  const dir=fs.realpathSync.native(fs.mkdtempSync(path.join(tmp,'skylore-os06w-')))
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
      ComSpec:process.env.ComSpec})
    env.PATH=[path.dirname(process.execPath),path.join(system,'System32'),
      path.join(system,'System32','WindowsPowerShell','v1.0')].join(path.delimiter)
    for(const key of ['SKYLORE_CONVERSATION_ID','CLAUDE_CODE_SESSION_ID','CODEX_THREAD_ID'])delete env[key]
  }
  if(probe){
    const probePath=path.join(__dirname,'probe.cjs').replace(/\\/g,'/')
    env.NODE_OPTIONS='--require="'+probePath+'"'
    env.OS06_BARRIER=probe
    env.OS06_ROOT=root
  }
  const args=[path.join(core,'l0','cli.mjs'),'--home',home,'--fixture','--headless']
  async function call(...command){
    let stdout
    try{
      ({stdout}=await exec(process.execPath,[...args,...command],{
        cwd:dir,env,timeout:windows?180000:60000,windowsHide:true,maxBuffer:4*1024*1024
      }))
    }catch(e){
      if(!e.stdout||e.code!==1)throw e
      stdout=e.stdout
    }
    const text=String(stdout).trim().split(/\r?\n/).filter(Boolean).pop()||'{}'
    const result=JSON.parse(text)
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
    assert.ok(!fs.existsSync(path.join(home,'runtime.json')))
    fs.rmSync(dir,{recursive:true,force:true})
  })
  return {dir,root,folder,home,call,quit,env,args}
}

function rawExchange(record,value,{timeoutMs=8000}={}){
  const platform=require('../../../../src/platform/index.js')
  const {encode,receive}=require('../../../../src/l0/local.js')
  return new Promise((resolve,reject)=>{
    const client=platform.connect(record)
    let reply=null,done=false
    const finish=err=>{
      if(done)return
      done=true
      clearTimeout(timer)
      try{client.destroy()}catch{}
      err?reject(err):resolve(reply)
    }
    const timer=setTimeout(()=>finish(Error('raw exchange timeout')),timeoutMs)
    client.on('error',e=>{if(!reply)finish(e)})
    client.once('connect',()=>client.write(encode(value)))
    receive(client,packet=>{reply=packet;finish()})
  })
}

function dropFrame(record,frame,{partial=false,delayMs=40}={}){
  const platform=require('../../../../src/platform/index.js')
  return new Promise((resolve,reject)=>{
    const client=platform.connect(record)
    let connected=false,done=false
    const finish=err=>{
      if(done)return
      done=true
      clearTimeout(timer)
      try{client.destroy()}catch{}
      err?reject(err):resolve()
    }
    const timer=setTimeout(()=>finish(),5000)
    client.on('error',e=>finish(connected?null:e))
    client.once('connect',()=>{
      connected=true
      const bytes=partial?frame.subarray(0,2):frame
      client.write(bytes,e=>{
        if(e&&!partial)return finish(e)
        setTimeout(()=>finish(),partial?15:delayMs)
      })
    })
  })
}

function assertOwnedProcess(pid,{role,module,root}={}){
  assert.ok(Number.isSafeInteger(pid)&&pid>1&&pid!==process.pid)
  if(windows){
    assert.equal(gone(pid),false,'owned process must exist before fault injection')
    if(role==='worker'){
      const owner=JSON.parse(fs.readFileSync(path.join(root,'.skylore','worker-owner.json'),'utf8'))
      assert.equal(owner.pid,pid)
    }
    return
  }
  const argv=execFileSync('/bin/ps',['-ww','-p',String(pid),'-o','command='],
    {encoding:'utf8',env:{LC_ALL:'en_US.UTF-8'}})
  assert.ok(argv.includes(path.join(core,module)),'unexpected process image')
}

function endpoint(home){
  return require('../../../../src/l0/local.js').endpoint(home)
}

async function crash(r,p){
  const live=await r.call('status')
  const record=endpoint(r.home)
  assert.ok(live.fixture&&record.fixture&&!live.dock&&live.pid===record.pid&&live.instanceId===record.instanceId)
  if(!windows)assert.ok(path.dirname(record.socket)===r.home)
  let pid=live.pid
  if(p){
    const row=live.projects.find(x=>x.projectId===p.projectId)
    assert.ok(row.root===r.root&&row.workerEpoch===p.workerEpoch&&row.pid===p.pid)
    assert.equal(JSON.parse(fs.readFileSync(path.join(r.root,'.skylore','worker-owner.json'),'utf8')).pid,row.pid)
    pid=row.pid
  }
  assertOwnedProcess(pid,{role:p?'worker':'daemon',module:p?'src/l0/worker-guard.js':'src/l0/daemon.js',root:r.root})
  process.kill(pid,'SIGKILL')
  await until(()=>gone(pid),'faulted process exit')
  if(p)await until(async()=>(await r.call('status')).projects.some(x=>x.projectId===p.projectId&&x.state==='crashed'),'worker loss')
}

async function checkFence(home,old){
  const record=endpoint(home)
  const requestId=randomUUID()
  const reply=await rawExchange(record,{v:1,type:'request',requestId,instanceId:record.instanceId,
    auth:record.secret,commandId:'old-generation',op:'project.stop',
    projectId:old.projectId,workerEpoch:old.workerEpoch})
  assert.equal(reply.requestId,requestId)
  assert.equal(reply.error,'STALE_WORKER')
}

function reacquireLocks(home,root){
  const platform=require('../../../../src/platform/index.js')
  for(const file of [path.join(home,'controller.lock'),path.join(root,'.skylore','worker.lock')]){
    const release=platform.exclusively(file)
    assert.equal(typeof release,'function',file)
    assert.notEqual(release(),false,file)
  }
}

async function barrier(r,p,phase){
  const file=path.join(r.home,'barrier.json')
  await until(()=>fs.existsSync(file),phase)
  const hit=JSON.parse(fs.readFileSync(file,'utf8'))
  assert.equal(hit.name,phase)
  assert.equal(hit.pid,p.pid)
  return hit
}

function calls(home){
  const file=path.join(home,'calls.jsonl')
  return fs.existsSync(file)?fs.readFileSync(file,'utf8').trim().split('\n').filter(Boolean).map(s=>JSON.parse(s)):[]
}

module.exports={
  core,windows,timeout,until,gone,samePath,isolated,rawExchange,dropFrame,
  assertOwnedProcess,endpoint,crash,checkFence,reacquireLocks,barrier,calls
}
