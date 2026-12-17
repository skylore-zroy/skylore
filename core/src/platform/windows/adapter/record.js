'use strict'
// Shared endpoint record fields for the Windows platform entry. The shared
// layer stores the named-pipe address in `socket` inside the private
// runtime.json (the same field Darwin uses), so the wiring adapter reads and
// writes that shape and validates it before connecting.
const {check}=require('../../common/errors')

const INSTANCE_PATTERN=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const SECRET_PATTERN=/^[a-f0-9]{64}$/

function validInstanceId(value){
  return typeof value==='string'&&INSTANCE_PATTERN.test(value)
}
function validSecret(value){
  return typeof value==='string'&&SECRET_PATTERN.test(value)
}
function validateEndpointRecord(info){
  check(info&&typeof info==='object'&&!Array.isArray(info),'UNSAFE_ENDPOINT')
  check(typeof info.socket==='string'&&info.socket.length>0,'UNSAFE_ENDPOINT')
  check(validInstanceId(info.instanceId),'UNSAFE_ENDPOINT')
  check(validSecret(info.secret),'UNSAFE_ENDPOINT')
  check(Number.isSafeInteger(info.pid)&&info.pid>1&&info.pid<=0x7fffffff,'UNSAFE_ENDPOINT')
  check(typeof info.fixture==='boolean','UNSAFE_ENDPOINT')
  check(typeof info.dock==='boolean','UNSAFE_ENDPOINT')
  return info
}

module.exports={INSTANCE_PATTERN,SECRET_PATTERN,validInstanceId,validSecret,validateEndpointRecord}
