'use strict'
// One verifier for the host, the project snapshot and the offline reader.
// Never discard a competing receipt just because its attempt is not selected.
const {digest}=require('./common')
const {source,cliVersion}=require('../turn-context')
const sha=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)
const ref=v=>typeof v==='string'&&/^[a-f0-9]{24}$/.test(v)
const key=v=>typeof v==='string'&&v.trim().length>0
const rev=v=>Number.isSafeInteger(v)&&v>0
const timestamp=v=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v
const fields=['permissionSource','permissionSeal','confirmedSeq']
const pending=t=>t.effective==='unknown'&&t.turnSandbox==='unknown'&&t.turnNever===false&&fields.every(k=>!Object.hasOwn(t,k))
function receiptHash(start,dispatch,turn,stop,e){
  return digest([source,cliVersion,start.runtimeHash,start.taskId,start.projectRef,start.clock,start.actor,
    start.stepId,start.planRev,start.ownerRev,start.attemptId,start.bindingRef,turn.session,turn.turn,
    dispatch.inputHash,turn.seq,stop.seq,stop.at,e.startHash,e.contextHash,e.profile,e.approval])
}
function confirm(list,card,options){
  const required=list.filter(r=>['reserved','native.thread','dispatch','native.turn','native.end'].includes(r.kind))
  if(required.map(r=>r.kind).join()!=='reserved,native.thread,dispatch,native.turn,native.end')return
  const [start,thread,dispatch,turn,stop]=required,e=stop.permissionEvidence
  if(!e||!key(start.taskId)||!key(start.stepId)||!key(start.attemptId)||!key(start.clock)||
    !key(start.stage)||!rev(start.planRev)||!rev(start.ownerRev)||!ref(start.actor)||!ref(start.projectRef)||
    start.version!==options.version||start.runtimeHash!==options.runtimeHash)return
  if(!list.every((r,i)=>r.kind!=='native.invalid'&&rev(r.seq)&&card.seq.get(r.seq)===1&&
    rev(r.stepRev)&&timestamp(r.at)&&Number.isFinite(r.monoMs)&&r.monoMs>=0&&
    (!i||r.seq>list[i-1].seq&&r.stepRev>=list[i-1].stepRev&&r.at>=list[i-1].at&&r.monoMs>=list[i-1].monoMs)&&
    ['taskId','stepId','attemptId','projectRef','clock','stage','planRev','ownerRev',
    'version','runtimeHash','actor'].every(k=>r[k]===start[k])))return
  if(card.turns.get(turn.turn)!==1||card.endTurns.get(e.turn)!==1||
    ![e.startHash,e.contextHash,e.seal].every(h=>sha(h)&&card.hashes.get(h)===1))return
  if(!(stop.completed===true&&e.source===source&&e.cliVersion===cliVersion&&e.profile==='disabled'&&
    e.approval==='never'&&sha(dispatch.inputHash)&&ref(start.bindingRef)&&ref(start.boundSession)&&
    ref(turn.turn)&&e.turn===turn.turn&&[thread,turn,e].every(v=>v.bindingRef===start.bindingRef&&v.session===start.boundSession)&&
    start.configured==='full'&&thread.effective==='unknown'&&[thread,turn].every(r=>r.configured==='full'&&
    r.threadRequested==='danger-full-access'&&r.threadApproval==='never'&&r.threadSandbox==='dangerFullAccess'&&
    r.threadNever===true)&&turn.requested==='dangerFullAccess'&&turn.requestNever===true&&turn.rpcConflict===false&&
    !Object.hasOwn(turn,'permissionRejected')&&!Object.hasOwn(turn,'permissionIssue')&&e.seal===receiptHash(start,dispatch,turn,stop,e)))return
  // A host with the attempt ledger can also cross-check the actual reservation.
  // Use its historical clock, so reopening the host cannot change the reference.
  if(options.attempts){
    const a=card.attempts.get(start.attemptId)
    if(!a||a.access!=='full'||a.stepId!==start.stepId||a.planRev!==start.planRev||a.ownerRev!==start.ownerRev||
       a.inputHash!==dispatch.inputHash||!key(a.bindingRev)||
       digest([start.clock,start.taskId,['binding',a.bindingRev]]).slice(0,24)!==start.bindingRef)return
  }
  const projection={turnSandbox:'dangerFullAccess',turnNever:true,effective:'full',
    permissionSource:source,permissionSeal:e.seal,confirmedSeq:stop.seq}
  // Only an unprojected local event may start as unknown. An exported event
  // must already agree with every field, including the terminal sequence.
  if((options.exported||!pending(turn))&&!Object.keys(projection).every(k=>turn[k]===projection[k]))return
  return {projection,turn,stop}
}
function index(rows,options){
  const cards=new Map()
  const add=(map,k)=>map.set(k,(map.get(k)||0)+1)
  for(const r of rows){
    if(!cards.has(r.taskId))cards.set(r.taskId,{seq:new Map(),turns:new Map(),endTurns:new Map(),
      hashes:new Map(),groups:new Map(),attempts:new Map(),valid:new Map(),duplicateEnd:new Set()})
    const c=cards.get(r.taskId)
    add(c.seq,r.seq)
    if(r.kind==='native.turn')add(c.turns,r.turn)
    if(r.kind==='native.end'&&r.permissionEvidence){
      const e=r.permissionEvidence
      add(c.endTurns,e.turn)
      for(const h of [e.startHash,e.contextHash,e.seal])add(c.hashes,h)
    }
    if(!key(r.attemptId))continue
    if(!c.groups.has(r.attemptId))c.groups.set(r.attemptId,[])
    c.groups.get(r.attemptId).push(r)
  }
  for(const a of options.attempts||[]){
    const c=cards.get(a.taskId)
    if(c)c.attempts.set(a.attemptId,c.attempts.has(a.attemptId)?null:a)
  }
  for(const c of cards.values())for(const [id,events] of c.groups){
    if(events.filter(r=>r.kind==='native.end').length>1)c.duplicateEnd.add(id)
    const result=confirm(events,c,options)
    if(result)c.valid.set(id,result)
  }
  const get=r=>cards.get(r.taskId)?.valid.get(r.attemptId)
  get.duplicateEnd=r=>cards.get(r.taskId)?.duplicateEnd.has(r.attemptId)
  return get
}
function clear(p){
  for(const k of fields)delete p[k]
  Object.assign(p,{effective:'unknown',turnSandbox:'unknown',turnNever:false})
}
function project(turn,get){
  const match=get(turn)
  if(match)Object.assign(turn,match.projection)
  else{
    // Prevent a bad projection from becoming eligible as a raw event on replay.
    if(!pending(turn))turn.permissionRejected=true
    clear(turn)
    if(get.duplicateEnd(turn))turn.permissionIssue='invalid_event_chain'
  }
}
function snapshotProof(a,get){
  const match=get(a)
  if(!a.proof&&!match&&!get.duplicateEnd(a))return
  const p={...a.proof}
  clear(p)
  delete p.permissionRejected
  delete p.permissionIssue
  if(get.duplicateEnd(a))p.permissionIssue='invalid_event_chain'
  if(match){
    const {turn,stop,projection}=match
    for(const k of ['configured','threadRequested','threadSandbox','threadNever','threadApproval','requested','requestNever'])p[k]=turn[k]
    Object.assign(p,projection,{endedAt:stop.at})
  }
  return p
}
module.exports={receiptHash,index,clear,project,snapshotProof,sha}
