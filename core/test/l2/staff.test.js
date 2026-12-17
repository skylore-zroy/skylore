'use strict'

const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),os=require('node:os'),path=require('node:path')
const {Store}=require('../../src/store')
const {board}=require('../../src/v2/common')
const {projectRoles}=require('../../src/core')
const staff=require('../../src/l2/staff')
const mail=require('../../src/l2/mail')

function setup(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'skylore-l2-staff-'))
  t.after(()=>fs.rmSync(dir,{force:true,recursive:true}))
  const p=structuredClone(require('../fixtures/start-v1.json').projects[0])
  const [lead,delivery,review,engineer]=p.members.map(m=>m.id)
  const a=new Store(dir)
  a.change(db=>{
    for (const pid of ['p','other']) {
      db.projects.push({...structuredClone(p),id:pid})
      const {b}=board(db,pid)
      for (const taskId of ['T04','T07']) {
        b.tasks.push({taskId,l2:true,phase:'executing',title:taskId,planRev:1,roles:projectRoles(p),
          acceptance:[],decisions:[],submissions:[]})
        b.steps.push({taskId,stepId:taskId+'-work',ownerId:engineer,kind:'work',state:'running',stepRev:1})
      }
    }
  })
  const b=new Store(dir)
  const input={name:'数据核验员',role:'校验新增列名',reason:'需要在交付前核实旧客户端兼容性。',from:delivery,
    providerId:'test-id',model:'fixture-model'}
  const run=(fn,now,{pid='p',tid='T04'}={})=>db=>{
    const ctx={...board(db,pid,false),now}
    return fn(ctx,ctx.b.tasks.find(row=>row.taskId===tid))
  }
  const read=(fn,now,scope)=>run(fn,now,scope)(new Store(dir).load())
  const propose=(changes={},now=0,scope,prompt)=>a.change(run((ctx,task)=>
    staff.propose(ctx,task,{...input,...changes},prompt),now,scope))
  const ask=(changes,now=0)=>propose(changes,now,undefined,{askedAt:now})
  const decide=(id,approve,actor,now,scope)=>b.change(run((ctx,task)=>staff.decide(ctx,task,{id,approve},actor),now,scope))
  return {a,b,lead,delivery,review,engineer,input,read,propose,ask,decide,write:fn=>a.change(run(fn,0))}
}

test('增员先询问用户，满 10 分钟仍待明确决定，唯当前 Project 可以接手授权',t=>{
  const {a,read,input,lead,delivery,review,engineer,propose,ask,decide}=setup(t)
  const before=read(ctx=>ctx)
  const request=ask()
  assert.equal(request.status,'pending')
  assert.equal(request.createdAt,0)
  assert.equal(request.dueAt,600000)
  const rev=a.load().revision
  assert.deepEqual(propose({},599999),request)
  assert.throws(()=>decide(request.id,true,lead,599999),{code:'USER_RESPONSE_PENDING'})
  assert.throws(()=>decide(request.id,false,lead,599999),{code:'USER_RESPONSE_PENDING'})
  for (const actor of [delivery,review,engineer,'absent',undefined])
    assert.throws(()=>decide(request.id,true,actor,600000),{code:'NOT_AUTHORIZED'})
  assert.deepEqual(read(staff.pending,600001),[request])
  assert.match(read(mail.notes)[0].text,/是否同意新增.*10 分钟/)
  assert.equal(a.load().revision,rev)
  const accepted=decide(request.id,true,lead,600000)
  assert.equal(accepted.status,'approved')
  const grant=accepted.authorization
  assert.ok(grant.id)
  assert.deepEqual(grant,{id:grant.id,action:'add_member',projectId:'p',taskId:'T04',planRev:1,
    requestId:request.id,name:input.name,role:input.role,providerId:input.providerId,
    model:input.model,by:lead,at:600000})
  assert.deepEqual(read(staff.pending),[])
  assert.deepEqual(read(mail.notes).map(n=>n.operation),['staff_requested','staff_approved'])
  assert.deepEqual(read(mail.history),[])
  const after=read(ctx=>ctx)
  assert.deepEqual(after.p,before.p)
  for (const key of ['tasks','steps','messages','attempts']) assert.deepEqual(after.b[key],before.b[key])
  assert.deepEqual(after.db.connections,before.db.connections)
})

test('用户拒绝后不能由 Project 覆盖，不重复询问，不因重启或到期自动批准',t=>{
  const {a,propose,ask,read,decide,lead}=setup(t)
  const request=ask()
  assert.throws(()=>decide(request.id,'yes','user',1),{code:'INVALID_INPUT'})
  const refused=decide(request.id,false,'user',2)
  assert.equal(refused.status,'rejected')
  assert.equal(refused.authorization,undefined)
  const rev=a.load().revision
  assert.deepEqual(decide(request.id,false,'user',30),refused)
  assert.deepEqual(propose({},100),refused)
  for (const actor of [lead,'user'])
    assert.throws(()=>decide(request.id,true,actor,600010),{code:'STAFF_DECIDED'})
  assert.deepEqual(read(staff.history),[refused])
  assert.deepEqual(read(staff.pending),[])
  assert.equal(a.load().revision,rev)
})

test('用户到期前后均可明确答复，两端竞争只保留一个决定和一份新增授权',t=>{
  const {a,b,ask,read,decide,lead}=setup(t)
  for (const [name,when] of [['甲候选',5],['乙候选',600010]]) {
    const request=ask({name,model:undefined,providerId:undefined})
    const accepted=decide(request.id,true,'user',when)
    const rev=b.load().revision
    assert.equal(accepted.authorization.by,'user')
    assert.equal(accepted.authorization.name,name)
    assert.deepEqual(decide(request.id,true,'user',when+1),accepted)
    assert.throws(()=>decide(request.id,false,lead,700000),{code:'STAFF_DECIDED'})
    assert.throws(()=>decide(request.id,true,lead,700000),{code:'STAFF_DECIDED'})
    assert.equal(a.load().revision,rev)
    accepted.authorization.name='未经授权的替代人选'
    assert.equal(read(staff.history).at(-1).authorization.name,name)
  }
})

test('绑定项目、任务和方案版本，拒绝过期、被占用姓名或更换负责人后的旧授权',t=>{
  const {read,propose,ask,decide,write,lead,review}=setup(t)
  const request=ask()
  for (const scope of [{pid:'other'},{tid:'T07'}]) {
    assert.deepEqual(read(staff.history,50,scope),[])
    assert.throws(()=>decide(request.id,true,'user',10,scope),{code:'NOT_FOUND'})
  }
  assert.throws(()=>propose({role:'变更职责'}),{code:'STAFF_NAME_CONFLICT'})
  assert.throws(()=>propose({},10,{tid:'T07'}),{code:'STAFF_NAME_CONFLICT'})
  assert.throws(()=>propose({name:'甲样本'}),{code:'STAFF_NAME_CONFLICT'})
  assert.throws(()=>propose({from:'missing'}),{code:'NOT_FOUND'})
  for (const name of ['@all','所有人','bad\nname','a'.repeat(25)])
    assert.throws(()=>propose({name}),{code:'INVALID_INPUT'})
  write((ctx,task)=>{task.planRev++})
  assert.equal(read(staff.history)[0].status,'expired')
  assert.deepEqual(read(staff.pending),[])
  assert.throws(()=>decide(request.id,true,'user',200),{code:'STALE_STAFF_REQUEST'})
  const fresh=ask({},500)
  assert.notEqual(fresh.id,request.id)
  assert.equal(fresh.dueAt,600500)
  write(({p})=>{p.members[3].name=fresh.name})
  assert.throws(()=>decide(fresh.id,true,'user',600),{code:'STALE_STAFF_REQUEST'})
  const other=propose({name:'另一个候选人'},700)
  write(({p})=>{p.leaderId=review})
  for (const actor of [lead,review])
    assert.throws(()=>decide(other.id,true,actor,700000),{code:'NOT_AUTHORIZED'})
  assert.deepEqual(read(staff.pending),[])
})

test('从 Project 对话提示起算十分钟，模型自填时间和此前排队均不能缩短等待',t=>{
  const {a,propose,read,decide,write,lead,engineer}=setup(t)
  const draft=propose({decisionId:'fake',askedAt:0,dueAt:1,approve:true},100)
  assert.equal(draft.askedAt,undefined)
  assert.equal(draft.dueAt,undefined)
  assert.equal(draft.decisionId,undefined)
  assert.equal(draft.status,'pending')
  assert.deepEqual(read(mail.notes),[])
  assert.throws(()=>decide(draft.id,true,lead,900000),{code:'USER_RESPONSE_PENDING'})

  const sent={decisionId:'project-request',askedAt:1000000}
  write((ctx,task)=>{
    mail.note({...ctx,now:sent.askedAt},task,{id:sent.decisionId,operation:'decision',
      text:'Project 请用户确认是否新增数据核验员。'})
    task.transfers=[{id:'switch',status:'pending',from:engineer}]
  })
  const request=propose({},1010000,undefined,sent)
  assert.equal(request.id,draft.id)
  assert.equal(request.createdAt,100)
  assert.equal(request.decisionId,sent.decisionId)
  assert.equal(request.askedAt,sent.askedAt)
  assert.equal(request.dueAt,1600000)
  const rev=a.load().revision
  assert.deepEqual(propose({},1100000,undefined,sent),request)
  assert.deepEqual(propose({},1100010),request)
  assert.deepEqual(read(mail.notes).map(n=>n.id),[sent.decisionId])
  assert.throws(()=>decide(request.id,true,lead,1599999),{code:'USER_RESPONSE_PENDING'})
  assert.deepEqual(read(staff.pending,1600000),[request])
  assert.equal(a.load().revision,rev)
  const approved=decide(request.id,true,lead,1600000)
  assert.equal(approved.authorization.action,'add_member')
  assert.equal(approved.authorization.decisionId,sent.decisionId)
  assert.deepEqual(read((ctx,task)=>task.transfers),[{id:'switch',status:'pending',from:engineer}])
  assert.equal(read(({b})=>b.steps[0].ownerId),engineer)
})

test('裁决提示与申请一一对应，拒绝回拨、未来时间、重复绑定和改写用户的答复',t=>{
  const {propose,decide,read,lead}=setup(t)
  const sent={decisionId:'project-question',askedAt:200}
  const draft=propose({},100)
  for(const askedAt of [99,301,-1,NaN,undefined])
    assert.throws(()=>propose({},300,undefined,{...sent,askedAt}),{code:'INVALID_TIME'})
  assert.deepEqual(read(staff.pending),[draft])
  const request=propose({},300,undefined,sent)
  assert.throws(()=>propose({},400,undefined,{...sent,askedAt:250}),{code:'STALE_STAFF_REQUEST'})
  assert.throws(()=>propose({name:'另一候选人'},400,undefined,sent),{code:'DECISION_ID_REUSE'})
  assert.equal(decide(request.id,false,'user',600199).status,'rejected')
  assert.throws(()=>decide(request.id,true,lead,600200),{code:'STAFF_DECIDED'})
  assert.deepEqual(read(staff.pending),[])
  assert.equal(read(staff.history).length,1)
})
