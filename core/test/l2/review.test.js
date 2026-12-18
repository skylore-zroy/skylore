'use strict'
const test=require('node:test')
const {create,assert,gate,job,standard,ctl}=require('../helper.cjs')
const {inputs}=require('../../src/v2/adapter')
const flow=require('../../src/v2/flow')
// These scenarios explicitly exercise Delivery-coordinated submissions.
const pair=[job('信箱'),job('重试','戊样本')].map(w=>({...w,reviewRoute:'delivery'}))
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
  const prompt=kind=>h.packets.find(packet=>packet.s.kind===kind).system
  assert.match(prompt('plan'),/已确定方案中与该项相关的要求/)
  assert.match(prompt('work'),/明确派工与用户补充必须执行/)
  assert.match(prompt('work'),/方案未指定的细节自主选择技术方案、工具和测试方式/)
  assert.match(prompt('delivery'),/技术核验交给 Review/)
  assert.match(prompt('review'),/风格偏好和非阻塞优化仅供参考/)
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

const returnItem=(keys,reason='核对新样例仍有差额')=>({text:reason,meta:{action:'rework',affected:keys}})

test('L2 三次成员补差仍失败才交 Project，方案经 Delivery 下发，原人补差后正常送审',async t=>{
  let count=0
  const h=scenario(t,[...pair,job('收件','丁样本',['信箱'])],({s},data)=>{
    if(s.kind==='delivery'&&s.l2Review.keys[0]==='信箱'){
      if(s.l2Review.stage==='item'&&++count<=4)return returnItem(['信箱'],'样例差额 '+count)
      if(s.l2Review.stage==='solution'){
        assert.ok(data.records.some(r=>r.stage==='projectRepair'&&r.text==='用提交编号匹配'))
        return returnItem(['信箱'],'只补缺失的关联')
      }
    }
    if(s.kind==='projectRepair')return {text:'用提交编号匹配'}
  })
  await h.submit('保留成功项')
  const v=await h.idle()
  done(h,v)
  const req=h.packets.filter(p=>p.s.kind==='projectRepair')
  assert.equal(req.length,1)
  const scope=req[0].data.required.reviewScope
  assert.equal(scope.round,1)
  assert.equal(scope.repair.finding,'样例差额 4')
  assert.equal(scope.repair.items[0].previous.length,3)
  assert.deepEqual(scope.keys,['信箱'])
  assert.ok(!req[0].data.records.some(r=>r.key==='重试'))
  const worker=h.packets.filter(p=>p.s.key==='信箱')
  assert.equal(worker.length,5)
  assert.match(worker.at(-1).data.feedback,/用提交编号匹配\n只补缺失的关联/)
  assert.equal(worker.at(-1).s.ownerId,worker[0].s.ownerId)
  assert.equal(h.calls.filter(k=>k==='重试').length,1)
  assert.equal(h.calls.filter(k=>k==='收件').length,1)
  assert.equal(h.calls.filter(k=>k==='plan').length,1)
  assert.equal(v.tasks[0].planRev,1)
})

test('L2 Review 退修和 Delivery 补差只计一次，三轮 Project 均复验失败才暂停',async t=>{
  const h=scenario(t,[pair[0]],({s})=>{
    if(s.kind==='review')return reject(s,'信箱')
    if(s.kind==='projectRepair')return {text:'改用第 '+s.l2Review.round+' 种排重算法'}
    if(s.l2Review?.stage==='solution')return returnItem(['信箱'],'按新方案重验')
  })
  await h.submit('测试多次退修')
  await h.idle()
  const {b}=h.ctx(),task=b.tasks[0],w=b.steps.find(s=>s.kind==='work')
  assert.deepEqual(h.errors,[])
  assert.equal(task.phase,'waiting_decision',JSON.stringify(h.calls))
  assert.equal(task.hold.requiresUser,true)
  assert.equal(task.hold.kind,'rework')
  assert.match(task.hold.reason,/成员 3 轮.*Project 3 轮/)
  assert.equal(w.l2Reworks,3)
  assert.equal(w.l2ProjectReworks,3)
  assert.equal(w.previousEvidence.length,6)
  assert.equal(h.calls.filter(k=>k==='信箱').length,7)
  assert.equal(h.calls.filter(k=>k==='review').length,7)
  assert.deepEqual(h.packets.filter(p=>p.s.kind==='projectRepair').map(p=>p.s.l2Review.round),[1,2,3])
  assert.equal(b.l2Notes.filter(n=>n.operation==='review.paused').length,1)
  assert.ok(!h.calls.includes('handoff'))
})

test('L2 等 Project 回答时，同任务的独立项可通过，依赖项仍等待',async t=>{
  const release=gate(),delayed=gate()
  t.after(()=>{release.resolve();delayed.resolve()})
  const h=scenario(t,[...pair,job('收件','丁样本',['信箱'])],async({s})=>{
    if(s.key==='重试')await delayed.promise
    if(s.kind==='delivery'&&s.l2Review.keys[0]==='信箱'){
      if(s.l2Review.stage==='item'&&!h.calls.includes('projectRepair'))return returnItem(['信箱'])
      if(s.l2Review.stage==='solution')return returnItem(['信箱'])
    }
    if(s.kind==='projectRepair'){delayed.resolve();await release.promise;return {text:'对照正式样例补测'}}
  })
  await h.submit('交由 Project 定向补测')
  const pending=await h.until(v=>v.tasks[0].submissions.some(r=>r.keys[0]==='重试'&&r.verdict==='pass'))
  assert.equal(pending.tasks[0].phase,'executing')
  assert.equal(pending.steps.find(s=>s.key==='收件').state,'waiting_dependency')
  assert.equal(pending.steps.find(s=>s.kind==='projectRepair').state,'running')
  release.resolve()
  done(h,await h.idle())
})

test('L2 旧版三轮暂停经原对话接管，未答复不派工，重复或错会话回复不生效',async t=>{
  const h=scenario(t,[pair[0]],({s})=>{
    if(s.kind==='delivery'&&s.l2Review.stage==='item')return returnItem(['信箱'])
    if(s.kind==='projectRepair')return {text:'暂存方案'}
    if(s.l2Review?.stage==='solution')return returnItem(['信箱'])
  })
  await h.submit('恢复旧版暂停')
  await h.idle()
  const ctx=h.ctx(),{b}=ctx,task=b.tasks[0],w=b.steps.find(s=>s.kind==='work')
  const review=require('../../src/l2/review'),caller=require('../../src/l2/caller')
  // Keep exactly the original and three local corrections from a real run.
  const first=b.steps.find(s=>s.kind==='projectRepair')
  const source=b.steps.find(s=>s.stepId===first.l2Review.sourceStepId)
  const saved=h.packets.filter(p=>p.s.key==='信箱')[3].s
  const e=b.evidence.find(e=>e.evidenceId===w.previousEvidence[3])
  b.steps.splice(b.steps.indexOf(first))
  Object.assign(w,saved,{state:'succeeded',previousEvidence:w.previousEvidence.slice(0,3),
    activeAttemptId:e.attemptId,resultHash:e.sha256,evidenceId:e.evidenceId,resultContractRev:task.contractRev})
  delete w.l2ProjectReworks
  task.caller={ref:'来源甲'}
  task.hold={decisionId:'旧编号',requiresUser:true,affected:[w.stepId],
    reason:'连续整改超过三轮，请确认范围。'+b.evidence.find(e=>e.evidenceId===source.evidenceId).body}
  const before=b.steps.length
  task.hold.kind='change'
  review.restore(ctx,task)
  assert.equal(b.steps.length,before)
  delete task.hold.kind
  review.restore(ctx,task)
  review.restore(ctx,task)
  assert.equal(b.steps.length,before+1)
  const [request]=caller.requests(ctx,task)
  assert.equal(request.kind,'projectRepair')
  assert.equal(request.required.reviewScope.repair.items[0].previous.length,3)
  assert.equal(b.steps.filter(s=>s.state==='queued').length,1)
  const {stepId,stepRev,planRev}=request
  const reply={taskId:task.taskId,stepId,stepRev,planRev,text:'改用正式编号',ref:'来源甲'}
  assert.throws(()=>caller.respond(ctx,task,{...reply,ref:'来源乙'}),{code:'WRONG_CONVERSATION'})
  assert.throws(()=>caller.respond(ctx,task,{...reply,stepRev:stepRev-1}),{code:'STALE_REVISION'})
  caller.respond(ctx,task,reply)
  assert.throws(()=>caller.respond(ctx,task,reply),{code:'STALE_REVISION'})
  assert.equal(task.hold,null)
  assert.equal(task.planRev,1)
  assert.equal(b.steps.at(-1).l2Review.stage,'solution')
  assert.equal(b.steps.at(-1).state,'queued')
  assert.equal(w.l2Reworks,3)
  assert.equal(w.l2ProjectReworks,undefined)
})

test('L2 联合复验保留原风险，依赖重验不扣被动重跑项的整改次数',async t=>{
  let checks=0
  const h=scenario(t,[pair[0],job('重试','戊样本',['信箱'])],({s})=>{
    if(s.l2Review?.stage==='final')return joint
    if(s.kind==='review'&&s.l2Review.stage==='joint'&&++checks<=4)return reject(s,'信箱')
    if(s.kind==='projectRepair')return {text:'基于同一个消息编号做重连对照'}
    if(s.l2Review?.stage==='solution')return returnItem(['信箱'])
  })
  await h.submit('复验重连和投递')
  done(h,await h.idle())
  const {b}=h.ctx()
  assert.equal(checks,5)
  assert.equal(b.steps.find(s=>s.key==='重试').l2Reworks,undefined)
  assert.equal(b.steps.find(s=>s.key==='信箱').l2ProjectReworks,1)
  assert.equal(h.packets.findLast(p=>p.s.kind==='review').data.submission.reason,joint.meta.reason)
})

for(const named of [['重试','信箱'],['信箱']])test('直送退修指出已通过的依赖，Delivery 只协调原项补差 '+named.join('、'),async t=>{
  let first=true
  const h=scenario(t,[job('信箱'),job('重试','戊样本',['信箱'])],({s})=>{
    if(s.kind==='review'&&s.l2Review.keys.includes('重试')&&first){
      first=false
      return {text:'联调发现重试未命中原信箱',meta:{submissionId:s.submissionId,verdict:'revise',affected:named}}
    }
    if(s.kind==='delivery'&&s.l2Review.stage==='repair')
      return {text:'补验断线场景',meta:{action:'rework',affected:['重试','信箱']}}
  })
  await h.submit('完成信箱和重试')
  const v=await h.idle()
  done(h,v)
  assert.equal(h.calls.filter(k=>k==='信箱').length,1)
  assert.equal(h.calls.filter(k=>k==='重试').length,2)
  const repair=h.packets.filter(p=>p.s.kind==='delivery'&&p.s.l2Review.stage==='repair')
  assert.equal(repair.length,1)
  assert.deepEqual(repair[0].data.required.reviewScope.keys,['重试'])
  assert.deepEqual(repair[0].data.required.reviewScope.relatedKeys,['信箱'])
  const redone=h.packets.findLast(p=>p.s.key==='重试')
  assert.match(redone.data.feedback,/联调发现/)
  assert.match(redone.data.feedback,/补验断线场景/)
  assert.deepEqual(v.tasks[0].submissions.map(s=>s.verdict),['pass','revise','pass'])
  assert.deepEqual(v.tasks[0].submissions[1].affected,['重试'])
})

test('直送：退回原执行者，保留证据和方案，重审通过后再交接',async t=>{
  const h=scenario(t,[job('直送')],({s,t:task})=>{
    if(s.kind==='work')return {text:'已自测',meta:{artifactSha256:'a'.repeat(64)}}
    if(s.kind==='review'&&task.submissions.length===1)return reject(s,'直送')
  })
  await h.submit('自主开发，直接送审')
  const v=await h.idle()
  done(h,v)
  assert.deepEqual(h.calls,['brief','plan','直送','review','直送','review','handoff','summary'])
  const workers=h.packets.filter(x=>x.s.key==='直送')
  assert.equal(workers[0].s.ownerId,workers[1].s.ownerId)
  assert.equal(workers[0].s.stepId,workers[1].s.stepId)
  assert.match(workers[1].data.feedback,/重复投递/)
  assert.equal(workers[1].data.required.continuation.completedResult,'已自测')
  const [old,last]=v.tasks[0].submissions
  assert.deepEqual([old.verdict,last.verdict],['revise','pass'])
  assert.equal(last.route,'direct')
  assert.notEqual(last.submissionId,old.submissionId)
  assert.equal(last.artifactSource,'worker_report')
  assert.equal(last.sourceStepId,workers[1].s.stepId)
  assert.equal(v.tasks[0].l2Final.decision.stepId,last.reviewStepId)
  const ctx=h.ctx(),handoff=ctx.b.steps.find(s=>s.kind==='handoff')
  ctx.b.evidence.find(e=>e.evidenceId===last.evidenceManifest[0].evidenceId).body='篡改成果'
  assert.throws(()=>flow.checkReview(ctx,ctx.b.tasks[0],handoff))
})

test('直送：三轮整改后 Project 才介入，三轮方案后仍失败才请示用户',async t=>{
  const h=scenario(t,[job('直送')],({s})=>{
    if(s.kind==='review')return reject(s,'直送')
    if(s.kind==='projectRepair')return {text:'只修未通过的测试 '+s.l2Review.round}
    if(s.l2Review?.stage==='solution')return returnItem(['直送'],'按已下发方案继续')
  })
  await h.submit('测试整改上限')
  await h.idle()
  const {b}=h.ctx(),task=b.tasks[0]
  assert.deepEqual(h.errors,[])
  assert.equal(task.phase,'waiting_decision',JSON.stringify(h.calls))
  assert.equal(task.hold.requiresUser,true)
  assert.deepEqual(h.packets.filter(p=>p.s.kind==='delivery').map(p=>p.s.l2Review.stage),['solution','solution','solution'])
  assert.deepEqual(h.packets.filter(p=>p.s.kind==='projectRepair').map(p=>p.s.l2Review.round),[1,2,3])
  assert.equal(h.calls.filter(c=>c==='直送').length,7)
  assert.equal(h.calls.filter(c=>c==='review').length,7)
  assert.equal(h.calls.includes('handoff'),false)
})

test('直送：旧版暂停队列迁移不重做已交付的工作，联调仍走 Delivery',async t=>{
  const running=gate(),release=gate()
  t.after(()=>release.resolve())
  const jobs=[{...job('直接'),reviewRoute:'delivery'},{...job('联调','戊样本',['直接']),reviewRoute:'delivery'}]
  const h=scenario(t,jobs,async ({s})=>{
    if(s.key==='直接'){running.resolve();await release.promise}
  })
  const {taskId}=await h.submit('按既定方案开发，联调由 Delivery 组织')
  await running.promise
  await h.send('task.pause',{taskId,planRev:1})
  release.resolve()
  await h.until(v=>v.steps.some(s=>s.key==='直接'&&s.state==='succeeded'))
  h.store.change(db=>{
    for(const w of db.boards[0].steps.filter(w=>w.kind==='work'))delete w.reviewRoute
  })
  await h.send('task.continue',{taskId,planRev:1,reviewViaDelivery:['联调']})
  const v=await h.idle()
  done(h,v)
  const items=h.packets.filter(p=>p.s.kind==='delivery'&&p.s.l2Review.stage==='item')
  assert.deepEqual(items.map(p=>p.s.l2Review.keys),[['联调']])
  assert.equal(h.calls.filter(c=>c==='直接').length,1)
  assert.deepEqual(v.tasks[0].submissions.map(x=>x.route||'delivery'),['direct','delivery'])
})
