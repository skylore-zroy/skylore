'use strict'
// Shared wire format, authentication record and public L0 helpers.
const path=require('node:path')
const {check,error,codeOf}=require('../platform/common/errors')
const {readJSON,writeJSON}=require('../platform/common/files')
const {defaultHome,privateDir,exclusively,validateEndpoint}=require('../platform')
const maxFrame=1024*1024
function readIndex(home,fixture){
  const value=readJSON(path.join(home,'runtime-index.json'),{version:1,projects:[],locks:[],fixture,quitGeneration:0})
  check(value?.version===1&&Array.isArray(value.projects)&&Array.isArray(value.locks)&&
    typeof value.fixture==='boolean'&&Number.isSafeInteger(value.quitGeneration)&&value.quitGeneration>=0,'INVALID_INDEX')
  check(value.fixture===fixture,'MODE_MISMATCH')
  return value
}
function endpoint(home){
  const info=readJSON(path.join(home,'runtime.json'))
  if(info===undefined)throw error('OFFLINE')
  check(info&&typeof info.socket==='string'&&info.socket.length>0&&
    typeof info.instanceId==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(info.instanceId)&&
    typeof info.secret==='string'&&/^[a-f0-9]{64}$/.test(info.secret)&&
    Number.isSafeInteger(info.pid)&&info.pid>1&&info.pid<=0x7fffffff&&
    typeof info.fixture==='boolean'&&typeof info.dock==='boolean','UNSAFE_ENDPOINT')
  validateEndpoint(home,info)
  return info
}
function encode(value) {
  const body=Buffer.from(JSON.stringify(value))
  check(body.length>0&&body.length<=maxFrame,'FRAME_SIZE')
  const header=Buffer.alloc(4)
  header.writeUInt32BE(body.length)
  return Buffer.concat([header,body])
}
// One request per authenticated connection. Validate size before allocating.
function receive(socket,handler) {
  const header=Buffer.alloc(4)
  let offset=0,body
  socket.on('data',function chunk(bytes){
    let i=0
    if(!body){
      i=bytes.copy(header,offset)
      offset+=i
      if(offset<4)return
      const n=header.readUInt32BE()
      if(!n||n>maxFrame){socket.destroy();return}
      body=Buffer.alloc(n)
      offset=0
    }
    if(bytes.length-i>body.length-offset){socket.destroy();return}
    offset+=bytes.copy(body,offset,i)
    if(offset===body.length){
      socket.off('data',chunk)
      try{handler(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(body)))}
      catch{socket.destroy()}
    }
  })
}
module.exports={check,error,codeOf,defaultHome,privateDir,exclusively,writeJSON,readJSON,readIndex,endpoint,encode,receive}
