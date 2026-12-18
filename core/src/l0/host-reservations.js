'use strict'

const {id,digest,get,one,need}=require('../v2/common')
const {resources}=require('../v2/resources')
const {active}=require('../v2/flow')

// One opaque ticket is both the parent's reservation id and the eventual
// attempt id. No Store transaction waits on IPC or launches an adapter.
class Reservations{
  constructor(send,kick,nativeSource,notify=()=>{}){
    this.send=send
    this.kick=kick
    this.nativeSource=nativeSource
    this.notify=notify
    this.blocked=new Map()
    this.offers=new Map()
    this.running=new Map()
    this.updating=new Map()
  }
  candidate({p},s,alternate,profiles){
    const m=get(p,alternate||s.ownerId)
    const profile=one(profiles,'id',m.provider)
    const keys=resources(p,m,profile,s)
    // A changed source invalidates this fork only. Do not let it abort the
    // scheduler scan before unrelated queue entries get a chance to run.
    let source
    try{source=this.nativeSource?.(p,require('../v2/instances').physical(m,s))}
    catch(e){
      if(!['BINDING_CHANGED','NOT_FOUND','WORKSPACE_CHANGED'].includes(e.code))throw e
      const prior=this.offers.get(s.stepId)
      if(prior&&prior.ok!==false)this.release(prior.id)
      this.offers.delete(s.stepId)
      if(!this.blocked.has(s.stepId)){
        this.blocked.set(s.stepId,{taskId:s.taskId,stepId:s.stepId,memberId:m.id,reason:e.code})
        queueMicrotask(this.notify)
      }
      return false
    }
    if(this.blocked.delete(s.stepId))queueMicrotask(this.notify)
    if(source)keys.push('thread:'+source.id)
    const signature=digest([keys,s.stepRev,m.id,profile])
    const old=this.offers.get(s.stepId)
    if(old?.signature===signature)return old.ok&&old.id
    if(old&&old.ok!==false)this.release(old.id)
    const offer={id:id(),keys,signature}
    this.offers.set(s.stepId,offer)
    this.send({type:'reserve',id:offer.id,keys})
    return false
  }
  receive({type,id,ok}){
    if(type==='capacity'){
      for(const [step,offer] of this.offers)if(offer.ok===false)this.offers.delete(step)
      this.kick()
    }else if(type==='reserved'){
      if(this.updating.has(id))return this.updating.get(id)(ok===true)
      const offer=[...this.offers.values()].find(o=>o.id===id)
      if(!offer||offer.ok!==undefined)return
      offer.ok=ok===true
      if(offer.ok)this.kick()
    }
  }
  claimed(aid){
    for(const [step,offer] of this.offers)if(offer.id===aid){
      this.offers.delete(step)
      this.running.set(aid,offer.keys)
      return
    }
    need(false,'RESERVATION_LOST')
  }
  release(id){this.send({type:'release',id})}
  settled(){
    // An acknowledged offer may have raced with a pause, competing local
    // claim, resource alias change or binding change. Do not keep a stale slot.
    for(const [step,offer] of this.offers)if(offer.ok){
      this.release(offer.id)
      this.offers.delete(step)
    }
  }
  async thread(aid,threadId){
    const keys=this.running.get(aid)
    need(keys&&!this.updating.has(aid),'RESERVATION_LOST')
    if(keys.includes('thread:'+threadId))return
    keys.push('thread:'+threadId)
    const granted=await new Promise(resolve=>{
      const done=ok=>{clearTimeout(timer);this.updating.delete(aid);resolve(ok)}
      const timer=setTimeout(()=>done(false),3000)
      this.updating.set(aid,done)
      this.send({type:'reserve',id:aid,keys})
    })
    need(granted,'THREAD_BUSY')
  }
  sync(b,initial=false){
    for(const id of this.blocked.keys())
      if(!b.steps.some(s=>s.stepId===id&&s.state==='queued'))this.blocked.delete(id)
    const held=new Set(b.steps.filter(active).map(s=>s.activeAttemptId))
    if(initial){
      // The next worker is responsible for releasing old unknown attempts
      // once an authorised reconciliation has committed in its Store.
      for(const aid of held)this.running.set(aid,[])
      this.send({type:'sync',ids:[...held]})
    }
    for(const aid of this.running.keys())if(!held.has(aid)){
      this.running.delete(aid)
      this.release(aid)
    }
  }
  stop(){
    for(const offer of this.offers.values())if(offer.ok!==false)this.release(offer.id)
    this.offers.clear()
    for(const done of this.updating.values())done(false)
  }
}
module.exports={Reservations}
