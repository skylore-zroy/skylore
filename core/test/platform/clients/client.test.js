'use strict'
const {test}=require('node:test'),assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const platform=require('../../../src/platform')
const clients=require('../../../src/platform/common/clients')
const connect=require('../../../src/connect')
const codex=require('../../../src/codex')
const {connectionDetails}=require('../../../src/l0/host-connection')
const darwin={skip:process.platform!=='darwin',timeout:18000}
function area(t){
  const root=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'skylore-os05-')))
  const cwd=path.join(root,'中文 项目'),bin=path.join(root,'临时 客户端'),home=path.join(root,'用户 主目录')
  for(const d of [cwd,bin,home])fs.mkdirSync(d,{mode:0o700})
  const exe=path.join(bin,'本机 工具'),log=path.join(cwd,'received.jsonl')
  fs.writeFileSync(path.join(cwd,'.test-project'),'')
  fs.copyFileSync(path.join(__dirname,'fixtures/client.cjs'),exe)
  fs.chmodSync(exe,0o700)
  const env={HOME:home,CODEX_HOME:home,SKYLORE_HOME:path.join(root,'隔离后台'),
    PATH:[bin,path.dirname(process.execPath),'/usr/bin','/bin'].join(':')}
  for(const [key,value] of Object.entries(env)){
    const before=process.env[key]
    process.env[key]=value
    t.after(()=>{if(before===undefined)delete process.env[key];else process.env[key]=before})
  }
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const received=()=>fs.readFileSync(log,'utf8').trim().split('\n').map(s=>JSON.parse(s))
  const messages=[{role:'user',content:'中文 $HOME & | ; "引号"\n未展开的文本'}]
  const run=(kind,opts={},args=[])=>connect.call({kind,exe,args},{cwd,messages,signal:AbortSignal.timeout(12000),...opts})
  return {root,cwd,bin,home,exe,log,received,messages,run}
}

test('Darwin uses absolute PATH entries, executable bits, user fallback and the active extension bundle',darwin,async t=>{
  const {home,exe,bin,log}=area(t)
  const name='client-os05-sample',early=path.join(home,'early'),fallback=path.join(home,'.local/bin')
  for(const d of [early,fallback])fs.mkdirSync(d,{recursive:true})
  fs.writeFileSync(path.join(early,name),'not executable',{mode:0o600})
  fs.symlinkSync(exe,path.join(bin,name))
  fs.symlinkSync(exe,path.join(fallback,name))
  process.env.PATH=['.','relative',early,bin].join(':')
  assert.equal(clients.findCLI(name),path.join(bin,name))
  process.env.PATH='relative'
  assert.equal(clients.findCLI(name),path.join(fallback,name))
  assert.equal(clients.executable(bin),false)
  assert.equal(clients.executable('./'+name),false)
  assert.equal(clients.executable(path.join(early,name)),false)
  assert.equal(clients.findCLI('skylore-no-such-client-os05'),'')
  const ext={id:'openai.chatgpt',extensionUri:{scheme:'file'},extensionPath:home}
  const folder=path.join(home,'bin','macos-aarch64')
  fs.mkdirSync(folder,{recursive:true})
  fs.writeFileSync(path.join(folder,'codex-package.json'),JSON.stringify({variant:'codex',version:'1.2.3'}))
  fs.symlinkSync(exe,path.join(folder,'codex'))
  assert.equal(codex.bundled(ext,'darwin','arm64').exe,path.join(folder,'codex'))
  assert.equal(codex.bundled({...ext,id:'other'},'darwin','arm64'),undefined)
  assert.equal(fs.existsSync(log),false)
})

test('Codex metadata reports a configured model only from the isolated supported catalog, with no client launch',darwin,async t=>{
  const {exe,home,log}=area(t)
  const list=[{id:'codex',kind:'codex',name:'Codex CLI',exe}]
  const info=async()=> (await connectionDetails(list))[0]
  assert.equal((await info()).configuration,'unknown')
  fs.writeFileSync(path.join(home,'config.toml'),'model = "demo"\n')
  const cache=path.join(home,'models_cache.json')
  fs.writeFileSync(cache,JSON.stringify({fetched_at:new Date().toISOString(),models:[{visibility:'list',slug:'demo'}]}))
  const status=await info()
  assert.equal(status.configuration,'model_configured')
  assert.equal(status.login,'unknown')
  assert.equal(status.call,'unverified')
  fs.writeFileSync(cache,JSON.stringify({fetched_at:'2000-01-01',models:[]}))
  assert.equal((await info()).configuration,'unknown')
  assert.equal(fs.existsSync(log),false)
})

test('custom CLI preserves cwd, PATH, argv and stdin and reports only a classified error',darwin,async t=>{
  const {cwd,exe,bin,run,received,messages}=area(t)
  const args=['中文 路径','',"'quote'",'$(echo nope)','& | ;','--flag=a b']
  const profile=connect.define({name:'本机',kind:'cli',exe,args:JSON.stringify(args)})
  assert.deepEqual(profile.args,args)
  assert.throws(()=>connect.define({name:'目录',kind:'cli',exe:bin}),/绝对路径/)
  let child
  const reply=JSON.parse(await run('cli',{onChild:c=>{child=c}},args))
  assert.ok(child.pid>1&&child.exitCode===0)
  assert.deepEqual(reply,{input:'user\n'+messages[0].content,argv:args})
  assert.equal(received()[0].cwd,cwd)
  assert.equal(received()[0].firstPath,bin)
  await assert.rejects(run('cli',{},['fail']),e=>e.message.includes('登录失效')&&!e.message.includes('PRIVATE_FIXTURE_DATA'))
})

test('Claude and DeepSeek preserve native argv and only explicit full access adds the prior flags',darwin,async t=>{
  const {run}=area(t)
  const argv=async(kind,access)=>JSON.parse(await run(kind,{access})).argv
  assert.deepEqual(await argv('claude','native'),['-p','--output-format','text'])
  assert.deepEqual(await argv('dsh','native'),['headless','-'])
  assert.deepEqual(await argv('claude','full'),['-p','--permission-mode','bypassPermissions','--output-format','text'])
  assert.deepEqual(await argv('dsh','full'),['headless','--permission-mode','danger-full-access','--approval-policy','never','-'])
})

test('Kimi ACP ignores another session and obtains only the selected one-time approval',darwin,async t=>{
  const {run,received,cwd}=area(t)
  const prompts=[],chunks=[]
  const result=await run('kimiLocal',{stream:v=>chunks.push(v),approve:x=>{prompts.push(x);return true}})
  const rows=received()
  assert.deepEqual(rows[0].argv,['acp'])
  assert.equal(rows.find(x=>x.method==='session/new').params.cwd,cwd)
  assert.equal(rows.find(x=>x.id===91).result.outcome.outcome,'cancelled')
  assert.deepEqual(rows.find(x=>x.id===92).result.outcome,{outcome:'selected',optionId:'once'})
  assert.equal(prompts.length,1)
  assert.deepEqual(chunks,[result])
  assert.equal(result,'ACP 离线结果')
})

for(const access of ['native','onRequest'])test('Codex stdio resumes the pinned thread and preserves '+access+' policy',darwin,async t=>{
  const {cwd,run,received,home}=area(t)
  const link={id:'12345678-1234-4321-a321-123456789abc',cwd},nativeOptions={link,prompt:'原会话'}
  let approvals=0,registered=0
  const answer=await run('codex',{nativeOptions,access,approve:()=>{approvals++;return access==='onRequest'},
    onChild:()=>registered++})
  const rows=received(),resume=rows.find(x=>x.method==='thread/resume').params
  assert.deepEqual(rows[0].argv,['app-server','--listen','stdio://'])
  assert.equal(rows[0].codexHome,home)
  assert.equal(resume.threadId,link.id)
  assert.equal(rows.filter(x=>x.method==='turn/start').length,1)
  assert.ok(!rows.some(x=>['thread/start','thread/fork'].includes(x.method)))
  const turn=rows.find(x=>x.method==='turn/start').params
  if(access==='native'){
    for(const payload of [resume,turn])for(const k of ['sandbox','sandboxPolicy','approvalPolicy','approvalsReviewer'])
      assert.ok(!Object.hasOwn(payload,k))
  }else{
    assert.equal(resume.sandbox,'workspace-write')
    assert.equal(turn.sandboxPolicy.type,'workspaceWrite')
    assert.equal(turn.approvalPolicy,'on-request')
    assert.equal(turn.approvalsReviewer,'user')
  }
  assert.equal(rows.find(x=>x.id===93).result.decision,access==='onRequest'?'accept':'decline')
  assert.equal(approvals,1)
  assert.equal(registered,1)
  assert.equal(answer,'原会话离线结果')
  assert.deepEqual(nativeOptions.trace,{threadId:link.id,turnId:'isolated-turn'})
})

test('ordinary cancellation escalates to the owned unresponsive process group and confirms exit',darwin,async t=>{
  const {run}=area(t),controller=new AbortController()
  let child
  const signals=[],terminate=platform.terminate
  t.mock.method(platform,'terminate',(proc,signal,group)=>{
    assert.equal(proc,child)
    assert.equal(group,true)
    signals.push(signal)
    return terminate(proc,signal,group)
  })
  const call=run('cli',{signal:controller.signal,onChild:proc=>{child=proc},onActivity:()=>controller.abort()},['stubborn'])
  await assert.rejects(call,/已停止/)
  assert.deepEqual(signals,['SIGTERM','SIGKILL'])
  assert.equal(child.signalCode,'SIGKILL')
  assert.throws(()=>process.kill(child.pid,0),{code:'ESRCH'})
})

test('Darwin cancellation escalates after the group leader exits with inherited pipes open',darwin,async t=>{
  const {run}=area(t),controller=new AbortController()
  const events=[],terminate=platform.terminate
  let child,start
  t.mock.method(platform,'terminate',(proc,signal,group)=>{
    assert.equal(proc,child)
    assert.equal(group,true)
    events.push(signal)
    return terminate(proc,signal,group)
  })
  await assert.rejects(run('cli',{signal:controller.signal,onChild:proc=>{
    child=proc
    proc.once('exit',()=>events.push('exit'))
    proc.once('close',()=>events.push('close'))
  },onActivity:()=>{start=performance.now();controller.abort()}},['held-pipe']),/已停止/)
  const elapsed=Math.round(performance.now()-start)
  t.diagnostic('abort to close '+elapsed+' ms, '+events.join(' -> '))
  assert.deepEqual(events,['SIGTERM','exit','SIGKILL','close'])
  assert.ok(elapsed<4000)
  assert.equal(child.exitCode,0)
  await clients.stopClient(child)
  assert.equal(events.at(-1),'close')
})

test('asynchronous tree failure is reported even when the direct process has exited',async t=>{
  const child={pid:26545,exitCode:null,signalCode:null}
  t.mock.method(platform,'terminate',async proc=>{
    await Promise.resolve()
    proc.exitCode=0
    return {ok:false,rootGone:true,errors:['mock failure']}
  })
  await assert.rejects(clients.stopClient(child),{code:'STOP_FAILED'})
})

function windowsSelector(){
  const select=fs.readFileSync(path.resolve(__dirname,'../../../src/platform/index.js'),'utf8')
  const {contract}=require('../../../src/platform/windows/runtime/contract')
  return function load(exists,entry){
    const mod={}
    const loadModule=name=>{
      if(name==='node:fs')return {existsSync:()=>exists}
      if(name==='node:path')return path.win32
      if(name==='./windows/index.js'){if(entry instanceof Error)throw entry;return entry}
      if(name==='./windows/runtime/contract')return {contract}
      if(name.startsWith('./common/'))return require('../../../src/platform/'+name)
      throw Error('unexpected module '+name)
    }
    require('node:vm').runInNewContext(select,{process:{platform:'win32'},module:mod,
      require:loadModule,__dirname:String.raw`C:\Core\src\platform`})
    return mod.exports
  }
}

test('simulated Windows selector uses the merged entry, preserves the runtime-only fixture path and propagates module faults',()=>{
  const load=windowsSelector()
  const {contract}=require('../../../src/platform/windows/runtime/contract')
  const merged={...contract,findCLI:()=>String.raw`C:\测试 工具\cli.exe`,executable:()=>true,spawnClient:()=>{}}
  assert.equal(load(false).launch,contract.launch)
  const selected=clients.clientBackend(load(true,merged))
  for(const key of ['terminate','findCLI','executable','spawnClient'])assert.equal(selected[key],merged[key])
  assert.throws(()=>load(true,Error('load failure')),/load failure/)
})

test('Windows identity failure retains the worker handle and reports unconfirmed cleanup',async t=>{
  const {EventEmitter}=require('node:events'),{PassThrough}=require('node:stream')
  const {createContract}=require('../../../src/platform/windows/runtime/contract')
  const child=Object.assign(new EventEmitter(),{pid:47001,exitCode:null,signalCode:null,stdin:new PassThrough()})
  let queries=0,finished=false
  const contract=createContract({adapter:{processInfo(){
    queries++
    throw Error('fixture identity query failed')
  }}})
  const win=windowsSelector()(true,{...contract,spawnClient:()=>child})
  const prior=platform.trackChild,children=new Set()
  t.mock.method(platform,'spawnClient',win.spawnClient)
  t.mock.method(platform,'terminate',async proc=>{
    await new Promise(resolve=>setImmediate(resolve))
    try{return await win.terminate(proc,'SIGTERM',true)}finally{finished=true}
  })
  platform.trackChild=win.trackChild
  t.after(()=>{if(prior)platform.trackChild=prior;else delete platform.trackChild})
  // Match the worker's registration order, including its second trackChild.
  function onChild(proc){
    children.add(proc)
    win.trackChild(proc)
    proc.once('close',()=>children.delete(proc))
  }
  const call=connect.call({kind:'cli',exe:'fixture.exe',args:[]},{cwd:os.tmpdir(),onChild,
    messages:[{role:'user',content:'must not be written'}],signal:AbortSignal.timeout(2000)})
  await assert.rejects(call,{code:'STOP_FAILED',reason:'PROCESS_UNVERIFIED'})
  assert.equal(finished,true)
  assert.equal(child.stdin.writableEnded,true)
  assert.equal(child.stdin.readableLength,0)
  assert.equal(queries,1)
  assert.ok(children.has(child))
  await assert.rejects(win.terminate(child,'SIGKILL'),{code:'PROCESS_UNVERIFIED'})
  child.emit('close')
  assert.equal(children.size,0)
})

test('simulated Windows client receives unmodified argv, isolated environment and identity tracking before the callback',async t=>{
  const calls=[],exe=String.raw`C:\中文 空格\cli.exe`,cwd=String.raw`C:\目录\项目`,args=['&','two words','中文','']
  const orig=platform.trackChild
  const expected={pid:98765,exitCode:null,signalCode:null}
  t.mock.method(platform,'spawnClient',(file,argv,options)=>{
    assert.equal(file,exe)
    assert.deepEqual(argv,args)
    assert.equal(options.cwd,cwd)
    assert.equal(options.shell,false)
    assert.equal(options.stdio,'pipe')
    assert.equal(options.windowsHide,true)
    assert.equal(options.env.CODEX_HOME,cwd)
    assert.equal(options.env.PATH,process.env.PATH)
    calls.push('spawn')
    return expected
  })
  try{
    platform.trackChild=child=>{assert.equal(child,expected);calls.push('track')}
    assert.equal(await clients.startClient(exe,args,{cwd,home:cwd,onChild:()=>calls.push('observer')}),expected)
    assert.deepEqual(calls,['spawn','track','observer'])
  }finally{
    if(orig)platform.trackChild=orig
    else delete platform.trackChild
  }
})

test('a conflicting Codex access selection never starts the native peer',darwin,async t=>{
  const {run,log}=area(t)
  await assert.rejects(run('codex',{access:'native',nativeOptions:{access:'full',prompt:'不得发送'}}),/权限参数不一致/)
  assert.ok(!fs.existsSync(log))
})

test('registration failure closes the input and awaits confirmed cleanup before reporting',darwin,async t=>{
  const {run,log}=area(t)
  const observed=[],terminate=platform.terminate,prior=platform.trackChild
  let child,registered,closed=false
  t.mock.method(platform,'terminate',(proc,signal,group)=>{
    observed.push({signal,group})
    return terminate(proc,signal,group)
  })
  try{
    platform.trackChild=proc=>{child=proc;throw Error('missing identity')}
    await assert.rejects(run('cli',{onChild:proc=>{
      registered=proc
      proc.once('close',()=>{closed=true})
    }}),{code:'CLIENT_TRACK_FAILED'})
    assert.equal(registered,child)
    assert.equal(closed,true)
    assert.equal(child.stdin.writableEnded,true)
    assert.equal(observed[0].signal,'SIGTERM')
    assert.equal(observed[0].group,true)
    assert.ok(!fs.existsSync(log))
  }finally{
    if(prior)platform.trackChild=prior
    else delete platform.trackChild
  }
})
