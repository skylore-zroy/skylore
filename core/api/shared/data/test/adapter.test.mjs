import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
import { createBoard, createCliGateway } from '../index.mjs'

const read = name => JSON.parse(readFileSync(new URL('../../../contract/' + name, import.meta.url)))
const sample = read('samples.json').projects[2]
const P = sample.projectId, T = sample.tasks[0].taskId
function capture(t, options) {
  const r = read('reads.json'), calls = []
  const api = {}
  for (const [name, key] of Object.entries({ statusRead:'status.read', subscribe:'events.subscribe',
    progressRead:'progress.read', taskRead:'task.read', l2Read:'l2.read', l2Mine:'l2.mine' })) {
    api[name] = (...args) => { calls.push([name, ...args]); return structuredClone(r[key]) }
  }
  const board = createBoard(api, options)
  t.after(() => board.close())
  const status = r['status.read'], project = status.projects[0]
  return { board, api, calls, status, project, row: project.tasks[0], item: r['progress.read'].items[0],
    raw: r['task.read'], page: r['l2.read'], r }
}

test('API-02 capture projects exactly to the published view, lazily and without raw wire fields', async t => {
  const { board, calls } = capture(t)
  const [a,b] = await Promise.all([board.sync(P),board.sync(P)])
  assert.equal(a.tasks[0].detail, 'summary')
  assert.deepEqual(a,b)
  assert.equal(calls.filter(([op]) => op === 'progressRead').length, 1)
  assert.equal(calls.filter(([op]) => ['l2Read','taskRead'].includes(op)).length, 0)
  const full = await board.expandTask(P,T)
  assert.deepEqual(full, sample)
  full.tasks[0].title = 'mutated'
  assert.deepEqual(board.view(P), sample)
  const short = await board.collapseTask(P,T)
  assert.deepEqual(short.tasks[0].letters, [])
  assert.equal(short.tasks[0].result, null)
  assert.equal(short.tasks[0].detail, 'summary')
  assert.throws(() => board.expandTask(P,'other'), /TASK_NOT_LISTED/)
})

test('same ID and T01 in two projects, exact-key cache, absence, conflict and out-of-scope rows', async t => {
  const { board, status, project, row, item, r } = capture(t)
  const other = structuredClone(project)
  other.projectId = 'harbor'
  other.name = '另一个项目'
  status.projects.push(other)
  r['l2.mine'] = { tasks: [] }
  r['progress.read'].items.push({ projectId: 'elsewhere', taskId:'foreign', title:'unrelated' })
  assert.equal((await board.sync(P)).tasks[0].displayNo, 'T01')
  item.title = '核对导入列名'
  const b = await board.sync('harbor')
  assert.equal(b.tasks[0].title, '核对导入列名')
  assert.equal(b.tasks[0].displayNo, 'T01')
  assert.equal(b.tasks.length, 1)
  assert.equal(board.view(P), null)
  assert.throws(() => board.expandTask(P,T), /PROJECT_NOT_SELECTED/)
  delete row.displayNo
  item.title = '原项目'
  assert.equal((await board.sync(P)).tasks[0].displayNo, 'T01')
  row.displayNo = 'T32'
  const conflict = (await board.sync(P)).tasks[0]
  assert.equal(conflict.displayNo, null)
  assert.ok(conflict.gaps.includes('display_no_conflict'))
  other.projectId = 'new'
  delete other.tasks[0].displayNo
  assert.equal((await board.sync('new')).tasks[0].displayNo, null)
  r['l2.mine'] = { tasks: [{taskId:T, displayNo:'T14'}] }
  assert.equal((await board.sync('new')).tasks[0].displayNo, 'T14')
})

test('68 formal tasks, early running task outside summary, question excluded, waiting and unknown remain distinct', async t => {
  const { board, project, r } = capture(t)
  const items = Array.from({length:68}, (_,index) => ({ taskId:'t'+index, title:'task '+index,
    phase:'executing', planRev:1, steps:[{stepId:'s'+index,ownerId:'demo-006',state:'queued',reason:'binding_busy'}] }))
  items[0].steps[0].state = 'running'
  items[0].steps[0].reason = 'running'
  items[2].steps[0].state = 'future_state'
  items[2].steps[0].reason = null
  items[3].steps[0].state = 'starting'
  items[4].steps[0].state = 'reconciling'
  project.attempts = [{ taskId:'t0', state:'started' }, {taskId:'t3', state:'sent'}]
  project.tasks = items.slice(-59).reverse().map((v,i) => ({taskId:v.taskId,displayNo:'T'+(68-i),l2:true}))
  project.tasks.push({taskId:'question',phase:'answered',l2:false})
  r['progress.read'].items = items
  r['l2.mine'] = {tasks:[]}
  const v = await board.sync(P)
  assert.equal(v.coverage, 'complete')
  assert.equal(v.tasks.length, 68)
  assert.ok(!v.tasks.some(t => t.taskId === 'question'))
  assert.deepEqual(v.tasks.slice(0,5).map(t => t.state), ['running','waiting','unknown','waiting','attention'])
  assert.equal(v.tasks[0].displayNo, null)
  assert.equal(v.tasks[1].steps[0].reason, 'binding_busy')
  assert.equal(v.tasks.at(-1).displayNo, 'T68')
  items.reverse()
  assert.equal((await board.sync(P)).tasks.at(-1).taskId, 't0')
})

test('unsupported full read preserves known tasks, never falls back to ordinary questions or starts a project', async t => {
  const { board, api, project, r, calls } = capture(t)
  await board.sync(P)
  project.tasks = [{taskId:'question',l2:false,phase:'answered'}, {taskId:'formal',displayNo:'T07'}]
  r['l2.mine'] = {tasks:[]}
  api.progressRead = () => { throw Object.assign(Error('denied'),{code:'NOT_AUTHORIZED'}) }
  const partial = await board.sync(P)
  assert.equal(partial.coverage, 'partial')
  assert.deepEqual(partial.tasks.map(t => t.taskId).sort(), [T,'formal'].sort())
  assert.equal(partial.tasks.find(t => t.taskId === T).state,'unknown')
  project.state = 'closed'
  const count = calls.length
  const off = await board.sync(P)
  assert.equal(off.connection,'offline')
  assert.deepEqual(calls.slice(count).map(c => c[0]), ['statusRead'])
})

test('no guessed edge, no review verdict from step status, no unrelated private data or paths', async t => {
  const { board, project, item, raw, page, row } = capture(t)
  project.root = '/Users/demo/unrelated'
  project.members[0].role = 'token=private-value'
  row.caller = { ref:'private-value' }
  item.title = 'private /Users/demo/private-value'
  item.steps[0].reason = 'Bearer private-value'
  item.steps[1].title = 'user: private-value'
  raw.result = 'line 1\nassistant: private-value'
  raw.steps[0].sessionId = 'private-value'
  raw.steps[1].allowedActions = ['approve']
  raw.attempts[0].reason = 'sk-secretvalue'
  raw.reviews = page.reviews = [{ submissionId:'unresolved', stepId:item.steps[0].stepId }]
  page.letters[0].to = 'demo-003'
  page.letters[0].text = 'api_key=private-value'
  page.letters[1].stepId = null
  page.letters[1].text = 'A'.repeat(200)
  page.letters.push({...page.letters[0],taskId:'another',id:'other',text:'private-value'})
  page.total = 3
  await board.sync(P)
  const p = await board.expandTask(P,T)
  const task = p.tasks[0]
  assert.equal(task.reviews.length,1)
  assert.equal(task.reviews[0].verdict,null)
  assert.equal(task.reviews[0].stepId,null)
  assert.equal(task.links.length,0)
  assert.equal(task.letters.length,2)
  assert.equal(task.letters[0].text,null)
  assert.doesNotMatch(JSON.stringify(p), /private-value|sk-secretvalue|other|sessionId|allowedActions|"caller":|root|projectRequests|resultHash|workerEpoch|viewId|bindingRev|"ref":/i)
})

test('step attempts, historical retry and event targets require matching records', async t => {
  const { board, raw, page } = capture(t)
  const work = raw.steps.find(s => s.kind === 'work')
  const [a,b] = raw.attempts.filter(s => s.stepId === work.stepId)
  b.retryOf = a.attemptId
  raw.attempts.push(structuredClone(a))
  raw.attempts[0].retryOf = a.attemptId
  raw.notices = page.notices = [{noticeId:'one',operation:'alert',stepId:'missing'}]
  raw.transfers = [{id:'one',status:'approved',stepId:work.stepId}]
  raw.rulings = [{id:'one',stepId:work.stepId,attemptId:a.attemptId,askedAt:10}]
  raw.decisions = [{challengeId:'one',op:'transfer'}]
  raw.staffing = [{id:'one',status:'requested'}]
  await board.sync(P)
  const q = (await board.expandTask(P,T)).tasks[0]
  assert.equal(q.events.length,5)
  assert.equal(q.events[0].stepId,null)
  assert.equal(q.events.find(e => e.source === 'ruling').attemptId, a.attemptId)
  assert.equal(q.attempts.filter(x => x.stepId === work.stepId).length,2)
  assert.equal(q.attempts.find(x => x.attemptId === b.attemptId).retryOf,a.attemptId)
  assert.equal(q.attempts[0].retryOf,null)
  assert.ok(q.links.every(l => l.fromStepId === null))
})

test('duplicate page stops without looping, partial history explicit, revision mismatch never splices',async t => {
  const { board, raw, page, calls } = capture(t)
  page.total = 25
  await board.sync(P)
  const q = (await board.expandTask(P,T)).tasks[0]
  assert.equal(q.letters.length,2)
  assert.equal(q.detail,'partial')
  assert.deepEqual(calls.filter(c => c[0] === 'l2Read').map(c => c[3]), [0,2])
  assert.ok(q.gaps.includes('history_incomplete'))
  raw.planRev++
  const after = (await board.sync(P)).tasks[0]
  assert.ok(after.gaps.includes('revision_mismatch'))
  assert.deepEqual(after.attempts,[])
  assert.deepEqual(after.links,[])
})

test('repeated and out-of-order notifications cannot rewrite a snapshot, new notices only invalidate', async t => {
  const { board, api, calls, status, project, item } = capture(t)
  await board.sync(P)
  await board.expandTask(P,T)
  const notify = structuredClone(status)
  const n = notify.projects[0]
  api.subscribe = () => structuredClone(notify)
  const reads = () => calls.filter(c => c[0] === 'taskRead').length
  for (const seq of [8,8,6,9]) {
    notify.cursor.seq = seq
    await board.pollOnce(P)
  }
  assert.equal(reads(), 1)
  n.tasks[0].displayNo = 'T88'
  n.projectRev++
  notify.cursor.seq = 10
  status.cursor.seq = 10
  project.projectRev++
  item.title = '更新仅取快照'
  const v = await board.pollOnce(P)
  assert.equal(reads(),2)
  assert.equal(v.tasks[0].title,'更新仅取快照')
  assert.equal(v.tasks[0].displayNo,'T01')
  assert.equal(v.tasks[0].letters.length,2)
  assert.equal(v.tasks[0].reviews.length,2)
  notify.cursor.seq = 5
  await board.pollOnce(P)
  assert.equal(reads(),2)
  project.projectRev--
  item.title = '较低修订'
  const old = await board.sync(P)
  assert.equal(old.connection,'stale')
  assert.equal(old.tasks[0].title,'更新仅取快照')
})

test('interruption, reconnect, worker replacement and TTL retain the last actual success', async t => {
  let clock = 100
  const { board, api, status, project, item } = capture(t, { now:() => clock, staleMs:500 })
  const first = await board.sync(P)
  api.subscribe = () => { throw Error('credential must never be surfaced') }
  const off = await board.pollOnce(P)
  assert.equal(off.connection,'offline')
  assert.equal(off.syncedAt,first.syncedAt)
  assert.deepEqual(off.tasks,first.tasks)
  status.cursor = {instanceId:'new-process', seq:0}
  project.workerEpoch = 3
  project.projectRev = 2
  item.title = '重新连接'
  const next = await board.pollOnce(P)
  assert.equal(next.connection,'ready')
  assert.ok(next.gaps.includes('history_incomplete'))
  assert.equal(next.tasks[0].title,'重新连接')
  clock += 501
  const expired = board.view(P)
  assert.equal(expired.connection,'stale')
  assert.ok(expired.gaps.includes('expired'))
  assert.equal(expired.syncedAt,next.syncedAt)
  assert.equal((await board.sync(P)).connection,'ready')
  project.stale = true
  assert.equal((await board.sync(P)).connection,'stale')
})

test('late reply from a previous selection cannot overwrite the new project', async t => {
  const { board, api, status, project } = capture(t)
  status.projects.push({...project, projectId:'second'})
  await board.sync(P)
  let release, signal
  const arrived = Promise.withResolvers()
  api.taskRead = (p,k,options) => new Promise(resolve => {
    signal = options.signal
    release = resolve
    arrived.resolve()
  })
  const request = board.expandTask(P,T)
  await arrived.promise
  const next = await board.sync('second')
  assert.equal(signal.aborted,true)
  release({taskId:T, result:'should not transfer',steps:[],attempts:[]})
  assert.equal(await request,null)
  assert.equal(board.view().projectId,'second')
  assert.deepEqual(board.view(),next)
  assert.equal(board.view(P),null)
})

test('watch reports expiry, isolates callback exceptions and cancels the outstanding long poll on close', async t => {
  const { board, api } = capture(t, { staleMs:20 })
  await board.sync(P)
  let aborted = 0
  const changes = []
  api.subscribe = (cursor, {signal}) => new Promise((resolve,reject) => {
    signal.addEventListener('abort', () => { aborted++; reject(signal.reason) }, {once:true})
  })
  const off = board.watch(P, view => { changes.push(view.connection); throw Error('broken view') })
  await wait(55)
  assert.deepEqual(changes,['ready','stale'])
  board.close()
  board.close()
  off()
  await wait(5)
  assert.equal(aborted,1)
  assert.equal(board.view(),null)
  assert.throws(() => board.sync(P),/BOARD_CLOSED/)
  assert.deepEqual(changes,['ready','stale'])
})

test('wrong view is retried once, unsupported data stay partial and a changed revision during reads is discarded', async t => {
  const { board, api, project, r } = capture(t)
  let n = 0
  api.progressRead = () => {
    if (++n === 1) throw Object.assign(Error('stale view'), {code:'WRONG_VIEW'})
    return r['progress.read']
  }
  assert.equal((await board.sync(P)).coverage,'complete')
  assert.equal(n,2)
  api.progressRead = () => { project.projectRev++; return r['progress.read'] }
  const rawStatus = api.statusRead
  api.statusRead = () => structuredClone(rawStatus())
  const unstable = await board.sync(P)
  assert.equal(unstable.connection,'stale')
  assert.ok(unstable.gaps.includes('snapshot_changed'))
})

test('CLI surface takes no command, session identity, or arbitrary payload from a caller', async () => {
  const gateway = createCliGateway({ env:{} })
  assert.deepEqual(Object.keys(gateway).sort(),
    ['l2Mine','l2Read','progressRead','resolveProject','statusRead','subscribe','taskRead'])
  assert.deepEqual(await gateway.l2Mine('p',{ref:'impersonate'}),{tasks:[]})
  assert.throws(() => gateway.progressRead('p',{op:'dispatch'},{viewId:'v'}),/INVALID_ID/)
  assert.throws(() => gateway.taskRead('p','--id'),/INVALID_ID/)
  assert.throws(() => gateway.l2Read('p','t',-1),/INVALID_OFFSET/)
  assert.throws(() => createCliGateway({fixture:true}),/INVALID_PATH/)
})

test('pending decision matches API-02 waiting category, conflicting letter IDs or other plans cannot yield links', async t => {
  const { board, page, raw, item, row } = capture(t)
  row.phase = item.phase = raw.phase = 'waiting_decision'
  raw.pendingDecision = true
  item.steps[1].state = raw.steps[1].state = 'waiting_decision'
  page.letters.push({ ...page.letters[0], from:'user' })
  page.total++
  page.letters[1].planRev = 8
  await board.sync(P)
  const q = (await board.expandTask(P,T)).tasks[0]
  assert.equal(q.state, 'waiting')
  assert.equal(q.links.length,0)
  assert.ok(q.gaps.includes('letter_conflict'))
})

test('repeated conflicting numbers stay unresolved and a selected revision gap marks incomplete history', async t => {
  const { board, status, row, project } = capture(t)
  await board.sync(P)
  row.displayNo = 'T42'
  status.cursor.seq += 20
  project.projectRev += 4
  const changed = await board.sync(P)
  assert.equal(changed.tasks[0].displayNo,null)
  assert.ok(changed.gaps.includes('history_incomplete'))
  assert.equal((await board.sync(P)).tasks[0].displayNo,null)
  row.displayNo = 'T01'
  assert.equal((await board.sync(P)).tasks[0].displayNo,'T01')
})

test('automatic watch reconnects from a fresh snapshot and stop releases subscription', async t => {
  const { board, api, status } = capture(t)
  await board.sync(P)
  let tries = 0, aborted = false
  api.subscribe = (_, {signal}) => {
    if (++tries === 1) throw Error('interrupted')
    return new Promise((resolve, reject) => signal.addEventListener('abort', () => {
      aborted = true
      reject(signal.reason)
    }, {once:true}))
  }
  const updates = []
  const stop = board.watch(P, p => updates.push(p))
  status.cursor.instanceId = 'new-epoch'
  for (let i = 0; i < 60 && tries < 2; i++) await wait(50)
  assert.deepEqual(updates.map(v => v.connection), ['ready','offline','ready'])
  assert.ok(updates.at(-1).gaps.includes('history_incomplete'))
  stop()
  assert.ok(aborted)
})

// API-04 revision. All values below are synthetic markers, never real connection data.
test('revision: connection strings, credentials and transcript markers are suppressed before clipping', async t => {
  const { board, project, item, raw, page } = capture(t)
  const probes = [
    'postgresql://local:CANARY@db.invalid/test',
    'mongodb+srv://demo:CANARY@db.invalid',
    'CREDENTIAL=CANARY', '{"credentials": "CANARY"}',
    'session=CANARY', 'thread_id: CANARY', '会话片段：CANARY',
    '摘要；assistant: CANARY', '[user] CANARY', '<|im_start|>assistant CANARY',
    '{"role":"assistant","content":"CANARY"}', '用户说：CANARY', '角色【助手】CANARY',
    'a'.repeat(15) + ' credential = CANARY', '摘要'.repeat(100) + ' credential=CANARY'
  ]
  await board.sync(P)
  for (const [i, probe] of probes.entries()) {
    project.name = project.members[0].role = item.title = raw.result = probe
    item.steps[0].title = raw.attempts[0].reason = page.letters[0].text = probe
    raw.notices = [{noticeId:'local',operation:'alert',text:probe}]
    const v = await board.expandTask(P,T)
    const q = v.tasks[0]
    assert.equal(v.connection,'ready')
    assert.ok([v.name,v.members[0].role,q.title,q.result,q.steps[0].title,
      q.attempts[0].reason,q.letters[0].text,q.events[0].text].every(x => x === null), 'probe '+i)
    assert.ok(!JSON.stringify(v).includes('CANARY'))
    assert.equal(q.letters[1].text, '离线验证 l2Delivery')
  }
})

test('revision: contradictory step owners in either read never produce a link in either order', async t => {
  for (const source of ['progress','detail','task-duplicate']) {
    const { board, item, raw, page, r } = capture(t)
    const message = page.letters[0]
    const rows = source === 'detail' ? raw.steps : item.steps
    const original = rows.find(s => s.stepId === message.stepId)
    const field = source === 'detail' ? 'memberId' : 'ownerId'
    const conflict = {...original,[field]:'demo-003'}
    if (source === 'task-duplicate') r['progress.read'].items.push({...item,steps:[conflict]})
    else rows.push(conflict)
    await board.sync(P)
    for (let i = 0; i < 2; i++) {
      const q = (await board.expandTask(P,T)).tasks[0]
      assert.equal(q.steps.find(s => s.stepId === message.stepId).ownerId,null)
      assert.ok(q.gaps.includes('owner_conflict'))
      assert.equal(q.detail,'partial')
      assert.deepEqual(q.links.map(l => l.messageId),[page.letters[1].id])
      rows.reverse()
      r['progress.read'].items.reverse()
    }
  }
})

test('revision: contradictory attempts cannot bind steps, retries or events in either order', async t => {
  const { board, raw } = capture(t)
  const work = raw.steps.find(s => s.kind === 'work')
  const [a,b] = raw.attempts.filter(r => r.stepId === work.stepId)
  const other = raw.steps.find(s => s.kind === 'plan')
  b.retryOf = a.attemptId
  raw.attempts.push({...a, stepId:other.stepId})
  raw.rulings = [{id:'check',stepId:work.stepId,attemptId:a.attemptId}]
  await board.sync(P)
  for (let i = 0; i < 2; i++) {
    const q = (await board.expandTask(P,T)).tasks[0]
    assert.ok(!q.attempts.some(r => r.attemptId === a.attemptId))
    assert.ok(q.steps.every(s => s.attemptId !== a.attemptId))
    assert.equal(q.attempts.find(r => r.attemptId === b.attemptId).retryOf,null)
    assert.equal(q.events[0].attemptId,null)
    assert.ok(q.gaps.includes('attempt_step_unknown'))
    assert.equal(q.detail,'partial')
    raw.attempts.reverse()
  }
})

test('revision: consistent repeated steps, attempts and letter evidence still deduplicate', async t => {
  const { board, item, raw, page } = capture(t)
  for (const rows of [item.steps,raw.steps,raw.attempts,page.letters]) rows.push(...structuredClone(rows))
  await board.sync(P)
  assert.deepEqual(await board.expandTask(P,T), sample)
})

test('revision: empty and incomplete progress preserve proven official tasks but exclude questions', async t => {
  const { board, project, r, item } = capture(t)
  project.tasks.push({taskId:'early',l2:true,phase:'executing'}, {taskId:'legacy',displayNo:'T77'},
    {taskId:'ask',phase:'answered',l2:false}, {taskId:'unconfirmed',phase:'clarify',l2:false})
  for (const rows of [[],[item]]) {
    r['progress.read'] = {items:rows,total:rows.length}
    const v = await board.sync(P)
    assert.equal(v.coverage,'partial')
    assert.ok(v.gaps.includes('directory_incomplete'))
    assert.deepEqual(v.tasks.map(q => q.taskId).sort(),[T,'early','legacy'].sort())
    assert.equal(v.tasks.find(q => q.taskId === 'early').displayNo,null)
    assert.equal(v.tasks.find(q => q.taskId === 'legacy').displayNo,'T77')
    assert.ok(v.tasks.find(q => q.taskId === 'early').gaps.includes('progress_unavailable'))
  }
  r['progress.read'] = {items:[item,{taskId:'early',steps:[]},{taskId:'legacy',steps:[]}]}
  const full = await board.sync(P)
  assert.equal(full.coverage,'complete')
  assert.deepEqual(full.gaps,[])
})

test('revision: a previous formal task missing from both projections survives as unknown, real empty stays complete', async t => {
  const { board, project, r, item, status } = capture(t)
  const old = {taskId:'old',steps:[{stepId:'work',state:'running'}]}
  r['progress.read'].items.push(old)
  await board.sync(P)
  r['progress.read'].items = [item]
  const v = await board.sync(P)
  assert.equal(v.coverage,'partial')
  assert.equal(v.tasks.find(q => q.taskId === 'old').state,'unknown')
  status.projects = [{...project,projectId:'empty',tasks:[{taskId:'ask',phase:'answered',l2:false}]}]
  r['progress.read'].items = []
  r['l2.mine'] = {tasks:[]}
  const other = await board.sync('empty')
  assert.equal(other.coverage,'complete')
  assert.deepEqual(other.tasks,[])
})

test('revision: contradictory active pointers, event targets and attempt fields degrade independently', async t => {
  const { board, raw, page } = capture(t)
  const [a,b] = raw.attempts
  const other = raw.steps.find(s => s.stepId === b.stepId)
  raw.steps.push({...other,attemptId:a.attemptId})
  raw.attempts.push({...b,memberId:'demo-003',status:'unknown'})
  const event = {noticeId:'same',operation:'alert',stepId:a.stepId,attemptId:a.attemptId}
  raw.notices = [event]
  page.notices = [{...event,stepId:b.stepId,attemptId:b.attemptId}]
  await board.sync(P)
  for (let i = 0; i < 2; i++) {
    const q = (await board.expandTask(P,T)).tasks[0]
    assert.equal(q.detail,'partial')
    assert.ok(!q.attempts.some(x => x.attemptId === a.attemptId))
    assert.ok(q.steps.every(s => s.attemptId !== a.attemptId))
    const known = q.attempts.find(x => x.attemptId === b.attemptId)
    assert.equal(known.memberId,null)
    assert.equal(known.status,'unknown')
    assert.equal(known.stepId,b.stepId)
    assert.equal(q.events.length,1)
    assert.equal(q.events[0].stepId,null)
    assert.equal(q.events[0].attemptId,null)
    assert.ok(q.gaps.includes('event_conflict'))
    raw.steps.reverse()
    raw.attempts.reverse()
    const previous = raw.notices
    raw.notices = page.notices
    page.notices = previous
  }
})

test('revision: compare scoped task IDs rather than counts and retain numberless caller-backed evidence', async t => {
  const { board, r, project } = capture(t)
  project.tasks.push({taskId:'qa',question:true,phase:'clarify'}, {taskId:'foreign',projectId:'other',displayNo:'T04'})
  r['progress.read'] = {items:[{taskId:'different',steps:[]}],total:1}
  r['l2.mine'] = {tasks:[{taskId:'caller-task'}, {taskId:'answered',phase:'answered'},
    {taskId:'foreign',projectId:'other',displayNo:'T04'}]}
  const v = await board.sync(P)
  assert.equal(v.coverage,'partial')
  assert.deepEqual(v.tasks.map(q => q.taskId).sort(),[T,'different','caller-task'].sort())
  assert.equal(v.tasks.find(q => q.taskId === 'caller-task').displayNo,null)
  assert.equal(v.tasks.find(q => q.taskId === T).displayNo,'T01')
})

// Second targeted revision. Synthetic DSN markers and an activity-only task.
test('revision2: DSN UID and PWD assignments are removed from every display excerpt', async t => {
  const { board, project, item, raw, page } = capture(t)
  await board.sync(P)
  const cases = [
    'Driver={Example};Server=local;UID=MARKER1;PWD={MARKER2};Database=test',
    'uid = MARKER1', 'pWd={MARKER2}', 'ＤＳＮ＝local；ＵＩＤ＝MARKER1',
    'User ID=MARKER1', '"PWD": "MARKER2"', '连接串：Uid=MARKER1',
    '描述'.repeat(100) + ';PWD=MARKER2'
  ]
  for (const [i,value] of cases.entries()) {
    project.name = project.members[0].name = project.members[0].role = value
    item.title = item.steps[0].title = item.steps[0].reason = item.steps[0].next = value
    raw.result = raw.attempts[0].reason = page.letters[0].text = value
    raw.notices = [{noticeId:'probe',operation:'alert',text:value}]
    const view = await board.expandTask(P,T)
    assert.equal(view.connection,'ready')
    const q = view.tasks[0], step = q.steps[0]
    assert.ok([view.name,view.members[0].name,view.members[0].role,q.title,step.title,step.reason,
      step.next,q.result,q.attempts[0].reason,q.letters[0].text,q.events[0].text].every(v => v === null),'case '+i)
    assert.ok(!JSON.stringify(view).includes('MARKER'))
  }
  item.title = '校验 UUID=abc 和 UID 字段名'
  assert.equal((await board.sync(P)).tasks[0].title,item.title)
})

function omittedActive(t, single) {
  const ctx = capture(t)
  const { project, api, r } = ctx
  const items = Array.from({length:60}, (_,i) => ({
    taskId:'recent-'+(i+2),phase:'executing',planRev:1,steps:[]
  }))
  project.tasks = items.map((row,i) => ({taskId:row.taskId,l2:true,displayNo:'T'+String(i+2).padStart(2,'0')}))
  project.attempts = [{taskId:'early',stepId:'old-work',state:'started',memberId:'demo-006'}]
  r['l2.mine'] = {tasks:[],total:0}
  const queries = []
  api.progressRead = (projectId,key) => {
    queries.push([projectId,key])
    return key === undefined ? {items,total:items.length} : single(key)
  }
  return {...ctx,items,queries}
}

test('revision2: a 61st task outside both lists is confirmed by exactly one scoped progress read', async t => {
  const early = { taskId:'early',phase:'executing',title:'早期任务',planRev:1,
    steps:[{stepId:'old-work',ownerId:'demo-006',state:'running'}] }
  const {board,project,queries,calls,items} = omittedActive(t, key => ({items:key === 'early' ? [early] : []}))
  project.attempts.push({...project.attempts[0]}, {taskId:items[0].taskId,state:'sent'},
    {taskId:'foreign',projectId:'other',state:'started'})
  const v = await board.sync(P)
  assert.equal(v.tasks.length,61)
  const task = v.tasks.find(q => q.taskId === 'early')
  assert.equal(task.state,'running')
  assert.equal(task.displayNo,null)
  assert.equal(task.steps[0].ownerId,'demo-006')
  assert.equal(task.detail,'summary')
  assert.deepEqual(queries,[[P,undefined],[P,'early']])
  assert.ok(!calls.some(([name]) => name === 'taskRead' || name === 'l2Read'))
  assert.equal(v.coverage,'partial')
  items.unshift(early)
  const restored = await board.sync(P)
  assert.equal(restored.coverage,'complete')
  assert.equal(restored.tasks.length,61)
  assert.equal(queries.length,3)
})

test('revision2: unresolved, mismatched and question activity never invents formal tasks', async t => {
  const {board,project,queries} = omittedActive(t, key => {
    if (key === 'early') throw Object.assign(Error('unavailable'),{code:'NOT_FOUND'})
    if (key === 'other-scope') return {projectId:'foreign',items:[{taskId:key,steps:[]}]}
    if (key === 'wrong-task') return {items:[{taskId:'other',steps:[]}]}
    if (key === 'question') return {items:[{taskId:key,question:true,phase:'clarify',steps:[]}]}
    return {items:[]}
  })
  project.tasks.push({taskId:'answered',phase:'answered',l2:false})
  for (const taskId of ['other-scope','wrong-task','question','answered','empty']) {
    project.attempts.push({taskId,state:'started'})
  }
  const v = await board.sync(P)
  assert.equal(v.connection,'ready')
  assert.equal(v.coverage,'partial')
  assert.ok(v.gaps.includes('directory_incomplete'))
  assert.equal(v.tasks.length,60)
  assert.ok(v.tasks.every(q => q.taskId.startsWith('recent-')))
  assert.deepEqual(queries.map(([,key]) => key),[undefined,'early','other-scope','wrong-task','question','empty'])
})

test('revision2: denied progress cannot trigger per-task fallback or expose activity-only records', async t => {
  const {board,api,calls} = omittedActive(t, () => null)
  const requests = []
  api.progressRead = (projectId,key) => {
    requests.push([projectId,key])
    throw Object.assign(Error('denied'),{code:'NOT_AUTHORIZED'})
  }
  const v = await board.sync(P)
  assert.deepEqual(requests,[[P,undefined]])
  assert.equal(v.coverage,'partial')
  assert.equal(v.tasks.length,60)
  assert.ok(!v.tasks.some(q => q.taskId === 'early'))
  assert.ok(!calls.some(([name]) => name === 'taskRead' || name === 'l2Read'))
})

test('revision2: existing activities do not consume the lookup budget and excess unknowns stay partial', async t => {
  const {board,project,items,queries} = omittedActive(t, key => ({ items:[{taskId:key,steps:[]}] }))
  project.attempts = [
    ...items.map(r => ({taskId:r.taskId,state:'started'})),
    ...Array.from({length:65},(_,i) => ({taskId:'extra-'+i,state:'sent'}))
  ]
  const v = await board.sync(P)
  assert.equal(queries.length,65)
  assert.equal(new Set(queries.slice(1).map(([,key]) => key)).size,64)
  assert.ok(queries.slice(1).every(([,key]) => key.startsWith('extra-')))
  assert.equal(v.tasks.length,124)
  assert.equal(v.coverage,'partial')
  assert.equal(v.tasks.find(q => q.taskId === 'extra-0').state,'waiting')
  assert.ok(!v.tasks.some(q => q.taskId === 'extra-64'))
})
