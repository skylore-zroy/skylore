'use strict'

// A conversation attached to one existing task. L0 authenticates actorId and
// persists the new state and its outgoing message in the same transaction.
// No scheduler calls, generated tasks, project restarts or implicit assignees.
const {digest, need, str} = require('../v2/common')
const {safeText} = require('../v2/context')

function id(value) {
  need(!/[\r\n]/.test(str(value, 256)), 'INVALID_ID')
  return value
}

const summary = text => str(safeText(str(text, 2400), true), 2400)
const positive = value => Number.isSafeInteger(value) && value > 0

// A completed result supersedes all earlier checkpoints for that step.
// A later partial can accompany the result but cannot replace it.
function currentRecords(records, taskId, projectId) {
  need(Array.isArray(records), 'INVALID_RECORD')
  const byStep = new Map()
  const seen = new Map()
  for (const record of records) {
    const {stepId, kind, planRev, ordinal, evidenceId} = record
    need(record.projectId == null || record.projectId === projectId, 'PROJECT_MISMATCH')
    need(record.taskId == null || record.taskId === taskId, 'TASK_MISMATCH')
    need(positive(planRev) && positive(ordinal) && ['result', 'checkpoint'].includes(kind), 'INVALID_RECORD')
    const row = {stepId: id(stepId), kind, planRev, ordinal, evidenceId: id(evidenceId), summary: summary(record.summary)}
    const previous = seen.get(evidenceId)
    if (previous) {
      need(digest(previous) === digest(row), 'EVIDENCE_CHANGED')
      continue
    }
    seen.set(evidenceId, row)
    if (!byStep.has(stepId)) byStep.set(stepId, [])
    byStep.get(stepId).push(row)
  }
  const active = []
  // Identical imports stay idempotent if the upstream enumeration changes.
  for (const key of [...byStep.keys()].sort()) {
    const rows = byStep.get(key)
    rows.sort((a, b) => a.planRev - b.planRev || a.ordinal - b.ordinal)
    let result, checkpoint
    for (const row of rows) {
      const prior = row.kind === 'result' ? result : checkpoint
      need(!prior || prior.planRev !== row.planRev || prior.ordinal !== row.ordinal, 'AMBIGUOUS_RECORD')
      if (row.kind === 'result') {
        result = row
        checkpoint = null
      } else if (!result || result.planRev !== row.planRev || result.ordinal !== row.ordinal) {
        checkpoint = row
      }
    }
    if (result) active.push(result)
    if (checkpoint) active.push(checkpoint)
  }
  return active
}

function createRepair({projectId, taskId, issueId, stepId, reporterId, deliveryId, projectLeadId, reason, records = [], planRev}) {
  for (const value of [projectId, taskId, issueId, stepId, reporterId, deliveryId, projectLeadId]) id(value)
  if (planRev!==undefined) need(positive(planRev),'INVALID_REVISION')
  return {
    ...(planRev===undefined?{}:{planRev}),
    projectId, taskId, issueId, stepId, reporterId, deliveryId, projectLeadId,
    reason: summary(reason), records: currentRecords(records, taskId, projectId),
    rev: 0, status: 'open', history: []
  }
}

function assignmentText(s, assignment, review = false) {
  const {affectedStepIds, remaining, verify} = assignment
  const evidence = s.records.filter(row => affectedStepIds.includes(row.stepId))
    .map(row => {
      const label = row.kind === 'result' ? '已完成，保留成果' : '未完成片段，仅供核对'
      return `[${row.stepId} v${row.planRev} · ${row.evidenceId}] ${label} · ${row.summary}`
    })
  return [
    '影响范围 · ' + affectedStepIds.join('、'),
    ...evidence,
    (review ? '已交付差额 · ' : '只处理本次差额 · ') + remaining,
    '定向复验 · ' + verify
  ]
}

// expectedRev also protects against a late reply from an older repair round.
// Idempotent replay is checked first, even after the issue has been resolved.
function applyRepair(state, event) {
  const {eventId, actorId, kind, expectedRev} = event
  id(eventId)
  for (const field of ['projectId', 'taskId', 'issueId', 'stepId']) {
    need(event[field] === undefined || event[field] === state[field], 'REPAIR_MISMATCH')
  }
  const hash = digest(event)
  const past = state.history.find(row => row.eventId === eventId)
  if (past) {
    need(past.hash === hash, 'ID_REUSE')
    return {state, message: null}
  }
  need(expectedRev === state.rev, 'STALE_REVISION')
  const {projectId, taskId, issueId, stepId, deliveryId, reporterId, projectLeadId} = state
  const messageId = 'repair-' + digest([projectId, taskId, issueId, eventId])
  const requireActor = (status, expected) => {
    need(state.status === status, 'INVALID_TRANSITION')
    need(actorId === expected, 'UNEXPECTED_SENDER')
  }
  const send = (status, recipientId, messageKind, lines, patch = {}) => {
    const next = {...state, ...patch, status, rev: state.rev + 1}
    const record = {eventId, hash, actorId, kind, messageId, recipientId, rev: next.rev}
    next.history = [...state.history, record]
    const text = [`问题 ${issueId} · 原步骤 ${stepId} · 第 ${next.rev} 次通信`, ...lines].join('\n')
    return {state: next, message: {messageId, taskId, senderId: actorId, recipientIds: [recipientId], kind: messageKind, text}}
  }
  switch (kind) {
    case 'assign': {
      requireActor('open', deliveryId)
      const affected = event.affectedStepIds ?? [stepId]
      need(Array.isArray(affected) && affected.length && new Set(affected).size === affected.length, 'INVALID_SCOPE')
      const assignment = {
        workerId: id(event.workerId), affectedStepIds: affected.map(id),
        remaining: summary(event.remaining), verify: summary(event.verify)
      }
      return send('assigned', assignment.workerId, 'assignment', assignmentText(state, assignment), {assignment, fix: null})
    }
    case 'blocked':
      requireActor('assigned', state.assignment?.workerId)
      return send('open', deliveryId, 'report', ['补差受阻 · ' + summary(event.reason)])
    case 'fixed': {
      requireActor('assigned', state.assignment?.workerId)
      const fix = {evidenceId: id(event.evidenceId), summary: summary(event.summary)}
      return send('verifying', reporterId, 'review', [
        ...assignmentText(state, state.assignment, true),
        '已提交补差 · ' + fix.evidenceId + ' · ' + fix.summary,
        '请仅复验上述变更并反馈结论。'
      ], {fix})
    }
    case 'verified':
      requireActor('verifying', reporterId)
      need(typeof event.passed === 'boolean', 'INVALID_VERDICT')
      return send(event.passed ? 'resolved' : 'open', deliveryId, 'report', [
        (event.passed ? '复验通过' : '复验未通过') + ' · ' + state.fix.evidenceId,
        summary(event.summary)
      ])
    case 'escalate':
      requireActor('open', deliveryId)
      return send('escalated', projectLeadId, 'notice', ['需要决策 · ' + summary(event.question)])
    case 'decision':
      requireActor('escalated', projectLeadId)
      return send('open', deliveryId, 'notice', ['决策 · ' + summary(event.summary)])
    default:
      need(false, 'INVALID_EVENT')
  }
}

// Read-only import of an already checked v2 issue. Never trust a stale
// continuation's copied planRev. The attempt owns the actual revision.
function fromBoard(board, issueId) {
  function single(rows, key, value) {
    const matches = rows.filter(row => row[key] === value)
    need(matches.length === 1, 'INVALID_REFERENCE')
    return matches[0]
  }
  const issue = single(board.issues || [], 'issueId', id(issueId))
  const {taskId, stepId, ownerId, plannerId} = issue
  const task = single(board.tasks, 'taskId', taskId)
  const source = single(board.steps, 'stepId', stepId)
  need(['pending', 'escalated'].includes(issue.state) && source.taskId === taskId &&
    source.state === 'blocked' && source.issueId === issueId && source.activeAttemptId === issue.attemptId &&
    source.ownerId === ownerId && plannerId === task.roles.plannerId && task.planRev === issue.planRev, 'STALE_ISSUE')
  function linked(step, evidenceId, kind) {
    const proof = single(board.evidence, 'evidenceId', id(evidenceId))
    const attempt = single(board.attempts, 'attemptId', proof.attemptId)
    need(proof.kind === kind && typeof proof.body === 'string' &&
      proof.taskId === taskId && proof.stepId === step.stepId &&
      attempt.taskId === taskId && attempt.stepId === step.stepId && attempt.planRev <= task.planRev &&
      digest(proof.body) === proof.sha256, 'EVIDENCE_CHANGED')
    return {proof, attempt}
  }
  const {attempt} = linked(source, issue.impactId, 'reconciliation')
  const check = attempt.reconciliation
  need(attempt.attemptId === issue.attemptId && (
    (attempt.status === 'blocked' && attempt.deliveryState === 'acknowledged') ||
    (['failed', 'cancelled'].includes(attempt.status) && check?.attemptId === issue.attemptId &&
      check.terminated === true && ['none', 'cleared'].includes(check.effects))
  ), 'RECONCILE_REQUIRED')
  const records = []
  for (const step of board.steps) {
    if (step.taskId !== taskId || step.kind !== 'work' || step.state === 'superseded') continue
    const add = (ref, kind) => {
      const {proof, attempt} = linked(step, ref, kind)
      if (kind === 'result') {
        need(attempt.status === 'succeeded' && attempt.resultRef === ref, 'EVIDENCE_CHANGED')
        if (step.evidenceId === ref) {
          need(step.activeAttemptId === attempt.attemptId && step.resultHash === proof.sha256, 'EVIDENCE_CHANGED')
        }
      } else {
        need(attempt.attemptId === step.continuation.attemptId, 'EVIDENCE_CHANGED')
      }
      records.push({
        stepId: step.stepId, planRev: attempt.planRev, ordinal: attempt.ordinal, evidenceId: ref,
        kind: kind === 'result' ? 'result' : 'checkpoint', summary: safeText(proof.body, true).slice(0, 400)
      })
    }
    for (const ref of step.previousEvidence || []) add(ref, 'result')
    if (step.state === 'succeeded') add(step.evidenceId, 'result')
    if (step.continuation) add(step.continuation.partialEvidenceId, 'partial')
  }
  return createRepair({projectId: board.projectId, taskId, issueId, stepId, reporterId: ownerId,
    deliveryId: plannerId, projectLeadId: task.roles.agentId, reason: issue.reason, records,planRev:task.planRev})
}

module.exports = {createRepair, applyRepair, fromBoard}
