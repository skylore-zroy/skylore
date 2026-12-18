'use strict'
const net=require('node:net')
const {randomUUID}=require('node:crypto')
const {check,error,endpoint,encode,receive}=require('./local')
async function rpc({home,fixture=false,commandId=randomUUID(),signal},op,payload={},projectId,workerEpoch){
  signal?.throwIfAborted()
  const {socket,secret,instanceId,fixture:isFixture}=endpoint(home)
  check(fixture===isFixture,'MODE_MISMATCH')
  const requestId=randomUUID()
  const bytes=encode({v:1,type:'request',requestId,auth:secret,instanceId,
    commandId,op,projectId,workerEpoch,payload})
  return new Promise((resolve,reject)=>{
    const client=net.createConnection({path:socket,signal})
    let wrote=false,done=false
    const fail=e=>{
      if(done)return
      done=true;client.destroy()
      reject(wrote?error('DELIVERY_UNKNOWN'):e)
    }
    client.setTimeout(36000,()=>fail(error('TIMEOUT')))
    client.on('error',fail)
    client.on('end',()=>fail(error('OFFLINE')))
    client.on('close',()=>fail(error('OFFLINE')))
    client.on('connect',()=>{wrote=true;client.write(bytes)})
    receive(client,reply=>{
      if(!reply||reply.requestId!==requestId||reply.instanceId!==instanceId)return fail(error('BAD_REPLY'))
      done=true;client.end()
      if(!reply.ok)return reject(Object.assign(error(reply.error),{committed:reply.committed}))
      resolve(reply.data)
    })
  })
}
module.exports={rpc}
