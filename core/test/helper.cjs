'use strict'
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {randomUUID}=require('node:crypto')
const forbidden=()=>{throw Error('offline tests forbid external connections and child processes')}
global.fetch=forbidden
require('node:net').Socket.prototype.connect=forbidden
for(const op of ['spawn','spawnSync','exec','execSync','execFile','execFileSync','fork'])require('node:child_process')[op]=forbidden
const {Store}=require('../src/store')
const {Host}=require('../src/v2/host')
const {board}=require('../src/v2/common')
const fixture=name=>JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures',name+'.json')))
const gate=()=>Promise.withResolvers()
const delay=ms=>new Promise(r=>setTimeout(r,ms))
const job=(key,to='丁样本',dependsOn=[],mode='work')=>({key,to,dependsOn,mode,task:'实现 '+key})
function standard({s,t},jobs=[job('B')]){
  if(s.kind==='resolve'&&t.designPending&&t.hold?.kind!=='change'){
    const decision='批准当前设计定稿'
    return {text:decision,meta:{decision,reason:'已核对当前提案、验收和依赖'}}
  }
  const meta={brief:{acceptance:['可复验'],domains:['样例']},plan:{jobs},review:{verdict:'pass',submissionId:t.activeSubmissionId},
    delivery:{action:'submit',artifactSha256:'a'.repeat(64)},resolve:{decision:'采用乙方案',reason:'范围更小'}}[s.kind]||{}
  return {text:'合成答复 '+(s.key||s.kind),meta}
}
function temp(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'skylore-spec-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  return dir
}
function create(t,run=standard,options={},setup=()=>{}){
  const sessions=[]
  t.after(()=>sessions.forEach(h=>h.close()))
  const dir=temp(t),seed=fixture('start-v1')
  setup(seed)
  fs.writeFileSync(path.join(dir,'team-v1.json'),JSON.stringify(seed))
  const store=new Store(dir)
  const pid=seed.projects[0].id
  const calls=[],errors=[]
  function open(viewId='V'){
    const view={viewId,workspace:'W',projectId:pid,valid:()=>true}
    const host=new Host(new Store(dir),{profiles:d=>d.connections,trusted:()=>true,accountScope:async()=> 'fixture-scope',changed(){},error:e=>errors.push(e),confirm:async()=>true,
      execute:async(j,api)=>{// Local fixture entry is an explicit execution signal, independent of transport dispatch.
        api.dispatch('fixture-scope');api.activity();calls.push(j.s.key||j.s.kind);return run===standard?standard(j):run(j,api)},...options})
    sessions.push(host)
    const snap=()=>host.project(pid,view)
    const m=snap().members.find(m=>m.id===snap().managerId)
    const target={memberId:m.id,bindingRev:m.bindingRev}
    const send=(op,payload={},commandId=randomUUID())=>host.request({v:2,type:'command',projectId:pid,viewId,commandId,op,payload},view)
    const submit=(text,intent='new_task',extras={},cid)=>send('inbox.submit',{...target,text,intent,...(intent==='new_task'?{startIntent:'explicit_action'}:{}),...extras},cid)
    return {host,view,snap,target,send,submit}
  }
  const first=open()
  async function until(predicate){
    for(let i=0;i<600;i++){
      const s=first.snap()
      if(predicate(s))return s
      await delay(6)
    }
    assert.fail(JSON.stringify({calls,errors:errors.map(e=>e.stack),states:first.snap().steps.map(s=>[s.kind,s.state,s.blockers])}))
  }
  const idle=async()=>{await delay(0);return until(()=>sessions.every(h=>!h.scheduler.active.size&&!h.scheduler.busy))}
  return {dir,pid,store,open,calls,errors,until,idle,ctx:()=>board(store.load(),pid),...first}
}
function ctl(s){
  return {stepId:s.stepId,expected:{stepRev:s.stepRev,planRev:s.planRev,bindingRev:s.bindingRev,attemptId:s.activeAttemptId,proofRev:s.proofRev}}
}
module.exports={assert,fs,path,Store,fixture,temp,gate,delay,job,standard,create,ctl}

// Explicitly synthetic inputs for offline scheduler tests only.
function fakeBinding(db,p){
  db.connections[0].kind='codex'
  db.connections[0].exe=process.execPath
  for(const m of p.members){
    m.access='full'
    p.rooms.find(r=>r.id===m.boundRoomId).codexThread={id:'fixture-'+m.id,cwd:p.root}
  }
}
function fakeEnd(threadId,turnId){
  const {source,cliVersion}=require('../src/turn-context')
  const {digest}=require('../src/v2/common')
  return {kind:'end',threadId,turnId,completed:true,evidence:{threadId,turnId,source,cliVersion,
    startHash:digest(['synthetic-start',turnId]),contextHash:digest(['synthetic-context',turnId]),
    profile:'disabled',approval:'never'}}
}
Object.assign(module.exports,{fakeBinding,fakeEnd})
