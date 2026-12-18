'use strict'
const fs=require('node:fs'),path=require('node:path'),{fork}=require('node:child_process')
const {randomUUID:id,createHash}=require('node:crypto')
const {check,error,readJSON,writeJSON,codeOf}=require('./local')
const {publicText,secret}=require('./state-files')
const {overlaps,MAX_CONCURRENT}=require('../v2/resources')
const identity=st=>st.dev+'/'+st.ino
function deferred(){
  let resolve,reject
  const promise=new Promise((yes,no)=>{resolve=yes;reject=no})
  return {promise,resolve,reject}
}
const waitFor=(promise,timeout,code)=>{
  let timer
  const limit=new Promise((_,reject)=>{timer=setTimeout(()=>reject(error(code)),timeout)})
  return Promise.race([promise,limit]).finally(()=>clearTimeout(timer))
}
function checkRoot(root){
  check(typeof root==='string'&&path.isAbsolute(root),'ROOT_REQUIRED')
  const canonical=fs.realpathSync.native(root),st=fs.statSync(canonical)
  check(!secret.test(canonical),'SENSITIVE_DATA')
  check(st.isDirectory(),'NOT_DIRECTORY')
  return {root:canonical,physical:identity(st)}
}

class Supervisor{
  constructor({home,instanceId,fixture=false,changed=()=>{}}){
    this.home=home;this.instanceId=instanceId;this.fixture=fixture;this.changed=changed
    this.indexFile=path.join(home,'runtime-index.json')
    this.index=readJSON(this.indexFile,{version:1,projects:[],locks:[],fixture,quitGeneration:0})
    check(this.index.version===1&&Array.isArray(this.index.projects)&&Array.isArray(this.index.locks)&&
      Number.isSafeInteger(this.index.quitGeneration),'INVALID_INDEX')
    check(this.index.fixture===fixture,'MODE_MISMATCH')
    this.slots=new Map()
    this.accepting=true
    this.requestTimeout=30000
  }
  persist(){
    // Until the project writer confirms identity, a concurrent opener in
    // another home may win with a different project id.
    writeJSON(this.indexFile,{...this.index,projects:this.index.projects.filter(r=>!r.provisional)})
  }
  find(projectId){
    const row=this.index.projects.find(p=>p.projectId===projectId)
    check(row,'NO_PROJECT')
    return row
  }
  async open({root,name,projectId}){
    check(this.accepting,'STOPPING')
    let row
    if(projectId){
      row=this.find(projectId)
      if(root)check(checkRoot(root).physical===row.physical,'PROJECT_CHANGED')
    }else{
      const ref=checkRoot(root)
      check(ref.root!==this.home&&!ref.root.startsWith(this.home+path.sep),'RUNTIME_DIRECTORY')
      row=this.index.projects.find(p=>p.physical===ref.physical)
      if(!row){
        check(!this.index.projects.some(p=>p.root===ref.root),'PROJECT_CHANGED')
        const existing=require('./state').projectIdentity(ref.root)
        if(existing) check(existing.fixture===this.fixture,'MODE_MISMATCH')
        const projectId=existing?.projectId||id()
        check(!this.index.projects.some(p=>p.projectId===projectId),'PROJECT_CHANGED')
        const label=existing?.name||name||path.basename(ref.root)
        check(typeof label==='string'&&label.trim().length>0&&label.trim().length<=48,'INVALID_NAME')
        row={...ref,projectId,name:publicText(label,48),workerEpoch:existing?.workerEpoch||0,
          provisional:true,expectStore:!!existing,reopen:false}
        this.index.projects.push(row)
      }
    }
    const checked=checkRoot(row.root)
    check(checked.physical===row.physical&&checked.root===row.root,'PROJECT_CHANGED')
    const slot=this.slots.get(row.projectId)
    if(slot?.process){
      check(!slot.draining,'PROJECT_DRAINING')
      await slot.ready.promise
      return this.summary(row)
    }
    try{return await this.launch(row)}
    catch(e){
      if(row.provisional){
        this.index.projects=this.index.projects.filter(x=>x!==row)
        this.slots.delete(row.projectId)
        this.changed()
      }
      throw e
    }
  }
  summary(row){
    const s=this.slots.get(row.projectId)
    const fallback={state:'closed',asOf:Date.now(),stale:true,attempts:[],members:[],tasks:[],
      projectRev:0,queued:0,paused:0,pendingDecision:0}
    return {...fallback,...s?.status,projectId:row.projectId,name:row.name,root:row.root,
      workerEpoch:row.workerEpoch,pid:s?.process?.pid,
      ...(s?.draining?{state:'draining'}:{}),...(s?.fault?{fault:s.fault}:{})}
  }
  list(){return this.index.projects.map(row=>this.summary(row))}
  send(slot,msg){
    if(!slot.process?.connected)return false
    try{slot.process.send(msg,()=>{});return true}catch{return false}
  }
  // Reservations survive abrupt writer death. Only the owning project can
  // reconcile them after the new worker checks the durable attempt records.
  reserve(row,slot,msg){
    const held=this.index.locks, prior=held.find(x=>x.id===msg.id)
    const valid=typeof msg.id==='string'&&Array.isArray(msg.keys)&&msg.keys.length>0&&
      msg.keys.every(k=>typeof k==='string')&&(!prior||prior.projectId===row.projectId)
    const keys=valid?msg.keys.map(k=>k.startsWith('thread:')?'thread:'+createHash('sha256').update(k).digest('hex'):k):[]
    const conflict=valid&&held.some(x=>x.id!==msg.id&&x.keys.some(k=>keys.some(j=>overlaps(k,j))))
    const ok=valid&&this.accepting&&!slot.draining&&!conflict&&!!(prior||held.length<MAX_CONCURRENT)
    if(ok){
      if(prior)prior.keys=keys
      else held.push({projectId:row.projectId,id:msg.id,keys})
      this.persist()
    }
    this.send(slot,{type:'reserved',id:msg.id,ok})
  }
  release(row,remove){
    const locks=this.index.locks
    this.index.locks=locks.filter(x=>x.projectId!==row.projectId||!remove(x))
    if(locks.length===this.index.locks.length)return
    this.persist()
    if(this.accepting)for(const s of this.slots.values())if(s.process&&!s.draining)this.send(s,{type:'capacity'})
  }
  async launch(row){
    const projectId=row.projectId
    row.workerEpoch=Math.max(Date.now(),row.workerEpoch+1)
    this.persist()
    const expectStore=!row.provisional||row.expectStore
    const child=fork(path.join(__dirname,'worker-guard.js'),[row.root,expectStore?'existing':'new',row.storeIdentity||''],{
      cwd:row.root,stdio:['ignore','ignore','ignore','ipc'],execArgv:[],
      env:{...process.env,SKYLORE_HOME:this.home}
    })
    const slot={process:child,ready:deferred(),exit:deferred(),pending:new Map(),
      status:{state:'starting',stale:true}}
    this.slots.set(projectId,slot)
    this.changed()
    const onExit=code=>{
      if(slot.process!==child)return
      const clean=slot.draining&&slot.drained&&code===0&&!slot.fault
      slot.stopFailed=!!(slot.draining&&slot.started&&!clean)
      slot.process=null
      slot.status={...slot.status,state:clean?'closed':'crashed',stale:true}
      if(!clean)slot.fault??='WORKER_LOST'
      slot.draining=false
      slot.exit.resolve()
      slot.ready.reject(error(slot.fault||'WORKER_LOST'))
      for(const req of slot.pending.values())req.reject(error('DELIVERY_UNKNOWN'))
      slot.pending.clear()
      this.changed()
    }
    child.once('exit',onExit)
    child.on('error',e=>{slot.fault=codeOf(e);if(!child.pid)onExit()})
    child.on('message',msg=>{
      if(slot.process!==child||this.slots.get(projectId)!==slot)return
      try{
        if(msg.status){
          check(msg.status.projectId===projectId&&msg.status.workerEpoch===row.workerEpoch,'STALE_WORKER')
          slot.status=msg.status
          this.changed()
        }
        switch(msg.type){
          case 'ready':
            check(!expectStore||!row.storeIdentity||row.storeIdentity===msg.storeIdentity,'PROJECT_CHANGED')
            check(typeof msg.storeIdentity==='string','STORE_MISSING')
            row.storeIdentity=msg.storeIdentity
            delete row.provisional
            delete row.expectStore
            slot.started=true
            row.reopen=!slot.stopRequested
            this.persist()
            slot.ready.resolve()
            break
          case 'drained':
            check(slot.draining&&msg.workerEpoch===row.workerEpoch,'STALE_WORKER')
            slot.drained=true
            break
          case 'fatal':
            slot.fault=msg.error||'WORKER_FAILED'
            slot.ready.reject(error(slot.fault))
            break
          case 'response':{
            const req=slot.pending.get(msg.id)
            if(!req)return
            slot.pending.delete(msg.id)
            if(msg.ok)req.resolve(msg.data)
            else req.reject(error(msg.error||'WORKER_ERROR'))
            break
          }
          case 'reserve':this.reserve(row,slot,msg);break
          case 'release':this.release(row,x=>x.id===msg.id);break
          case 'sync':
            check(Array.isArray(msg.ids),'INVALID_RESERVATIONS')
            this.release(row,x=>!msg.ids.includes(x.id));break
        }
      }catch(e){
        slot.fault=codeOf(e)
        slot.ready.reject(e)
        this.send(slot,{type:'drain'})
      }
    })
    this.send(slot,{type:'init',root:row.root,projectId,name:row.name,home:this.home,expectStore,
      workerEpoch:row.workerEpoch,instanceId:this.instanceId,fixture:this.fixture,l2:true})
    try {await waitFor(slot.ready.promise,20000,'WORKER_START_TIMEOUT')}
    catch(e){slot.fault=codeOf(e);this.send(slot,{type:'drain'});throw e}
    return this.summary(row)
  }
  async call(projectId,workerEpoch,op,payload,commandId) {
    const row=this.find(projectId)
    check(workerEpoch===row.workerEpoch,'STALE_WORKER')
    const s=this.slots.get(projectId)
    check(this.accepting&&!s?.draining,'STOPPING')
    check(s?.process?.connected&&!s.fault,'PROJECT_OFFLINE')
    const req=deferred(),key=id()
    s.pending.set(key,req)
    try{
      check(this.send(s,{type:'request',id:key,op,payload,commandId}),'PROJECT_OFFLINE')
      return await waitFor(req.promise,this.requestTimeout,'DELIVERY_UNKNOWN')
    }finally{s.pending.delete(key)}
  }
  async stop(row,permanent=true) {
    const s=this.slots.get(row.projectId)
    if(permanent){
      if(s)s.stopRequested=true
      row.reopen=false;this.persist()
    }
    if(!s?.process)return
    if(!s.draining){
      s.draining=true;this.changed()
      this.send(s,{type:'drain'})
    }
    await waitFor(s.exit.promise,25000,'DRAIN_PENDING')
    if(permanent)check(!s.stopFailed,'STOP_FAILED')
  }
  async restore(){
    const rows=this.index.projects.filter(r=>r.reopen)
    await Promise.all(rows.map(async row=>{
      try{await this.open({projectId:row.projectId})}
      catch(e){
        if(!this.slots.has(row.projectId))this.slots.set(row.projectId,{fault:codeOf(e),status:{state:'unavailable'}})
      }
    }))
  }
  async close(){
    this.accepting=false
    await Promise.all(this.index.projects.map(r=>this.stop(r,false)))
    return [...this.slots.entries()].filter(([,s])=>s.stopFailed).map(([projectId])=>projectId)
  }
}
module.exports={Supervisor}
