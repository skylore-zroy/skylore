'use strict'
// Child fixture for OS-03-wire exit cleanup. Starts the wired controller with
// installExitCleanup enabled, prints READY, and exits normally when stdin
// closes so the process 'exit' cleanup must remove its own endpoint and lock.
const path=require('node:path')
const os=require('node:os')
const {randomUUID,randomBytes}=require('node:crypto')
const {fs,createSimulatedAdapter,createMappedNet}=require('../support.cjs')
const {createWindowsAdapter,createController}=require('../../../../../src/platform/windows/adapter')

async function main(){
  const home=process.argv[2]
  const base=process.platform==='darwin'?'/private/tmp':os.tmpdir()
  const sockets=process.argv[3]||fs.mkdtempSync(path.join(base,'skylore-os03w-exit-'))
  const {adapter}=createSimulatedAdapter()
  const netImpl=createMappedNet(sockets)
  const wiring=createWindowsAdapter({
    adapter,netImpl,env:{SKYLORE_HOME:home},cwd:path.dirname(home)
  })
  const instanceId=randomUUID()
  const secret=randomBytes(32).toString('hex')
  const controller=await createController({
    home,instanceId,secret,fixture:true,dock:false,
    adapter,contract:wiring.contract,installExitCleanup:true,
    dispatch:req=>({echo:req.op})
  })
  process.stdout.write(JSON.stringify({
    ready:true,instanceId,home:controller.home,socket:controller.socket,pid:process.pid
  })+'\n')
  process.stdin.resume()
  process.stdin.on('end',()=>process.exit(0))
  setTimeout(()=>process.exit(3),30000)
}
main().catch(e=>{
  process.stderr.write((e&&e.code)||String(e)+'\n')
  process.exit(2)
})
