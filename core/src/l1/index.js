'use strict'
const {Mailbox} = require('./mailbox')
const {need} = require('../v2/common')
const {createMonitor,fromBoard} = require('./monitor')
const repair = require('./repair')

// Only the project worker calls this transport. The monitor never owns it.
// availability() must reflect the worker's current ownership grant. The port
// validates the pinned session / route and turn atomically at the last hop.
function connect(box,port,{onError=()=>{},setTimer=setTimeout,clearTimer=clearTimeout}={}) {
  need(typeof port?.availability==='function' && typeof port.send==='function','INVALID_PORT')
  let closed=false, timer, nextAt=null
  function schedule(at) {
    if (closed || at==null || nextAt!=null && nextAt<=at) return
    if (timer) clearTimer(timer)
    nextAt=at
    timer=setTimer(()=>{
      timer=undefined
      nextAt=null
      flush().catch(onError)
    },Math.max(0, Math.min(2147483647,at-box.clock())))
    timer?.unref?.()
  }
  function updated(status) {
    if (closed) return
    if (['completed','failed','retry_wait','unknown'].includes(status)) {
      const {retryAt,recipients}=box.pending()
      schedule(recipients.length && ['completed','failed'].includes(status) ? box.clock() : retryAt)
    }
  }
  function receive(deliveryId,receipt) {
    const result=box.receipt(deliveryId,receipt)
    updated(result.status)
    return result
  }
  async function deliver(mid) {
    if (closed) return {wait:'closed'}
    // A busy handler may still accept a correction on the existing turn.
    const seat=port.availability(box.projectId,mid)
    need(!seat?.then,'ASYNC_AVAILABILITY')
    const packet=box.claimNext(mid,seat && {...seat,canSteer:seat.canSteer===true&&typeof port.steer==='function'})
    if (packet.wait) return packet
    const {attemptId,deliveryId}=packet
    let last,receiptError
    function emit(event) {
      try {
        need(event && typeof event.kind==='string','INVALID_RECEIPT')
        need(!event.attemptId || event.attemptId===attemptId,'ATTEMPT_MISMATCH')
        last=receive(deliveryId,{...event,attemptId})
        return last
      } catch (error) {
        receiptError=error
        throw error
      }
    }
    let end
    try {
      end=await port[packet.mode](Object.freeze(packet),emit)
    } catch(error) {
      // An exception alone says nothing about acceptance or external effects.
      if (receiptError) throw receiptError
      if (last && ['completed','failed','retry_wait'].includes(last.status)) return last
      return emit({kind:'unknown',reason:'TRANSPORT_DISCONNECTED'})
    }
    if (end!=null && end!==last) return emit(end)
    return last || emit({kind:'unknown',reason:'NO_RECEIPT'})
  }
  async function flush() {
    if (closed) return []
    if (timer) clearTimer(timer)
    timer=undefined
    nextAt=null
    const {recipients,retryAt}=box.pending()
    schedule(retryAt)
    return Promise.all(recipients.map(deliver))
  }
  function send(message) {
    need(!closed,'CLOSED')
    const result=box.post(message)
    // Persist before notifying. Publication is not a native acceptance receipt.
    if (!result.duplicate) schedule(box.clock())
    return result
  }
  function close() {
    closed=true
    if (timer) clearTimer(timer)
    timer=undefined
    // Outstanding replies can still commit against their original attempt.
  }
  function respond(issueId,event) {
    need(!closed,'CLOSED')
    const result=box.repair(issueId,event)
    if (result.mail && !result.mail.duplicate) schedule(box.clock())
    return result
  }
  return {send,flush,receive,respond,close}
}
module.exports={Mailbox,connect,createMonitor,fromBoard,repair,l0:require('./l0')}
