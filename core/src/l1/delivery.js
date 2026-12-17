'use strict'

// One immutable delivery per message and recipient. The owner serializes
// transitions in its existing store and commits claim() before starting I/O.
const defaultDelays = [5000, 15000, 45000]
const phases = ['sending', 'sent', 'delivered', 'started', 'progress', 'completed']
const kinds = ['sent', 'accepted', 'started', 'progress', 'completed', 'failed', 'unknown', 'not_sent']
const positive = kind => phases.includes(kind) || kind === 'accepted'
const time = value => Number.isSafeInteger(value) && value >= 0
const identifier = value => typeof value === 'string' && !!value.trim()

function check(ok, code) {
  if (!ok) throw Object.assign(new Error(code), { code })
}

function createDelivery({deliveryId, projectId, taskId, messageId, recipientId, sessionId,
                         routeRev, now, retryDelays = defaultDelays}) {
  check([deliveryId, projectId, taskId, messageId, recipientId, sessionId].every(identifier),
    'INVALID_DELIVERY')
  check(time(routeRev) || identifier(routeRev), 'INVALID_ROUTE')
  check(time(now), 'INVALID_TIME')
  check(Array.isArray(retryDelays) && [...retryDelays].every(time), 'INVALID_DELAYS')
  return {deliveryId, projectId, taskId, messageId, recipientId, sessionId, routeRev,
    createdAt: now, updatedAt: now, retryDelays: [...retryDelays], retryAt: null,
    status: 'queued', attempts: []}
}

function confirmedUnsent(e) {
  return e.unsent === true && e.terminated === true && e.effects === 'none' && e.turnId === undefined
}

function claim(d, {attemptId, now, sessionId, routeRev}) {
  check(identifier(attemptId), 'INVALID_ATTEMPT')
  check(time(now) && now >= d.updatedAt, 'INVALID_TIME')
  check(d.sessionId === sessionId && d.routeRev === routeRev, 'ROUTE_CHANGED')
  check(!d.attempts.some(a => a.attemptId === attemptId), 'DUPLICATE_ATTEMPT')
  check(!d.conflict, 'RECONCILE_REQUIRED')
  if (d.status === 'retry_wait') {
    const last = d.attempts.at(-1)
    const proof = last?.receipts.at(-1)
    const delay = d.retryDelays[d.attempts.length - 1]
    check(last?.status === 'not_sent' && proof?.kind === 'not_sent' && confirmedUnsent(proof)
      && proof.transient === true && time(delay) && time(d.retryAt) && d.retryAt === proof.at + delay,
      'UNSAFE_RETRY')
    check(now >= d.retryAt, 'RETRY_NOT_DUE')
  } else {
    check(d.status === 'queued' && d.attempts.length === 0, 'NOT_QUEUED')
  }
  const attempt = {attemptId, status: 'sending', claimedAt: now, updatedAt: now, receipts: []}
  return {...d, status: 'sending', updatedAt: now, retryAt: null, attempts: [...d.attempts, attempt]}
}

// Store only transport evidence. Prompts, model output and API payloads belong
// in the caller's message store, never in the retry queue.
function receipt(e) {
  const r = {kind: e.kind, at: e.now}
  check(time(e.now) && kinds.includes(e.kind), 'INVALID_RECEIPT')
  if (e.kind === 'accepted') check(identifier(e.turnId), 'MISSING_TURN_ID')
  if (e.eventId !== undefined) check(identifier(e.eventId), 'INVALID_EVENT_ID')
  for (const key of ['eventId', 'turnId', 'reason', 'detail']) {
    if (e[key] !== undefined) {
      check(typeof e[key] === 'string', 'INVALID_RECEIPT')
      r[key] = e[key]
    }
  }
  if (e.kind === 'not_sent') {
    r.transient = e.transient === true
    r.unsent = e.unsent === true
    r.terminated = e.terminated === true
    r.effects = e.effects === 'none' ? 'none' : 'unconfirmed'
  }
  return r
}

function duplicate(a, r) {
  if (r.eventId) {
    const prior = a.receipts.find(x => x.eventId === r.eventId)
    if (prior) {
      check(prior.kind === r.kind && prior.turnId === r.turnId && prior.detail === r.detail
        && prior.reason === r.reason && prior.transient === r.transient && prior.unsent === r.unsent
        && prior.terminated === r.terminated && prior.effects === r.effects, 'EVENT_ID_REUSE')
      return true
    }
  }
  // Milestone receipts are unique per attempt even when a transport sends a
  // fresh event id. Progress can legitimately occur multiple times.
  return a.receipts.some(x => {
    if (x.kind !== r.kind || x.turnId !== r.turnId) return false
    if (r.kind === 'progress') return !r.eventId && x.at === r.at && x.detail === r.detail
    if (r.kind === 'not_sent') return x.transient === r.transient && x.unsent === r.unsent &&
      x.terminated === r.terminated && x.effects === r.effects
    if (r.kind === 'unknown') return a.status === 'unknown'
    return true
  })
}

function record(d, e) {
  const i = d.attempts.findIndex(a => a.attemptId === e.attemptId)
  check(i >= 0, 'UNKNOWN_ATTEMPT')
  const a = d.attempts[i]
  const r = receipt(e)
  check(r.at >= a.claimedAt, 'INVALID_TIME')
  if (duplicate(a, r)) return d
  const latest = i === d.attempts.length - 1
  const differentTurn = r.turnId && a.turnId && r.turnId !== a.turnId
  // A contradictory follow-up invalidates an earlier permission to retry.
  // This also covers new uncertainty about an already superseded attempt.
  const disputed = a.status === 'not_sent' &&
    (r.kind === 'not_sent' && !confirmedUnsent(r) || !latest && r.kind === 'unknown')
  const conflict = differentTurn || disputed || (!latest && positive(r.kind))
  if (!latest && !conflict) return d

  const updatedAt = Math.max(d.updatedAt, r.at)
  const attempts = d.attempts.slice()
  const next = {...a, updatedAt: Math.max(a.updatedAt, r.at), receipts: [...a.receipts, r]}
  attempts[i] = next
  const result = {...d, updatedAt, attempts, retryAt: null}
  if (conflict || d.conflict) {
    // Preserve both attempts. Never cancel an executing turn or let a late
    // completion silently resolve two possible writers.
    result.conflict = d.conflict || {attemptId: a.attemptId, kind: r.kind, at: r.at,
      reason: differentTurn ? 'TURN_MISMATCH' : disputed ? 'DISPUTED_PROOF' : 'LATE_RECEIPT'}
    result.status = 'unknown'
    return result
  }
  if (a.status === 'completed' || a.status === 'failed') return d
  if (r.kind === 'not_sent') {
    // Only an attempt that never reached dispatch may enter automatic retry.
    if (a.status !== 'sending' && !(d.status === 'retry_wait' && !r.transient)) return d
    if (!confirmedUnsent(r)) {
      next.status = result.status = 'unknown'
    } else {
      next.status = 'not_sent'
      const delay = d.retryDelays[i]
      if (r.transient && time(delay) && time(r.at + delay)) {
        result.status = 'retry_wait'
        result.retryAt = r.at + delay
      } else {
        result.status = 'failed'
      }
    }
  } else if (r.kind === 'failed' || r.kind === 'unknown') {
    next.status = result.status = r.kind
  } else {
    if (r.turnId) next.turnId = r.turnId
    // An acknowledgement is stronger evidence than a scheduled retry.
    // Late milestones can fill gaps but cannot regress confirmed progress.
    const status = r.kind === 'accepted' ? 'delivered' : r.kind
    if (a.status === 'unknown' && status === 'sent') return d
    next.status = result.status = phases.indexOf(status) > phases.indexOf(a.status)
      ? status : a.status
  }
  return result
}

module.exports = {createDelivery, claim, record}
