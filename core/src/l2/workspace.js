'use strict'
// Read-only projections of board facts. Nothing in these files grants access,
// creates work, changes the board or acknowledges a message.
const fs=require('node:fs'),path=require('node:path')
const {id,digest,position,need}=require('../v2/common')
const {privateDir,checkedFile,secret}=require('../l0/state-files')
const history=require('../v2/plan-history')
const roles={agent:'Project · 确认目标，向用户说明影响与取舍',planner:'Delivery · 拆分任务、协调执行、组织送审',
  worker:'工程 · 执行、自测与交接',review:'Review · 独立核验证据与版本',advisor:'顾问 · 提供建议'}
const validId=x=>typeof x==='string'&&/^[\w-][\w.-]{0,159}$/.test(x)&&!secret.test(x)
const ref=x=>validId(x)?x:'—'
function label(x,n=64){
  const raw=String(x??'')
  return secret.test(raw)?'〔已隐藏〕':raw.replace(/[\x00-\x1f\x7f<>|\[\]`\\]/g,' ').replace(/\s+/g,' ').trim().slice(0,n)
}
function folder(parent,name){
  const dir=path.join(parent,name)
  if(!fs.lstatSync(dir,{throwIfNoEntry:false}))fs.mkdirSync(dir,{mode:0o700})
  const st=fs.lstatSync(dir)
  need(st.isDirectory()&&st.uid===process.getuid()&&fs.realpathSync.native(dir)===dir,'UNSAFE_DIRECTORY')
  return dir
}
// Leave existing human files and edited machine sections alone. Preserve
// notes outside the managed section verbatim. Never follow a file link.
function put(dir,name,render){
  const file=path.join(dir,name),st=checkedFile(file,false)
  let old='',body='',tail=''
  if(st){
    if(st.size>2*1024*1024)return
    const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK)
    try{
      const current=fs.fstatSync(fd)
      need(current.isFile()&&current.dev===st.dev&&current.ino===st.ino&&current.nlink===1,'UNSAFE_FILE')
      old=fs.readFileSync(fd,'utf8')
    }finally{fs.closeSync(fd)}
    const m=/^<!-- skylore ([a-f0-9]{64}) -->\n([\s\S]*?)\n<!-- \/skylore -->\n/.exec(old)
    if(!m||m[1]!==digest(m[2]))return
    body=m[2];tail=old.slice(m[0].length)
  }
  // Retire only checksum-verified pages we own. Notes appended by a person
  // stay at their original path, outside an empty managed section.
  if(render===null&&!tail){
    if(st){
      const current=checkedFile(file,false)
      need(current?.ino===st.ino&&current.ctimeMs===st.ctimeMs&&fs.realpathSync.native(dir)===dir,'WORKSPACE_CHANGED')
      fs.unlinkSync(file)
    }
    return
  }
  const next=typeof render==='function'?render(body):render??''
  const text='<!-- skylore '+digest(next)+' -->\n'+next+'\n<!-- /skylore -->\n'+tail
  if(text===old)return
  const tmp=path.join(dir,'.new-'+id())
  const fd=fs.openSync(tmp,'wx',0o600)
  try{
    try{fs.writeFileSync(fd,text)}finally{fs.closeSync(fd)}
    const current=checkedFile(file,false)
    need(current?.ino===st?.ino&&current?.ctimeMs===st?.ctimeMs&&fs.realpathSync.native(dir)===dir,'WORKSPACE_CHANGED')
    if(st)fs.renameSync(tmp,file)
    else fs.linkSync(tmp,file)
  }finally{fs.rmSync(tmp,{force:true})}
}
const statuses={queued:'待领取',starting:'启动中',running:'执行中',blocked:'阻塞',paused:'已暂停',
  reconciling:'待核查，勿重投',failed:'失败',waiting_decision:'等待裁决',waiting_dependency:'等待依赖',
  succeeded:'已完成',terminated:'已终止',superseded:'已替代'}
function point(s,n){
  const done=s.state==='succeeded',c=s.control?.checkpoint,p=s.continuation
  const stage=s.l2Checkpoint
  const current=stage&&(!stage.attemptId||stage.attemptId===s.activeAttemptId)?stage:null
  const key=done?s.evidenceId:p?.resultEvidenceId||p?.partialEvidenceId||c?.partialEvidenceId||c?.completedRefs?.at(-1)||s.evidenceId
  return {progress:label(current?.progress,n),remaining:done?'':label(current?.next||p?.remaining||c?.remaining,n),
    evidenceId:key,attemptId:done?s.activeAttemptId:p?.attemptId||c?.attemptId||s.activeAttemptId}
}
const closed=t=>['completed','delivery_ready','delivered','terminated','answered','archived','cancelled'].includes(t.phase)
const planName=t=>(validId(t.taskId)?t.taskId:digest([t.taskId]))+'.md'
function line(s,n=48,finished=false){
  const x=point(s,n)
  return [label(s.key||s.kind),statuses[s.state]||ref(s.state),x.progress,!finished&&x.remaining&&'待办 '+x.remaining,
    (s.state==='succeeded'?'成果 ':'断点 ')+ref(x.evidenceId||x.attemptId)].filter(Boolean).join(' · ')
}
function relevant(t,s){
  if(!t||s.l2Mail||s.state==='superseded'||s.state==='terminated')return false
  if(t.roster&&!t.roster.some(r=>r.id===s.ownerId&&r.rev===s.bindingRev))return false
  return (!t.l2&&s.planRev==null)||history.current(t,s)
}
// A role can start before the debounced filesystem projection catches up.
// Only use the generated current.md if its visible source revisions match.
function stamp(steps,tasks,notes){
  return digest([steps.map(s=>{
    const t=tasks.get(s.taskId)
    return [s.taskId,t.planRev,t.phase,t.paused,s.stepId,s.stepRev,s.state,s.activeAttemptId,s.l2Checkpoint]
  }),notes.map(r=>[r.id,r.revision,r.status,r.updatedAt]).sort()])
}
const kinds={fact:'事实',decision:'决定',problem:'问题',tip:'经验'}
const newest=(a,b)=>b.updatedAt.localeCompare(a.updatedAt)||a.id.localeCompare(b.id)
const date=x=>Number.isFinite(Date.parse(x))?new Date(x).toISOString():'—'
function detail(row){
  const s=row.source||{}
  const source=[['任务',s.taskId],['步骤',s.stepId],['尝试',s.attemptId],['证据',s.evidenceId]]
    .filter(([,v])=>v).map(([key,v])=>key+' '+ref(v))
  const text=secret.test(row.text)?'〔已隐藏〕':row.text.replace(/\s+/g,' ').trim().slice(0,1200)
  return ['## '+kinds[row.kind]+' · '+ref(row.id)+' · 第 '+Number(row.revision)+' 版',
    '', '    '+text,'','- 来源 '+(s.by==='user'?'用户':'成员')+' · '+date(s.at),
    source.length&&'- '+source.join(' · '),'- 更新 '+date(row.updatedAt)+' · '+
      ({current:'在用',archive:'已归档',deprecated:'已过期'})[row.status],row.reason&&'- 原因 '+label(row.reason,240),
    row.originalId&&'- 原记录 '+ref(row.originalId),row.retiredAt&&'- 失效 '+date(row.retiredAt)+
      ' · '+(row.retiredBy?.by==='user'?'用户':'成员')]
    .filter(x=>typeof x==='string').join('\n')
}
// Each topic has a stable opaque filename. Older pages do not change when a
// new entry is appended. The index and detail pages are never startup inputs.
function archive(dir,rows,deprecated){
  const pages=new Map(),topics=new Map(),links=[]
  for(const r of rows){
    const topic=r.topic.normalize('NFKC').replace(/\s+/gu,' ').trim().toLowerCase()
    if(!topics.has(topic))topics.set(topic,[])
    topics.get(topic).push(r)
  }
  const tag=deprecated?'[DEPRECATED] 仅作历史追溯':'[VALID_HISTORICAL] 在用与有效历史记录'
  function paginate(key,title,items,size){
    const file=n=>'skylore-'+key+'-'+n+'.md'
    for(let i=0;i<items.length;i+=size){
      const n=i/size+1
      const nav=[n>1&&'[上一页]('+file(n-1)+')',i+size<items.length&&'[下一页]('+file(n+1)+')'].filter(Boolean)
      pages.set(file(n),['# '+title+' · '+n,'> '+tag,...items.slice(i,i+size),...nav].join('\n\n'))
    }
    return file(1)
  }
  for(const [topic,items] of topics){
    const name=label(items[0].topic,48)
    const file=paginate(digest(topic).slice(0,24),name,items.reverse().map(detail),16)
    links.push('- ['+name+']('+file+') · '+items.length+' 条')
  }
  const index=paginate('index','主题索引',links,32)
  // A topic can disappear or lose its last page when a record is superseded.
  for(const name of fs.readdirSync(dir)){
    if(/^skylore-(index|[a-f0-9]{24})-\d+\.md$/.test(name)&&!pages.has(name))put(dir,name,null)
  }
  for(const [name,body] of pages)put(dir,name,body)
  return links.length?index:null
}
function knowledge(memory,rows){
  const dir=folder(memory,'archive'),old=folder(dir,'deprecated')
  rows.sort(newest)
  const active=rows.filter(r=>r.status==='current')
  const valid=archive(dir,rows.filter(r=>['archive','current'].includes(r.status)),false)
  const expired=archive(old,rows.filter(r=>r.status==='deprecated'),true)
  const pointers=[valid&&'[在用与有效历史](archive/'+valid+')',expired&&'[过期记录，仅供追溯](archive/deprecated/'+expired+')'].filter(Boolean)
  const summary=(...types)=>active.filter(r=>types.includes(r.kind)).slice(0,2)
    .map(r=>'- '+label(r.topic,28)+' · '+kinds[r.kind]+' · '+label(r.text,84))
  return {pointers,summary}
}
function project(root,m,work,tasks,events){
  const dir=folder(root,m.id),memory=folder(dir,'memory'),plans=folder(dir,'plans'),logs=folder(dir,'work-logs')
  const completed=folder(plans,'completed')
  const notes=knowledge(memory,m.notes)
  for(const name of ['mailbox','scripts','tmp'])folder(dir,name)
  put(dir,'role-boundary.md','# '+m.name+'\n\n'+m.seat+'\n\n'+m.role+
    '\n\n按本任务授权与连接设置操作。协作查阅团队名录并使用信箱，保护各自的私有记录。')
  put(dir,'specialized-principles.md','# 专用工作约定')
  const byTask=new Map(),days=new Map()
  function record(at,row){
    const ms=Date.parse(at)
    if(!Number.isFinite(ms))return
    const stamp=new Date(ms).toISOString(),day=stamp.slice(2,10).replaceAll('-','')
    if(!days.has(day))days.set(day,new Set())
    days.get(day).add('- '+stamp+' · '+row)
  }
  for(const s of work){
    const t=tasks.get(s.taskId)
    if(!t)continue
    if(!byTask.has(t))byTask.set(t,[])
    byTask.get(t).push(s)
    const key=ref(t.displayNo)+' · '+ref(s.stepId)+' · '
    for(const e of events.get(s.stepId)||[])record(e.at,key+e.kind)
    if(!events.has(s.stepId))record(s.changedAt||s.createdAt,key+ref(s.state))
  }
  const live=work.filter(s=>relevant(tasks.get(s.taskId),s))
  const recent=[]
  for(const [t,all] of byTask){
    const steps=all.filter(s=>relevant(t,s))
    if(!steps.length)continue
    steps.sort((a,b)=>String(b.changedAt||'').localeCompare(a.changedAt||''))
    const done=closed(t),name=planName(t)
    const number=ref(t.displayNo),where=done?completed:plans
    const header=number+' · 计划 '+(Number.isSafeInteger(t.planRev)?t.planRev:1)+' · '+(t.paused?'已暂停':ref(t.phase))
    const rows=steps.map(s=>'- ['+(s.state==='succeeded'?'x':' ')+'] '+line(s,180,done)+' · 步骤 '+ref(s.stepId)+
      (s.kind==='work'&&s.acceptance?' · 验收 '+label(s.revisedAcceptance||s.acceptance,96):''))
    const direction=t.plan?['已定技术方向 · '+label(t.plan,480),'']:[]
    put(where,name,['# '+header,'',...direction,...rows].join('\n'))
    const target='plans/'+(done?'completed/':'')+name
    if(done&&checkedFile(path.join(plans,name),false))put(plans,name,'已归档到 [完成计划](completed/'+name+')')
    const focus=steps.find(s=>!['superseded','succeeded','terminated'].includes(s.state))||steps[0]
    recent.push({done,at:steps[0].changedAt||'',text:'- ['+header+'](../'+target+') · '+line(focus,48,done)})
  }
  for(const day of days.keys()){
    const name=day+'-进度.md',heading='# '+day+' 工作记录（UTC）'
    put(folder(logs,day),name,prior=>{
      const lines=new Set(prior?prior.split('\n').slice(1):[])
      for(const row of days.get(day))lines.add(row)
      return [heading,...[...lines].sort()].join('\n')
    })
  }
  const pointers=fs.readdirSync(logs,{withFileTypes:true}).filter(d=>d.isDirectory()&&/^\d{6}$/.test(d.name))
    .map(d=>d.name).sort().reverse().slice(0,10).filter(day=>days.has(day)||
      fs.lstatSync(path.join(logs,day,day+'-进度.md'),{throwIfNoEntry:false})?.isFile())
    .map(day=>'- ['+day+'](../work-logs/'+day+'/'+day+'-进度.md)')
  recent.sort((a,b)=>Number(a.done)-Number(b.done)||b.at.localeCompare(a.at))
  const focus=[]
  for(const row of recent.slice(0,8)){
    if(focus.join('\n').length+row.text.length>1650)break
    focus.push(row.text)
  }
  put(memory,'current.md',['<!-- snapshot '+stamp(live,tasks,m.notes)+' -->','# '+m.name+' · 当前工作','','## P0 关键信息','',m.seat,
    '[团队名录](../../ROSTER.md) · [职责](../role-boundary.md) · [信箱](../mailbox/)',...notes.summary('fact','decision'),
    '','## P1 当前与近期任务','','[计划](../plans/) · [已完成](../plans/completed/)',...focus,
    '','## P2 归档指针','','[记忆归档](archive/)',...notes.pointers,
    '','## P3 日志指针','','[工作日志](../work-logs/)',...pointers,
    '','## P4 已知问题与对策','',...notes.summary('problem'),'','## P5 经验速查','',...notes.summary('tip')].join('\n'))
}
function sync(dir,{p,b}){
  const root=privateDir(dir),members=new Map(),tasks=new Map(),events=new Map()
  need(p.id===b.projectId,'WRONG_PROJECT')
  if(p.l0&&p.root)need(root===path.join(p.root,'.skylore','agents'),'PROJECT_MISMATCH')
  for(const m of p.members){
    need(validId(m.id)&&!members.has(m.id),'INVALID_TARGET')
    members.set(m.id,{id:m.id,name:label(m.name),seat:roles[position(p,m)],role:label(m.role,140),steps:[],notes:[]})
  }
  for(const row of b.l2Knowledge||[])members.get(row.memberId)?.notes.push(row)
  for(const t of b.tasks)if(!t.question)tasks.set(t.taskId,t)
  for(const s of b.steps)if(!s.l2Mail)members.get(s.ownerId)?.steps.push(s)
  for(const e of b.events){
    if(!e.stepId||!/^(step|issue|review)\.[a-z_]+$/.test(e.kind))continue
    if(!events.has(e.stepId))events.set(e.stepId,[])
    events.get(e.stepId).push(e)
  }
  const rows=['# 团队名录','','| 成员 | 分工 | 职责 | 成员 ID |','| --- | --- | --- | --- |']
  for(const m of members.values()){
    rows.push('| '+[m.name,m.seat,m.role,m.id].join(' | ')+' |')
    project(root,m,m.steps,tasks,events)
  }
  put(root,'ROSTER.md',rows.join('\n'))
}
// Select the member's own pinned steps from the board, not from notes,
// files, model replies or a prior active session. No scheduling side effects.
function resume(b,mid){
  const tasks=new Map(b.tasks.filter(t=>!t.question).map(t=>[t.taskId,t]))
  const attempts=new Map(b.attempts.map(a=>[a.attemptId,a]))
  const steps=b.steps.filter(s=>s.ownerId===mid&&relevant(tasks.get(s.taskId),s))
  const version=stamp(steps,tasks,(b.l2Knowledge||[]).filter(x=>x.memberId===mid))
  const groups=new Map(),recent=[]
  for(const s of steps.sort((a,b)=>String(b.changedAt||'').localeCompare(a.changedAt||''))){
    const t=tasks.get(s.taskId),a=attempts.get(s.activeAttemptId)
    if(a&&(a.memberId&&a.memberId!==mid||a.stepId!==s.stepId||a.taskId!==t.taskId||a.bindingRev!==s.bindingRev))continue
    const x=point(s,120)
    const checkpoint=x.progress||x.evidenceId?{taskId:ref(t.taskId),stepId:ref(s.stepId),
      attemptId:x.attemptId?ref(x.attemptId):null,evidenceId:x.evidenceId?ref(x.evidenceId):null,progress:x.progress}:null
    if(checkpoint&&recent.length<2)recent.push(checkpoint)
    if(closed(t))continue
    const unknown=s.state==='reconciling'||a?.status==='unknown'||a?.deliveryState==='unknown'
    const rank=unknown?0:['running','starting','pausing'].includes(s.state)?1:s.state==='succeeded'?3:2
    let item=groups.get(t)
    if(!item){item={rank:4,checkpoints:[]};groups.set(t,item)}
    if(checkpoint&&item.checkpoints.length<2)item.checkpoints.push(checkpoint)
    if(rank>=item.rank)continue
    const waiting={blocked:'等待协调',failed:'等待故障处理',waiting_decision:'等待裁决',waiting_dependency:'等待依赖',paused:'已暂停'}
    const next=unknown?'先核查原执行和影响，勿重投':s.state==='succeeded'?null:
      t.paused||s.pausePending||s.state==='pausing'?'已暂停或正在暂停':t.hold?'等待裁决':
      waiting[s.state]||x.remaining||(rank===1?'跟踪当前执行':'等待派发')
    Object.assign(item,{rank,taskId:ref(t.taskId),displayNo:ref(t.displayNo),phase:ref(t.phase),planRev:t.planRev,
      stepId:ref(s.stepId),key:label(s.key||s.kind),stage:ref(s.kind),state:ref(s.state),progress:x.progress,
      next,needsReconcile:unknown,plan:'plans/'+planName(t)})
  }
  const items=[...groups.values()].sort((a,b)=>a.rank-b.rank)
  return {version,view:{readOnly:true,needsReconcile:items.some(x=>x.needsReconcile),total:items.length,
    tasks:items.slice(0,8).map(({rank,...item})=>item),checkpoints:recent}}
}
// An on-demand bootstrap for native clients. Reading never acknowledges
// a letter or creates a turn. Room history and credentials stay out of it.
function startup(dir,ctx,member){
  const {p,b}=ctx,root=privateDir(dir)
  need(p.id===b.projectId&&(!p.l0||!p.root||root===path.join(p.root,'.skylore','agents')),'PROJECT_MISMATCH')
  const matches=p.members.filter(m=>m.id===member||m.name===member)
  need(matches.length===1&&validId(matches[0].id),'INVALID_TARGET')
  const m=matches[0],base=path.join(root,m.id)
  need(privateDir(base)===base,'UNSAFE_DIRECTORY')
  const state=resume(b,m.id)
  function read(file,size){
    const dest=path.join(base,file)
    need(privateDir(path.dirname(dest))===path.dirname(dest),'UNSAFE_DIRECTORY')
    const st=checkedFile(dest,false)
    if(!st||st.size>2*1024*1024)return ''
    const fd=fs.openSync(dest,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK)
    try{
      const current=fs.fstatSync(fd)
      need(st.dev===current.dev&&st.ino===current.ino&&current.nlink===1&&current.isFile(),'UNSAFE_FILE')
      const raw=fs.readFileSync(fd,'utf8')
      let text=raw.replace(/^<!-- skylore [a-f0-9]{64} -->\n/,'').replace('\n<!-- /skylore -->','')
      if(file==='memory/current.md'&&raw.startsWith('<!-- skylore ')){
        const tag='<!-- snapshot '+state.version+' -->\n'
        if(!text.startsWith(tag))return ''
        text=text.slice(tag.length)
      }
      return secret.test(text)?'〔已隐藏〕':text.slice(0,size)
    }finally{fs.closeSync(fd)}
  }
  const rows=b.l2Mail?.messages||[]
  const linked=new Set(rows.map(x=>x.fileKey).filter(Boolean))
  const pending=new Set((b.l2Mail?.deliveries||[]).filter(d=>d.recipientId===m.id&&d.status!=='completed').map(d=>d.messageId))
  const unread=rows.filter(msg=>pending.has(msg.messageId)).map(msg=>({taskId:msg.taskId,messageId:msg.messageId,
    from:msg.senderId,topic:label(msg.text,80),at:msg.createdAt}))
  for(const raw of require('./file-mail').receive(root,ctx,m.id)){
    if(!linked.has(raw.key))unread.push({from:raw.from,topic:label(raw.topic,80),taskId:raw.taskId,file:label(raw.file,160)})
  }
  return {projectId:p.id,memberId:m.id,name:label(m.name),workspace:base,resume:state.view,
    roster:p.members.map(row=>({id:row.id,name:label(row.name),role:label(row.role,140)})),
    role:read('role-boundary.md',1000),principles:read('specialized-principles.md',1200),
    current:read('memory/current.md',4200),unreadCount:unread.length,unread:unread.slice(0,32)}
}
module.exports={sync,startup}
