// Read-only fixture gateway shaped after Skylore's documented read paths:
// status.read / events.subscribe / progress.read / task.read / l2.read / l2.mine.
//
// Isolation contract (API-08-prep):
//   - createGateway() returns three SEPARATE handles:
//       api       : frozen object exposing ONLY the six read methods (handed to SUT)
//       controls  : test-only fault controls (never handed to the board/oracle)
//       readAudit : returns a deep-frozen COPY of the audit log (test harness only)
//   - The audit array itself is closure-private. The SUT cannot append, clear,
//     reorder or mutate entries, and cannot reach fault controls through `api`.

export const READ_OPS = Object.freeze([
  'status.read', 'events.subscribe', 'progress.read', 'task.read', 'l2.read', 'l2.mine',
])

const READ_METHOD_NAMES = Object.freeze([
  'statusRead', 'subscribe', 'progressRead', 'taskRead', 'l2Read', 'l2Mine',
])

export class GatewayError extends Error {
  constructor(code) {
    super(code)
    this.name = 'GatewayError'
    this.code = code
  }
}

const BASE_MS = Date.UTC(2026, 11, 17, 10, 0, 0)
const stamp = seq => new Date(BASE_MS + seq * 1000).toISOString()

export function createGateway(fixture, options = {}) {
  const state = structuredClone(fixture)
  let instanceId = options.instanceId || 'gw-inst-1'
  let seq = options.seq ?? 100
  let offline = false
  let lastSnapshot = null
  let nextFault = null
  // Closure-private audit log. Only deep-frozen copies leave this module.
  const audit = []
  const limits = new Map()

  function record(op, args) {
    // Clone args at record time so later caller mutations cannot rewrite history.
    audit.push({ op, args: structuredClone(args), seq: audit.length + 1 })
  }

  function requireOnline() {
    if (offline) throw new GatewayError('OFFLINE')
  }

  function findProject(projectId) {
    const p = state.projects[projectId]
    if (!p) throw new GatewayError('NO_PROJECT')
    return p
  }

  function findTask(projectId, taskId) {
    const p = findProject(projectId)
    const t = p.tasks.find(x => x.taskId === taskId)
    if (!t) throw new GatewayError('NOT_FOUND')
    return t
  }

  function projectSummary(p) {
    const limit = limits.has(p.projectId) ? limits.get(p.projectId) : p.tasks.length
    const listed = p.tasks.slice(0, Math.max(0, limit)).slice(-60)
    return {
      projectId: p.projectId, name: p.name, state: 'open', managerId: p.members[0]?.id,
      root: '/fixture/' + p.projectId, members: structuredClone(p.members),
      tasks: listed.map(t => ({
        taskId: t.taskId, phase: t.phase, paused: !!t.paused, planRev: t.planRev, l2: true,
        ...(t.caller ? { caller: structuredClone(t.caller) } : {}),
        ...(t.caller && t.displayNo != null ? { displayNo: t.displayNo } : {}),
      })),
      inFlight: 0, queued: 0, paused: 0, needsReconcile: 0, pendingDecision: 0,
    }
  }

  function makeSnapshot() {
    return {
      instanceId, pid: 4242, ownerPid: null, dock: false, fixture: true, state: 'ready',
      asOf: stamp(seq), cursor: { instanceId, seq }, stale: false,
      projects: Object.values(state.projects).map(projectSummary),
    }
  }

  function statusRead() {
    record('status.read', {})
    requireOnline()
    return makeSnapshot()
  }

  function subscribe(cursor) {
    record('events.subscribe', { cursor: cursor ? { instanceId: cursor.instanceId, seq: cursor.seq } : null })
    requireOnline()
    if (nextFault) {
      const fault = nextFault
      nextFault = null
      if (fault === 'duplicate') {
        if (lastSnapshot) return structuredClone(lastSnapshot)
      } else if (fault === 'stale') {
        if (lastSnapshot) {
          const stale = structuredClone(lastSnapshot)
          stale.cursor = { instanceId: stale.instanceId, seq: Math.max(0, stale.cursor.seq - 2) }
          return stale
        }
      } else {
        throw new GatewayError(fault)
      }
    }
    lastSnapshot = makeSnapshot()
    return structuredClone(lastSnapshot)
  }

  function progressRead(projectId, taskId) {
    record('progress.read', { projectId, taskId })
    requireOnline()
    const t = findTask(projectId, taskId)
    return {
      asOf: stamp(seq),
      items: [{
        taskId: t.taskId, title: t.title ?? null, phase: t.phase ?? null,
        planRev: t.planRev ?? null, updatedAt: t.updatedAt ?? null,
        steps: (t.steps || []).map(s => ({
          stepId: s.stepId, ownerId: s.ownerId ?? null, title: s.title ?? null,
          state: s.state, reason: s.reason ?? null, next: s.next ?? null,
          updatedAt: s.updatedAt ?? null,
          ...(s.branch != null ? { branch: s.branch } : {}),
          ...(s.evidenceId != null ? { evidenceId: s.evidenceId } : {}),
          ...(s.relatedStepId != null ? { relatedStepId: s.relatedStepId } : {}),
          ...(s.sourceStepId != null ? { sourceStepId: s.sourceStepId } : {}),
          ...(s.submissionId != null ? { submissionId: s.submissionId } : {}),
          ...(s.l2Mail ? { l2Mail: structuredClone(s.l2Mail) } : {}),
        })),
      }],
    }
  }

  function taskRead(projectId, taskId) {
    record('task.read', { projectId, taskId })
    requireOnline()
    const t = findTask(projectId, taskId)
    return {
      taskId: t.taskId, phase: t.phase, paused: !!t.paused, planRev: t.planRev,
      pendingDecision: false,
      steps: (t.steps || []).map(s => ({
        stepId: s.stepId, kind: s.kind || 'work', state: s.state,
        memberId: s.ownerId ?? null, sessionId: s.sessionId || 'unknown', routeRev: 1,
        branch: s.branch ?? null, evidenceId: s.evidenceId ?? null,
        relatedStepId: s.relatedStepId ?? null,
        ...(s.sourceStepId != null ? { sourceStepId: s.sourceStepId } : {}),
        ...(s.submissionId != null ? { submissionId: s.submissionId } : {}),
        ...(s.l2Mail ? { l2Mail: structuredClone(s.l2Mail) } : {}),
        attemptId: s.attemptId ?? null,
        expected: { stepRev: 1, planRev: t.planRev, bindingRev: 1, attemptId: s.attemptId ?? null, proofRev: 1 },
        allowedActions: [], resultHash: s.resultHash ?? null,
      })),
      attempts: structuredClone(t.attempts || []),
      l2: true, decisions: [],
      notices: structuredClone(t.notices || []),
      transfers: structuredClone(t.transfers || []),
      staffing: [],
      reviews: structuredClone(t.reviews || []),
      ...(t.result ? { result: t.result } : {}),
    }
  }

  function l2Read(projectId, taskId, offset = 0) {
    record('l2.read', { projectId, taskId, offset })
    requireOnline()
    const t = findTask(projectId, taskId)
    const all = t.messages || []
    const letters = all.slice(offset, offset + 12).map(m => ({
      id: m.messageId, messageId: m.messageId, taskId: t.taskId, stepId: m.stepId ?? null,
      from: m.senderId, to: m.recipientIds?.[0] ?? null, kind: m.kind, text: m.text,
      createdAt: m.createdAt, readAt: m.readAt ?? null,
      deliveryId: m.deliveryId || ('del-' + m.messageId), planRev: t.planRev,
      ...(m.sourceStepId != null ? { sourceStepId: m.sourceStepId } : {}),
      ...(m.fromStepId != null ? { fromStepId: m.fromStepId } : {}),
      ...(m.submissionId != null ? { submissionId: m.submissionId } : {}),
    }))
    return { taskId: t.taskId, letters, total: all.length }
  }

  function l2Mine(projectId, ref) {
    record('l2.mine', { projectId, ref })
    requireOnline()
    const p = findProject(projectId)
    const tasks = p.tasks.filter(t => t.caller?.ref === ref)
    return {
      total: tasks.length,
      tasks: tasks.slice(-60).map(t => ({
        taskId: t.taskId, displayNo: t.displayNo ?? null, phase: t.phase,
        paused: !!t.paused, title: t.title,
      })),
    }
  }

  // Read-only surface handed to the SUT (board/oracle/adapter).
  // It deliberately contains neither fault controls nor the audit log.
  const api = Object.freeze({
    statusRead, subscribe, progressRead, taskRead, l2Read, l2Mine,
  })

  // Test-only fault controls, kept on a separate frozen handle.
  const controls = Object.freeze({
    disconnect() { offline = true },
    reconnect({ newInstance = true } = {}) {
      offline = false
      if (newInstance) {
        instanceId += '-r'
        seq = 1
      } else {
        seq += 1
      }
    },
    setVisibleLimit(projectId, limit) {
      if (!state.projects[projectId]) throw new GatewayError('NO_PROJECT')
      limits.set(projectId, limit)
      seq += 1
    },
    injectDuplicate() { nextFault = 'duplicate' },
    injectStale() { nextFault = 'stale' },
    injectErrorNext(code = 'EIO') { nextFault = code },
    bumpSeq(n = 1) { seq += n },
  })

  // Deep-frozen snapshot of the audit log. Mutating it cannot affect the log.
  function readAudit() {
    return Object.freeze(audit.map(e => Object.freeze({
      op: e.op, seq: e.seq, args: Object.freeze(structuredClone(e.args)),
    })))
  }

  return Object.freeze({ api, controls, readAudit, readMethodNames: READ_METHOD_NAMES })
}

// Assertion helper for tests: the object handed to the SUT must expose ONLY
// read methods and must not leak controls or mutable audit state.
export function assertReadOnlySurface(api) {
  if (!Object.isFrozen(api)) throw new Error('bridge api must be frozen')
  const keys = Object.keys(api).sort()
  const expected = [...READ_METHOD_NAMES].sort()
  if (JSON.stringify(keys) !== JSON.stringify(expected)) {
    throw new Error('api exposes unexpected members: ' + keys.join(','))
  }
  for (const k of ['__controls', 'controls', 'audit', 'readAudit', 'state']) {
    if (k in api) throw new Error('api must not expose ' + k)
  }
  for (const name of READ_METHOD_NAMES) {
    if (typeof api[name] !== 'function') throw new Error('api missing read method ' + name)
  }
  return true
}
