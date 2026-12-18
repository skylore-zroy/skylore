'use strict'
const {test,assert,project,state,id}=require('../l0/state/suite.cjs')
const {create,standard,job}=require('../helper.cjs')
const {inputs}=require('../../src/v2/adapter')
const k=require('../../src/l2/knowledge')
const req=(env,payload,op='l2.remember')=>k.request({...env.args,store:env.store,op,commandId:id(),
  payload:{member:env.memberId,...payload}})
const remember=(env,topic,text,kind='fact')=>req(env,{topic,text,kind})
test('archive still searchable, bounded retrieval, no cross-member or implicit fresh handoff',t=>{
  const env=project(t,{l2:true})
  const first=remember(env,'标定基线','机械臂空载标定标准为示例 A','decision')
  for(let i=0;i<14;i++)remember(env,'参数组 '+i,'驱动参数记录 '+i)
  const {b}=env.read(),rows=k.members(b,env.memberId)
  assert.equal(rows.filter(n=>n.status==='current').length,12)
  assert.equal(rows.find(n=>n.id===first.id).status,'archive')
  assert.ok(k.recall(b,env.memberId,'标定基线').some(n=>n.text.includes('示例 A')))
  assert.ok(!k.recall(b,env.memberId,'无关任务').some(n=>n.id===first.id))
  const notes=k.recall(b,env.memberId,'驱动参数')
  assert.ok(notes.length<=3&&JSON.stringify(notes).length<=1802)
  assert.ok(!env.list(env.read().p.members[1].id).references.some(r=>r.entryId===first.id))
  const ref=env.list().references.find(r=>r.entryId===first.id)
  env.change({action:'create',contextMode:'fresh'})
  function selected(){const {p,b}=env.read();return state.notes(p,b,p.members[0])}
  assert.deepEqual(selected(),[])
  env.change({action:'create',contextMode:'handoff',references:[{entryId:ref.entryId,revision:ref.revision}]})
  assert.deepEqual(selected().map(n=>n.id),[first.id])
  req(env,{action:'retire',id:first.id,revision:ref.revision,reason:'规格过时'})
  assert.deepEqual(selected(),[])
  assert.ok(!k.recall(env.read().b,env.memberId,'标定基线').some(n=>n.text.includes('示例 A')))
})
test('dedup does not erase an incompatible conclusion; a versioned merge retains both sources',t=>{
  const env=project(t,{l2:true})
  const a=remember(env,'CAN 参数','板 A 使用 CAN 通道一')
  const b=remember(env,'CAN 接口','通道一经过现场验证')
  assert.equal(remember(env,'ＣＡＮ   参数','板 A 使用 CAN 通道一').id,a.id)
  assert.throws(()=>remember(env,'CAN 参数','板 A 使用通道二'),{code:'TOPIC_EXISTS'})
  const merge={action:'merge',inputs:[a,b].map(({id,revision})=>({id,revision})),topic:'CAN 参数',
    kind:'decision',text:'板 A 使用 CAN 通道一，已经现场验证'}
  const newEntry=req(env,merge)
  assert.equal(k.members(env.read().b,env.memberId).length,1)
  assert.equal(req(env,{history:true},'l2.recall').total,2)
  assert.throws(()=>req(env,merge),{code:'MEMORY_CHANGED'})
  assert.equal(k.members(env.read().b,env.memberId)[0].id,newEntry.id)
  assert.throws(()=>remember(env,'凭据','token=PRIVATE_DEMO'),{code:'SENSITIVE_DATA'})
})
test('same technical meaning and exact content gain a searchable alias; numeric changes stay separate',t=>{
  const env=project(t,{l2:true})
  const a=remember(env,'串口波特率','设备 A 为 115200')
  const b=remember(env,'serial port baud rate','设备 A 为 115200')
  assert.equal(b.id,a.id)
  assert.equal(req(env,{query:'serial port'},'l2.recall').entries[0].id,a.id)
  const other=remember(env,'串口波特率配置','设备 B 为 57600')
  assert.notEqual(other.id,a.id)
  assert.equal(k.members(env.read().b,env.memberId).length,2)
})
test('verified result becomes a role note; later task recalls only its own role and retires the old reference',async t=>{
  const packets=[]
  const h=create(t,j=>{
    const {s}=j
    const d=JSON.parse(inputs(j)[1].content)
    packets.push({kind:s.kind,no:j.t.displayNo,notes:d.notes})
    if(s.kind==='work'){
      if(j.t.displayNo==='T01')return {text:'软件自检通过',meta:{memory:{kind:'fact',topic:'机械臂驱动',text:'演示板使用驱动 A'},
        checkpoint:{progress:'自检通过',next:'上电联调'}}}
      if(j.t.displayNo==='T02'){
        const n=d.notes.find(n=>n.text.includes('驱动 A'))
        assert.ok(n)
        return {text:'已确认更换',meta:{memory:{action:'retire',id:n.id,revision:n.revision,reason:'更换演示板'}}}
      }
      return {text:'已验证事实：机械臂驱动｜演示板使用驱动 B'}
    }
    return standard(j,[job('机械臂驱动')])
  },{},db=>{db.projects[0].l2=true})
  for(let i=1;i<=3;i++){
    await h.submit('检查机械臂驱动 '+i)
    const end=await h.idle()
    assert.equal(end.tasks.at(-1).phase,'delivery_ready')
    assert.deepEqual(h.calls.slice(6*(i-1)),['brief','plan','机械臂驱动','review','handoff','summary'])
  }
  const {b}=h.ctx()
  const first=b.steps.find(s=>s.kind==='work')
  assert.equal(first.l2Checkpoint.next,'上电联调')
  assert.equal(b.l2Knowledge[0].source.evidenceId,first.evidenceId)
  assert.equal(b.l2Knowledge[0].status,'deprecated')
  assert.equal(b.l2Knowledge[1].text,'演示板使用驱动 B')
  assert.equal(packets.filter(p=>p.notes.some(n=>n.text.includes('演示板使用驱动 A'))).length,1)
})
test('invalid optional role notes and checkpoints never turn successful work into a retry',async t=>{
  const h=create(t,j=>{
    if(j.s.kind==='work')return {text:'完成',meta:{memory:{kind:'fact',topic:'机密',text:'password=PRIVATE'},
      checkpoint:{progress:'token=DO_NOT_STORE'}}}
    return standard(j)
  },{},db=>{db.projects[0].l2=true})
  await h.submit('完成任务')
  assert.equal((await h.idle()).tasks[0].phase,'delivery_ready')
  const {b}=h.ctx()
  assert.equal(b.l2Knowledge?.length??0,0)
  assert.equal(b.steps.find(s=>s.kind==='work').l2Checkpoint,undefined)
  assert.equal(b.events.filter(e=>e.kind==='l2.memory.skipped').length,2)
})
