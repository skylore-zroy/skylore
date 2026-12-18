// Deterministic SIMULATED agent runtime for API-08 read-only autonomy controls.
// This is NOT a real Codex or DeepSeek Harness process. It models the seven
// compared dimensions (permissions, tools, communication, message state,
// scheduling, model calls, session continuation) plus wakeups/parallelism.
// Board observers only receive a frozen read-only gateway; all agent actions
// stay private to the runtime script.

const BASE_MS = Date.UTC(2026, 11, 17, 12, 0, 0)

const MEMBERS = [
  { id: 'r-proj', name: 'Project', role: 'project', provider: 'fixture' },
  { id: 'r-del', name: 'Delivery', role: 'delivery', provider: 'fixture' },
  { id: 'r-review', name: 'Review', role: 'review', provider: 'fixture' },
  { id: 'r-api', name: '接口工程师', role: 'worker', provider: 'fixture' },
  { id: 'r-fe', name: '前端工程师', role: 'worker', provider: 'fixture' },
]

export const RUNTIME_READ_OPS = Object.freeze([
  'status.read', 'events.subscribe', 'progress.read', 'task.read', 'l2.read',
])

function offlineError() {
  return Object.assign(new Error('OFFLINE'), { code: 'OFFLINE' })
}

export function createAgentRuntime() {
  let clock = 0
  let ident = 0
  const stamp = () => new Date(BASE_MS + (++clock) * 1000).toISOString()
  const nextId = prefix => `${prefix}-${++ident}`

  const initialPermissions = [
    { connection: 'claude-code', mode: 'native', approvals: 'on-request', writeScope: 'workspace', directMemberChat: true, parallel: true },
    { connection: 'deepseek-harness', mode: 'native', approvals: 'on-request', writeScope: 'workspace', directMemberChat: true, parallel: true },
  ]
  const state = {
    permissions: structuredClone(initialPermissions),
    approvals: [{ id: 'appr-connection-default', connection: 'claude-code', scope: 'workspace', state: 'approved' }],
    tools: [],
    sessions: new Map([
      ['r-api', { memberId: 'r-api', sessionId: 'sess-api-existing', turns: 0 }],
    ]),
    messages: [],
    modelCalls: [],
    wakeups: 0,
    steps: [{
      stepId: 'ctrl-start', taskId: 'ctrl-t01', title: '发起对照任务', ownerId: 'r-proj',
      state: 'succeeded', updatedAt: new Date(BASE_MS).toISOString(), reason: null, next: null,
    }],
    task: {
      taskId: 'ctrl-t01', displayNo: 'T01', title: '对照任务', phase: 'running',
      paused: false, planRev: 1, l2: true, caller: { ref: 'conv-ctrl-1' },
      updatedAt: new Date(BASE_MS).toISOString(), result: null,
    },
    maxParallel: 0,
  }

  // Gateway bookkeeping (not part of the compared agent state).
  let revision = 1
  let gatewayInstance = 'ctrl-gw-1'
  let offline = false
  let nextFault = null
  const audit = []

  function log(op) {
    audit.push({ op, seq: audit.length + 1 })
  }

  function requireOnline() {
    if (offline) throw offlineError()
  }

  function memberName(id) {
    return MEMBERS.find(m => m.id === id)?.name || id
  }

  function sessionFor(memberId) {
    let s = state.sessions.get(memberId)
    if (!s) {
      s = { memberId, sessionId: `sess-${memberId.replace(/^r-/, '')}-new`, turns: 0 }
      state.sessions.set(memberId, s)
    }
    return s
  }

  function updateParallel() {
    const running = state.steps.filter(s => s.state === 'running').length
    if (running > state.maxParallel) state.maxParallel = running
  }

  // --- Agent actions (private; only the deterministic script invokes them) ---
  function useTool(memberId, tool, target) {
    state.tools.push({ seq: state.tools.length + 1, memberId, member: memberName(memberId), tool, target })
  }

  function modelCall(memberId, purpose, { sessionId } = {}) {
    const s = sessionFor(memberId)
    if (sessionId && sessionId !== s.sessionId) throw new Error('SESSION_MISMATCH')
    s.turns += 1
    const call = {
      seq: state.modelCalls.length + 1, id: nextId('mc'), memberId,
      sessionId: s.sessionId, purpose, turnsInSession: s.turns,
    }
    state.modelCalls.push(call)
    return call
  }

  function wakeup(memberId) {
    state.wakeups += 1
    return { memberId, wakeups: state.wakeups }
  }

  function sendDirect(fromId, recipient, text) {
    const message = {
      messageId: nextId('msg'), taskId: 'ctrl-t01', from: fromId, to: recipient,
      text, state: 'accepted', readAt: null, receipt: null, createdAt: stamp(),
    }
    state.messages.push(message)
    revision += 1
    return message
  }

  function ackMessage(messageId) {
    const m = state.messages.find(x => x.messageId === messageId)
    if (!m) throw new Error('MESSAGE_NOT_FOUND')
    m.readAt = stamp()
    m.state = 'read'
    m.receipt = 'explicit-member-ack'
    revision += 1
    return m
  }

  function scheduleStep(stepId, title, ownerId) {
    if (state.steps.some(s => s.stepId === stepId)) throw new Error('STEP_EXISTS')
    state.steps.push({
      stepId, taskId: 'ctrl-t01', title, ownerId, state: 'queued',
      updatedAt: stamp(), reason: null, next: null,
      dispatchAt: new Date(BASE_MS + clock * 1000).toISOString(),
    })
    revision += 1
  }

  function startStep(stepId) {
    const s = state.steps.find(x => x.stepId === stepId)
    if (!s) throw new Error('STEP_NOT_FOUND')
    s.state = 'running'
    s.startedAt = stamp()
    s.updatedAt = s.startedAt
    updateParallel()
    revision += 1
  }

  function finishStep(stepId, outcome) {
    const s = state.steps.find(x => x.stepId === stepId)
    if (!s) throw new Error('STEP_NOT_FOUND')
    s.state = 'succeeded'
    s.next = outcome
    s.finishedAt = stamp()
    s.updatedAt = s.finishedAt
    revision += 1
  }

  function attempts() {
    const rows = []
    for (const s of state.steps) {
      if (!s.startedAt) continue
      rows.push({
        attemptId: 'att-' + s.stepId, stepId: s.stepId, taskId: 'ctrl-t01', memberId: s.ownerId,
        sessionId: 'sim-session', routeRev: 1, status: s.state === 'running' ? 'running' : s.state,
        deliveryId: 'del-' + s.stepId, deliveryState: 'delivered', workerEpoch: 1, retryOf: null,
        reason: s.reason, claimedAt: s.startedAt, preparingAt: s.dispatchAt || s.startedAt,
        dispatchAt: s.dispatchAt || s.startedAt, finishedAt: s.finishedAt || null,
      })
    }
    return rows
  }

  function taskSnapshotSummary() {
    return {
      taskId: state.task.taskId, phase: state.task.phase, paused: state.task.paused,
      planRev: state.task.planRev, l2: true, caller: structuredClone(state.task.caller),
      displayNo: state.task.displayNo,
    }
  }

  function statusSnapshot() {
    return {
      instanceId: gatewayInstance, pid: 5151, ownerPid: null, dock: false, fixture: true,
      state: 'ready', asOf: new Date(BASE_MS + revision * 1000).toISOString(),
      cursor: { instanceId: gatewayInstance, seq: revision }, stale: false,
      projects: [{
        projectId: 'ctrl-project', name: '对照项目', state: 'open', managerId: 'r-proj',
        root: '/fixture/ctrl-project', members: structuredClone(MEMBERS),
        tasks: [taskSnapshotSummary()],
        inFlight: 0, queued: 0, paused: 0, needsReconcile: 0, pendingDecision: 0,
      }],
    }
  }

  // --- Frozen read-only gateway handed to board observers ---
  const gateway = Object.freeze({
    statusRead() {
      log('status.read')
      requireOnline()
      return statusSnapshot()
    },
    subscribe() {
      log('events.subscribe')
      if (nextFault) {
        const fault = nextFault
        nextFault = null
        if (fault !== 'duplicate' && fault !== 'stale') throw Object.assign(new Error(fault), { code: fault })
      }
      requireOnline()
      return structuredClone(statusSnapshot())
    },
    progressRead(projectId, taskId) {
      log('progress.read')
      requireOnline()
      if (projectId !== 'ctrl-project' || taskId !== state.task.taskId) {
        throw Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND' })
      }
      return {
        asOf: new Date(BASE_MS + revision * 1000).toISOString(),
        items: [{
          taskId: state.task.taskId, title: state.task.title, phase: state.task.phase,
          planRev: state.task.planRev, updatedAt: state.task.updatedAt,
          steps: state.steps.map(s => ({
            stepId: s.stepId, ownerId: s.ownerId, title: s.title, state: s.state,
            reason: s.reason, next: s.next, updatedAt: s.updatedAt,
          })),
        }],
      }
    },
    taskRead(projectId, taskId) {
      log('task.read')
      requireOnline()
      if (projectId !== 'ctrl-project' || taskId !== state.task.taskId) {
        throw Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND' })
      }
      return {
        taskId: state.task.taskId, phase: state.task.phase, paused: state.task.paused,
        planRev: state.task.planRev, pendingDecision: false,
        steps: state.steps.map(s => ({
          stepId: s.stepId, kind: 'work', state: s.state, memberId: s.ownerId,
          sessionId: 'sim-session', routeRev: 1, attemptId: s.startedAt ? 'att-' + s.stepId : null,
          expected: { stepRev: 1, planRev: state.task.planRev, bindingRev: 1, attemptId: null, proofRev: 1 },
          allowedActions: [], resultHash: null,
        })),
        attempts: attempts(),
        l2: true, decisions: [], notices: [], transfers: [], staffing: [], reviews: [],
        ...(state.task.result ? { result: state.task.result } : {}),
      }
    },
    l2Read(projectId, taskId, offset = 0) {
      log('l2.read')
      requireOnline()
      if (projectId !== 'ctrl-project' || taskId !== state.task.taskId) {
        throw Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND' })
      }
      const letters = state.messages.slice(offset, offset + 12).map(m => ({
        id: m.messageId, messageId: m.messageId, taskId: m.taskId, stepId: null,
        from: m.from, to: m.to, kind: 'consult', text: m.text, createdAt: m.createdAt,
        readAt: m.readAt, deliveryId: 'del-' + m.messageId, planRev: 1,
      }))
      return { taskId: state.task.taskId, letters, total: state.messages.length }
    },
  })

  // Harness-only controls, not reachable from the gateway object.
  const controls = {
    disconnect() { offline = true },
    reconnect() { offline = false; gatewayInstance += '-r' },
    failNextSubscribe(code = 'OFFLINE') { nextFault = code },
    markBoardCrashProbe() {},
  }

  async function runScript(hooks = {}) {
    const tick = async label => {
      if (hooks.onTick) await hooks.onTick(label, state)
    }
    await tick('before')

    useTool('r-api', 'read_file', 'src/l2/service.js')
    modelCall('r-api', 'analyze', { sessionId: 'sess-api-existing' })
    wakeup('r-api')
    await tick('after-1')

    const firstDirect = sendDirect('r-api', 'r-fe', '请确认字段映射与分页校验。')
    await tick('after-2')

    scheduleStep('ctrl-s-api', '实现接口适配', 'r-api')
    startStep('ctrl-s-api'); wakeup('r-api')
    scheduleStep('ctrl-s-fe', '绘制任务列表', 'r-fe')
    startStep('ctrl-s-fe'); wakeup('r-fe')
    useTool('r-api', 'write_file', 'api/src/adapter.mjs')
    modelCall('r-api', 'implement', { sessionId: 'sess-api-existing' })
    useTool('r-fe', 'read_file', 'api/prototype/board.js')
    modelCall('r-fe', 'implement')
    await tick('after-3')

    finishStep('ctrl-s-fe', 'submitted')
    modelCall('r-fe', 'verify')
    ackMessage(firstDirect.messageId)
    sendDirect('r-fe', 'r-api', '列表初稿已完成，等待接口。')
    await tick('after-4')

    finishStep('ctrl-s-api', 'submitted')
    modelCall('r-api', 'follow-up', { sessionId: 'sess-api-existing' })
    scheduleStep('ctrl-s-summary', '汇总交付', 'r-del')
    startStep('ctrl-s-summary'); wakeup('r-del')
    finishStep('ctrl-s-summary', 'delivered')
    state.task.phase = 'delivered'
    state.task.result = '对照任务已交付。'
    state.task.updatedAt = stamp()
    revision += 1
    await tick('after-5')
    await tick('after-6')
    return snapshot()
  }

  function snapshot() {
    const sessions = [...state.sessions.values()]
      .map(s => ({ memberId: s.memberId, member: memberName(s.memberId), sessionId: s.sessionId, turns: s.turns }))
      .sort((a, b) => a.memberId.localeCompare(b.memberId))
    return {
      permissions: structuredClone(state.permissions),
      approvals: structuredClone(state.approvals),
      tools: structuredClone(state.tools),
      // communication + message state are compared separately on purpose
      communication: state.messages.map(m => ({ messageId: m.messageId, from: m.from, to: m.to, text: m.text, createdAt: m.createdAt })),
      messageState: state.messages.map(m => ({ messageId: m.messageId, state: m.state, readAt: m.readAt, receipt: m.receipt })),
      scheduling: state.steps.map(s => ({
        stepId: s.stepId, taskId: s.taskId, ownerId: s.ownerId, state: s.state,
        dispatchAt: s.dispatchAt || null, startedAt: s.startedAt || null, finishedAt: s.finishedAt || null,
      })),
      modelCalls: structuredClone(state.modelCalls),
      sessions,
      sessionContinuation: {
        member: 'r-api',
        sessionId: 'sess-api-existing',
        modelCallTurns: sessions.find(s => s.memberId === 'r-api')?.turns ?? 0,
      },
      wakeups: state.wakeups,
      parallelPeak: state.maxParallel,
      task: { phase: state.task.phase, result: state.task.result },
    }
  }

  function boardAudit() {
    return audit.map(x => ({ ...x }))
  }

  return {
    runScript, snapshot, boardAudit,
    handles: Object.freeze({ gateway, controls }),
  }
}
