'use strict'
// Single-instance lock for Windows. Node has no O_EXLOCK on Windows, so the
// lock is an exclusively created (wx) private file containing an owner record
// {pid, processStart, instanceId, home, nonce}. A lock is only treated as
// stale after the recorded process is verified gone, or the PID is alive with
// a different CreationDate (PID reuse). Anything unverifiable fails closed as
// LOCK_UNCONFIRMED and the lock file is never deleted.
const path=require('node:path')
const {randomUUID,randomBytes}=require('node:crypto')
const {check,error}=require('./errors')
const paths=require('./paths')
const security=require('./security')
const {assertWindows,defaultAdapter}=require('./adapters')
const {probeProcess,processStartOf,normalizeStart}=require('./process')

const WAIT=new Int32Array(new SharedArrayBuffer(4))
function sleepSync(ms){Atomics.wait(WAIT,0,0,ms)}
const idPattern=/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,159}$/
const noncePattern=/^[a-f0-9]{32}$/

function validInstanceId(value){
  return typeof value==='string'&&idPattern.test(value)
}
function validateRecord(record){
  check(record&&typeof record==='object'&&!Array.isArray(record),'LOCK_UNCONFIRMED')
  check(record.version===1&&record.kind==='skylore-lock','LOCK_UNCONFIRMED')
  check(Number.isInteger(record.pid)&&record.pid>1&&record.pid<=0x7fffffff,'LOCK_UNCONFIRMED')
  check(validInstanceId(record.instanceId),'LOCK_UNCONFIRMED')
  check(typeof record.home==='string'&&record.home.length>0&&record.home.length<=32767&&!record.home.includes('\0'),'LOCK_UNCONFIRMED')
  check(record.processStart!==null&&record.processStart!==undefined&&
    (typeof record.processStart==='string'||typeof record.processStart==='number')&&
    normalizeStart(record.processStart)!==null,'LOCK_UNCONFIRMED')
  check(noncePattern.test(record.nonce||''),'LOCK_UNCONFIRMED')
  check(typeof record.createdAt==='number'&&Number.isFinite(record.createdAt)&&record.createdAt>0,'LOCK_UNCONFIRMED')
  return record
}

function validReapRecord(record){
  return Boolean(record&&typeof record==='object'&&!Array.isArray(record)&&
    record.version===1&&record.kind==='skylore-reap'&&
    Number.isInteger(record.pid)&&record.pid>1&&record.pid<=0x7fffffff&&
    validInstanceId(record.instanceId)&&
    record.processStart!==null&&record.processStart!==undefined&&
    (typeof record.processStart==='string'||typeof record.processStart==='number')&&
    normalizeStart(record.processStart)!==null&&
    typeof record.staleNonce==='string'&&noncePattern.test(record.staleNonce)&&
    typeof record.nonce==='string'&&noncePattern.test(record.nonce)&&
    typeof record.createdAt==='number'&&Number.isFinite(record.createdAt)&&record.createdAt>0)
}

// Stale takeover is serialized by a claim file whose name is scoped to the
// stale record nonce and whose generation number only increases. Creation of a
// claim is an atomic hard link (EEXIST for losers), and a new generation may
// only be created when the previous claimant is verified gone/PID-reused.
// Only the unique latest claimant renames the stale lock; after that rename no
// live contender can ever match the old raw record again, so a newly published
// lock is never moved or deleted by a lagging competitor.
function latestReapClaim({dir,prefix,staleNonce,adapter}){
  const fs=adapter.fs
  let names
  try{names=fs.readdirSync(dir)}
  catch(e){if(e.code==='ENOENT')return null;throw error('LOCK_UNCONFIRMED',e)}
  let latest=null
  for(const name of names){
    if(!name.startsWith(prefix))continue
    const tail=name.slice(prefix.length)
    if(!/^[0-9]{1,9}$/.test(tail))continue
    const generation=Number(tail)
    if(!Number.isInteger(generation)||generation<1)continue
    const file=adapter.path.join(dir,name)
    if(!security.regular(file,false,{adapter,code:'LOCK_UNCONFIRMED'}))throw error('LOCK_UNCONFIRMED')
    const st=fs.lstatSync(file)
    if(st.size>16384)throw error('LOCK_UNCONFIRMED')
    let raw
    try{raw=fs.readFileSync(file,'utf8')}catch{throw error('LOCK_UNCONFIRMED')}
    let record
    try{record=JSON.parse(raw)}catch{throw error('LOCK_UNCONFIRMED')}
    if(!validReapRecord(record)||record.staleNonce!==staleNonce)throw error('LOCK_UNCONFIRMED')
    if(!latest||generation>latest.generation)latest={generation,file,record,raw}
  }
  return latest
}

function publishReapClaim({dir,prefix,generation,record,adapter}){
  const fs=adapter.fs
  const claimFile=adapter.path.join(dir,prefix+generation)
  const raw=JSON.stringify(record)
  const tmp=adapter.path.join(dir,'.'+prefix+generation+'.'+randomUUID()+'.tmp')
  let fd
  let linked=false
  try{
    fd=fs.openSync(tmp,'wx',0o600)
    try{
      fs.writeFileSync(fd,raw)
      fs.fsyncSync(fd)
    }finally{fs.closeSync(fd);fd=undefined}
    adapter.hardenAcl(tmp,{kind:'file'})
    security.verifyAcl(adapter.readAcl(tmp),{userSid:adapter.userSid(),code:'LOCK_UNCONFIRMED',kind:'file'})
    const st=fs.lstatSync(tmp)
    check(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1,'LOCK_UNCONFIRMED')
    try{fs.linkSync(tmp,claimFile);linked=true}
    catch(e){if(e.code!=='EEXIST')throw error('LOCK_UNCONFIRMED',e)}
  }finally{
    if(fd!==undefined&&fd!==null)try{fs.closeSync(fd)}catch{}
    try{fs.rmSync(tmp,{force:true})}catch{}
  }
  return linked
}

function reapStale({lockFile,stale,adapter,pid,instanceId,processStart,now,waitMs=4000,intervalMs=25}){
  const fs=adapter.fs
  const staleNonce=stale.record.nonce
  const dir=adapter.path.dirname(lockFile)
  const prefix=adapter.path.basename(lockFile)+'.reap-'+staleNonce+'-'
  const spins=Math.max(1,Math.ceil(waitMs/Math.max(1,intervalMs)))
  for(let spin=0;spin<spins;spin++){
    let loaded
    try{loaded=readLock(lockFile,{adapter})}
    catch(e){
      if(e.code==='LOCK_UNCONFIRMED'||e.code==='UNSAFE_LOCK'){sleepSync(intervalMs);continue}
      throw e
    }
    if(!loaded)return 'gone'
    if(loaded.raw!==stale.raw)return 'changed'
    const latest=latestReapClaim({dir,prefix,staleNonce,adapter})
    if(latest){
      const probe=probeProcess(latest.record.pid,latest.record.processStart,adapter)
      if(probe.state==='alive'){sleepSync(intervalMs);continue}
      if(probe.state!=='gone'&&probe.state!=='stale')throw error('LOCK_UNCONFIRMED')
    }
    const generation=latest?latest.generation+1:1
    const claimRecord={
      version:1,kind:'skylore-reap',pid,instanceId,processStart,
      staleNonce,createdAt:now(),nonce:randomBytes(16).toString('hex')
    }
    if(!publishReapClaim({dir,prefix,generation,record:claimRecord,adapter})){
      sleepSync(intervalMs);continue
    }
    // Re-check immediately before moving the stale lock. Under this protocol
    // no other live contender can rename lockFile while the same stale record
    // is present, and a newer lock has a different raw record.
    let confirm
    try{confirm=readLock(lockFile,{adapter})}
    catch(e){throw error('LOCK_UNCONFIRMED',e)}
    if(!confirm)return 'gone'
    if(confirm.raw!==stale.raw)return 'changed'
    const orphan=lockFile+'.orphan-'+randomUUID()
    try{fs.renameSync(lockFile,orphan)}
    catch(e){
      if(e.code==='ENOENT')return 'gone'
      throw error('LOCK_UNCONFIRMED',e)
    }
    return 'reaped'
  }
  throw error('LOCK_UNCONFIRMED')
}

function readLock(file,{adapter=defaultAdapter()}={}){
  assertWindows(adapter)
  if(!security.regular(file,true,{adapter,code:'UNSAFE_LOCK'}))return null
  const st=adapter.fs.lstatSync(file)
  if(st.size>16384)throw error('LOCK_UNCONFIRMED')
  let raw
  try{raw=adapter.fs.readFileSync(file,'utf8')}
  catch{throw error('LOCK_UNCONFIRMED')}
  let record
  try{record=JSON.parse(raw)}
  catch{throw error('LOCK_UNCONFIRMED')}
  validateRecord(record)
  return {file,raw,record}
}

function canonicalLockFile(file,adapter){
  check(typeof file==='string'&&file.length>0&&!file.includes('\0'),'INVALID_PATH')
  check(adapter.path.isAbsolute(file),'INVALID_PATH')
  const dir=security.privateDir(adapter.path.dirname(file),{create:false,adapter})
  return adapter.path.join(dir,adapter.path.basename(file))
}

function inspectLock(file,{adapter=defaultAdapter()}={}){
  assertWindows(adapter)
  const lockFile=canonicalLockFile(file,adapter)
  const loaded=readLock(lockFile,{adapter})
  if(!loaded)return {file:lockFile,missing:true,record:null,probe:{state:'gone'}}
  const probe=probeProcess(loaded.record.pid,loaded.record.processStart,adapter)
  return {file:lockFile,missing:false,record:loaded.record,raw:loaded.raw,probe}
}

// Validate a controller endpoint against the instance lock before a client
// sends any credentials. A missing controller lock, or a verified-dead /
// PID-reused controller, is OFFLINE so callers can start a fresh instance.
// Lock fields that disagree with the endpoint are rejected as UNSAFE_ENDPOINT;
// an unverifiable process query fails closed as LOCK_UNCONFIRMED.
function verifyController({home,instanceId,pid,adapter=defaultAdapter()}={}){
  assertWindows(adapter)
  const resolved=security.privateDir(home,{create:false,adapter})
  const file=adapter.path.join(resolved,'controller.lock')
  let loaded
  try{loaded=readLock(file,{adapter})}
  catch(e){
    if(e.code==='UNSAFE_LOCK'||e.code==='LOCK_UNCONFIRMED')throw e
    throw error('LOCK_UNCONFIRMED',e)
  }
  if(!loaded)throw error('OFFLINE')
  const {record,raw}=loaded
  const pathPlatform=paths.platformFor(adapter)
  check(paths.samePath(record.home,resolved,{platform:pathPlatform}),'UNSAFE_ENDPOINT')
  if(instanceId!==undefined)check(record.instanceId===instanceId,'UNSAFE_ENDPOINT')
  if(pid!==undefined)check(record.pid===pid,'UNSAFE_ENDPOINT')
  const probe=probeProcess(record.pid,record.processStart,adapter)
  if(probe.state==='gone'||probe.state==='stale')throw error('OFFLINE')
  check(probe.state==='alive','LOCK_UNCONFIRMED')
  return {file,record,raw,probe}
}

function acquire({
  file,home,instanceId=randomUUID(),adapter=defaultAdapter(),
  pid=process.pid,processStart,now=Date.now,retries=4,retryDelayMs=25,
  reapWaitMs=4000
}={}){
  assertWindows(adapter)
  const fs=adapter.fs
  check(typeof file==='string'&&file.length>0&&!file.includes('\0'),'INVALID_PATH')
  check(validInstanceId(instanceId),'INVALID_INSTANCE')
  const lockHome=home||adapter.path.dirname(file)
  check(typeof lockHome==='string'&&lockHome.length>0&&!lockHome.includes('\0'),'INVALID_HOME')
  const lockFile=canonicalLockFile(file,adapter)
  const start=processStart!==undefined?normalizeStart(processStart):processStartOf(pid,adapter)
  check(start,'PROCESS_UNKNOWN')
  const pathPlatform=paths.platformFor(adapter)

  function inspectExisting(){
    let lastError
    for(let attempt=0;attempt<=retries;attempt++){
      let loaded
      try{loaded=readLock(lockFile,{adapter})}
      catch(e){
        if((e.code==='UNSAFE_LOCK'||e.code==='LOCK_UNCONFIRMED')&&attempt<retries){
          lastError=e;sleepSync(retryDelayMs);continue
        }
        throw e
      }
      if(!loaded)return {missing:true}
      const {record,raw}=loaded
      check(paths.samePath(record.home,lockHome,{platform:pathPlatform}),'LOCK_UNCONFIRMED')
      const probe=probeProcess(record.pid,record.processStart,adapter)
      if(probe.state==='alive')throw error('LOCKED')
      if(probe.state==='gone'||probe.state==='stale')return {stale:true,record,raw,probe}
      // unverified / unknown: leave the lock untouched
      throw error('LOCK_UNCONFIRMED')
    }
    throw lastError||error('LOCK_UNCONFIRMED')
  }

  for(let attempt=0;attempt<16;attempt++){
    const record={
      version:1,kind:'skylore-lock',pid,instanceId,home:lockHome,
      processStart:start,createdAt:now(),nonce:randomBytes(16).toString('hex')
    }
    const raw=JSON.stringify(record)
    const tmp=path.join(path.dirname(lockFile),'.'+path.basename(lockFile)+'.'+randomUUID()+'.tmp')
    let fd
    let rawPublished=false
    try{
      // Build and harden the complete record under a temporary name first,
      // then publish it with an atomic hard link (fails EEXIST if owned).
      // Concurrent readers therefore never observe an unhardened or partial
      // lock file, and only one publisher can win.
      fd=fs.openSync(tmp,'wx',0o600)
      try{
        fs.writeFileSync(fd,raw)
        fs.fsyncSync(fd)
      }finally{
        fs.closeSync(fd);fd=undefined
      }
      adapter.hardenAcl(tmp,{kind:'file'})
      security.verifyAcl(adapter.readAcl(tmp),{userSid:adapter.userSid(),code:'UNSAFE_LOCK',kind:'file'})
      const tmpStat=fs.lstatSync(tmp)
      check(tmpStat.isFile()&&!tmpStat.isSymbolicLink()&&tmpStat.nlink===1,'UNSAFE_LOCK')
      let exists=false
      try{fs.linkSync(tmp,lockFile)}
      catch(e){
        if(e.code==='EEXIST')exists=true
        else throw error('LOCK_PUBLISH_FAILED',e)
      }
      try{fs.rmSync(tmp,{force:true})}catch{}
      if(exists){
        const existing=inspectExisting()
        if(existing.missing)continue
        if(existing.stale){
          reapStale({
            lockFile,stale:existing,adapter,pid,instanceId,processStart:start,now,
            waitMs:reapWaitMs,intervalMs:retryDelayMs
          })
          continue
        }
        throw error('LOCKED')
      }
      rawPublished=true
    }finally{
      if(fd!==undefined&&fd!==null)try{fs.closeSync(fd)}catch{}
      if(!rawPublished)try{fs.rmSync(tmp,{force:true})}catch{}
    }
    let released=false
    function release(){
      if(released)return true
      let current
      try{current=fs.readFileSync(lockFile,'utf8')}
      catch(e){
        if(e.code==='ENOENT'){released=true;return true}
        return false
      }
      if(current!==raw)return false
      let st
      try{st=fs.lstatSync(lockFile)}
      catch(e){if(e.code==='ENOENT'){released=true;return true}return false}
      if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1)return false
      try{fs.unlinkSync(lockFile)}
      catch(e){if(e.code!=='ENOENT')return false}
      released=true
      return true
    }
    release.quiet=()=>{try{return release()}catch{return false}}
    release.lockFile=lockFile
    release.record=record
    release.raw=raw
    return {file:lockFile,record,raw,release}
  }
  throw error('LOCK_UNCONFIRMED')
}

function exclusively(file,{adapter=defaultAdapter(),home,instanceId=randomUUID(),processStart}={}={}){
  const lock=acquire({file,home,instanceId,adapter,processStart})
  return lock.release
}

function attachExitCleanup(lock){
  const release=typeof lock==='function'?lock:lock.release
  process.once('exit',()=>release.quiet())
  return lock
}

// Reclaim a project-store residue (for example team-v2.json.lock) only when
// the prior owner record and file content prove the same store identity and
// the recorded process is verified gone/PID-reused. Live or unverifiable
// owners (including PIDs without CreationDate evidence) fail closed.
function reclaimResidue({
  file,prior,identity,expectedContent,processStart,
  adapter=defaultAdapter(),retries=0,retryDelayMs=25
}){
  assertWindows(adapter)
  const fs=adapter.fs
  const lockFile=canonicalLockFile(file,adapter)
  let st
  try{st=fs.lstatSync(lockFile,{throwIfNoEntry:false})}
  catch{st=null}
  if(!st)return null
  let lastError
  for(let attempt=0;attempt<=retries;attempt++){
    try{
      security.regular(lockFile,false,{adapter,code:'LOCK_UNCONFIRMED'})
      const content=fs.readFileSync(lockFile,'utf8')
      check(content===String(expectedContent),'LOCK_UNCONFIRMED')
      check(prior&&typeof prior==='object'&&!Array.isArray(prior),'LOCK_UNCONFIRMED')
      check(typeof identity==='string'&&identity.length>0&&prior.identity===identity,'LOCK_UNCONFIRMED')
      check(Number.isInteger(prior.pid)&&prior.pid>1&&prior.pid<=0x7fffffff,'LOCK_UNCONFIRMED')
      const expected=normalizeStart(processStart??prior.processStart)
      if(expected){
        const probe=probeProcess(prior.pid,expected,adapter)
        if(probe.state==='alive'||probe.state==='unverified'||probe.state==='unknown')throw error('LOCK_UNCONFIRMED')
        // gone or stale (PID reused) both prove the recorded owner is gone
      }else{
        let info
        try{info=adapter.processInfo(prior.pid)}
        catch{throw error('LOCK_UNCONFIRMED')}
        if(info)throw error('LOCK_UNCONFIRMED')
      }
      const orphan=lockFile+'.orphan-'+randomUUID()
      try{fs.renameSync(lockFile,orphan)}
      catch(e){
        if(e.code==='ENOENT')return null
        throw error('LOCK_UNCONFIRMED',e)
      }
      return orphan
    }catch(e){
      lastError=e
      if((e.code==='LOCK_UNCONFIRMED'||e.code==='UNSAFE_LOCK')&&attempt<retries){
        sleepSync(retryDelayMs);continue
      }
      throw e
    }
  }
  throw lastError||error('LOCK_UNCONFIRMED')
}

module.exports={
  acquire,exclusively,attachExitCleanup,inspectLock,readLock,validateRecord,
  verifyController,reclaimResidue,validInstanceId,sleepSync
}
