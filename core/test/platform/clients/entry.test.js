'use strict'
const {test}=require('node:test'),assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const run=require('node:util').promisify(require('node:child_process').execFile)
const core=path.resolve(__dirname,'../../..')
const {connectionDetails,profiles}=require('../../../src/l0/host-connection')
const {builtins}=require('../../../src/connect')
const {clientBackend}=require('../../../src/platform/common/clients')
const darwin={skip:process.platform!=='darwin'}

function area(t){
  const dir=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'skylore-os05-')))
  const user=path.join(dir,'临时 用户'),home=path.join(dir,'独立 实例'),root=path.join(dir,'项目 空格')
  fs.mkdirSync(root,{mode:0o700})
  fs.mkdirSync(path.join(user,'.claude'),{recursive:true,mode:0o700})
  const env={HOME:user,SKYLORE_HOME:home,CODEX_HOME:path.join(user,'本地 Codex'),TMPDIR:dir,
    PATH:[path.dirname(process.execPath),'/usr/bin','/bin'].join(':')}
  const install=()=>run(path.join(core,'tools/l0/install-entry.sh'),[],{cwd:root,env})
  const installed=path.join(user,'.local/bin/skylore-team'),wrapper=path.resolve(core,'../skylore')
  async function call(exe,...args){
    const argv=['--home',home,'--fixture','--headless',...args]
    let stdout
    try{({stdout}=await run(exe,argv,{cwd:root,env,timeout:45000}))}
    catch(e){if(!e.stdout)throw e;stdout=e.stdout}
    const reply=JSON.parse(stdout)
    if(!reply.ok)throw Object.assign(Error(reply.error),{code:reply.error})
    return reply.data
  }
  t.after(async()=>{
    if(fs.existsSync(path.join(home,'runtime.json')))assert.ok((await call(wrapper,'quit')).released)
    fs.rmSync(dir,{recursive:true,force:true})
  })
  return {dir,user,env,home,root,install,installed,wrapper,call}
}

test('macOS links and repository wrapper share one isolated fixture, plain connections stays compatible',darwin,async t=>{
  const {user,env,home,root,install,installed,wrapper,call}=area(t)
  const old=path.join(user,'.local/bin/skylore')
  fs.mkdirSync(path.dirname(old),{recursive:true})
  fs.writeFileSync(old,'原有入口')
  await install()
  await install()
  assert.equal(fs.readFileSync(old,'utf8'),'原有入口')
  assert.equal(fs.readlinkSync(installed),path.join(core,'l0/cli.mjs'))
  for(const base of [env.CODEX_HOME,path.join(user,'.claude')])
    assert.equal(fs.readlinkSync(path.join(base,'skills/skylore')),path.join(core,'skills/skylore'))
  const expected=profiles(true).map(({id,name})=>({id,name}))
  assert.deepEqual(await call(installed,'connections'),expected)
  assert.deepEqual(await call(wrapper,'connections'),expected)
  const report=await call(installed,'connections','--details')
  assert.ok(report.every(x=>x.source==='fixture'&&!x.discovered&&x.call==='fixture_only'))
  await assert.rejects(call(wrapper,'connections','--details','p','t'),{code:'OFFLINE'})
  await assert.rejects(call(wrapper,'connections','--details','p'),{code:'INVALID_INPUT'})
  assert.ok(!fs.existsSync(home))
  const opened=await call(installed,'open',root),pid=opened.projectId
  const before=await call(wrapper,'status')
  assert.equal(before.projects[0].projectId,pid)
  assert.ok(!before.dock&&before.fixture)
  const {taskId}=await call(wrapper,'--id','os05-test','ask',pid,'隔离确认')
  const result=await call(installed,'wait',pid,taskId)
  assert.equal(result.phase,'answered')
  const details=await call(wrapper,'connections','--details',pid,taskId)
  assert.equal(details.find(x=>x.id==='fixture').call,'fixture_succeeded')
  assert.equal(details.find(x=>x.id==='fixtureB').call,'fixture_only')
  assert.ok(details.every(x=>x.login==='not_applicable'&&!x.discovered))
  assert.deepEqual((await call(installed,'read',pid,taskId)).attempts,result.attempts)
  const after=await call(wrapper,'status')
  assert.equal(after.instanceId,before.instanceId)
  assert.equal(after.projects[0].tasks.length,1)
  assert.ok((await call(installed,'quit')).released)
  assert.equal((await call(wrapper,'status')).state,'offline')
})

test('macOS installer refuses a different existing team entry',darwin,async t=>{
  const {install,installed}=area(t)
  fs.mkdirSync(path.dirname(installed),{recursive:true})
  fs.writeFileSync(installed,'先前安装')
  await assert.rejects(install(),e=>e.code===1&&e.stderr.includes('已有入口'))
  assert.equal(fs.readFileSync(installed,'utf8'),'先前安装')
})

test('client module requires all three methods and discovery retains provider IDs',()=>{
  const methods={findCLI:name=>name==='kimi'?'absolute-kimi':'',executable:()=>true,spawnClient:()=>{}}
  assert.equal(clientBackend(methods),methods)
  for(const name of Object.keys(methods))
    assert.throws(()=>clientBackend({...methods,[name]:null}),{code:'CLIENTS_UNAVAILABLE'})
  const seen=[]
  const items=builtins(name=>{seen.push(name);return methods.findCLI(name)})
  assert.deepEqual(seen,['codex','claude','dsh','kimi'])
  assert.deepEqual(items.map(x=>x.id),['codex','claude','dsh','kimi-local','echo'])
  assert.equal(items[3].exe,'absolute-kimi')
})

test('configuration metadata alone cannot attest login or successful calls and paths are never returned',async()=>{
  const list=builtins(name=>name==='dsh'?'':'/private-client/'+name).filter(x=>x.kind!=='echo')
  const report=await connectionDetails(list,{catalog:()=>({configured:'sample-model',file:'private-cache'})})
  assert.deepEqual(report[0],{id:'codex',name:'Codex CLI',source:'local',discovered:true,
    configuration:'model_configured',login:'unknown',call:'unverified'})
  assert.equal(report[1].configuration,'unknown')
  assert.equal(report[2].discovered,false)
  assert.ok(report.every(x=>x.login==='unknown'&&x.call==='unverified'))
  assert.doesNotMatch(JSON.stringify(report),/private-client|private-cache|sample-model/)
})

test('only dispatched and acknowledged success on the exact member, session and route counts',async()=>{
  const list=[{id:'claude',kind:'claude',name:'Claude Code',exe:'/sample'}]
  const good={memberId:'m',sessionId:'s',routeRev:3,status:'succeeded',deliveryState:'acknowledged',
    dispatchAt:'2026-01-01T00:00:00Z',finishedAt:'2026-01-01T00:00:01Z'}
  const session={sessionId:'s',current:true,providerId:'claude'}
  const row={memberId:'m',currentSessionId:'s',routeRev:3,sessions:[session]}
  async function outcome(attempt={},binding={}){
    const result=await connectionDetails(list,{task:{attempts:[{...good,...attempt}]},sessions:()=>({...row,...binding})})
    return result[0].call
  }
  assert.equal(await outcome(),'succeeded_for_task')
  for(const delta of [{status:'unknown'},{status:'failed'},{deliveryState:'sent'},{dispatchAt:null},{finishedAt:null},
    {routeRev:2},{memberId:'other'},{sessionId:'other'}])assert.equal(await outcome(delta),'unverified')
  for(const delta of [{currentSessionId:'other'},{sessions:[session,session]},{sessions:[{...session,current:false}]},
    {sessions:[{...session,providerId:'codex'}]}])assert.equal(await outcome({},delta),'unverified')
})

test('a conflicting final skill is detected before installing even the first command',darwin,async t=>{
  const {user,env,install,installed}=area(t)
  const conflict=path.join(user,'.claude/skills/skylore')
  fs.mkdirSync(path.dirname(conflict),{recursive:true})
  fs.symlinkSync('other-skill',conflict)
  await assert.rejects(install(),e=>e.code===1&&e.stderr.includes('已有入口'))
  assert.equal(fs.readlinkSync(conflict),'other-skill')
  for(const name of [installed,path.join(env.CODEX_HOME,'skills/skylore')])
    assert.equal(fs.lstatSync(name,{throwIfNoEntry:false}),undefined)
})

test('fixture discovery never requires a native client or catalog',async t=>{
  const platform=require('../../../src/platform')
  if(platform.findCLI)t.mock.method(platform,'findCLI',()=>assert.fail('native discovery in fixture'))
  const report=await connectionDetails(profiles(true),{catalog:()=>assert.fail('catalog in fixture')})
  assert.equal(report.length,2)
  for(const item of report){
    assert.equal(item.call,'fixture_only')
    assert.equal(item.source,'fixture')
    assert.equal(item.discovered,false)
  }
})
