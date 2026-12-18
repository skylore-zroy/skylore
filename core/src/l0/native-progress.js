'use strict'
// Optional, local display hint for CLIs that buffer stdout until exit.
// This runs in the short-lived read client only. Never drives the scheduler,
// changes delivery evidence, or exports native content to the board.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),zlib=require('node:zlib')
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
function read(file,compressed){
  const st=fs.lstatSync(file)
  if(!st.isFile()||st.nlink!==1||st.size>16*1024*1024||st.size===0||
    (process.getuid&&st.uid!==process.getuid())||fs.realpathSync.native(file)!==file)return
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW)
  try{
    const current=fs.fstatSync(fd)
    if(current.dev!==st.dev||current.ino!==st.ino)return
    const buf=Buffer.alloc(Math.min(st.size,compressed?4194304:2097152))
    if(compressed&&st.size>buf.length)return
    if(fs.readSync(fd,buf,0,buf.length,st.size-buf.length)!==buf.length)return
    const raw=compressed?zlib.zstdDecompressSync(buf,{maxOutputLength:16777216}):buf
    const rows=raw.toString('utf8').trimEnd().split('\n')
    if(st.size>buf.length)rows.shift()
    return rows.map(line=>JSON.parse(line))
  }finally{fs.closeSync(fd)}
}
function matches(prompt,a,member,rev){
  if(typeof prompt!=='string'||!prompt.startsWith('system\n'))return false
  const index=prompt.indexOf('\n\nuser\n{"required":')
  if(index<0)return false
  const {required}=JSON.parse(prompt.slice(index+7))
  if(required?.taskId!==a.taskId||required.planRev!==rev)return false
  const system=prompt.slice(0,index)
  return required.letter ? !!member.role&&system.split('\n').includes(member.role) :
    system.includes('.skylore/agents/'+a.memberId+'/')
}
function signal(rows,p,a,m,rev,now){
  const dsh=m.provider==='dsh',since=a.lastProgressAt
  if(!rows?.length||!Number.isFinite(since)||since>now)return
  const inWindow=at=>at>=since&&at<=since+20000&&at<=now
  let at
  if(dsh){
    const header=rows[0]
    if(header.type!=='session'||header.cwd!==p.root||!inWindow(header.createdAt)||header.delegationDepth>0||
      rows.some(r=>r.type==='turn/end')||rows.filter(r=>r.type==='turn/start').length!==1)return
    const input=rows.filter(r=>r.type==='user/message'&&r.data?.source?.kind!=='runtime-context')
    if(input.length!==1||!matches(input[0].data?.content?.[0]?.text,a,m,rev))return
    at=rows.findLast(r=>['tool/call','tool/result','step/end','assistant/message',
      'session-log-deepseek/delivery-accepted'].includes(r.type))?.time
    if(!(at>=input[0].time))return
  }else{
    const turn=rows.filter(r=>r.sessionId===a.sessionId&&!r.isSidechain&&Date.parse(r.timestamp)>=since)
    const users=turn.filter(r=>r.type==='user'&&typeof r.message?.content==='string')
    if(users.length!==1||users[0].cwd!==p.root||!inWindow(Date.parse(users[0].timestamp))||
      !matches(users[0].message.content,a,m,rev))return
    const last=turn.findLast(r=>r.type==='assistant'&&r.message?.role==='assistant')
    if(!last||last.message.stop_reason==='end_turn')return
    at=Date.parse(last.timestamp)
    if(!(at>=Date.parse(users[0].timestamp)))return
  }
  if(at<=now&&now-at<=120000)return at
}
function candidates(home,p,a,m){
  if(m.provider==='claude'&&uuid.test(a.sessionId)){
    const root=path.join(home,'.claude','projects')
    return fs.readdirSync(root,{withFileTypes:true}).filter(d=>d.isDirectory())
      .map(d=>path.join(root,d.name,a.sessionId+'.jsonl')).filter(f=>fs.existsSync(f))
  }
  if(m.provider!=='dsh')return []
  const dir='--'+p.root.slice(1).replace(/[^a-zA-Z0-9._-]/g,c=>c==='/'?'-':'~'+c.charCodeAt(0).toString(16).toUpperCase().padStart(4,'0'))+'--'
  const root=path.join(home,'.dsh','sessions',dir)
  if(fs.realpathSync.native(root)!==root)return []
  return fs.readdirSync(root,{withFileTypes:true}).filter(d=>d.isDirectory()&&d.name.startsWith('session-')&&uuid.test(d.name.slice(8)))
    .map(d=>path.join(root,d.name,'session.v4.jsonl.zstd')).filter(f=>{
      const st=fs.lstatSync(f,{throwIfNoEntry:false})
      return st&&st.mtimeMs>=a.lastProgressAt&&(!st.birthtimeMs||
        st.birthtimeMs>=a.lastProgressAt-1000&&st.birthtimeMs<a.lastProgressAt+21000)
    })
}
function observe(p,progress,home=os.homedir(),now=Date.now()){
  if(!Array.isArray(progress?.items)||!p?.root||!['ready','needs_reconcile'].includes(p.state))return
  const active=p.attempts.filter(a=>a.state==='sent')
  const start=Date.now()
  for(const item of progress.items)for(const step of item.steps||[]){
    if(step.state!=='starting'||step.reason!=='starting'||Date.now()-start>250)continue
    const current=active.filter(a=>a.stepId===step.stepId&&a.taskId===item.taskId&&a.memberId===step.ownerId)
    if(current.length!==1)continue
    const a=current[0],m=p.members.find(r=>r.id===a.memberId)
    if(!['claude','dsh'].includes(m?.provider)||!uuid.test(a.attemptId)||
       active.some(r=>r!==a&&r.taskId===a.taskId&&r.memberId===a.memberId&&
         (m.provider==='dsh'||r.sessionId===a.sessionId)))continue
    try{
      const files=candidates(home,p,a,m)
      if(!files.length||files.length>8)continue
      const times=files.map(f=>signal(read(f,m.provider==='dsh'),p,a,m,item.planRev,now)).filter(Number.isFinite)
      if(times.length===1)step.nativeActivity={attemptId:a.attemptId,at:times[0]}
    }catch{/* A partial, locked or incompatible recording supplies no hint. */}
  }
}
module.exports={observe,signal}
