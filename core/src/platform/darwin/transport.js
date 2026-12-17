'use strict'
const fs=require('node:fs'),path=require('node:path'),net=require('node:net')
const {check}=require('../common/errors')
const {privateDir}=require('./files')
const socketName='control.sock'
function validateEndpoint(home,{socket}){
  const dir=path.dirname(socket)
  check((dir===home||/^\/private\/tmp\/skylore-[A-Za-z0-9]{6}$/.test(dir))&&
    socket===path.join(dir,socketName)&&dir===privateDir(dir,false),'UNSAFE_ENDPOINT')
  const st=fs.lstatSync(socket)
  check(st.isSocket()&&st.uid===process.getuid()&&!(st.mode&0o077),'UNSAFE_SOCKET')
}
function connect({socket}){return net.createConnection(socket)}
// Called only after controller.lock has been acquired. Keep the short
// directory private when the UTF-8 path would exceed sockaddr_un.sun_path.
async function listen(home,instanceId,onClient){
  const folder=Buffer.byteLength(path.join(home,socketName))>98?fs.mkdtempSync('/private/tmp/skylore-'):home
  const socket=path.join(folder,socketName)
  const server=net.createServer(onClient)
  function close(){
    if(server.listening)server.close()
    if(folder!==home)try{fs.rmdirSync(folder)}catch{}
  }
  try{
    const stale=fs.lstatSync(socket,{throwIfNoEntry:false})
    if(stale){
      check(stale.isSocket()&&stale.uid===process.getuid(),'UNSAFE_SOCKET')
      fs.unlinkSync(socket)
    }
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(socket,resolve)})
    fs.chmodSync(socket,0o600)
    validateEndpoint(home,{socket})
    return {socket,close}
  }catch(e){close();throw e}
}
module.exports={validateEndpoint,connect,listen}
