import {once} from 'node:events'
import {spawn,execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {createHash} from 'node:crypto'
import {mkdirSync,readFileSync,readdirSync} from 'node:fs'
import {join} from 'node:path'
import {pathToFileURL,fileURLToPath} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
const base = process.cwd(), home = join(base,'runtime')
assert.match(base,/^\/private\/tmp\/skylore-api07-[a-zA-Z0-9]{6}$/)
assert.equal(process.env.HOME,base)
assert.equal(process.env.SKYLORE_HOME,home)
assert.deepEqual(readdirSync(base),[])
const root = fileURLToPath(new URL('../../../../',import.meta.url))
const call = promisify(execFile)
const archive = join(root,'api/dist/harness/skylore-task-board-1.0.0.tgz')
await call('tar',['-xzf',archive])
const {launch} = await import(pathToFileURL(join(base,'package/launch.mjs')))
const {default:seed} = await import('../../../contract/seed.cjs')
const cliPath = join(root,'l0/cli.mjs')
const directories = ['review','outage','bulk','unregistered','closed'].map(name => {
  const path = join(base,name)
  mkdirSync(path,{mode:0o700})
  return path
})
const review = await seed.scenario(directories[0])
const outage = await seed.scenario(directories[1],true)
const bulk = seed.overflow(directories[2])
seed.overflow(directories[4]) // Deliberately leave this private store closed.
async function setup(...args) {
  const r = await call(process.execPath,[cliPath,'--fixture','--home',home,'--no-start',...args],{timeout:35000,maxBuffer:2**21})
  const envelope = JSON.parse(r.stdout)
  assert.equal(envelope.ok,true)
  return envelope.data
}
const digest = () => {
  const h = createHash('sha256')
  for (const dir of directories.filter((_,i)=>i!==3)) for (const file of ['team-v2.json','team-v2.json.journal']) {
    h.update(readFileSync(join(dir,'.skylore',file)))
  }
  return h.digest('hex')
}
const signature = async () => (await setup('status')).projects.map(p =>
  [p.projectId,p.projectRev,p.state,p.inFlight,p.queued,p.paused,p.needsReconcile])
let web, daemon, exited, initial, baseline
const shutdown = Promise.withResolvers()
process.once('SIGINT',shutdown.resolve)
process.once('SIGTERM',shutdown.resolve)
async function boot() {
  daemon = spawn(process.execPath,[join(root,'src/l0/daemon.js'),'--fixture'],{stdio:['ignore','ignore','inherit']})
  exited = once(daemon,'exit')
  for (let i=0;i<100;i++) {
    assert.equal(daemon.exitCode,null)
    if ((await setup('status')).state === 'ready') break
    await delay(60)
  }
  for (const [i,p] of [review,outage,bulk].entries()) {
    if (!(await setup('status')).projects.some(x => x.projectId===p.projectId && !x.stale)) {
      assert.equal((await setup('open',directories[i])).projectId,p.projectId)
    }
  }
  // Reopening fixture stores on restart writes recovery entries. Compare
  // reads within each daemon lifetime, before and after the forced outage.
  initial = digest()
  baseline = await signature()
}
async function halt() {
  if (!daemon || daemon.exitCode !== null) return
  daemon.kill('SIGTERM')
  const kill = setTimeout(() => daemon.kill('SIGKILL'),10000)
  try {assert.equal((await exited)[0],0)} finally {clearTimeout(kill)}
}
try {
  await boot()
  web = await launch({cliPath,directories,home,fixture:true})
  if (process.argv[2] === 'test') {
    const { exercise } = await import('./web.mjs')
    await exercise({web,review,outage,bulk,halt,boot,assertUnchanged:async () => {
      assert.equal(digest(),initial)
      assert.deepEqual(await signature(),baseline)
      assert.deepEqual(readdirSync(directories[3]),[])
      assert.equal((await setup('here',directories[4])).state,'closed')
      console.log('PASS four isolated stores and journals unchanged, closed and unregistered untouched, identical revisions, states and scheduler counters')
    }})
  } else {
    console.log('Harness Web · '+web.link)
    console.log('Skylore 任务看板 · review / outage / bulk / unregistered / closed · Ctrl+C 退出')
    await Promise.race([shutdown.promise,once(web.child,'exit')])
  }
} finally {
  try {await web?.close()} finally {await halt()}
  console.log('Released isolated Harness and L0 fixture')
}
