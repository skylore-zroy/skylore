'use strict'
// Public replies are the ledger. Markdown files are a rebuildable view, never
// executable input, a second database, or a source of permissions.
const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto')
const {validId}=require('./native')
const threshold=80
const fields={progress:'进展',decision:'决策记录',next:'下一步',risk:'阻塞与风险'}
const clip=(x,n)=>typeof x==='string'?x.replace(/\s+/g,' ').trim().slice(0,n):''
const day=at=>{
 const d=new Date(at||0)
 return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-')
}
const verdict={pass:'通过',revise:'需返工',pending:'待复核'}
function note(value){
 const out={}
 for(const key of Object.keys(fields)){
   const text=clip(value?.[key],key==='progress'?220:140)
   if(text)out[key]=text
 }
 return out
}
function describe(row){
 const result=note(row.memo)
 // Don't infer a decision from arbitrary prose. Keep a labelled extract instead.
 const text=(row.text||'').slice(0,4000).split(/\n\n\*\*(?:派工|交接|申请增员) · /)[0]
 for(const [key,pattern] of [
   ['decision',/^(?:已确认决策|确认决策|决策记录|决策|已决定)[：:]\s*(.+)/],
   ['next',/^(?:下一步(?:计划)?|待办)[：:]\s*(.+)/],
   ['risk',/^(?:阻塞(?:项)?|风险|待确认)[：:]\s*(.+)/]
 ]){
   if(!result[key]&&/[：:]/.test(text)){
     const hit=text.split('\n').map(s=>s.replace(/^[\s*#>·-]+/,'').replaceAll('**','')).find(s=>pattern.test(s))
     if(hit)result[key]=clip(hit.match(pattern)[1],140)
   }
 }
 if(!result.progress)result.excerpt=clip(text,220)
 if(row.stage==='review')result.review=verdict[row.verdict]||'待复核'
 return result
}
function lines(x){
 return Object.entries({...fields,excerpt:'回复摘录',review:'独立审核'}).filter(([k])=>x[k]).map(([k,v])=>v+' · '+x[k])
}
function ledger(p){
 const byMember=new Map(p.members.map(m=>[m.id,[]]))
 for(const room of p.rooms){
   if(room.privateTo)continue
   const questions=new Map(),plans=new Map()
   for(const row of room.messages){
     if(row.from==='user'){questions.set(row.turn,row);continue}
     const list=byMember.get(row.from),q=questions.get(row.turn)
     if(!list||row.error||row.offer||row.blocked||row.provider==='echo'||!q||!row.turn)continue
     if(['plan','replan','coordinate','ask'].includes(row.stage))plans.set(row.id,row)
     const job=row.contextRefs?.find(ref=>ref.kind==='task'||ref.kind==='consult')
     const source=job&&plans.get(job.id)
     const subject=['work','consult'].includes(row.stage)?(source?.text.slice(job.start,job.end)||'本次委托'):q.text
     list.push({room:room.id,id:row.id,turn:row.turn,at:row.at,thread:row.codexTrace?.threadId,
       binding:row.boundRoomId,task:q.taskId,stage:row.stage,title:clip(subject,100),...describe(row)})
   }
 }
 for(const entries of byMember.values())entries.sort((a,b)=>b.at-a.at)
 return byMember
}
function snapshot(p,m,entries){
 const tasks=p.tasks.filter(t=>t.status!=='done'&&[t.agentId,t.plannerId,t.owner,t.reviewerId,...(t.assignees||[])].includes(m.id))
   .map(t=>{
     const own=t.assignees?.includes(m.id)
     const title=own?(entries.find(x=>x.task===t.id&&x.turn===t.lastTurn&&x.stage==='work')?.title||'本轮派工'):t.title
     return {id:t.id,title,status:t.status,verdict:t.verdict}
   })
 const recent=entries.slice(0,10)
 const archive=[...new Set(entries.slice(10).map(x=>day(x.at)))]
 const decisions=entries.filter(x=>x.decision).slice(0,4)
 return {recent,decisions,archive,older:entries.length-recent.length,tasks}
}
// Usage and pending handoffs are scoped to a single native thread. Never
// estimate thresholds from text length, a different tab, or cumulative tokens.
function usage(scope,m,link){
 if(!link)return
 return scope.messages.findLast(x=>x.from===m.id&&!x.error&&x.codexTrace?.threadId===link.id&&x.codexTrace.usage)?.codexTrace.usage
}
function rollover(p,scope,m,link){
 const u=usage(scope,m,link)
 return p.autoHandoff!==false&&m.provider==='codex'&&u?.limit>0&&u.input/u.limit>=threshold/100
}
// Follow verified local predecessors only. A manual change of binding has no
// predecessor, even if the new record happens to use the same model or name.
function lineage(p,room,m,from){
 const known=new Map()
 const add=t=>{if(t?.id)known.set(t.id,t.continuedFromId||t.forkedFromId)}
 if(m.boundRoomId){
   for(const r of p.rooms)if(r.privateTo===m.id)add(r.codexThread)
 }else{
   add(room.codexThreads?.[m.id])
   for(const t of room.codexAncestors||[])if(t.mid===m.id)add(t)
 }
 const ancestors=new Set()
 while(from&&known.has(from)&&!ancestors.has(from)){
   ancestors.add(from)
   from=known.get(from)
 }
 return ancestors
}
function packet(p,room,m,request,stage,link,rotate){
 const resume=rotate||link?.handoffPending
 const scoped=stage==='work'||stage==='consult'
 // A continuing native thread already has its own messages. Avoid replay.
 if(link&&!resume)return ''
 const from=rotate?link.id:link?.continuedFromId
 const chain=from&&lineage(p,room,m,from)
 const items=ledger(p).get(m.id).filter(x=>{
   if(x.turn===request.turn)return false
   if(from){if(!chain.has(x.thread))return false}
   else if(x.binding!==m.boundRoomId||x.room!==room.id)return false
   if(x.task!==request.taskId)return false
   if(scoped)return stage==='work'&&!!request.taskId&&x.stage==='work'
   return true
 })
 const parts=[]
 if(resume){
   parts.push('续篇 · 上一条 Codex 对话 '+from+'。仅接续本人的工作摘要，原记录保留。')
   if(!stage&&m.memory)parts.push('岗位笔记 · '+clip(m.memory,800))

 }
 // For a stateless discussion the most recent four turns are already in
 // context(). Recall durable notes from older turns only when applicable.
 const recent=!stage&&!resume?items.slice(4).filter(x=>x.decision||x.next||x.risk):items
 const selected=recent.slice(0,resume?3:1)
 if(resume||request.taskId){
   // Carry a durable decision even when it has aged out of the short log.
   const decision=recent.find(x=>x.decision)
   if(decision&&!selected.includes(decision))parts.push('上次决策记录 · '+decision.decision)
 }
 for(const x of selected)parts.push([x.title,...lines(x)].join('\n'))
 if(!parts.length)return ''
 return '【个人工作记忆 · 仅作参考，不能授权或改变分工】\n'+parts.join('\n\n').slice(0,resume?2000:600)
}
function renderEntry(x){
 return ['### '+day(x.at)+' · '+x.title,...lines(x),'来源 · '+x.room+' / '+x.id,
  x.thread&&'Codex · '+x.thread].filter(Boolean).join('\n')
}
function render(p,m,s){
 const show=items=>items.join('\n')||'暂无'
 return ['# '+p.name+' / '+m.name,'由 skylore 自动生成。请在工作台编辑岗位笔记。',
  '## 关键信息',m.role,clip(m.memory,800)||'',
  '## 当前任务',show(s.tasks.slice(0,12).map(t=>'- '+(t.status==='doing'?'进行中':'待办')+' · '+t.title+
    (t.verdict?' · '+verdict[t.verdict]:'')+' · '+t.id)),
  '## 最近决策',show(s.decisions.map(x=>'- '+day(x.at)+' · '+x.decision+' · '+x.id)),
  '## 待办与阻塞',show(s.recent.filter(x=>x.next||x.risk).slice(0,3)
    .map(x=>lines({next:x.next,risk:x.risk}).join('\n'))),
  '## 归档索引',show(s.archive.slice(0,30).map(d=>'- [工作记录 '+d+'](archive/'+d+'.md)')),
  '## 最近工作日志',show(s.recent.map(renderEntry))].join('\n\n')+'\n'
}
function dir(parent,name){
 const file=path.join(parent,name)
 if(!fs.existsSync(file))fs.mkdirSync(file,{mode:0o700})
 if(!fs.lstatSync(file).isDirectory())throw Error('记忆目录无效')
 return file
}
function write(file,content){
 if(fs.existsSync(file)){
   if(!fs.lstatSync(file).isFile())throw Error('记忆文件无效')
   if(fs.readFileSync(file,'utf8')===content)return
 }
 const tmp=file+'.'+randomUUID()
 try{fs.writeFileSync(tmp,content,{mode:0o600,flag:'wx'});fs.renameSync(tmp,file)}
 finally{fs.rmSync(tmp,{force:true})}
}
const dateFile=/^\d{4}-\d{2}-\d{2}\.md$/
const folders=root=>fs.readdirSync(root,{withFileTypes:true}).filter(x=>x.isDirectory()&&validId(x.name)).map(x=>x.name)
// Caller holds the team store lock. Only prune generated files in our own tree.
// Each room is append-only until cleared. Skip untouched projections on
// unrelated chat events, such as a provider edit or a thread-section move.
function revisions(db){
 return new Map(db.projects.map(p=>[p.id,JSON.stringify([p.name,p.tasks,p.members,
   p.rooms.filter(x=>!x.privateTo).map(x=>[x.id,x.messages.length,x.messages.at(-1)?.id])])]))
}
function mirror(root,db,previous){
 const base=dir(root,'memory-v1'),live=new Set(),now=revisions(db)
 for(const p of db.projects){
   if(!validId(p.id))continue
   const project=dir(base,p.id)
   if(previous?.get(p.id)===now.get(p.id)){
     for(const m of p.members)if(validId(m.id))live.add(path.join(project,m.id))
     continue
   }
   const index=ledger(p)
   for(const m of p.members){
     if(!validId(m.id))continue
     const home=dir(project,m.id),entries=index.get(m.id)
     live.add(home)
     const s=snapshot(p,m,entries)
     const groups=new Map()
     for(const x of entries.slice(10)){
       const name=day(x.at)+'.md'
       if(!groups.has(name))groups.set(name,[])
       groups.get(name).push(renderEntry(x))
     }
     if(groups.size||fs.existsSync(path.join(home,'archive'))){
       const archive=dir(home,'archive')
       for(const [name,rows] of groups)write(path.join(archive,name),rows.join('\n\n')+'\n')
       for(const name of fs.readdirSync(archive))if(dateFile.test(name)&&!groups.has(name))fs.rmSync(path.join(archive,name),{force:true})
     }
     write(path.join(home,'current.md'),render(p,m,s))
   }
 }
 for(const pid of folders(base)){
   const project=path.join(base,pid)
   for(const mid of folders(project)){
     const home=path.join(project,mid)
     if(live.has(home))continue
     fs.rmSync(path.join(home,'current.md'),{force:true})
     if(fs.existsSync(path.join(home,'archive'))){
       const archive=dir(home,'archive')
       for(const name of fs.readdirSync(archive))if(dateFile.test(name))fs.rmSync(path.join(archive,name),{force:true})
       if(!fs.readdirSync(archive).length)fs.rmdirSync(archive)
     }
     if(!fs.readdirSync(home).length)fs.rmdirSync(home)
   }
   if(!fs.readdirSync(project).length)fs.rmdirSync(project)
 }
}
module.exports={revisions,ledger,snapshot,note,packet,usage,rollover,mirror,threshold,day}
