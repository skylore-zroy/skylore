// Executed only by cli.test.mjs inside an empty temporary home. No user paths or endpoints accepted.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createHash } from 'node:crypto'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { createBoard, createCliGateway } from '../index.mjs'

const base = process.cwd(), home = join(base, 'runtime')
assert.match(base, /^\/private\/tmp\/skylore-api04-[a-zA-Z0-9]{6}$/)
assert.equal(process.env.HOME, base)
assert.equal(process.env.SKYLORE_HOME, home)
assert.deepEqual(readdirSync(base), [])
const { default: seed } = await import('../../../contract/seed.cjs')
const cli = fileURLToPath(new URL('../../../../l0/cli.mjs', import.meta.url))
const daemon = fileURLToPath(new URL('../../../../src/l0/daemon.js', import.meta.url))
const run = promisify(execFile)
async function setup(...args) {
  const { stdout } = await run(process.execPath, [cli,'--fixture','--no-start','--home',home,...args],
    { timeout: 35000, maxBuffer: 2 ** 21 })
  const response = JSON.parse(stdout)
  assert.equal(response.ok, true)
  return response.data
}
function folder(name) {
  const path = join(base, name)
  mkdirSync(path, { mode: 0o700 })
  return path
}
const roots = [folder('bulk'), folder('review'), folder('outage')]
const bulk = seed.overflow(roots[0])
const work = await seed.scenario(roots[1])
const lost = await seed.scenario(roots[2], true)
const digest = () => {
  const hash = createHash('sha256')
  for (const root of roots) for (const file of ['team-v2.json','team-v2.json.journal']) {
    hash.update(readFileSync(join(root,'.skylore',file)))
  }
  return hash.digest('hex')
}
const child = spawn(process.execPath, [daemon, '--fixture'], { stdio: ['ignore','ignore','inherit'] })
const exited = once(child, 'exit')
const gateway = createCliGateway({ fixture: true, home, env: { ...process.env, CODEX_THREAD_ID: 'demo-a' } })
const audit = []
const observed = Object.fromEntries(Object.entries(gateway).map(([op,fn]) => [op,(...args) => {
  audit.push([op, op === 'l2Read' ? args[2] : null])
  return fn(...args)
}]))
const board = createBoard(observed)
const revisions = status => status.projects.map(p => [p.projectId,p.projectRev,p.inFlight,p.queued,p.paused,p.needsReconcile])
try {
  for (let i=0; i<90; i++) {
    assert.equal(child.exitCode, null)
    if ((await setup('status')).state === 'ready') break
    await sleep(80)
  }
  for (const root of roots) await setup('open', root)
  const before = await gateway.statusRead()
  assert.equal(before.fixture, true)
  assert.equal(before.projects.length, 3)
  assert.equal(before.projects.find(p => p.projectId === bulk.projectId).tasks.length, 60)
  const unchanged = digest()
  assert.equal(await gateway.resolveProject(roots[0]), bulk.projectId)
  assert.equal(await gateway.resolveProject(base), null)
  const p = await board.sync(bulk.projectId)
  assert.equal(p.coverage, 'complete')
  assert.equal(p.tasks.length, 62)
  assert.deepEqual(p.tasks.map(t => t.taskId), bulk.ids)
  assert.deepEqual(p.tasks.slice(0,3).map(t => t.displayNo), [null,null,'T03'])
  assert.equal(p.tasks.at(-1).displayNo, 'T62')
  assert.ok(!audit.some(([name]) => name === 'taskRead' || name === 'l2Read'))
  const first = (await board.expandTask(bulk.projectId, bulk.ids[0])).tasks[0]
  assert.deepEqual(audit.filter(([op]) => op === 'l2Read').map(a => a[1]), [0,12,24])
  assert.equal(first.letters.length, 25)
  assert.ok(first.letters.every(m => m.readAt === null))
  assert.equal(first.events.length, 60)
  assert.ok(first.gaps.includes('history_incomplete'))
  const repeated = (await board.sync(bulk.projectId)).tasks[0]
  assert.deepEqual(repeated, first)
  console.log('CLI directory=62 summary=60 T03..T62 letters=25 unread=25 offsets=0,12,24 notices=60')
  await board.sync(work.projectId)
  const q = (await board.expandTask(work.projectId,work.taskId)).tasks[0]
  assert.equal(q.displayNo, 'T01')
  assert.equal(q.phase, 'delivery_ready')
  assert.equal(q.state, 'ended')
  const workStep = q.steps.find(s => s.kind === 'work')
  assert.equal(q.attempts.filter(a => a.stepId === workStep.stepId).length, 2)
  assert.deepEqual(q.reviews.map(r => r.verdict), ['revise','pass'])
  assert.ok(q.reviews.every(r => r.stepId === null))
  assert.equal(q.links.length, 2)
  assert.ok(q.links.every(l => l.fromStepId === null))
  const oldReads = audit.length
  const poll = board.pollOnce(work.projectId)
  await sleep(150)
  // The simulator now issues an independent read. This wakes subscribe without changing the project.
  await gateway.taskRead(work.projectId, work.taskId)
  await poll
  assert.deepEqual(audit.slice(oldReads).map(a => a[0]), ['subscribe'])
  await board.sync(lost.projectId)
  const alert = (await board.expandTask(lost.projectId, lost.taskId)).tasks[0]
  assert.equal(alert.state, 'attention')
  assert.ok(alert.attempts.some(a => a.status === 'unknown'))
  assert.ok(alert.events.some(e => e.operation === 'alert'))
  assert.deepEqual(revisions(await gateway.statusRead()), revisions(before))
  assert.equal(digest(), unchanged)
  console.log('CLI revise/pass workAttempts=2 sourceStep=null echoReads=0 unknown=attention store+journal+revision+queues=unchanged')
  await setup('stop', lost.projectId)
  const closed = await board.sync(lost.projectId)
  assert.equal(closed.connection, 'offline')
  assert.ok(closed.gaps.includes('project_closed'))
  assert.equal(await gateway.resolveProject(roots[2]), null)
  assert.equal((await gateway.statusRead()).projects.find(p => p.projectId === lost.projectId).state, 'closed')
  await board.sync(work.projectId)
  const wait = board.pollOnce(work.projectId)
  await sleep(200)
  const start = Date.now()
  board.close()
  assert.equal(await wait, null)
  assert.ok(Date.now() - start < 2000)
  assert.equal((await gateway.statusRead()).projects.find(p => p.projectId === work.projectId).state, 'ready')
  console.log('CLI closed project stays closed, abort pending subscribe <2s, other project remains ready')
} finally {
  board.close()
  if (child.exitCode === null) child.kill('SIGTERM')
  const killer = setTimeout(() => child.kill('SIGKILL'), 10000)
  try { assert.equal((await exited)[0], 0) } finally { clearTimeout(killer) }
}
assert.equal((await setup('status')).state, 'offline')
