'use strict'
const fs=require('node:fs'),path=require('node:path')
const {spawn}=require('node:child_process')
const {check}=require('../common/errors')
const clients=require('./clients')

function launch({root,home,fixture,headless,env}){
  const bundle=path.join(root,'..','构建','Skylore-L2.app','Contents','MacOS','Skylore-L2')
  check(headless||fs.existsSync(bundle),'BUILD_DOCK_FIRST')
  const exe=headless?process.execPath:bundle
  const args=headless?[path.join(root,'src/l0/daemon.js')]:['--background','--home',home]
  if(fixture)args.push('--fixture')
  return spawn(exe,args,{cwd:root,detached:true,stdio:'ignore',env})
}
function isGone(pid){
  if(!Number.isSafeInteger(pid)||pid<=0)return false
  try{process.kill(pid,0);return false}catch(e){return e.code==='ESRCH'}
}
function terminate(child,signal,group=false){
  if(group&&clients.activeGroup(child))return process.kill(-child.pid,signal)
  if(!child.pid||child.exitCode!==null||child.signalCode!==null)return
  child.kill(signal)
}
module.exports={...require('./files'),...require('./transport'),...clients,launch,isGone,terminate}
