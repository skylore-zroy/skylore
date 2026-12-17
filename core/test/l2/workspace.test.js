'use strict'
const test=require('node:test')
const {assert,fs,path,temp,fixture}=require('../helper.cjs')
const {board}=require('../../src/v2/common')
const {sync}=require('../../src/l2/workspace')

function prepare(t){
  const base=temp(t),root=path.join(base,'agents'),db=fixture('start-v1')
  fs.mkdirSync(root,{mode:0o700})
  db.boards=[]
  const ctx=board(db,db.projects[0].id),{p,b}=ctx
  const person=p.members[3],dir=path.join(root,person.id)
  const task={taskId:'task-1',displayNo:'T01',phase:'executing',goal:'PRIVATE_GOAL',planRev:2}
  const work={taskId:task.taskId,ownerId:person.id,stepId:'step-1',kind:'work',key:'断点校验',state:'reconciling',
    acceptance:'使用最新断点',changedAt:'2026-12-17T04:00:00Z',continuation:{partialEvidenceId:'part-11',remaining:'只补回归测试'}}
  b.tasks.push(task)
  b.steps.push(work)
  b.events.push({stepId:work.stepId,kind:'step.running',at:'2026-12-16T03:00:00Z',note:'PRIVATE_EVENT'},
    {stepId:work.stepId,kind:'step.reconciling',at:work.changedAt})
  return {ctx,root,base,p,b,task,work,person,dir,run:()=>sync(root,ctx),read:file=>fs.readFileSync(path.join(dir,file),'utf8')}
}
test('成员工作区按 ID 隔离，提供短断点、计划和按日记录，不传递正文或秘密',t=>{
  const {root,p,b,person,dir,run,read}=prepare(t)
  person.name='../工程|小组'
  person.rules='PRIVATE_RULE'
  person.memory='PRIVATE_PERSONAL'
  p.memory='PRIVATE_PROJECT'
  p.members[1].role='api_key=PRIVATE_API'
  b.messages.push({text:'PRIVATE_CHAT'})
  b.evidence.push({body:'PRIVATE_EVIDENCE'})
  b.steps.push({taskId:'task-1',stepId:'secret',ownerId:person.id,kind:'work',key:'密码：PRIVATE_PASSWORD'})
  run()
  const roster=read('../ROSTER.md'),current=read('memory/current.md')
  for(const m of p.members){
    assert.ok(roster.includes(m.id))
    assert.ok(fs.existsSync(path.join(root,m.id,'role-boundary.md')))
  }
  for(const name of ['memory/archive/deprecated','plans/completed','work-logs','mailbox','tmp','scripts'])
    assert.ok(fs.statSync(path.join(dir,name)).isDirectory())
  assert.ok(current.includes('part-11')&&current.includes('只补回归测试')&&current.includes('待核查'))
  assert.match(current,/plans\/task-1\.md/)
  assert.match(current,/work-logs\/261217\/261217-进度\.md/)
  assert.match(read('plans/task-1.md'),/使用最新断点/)
  assert.match(read('work-logs/261216/261216-进度.md'),/step.running/)
  assert.doesNotMatch(read('../'+p.members[4].id+'/memory/current.md'),/part-11/)
  for(const file of fs.readdirSync(root,{recursive:true})){
    const full=path.join(root,file)
    if(!fs.statSync(full).isFile())continue
    assert.equal(fs.statSync(full).mode&0o077,0)
    assert.doesNotMatch(fs.readFileSync(full,'utf8'),/PRIVATE_/)
  }
})
test('重复同步不改写，旧事件滚出后日志仍保留一次，计划随完成状态归档',t=>{
  const {root,dir,b,task,work,run,read}=prepare(t)
  run()
  const log='work-logs/261217/261217-进度.md'
  const files=[path.join(root,'ROSTER.md'),...['memory/current.md','plans/task-1.md',log].map(f=>path.join(dir,f))]
  const stats=()=>files.map(file=>fs.statSync(file,{bigint:true}).ctimeNs)
  const first=stats()
  run()
  assert.deepEqual(stats(),first)
  task.phase='delivery_ready'
  work.state='succeeded'
  work.changedAt='2026-12-17T11:00:00Z'
  work.evidenceId='finished'
  b.events=[{stepId:work.stepId,kind:'step.succeeded',at:work.changedAt}]
  run();run()
  assert.match(read('memory/current.md'),/plans\/completed\/task-1\.md/)
  assert.doesNotMatch(read('memory/current.md'),/只补回归测试|part-11/)
  assert.match(read('memory/current.md'),/work-logs\/261216\/261216-进度\.md/)
  assert.match(read('plans/completed/task-1.md'),/finished/)
  assert.equal(read(log).match(/step.reconciling/g).length,1)
  assert.equal(read(log).match(/step.succeeded/g).length,1)
  assert.match(read('work-logs/261216/261216-进度.md'),/step.running/)
})
test('完整保留手工文件、尾注和信箱，不覆盖手改过的生成段',t=>{
  const {root,dir,work,run,read}=prepare(t)
  fs.writeFileSync(path.join(root,'ROSTER.md'),'已有名录')
  run()
  fs.appendFileSync(path.join(dir,'memory/current.md'),'手工保留的备忘\n')
  fs.writeFileSync(path.join(dir,'plans/task-1.md'),read('plans/task-1.md').replace('断点校验','人工更新'))
  fs.writeFileSync(path.join(dir,'mailbox/manual.unread'),'未处理')
  work.state='running'
  run()
  assert.equal(read('../ROSTER.md'),'已有名录')
  assert.match(read('memory/current.md'),/执行中/)
  assert.match(read('memory/current.md'),/手工保留的备忘\n$/)
  assert.match(read('plans/task-1.md'),/人工更新/)
  assert.equal(read('mailbox/manual.unread'),'未处理')
})
test('链接、硬链接和越界成员 ID 都不能写到成员目录外',t=>{
  const {base,dir,person,run}=prepare(t)
  const outside=path.join(base,'outside')
  fs.mkdirSync(outside,{mode:0o700})
  fs.symlinkSync(outside,dir)
  assert.throws(run,{code:'UNSAFE_DIRECTORY'})
  assert.deepEqual(fs.readdirSync(outside),[])
  fs.unlinkSync(dir)
  run()
  const target=path.join(outside,'note.md'),current=path.join(dir,'memory/current.md')
  fs.writeFileSync(target,'外部原件')
  for(const link of [fs.symlinkSync,fs.linkSync]){
    fs.unlinkSync(current)
    link(target,current)
    assert.throws(run,{code:'UNSAFE_FILE'})
    assert.equal(fs.readFileSync(target,'utf8'),'外部原件')
  }
  person.id='../outside'
  assert.throws(run,{code:'INVALID_TARGET'})
  assert.deepEqual(fs.readdirSync(outside),['note.md'])
})
function note(memberId,n,overrides={}){
  const at=new Date(Date.UTC(2026,11,10,0,n)).toISOString()
  return {id:'note-'+n,memberId,topic:'断点恢复',kind:'fact',text:'事实记录 '+n,status:'current',revision:1,
    updatedAt:at,source:{by:'agent',at,taskId:'task-1',stepId:'step-1',attemptId:'run-1',evidenceId:'proof-1'},...overrides}
}
test('个人记忆按主题分页，启动仅加载当前摘要，来源、成员和过期版本隔离',t=>{
  const {ctx,p,b,person,dir,root,read,run,work}=prepare(t)
  const row=(n,x)=>note(person.id,n,x)
  work.l2Checkpoint={progress:'第三版接口已联通',next:'仅验证并发覆盖'}
  b.l2Knowledge=[
    ...Array.from({length:35},(_,i)=>row(i,{text:'活跃记录 '+i+' '+'细节'.repeat(500)})),
    row(36,{kind:'problem',text:'主机断网后先查发送状态'}),
    row(37,{kind:'tip',text:'可按原编号查证'}),
    row(38,{status:'archive',text:'历史方案仍可查'}),
    row(39,{status:'deprecated',text:'过时方案禁止执行',reason:'已修正'}),
    row(40,{kind:'decision',text:'使用已确认的接口'}),
    note(p.members[4].id,41,{text:'另一成员的私有记录'}),
    row(42,{topic:'../../unsafe',status:'archive',text:'password=do-not-copy'})
  ]
  const copy=structuredClone(b.l2Knowledge)
  run()
  assert.deepEqual(b.l2Knowledge,copy)
  const current=read('memory/current.md')
  assert.ok(current.length<4200)
  for(let i=0;i<=5;i++)assert.ok(current.includes('## P'+i))
  for(const text of ['活跃记录 34','主机断网后先查发送状态','可按原编号查证','使用已确认的接口','第三版接口已联通','仅验证并发覆盖','part-11'])
    assert.ok(current.includes(text),text)
  assert.match(read('plans/task-1.md'),/第三版接口已联通/)
  const {startup}=require('../../src/l2/workspace')
  const view=startup(root,ctx,person.id)
  assert.doesNotMatch(view.current,/历史方案仍可查|过时方案禁止执行|另一成员|do-not-copy|活跃记录 0 /)
  assert.match(current,/archive\/skylore-index-1\.md/)
  const arc=path.join(dir,'memory/archive')
  const files=fs.readdirSync(arc).filter(f=>f.endsWith('.md'))
  const text=files.map(f=>read('memory/archive/'+f)).join('\n')
  assert.equal(files.length,5)
  assert.equal(read('memory/archive/skylore-index-1.md').match(/断点恢复/g).length,1)
  assert.match(text,/\[VALID_HISTORICAL\]/)
  assert.match(text,/历史方案仍可查/)
  assert.match(text,/task-1.*step-1.*run-1.*proof-1/)
  assert.doesNotMatch(text,/过时方案禁止执行|另一成员|do-not-copy/)
  const old=fs.readdirSync(path.join(arc,'deprecated')).map(f=>read('memory/archive/deprecated/'+f)).join('\n')
  assert.match(old,/\[DEPRECATED\]/)
  assert.match(old,/过时方案禁止执行/)
  assert.match(old,/已修正/)
  const times=()=>files.map(f=>fs.statSync(path.join(arc,f),{bigint:true}).ctimeNs)
  const first=times()
  run()
  assert.deepEqual(times(),first)
})
test('知识撤销及主题缩页清除旧有效内容，保留人工文件和尾注',t=>{
  const {b,person,dir,read,run}=prepare(t)
  b.l2Knowledge=Array.from({length:17},(_,i)=>note(person.id,i,{status:'archive',text:'旧指引 '+i}))
  run()
  const base=path.join(dir,'memory/archive')
  const find=n=>fs.readdirSync(base).find(f=>f.endsWith('-'+n+'.md')&&!f.includes('index'))
  const one=find(1),two=find(2)
  fs.writeFileSync(path.join(base,'manual.md'),'人工保管')
  fs.appendFileSync(path.join(base,one),'仅保留尾注\n')
  b.l2Knowledge.at(-1).status='deprecated'
  run()
  assert.equal(fs.existsSync(path.join(base,two)),false)
  assert.doesNotMatch(read('memory/archive/'+one),/旧指引 16/)
  for(const row of b.l2Knowledge)row.status='deprecated'
  run()
  assert.doesNotMatch(read('memory/archive/'+one),/VALID_HISTORICAL|旧指引/)
  assert.equal(read('memory/archive/manual.md'),'人工保管')
  assert.match(read('memory/archive/'+one),/仅保留尾注/)
  assert.equal(fs.existsSync(path.join(base,'skylore-index-1.md')),false)
  assert.doesNotMatch(read('memory/current.md'),/旧指引|在用与有效历史/)
  assert.match(read('memory/current.md'),/deprecated/)
})

test('岗位恢复只读本人当前版本，切换任务保留断点，不把已完成事项当作新指令',async t=>{
  const {create,standard,job}=require('../helper.cjs')
  const {startup}=require('../../src/l2/workspace')
  const h=create(t,j=>{
    if(j.s.kind==='work'){
      if(j.t.displayNo==='T01')return {text:'已完成原件',meta:{checkpoint:{progress:'接口版本 3 已验证',next:'已完成任务的旧建议'}}}
      throw Error('offline')
    }
    if(j.s.l2Review?.stage==='final')return {text:'无联合风险',meta:{action:'finish'}}
    if(j.s.kind==='review')return {text:'已复核',meta:{submissionId:j.s.submissionId,verdict:'pass'}}
    return standard(j,[job('接口')])
  },{},db=>{db.projects[0].l2=true})
  const dir=path.join(h.dir,'agents')
  fs.mkdirSync(dir,{mode:0o700})
  await h.submit('第一项')
  const old=await h.idle()
  assert.equal(old.tasks[0].phase,'delivery_ready')
  const first=h.ctx(),mid=first.p.members[3].id
  sync(dir,first)
  const previous=startup(dir,first,mid)
  assert.equal(previous.resume.total,0)
  assert.equal(previous.resume.checkpoints[0].progress,'接口版本 3 已验证')
  assert.doesNotMatch(JSON.stringify(previous),/已完成任务的旧建议/)
  const second=await h.submit('第二项')
  await h.idle()
  const live=h.ctx(),count=h.calls.length
  const before=structuredClone(live.b)
  const read=()=>startup(dir,live,mid)
  const view=read()
  assert.equal(view.current,'')
  assert.equal(view.resume.total,1)
  assert.equal(view.resume.tasks[0].taskId,second.taskId)
  assert.equal(view.resume.tasks[0].state,'reconciling')
  assert.equal(view.resume.needsReconcile,true)
  assert.match(view.resume.tasks[0].next,/核查/)
  assert.equal(view.resume.tasks[0].plan,'plans/'+second.taskId+'.md')
  assert.deepEqual(read(),view)
  assert.deepEqual(live.b,before)
  assert.equal(h.calls.length,count)
})
test('同名岗位只能按 ID 恢复，过期知识、旧版任务、他人内容都不能成为接续依据',t=>{
  const {startup}=require('../../src/l2/workspace')
  const {p,b,ctx,root,person,work,task,run}=prepare(t),other=p.members[4]
  other.name=person.name
  work.planRev=task.planRev
  work.state='queued'
  work.l2Checkpoint={progress:'断点已验证',next:'仅完成剩余校验'}
  b.l2Knowledge=[note(person.id,9,{text:'将要撤销'}),note(other.id,10,{text:'他人私有记忆'})]
  b.steps.push({...work,stepId:'earlier',planRev:1,key:'过时步骤',changedAt:'2026-12-30T00:00:00Z'},
    {...work,stepId:'elsewhere',ownerId:other.id,key:'他人任务'})
  run()
  assert.throws(()=>startup(root,ctx,person.name),{code:'INVALID_TARGET'})
  const read=()=>startup(root,ctx,person.id)
  assert.match(read().current,/将要撤销/)
  b.l2Knowledge[0].status='deprecated'
  Object.defineProperty(b,'messages',{get(){throw Error('不应扫描聊天')}})
  const view=read(),item=view.resume.tasks[0]
  assert.equal(item.progress,'断点已验证')
  assert.equal(item.next,'仅完成剩余校验')
  assert.equal(item.checkpoints[0].evidenceId,'part-11')
  assert.doesNotMatch(JSON.stringify(view),/他人私有记忆|过时步骤|他人任务|将要撤销/)
  work.state='succeeded'
  work.evidenceId='final-proof'
  assert.equal(read().resume.tasks[0].next,null)
  assert.doesNotMatch(JSON.stringify(read().resume),/仅完成剩余校验/)
  work.ownerId=other.id
  assert.deepEqual(read().resume.tasks,[])
  assert.deepEqual(read().resume.checkpoints,[])
})
