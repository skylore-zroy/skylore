'use strict'
const {need,str} = require('../v2/common')
const idKeys=['taskId','messageId','deliveryId','recipientId','sessionId','attemptId']
const states=new Set(['sent','delivered','started','progress','completed','failed','unknown'])
const uint=n=>Number.isSafeInteger(n)&&n>=0

// Scope is the original project's write generation saved by the worker.
// Never infer receipt from command.read or generate retries from UI state.
function decodeAttempt(frame,scope,packet) {
  need(frame?.v===1 && frame.type==='event' && frame.kind==='attempt.changed','NOT_ATTEMPT_EVENT')
  need(str(scope.instanceId,256)===frame.instanceId && uint(scope.workerEpoch) &&
    scope.workerEpoch===frame.workerEpoch && frame.projectId===packet.projectId,'FOREIGN_WORKER')
  need(uint(frame.at) && uint(frame.seq) && uint(frame.projectRev),'INVALID_EVENT')
  const data=frame.data
  need(data && idKeys.every(k=>str(data[k],512)===packet[k]) && data.memberId===packet.recipientId &&
    data.routeRev===packet.routeRev && uint(data.routeRev) && str(data.stepId,256) &&
    (!packet.stepId||packet.stepId===data.stepId),'ATTEMPT_MISMATCH')
  if (data.state==='sending' || data.state==='retry_wait') return null
  need(states.has(data.state),'INVALID_STATE')
  const receipt={attemptId:packet.attemptId,kind:data.state==='delivered'?'accepted':data.state,
    eventId:JSON.stringify([frame.instanceId,frame.workerEpoch,frame.seq])}
  if (data.state==='delivered'||data.turnId!=null) receipt.turnId=str(data.turnId,256)
  if (packet.mode==='steer' && receipt.turnId) need(packet.turnId===receipt.turnId,'TURN_MISMATCH')
  return receipt
}

// Read-only projection for status.read. A stale snapshot cannot establish
// progress or prove a missing process. Never use receipt.data as new work.
function snapshotObservations(receipt) {
  const snapshot=receipt?.data
  need(receipt?.v===1 && receipt.type==='receipt' && Array.isArray(snapshot?.projects) &&
    snapshot.stale===false && snapshot.cursor?.instanceId===receipt.instanceId,'INVALID_SNAPSHOT')
  const rows=[]
  for(const p of snapshot.projects) {
    need(p.stale===false && uint(p.workerEpoch) && uint(p.asOf),'STALE_PROJECT')
    for (const d of p.attempts) {
      need(states.has(d.state)||['sending','retry_wait'].includes(d.state),'INVALID_STATE')
      need(uint(d.lastProgressAt) && d.lastProgressAt<=p.asOf,'INVALID_PROGRESS_TIME')
      const row={projectId:p.projectId,taskId:d.taskId,deliveryId:d.deliveryId,
        recipientId:d.recipientId,attemptId:d.attemptId,status:d.state,
        lastProgressAt:d.lastProgressAt,updatedAt:p.asOf}
      if (d.waitReason) row.waitReason=d.waitReason
      if (p.state==='crashed') row.exited=true
      rows.push(row)
    }
  }
  return rows
}
module.exports={decodeAttempt,snapshotObservations}
