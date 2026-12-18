import test from 'node:test'
import assert from 'node:assert/strict'
import { createAgentRuntime, RUNTIME_READ_OPS } from '../../../tests/support/agent-runtime.mjs'
import { createBoard } from '../index.mjs'

async function simulate(mode) {
  const runtime = createAgentRuntime()
  const { gateway, controls } = runtime.handles
  const observers = Array.from({length:mode === 'baseline' ? 0 : mode === 'both' ? 2 : 1},
    () => createBoard(gateway))
  const projectId = 'ctrl-project'
  try {
    await runtime.runScript({ async onTick(label) {
      if (label === 'after-2') {
        if (mode === 'both') observers.pop().close()
        if (mode === 'interrupted') controls.disconnect()
        if (mode === 'lost') observers.pop().close()
      }
      if (mode === 'interrupted' && label === 'after-3') controls.reconnect()
      if (mode === 'lost' && label === 'after-4') observers.push(createBoard(gateway))
      const results = await Promise.all(observers.map(async board => {
        const p = await board.sync(projectId)
        if (mode === 'interrupted' && label === 'after-2') {
          assert.equal(p.connection, 'offline')
          assert.ok(p.syncedAt)
          return p
        }
        assert.equal(p.connection,'ready')
        if (mode === 'interrupted' && label === 'after-3') assert.ok(p.gaps.includes('history_incomplete'))
        const expanded = await board.expandTask(projectId, p.tasks[0].taskId)
        assert.equal(expanded.tasks[0].displayNo,'T01')
        if (label === 'after-3') assert.equal(expanded.tasks[0].steps.filter(s => s.state === 'running').length,2)
        if (label === 'after-6') assert.equal(expanded.tasks[0].state,'ended')
        return expanded
      }))
      if (results.length === 2) assert.deepEqual(results[0],results[1])
    } })
    const audit = runtime.boardAudit()
    assert.equal(audit.length > 0, mode !== 'baseline')
    assert.ok(audit.every(row => RUNTIME_READ_OPS.includes(row.op)))
    return runtime.snapshot()
  } finally {
    for (const board of observers) board.close()
  }
}

test('simulated agent runtime matches no-board baseline with two observers, interruption, and disposal/reopen', async () => {
  const baseline = await simulate('baseline')
  assert.equal(baseline.modelCalls.length,5)
  assert.equal(baseline.parallelPeak,2)
  assert.equal(baseline.sessionContinuation.modelCallTurns,3)
  for (const mode of ['both','interrupted','lost']) assert.deepEqual(await simulate(mode),baseline)
})

test('API-08 loader and task-only synthetic gateway use the same factory with explicit partial coverage', async () => {
  const { loadBoardAdapter } = await import('../../../tests/support/integration-seams.mjs')
  const { createGateway, READ_OPS } = await import('../../../tests/support/gateway.mjs')
  const { buildFixture, FIXTURE_IDS } = await import('../../../tests/fixtures/synthetic.mjs')
  const { fileURLToPath } = await import('node:url')
  const entry = await loadBoardAdapter(undefined, fileURLToPath(new URL('../index.mjs',import.meta.url)))
  assert.equal(entry.status,'ready')
  const { api,readAudit } = createGateway(buildFixture())
  const board = entry.factory(api)
  try {
    for (const p of [FIXTURE_IDS.atlas,FIXTURE_IDS.harbor]) {
      await board.sync(p.project)
      const v = await board.expandTask(p.project,p.t01)
      assert.equal(v.connection,'ready')
      assert.equal(v.tasks.find(x => x.taskId === p.t01).displayNo,'T01')
    }
    const partial = await board.sync(FIXTURE_IDS.overflow.project)
    assert.equal(partial.coverage,'partial')
    assert.equal(partial.tasks.length,60)
    assert.ok(readAudit().every(r => READ_OPS.includes(r.op)))
  } finally { board.close() }
})
