'use strict'
const test=require('node:test')
const {assert,fs,path,temp,create,standard}=require('../../helper.cjs')
const {Supervisor}=require('../../../src/l0/supervisor')
const {accessPolicy}=require('../../../src/l0/host-connection')
const {executionOptions,needsApproval}=require('../../../src/native')
const {binding}=require('../../../src/v2/common')
const {blockers}=require('../../../src/v2/scheduler')
const {MAX_CONCURRENT}=require('../../../src/v2/resources')
const {writeJSON}=require('../../../src/l0/local')
const {inputs}=require('../../../src/v2/adapter')

test('L0 global reservations allow 16 independent operations and keep conflict checks',t=>{
  const s=new Supervisor({home:temp(t),instanceId:'test'})
  let reply
  s.send=(_,msg)=>{reply=msg}
  const reserve=(id,...keys)=>{
    s.reserve({projectId:'p'+(id%2)},{},{id:String(id),keys})
    return reply.ok
  }
  assert.equal(MAX_CONCURRENT,16)
  assert.ok(reserve(0,'member:zero','thread:zero','file:/p/src','environment:e'))
  for(const key of ['member:zero','thread:zero','file:/p/src/core','environment:e'])
    assert.equal(reserve(50,key),false)
  for(let i=1;i<16;i++)assert.ok(reserve(i,'member:'+i))
  assert.equal(reserve(16,'member:16'),false)
  assert.ok(reserve(3,'member:3','thread:3'))
  s.release({projectId:'p1'},x=>x.id==='3')
  assert.ok(reserve(16,'member:16'))
})

test('project scheduler has capacity at 15, blocks at 16, still locks each session',()=>{
  const m={id:'worker',boundRoomId:'room',provider:'codex',name:'worker'}
  const p={id:'p',members:[{id:'lead'},m],leaderId:'lead',rooms:[{id:'room',privateTo:m.id}]}
  const b={projectId:'p',steps:[]}
  const s={ownerId:m.id,bindingRev:binding(p,m),kind:'work',resources:{writes:[],environments:[]}}
  const reasons=()=>blockers({p,b,db:{projects:[p],boards:[b],legacyLeases:[]}},s,[{id:'codex',kind:'codex'}]).map(x=>x.code)
  for(let i=0;i<15;i++)b.steps.push({state:'running',keys:['member:'+i]})
  assert.deepEqual(reasons(),[])
  b.steps[0].keys.push('binding:room')
  assert.deepEqual(reasons(),['binding_busy'])
  b.steps[0].keys.pop()
  b.steps.push({state:'starting',keys:['member:15']})
  assert.deepEqual(reasons(),['capacity'])
})

test('only private local settings enable Full Access for supported agents, never explicit overrides',t=>{
  const home=temp(t),file=path.join(home,'execution.json')
  const native=accessPolicy({home})
  const codex={provider:'codex'},profile={kind:'codex'}
  assert.equal(native({defaultAccess:'full'},codex,profile),'native')
  writeJSON(file,{defaultAccess:'full'})
  const policy=accessPolicy({home})
  for(const kind of ['codex','claude','dsh','kimiLocal','acp'])assert.equal(policy({},{provider:kind},{kind}),'full')
  for(const access of ['native','onRequest','autoReview','readOnly'])assert.equal(policy({},{...codex,access},profile),access)
  assert.equal(policy({codexAccess:'readOnly'},codex,profile),'readOnly')
  assert.equal(policy({},codex,{kind:'fixture'}),'native')
  assert.equal(accessPolicy({home,fixture:true})({},codex,profile),'native')
  const opts={access:policy({},codex,profile),approve:()=>assert.fail()}
  assert.equal(executionOptions(opts).approvalPolicy,'never')
  assert.equal(executionOptions(opts,true).sandboxPolicy.type,'dangerFullAccess')
  assert.equal(needsApproval(opts),false)
  fs.chmodSync(file,0o644)
  assert.throws(()=>accessPolicy({home}),{code:'UNSAFE_RUNTIME_FILE'})
})

test('effective access is captured per attempt without rewriting the original binding',async t=>{
  const packets=[]
  const h=create(t,j=>{
    assert.equal(j.materials.required.permissions,'full')
    packets.push([j.s.access,j.a.access,inputs(j)[0].content])
    return standard(j)
  },{executionAccess:()=> 'full'})
  await h.submit('检查执行权限')
  await h.idle()
  assert.deepEqual(h.errors,[])
  assert.ok(packets.length>=2)
  for(const [original,access,prompt] of packets){
    assert.equal(original,'native')
    assert.equal(access,'full')
    assert.match(prompt,/Full Access/)
  }
  assert.ok(h.ctx().b.trace.filter(e=>e.kind==='reserved').every(e=>e.configured==='full'))
})
