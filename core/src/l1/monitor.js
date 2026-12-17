'use strict'

// Purely observational: no scheduler, timers, process handles or message bodies.
const inFlight=new Set(['sending','sent','delivered','started','progress'])
const id=value=>typeof value==='string'&&value.length>0
function reasonOf(row,now,quietMs){
  if(row.status==='completed')return
  if(row.exited===true)return 'process_exited'
  if(row.status==='unknown')return 'delivery_unknown'
  if(row.status==='failed')return 'delivery_failed'
  if(!quietMs||row.waitReason||!inFlight.has(row.status))return
  // A fresh transport heartbeat must not hide missing work progress.
  const since=row.lastProgressAt??row.updatedAt??row.createdAt
  if(Number.isFinite(since)&&now-since>=quietMs)return 'quiet'
}

// One instance per observed scope. Each scan gets a complete snapshot; forgetting
// absent/resolved alerts bounds memory and allows a later incident to surface.
function createMonitor({quietMs=300000}={}){
  if(!Number.isFinite(quietMs)||quietMs<0)throw new RangeError('Invalid quietMs')
  let previous=new Set()
  function scan(observations,now=Date.now()){
    if(!Number.isFinite(now))throw new RangeError('Invalid now')
    const next=new Set(),notices=[]
    for(const row of observations){
      if(!row||!id(row.projectId)||!id(row.taskId)||!id(row.deliveryId))continue
      const reason=reasonOf(row,now,quietMs)
      if(!reason)continue
      const {projectId,taskId,deliveryId,recipientId,attemptId}=row
      const notice={projectId,taskId,deliveryId,reason,target:'delivery-lead'}
      if(id(recipientId))notice.recipientId=recipientId
      if(id(attemptId))notice.attemptId=attemptId
      const key=JSON.stringify(notice)
      if(!next.has(key)&&!previous.has(key))notices.push({...notice,at:now})
      next.add(key)
    }
    previous=next
    return notices
  }
  return {scan}
}

// v2 stores ISO strings. Keep zero valid for deterministic replay and tests.
function time(value){
  if(typeof value==='string')value=Date.parse(value)
  return Number.isFinite(value)?value:undefined
}
function latest(...dates){
  const values=dates.map(time).filter(Number.isFinite)
  return values.length?Math.max(...values):undefined
}
const observed=new Set(['queued','starting','running','reconciling','failed','blocked'])
function fromBoard(board){
  const steps=(board.steps||[]).filter(s=>observed.has(s.state))
  const attempts=new Map((board.attempts||[]).map(a=>[a.attemptId,a]))
  const assignments=new Set(steps.map(s=>s.assignmentId).filter(id))
  const mail=new Map()
  for(const message of board.messages||[]){
    if(assignments.has(message.messageId))mail.set(message.messageId,message)
  }
  const tasks=new Map((board.tasks||[]).map(t=>[t.taskId,t]))
  const events=new Map()
  for(const s of steps)if(id(s.activeAttemptId))events.set(s.activeAttemptId,[])
  for(const row of board.trace||[])events.get(row.attemptId)?.push(row)
  // v2 keeps only the first native output in its trace. Later stream deltas
  // are evidence of ongoing output, unlike generic lastActivityAt updates.
  const stream=new Map()
  for(const event of board.events||[]){
    if(event.kind!=='message.append'||!events.has(event.attemptId))continue
    const a=attempts.get(event.attemptId)
    if(a&&a.taskId===event.taskId)stream.set(a.attemptId,latest(stream.get(a.attemptId),event.at))
  }

  // A v2 step can consume several messages. Observe its execution once, under
  // the assignment's delivery ID when available, or the stable step ID.
  const result=[]
  for(const s of steps){
    const a=attempts.get(s.activeAttemptId),task=tasks.get(s.taskId)
    if(a&&(a.stepId!==s.stepId||a.taskId!==s.taskId))continue
    const delivery=mail.get(s.assignmentId)?.deliveries?.find(d=>d.recipientId===s.ownerId)
    const createdAt=time(a?.claimedAt)??time(s.createdAt)??time(s.changedAt)
    const row={projectId:board.projectId,taskId:s.taskId,deliveryId:delivery?.deliveryId||s.stepId,
      recipientId:s.ownerId,status:'queued',createdAt,updatedAt:latest(createdAt,s.changedAt)}
    if(a)row.attemptId=a.attemptId
    result.push(row)
    const stopped=s.control?.attemptId===s.activeAttemptId&&
      ['requested','reconciling'].includes(s.control?.status)
    if(stopped||a?.reason==='USER_CONTROL'||task?.paused||s.pausePending||s.pauseAfterCheck){
      row.waitReason='user_control'
      continue
    }
    if(s.state==='queued'){
      if(s.mailbox)row.status='retry_wait'
      continue
    }
    let accepted,started=latest(a?.proof?.firstActivityAt,stream.get(s.activeAttemptId),
      a?.startEvidence?.kind==='output'?a.startedAt:null)
    let progress=time(a?.lastProgressAt),sent=time(a?.dispatchAt)
    const pending=new Set()
    for(const event of events.get(s.activeAttemptId)||[]){
      if(event.stepId!==s.stepId||event.taskId!==s.taskId)continue
      switch(event.kind){
        case 'dispatch':sent=latest(sent,event.at);break
        case 'native.turn':accepted=latest(accepted,event.at);break
        case 'native.output':started=latest(started,event.at);break
        case 'native.op.start':
          started=latest(started,event.at)
          if(id(event.item))pending.add(event.item)
          break
        case 'native.op.end':
          progress=latest(progress,event.at)
          pending.delete(event.item)
          break
        case 'native.end':pending.clear();break
      }
    }
    row.lastProgressAt=latest(createdAt,sent,accepted,started,progress)
    row.updatedAt=latest(row.updatedAt,row.lastProgressAt,a?.lastActivityAt,a?.unknownAt,a?.finishedAt)
    if(a?.reason==='HOST_LOST'||a?.exited===true)row.exited=true
    if(s.state==='blocked'&&(s.issueId||task?.hold?.sourceStepId===s.stepId||a?.deliveryState==='acknowledged')){
      // A received technical report or a question awaiting a decision is not
      // another transport failure. Its existing coordination path owns it.
      row.status='delivered'
      row.waitReason=s.issueId?'coordination':'decision'
      continue
    }
    if(s.state==='failed'||s.state==='blocked')row.status='failed'
    else if(s.state==='reconciling'||a?.deliveryState==='unknown')row.status='unknown'
    else if(progress!=null)row.status='progress'
    else if(started!=null)row.status='started'
    else if(accepted!=null)row.status='delivered'
    else if(sent!=null||a?.deliveryState==='sent')row.status='sent'
    else row.status='sending'
    if(pending.size)row.waitReason='tool_running'
    else if(s.waitReason||a?.waitReason)row.waitReason='waiting'
  }
  return result
}

module.exports={createMonitor,fromBoard}
