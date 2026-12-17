'use strict'
// Process identity and process-tree reclamation for Windows.
// Win32 PIDs are reused, so every liveness decision compares CreationDate
// (converted to a UTC FILETIME string by the adapter) and every tree edge
// requires the child to have been created at or after its parent.
const {check,error,codeOf}=require('./errors')
const {assertWindows,defaultAdapter}=require('./adapters')

const startCache=new WeakMap()

// Windows CreationDate is normalised by the adapter to a UTC FILETIME
// digit string (unsigned 64-bit). Accept only integer timestamps in that
// range; malformed evidence must stay "unverified", never be compared as an
// opaque string that could look like a different PID incarnation.
const MAX_FILETIME=0xffffffffffffffffn
function normalizeStart(value){
  let raw
  if(typeof value==='number'){
    if(!Number.isSafeInteger(value)||value<=0)return null
    raw=String(value)
  }else if(typeof value==='string'){
    raw=value.trim()
    if(!raw||raw.length>64||!/^\d+$/.test(raw))return null
  }else{
    return null
  }
  let parsed
  try{parsed=BigInt(raw)}catch{return null}
  if(parsed<=0n||parsed>MAX_FILETIME)return null
  return parsed.toString()
}

function sameStart(a,b){
  const x=normalizeStart(a),y=normalizeStart(b)
  return x!==null&&y!==null&&x===y
}

function createdAfterOrSame(child,parent){
  const c=normalizeStart(child),p=normalizeStart(parent)
  if(c===null||p===null)return false
  return BigInt(c)>=BigInt(p)
}

function processStartOf(pid,adapter=defaultAdapter()){
  assertWindows(adapter)
  check(Number.isInteger(pid)&&pid>1,'INVALID_PID')
  const cacheCurrent=pid===process.pid
  if(cacheCurrent){
    const map=startCache.get(adapter)
    if(map?.has(pid))return map.get(pid)
  }
  let info
  try{info=adapter.processInfo(pid)}
  catch(e){throw error('PROCESS_UNKNOWN',e)}
  if(!info||info.pid!==pid)throw error('PROCESS_UNKNOWN')
  const start=normalizeStart(info.creationTime)
  if(!start)throw error('PROCESS_UNKNOWN')
  if(cacheCurrent){
    let map=startCache.get(adapter)
    if(!map){map=new Map();startCache.set(adapter,map)}
    map.set(pid,start)
  }
  return start
}

// Returns alive | gone | stale (PID was reused) | unverified | unknown.
// Query failures are never interpreted as "gone" or "stale".
function probeProcess(pid,expectedStart,adapter=defaultAdapter()){
  assertWindows(adapter)
  if(!Number.isInteger(pid)||pid<1)return {state:'unknown',reason:'INVALID_PID'}
  let info
  try{info=adapter.processInfo(pid)}
  catch(e){return {state:'unknown',reason:codeOf(e)}}
  if(!info)return {state:'gone'}
  if(info.pid!==pid)return {state:'unknown',reason:'PID_MISMATCH'}
  const actual=normalizeStart(info.creationTime)
  const expected=normalizeStart(expectedStart)
  if(!actual||!expected)return {state:'unverified',info}
  if(actual!==expected)return {state:'stale',info,actual}
  return {state:'alive',info,actual}
}

function snapshotProcesses(list){
  const byPid=new Map()
  for(const row of Array.isArray(list)?list:[]){
    if(!row||!Number.isInteger(row.pid)||row.pid<1)continue
    if(!Number.isInteger(row.parentPid)||row.parentPid<0)continue
    if(byPid.has(row.pid))continue
    byPid.set(row.pid,{
      pid:row.pid,parentPid:row.parentPid,
      creationTime:normalizeStart(row.creationTime),name:String(row.name||'')
    })
  }
  return byPid
}

// Returns verified descendants in post-order (children before parents) and
// the root itself last. Unrelated processes, processes whose creation time
// predates the parent (reused parent PID) and protected PIDs are excluded.
function collectTree(snapshot,rootPid,rootStart,{protectPids=[]}={}){
  const byPid=snapshotProcesses(snapshot)
  const root=byPid.get(rootPid)||null
  if(!root)return {present:false,changed:false,root:null,order:[],descendants:[],skipped:[]}
  if(rootStart!==undefined&&rootStart!==null&&!sameStart(root.creationTime,rootStart)){
    return {present:false,changed:true,root,order:[],descendants:[],skipped:[]}
  }
  const protect=new Set((protectPids||[]).filter(Number.isInteger))
  const children=new Map()
  for(const row of byPid.values()){
    if(row.pid===rootPid||row.parentPid===row.pid)continue
    if(!children.has(row.parentPid))children.set(row.parentPid,[])
    children.get(row.parentPid).push(row)
  }
  const skipped=[],valid=new Map(),seen=new Set([rootPid]),queue=[root]
  for(let head=0;head<queue.length;head++){
    const parent=queue[head],kids=[]
    for(const child of children.get(parent.pid)||[]){
      if(seen.has(child.pid))continue
      if(protect.has(child.pid)){
        seen.add(child.pid)
        skipped.push({pid:child.pid,parentPid:parent.pid,reason:'PROTECTED'})
        continue
      }
      if(!child.creationTime||!parent.creationTime){
        skipped.push({pid:child.pid,parentPid:parent.pid,reason:'CREATION_MISSING'})
        continue
      }
      if(!createdAfterOrSame(child.creationTime,parent.creationTime)){
        skipped.push({pid:child.pid,parentPid:parent.pid,reason:'CREATION_ORDER'})
        continue
      }
      seen.add(child.pid)
      kids.push(child)
      queue.push(child)
    }
    valid.set(parent.pid,kids)
  }
  const order=[],stack=[[root,false]]
  while(stack.length){
    const [node,expanded]=stack.pop()
    if(expanded){order.push(node);continue}
    stack.push([node,true])
    const kids=valid.get(node.pid)||[]
    for(let i=kids.length-1;i>=0;i--)stack.push([kids[i],false])
  }
  return {present:true,changed:false,root,order,descendants:order.slice(0,-1),skipped}
}

// Verified descendants of a root that may already be gone. Used after root
// termination to confirm no child/grandchild launched during shutdown was
// left alive. The root row itself is ignored (the PID may have been reused).
function remainingTree(snapshot,rootPid,rootStart,{protectPids=[]}={}){
  const byPid=snapshotProcesses(snapshot)
  const rootStartNorm=normalizeStart(rootStart)
  const protect=new Set((protectPids||[]).filter(Number.isInteger))
  const children=new Map()
  for(const row of byPid.values()){
    if(row.pid===rootPid||row.parentPid===row.pid)continue
    if(!children.has(row.parentPid))children.set(row.parentPid,[])
    children.get(row.parentPid).push(row)
  }
  const skipped=[],nodes=[],seen=new Set([rootPid])
  const queue=[{pid:rootPid,creationTime:rootStartNorm}]
  for(let head=0;head<queue.length;head++){
    const parent=queue[head]
    for(const child of children.get(parent.pid)||[]){
      if(seen.has(child.pid))continue
      if(protect.has(child.pid)){
        seen.add(child.pid)
        skipped.push({pid:child.pid,parentPid:parent.pid,reason:'PROTECTED'})
        continue
      }
      if(!child.creationTime||!parent.creationTime){
        skipped.push({pid:child.pid,parentPid:parent.pid,reason:'CREATION_MISSING'})
        continue
      }
      if(!createdAfterOrSame(child.creationTime,parent.creationTime)){
        skipped.push({pid:child.pid,parentPid:parent.pid,reason:'CREATION_ORDER'})
        continue
      }
      seen.add(child.pid)
      nodes.push(child)
      queue.push(child)
    }
  }
  return {nodes,skipped}
}

async function terminateTree({
  pid,processStart,adapter=defaultAdapter(),
  protectPids=[process.pid],timeoutMs=12000,pollMs=120,maxRounds=12,
  kill,verifyKill=true,sleep,now=Date.now
}={}){
  assertWindows(adapter)
  check(Number.isInteger(pid)&&pid>1,'INVALID_PID')
  const expected=normalizeStart(processStart)
  check(expected,'PROCESS_UNVERIFIED')
  const protect=new Set((protectPids||[]).map(Number).filter(Number.isInteger))
  if(protect.has(pid)||pid===process.pid)throw error('PROCESS_PROTECTED')
  const killFn=kill||(target=>adapter.killProcess(target))
  const sleepFn=sleep||(ms=>adapter.sleep(ms))
  const deadline=now()+timeoutMs
  const killed=[],skipped=[],errors=[]
  let rounds=0
  const noteSkipped=item=>{
    if(!skipped.some(x=>x.pid===item.pid&&x.reason===item.reason))skipped.push(item)
  }

  function killOne(node,isRoot){
    if(protect.has(node.pid)){
      skipped.push({pid:node.pid,reason:'PROTECTED'})
      return 'PROTECTED'
    }
    if(verifyKill!==false){
      let info
      try{info=adapter.processInfo(node.pid)}
      catch(e){
        errors.push({pid:node.pid,code:codeOf(e)})
        skipped.push({pid:node.pid,reason:'QUERY_FAILED'})
        return 'QUERY_FAILED'
      }
      if(!info){skipped.push({pid:node.pid,reason:'GONE'});return 'GONE'}
      if(!sameStart(info.creationTime,node.creationTime)){
        skipped.push({pid:node.pid,reason:'PROCESS_CHANGED'})
        return 'PROCESS_CHANGED'
      }
    }
    try{
      killFn(node.pid)
      killed.push({pid:node.pid,role:isRoot?'ROOT':'DESCENDANT'})
      return 'KILLED'
    }catch(e){
      if(e?.code==='ESRCH'){skipped.push({pid:node.pid,reason:'GONE'})}
      else{
        errors.push({pid:node.pid,code:codeOf(e)})
        skipped.push({pid:node.pid,reason:'KILL_FAILED'})
      }
      return 'KILL_FAILED'
    }
  }

  function readSnapshot(){
    try{return {snapshot:adapter.listProcesses()}}
    catch(e){
      const code=codeOf(e)
      errors.push({pid,code})
      return {error:code}
    }
  }

  function inspectRemaining(snapshot){
    const tree=remainingTree(snapshot,pid,expected,{protectPids:[...protect]})
    for(const item of tree.skipped)noteSkipped(item)
    let unverified=tree.skipped.some(x=>x.reason==='CREATION_MISSING')
    const remaining=[]
    for(const node of tree.nodes){
      let info
      try{info=adapter.processInfo(node.pid)}
      catch(e){
        errors.push({pid:node.pid,code:codeOf(e)})
        noteSkipped({pid:node.pid,parentPid:node.parentPid,reason:'QUERY_FAILED'})
        unverified=true
        continue
      }
      if(!info)continue
      if(info.pid!==node.pid){
        noteSkipped({pid:node.pid,parentPid:node.parentPid,reason:'PROCESS_CHANGED'})
        continue
      }
      if(!sameStart(info.creationTime,node.creationTime))continue
      remaining.push({pid:node.pid,parentPid:node.parentPid,creationTime:node.creationTime})
    }
    return {remaining,unverified}
  }

  function missingEvidence(tree){
    if(!tree.skipped.some(x=>x.reason==='CREATION_MISSING'))return false
    for(const item of tree.skipped)noteSkipped(item)
    return true
  }

  function absentResult(snapshot){
    const remain=inspectRemaining(snapshot)
    if(remain.unverified){
      return {
        ok:false,reason:'DESCENDANT_UNVERIFIED',killed,skipped,errors,rounds,
        rootGone:true,remaining:remain.remaining
      }
    }
    if(remain.remaining.length){
      return {
        ok:false,reason:'DESCENDANTS_REMAIN',killed,skipped,errors,rounds,
        rootGone:true,remaining:remain.remaining
      }
    }
    if(errors.length){
      return {ok:false,reason:'STOP_FAILED',killed,skipped,errors,rounds,rootGone:true}
    }
    return {ok:true,rootGone:true,killed,skipped,errors,rounds}
  }

  try{
    let rootNode=null
    while(rounds<maxRounds&&now()<deadline){
      rounds++
      const loaded=readSnapshot()
      if(loaded.error)return {ok:false,reason:loaded.error,killed,skipped,errors,rounds,rootGone:false}
      let tree=collectTree(loaded.snapshot,pid,expected,{protectPids:[...protect]})
      if(tree.changed)return {ok:false,reason:'PROCESS_CHANGED',killed,skipped,errors,rounds,rootGone:false}
      if(!tree.present)return absentResult(loaded.snapshot)
      for(const item of tree.skipped)noteSkipped(item)
      if(missingEvidence(tree)){
        return {ok:false,reason:'DESCENDANT_UNVERIFIED',killed,skipped,errors,rounds,rootGone:false}
      }
      if(tree.descendants.length){
        for(const node of tree.descendants)killOne(node,false)
        continue
      }
      // Confirm with a fresh snapshot right before killing the root so a
      // descendant spawned since the previous snapshot is observed and
      // reclaimed instead of being silently left alive.
      const confirmed=readSnapshot()
      if(confirmed.error)return {ok:false,reason:confirmed.error,killed,skipped,errors,rounds,rootGone:false}
      tree=collectTree(confirmed.snapshot,pid,expected,{protectPids:[...protect]})
      if(tree.changed)return {ok:false,reason:'PROCESS_CHANGED',killed,skipped,errors,rounds,rootGone:false}
      if(!tree.present)return absentResult(confirmed.snapshot)
      for(const item of tree.skipped)noteSkipped(item)
      if(missingEvidence(tree)){
        return {ok:false,reason:'DESCENDANT_UNVERIFIED',killed,skipped,errors,rounds,rootGone:false}
      }
      if(tree.descendants.length){
        for(const node of tree.descendants)killOne(node,false)
        continue
      }
      rootNode=tree.root
      break
    }
    if(!rootNode){
      const loaded=readSnapshot()
      if(loaded.error)return {ok:false,reason:loaded.error,killed,skipped,errors,rounds,rootGone:false}
      const tree=collectTree(loaded.snapshot,pid,expected,{protectPids:[...protect]})
      if(tree.changed)return {ok:false,reason:'PROCESS_CHANGED',killed,skipped,errors,rounds,rootGone:false}
      if(!tree.present)return absentResult(loaded.snapshot)
      for(const item of tree.skipped)noteSkipped(item)
      if(missingEvidence(tree)){
        return {ok:false,reason:'DESCENDANT_UNVERIFIED',killed,skipped,errors,rounds,rootGone:false}
      }
      rootNode=tree.root
    }
    killOne(rootNode,true)
    let rootGone=false
    for(;;){
      let info
      try{info=adapter.processInfo(pid)}
      catch(e){errors.push({pid,code:codeOf(e)});break}
      if(!info){rootGone=true;break}
      if(!sameStart(info.creationTime,expected)){rootGone=true;break}
      if(now()>=deadline)break
      await sleepFn(Math.min(pollMs,Math.max(10,deadline-now())))
    }
    if(!rootGone){
      return {
        ok:false,rootGone:false,
        reason:now()>=deadline?'TIMEOUT':'STOP_FAILED',
        killed,skipped,errors,rounds
      }
    }
    const post=readSnapshot()
    if(post.error){
      return {ok:false,rootGone:true,reason:post.error,killed,skipped,errors,rounds}
    }
    return absentResult(post.snapshot)
  }catch(e){
    return {ok:false,reason:codeOf(e),killed,skipped,errors,rounds,rootGone:false}
  }
}

async function terminatePid(pid,processStart,options={}){
  const adapter=options.adapter||defaultAdapter()
  assertWindows(adapter)
  check(Number.isInteger(pid)&&pid>1,'INVALID_PID')
  const expected=normalizeStart(processStart)
  check(expected,'PROCESS_UNVERIFIED')
  const info=adapter.processInfo(pid)
  if(!info)return {ok:true,killed:false,reason:'GONE'}
  if(!sameStart(info.creationTime,expected))return {ok:false,killed:false,reason:'PROCESS_CHANGED'}
  try{
    if(options.kill)options.kill(pid)
    else adapter.killProcess(pid)
    return {ok:true,killed:true}
  }catch(e){
    if(e?.code==='ESRCH')return {ok:true,killed:false,reason:'GONE'}
    return {ok:false,killed:false,reason:codeOf(e)}
  }
}

module.exports={
  normalizeStart,sameStart,createdAfterOrSame,processStartOf,probeProcess,
  snapshotProcesses,collectTree,remainingTree,terminateTree,terminatePid
}
