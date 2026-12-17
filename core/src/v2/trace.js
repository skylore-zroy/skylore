'use strict'
// Record native metadata only. Never persist raw RPC frames, paths, command
// lines, session identifiers, output, or user text in the trace.
const fs=require('node:fs'),path=require('node:path')
const {now,digest,id,one,need}=require('./common')
const root=path.resolve(__dirname,'../..')
function fingerprint(){
  function files(rel){
    const f=path.join(root,rel),stat=fs.lstatSync(f)
    need(!stat.isSymbolicLink(),'INVALID_RUNTIME')
    if(stat.isDirectory())return fs.readdirSync(f).sort().filter(x=>x!=='.DS_Store').flatMap(x=>files(rel+'/'+x))
    return [[rel,require('node:crypto').createHash('sha256').update(fs.readFileSync(f)).digest('hex')]]
  }
  return digest(['package.json','src','media'].flatMap(files))
}
const version=require('../../package.json').version,runtimeHash=fingerprint()
const clock=id(),origin=process.hrtime.bigint()
const anon=(s,k)=>digest([clock,s.taskId,k]).slice(0,24)
function mark(b,s,a,kind,data={}){
  const rows=b.trace??=[]
  const row={seq:rows.length+1,kind,version,runtimeHash,clock,at:now(),monoMs:Number(process.hrtime.bigint()-origin)/1e6,
    stage:s.kind,projectRef:anon(s,['project',b.projectId]),taskId:s.taskId,stepId:s.stepId,planRev:s.planRev,stepRev:s.stepRev,actor:anon(s,s.ownerId),
    attemptId:a?.attemptId,ownerRev:a?.ownerRev,...data}
  rows.push(row)
  return row
}
function waiting(b,s,reasons){
  const key=digest(reasons)
  if(s.waitSignature===key||!s.waitSignature&&!reasons.length)return
  if(reasons.length)s.waitSignature=key
  else delete s.waitSignature
  mark(b,s,null,reasons.length?'queue.wait':'queue.release',{reasons})
}
const {source,cliVersion}=require('../turn-context')
const {receiptHash,index,clear,project,snapshotProof,sha}=require('./permissions')
function permissions(rows,attempts,exported=false){
  return index(rows,{version,runtimeHash,attempts,exported})
}
function snapshotPermissions(b){
  const get=permissions(b.trace||[],b.attempts)
  return a=>snapshotProof(a,get)
}
function native(b,s,a,x,boundId){
  const p=a.proof??={configured:a.access,effective:'unknown'}
  const type=x.kind
  const link=()=>({session:x.threadId?anon(s,x.threadId):undefined,
    bindingRef:boundId&&boundId===x.threadId&&a.bindingRev&&a.bindingRev===s.bindingRev?
      anon(s,['binding',a.bindingRev]):undefined})
  if(p.endedAt){
    clear(p)
    mark(b,s,a,'native.invalid',{reason:'late'})
    return
  }
  if(type==='thread'){
    p.effective='unknown'
    const sandbox=v=>['danger-full-access','read-only','workspace-write','readOnly','workspaceWrite','dangerFullAccess'].includes(v)?v:'unknown'
    p.threadRequested=sandbox(x.requested)
    p.threadSandbox=sandbox(x.sandbox)
    p.threadNever=x.approval==='never'
    p.threadApproval=x.never===true?'never':'unknown'
    mark(b,s,a,'native.thread',{...p,...link()})
    return
  }
  need(a.dispatchAt,'NO_DISPATCH')
  if(type==='turn'){
    need(typeof x.threadId==='string'&&x.threadId.trim()&&typeof x.turnId==='string'&&x.turnId.trim(),'INVALID_NATIVE_TURN')
    const policy=v=>['readOnly','workspaceWrite','dangerFullAccess'].includes(v)?v:'unknown'
    p.effective='unknown'
    p.requested=policy(x.requested)
    p.requestNever=x.requestNever===true
    p.turnSandbox='unknown'
    p.turnNever=false
    const rpcConflict=x.sandbox!==undefined&&x.sandbox!=='dangerFullAccess'||x.approval!==undefined&&x.approval!=='never'
    mark(b,s,a,'native.turn',{...p,...link(),turn:anon(s,x.turnId),rpcConflict})
    return
  }
  if(type==='end'){
    const timing=typeof x.ended==='bigint'&&x.ended>=origin&&x.ended<=process.hrtime.bigint()?
      {at:x.at,monoMs:Number(x.ended-origin)/1e6}:{}
    const stop=mark(b,s,a,'native.end',{completed:x.completed===true,...timing})
    p.endedAt=stop.at
    const v=x.evidence
    if(!v||v.threadId!==x.threadId||v.turnId!==x.turnId||v.source!==source||v.cliVersion!==cliVersion||v.profile!=='disabled'||v.approval!=='never'||
      !sha(v.startHash)||!sha(v.contextHash)||!x.turnId||!x.threadId)return
    const card=b.trace.filter(r=>r.taskId===s.taskId)
    const rows=card.filter(r=>r.attemptId===a.attemptId)
    const get=k=>rows.find(r=>r.kind===k)
    const start=get('reserved'),dispatch=get('dispatch'),turn=get('native.turn')
    if(!start||!dispatch||!turn)return
    const e={source,cliVersion,profile:'disabled',approval:'never',...link(),turn:anon(s,x.turnId),
      startHash:v.startHash,contextHash:v.contextHash}
    e.seal=receiptHash(start,dispatch,turn,stop,e)
    stop.permissionEvidence=e
    // Preserve even conflicting evidence. Dropping a duplicate here would
    // incorrectly restore the first claimant on the next read.
    const match=permissions(card,b.attempts)(turn)
    if(match)Object.assign(p,match.projection)
    else clear(p)
    return
  }
  if(!['op.start','op.end','output'].includes(type))return
  const op=type==='output'?{}:{item:anon(s,[a.attemptId,x.itemId]),operation:x.operation==='fileChange'?'edit':'command',
    ...(type==='op.end'?{success:x.success===true}:{})}
  if(type==='output'&&p.firstActivityAt)return
  const row=mark(b,s,a,'native.'+type,op)
  if(type!=='op.end')p.firstActivityAt??=row.at
}
function read({b},x){
  one(b.tasks,'taskId',x.taskId)
  need(fingerprint()===runtimeHash,'STALE_RUNTIME')
  const rows=structuredClone((b.trace||[]).filter(r=>r.taskId===x.taskId))
  const get=permissions(rows,b.attempts)
  for(const r of rows)if(r.kind==='native.turn')project(r,get)
  return {taskId:x.taskId,version,runtimeHash,rows}
}
// Fingerprint bounded, explicitly declared files only. Never walk directories.
// Canonical aliases share an inode tag. A missing digest proves nothing.
function files(p,s){
  if(!p.root||!s.resources?.writes.length)return
  let base
  try{base=fs.realpathSync(p.root)}catch{return}
  let budget=16*1024*1024
  return s.resources.writes.map(name=>{
    const row={ref:anon(s,['path',name]),state:'unverified'}
    if(name.split(/[\\/]/).some(x=>x.startsWith('.'))||path.isAbsolute(name))return row
    try{
      const target=path.resolve(base,name),real=fs.realpathSync(target)
      if(!real.startsWith(base+path.sep)||real.slice(base.length+1).split(path.sep).some(x=>x.startsWith('.')))return row
      const st=fs.statSync(real)
      if(st.isDirectory())return {...row,state:'directory'}
      if(!st.isFile()||st.size>budget)return row
      budget-=st.size
      const fd=fs.openSync(real,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW)
      try{
        const info=fs.fstatSync(fd)
        if(info.dev!==st.dev||info.ino!==st.ino||info.size!==st.size)return row
        const data=Buffer.alloc(st.size)
        if(fs.readSync(fd,data,0,data.length,0)!==data.length)return row
        const end=fs.fstatSync(fd)
        if(end.size!==st.size||end.ctimeMs!==st.ctimeMs)return row
        return {...row,state:'file',alias:anon(s,['inode',st.dev,st.ino]),
          sha256:require('node:crypto').createHash('sha256').update(data).digest('hex')}
      }finally{fs.closeSync(fd)}
    }catch(e){return e.code==='ENOENT'?{...row,state:'missing'}:row}
  })
}
module.exports={permissions,snapshotPermissions,mark,waiting,native,read,anon,files,fingerprint,runtimeHash,version}
