'use strict'
const test=require('node:test')
const {create,assert,job,standard,ctl,gate,delay}=require('../helper.cjs')
const {Approvals}=require('../../src/l0/host-approval')
const {inputs}=require('../../src/v2/adapter')
const {board}=require('../../src/v2/common')
const dispatch=require('../../src/l2/dispatch')
const service=require('../../src/l2/service')
const mail=require('../../src/l2/mail')
const staff=require('../../src/l2/staff')
const seed=db=>{db.projects[0].l2=true;db.connections[0].kind='codex'}
const item=(key,name='丁样本')=>({...job(key,name),writes:[key],environments:[]})
const checked=(_,a)=>({attemptId:a.attemptId,effects:'cleared',terminated:true,evidence:'已核验本地测试进程停止',outcome:'failed'})
function base(j,jobs){
  const s=j.s
  if(s.kind==='review')return {text:'已审查',meta:{submissionId:s.submissionId,verdict:'pass'}}
  if(s.l2Review?.stage==='final')return {text:'完成',meta:{action:'finish'}}
  if(s.kind==='coordinate'){
    const {issueId,issueRev,stepId,attemptId,planRev}=j.materials.required.issue
    return {text:'原成员接续',meta:{action:'repair',issueId,issueRev,stepId,attemptId,planRev}}
  }
  return standard(j,jobs)
}
test('T04/T07: notify before the impact check completes, keep conflicts isolated and never silently substitute',async t=>{
  const approvals=new Approvals(()=>{})
  t.after(()=>approvals.close())
  let first=true,observed=[]
  const h=create(t,j=>{
    if(j.s.key==='F1'&&first){
      first=false
      return {text:'已发现断点落后',meta:{issue:{reason:'需复核断点',remaining:'只补测试'}}}
    }
    if(j.s.kind==='l2Delivery'){
      const payload=JSON.parse(inputs(j)[1].content)
      observed.push(payload.required.letter)
      assert.deepEqual(payload.records||[],[])
      return {text:'请核对上次操作，其他成员继续工作',meta:{action:'observe'}}
    }
    return base(j,j.t.displayNo==='T01'?[item('F1')]:[
      {...item('F2'),alternates:['戊样本']},item('B2','戊样本')])
  },{verify:checked,verifyIssue:approvals.verifyIssue},seed)
  await h.submit('独立合成集成任务甲')
  await h.until(()=>approvals.list().length===1&&observed.length>0)
  assert.ok(observed[0].text.includes('断点'))
  assert.equal(h.calls.includes('coordinate'),false)
  await approvals.respond({challengeId:approvals.list()[0].challengeId,approve:false})
  await h.idle()
  await h.submit('独立合成开发任务乙')
  const busy=await h.idle()
  const step=k=>busy.steps.find(s=>s.key===k)
  assert.equal(step('F1').state,'reconciling')
  assert.equal(step('F2').state,'queued')
  assert.equal(step('F1').ownerId,step('F2').ownerId)
  assert.equal(step('B2').state,'succeeded')
  assert.equal(h.calls.includes('F2'),false)
  for(let i=0;i<4;i++){h.host.scheduler.kick();await delay(1)}
  assert.equal(observed.filter(x=>x.related.key==='F1').length,1)
  assert.equal(observed.filter(x=>x.related.key==='F2').length,1)
  await h.send('attempt.reconcile',ctl(step('F1')))
  const end=await h.idle()
  assert.deepEqual(end.tasks.map(x=>x.phase),['delivery_ready','delivery_ready'])
  assert.equal(h.calls.filter(k=>k==='B2').length,1)
  assert.equal(h.calls.filter(k=>k==='F1').length,2)
})
test('原生任务书在入口校验，技术方向随派工、执行、审核和交接传递并参与契约校验',async t=>{
  const plan='复用现有数据层，用事件订阅触发增量视图'
  const packets=[]
  const h=create(t,j=>{
    const [system,user]=inputs(j)
    packets.push([j.s.kind,JSON.parse(user.content).required.plan,system.content])
    return base(j,[item('A')])
  },{},db=>{seed(db);db.projects[0].l0=true})
  const send=caller=>h.submit('实现进度看板','new_task',{caller})
  await assert.rejects(send({ref:null}),{code:'PLAN_REQUIRED'})
  assert.equal(h.ctx().b.tasks.length,0)
  await send({ref:null,plan})
  await h.idle()
  assert.deepEqual(packets.map(([k])=>k),['plan','work','review','handoff'])
  assert.ok(packets.every(([,text,prompt])=>text===plan&&prompt.includes('required.plan')))
  const {b}=h.ctx(),task=b.tasks[0],work=b.steps.find(s=>s.kind==='work')
  const contract=require('../../src/v2/contract')
  contract.validate(b,task,work)
  task.plan='未经确认的其他方向'
  assert.throws(()=>contract.validate(b,task,work),{code:'STALE_SUBMISSION'})
})
test('执行中的工程师直接向顾问求证，顾问直接问 Project，双方通过回执获取答复',async t=>{
  const hold=gate(),received=gate(),started=gate()
  const h=create(t,async j=>{
    if(j.s.kind==='work'){started.resolve(j);await hold.promise}
    if(j.s.kind==='l2Advisor'){
      received.resolve(j)
      await hold.promise
      return {text:'沿用原接口'}
    }
    if(j.s.kind==='l2Project')return {text:'保留原签名'}
    return base(j,[item('A')])
  },{},db=>{seed(db);db.projects[0].members.at(-1).role='架构顾问'})
  await h.submit('实现接口兼容验证')
  try{
    const job=await started.promise
    h.store.change(db=>Object.assign(board(db,h.pid).b,{l0Worker:{},l0Commands:[]}))
    const invoke=(op,payload,commandId)=>service.request({op,payload:{taskId:job.t.taskId,...payload},
      commandId,projectId:h.pid,store:h.store,host:h.host})
    const ask=(j,memberId,text,key)=>invoke('l2.send',{attemptId:j.a.attemptId,memberId,text},key)
    const [lead,delivery,,,advisor]=h.ctx().p.members
    const a=ask(job,advisor.id,'如何避免改动接口？','consult-advisor')
    const adviserJob=await received.promise
    assert.equal(adviserJob.materials.required.letter.from,job.m.name)
    const q=ask(adviserJob,lead.id,'是否保留签名？','consult-project')
    await h.until(v=>v.steps.some(s=>s.stepId===q.stepId&&s.state==='succeeded'))
    const reply=m=>invoke('l2.receipt',{messageId:m.messageId})
    assert.equal(reply(q).text,'保留原签名')
    hold.resolve()
    await h.idle()
    assert.equal(reply(a).text,'沿用原接口')
    const ctx=h.ctx(),letters=mail.history(ctx,ctx.b.tasks[0])
    assert.deepEqual(letters.map(m=>[m.from,m.to]),[[job.m.id,advisor.id],[advisor.id,lead.id]])
    assert.ok(letters.every(m=>m.readAt&&m.to!==delivery.id))
    assert.deepEqual(h.calls.filter(k=>k.startsWith('l2')),['l2Advisor','l2Project'])
    assert.equal(ctx.b.tasks[0].phase,'delivery_ready')
  }finally{hold.resolve()}
})
test('a consultation wakes the named teammate, one reply returns and no third turn is generated',async t=>{
  const h=create(t,j=>{
    if(j.s.key==='A')return {text:'已提交',meta:{mail:{to:'戊样本',text:'接口字段的单位是什么？'}}}
    if(j.s.l2Mail){
      const data=JSON.parse(inputs(j)[1].content)
      assert.deepEqual(data.records,[])
      assert.deepEqual(data.notes,[])
      assert.equal(data.received,undefined)
      assert.equal(data.roster,undefined)
      const msg=data.required.letter
      if(msg.kind==='consult'){assert.equal(j.m.name,'戊样本');return {text:'毫秒'}}
      assert.equal(msg.kind,'reply');assert.equal(j.m.name,'丁样本');assert.equal(msg.text,'毫秒')
      return {text:'已记录'}
    }
    return base(j,[item('A')])
  },{},seed)
  await h.submit('字段一致性检查')
  await h.idle()
  const ctx=h.ctx(),task=ctx.b.tasks[0]
  const letters=mail.history(ctx,task)
  assert.deepEqual(letters.map(x=>x.kind),['consult','reply'])
  assert.ok(letters.every(x=>x.readAt))
  assert.equal(h.calls.filter(x=>x==='l2Worker').length,2)
  assert.equal(task.phase,'delivery_ready')
})
for(const action of ['approve','reject','observe','user-reject'])test('10-minute Project deadline, decision '+action,async t=>{
  const original=Date.now
  let clock=original()
  Date.now=()=>clock
  t.after(()=>{Date.now=original})
  const h=create(t,standard,{execute:async(j,api)=>{
    if(j.s.kind==='work')throw Error('offline simulation')
    api.dispatch()
    if(j.s.l2Mail?.type==='decision')return {text:'原会话仍无法恢复，申请增援',meta:{staff:{name:'验证工程师',role:'测试',reason:'缺少验证人',askedAt:1}}}
    if(j.s.l2Mail?.type==='staff')return {text:'Project 授权意见',meta:{action}}
    return base(j,[item('A')])
  }},seed)
  await h.submit('恢复后仍无法连接')
  await h.idle()
  const req=()=>{const ctx=h.ctx();return staff.history(ctx,ctx.b.tasks[0])[0]}
  assert.equal(req().askedAt,clock)
  assert.equal(req().dueAt,clock+600000)
  clock+=599999
  h.host.scheduler.kick();await h.idle()
  assert.equal(req().status,'pending')
  assert.equal(h.ctx().b.steps.filter(x=>x.kind==='l2Project').length,1)
  if(action==='user-reject'){
    const r=req()
    h.store.change(db=>{
      const ctx=board(db,h.pid)
      staff.decide(ctx,ctx.b.tasks[0],{id:r.id,approve:false},'user')
    })
  }
  clock++
  for(let i=0;i<3;i++){h.host.scheduler.kick();await h.idle()}
  assert.equal(h.ctx().b.steps.filter(x=>x.kind==='l2Project').length,action==='user-reject'?1:2)
  assert.equal(req().status,action==='approve'?'approved':action==='observe'?'pending':'rejected')
  assert.equal(!!req().authorization,action==='approve')
  assert.equal(h.ctx().b.attempts.filter(a=>h.ctx().b.steps.some(s=>s.key==='A'&&a.stepId===s.stepId)).length,2)
  assert.equal(h.ctx().b.tasks[0].transfers?.length||0,0)
})

for(const mode of ['escalated','second-failure','user-reply'])test('Project ruling resumes the original step once: '+mode,async t=>{
  let attempts=0,plans=0,requests=0
  const h=create(t,standard,{execute:async(j,api)=>{
    if(j.s.kind==='plan')plans++
    if(j.s.kind==='work'&&++attempts<=(mode==='escalated'?1:2))throw Error('offline simulation')
    api.dispatch()
    const result=base(j,[item('A')])
    if(j.s.kind==='coordinate'){
      const q=j.materials.required.issue
      if(!q.userRuling&&mode==='escalated')result.meta.action='escalate'
      if(q.userRuling)assert.equal(q.userRuling.text,'保留代码，原工程师接续测试')
    }
    if(j.s.l2Mail?.type==='decision'){
      requests++
      return {text:'是否继续测试？',meta:mode==='user-reply'?{staff:{name:'测试',role:'验证',reason:'缺口'}}:{}}
    }
    return result
  }},seed)
  await h.submit('请示后只接续测试')
  await h.idle()
  const ctx=h.ctx(),task=ctx.b.tasks[0]
  const [r]=service.inspect(ctx,task).rulings
  assert.equal(r?.question,'是否继续测试？')
  assert.equal(requests,1)
  const payload={taskId:task.taskId,id:r.id,text:'保留代码，原工程师接续测试'}
  const answer=()=>h.store.change(db=>{
    const current=board(db,h.pid)
    return require('../../src/l2/ruling').answer(current,current.b.tasks[0],payload)
  })
  assert.equal(answer().stepId,r.stepId)
  assert.throws(answer,/STALE_REVISION/)
  h.host.scheduler.kick()
  await h.idle()
  const end=h.ctx(),original=end.b.tasks[0]
  assert.equal(original.phase,'delivery_ready')
  assert.equal(end.b.steps.filter(s=>s.key==='A').length,1)
  assert.equal(attempts,mode==='escalated'?2:3)
  assert.equal(plans,1)
  assert.equal(service.inspect(end,original).rulings.length,0)
  if(mode==='user-reply')assert.ok(end.b.l2Staff[0].userAnsweredAt)
})

for(const length of [958,mail.TEXT,mail.TEXT+1])test('L2 工作结果独立于交接信长度 · '+length,async t=>{
  const text='测'.repeat(length)
  const h=create(t,j=>{
    if(j.s.key==='A')return {text:'提交完成',meta:{mail:{to:'戊样本',text}}}
    if(j.s.l2Mail)return {text:'收到'}
    return base(j,[item('A')])
  },{},seed)
  await h.submit('长信核对')
  await h.idle()
  const ctx=h.ctx(),task=ctx.b.tasks[0],letters=mail.history(ctx,task)
  assert.equal(task.phase,'delivery_ready')
  assert.equal(h.calls.filter(k=>k==='A').length,1)
  if(length<=mail.TEXT){
    assert.deepEqual(letters.map(m=>m.kind),['consult','reply'])
    assert.equal(letters[0].text,text)
  }else{
    assert.equal(letters.length,0)
    assert.equal(ctx.b.l2Notes.at(-1).operation,'mail.invalid')
    assert.equal(ctx.b.evidence.find(e=>e.kind==='undelivered_mail').body,text)
  }
})

for(const reason of ['INVALID_INPUT','INVALID_CONTROL'])test('DSH '+reason+' 验证原派工与已完成的单轮回执，仅登记一次，不重新执行',async t=>{
  const {receipt}=require('../../src/l0/dsh-receipt')
  const {reconcile}=require('../../src/v2/scheduler')
  const h=create(t,j=>{
    if(j.s.key==='A')throw Object.assign(Error(reason),{code:reason})
    if(j.s.l2Mail)return {text:'待核查',meta:{action:'observe'}}
    return base(j,[item('A')])
  },{},db=>{
    seed(db)
    db.connections.push({id:'dsh',name:'离线 DSH',kind:'dsh'})
    db.projects[0].members.find(m=>m.name==='丁样本').provider='dsh'
  })
  await h.submit('恢复长信')
  await h.idle()
  const ctx=h.ctx(),{p,b}=ctx,task=b.tasks[0],s=b.steps.find(s=>s.key==='A')
  const a=b.attempts.find(a=>a.attemptId===s.activeAttemptId),m=p.members.find(m=>m.id===s.ownerId)
  assert.equal(s.state,'reconciling')
  // Supply the L0 transport fields omitted by this offline Host fixture.
  a.providerId=m.provider;a.memberId=m.id;a.reason=reason
  const {materials}=require('../../src/v2/context').pack(p,b,task,s,null,true,[])
  const mails=a.inputRefs.map(id=>b.messages.find(v=>v.messageId===id))
  const text=inputs({p,b,t:task,s,m,materials,mails}).map(r=>r.role+'\n'+r.content).join('\n\n')
  const handoff=reason==='INVALID_INPUT'?'测'.repeat(958):'请核对 .\\skylore.ps1 和 .\\skylore.cmd'
  const json=JSON.stringify({mail:{to:'戊样本',text:handoff}})
  const session='session-'+require('node:crypto').randomUUID(),body='核对完成\n```skylore\n'+
    (reason==='INVALID_INPUT'?json:json.replaceAll('\\\\','\\'))+'\n```'
  const rows=[
    {type:'session',version:4,id:session,cwd:p.root,createdAt:Date.parse(a.dispatchAt)},
    {type:'turn/start',data:{turn:1}},
    {type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text}]}},
    {type:'assistant/message',time:Date.parse(a.unknownAt),data:{turn:1,step:4,message:{role:'assistant',content:[{type:'text',text:body}]}}},
    {type:'step/end',data:{step:4,turn:1}},
    {type:'turn/end',time:Date.parse(a.unknownAt),data:{turn:1,reason:{kind:'completed'}}}
  ]
  const check=sample=>receipt(ctx,s.stepId,a.attemptId,session,'已核实进程结束及文件范围',sample)
  for(const alter of [
    r=>r[0].id+='x',r=>r[0].cwd+='x',r=>r[2].data.content[0].text+='x',
    r=>r.at(-1).data.reason.kind='error',r=>r.at(-1).time+=500,r=>r.splice(2,0,r[1])
  ]){
    const copy=structuredClone(rows)
    alter(copy)
    assert.throws(()=>check(copy),{code:'RECONCILE_REQUIRED'})
  }
  const wrongReason=reason==='INVALID_INPUT'?'INVALID_CONTROL':'INVALID_INPUT'
  a.reason=wrongReason
  assert.throws(()=>check(rows),{code:'RECONCILE_REQUIRED'})
  a.reason=reason
  if(reason==='INVALID_CONTROL'){
    const valid=structuredClone(rows)
    valid[3].data.message.content[0].text='核对完成\n```skylore\n'+json+'\n```'
    assert.throws(()=>check(valid),{code:'RECONCILE_REQUIRED'})
  }
  const verified=check(rows)
  assert.equal(verified.result.text,'核对完成')
  assert.equal(verified.result.meta.mail.text,handoff)
  reconcile(ctx,s,verified)
  assert.equal(s.state,'succeeded')
  assert.equal(a.deliveryState,'acknowledged')
  assert.equal(mail.history(ctx,task).filter(m=>m.text===handoff).length,1)
  assert.equal(b.steps.filter(r=>r.kind==='review'&&r.state==='queued'&&r.l2Review?.direct).length,1)
  assert.throws(()=>reconcile(ctx,s,verified),{code:'RECONCILE_REQUIRED'})
  assert.equal(h.calls.filter(k=>k==='A').length,1)
})

for(const reason of ['INVALID_INPUT','INVALID_CONTROL'])test('核查 DSH '+reason+' 时只接受本机核验结果，不能自行声明成功',async t=>{
  const proof={outcome:'succeeded',result:{text:'回执原文'}}
  const approvals=new Approvals(()=>{},(s,a,id,e)=>{
    assert.equal(id,'指定会话')
    assert.equal(e,'核实完成')
    return proof
  })
  t.after(()=>approvals.close())
  const s={kind:'work'},a={providerId:'dsh',attemptId:'one',reason}
  const pending=approvals.verify(s,a,{})
  const {challengeId}=approvals.list()[0]
  const payload={challengeId,approve:true,evidence:'核实完成',dshSession:'指定会话'}
  await assert.rejects(approvals.respond({...payload,outcome:'succeeded'}),{code:'RECONCILE_REQUIRED'})
  await approvals.respond({...payload,outcome:'dsh_completed'})
  assert.equal(await pending,proof)
  await assert.rejects(approvals.respond({...payload,outcome:'dsh_completed'}),{code:'STALE_APPROVAL'})
})

test('工作回执仅兼容附信正文中缺失的 Windows 路径转义，保留所有正文及有效转义',()=>{
  const {decode}=require('../../src/v2/adapter')
  const packet=raw=>'原文含 .\\no-change.ps1\n```skylore\n'+raw+'\n```'
  for(const target of [String.raw`.\skylore.ps1`,String.raw`..\安装\部署.cmd`,String.raw`D:\temp\skylore\test.ps1`]){
    const result=decode(packet('{"mail": {"text":"运行 '+target+'，见附件\\n核实","to":"戊样本"}}'),'work')
    assert.equal(result.text,'原文含 .\\no-change.ps1')
    assert.deepEqual(result.meta.mail,{to:'戊样本',text:'运行 '+target+'，见附件\n核实'})
    assert.equal(result.repaired,'windows_mail_path')
    const valid=decode(packet(JSON.stringify(result.meta)),'work')
    assert.deepEqual(valid.meta,result.meta)
    assert.ok(!valid.repaired)
  }
})
test('路径兼容不能修复收件人、审批、等待状态、多个控制块或其他错误',()=>{
  const {decode}=require('../../src/v2/adapter')
  const packet=raw=>'工作报告\n```skylore\n'+raw+'\n```'
  const raw=String.raw`{"mail":{"to":"戊样本","text":"运行 .\skylore.cmd"}}`
  for(const altered of [
    raw.replace('戊样本','D:\\oops'),raw.replace('运行','\\q'),raw.replace('运行','a\\q'),
    raw.replace('运行','\\uZZZZ'),raw.slice(0,-1),raw.replace('{"mail"','{"action":"approve","mail"'),
    raw.replace('{"mail"','{"status":"waiting","mail"'),raw.replace('{"to"','{"to":"乙样本","to"'),
    raw.replace('运行 .\\skylore.cmd','only\\unknown'),packet(raw)+'\n'+raw
  ])assert.throws(()=>decode(packet(altered),'work'),{code:'INVALID_CONTROL'})
  for(const stage of ['review','plan','resolve','handoff','delivery'])
    assert.throws(()=>decode(packet(raw),stage),{code:'INVALID_CONTROL'})
  assert.throws(()=>decode(packet(raw)+'\n'+packet(raw),'work'),{code:'INVALID_CONTROL'})
})
