'use strict'
// Use the scheduler's recorded waits. A time gap between two agent calls
// is not evidence of contention. This module never queues work or starts a timer.
const {extras,eligible}=require('./instances')
const WINDOW=15*60_000
function capacity(p,b,now=Date.now(),since=0){
  const start=now-WINDOW, samples=new Map(),open=new Map()
  const steps=new Map(b.steps.map(s=>[s.stepId,s]))
  const tasks=new Map(b.tasks.map(t=>[t.taskId,t]))
  const cutoff=new Map(p.members.map(m=>[m.id,Math.max(since,Date.parse(b.l0Worker?.openedAt)||0,
    ...extras(m).map(x=>Date.parse(x.createdAt)||0))]))
  const interrupted=new Map()
  for(const e of b.events||[])if(['task.paused','task.pause.committed','step.assigned','recovery.withheld'].includes(e.kind))
    interrupted.set(e.taskId,Date.parse(e.at))
  function record(w,end,waiting){
    const s=steps.get(w.stepId),t=tasks.get(w.taskId),at=Date.parse(w.at)
    if(!s||!t?.l2||t.paused||t.hold||t.adoption||s.planRev!==w.planRev||waiting&&s.stepRev!==w.stepRev||
      !cutoff.has(s.ownerId)||at<Math.max(cutoff.get(s.ownerId),interrupted.get(w.taskId)||0)||
      end<start||end>now||!eligible({...s,activeAttemptId:null,instanceSessionId:null})||
      s.l2Mail||s.intervention||s.feedback||s.carry||s.awaitingRelease)return
    if(waiting&&(!s.waitSignature||s.state!=='queued'||t.transfers?.some(r=>r.status==='pending'&&r.stepId===s.stepId)))return
    const seconds=Math.floor((end-Math.max(at,start))/1000)
    if(seconds<120)return
    if(!samples.has(s.ownerId))samples.set(s.ownerId,new Map())
    samples.get(s.ownerId).set(s.stepId,{taskId:s.taskId,stepId:s.stepId,seconds,waiting})
  }
  for(const row of b.trace||[]){
    const key=row.stepId
    if(row.kind==='queue.wait'){
      open.delete(key)
      const r=row.reasons
      if(r?.length===1&&r[0].codes?.length===1&&r[0].codes[0]==='binding_busy')open.set(key,row)
    }else if(open.has(key)){
      const w=open.get(key)
      if(row.kind==='queue.release'&&row.clock===w.clock)record(w,Date.parse(row.at),false)
      open.delete(key)
    }
  }
  for(const w of open.values())record(w,now,true)
  const out=[]
  for(const m of p.members){
    const waits=[...(samples.get(m.id)?.values()||[])]
    if(waits.length<2&&!waits.some(w=>w.waiting&&w.seconds>=300))continue
    out.push({memberId:m.id,name:m.name,count:1+extras(m).length,waits,
      maxSeconds:Math.max(...waits.map(w=>w.seconds)),suggestedAdditional:1})
  }
  return out
}
function advise(p,b,now=Date.now(),since=0){
  const recent=new Set()
  for(const a of b.attempts)if(a.capacityAdvice&&Date.parse(a.dispatchAt)>=now-WINDOW)
    for(const x of a.capacityAdvice)recent.add(x.memberId)
  return capacity(p,b,now,since).filter(x=>!recent.has(x.memberId)).map(x=>({
    memberId:x.memberId,name:x.name,count:x.count,delays:x.waits.length,maxSeconds:x.maxSeconds
  }))
}
function hint(advice){
  if(!advice?.length)return ''
  return '近15分钟仅因同岗位全忙排队 '+advice.map(a=>a.name+'（'+a.count+'个实例，'+a.delays+'项，最长'+a.maxSeconds+'秒）').join('、')+
    '。可在正常汇报中建议 Project 各增一个实例，由用户确认。'
}
module.exports={capacity,advise,hint}
