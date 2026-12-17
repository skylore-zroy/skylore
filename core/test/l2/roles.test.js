'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const {board}=require('../../src/v2/common')
const {assess}=require('../../src/l2/roles')
const staff=require('../../src/l2/staff')
const mail=require('../../src/l2/mail')

function team(){
  return {id:'project',leaderId:'p',plannerId:'d',reviewerId:'r',members:[
    {id:'p',name:'小林',role:'确认目标'},
    {id:'d',name:'小周',role:'安排计划'},
    {id:'r',name:'小王',role:'核对交付物'},
    {id:'a',name:'阿明',role:'Senior Back-end API Developer'},
    {id:'b',name:'晓晴',role:'前端组件开发工程师，不负责后端'},
    {id:'c',name:'小杰',role:'软件研发工程师'}
  ]}
}
test('按实际职责匹配中英文范围，通用岗位词、排除说明及姓名不产生重合',()=>{
  const p=team(),copy=structuredClone(p)
  const result=assess(p,{name:'小李',role:'后端接口工程师'})
  assert.deepEqual(result.overlaps,[{name:'阿明',memberId:'a',areas:['后端','接口']}])
  assert.match(result.summary,/阿明.*后端.*接口/)
  assert.match(result.handoff,/交接.*验收/)
  assert.deepEqual(result.gaps,[])
  const front=assess(p,{name:'新成员',role:'Frontend components, excluding APIs'})
  assert.deepEqual(front.overlaps,[{name:'晓晴',memberId:'b',areas:['前端','组件']}])
  for(const role of ['研发工程师','Senior software engineer','软件开发工程师'])
    assert.deepEqual(assess(p,{name:'后端工程师',role}).overlaps,[])
  assert.deepEqual(p,copy)
})

test('按岗位绑定识别审核交集，仅提示未明确的核心岗位或任务声明的领域',()=>{
  const p=team()
  const review=assess(p,{role:'Code reviewer'})
  assert.deepEqual(review.overlaps,[{name:'小王',memberId:'r',areas:['审核']}])
  assert.match(review.handoff,/独立审核/)
  delete p.plannerId
  const t={domains:['前端','后端','测试','测试'],goal:'也许需要写文档，以后再决定。'}
  const result=assess(p,{role:'QA engineer'},t)
  assert.deepEqual(result.gaps,['Delivery 负责人待确认','「测试」分工待确认，拟增职责可覆盖'])
  assert.ok(!JSON.stringify(result).includes('文档'))
})

test('只用最新方案的明确指派，跳过含凭据的字段，不读取个人记忆或工具授权',()=>{
  const p=team()
  for(const field of ['memory','rules','access'])
    Object.defineProperty(p.members[0],field,{get(){throw Error('禁止读取')}})
  const t={planRev:2,domains:['数据库','password: fixture-only'],planHistory:[
    {planRev:1,stepRequirements:[{ownerId:'a',assignment:'数据库部署'}]},
    {planRev:2,stepRequirements:[{ownerId:'c',assignment:'数据库迁移'}]}]}
  const summary=assess(p,{name:'新增',role:'Database engineer'},t)
  assert.deepEqual(summary.overlaps.map(x=>x.memberId),['c'])
  assert.deepEqual(summary.gaps,[])
  assert.ok(!JSON.stringify(summary).includes('fixture-only'))
  t.planRev++
  assert.deepEqual(assess(p,{role:'数据库'},t).overlaps,[])
})

test('首次增员记录检查快照，重复申请复用快照，不重置计时或增加审批步骤',()=>{
  const p=team(),ctx=board({projects:[p],boards:[]},p.id)
  const task={taskId:'T04',phase:'executing',planRev:1,domains:['后端','前端','部署']}
  ctx.b.tasks.push(task)
  ctx.now=0
  const x={from:'d',name:'测试候选',role:'后端接口开发',reason:'需要增加联调人手。',assessment:{summary:'伪造'}}
  const proposed=staff.propose(ctx,task,x)
  assert.deepEqual(proposed.assessment,assess(p,x,task))
  assert.ok(proposed.assessment.summary.length<=180)
  assert.equal(proposed.dueAt,undefined)
  p.members[3].role='文档维护'
  ctx.now=500
  const asked=staff.propose(ctx,task,x,{askedAt:500})
  assert.deepEqual(asked.assessment,proposed.assessment)
  assert.ok(mail.notes(ctx,task)[0].text.includes(asked.assessment.summary))
  assert.deepEqual(staff.propose(ctx,task,x),asked)
  assert.equal(asked.dueAt,600500)
  const decision={id:asked.id,approve:true}
  ctx.now=600499
  assert.throws(()=>staff.decide(ctx,task,decision,p.leaderId),{code:'USER_RESPONSE_PENDING'})
  ctx.now++
  assert.equal(staff.decide(ctx,task,decision,p.leaderId).authorization.action,'add_member')
  assert.deepEqual(ctx.b.steps,[])
  assert.equal(p.members.length,6)
  assert.equal(staff.history(ctx,task).length,1)
})
