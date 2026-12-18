import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join, resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { root,isolated,stop } from '../host.mjs'
const exec=promisify(execFile)

// The harness owns these empty temporary projects. Plugin code never imports this module.
export async function fixture() {
  const temp=isolated()
  const {base,env}=temp
  const runtime=join(base,'runtime')
  const cliPath=resolve(root,'../../../l0/cli.mjs')
  const daemon=resolve(root,'../../../src/l0/daemon.js')
  const options={cwd:base,env:{...env,SKYLORE_HOME:runtime}}
  const directories=['other','selected'].map(v=>join(base,v))
  const workspace=join(base,'selected','nested')
  const config={runtime,cliPath,fixture:true}
  const run=async (...args)=>{
    const {stdout}=await exec(process.execPath,[cliPath,'--fixture','--home',runtime,'--no-start',...args],{...options,timeout:35000})
    const r=JSON.parse(stdout)
    if(!r.ok) throw Error('Fixture setup failed')
    return r.data
  }
  const digest=()=>{
    const hash=createHash('sha256')
    for(const dir of directories) for(const f of ['team-v2.json','team-v2.json.journal'])
      hash.update(readFileSync(join(dir,'.skylore',f)))
    return hash.digest('hex')
  }
  let child
  async function close() {
    if (child?.exitCode===null && !child.signalCode) child.kill('SIGTERM')
    for (let i=0;i<100 && child?.exitCode===null && !child.signalCode;i++) await delay(80)
    await stop(child)
    temp.clean()
  }
  try {
    await exec(process.execPath,[join(root,'test/seed.cjs')],{...options,timeout:20000})
    temp.folder('selected/nested')
    child=spawn(process.execPath,[daemon,'--fixture'],{...options,stdio:'ignore'})
    for(let i=0;i<90;i++) {
      if (child.exitCode!==null) throw Error('Fixture unavailable')
      if ((await run('status')).state==='ready') break
      await delay(80)
    }
    for (const dir of directories) await run('open',dir)
    const status=await run('status')
    if(!status.fixture || status.projects.length!==2) throw Error('Fixture projects unavailable')
    const [other,selected]=directories.map(dir=>status.projects.find(p=>p.root===dir).projectId)
    return {config,workspace,otherWorkspace:directories[0],selected,other,base,run,digest,close,
      disconnect:()=>run('stop',selected), reconnect:()=>run('open',directories[1])}
  } catch(e){await close();throw e}
}
