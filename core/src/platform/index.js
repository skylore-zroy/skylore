'use strict'
const {runtime}=require('./common/contract')
const {error}=require('./common/errors')
switch(process.platform){
  case 'darwin':module.exports=runtime(require('./darwin'));break
  case 'win32':{
    // Only use the runtime-only export while developing without the OS-05
    // entry. An error inside the integrated module must propagate.
    const entry=require('node:path').join(__dirname,'windows','index.js')
    const win=runtime(require('node:fs').existsSync(entry)?
      require('./windows/index.js'):require('./windows/runtime/contract').contract)
    // The worker also calls trackChild while registering its close listener.
    // Never retry a failed first capture against a potentially reused PID.
    const unverified=new WeakSet()
    module.exports={...win,trackChild(child){
      if(unverified.has(child))return null
      try{
        const identity=win.trackChild(child)
        if(!identity)unverified.add(child)
        return identity
      }catch(e){
        if(child&&typeof child==='object')unverified.add(child)
        throw e
      }
    }}
    break
  }
  default:throw error('UNSUPPORTED_PLATFORM')
}
