'use strict'
const {test} = require('node:test')
const assert = require('node:assert/strict')
const {createDelivery, claim, record} = require('../../src/l1/delivery')

const ids = {deliveryId: 'd', projectId: 'p', taskId: 't', messageId: 'm',
  recipientId: 'owner', sessionId: 'session', routeRev: 1}
const make = options => createDelivery({...ids, now: 0, ...options})
const start = (d, attemptId = 'a', now = 0, overrides) =>
  claim(d, {attemptId, now, sessionId: d.sessionId, routeRev: d.routeRev, ...overrides})
const emit = (d, kind, now, extra) =>
  record(d, {attemptId: 'a', kind, now, ...extra})
const proof = {unsent: true, terminated: true, transient: true, effects: 'none'}
const waiting = () => emit(start(make()), 'not_sent', 1, proof)
const restart = d => JSON.parse(JSON.stringify(d))

test('creation pins recipient and route, validates fields, detaches caller-owned delays', () => {
  const retryDelays = [1, 2]
  const d = make({retryDelays, now: 8})
  retryDelays[0] = 0
  assert.deepEqual(d, {...ids, retryDelays: [1, 2], createdAt: 8, updatedAt: 8,
    status: 'queued', attempts: [], retryAt: null})
  for (const invalid of [{recipientId: ' '}, {sessionId: null}, {routeRev: -1}, {now: NaN},
    {now: -1}, {retryDelays: [1, -1]}, {retryDelays: [null]}, {retryDelays: Array(2)}]) {
    assert.throws(() => make(invalid))
  }
  const hash = '09abcde1'.repeat(8)
  assert.equal(start(make({routeRev: hash})).routeRev, hash)
})

test('claims need the pinned session and revision and a new attempt id', () => {
  const d = make()
  assert.throws(() => start(d, 'a', 0, {sessionId: 'other'}), {code: 'ROUTE_CHANGED'})
  assert.throws(() => start(d, 'a', 0, {routeRev: '1'}), {code: 'ROUTE_CHANGED'})
  assert.throws(() => start(d, ''), {code: 'INVALID_ATTEMPT'})
  assert.throws(() => start(start(d), 'b'), {code: 'NOT_QUEUED'})
  assert.throws(() => start(waiting(), 'a', 5100), {code: 'DUPLICATE_ATTEMPT'})
  assert.throws(() => start(waiting(), 'b', 5100, {routeRev: 2}), {code: 'ROUTE_CHANGED'})
  assert.throws(() => emit(d, 'sent', 0), {code: 'UNKNOWN_ATTEMPT'})
})

test('dispatch, native acceptance, work, progress and completed result are distinct receipts', () => {
  const original = make()
  let d = start(original)
  assert.equal(d.status, 'sending')
  assert.deepEqual(original.attempts, [])
  const steps = [
    ['sent', 'sent'], ['accepted', 'delivered', {turnId: 'turn'}], ['started', 'started'],
    ['progress', 'progress', {eventId: 'e1', detail: 'stage 1'}],
    ['progress', 'progress', {eventId: 'e2', detail: 'stage 2'}], ['completed', 'completed']
  ]
  for (const [i, [kind, status, extra]] of steps.entries()) {
    const before = d
    const copy = restart(before)
    d = emit(before, kind, i + 1, extra)
    assert.deepEqual(before, copy)
    assert.equal(d.status, status)
    assert.equal(d.retryAt, null)
    assert.equal(d.updatedAt, i + 1)
    assert.deepEqual(restart(d), d)
    assert.equal(emit(d, kind, i + 1, extra), d)
    assert.throws(() => start(restart(d), 'again', 999999))
  }
  assert.equal(d.attempts[0].receipts.length, steps.length)
  assert.equal(d.attempts[0].turnId, 'turn')
  assert.equal(emit(d, 'unknown', 100), d)
  assert.equal(emit(d, 'failed', 100), d)
})

test('durable retry budget survives restart, exact deadlines, duplicates and exhaustion', () => {
  let d = make()
  let now = 0
  for (const [i, delay] of [5000, 15000, 45000, null].entries()) {
    const attemptId = 'id' + i
    d = start(restart(d), attemptId, now)
    now += 10
    d = emit(restart(d), 'not_sent', now, {...proof, attemptId})
    assert.equal(emit(d, 'not_sent', now + 7, {...proof, attemptId}), d)
    if (delay !== null) {
      assert.equal(d.status, 'retry_wait')
      assert.equal(d.retryAt, now + delay)
      assert.throws(() => start(restart(d), 'early', d.retryAt - 1), {code: 'RETRY_NOT_DUE'})
      now = d.retryAt
    }
  }
  assert.equal(d.attempts.length, 4)
  assert.equal(d.status, 'failed')
  assert.equal(d.retryAt, null)
  assert.throws(() => start(restart(d), 'extra', now + 86400000))
})

test('retry requires definitive transient, unsent, terminated and no-effects evidence', () => {
  for (const bad of [{unsent: false}, {unsent: undefined}, {terminated: 'true'},
    {terminated: false}, {effects: 'unknown'}, {effects: undefined}, {turnId: 'already-accepted'}]) {
    const d = emit(start(make()), 'not_sent', 1, {...proof, ...bad})
    assert.equal(d.status, 'unknown')
    assert.equal(d.retryAt, null)
    assert.throws(() => start(d, 'later', 9999999))
  }
  for (const transient of [false, undefined, 1]) {
    assert.equal(emit(start(make()), 'not_sent', 1, {...proof, transient}).status, 'failed')
  }
  assert.equal(emit(start(make({retryDelays: []})), 'not_sent', 1, proof).status, 'failed')
  const tampered = restart(waiting())
  tampered.attempts[0].receipts[0].terminated = false
  assert.throws(() => start(tampered, 'b', 6000), {code: 'UNSAFE_RETRY'})
})

test('a disputed unsent receipt cancels waiting, a permanent failure cannot renew the timer', () => {
  const pending = waiting()
  const disputed = emit(pending, 'not_sent', 2, {...proof, terminated: false})
  assert.equal(disputed.status, 'unknown')
  assert.equal(disputed.conflict.reason, 'DISPUTED_PROOF')
  assert.equal(disputed.retryAt, null)
  const permanent = emit(pending, 'not_sent', 3, {...proof, transient: false})
  assert.equal(permanent.status, 'failed')
  assert.equal(permanent.retryAt, null)
  const failed = emit(start(make()), 'not_sent', 1, {...proof, transient: false})
  assert.equal(emit(failed, 'not_sent', 2, proof), failed)
  const overlap = emit(start(pending, 'b', 6000), 'unknown', 7000)
  assert.equal(overlap.status, 'unknown')
  assert.equal(overlap.conflict.reason, 'DISPUTED_PROOF')
})

test('no automatic resend after dispatch, turn confirmation, work, unknown impact or failure', () => {
  for (const kind of ['sent', 'accepted', 'started', 'progress', 'completed', 'unknown', 'failed']) {
    const before = emit(start(make()), kind, 1, kind === 'accepted' ? {turnId: 't'} : undefined)
    const d = emit(before, 'not_sent', 2, proof)
    assert.equal(d.retryAt, null)
    assert.equal(d.status, before.status)
    assert.throws(() => start(restart(d), 'again', 1000000))
  }
  const lost = emit(emit(start(make()), 'sent', 1), 'unknown', 2)
  assert.equal(emit(lost, 'accepted', 3, {turnId: 'turn'}).status, 'delivered')
  assert.equal(emit(lost, 'completed', 4).status, 'completed')
})

test('a late acceptance cancels retry, including an already due timer', () => {
  const d = emit(restart(waiting()), 'accepted', 5010, {turnId: 't1'})
  assert.equal(d.status, 'delivered')
  assert.equal(d.retryAt, null)
  assert.equal(d.attempts[0].turnId, 't1')
  assert.equal(emit(d, 'accepted', 5012, {turnId: 't1'}), d)
  assert.equal(emit(d, 'not_sent', 5013, proof), d)
  assert.throws(() => start(restart(d), 'b', 6000))
})

test('a late receipt for a different attempt preserves evidence and requires reconciliation', () => {
  const active = start(restart(waiting()), 'b', 5100)
  assert.equal(emit(active, 'not_sent', 5101, proof), active)
  const conflict = emit(active, 'accepted', 5102, {turnId: 'late'})
  assert.equal(conflict.status, 'unknown')
  assert.equal(conflict.conflict.reason, 'LATE_RECEIPT')
  assert.equal(conflict.attempts[0].receipts.at(-1).turnId, 'late')
  assert.deepEqual(conflict.attempts[1], active.attempts[1])
  assert.equal(emit(conflict, 'accepted', 5103, {turnId: 'late'}), conflict)
  const newer = emit(restart(conflict), 'completed', 5200, {attemptId: 'b'})
  assert.equal(newer.status, 'unknown')
  assert.equal(newer.retryAt, null)
  assert.throws(() => start(newer, 'c', 9999999), {code: 'RECONCILE_REQUIRED'})
})

test('out-of-order receipts retain confirmed work, separate conflicting turns and validate identity', () => {
  const d = start(make())
  assert.throws(() => emit(d, 'accepted', 1), {code: 'MISSING_TURN_ID'})
  assert.throws(() => emit(d, 'foo', 1), {code: 'INVALID_RECEIPT'})
  assert.throws(() => emit(d, 'sent', 1, {attemptId: 'missing'}), {code: 'UNKNOWN_ATTEMPT'})
  const p = emit(d, 'progress', 11, {eventId: 'e1', detail: 'one'})
  const p2 = emit(p, 'progress', 12, {eventId: 'e2', detail: 'two'})
  assert.equal(emit(p2, 'progress', 13, {eventId: 'e1', detail: 'one'}), p2)
  assert.throws(() => emit(p2, 'failed', 14, {eventId: 'e1'}), {code: 'EVENT_ID_REUSE'})
  const ack = emit(p2, 'accepted', 9, {turnId: 'x'})
  assert.equal(ack.status, 'progress')
  assert.equal(ack.updatedAt, 12)
  assert.equal(ack.attempts[0].turnId, 'x')
  const clash = emit(ack, 'accepted', 13, {turnId: 'y'})
  assert.equal(clash.status, 'unknown')
  assert.equal(clash.conflict.reason, 'TURN_MISMATCH')
})
