'use strict'
// Build the flat CommonJS Windows platform entry from the OS-03 runtime and
// the OS-01 contract factory. The public selector (core/src/platform/index.js)
// loads windows/index.js only on process.platform === 'win32'. Tests on other
// hosts can inject the simulated adapter/spawn/net here without changing the
// selector or any project configuration.
const runtime=require('../runtime')
const {createContract}=require('../runtime/contract')
const {createWindowsClients}=require('../clients')
const {defaultAdapter}=require('../runtime/adapters')
const {createController}=require('./controller')
const {readEndpoint,request}=require('./client')

const CONTRACT_METHODS=Object.freeze([
  'defaultHome','privateDir','ownedDirectory','checkedFile','protectFile','syncDir',
  'exclusively','launch','listen','validateEndpoint','connect','isGone','trackChild','terminate'
])

function createWindowsAdapter({
  adapter,spawnImpl,netImpl,env=process.env,cwd=process.cwd(),
  clients,clientOptions={}
}={}){
  const adapterRef=adapter||defaultAdapter()
  const contract=createContract({adapter:adapterRef,spawnImpl,netImpl,env,cwd})
  const clientApi=clients||createWindowsClients({
    ...(adapterRef&&adapterRef.fs?{fsImpl:adapterRef.fs}:{}),
    ...clientOptions,
    env:clientOptions.env||env
  })
  const entry={}
  // Keep the OS-03 runtime's implementation marker, error codes and helper
  // exports, then let the OS-01 contract methods override same-named drop-ins.
  // Note: the inherited entry.contract is the runtime module's default-adapter
  // contract for drop-in compatibility. Callers/tests that inject an adapter
  // must use the returned contract (also entry._contract), not entry.contract.
  objectAssign(entry,runtime)
  for(const name of CONTRACT_METHODS)entry[name]=contract[name]
  entry.findCLI=clientApi.findCLI
  entry.executable=clientApi.executable
  entry.spawnClient=clientApi.spawnClient
  Object.defineProperty(entry,'_contract',{value:contract,enumerable:false})
  Object.defineProperty(entry,'_adapter',{value:adapterRef,enumerable:false})
  return {entry,contract,adapter:adapterRef,clients:clientApi}
}

function objectAssign(target,source){
  for(const key of Object.keys(source))target[key]=source[key]
  return target
}

const defaultRuntime=createWindowsAdapter()

module.exports={
  CONTRACT_METHODS,
  createWindowsAdapter,
  createWindowsPlatform:options=>createWindowsAdapter(options).entry,
  platform:defaultRuntime.entry,
  runtime:defaultRuntime,
  createController,
  readEndpoint,
  request
}
