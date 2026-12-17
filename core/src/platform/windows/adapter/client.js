'use strict'
// Endpoint reader/client for the wired Windows platform entry. Mirrors the
// shared layer's order: read the private runtime.json, validate every field
// and the controller.lock/process identity, and only then connect and send
// credentials through the OS-03 named-pipe framing.
const {check,error}=require('../../common/errors')
const pipe=require('../runtime/pipe')
const security=require('../runtime/security')
const {defaultAdapter}=require('../runtime/adapters')
const {validateEndpointRecord}=require('./record')

function readEndpoint(home,{adapter,contract,fixture}={}){
  check(typeof contract==='object'&&typeof contract.privateDir==='function'&&
    typeof contract.validateEndpoint==='function','INVALID_PLATFORM')
  const adapterRef=adapter||contract._adapter||defaultAdapter()
  let resolved
  try{resolved=contract.privateDir(home,false)}
  catch(e){if(e?.code==='ENOENT')throw error('OFFLINE');throw e}
  const file=adapterRef.path.join(resolved,'runtime.json')
  const info=security.readJSON(file,undefined,{adapter:adapterRef,code:'UNSAFE_RUNTIME_FILE'})
  if(!info)throw error('OFFLINE')
  validateEndpointRecord(info)
  if(fixture!==undefined)check(info.fixture===fixture,'MODE_MISMATCH')
  // Pipe name, controller.lock home/instance/PID and CreationDate are checked
  // before returning the record; callers connect only after this succeeds.
  contract.validateEndpoint(resolved,info)
  return info
}

async function request(home,spec,{adapter,contract,netImpl,fixture,timeoutMs}={}){
  const info=readEndpoint(home,{adapter,contract,fixture})
  return pipe.sendRequest({
    ...spec,
    pipe:info.socket,secret:info.secret,instanceId:info.instanceId,
    ...(netImpl?{netImpl}:{}),
    ...(timeoutMs?{timeoutMs}:{})
  })
}

module.exports={readEndpoint,request}
