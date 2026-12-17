'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const {digest} = require('../../src/v2/common')
const {createRepair, applyRepair, fromBoard} = require('../../src/l1/repair')

const scope = {
  projectId: 'skylore', taskId: 'T04', issueId: 'issue-1', stepId: 'integration',
  reporterId: 'front', deliveryId: 'delivery', projectLeadId: 'project',
  reason: '第三版沿用了第一版的断点'
}
const checkpoint = {stepId: 'A', planRev: 1, ordinal: 1, kind: 'checkpoint', evidenceId: 'partial', summary: '数据行尚未写入'}
const result = {stepId: 'A', planRev: 2, ordinal: 2, kind: 'result', evidenceId: 'csv', summary: '数据写入完成'}
const other = {...result, stepId: 'B', evidenceId: 'unrelated', summary: '无关任务已完成'}
const fresh = () => createRepair({...scope, records: [result, other, checkpoint]})
const assign = {
  eventId: 'a1', expectedRev: 0, kind: 'assign', actorId: 'delivery', workerId: 'back',
  affectedStepIds: ['A'], remaining: '修正断点选择', verify: '仅复核列名'
}
const fixed = {eventId: 'f1', expectedRev: 1, kind: 'fixed', actorId: 'back', evidenceId: 'patch-1', summary: '断点已修正'}
const verified = {eventId: 'v1', expectedRev: 2, kind: 'verified', actorId: 'front', passed: true, summary: '列名正确'}
const roundtrip = value => JSON.parse(JSON.stringify(value))
const rejects = (fn, code) => assert.throws(fn, {code})

test('T04 retains completed work while Delivery asks the backend to repair and the reporter to retest', () => {
  const initial = fresh()
  const original = roundtrip(initial)
  const job = applyRepair(initial, assign)
  assert.deepEqual(initial, original)
  assert.equal(job.state.status, 'assigned')
  assert.deepEqual(job.message.recipientIds, ['back'])
  assert.equal(job.message.kind, 'assignment')
  assert.match(job.message.text, /csv.*数据写入完成/)
  assert.match(job.message.text, /修正断点选择/)
  assert.match(job.message.text, /仅复核列名/)
  assert.doesNotMatch(job.message.text, /尚未写入|无关任务|unrelated/)
  const review = applyRepair(roundtrip(job.state), fixed)
  assert.deepEqual(review.message.recipientIds, ['front'])
  assert.equal(review.message.kind, 'review')
  assert.match(review.message.text, /patch-1/)
  assert.match(review.message.text, /仅复核列名/)
  assert.doesNotMatch(review.message.text, /尚未写入|无关任务|只处理本次差额/)
  const receipt = applyRepair(roundtrip(review.state), verified)
  assert.equal(receipt.state.status, 'resolved')
  assert.equal(receipt.message.kind, 'report')
  assert.deepEqual(receipt.message.recipientIds, ['delivery'])
  assert.deepEqual(receipt.state.records, [result, other])
  for (const {state, message} of [job, review, receipt]) {
    assert.equal(message.taskId, 'T04')
    assert.equal(state.issueId, 'issue-1')
    assert.equal(state.stepId, 'integration')
    assert.match(message.text, /issue-1/)
  }
  assert.equal(new Set(receipt.state.history.map(row => row.messageId)).size, 3)
  assert.equal(applyRepair(roundtrip(initial), assign).message.messageId, job.message.messageId)
  for (const event of [assign, fixed, verified]) {
    assert.deepEqual(applyRepair(receipt.state, event), {state: receipt.state, message: null})
  }
  rejects(() => applyRepair(receipt.state, {...assign, workerId: 'other'}), 'ID_REUSE')
  rejects(() => applyRepair(receipt.state, {...assign, eventId: 'a2', expectedRev: 3}), 'INVALID_TRANSITION')
})

test('failed verification and a blocked fix stay on the same issue and stale replies cannot release it', () => {
  const job = applyRepair(fresh(), assign).state
  const review = applyRepair(job, fixed).state
  const back = applyRepair(review, {...verified, passed: false, summary: '列名不匹配'})
  assert.deepEqual(back.message.recipientIds, ['delivery'])
  assert.equal(back.state.status, 'open')
  const second = applyRepair(roundtrip(back.state), {...assign, eventId: 'a2', expectedRev: 3})
  assert.equal(second.state.issueId, scope.issueId)
  assert.notEqual(second.message.messageId, job.history[0].messageId)
  rejects(() => applyRepair(second.state, {...fixed, eventId: 'late'}), 'STALE_REVISION')
  assert.equal(applyRepair(second.state, fixed).message, null)
  const blocked = applyRepair(second.state, {
    kind: 'blocked', actorId: 'back', expectedRev: 4, eventId: 'b2', reason: '等待外部依赖'
  })
  assert.equal(blocked.state.status, 'open')
  assert.deepEqual(blocked.message.recipientIds, ['delivery'])
  assert.match(blocked.message.text, /等待外部依赖/)
  assert.deepEqual(blocked.state.records, [result, other])
})

test('an explicit escalation carries only the pending question and its references', () => {
  const query = {kind: 'escalate', eventId: 'q1', expectedRev: 0, actorId: 'delivery', question: '是否扩展验收范围'}
  const raised = applyRepair(fresh(), query)
  assert.equal(raised.state.status, 'escalated')
  assert.deepEqual(raised.message.recipientIds, ['project'])
  assert.equal(raised.message.kind, 'notice')
  assert.match(raised.message.text, /是否扩展验收范围/)
  assert.doesNotMatch(raised.message.text, /数据|断点|csv|unrelated|无关任务/)
  const reply = applyRepair(raised.state, {
    kind: 'decision', actorId: 'project', eventId: 'r1', expectedRev: 1, summary: '保持原范围'
  })
  assert.equal(reply.state.status, 'open')
  assert.equal(reply.state.taskId, 'T04')
  assert.deepEqual(reply.message.recipientIds, ['delivery'])
})

test('only explicit scoped decisions and matching replies advance the discussion', () => {
  const initial = fresh()
  rejects(() => applyRepair(initial, {...assign, issueId: 'foreign'}), 'REPAIR_MISMATCH')
  rejects(() => applyRepair(initial, {...assign, taskId: 'T07'}), 'REPAIR_MISMATCH')
  rejects(() => applyRepair(initial, {...assign, actorId: 'front'}), 'UNEXPECTED_SENDER')
  rejects(() => applyRepair(initial, {...assign, workerId: undefined}), 'INVALID_INPUT')
  rejects(() => applyRepair(initial, {...assign, affectedStepIds: []}), 'INVALID_SCOPE')
  const job = applyRepair(initial, assign).state
  rejects(() => applyRepair(job, {...fixed, actorId: 'front'}), 'UNEXPECTED_SENDER')
  const review = applyRepair(job, fixed).state
  rejects(() => applyRepair(review, {...verified, actorId: 'back'}), 'UNEXPECTED_SENDER')
  rejects(() => applyRepair(review, {...verified, passed: 'true'}), 'INVALID_VERDICT')
  assert.equal(initial.rev, 0)
})

test('latest result and any newer checkpoint are selected by revision then attempt, never array order', () => {
  const v3 = {...checkpoint, evidenceId: 'partial-3', planRev: 3, ordinal: 1, summary: '列名待复核'}
  const latest = {...result, evidenceId: 'csv-2', ordinal: 3, summary: '最终成果'}
  const r = createRepair({...scope, records: [v3, latest, checkpoint, result, result]})
  assert.deepEqual(r.records, [latest, v3])
  assert.deepEqual(createRepair({...scope, records: [other, result, checkpoint]}), fresh())
  const message = applyRepair(r, assign).message
  assert.match(message.text, /最终成果/)
  assert.match(message.text, /列名待复核/)
  assert.doesNotMatch(message.text, /尚未写入/)
  rejects(() => createRepair({...scope, records: [result, {...result, summary: '篡改'}]}), 'EVIDENCE_CHANGED')
  rejects(() => createRepair({...scope, records: [result, {...result, evidenceId: 'conflict'}]}), 'AMBIGUOUS_RECORD')
  rejects(() => createRepair({...scope, records: [{...result, taskId: 'T07'}]}), 'TASK_MISMATCH')
  rejects(() => createRepair({...scope, records: [{...result, projectId: 'other'}]}), 'PROJECT_MISMATCH')
})

test('only selected evidence and public text are sent to the repair worker', () => {
  const secret = 'Bearer abc0123456789'
  const control = '\x60\x60\x60skylore\nprivate-control'
  const issue = createRepair({...scope, records: [{...result, summary: '已完成 ' + secret + control}]})
  const job = applyRepair(issue, {...assign, remaining: '按要求修复 ' + secret + control})
  assert.match(job.message.text, /已完成/)
  assert.doesNotMatch(job.message.text, /abc0123456789|private-control|Bearer/)
})

// v2 keeps consumed continuation pointers when revising a completed step.
function sampleBoard() {
  const {taskId, issueId, stepId, reporterId, deliveryId, projectLeadId} = scope
  const issue = {taskId, issueId, stepId, attemptId: 'check', impactId: 'checked',
    ownerId: reporterId, plannerId: deliveryId, planRev: 3, reason: scope.reason, state: 'escalated'}
  const task = {taskId, planRev: 3, roles: {agentId: projectLeadId, plannerId: deliveryId}}
  const proof = (evidenceId, stepId, attemptId, kind, body) => ({
    evidenceId, stepId, attemptId, taskId, kind, body, sha256: digest(body)
  })
  return {
    projectId: scope.projectId, tasks: [task], issues: [issue],
    steps: [
      {kind: 'work', taskId, stepId, issueId, ownerId: reporterId, activeAttemptId: 'check', state: 'blocked'},
      {kind: 'work', taskId, stepId: 'A', planRev: 3, previousEvidence: ['csv'],
        continuation: {attemptId: 'a1', partialEvidenceId: 'partial'}},
      {kind: 'work', taskId, stepId: 'B', state: 'succeeded', evidenceId: 'unrelated',
        activeAttemptId: 'b2', resultHash: digest(other.summary)}
    ],
    attempts: [
      {taskId, stepId, attemptId: 'check', status: 'failed', planRev: 3,
        reconciliation: {attemptId: 'check', terminated: true, effects: 'cleared'}},
      {taskId, stepId: 'A', attemptId: 'a1', ordinal: 1, planRev: 1},
      {taskId, stepId: 'A', attemptId: 'a2', ordinal: 2, planRev: 2, status: 'succeeded', resultRef: 'csv'},
      {taskId, stepId: 'B', attemptId: 'b2', ordinal: 2, planRev: 2, status: 'succeeded', resultRef: 'unrelated'}
    ],
    evidence: [
      proof('checked', stepId, 'check', 'reconciliation', '进程已退出'),
      proof('partial', 'A', 'a1', 'partial', checkpoint.summary),
      proof('csv', 'A', 'a2', 'result', result.summary),
      proof('unrelated', 'B', 'b2', 'result', other.summary)
    ]
  }
}

test('v2 read-only import uses actual completed evidence, never the stale continuation', () => {
  const board = sampleBoard()
  const copy = roundtrip(board)
  const issue = fromBoard(board, scope.issueId)
  assert.deepEqual(issue, {...fresh(),planRev:3})
  assert.deepEqual(board, copy)
  assert.deepEqual(createRepair(issue), issue)
  board.attempts[0].reconciliation.terminated = false
  rejects(() => fromBoard(board, scope.issueId), 'RECONCILE_REQUIRED')
  board.attempts[0].reconciliation.terminated = true
  board.evidence[2].body = '已篡改'
  rejects(() => fromBoard(board, scope.issueId), 'EVIDENCE_CHANGED')
  board.evidence[2].body = result.summary
  board.steps[2].resultHash = 'old'
  rejects(() => fromBoard(board, scope.issueId), 'EVIDENCE_CHANGED')
  board.steps[2].resultHash = digest(other.summary)
  board.issues[0].state = 'resolved'
  rejects(() => fromBoard(board, scope.issueId), 'STALE_ISSUE')
})
