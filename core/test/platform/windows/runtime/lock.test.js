'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {spawn}=require('node:child_process')
const path=require('node:path')
const {fs,runtime,createSimulatedAdapter,tempDir,makeHome,setSimulatedAcl}=require('./support.cjs')
const lock=runtime.lock
const codeOf=runtime.errors.codeOf
const fixture=path.join(__dirname,'fixtures','lock-holder.cjs')

function rig(t){
  const {adapter,table,sid}=createSimulatedAdapter()
  const home=makeHome(t,adapter)
  const file=path.join(home,'controller.lock')
  return {adapter,table,sid,home,file}
}

test('lock acquire/release creates a private record and is idempotent',t=>{
  const {adapter,home,file}=rig(t)
  const acquired=lock.acquire({file,home,instanceId:'inst-a',adapter,now:()=>1000})
  assert.equal(acquired.file,file)
  assert.equal(acquired.record.instanceId,'inst-a')
  assert.equal(acquired.record.processStart,'1000')
  assert.equal(adapter.readAcl(file).protected,true)
  assert.deepEqual(lock.readLock(file,{adapter}).record,acquired.record)
  const inspected=lock.inspectLock(file,{adapter})
  assert.equal(inspected.missing,false)
  assert.equal(inspected.probe.state,'alive')
  assert.equal(lock.validateRecord(acquired.record),acquired.record)
  assert.equal(acquired.release(),true)
  assert.equal(fs.existsSync(file),false)
  assert.equal(acquired.release(),true)
  assert.equal(fs.existsSync(file),false)
  const again=lock.acquire({file,home,instanceId:'inst-b',adapter})
  assert.equal(again.record.instanceId,'inst-b')
  assert.equal(again.release(),true)
})

test('concurrent acquire fails with LOCKED and never modifies the live lock',t=>{
  const {adapter,home,file}=rig(t)
  const first=lock.acquire({file,home,instanceId:'inst-a',adapter})
  const raw=fs.readFileSync(file,'utf8')
  assert.throws(()=>lock.acquire({file,home,instanceId:'inst-b',adapter}),{code:'LOCKED'})
  assert.equal(fs.readFileSync(file,'utf8'),raw)
  assert.equal(first.release(),true)
  const second=lock.acquire({file,home,instanceId:'inst-b',adapter})
  assert.equal(second.release(),true)
})

test('a dead recorded owner is verified stale, preserved as orphan, and reclaimed',t=>{
  const {adapter,table,home,file}=rig(t)
  table.add(50100,{creationTime:'2000'})
  const old=lock.acquire({file,home,instanceId:'old',adapter,pid:50100,processStart:'2000'})
  const oldRaw=old.raw
  assert.throws(()=>lock.acquire({file,home,instanceId:'probe',adapter}),{code:'LOCKED'})
  table.remove(50100)
  const next=lock.acquire({file,home,instanceId:'new',adapter})
  assert.equal(next.record.instanceId,'new')
  const orphans=fs.readdirSync(home).filter(name=>name.startsWith('controller.lock.orphan-'))
  assert.equal(orphans.length,1)
  assert.equal(fs.readFileSync(path.join(home,orphans[0]),'utf8'),oldRaw)
  // The stale owner's release must not remove the new valid lock.
  assert.equal(old.release(),false)
  assert.equal(fs.readFileSync(file,'utf8'),next.raw)
  assert.equal(next.release(),true)
})

test('a reused PID with a different CreationDate is stale, not a live owner',t=>{
  const {adapter,table,home,file}=rig(t)
  table.add(50101,{creationTime:'3000'})
  const old=lock.acquire({file,home,instanceId:'old',adapter,pid:50101,processStart:'2000'})
  const next=lock.acquire({file,home,instanceId:'new',adapter})
  assert.equal(next.record.instanceId,'new')
  assert.equal(fs.readdirSync(home).filter(x=>x.includes('.orphan-')).length,1)
  assert.equal(old.release(),false)
  assert.equal(next.release(),true)
})

test('live owner and unverifiable states fail closed without deleting valid locks',t=>{
  const {adapter,table,home,file}=rig(t)
  table.add(50102,{creationTime:'4000'})
  const live=lock.acquire({file,home,instanceId:'live',adapter,pid:50102,processStart:'4000'})
  const raw=fs.readFileSync(file,'utf8')
  assert.throws(()=>lock.acquire({file,home,instanceId:'other',adapter,retries:0}),{code:'LOCKED'})
  assert.equal(fs.readFileSync(file,'utf8'),raw)
  assert.equal(live.release(),true)

  // Record without CreationDate evidence cannot prove liveness or staleness.
  const missing=JSON.stringify({
    version:1,kind:'skylore-lock',pid:50102,instanceId:'legacy',home,
    createdAt:1,nonce:'a'.repeat(32)
  })
  fs.writeFileSync(file,missing)
  assert.throws(()=>lock.acquire({file,home,instanceId:'new',adapter,retries:0}),{code:'LOCK_UNCONFIRMED'})
  assert.equal(fs.readFileSync(file,'utf8'),missing)

  // A process query failure is unknown, never "gone".
  fs.unlinkSync(file)
  table.add(50103,{creationTime:'5000'})
  const old=lock.acquire({file,home,instanceId:'old',adapter,pid:50103,processStart:'5000'})
  const originalInfo=adapter.processInfo
  adapter.processInfo=pid=>{
    if(pid===50103)throw runtime.error('PS_FAILED')
    return originalInfo(pid)
  }
  const oldRaw=fs.readFileSync(file,'utf8')
  assert.throws(()=>lock.acquire({file,home,instanceId:'new',adapter,retries:0}),{code:'LOCK_UNCONFIRMED'})
  assert.equal(fs.readFileSync(file,'utf8'),oldRaw)
  assert.equal(old.release(),true)
  adapter.processInfo=originalInfo

  // Corrupt content and a mismatched home both fail closed.
  const corrupt='{not-json'
  fs.writeFileSync(file,corrupt)
  assert.throws(()=>lock.acquire({file,home,instanceId:'new',adapter,retries:0}),{code:'LOCK_UNCONFIRMED'})
  assert.equal(fs.readFileSync(file,'utf8'),corrupt)

  const otherHome=makeHome(t,adapter,'另一个 家')
  const wrong=JSON.stringify({
    version:1,kind:'skylore-lock',pid:50102,instanceId:'wrong-home',home:otherHome,
    processStart:'4000',createdAt:1,nonce:'b'.repeat(32)
  })
  fs.writeFileSync(file,wrong)
  assert.throws(()=>lock.acquire({file,home,instanceId:'new',adapter,retries:0}),{code:'LOCK_UNCONFIRMED'})
  assert.equal(fs.readFileSync(file,'utf8'),wrong)
})

test('verifyController checks lock home, instance, PID and CreationDate before credentials',t=>{
  const {adapter,table,home,file}=rig(t)
  assert.throws(()=>lock.verifyController({
    home,instanceId:'inst-a',pid:process.pid,adapter
  }),{code:'OFFLINE'})
  table.add(50120,{creationTime:'2000'})
  const held=lock.acquire({file,home,instanceId:'inst-a',adapter,pid:50120,processStart:'2000'})
  assert.equal(lock.verifyController({
    home,instanceId:'inst-a',pid:50120,adapter
  }).record.instanceId,'inst-a')
  assert.throws(()=>lock.verifyController({
    home,instanceId:'inst-b',pid:50120,adapter
  }),{code:'UNSAFE_ENDPOINT'})
  assert.throws(()=>lock.verifyController({
    home,instanceId:'inst-a',pid:50121,adapter
  }),{code:'UNSAFE_ENDPOINT'})
  // A reused PID with a different CreationDate is a dead controller.
  table.add(50120,{creationTime:'3000'})
  assert.throws(()=>lock.verifyController({
    home,instanceId:'inst-a',pid:50120,adapter
  }),{code:'OFFLINE'})
  table.add(50120,{creationTime:'2000'})
  const original=adapter.processInfo
  adapter.processInfo=pid=>{
    if(pid===50120)throw runtime.error('PS_FAILED')
    return original(pid)
  }
  assert.throws(()=>lock.verifyController({
    home,instanceId:'inst-a',pid:50120,adapter
  }),{code:'LOCK_UNCONFIRMED'})
  adapter.processInfo=original
  assert.equal(held.release(),true)
  assert.throws(()=>lock.verifyController({
    home,instanceId:'inst-a',pid:50120,adapter
  }),{code:'OFFLINE'})
  // A lock record claiming another home is never accepted for this home.
  const other=makeHome(t,adapter,'另一个 家 2')
  const wrong=lock.acquire({file,home:other,instanceId:'inst-a',adapter,pid:50120,processStart:'2000'})
  assert.throws(()=>lock.verifyController({
    home,instanceId:'inst-a',pid:50120,adapter
  }),{code:'UNSAFE_ENDPOINT'})
  assert.equal(wrong.release(),true)
})

test('an unsafe lock file fails with UNSAFE_LOCK and is not removed',t=>{
  const {adapter,home,file}=rig(t)
  const held=lock.acquire({file,home,instanceId:'held',adapter})
  setSimulatedAcl(adapter,file,{protected:false})
  assert.throws(()=>lock.acquire({file,home,instanceId:'other',adapter,retries:0}),{code:'UNSAFE_LOCK'})
  assert.equal(fs.existsSync(file),true)
  assert.equal(adapter.readAcl(file).protected,false)
  setSimulatedAcl(adapter,file,{protected:true})
  assert.equal(held.release(),true)
})

test('release never deletes another instance lock or a still-live lock after a lost race',t=>{
  const {adapter,home,file}=rig(t)
  const a=lock.acquire({file,home,instanceId:'a',adapter})
  fs.unlinkSync(file)
  const b=lock.acquire({file,home,instanceId:'b',adapter})
  assert.equal(a.release(),false)
  assert.equal(fs.readFileSync(file,'utf8'),b.raw)
  assert.equal(b.release(),true)
  // Double release of an already released lock cannot touch a later owner.
  const c=lock.acquire({file,home,instanceId:'c',adapter})
  assert.equal(c.release(),true)
  const d=lock.acquire({file,home,instanceId:'d',adapter})
  assert.equal(c.release(),true)
  assert.equal(fs.readFileSync(file,'utf8'),d.raw)
  assert.equal(d.release(),true)
})

test('store residue is reclaimed only with matching identity, content and verified dead owner',t=>{
  const {adapter,table,home}=rig(t)
  const residue=path.join(home,'team-v2.json.lock')
  const identity='dev/ino-1'
  table.add(50110,{creationTime:'6000'})
  fs.writeFileSync(residue,'50110')
  const prior={pid:50110,identity,processStart:'6000'}
  assert.throws(()=>lock.reclaimResidue({file:residue,prior,identity,expectedContent:'50110',adapter,retries:0}),{code:'LOCK_UNCONFIRMED'})
  assert.equal(fs.existsSync(residue),true)

  assert.throws(()=>lock.reclaimResidue({file:residue,prior:{...prior,identity:'other'},identity,expectedContent:'50110',adapter,retries:0}),{code:'LOCK_UNCONFIRMED'})
  assert.throws(()=>lock.reclaimResidue({file:residue,prior,identity,expectedContent:'99999',adapter,retries:0}),{code:'LOCK_UNCONFIRMED'})

  // Same live PID but different CreationDate means the original owner died.
  table.add(50110,{creationTime:'7000'})
  const orphan=lock.reclaimResidue({file:residue,prior,identity,expectedContent:'50110',adapter,retries:0})
  assert.equal(fs.existsSync(residue),false)
  assert.equal(fs.readFileSync(orphan,'utf8'),'50110')
  assert.equal(path.dirname(orphan),home)

  // Without CreationDate evidence, a live PID stays unconfirmed and a dead
  // PID with no process entry can be reclaimed.
  fs.writeFileSync(residue,'50111')
  table.add(50111,{creationTime:'8000'})
  assert.throws(()=>lock.reclaimResidue({file:residue,prior:{pid:50111,identity},identity,expectedContent:'50111',adapter,retries:0}),{code:'LOCK_UNCONFIRMED'})
  table.remove(50111)
  const orphan2=lock.reclaimResidue({file:residue,prior:{pid:50111,identity},identity,expectedContent:'50111',adapter,retries:0})
  assert.ok(orphan2&&fs.existsSync(orphan2))
})

test('exclusively binds a release function and attachExitCleanup is safe',t=>{
  const {adapter,home,file}=rig(t)
  const release=lock.exclusively(file,{adapter,home,instanceId:'exclusive'})
  assert.equal(typeof release,'function')
  assert.equal(typeof release.quiet,'function')
  assert.equal(release(),true)
  assert.equal(lock.attachExitCleanup({release}).release.quiet(),true)
})

test('multiple OS processes race for the same lock: exactly one owner wins',async t=>{
  const {adapter,home,file}=rig(t)
  const barrier=tempDir(t,'skylore-barrier-')
  const children=[]
  const ids=['r1','r2','r3','r4']
  const run=(instanceId)=>new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,[fixture,'sim-race',file,instanceId,'800',barrier],{
      stdio:['ignore','pipe','pipe']
    })
    let out='',err=''
    child.stdout.on('data',b=>{out+=b})
    child.stderr.on('data',b=>{err+=b})
    child.on('error',reject)
    child.on('close',()=>{
      try{resolve({...JSON.parse(out.trim().split(/\r?\n/).pop()),stderr:err})}
      catch(e){reject(new Error('bad child output '+JSON.stringify({out,err})))}
    })
    children.push(child)
  })
  const started=Promise.all(ids.map(run))
  const deadline=Date.now()+8000
  while(ids.some(id=>!fs.existsSync(path.join(barrier,'ready-'+id)))&&Date.now()<deadline){
    await new Promise(resolve=>setTimeout(resolve,5))
  }
  assert.equal(ids.every(id=>fs.existsSync(path.join(barrier,'ready-'+id))),true)
  fs.writeFileSync(path.join(barrier,'go'),'1')
  const results=await started
  const winners=results.filter(r=>r.ok)
  const losers=results.filter(r=>!r.ok)
  assert.equal(winners.length,1,JSON.stringify(results))
  assert.equal(losers.length,3)
  for(const loser of losers)assert.equal(loser.code,'LOCKED')
  assert.equal(fs.existsSync(file),false)
  // Lock is free again after the holder released.
  const after=lock.acquire({file,home,instanceId:'after',adapter})
  assert.equal(after.release(),true)
  t.after(()=>{for(const child of children)try{child.kill('SIGKILL')}catch{}})
  assert.equal(codeOf(new Error('x')),'LOCAL_FAILURE')
})

test('concurrent stale takeover: only one OS process wins and a new live lock is never moved',async t=>{
  const {adapter,home,file}=rig(t)
  const stale=lock.acquire({
    file,home,instanceId:'stale-owner',adapter,pid:50300,processStart:'2000'
  })
  const staleRaw=stale.raw
  const barrier=tempDir(t,'skylore-stale-barrier-')
  const children=[]
  const spawnContender=id=>new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,[fixture,'sim-stale-race',file,id,'900',barrier,'50300'],{
      stdio:['ignore','pipe','pipe']
    })
    children.push(child)
    let out='',err='',settled=false
    child.stderr.on('data',b=>{err+=b})
    child.stdout.on('data',b=>{
      if(settled)return
      out+=b
      const index=out.indexOf('\n')
      if(index<0)return
      settled=true
      try{resolve({...JSON.parse(out.slice(0,index).trim()),child,stderr:()=>err})}
      catch(e){reject(new Error('bad child output '+JSON.stringify({out,err})))}
    })
    child.on('error',reject)
    child.on('close',code=>{
      if(settled)return
      settled=true
      reject(new Error('child exited '+code+' before lock result '+JSON.stringify({out,err})))
    })
  })
  const pending=['s1','s2'].map(spawnContender)
  const deadline=Date.now()+8000
  while(['s1','s2'].some(id=>!fs.existsSync(path.join(barrier,'ready-'+id)))&&Date.now()<deadline){
    await new Promise(resolve=>setTimeout(resolve,5))
  }
  assert.equal(['s1','s2'].every(id=>fs.existsSync(path.join(barrier,'ready-'+id))),true)
  fs.writeFileSync(path.join(barrier,'go'),'1')
  const results=await Promise.all(pending)
  const winners=results.filter(r=>r.ok)
  const losers=results.filter(r=>!r.ok)
  assert.equal(winners.length,1,JSON.stringify(results.map(r=>({ok:r.ok,code:r.code}))))
  assert.equal(losers.length,1)
  assert.equal(losers[0].code,'LOCKED')
  // Fixture argv[7] supplies the stale PID; its holder is verified gone
  // (original owner exited), not a reused live PID.
  assert.equal(winners[0].staleOwnerGone,true)
  assert.equal(winners[0].stalePid,50300)

  // While the winner still holds its lock, the live controller.lock must be
  // the winner's record (never moved to an orphan) and the stale record must
  // be preserved exactly once.
  const holder=winners[0]
  const live=lock.readLock(file,{adapter})
  assert.equal(live.record.instanceId,holder.record.instanceId)
  assert.equal(live.record.pid,holder.pid)
  const orphans=fs.readdirSync(home).filter(name=>name.startsWith('controller.lock.orphan-'))
  assert.equal(orphans.length,1)
  assert.equal(fs.readFileSync(path.join(home,orphans[0]),'utf8'),staleRaw)

  await Promise.all(results.map(r=>new Promise(resolve=>{
    if(r.child.exitCode!==null||r.child.signalCode!==null)return resolve()
    r.child.once('close',resolve)
  })))
  assert.equal(fs.existsSync(file),false)
  t.after(()=>{for(const child of children)try{child.kill('SIGKILL')}catch{}})
})

test('a lock with malformed CreationDate evidence is never treated as stale or reclaimed',t=>{
  const {adapter,table,home,file}=rig(t)
  table.add(50130,{creationTime:'5000'})
  const base={
    version:1,kind:'skylore-lock',pid:50130,instanceId:'live',home,
    createdAt:1,nonce:'c'.repeat(32)
  }
  for(const bad of ['not-a-filetime','1e5','-1','0x10','','  ','１２３','99999999999999999999999']){
    const raw=JSON.stringify({...base,processStart:bad})
    fs.writeFileSync(file,raw)
    assert.equal(runtime.process.probeProcess(50130,bad,adapter).state,'unverified',bad)
    assert.throws(()=>lock.acquire({file,home,instanceId:'new',adapter,retries:0}),{code:'LOCK_UNCONFIRMED'},bad)
    assert.equal(fs.readFileSync(file,'utf8'),raw,bad)
    assert.throws(()=>lock.verifyController({home,instanceId:'live',pid:50130,adapter}),{code:'LOCK_UNCONFIRMED'},bad)
  }
  // Even after the recorded PID is gone, invalid identity evidence keeps the
  // lock untouched instead of converting it into a stale takeover.
  table.remove(50130)
  const raw=JSON.stringify({...base,processStart:'not-a-filetime'})
  fs.writeFileSync(file,raw)
  assert.throws(()=>lock.acquire({file,home,instanceId:'new',adapter,retries:0}),{code:'LOCK_UNCONFIRMED'})
  assert.equal(fs.readFileSync(file,'utf8'),raw)
  assert.equal(fs.existsSync(file),true)
  // A malformed creation time inside a reap claim also fails closed.
  fs.unlinkSync(file)
  const stale=JSON.parse(raw)
  table.add(50131,{creationTime:'2000'})
  const held=lock.acquire({
    file,home,instanceId:'stale-owner',adapter,pid:50131,processStart:'2000'
  })
  held.release()
  table.remove(50131)
  const staleRaw=JSON.stringify(stale)
  fs.writeFileSync(file,staleRaw)
  const badClaim=path.join(home,'controller.lock.reap-'+stale.nonce+'-1')
  fs.writeFileSync(badClaim,JSON.stringify({
    version:1,kind:'skylore-reap',pid:50132,instanceId:'reaper',
    processStart:'invalid',staleNonce:stale.nonce,createdAt:1,nonce:'d'.repeat(32)
  }))
  assert.throws(()=>lock.acquire({file,home,instanceId:'new',adapter,retries:0}),{code:'LOCK_UNCONFIRMED'})
  assert.equal(fs.readFileSync(file,'utf8'),staleRaw)
  assert.equal(fs.existsSync(badClaim),true)
})

test('stale takeover claim left by a dead reaper is superseded without deleting the lock',t=>{
  const {adapter,home,file}=rig(t)
  const stale=lock.acquire({
    file,home,instanceId:'stale-owner',adapter,pid:50310,processStart:'2000'
  })
  const staleRaw=stale.raw
  const staleNonce=stale.record.nonce
  const claimPrefix='controller.lock.reap-'+staleNonce+'-'
  const deadClaim=path.join(home,claimPrefix+'1')
  fs.writeFileSync(deadClaim,JSON.stringify({
    version:1,kind:'skylore-reap',pid:50311,instanceId:'dead-reaper',
    processStart:'2100',staleNonce,createdAt:1,nonce:'a'.repeat(32)
  }))
  const next=lock.acquire({file,home,instanceId:'new-owner',adapter})
  assert.equal(next.record.instanceId,'new-owner')
  const claims=fs.readdirSync(home).filter(name=>name.startsWith(claimPrefix)).sort()
  assert.deepEqual(claims,[claimPrefix+'1',claimPrefix+'2'])
  const orphans=fs.readdirSync(home).filter(name=>name.startsWith('controller.lock.orphan-'))
  assert.equal(orphans.length,1)
  assert.equal(fs.readFileSync(path.join(home,orphans[0]),'utf8'),staleRaw)
  assert.equal(fs.readFileSync(file,'utf8'),next.raw)
  assert.equal(next.release(),true)
  assert.equal(fs.existsSync(file),false)
  // A claim file that cannot be verified fails closed and leaves the lock.
  const blocked=lock.acquire({
    file,home,instanceId:'blocked',adapter,pid:50312,processStart:'2200'
  })
  const blockedRaw=blocked.raw
  const corruptClaim=path.join(home,'controller.lock.reap-'+blocked.record.nonce+'-1')
  fs.writeFileSync(corruptClaim,'{broken')
  assert.throws(()=>lock.acquire({file,home,instanceId:'other',adapter,retries:0}),{code:'LOCK_UNCONFIRMED'})
  assert.equal(fs.readFileSync(file,'utf8'),blockedRaw)
  assert.equal(fs.existsSync(corruptClaim),true)
  assert.equal(blocked.release(),true)
})
