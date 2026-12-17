'use strict'
// Public entry for the native Windows runtime module (OS-03). Shared entry
// points (core/l0/cli.mjs, daemon.js, local.js) are intentionally NOT modified
// here; OS-01 selects this implementation through the documented contract.
const errors=require('./errors')
const paths=require('./paths')
const scripts=require('./scripts')
const powershell=require('./powershell')
const adapters=require('./adapters')
const security=require('./security')
const processTree=require('./process')
const lock=require('./lock')
const pipe=require('./pipe')
const background=require('./background')
const contract=require('./contract')

const implementation=Object.freeze({
  id:'windows-native',
  platform:'win32',
  protocolRev:1,
  version:1,
  modules:Object.freeze(['paths','security','lock','pipe','process','background']),
  requires:Object.freeze({node:'>=24',powershell:'5.1',wmi:'Win32_Process',os:'Windows 10/11'})
})

// Drop-in surface aligned with core/src/l0/local.js. OS-01 can bind these
// names behind the common runtime interface; options carry the adapter.
function defaultHome(options={}){return paths.defaultHome(options)}
function privateDir(dir,create=true,options={}){
  const opts=typeof create==='object'&&create!==null?create:{...options,create:create!==false}
  return security.privateDir(dir,opts)
}
function regular(file,optional=false,options={}){return security.regular(file,optional,options)}
function exclusively(file,options={}){return lock.exclusively(file,options)}
function writeJSON(file,data,options={}){return security.writeJSON(file,data,options)}
function readJSON(file,fallback,options={}){return security.readJSON(file,fallback,options)}
function endpoint(home,options={}){return pipe.endpoint(home,options)}
function encode(value){return pipe.encode(value)}
function receive(socket,handler){return pipe.receive(socket,handler)}

module.exports={
  implementation,
  errors,paths,scripts,powershell,adapters,security,lock,pipe,background,contract,
  process:processTree,
  defaultHome,privateDir,regular,exclusively,writeJSON,readJSON,endpoint,encode,receive,
  check:errors.check,error:errors.error,codeOf:errors.codeOf
}
