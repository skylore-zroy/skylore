'use strict'
const test=require('node:test')
const {create,assert,gate,job,standard,ctl}=require('../helper.cjs')
const {inputs}=require('../../src/v2/adapter')
const flow=require('../../src/v2/flow')
const pair=[job('信箱'),job('重试','戊样本')]
const setup=db=>{db.projects[0].l2=true}
const pass=s=>({text:'核对验收及提交版本通过',meta:{submissionId:s.submissionId,verdict:'pass'}})
const reject=(s,key)=>({text:'断线重发会重复投递',meta:{submissionId:s.submissionId,verdict:'revise',affected:[key]}})
const joint={text:'只核验投递交界',meta:{action:'joint',affected:['信箱','重试'],reason:'发送成功后断线，确认不重投'}}
function scenario(t,jobs,run){
  const packets=[]
  const h=create(t,async j=>{
    const [system,user]=inputs(j),data=JSON.parse(user.content),{s}=j
    packets.push({s,system:system.content,data})
    const answer=await run?.(j,data)
    if(answer)return answer
    if(s.kind==='review')return pass(s)
    if(s.kind==='delivery'){
      const {stage,keys}=s.l2Review
      if(stage==='repair')return {text:'保留已完成投递，补验断线重试',meta:{action:'rework',affected:keys}}
      if(stage==='final')return {text:'各项无共同风险',meta:{action:'finish'}}
    }
    return standard(j,jobs)
  },{},setup)
  return {...h,packets}
}
function done(h,v){
  assert.deepEqual(h.errors,[])
  assert.equal(v.tasks.length,1)
  assert.equal(v.tasks[0].phase,'delivery_ready',JSON.stringify({calls:h.calls,
    attempts:v.attempts.filter(x=>x.reason).map(x=>x.reason),steps:v.steps.map(x=>[x.title,x.state])}))
  assert.equal(v.tasks[0].l2Final.passes.length,v.steps.filter(s=>s.kind==='work').length)
  assert.equal(v.steps.filter(x=>x.kind==='handoff').length,1)
  assert.equal(v.steps.filter(x=>x.kind==='summary').length,1)
}

test('L2 组队按模型分级，客户端名和默认值不作为分级依据',()=>{
  const {setSources}=require('../../src/v2/common')
  const {staffing}=require('../../src/l2/prompts')
  const p={}
  setSources(p,[{id:'claude',model:'deepseek-chat'},{id:'local',model:'google/Gemini-3-pro'},
    {id:'codex'},{id:'gpt',model:'auto'}])
  const list=[
    {name:'A',provider:'claude'},
    {name:'B',provider:'local'},
    {name:'C',provider:'codex',codexModel:'gpt-6.3-astra'},
    {name:'D',provider:'codex'},
    {name:'E',provider:'gpt'},
    {name:'F',provider:'local',codexModel:'kimi-k2'}
  ]
  assert.deepEqual(staffing(p,list),{'高级':['B','C'],'中级':['A','F'],'待确认':['D','E']})
})

test('L2 组队建议只给派工环节，限定本任务的成员，不额外唤醒顾问',async t=>{
  const h=scenario(t,[pair[0]])
  await h.submit('核对信箱')
  done(h,await h.idle())
  assert.deepEqual(h.calls,['brief','plan','信箱','delivery','review','handoff','summary'])
  for(const {s,system,data} of h.packets){
    assert.equal(Object.hasOwn(data,'staffing'),s.kind==='plan')
    assert.equal(system.includes('组队建议'),s.kind==='plan')
    if(s.kind==='plan'){
      assert.deepEqual(data.staffing['中级'],data.roster.map(row=>row[0]))
      assert.match(system,/大任务由高级带中级，小任务由中级带中级/)
      assert.match(system,/1–2 位高级顾问/)
      assert.match(system,/"jobs"/)
    }
  }
})

test('L2 单项只调用七次，交接绑定 Delivery 送审和独立复核',async t=>{
  const h=scenario(t,[pair[0]])
  await h.submit('核对信箱')
  const v=await h.idle()
  done(h,v)
  assert.deepEqual(h.calls,['brief','plan','信箱','delivery','review','handoff','summary'])
  assert.equal(v.attempts.length,7)
  assert.equal(v.tasks[0].l2Final.joint,null)
  const submission=v.steps.find(s=>s.kind==='delivery')
  assert.equal(v.tasks[0].l2Final.decision.stepId,submission.stepId)
  const ctx=h.ctx(),handoff=ctx.b.steps.find(s=>s.kind==='handoff')
  ctx.b.evidence.find(e=>e.evidenceId===submission.evidenceId).body='替换送审依据'
  assert.throws(()=>flow.checkReview(ctx,ctx.b.tasks[0],handoff),{code:'EVIDENCE_CHANGED'})
})

test('L2 单项退修仍经 Delivery 补差和重新送审，仅交接最后通过的版本',async t=>{
  const h=scenario(t,[pair[0]],({s,t:task})=>{
    if(s.kind==='review'&&task.submissions.length===1)return reject(s,'信箱')
  })
  await h.submit('补验重发')
  const v=await h.idle()
  done(h,v)
  assert.deepEqual(h.calls,['brief','plan','信箱','delivery','review','delivery','信箱','delivery','review','handoff','summary'])
  assert.deepEqual(v.tasks[0].submissions.map(s=>s.verdict),['revise','pass'])
  assert.equal(v.tasks[0].l2Final.decision.stepId,v.steps.findLast(s=>s.kind==='delivery').stepId)
})

test('L2 单项新增独立补差步骤后恢复跨项判断',async t=>{
  const h=scenario(t,[pair[0]],({s,materials})=>{
    if(s.key==='信箱'&&!s.continuation)return {text:'缺测试',meta:{issue:{reason:'测试环境故障',remaining:'补测断线'}}}
    if(s.kind==='coordinate'){
      const {issueId,issueRev,stepId,attemptId,planRev}=materials.required.issue
      return {text:'补测完成后原人复验',meta:{issueId,issueRev,stepId,attemptId,planRev,action:'repair',to:'戊样本',recheck:true}}
    }
  })
  await h.submit('核验投递')
  const pending=await h.idle()
  assert.ok(!pending.steps.some(s=>s.l2Review?.stage==='final'))
  h.store.change(db=>{
    const ctx=require('../../src/v2/common').board(db,h.pid)
    require('../../src/l2/consent').decide(ctx,ctx.b.tasks[0],{id:pending.issues[0].approvalId,approve:true})
  })
  h.host.scheduler.kick()
  const v=await h.idle()
  done(h,v)
  assert.equal(v.tasks[0].submissions.length,2)
  assert.equal(v.steps.filter(s=>s.l2Review?.stage==='final'&&s.state==='succeeded').length,1)
})

test('L2 独立小项先核验，另一项继续执行，依赖只在通过后释放',async t=>{
  const slow=gate(),reviewing=gate()
  t.after(()=>{slow.resolve();reviewing.resolve()})
  const h=scenario(t,[...pair,job('收件','丁样本',['信箱'])],async({s})=>{
    if(s.key==='重试')await slow.promise
    if(s.kind==='review'&&s.l2Review.keys[0]==='信箱')await reviewing.promise
  })
  await h.submit('处理各自独立的需求')
  const pending=await h.until(v=>v.steps.some(s=>s.kind==='review'&&s.state==='running'))
  assert.equal(pending.steps.find(s=>s.key==='重试').state,'running')
  assert.equal(pending.steps.find(s=>s.key==='收件').state,'waiting_dependency')
  const review=h.packets.find(p=>p.s.kind==='review')
  assert.deepEqual(review.data.required.stepRequirements.map(r=>r.key),['信箱'])
  assert.deepEqual(review.s.resources,{writes:[],environments:[]})
  reviewing.resolve()
  await h.until(()=>h.calls.includes('收件'))
  slow.resolve()
  const v=await h.idle()
  done(h,v)
  assert.equal(v.tasks[0].submissions.length,3)
  assert.equal(v.tasks[0].l2Final.joint,null)
  assert.ok(v.tasks[0].submissions.every(s=>s.verdict==='pass'&&s.stage==='item'))
  const downstream=h.packets.find(p=>p.s.kind==='review'&&p.s.l2Review.keys.includes('收件'))
  assert.deepEqual(downstream.data.required.stepRequirements.map(r=>r.key),['信箱','收件'])
  assert.deepEqual(downstream.data.records.filter(r=>r.key).map(r=>r.key),['信箱','收件'])
})

test('L2 退回由 Delivery 在同一步安排补差，保留原件并重验新版，不中断独立项',async t=>{
  const slow=gate()
  t.after(()=>slow.resolve())
  let first=true
  const h=scenario(t,pair,async({s})=>{
    if(s.key==='重试')await slow.promise
    if(s.kind==='review'&&first){first=false;return reject(s,'信箱')}
  })
  const {taskId}=await h.submit('信箱和重试分开交付')
  const before=await h.until(v=>v.tasks[0].submissions.some(s=>s.verdict==='pass'))
  assert.equal(before.steps.find(s=>s.key==='重试').state,'running')
  assert.equal(before.tasks[0].taskId,taskId)
  assert.deepEqual(before.tasks[0].submissions.map(s=>s.verdict),['revise','pass'])
  const [firstReview,again]=before.tasks[0].submissions
  assert.notEqual(firstReview.submissionId,again.submissionId)
  assert.notEqual(firstReview.evidenceManifestHash,again.evidenceManifestHash)
  const [prior,continuation]=h.packets.filter(x=>x.s.key==='信箱')
  assert.equal(prior.s.stepId,continuation.s.stepId)
  assert.equal(continuation.data.required.continuation.resultEvidenceId,firstReview.evidenceManifest[0].evidenceId)
  assert.match(continuation.data.feedback,/重复投递.*\n.*补验/)
  const repair=h.packets.find(x=>x.s.l2Review?.stage==='repair')
  assert.ok(repair.data.records.some(x=>x.evidenceId===firstReview.evidenceId))
  slow.resolve()
  const v=await h.idle()
  done(h,v)
  assert.equal(h.calls.filter(x=>x==='重试').length,1)
  assert.equal(h.calls.filter(x=>x==='plan').length,1)
  assert.ok(v.tasks[0].l2Final.passes.some(x=>x.submissionId===again.submissionId))
  assert.ok(!v.tasks[0].l2Final.passes.some(x=>x.submissionId===firstReview.submissionId))
  const summary=h.packets.find(x=>x.s.kind==='summary')
  assert.ok(!summary.data.records.some(x=>x.evidenceId===firstReview.evidenceId))
  assert.ok(summary.data.records.some(x=>x.evidenceId===again.evidenceId))
})

test('L2 联合审核只看 Delivery 指定风险和两项原件，退修后重新联验',async t=>{
  let first=true
  const h=scenario(t,[...pair,job('独立导出')],({s})=>{
    if(s.l2Review?.stage==='final')return joint
    if(s.kind==='review'&&s.l2Review.stage==='joint'&&first){
      first=false
      return reject(s,'重试')
    }
  })
  await h.submit('复核投递交界')
  const v=await h.idle()
  done(h,v)
  assert.equal(h.calls.filter(x=>x==='重试').length,2)
  for(const name of ['信箱','独立导出'])assert.equal(h.calls.filter(x=>x===name).length,1)
  const checks=h.packets.filter(p=>p.s.kind==='review'&&p.s.l2Review.stage==='joint')
  assert.equal(checks.length,2)
  for(const {data} of checks){
    assert.deepEqual(data.required.stepRequirements.map(r=>r.key),['信箱','重试'])
    assert.deepEqual(data.records.filter(r=>r.key).map(r=>r.key),['信箱','重试'])
    assert.equal(data.submission.reason,joint.meta.reason)
  }
  assert.equal(v.tasks[0].l2Final.joint.submissionId,checks[1].s.submissionId)
  const ctx=h.ctx(),task=ctx.b.tasks[0],handoff=ctx.b.steps.find(s=>s.kind==='handoff')
  assert.equal(flow.checkReview(ctx,task,handoff).verdict,'pass')
  const old=ctx.b.steps.find(s=>s.key==='独立导出')
  ctx.b.evidence.find(e=>e.evidenceId===old.evidenceId).body='内容已变'
  assert.throws(()=>flow.checkReview(ctx,task,handoff),{code:'EVIDENCE_CHANGED'})
})

test('L2 拒绝旧送审编号及范围外整改，不可跳过复核直接交付',async t=>{
  for(const bad of ['id','scope','finish']){
    const h=scenario(t,[pair[0]],({s})=>{
      if(bad==='finish'&&s.kind==='delivery')return {text:'免审',meta:{action:'finish'}}
      if(s.kind==='review')return bad==='id'?pass({submissionId:'过期'}):reject(s,'其他')
    })
    await h.submit('保护复核边界')
    const v=await h.idle()
    assert.ok(v.steps.some(s=>s.state==='reconciling'&&s.kind===(bad==='finish'?'delivery':'review')))
    assert.ok(!h.calls.includes('handoff'))
    assert.equal(v.tasks[0].l2Final,undefined)
    assert.ok(!v.tasks[0].submissions.some(x=>x.verdict))
  }
})

for(const revise of [false,true])test('L2 小项复核期间修订另一项，改版保留'+(revise?'退修意见':'已通过的审核'),async t=>{
  const reviewing=gate()
  t.after(()=>reviewing.resolve())
  const jobs=[job('信箱'),job('重试','戊样本',['信箱'])]
  const h=scenario(t,jobs,async({s,t:task,materials})=>{
    if(s.kind==='review'&&s.l2Review.keys.includes('信箱')&&task.planRev===1){
      await reviewing.promise
      if(revise)return reject(s,'信箱')
    }
    if(s.syncId){
      const {correctionId,stepId}=materials.required.correction
      const correction={correctionId,level:'plan',suggestion:'单独调整重试次数，信箱不变'}
      if(s.kind==='deliverySync')correction.changes=[{stepId,assignment:'修订重试',acceptance:'重试三次'}]
      return {text:'只变更重试',meta:{correction}}
    }
  })
  await h.submit('先核验信箱，再验证重试')
  const running=await h.until(v=>v.steps.some(s=>s.kind==='review'&&s.state==='running'))
  const retry=running.steps.find(s=>s.key==='重试')
  await h.send('step.interrupt',{...ctl(retry),memberId:retry.ownerId,taskId:retry.taskId,
    text:'调整重试方案，最多三次',after:'continue_if_safe'})
  const waiting=await h.until(v=>v.steps.some(s=>s.kind==='deliverySync'&&s.state==='succeeded'))
  assert.equal(waiting.tasks[0].planRev,1)
  reviewing.resolve()
  const v=await h.idle()
  done(h,v)
  assert.equal(v.tasks[0].planRev,2)
  const expected=[[['信箱'],1],...(revise?[[['信箱'],2]]:[]),[['重试'],2]]
  assert.deepEqual(v.tasks[0].submissions.map(s=>[s.keys,s.planRev]),expected)
  if(revise)assert.match(h.packets.find(p=>p.s.key==='信箱'&&p.s.planRev===2).data.feedback,/重复投递/)
  const changed=h.packets.find(p=>p.s.kind==='review'&&p.s.l2Review.keys.includes('重试'))
  assert.equal(changed.data.required.stepRequirements.find(w=>w.key==='重试').acceptance,'重试三次')
  assert.equal(h.calls.filter(k=>k==='信箱').length,revise?2:1)
})

test('L2 其他小项换人待批时仍能送审，无关结果不进入送审范围',async t=>{
  const h=scenario(t,pair,({s,materials})=>{
    if(s.key==='信箱')return {text:'已完成发送，缺断线测试',meta:{issue:{reason:'环境不可用',remaining:'补测断线'}}}
    if(s.kind==='coordinate'){
      const {issueId,issueRev,stepId,attemptId,planRev}=materials.required.issue
      return {text:'请测试同事接手断线验证',meta:{issueId,issueRev,stepId,attemptId,planRev,action:'repair',to:'戊样本'}}
    }
  })
  await h.submit('送审不受独立问题影响')
  const v=await h.idle()
  assert.deepEqual(h.errors,[])
  assert.equal(v.issues[0].state,'awaiting_approval')
  assert.deepEqual(v.tasks[0].submissions.map(s=>[s.keys,s.verdict]),[[['重试'],'pass']])
  const review=h.packets.find(p=>p.s.kind==='review')
  assert.deepEqual(review.data.required.stepRequirements.map(r=>r.key),['重试'])
  assert.ok(!review.data.records.some(x=>x.stage==='partial'))
  assert.ok(!h.calls.includes('summary'))
})

test('L2 同一任务并存两个送审编号，后提交的版本不能覆盖前一个',async t=>{
  const firstReview=gate()
  t.after(()=>firstReview.resolve())
  let first=true
  const h=scenario(t,pair,async({s})=>{
    if(s.kind==='review'&&first){
      first=false
      await firstReview.promise
    }
  })
  await h.submit('分别提交并独立核对')
  const concurrent=await h.until(v=>v.tasks[0].submissions.length===2)
  const [a,b]=concurrent.tasks[0].submissions
  assert.notEqual(a.submissionId,b.submissionId)
  assert.equal(concurrent.tasks[0].activeSubmissionId,b.submissionId)
  const ctx=h.ctx(),task=ctx.b.tasks[0]
  const review=ctx.b.steps.find(s=>s.submissionId===a.submissionId)
  assert.equal(flow.checkReview(ctx,task,review).submissionId,a.submissionId)
  task.submissions[0].artifactSha256='b'.repeat(64)
  assert.throws(()=>flow.checkReview(ctx,task,review),{code:'STALE_SUBMISSION'})
  firstReview.resolve()
  const v=await h.idle()
  done(h,v)
  assert.deepEqual(v.tasks[0].submissions.map(x=>x.verdict),['pass','pass'])
})
