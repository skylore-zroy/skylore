import { empty, gap, id, list, revision } from './project.mjs'
import { readProject } from './snapshot.mjs'
export { createCliGateway } from './cli.mjs'

function projectOf(status, projectId) {
  const rows = list(status?.projects).filter(p => p?.projectId === projectId)
  return rows.length === 1 ? rows[0] : null
}
function cursorOf(status) {
  const c = status?.cursor
  return id(c?.instanceId) && revision(c.seq) !== null ? { instanceId: c.instanceId, seq: c.seq } : null
}
function fingerprint(status, p) {
  // status.asOf, project.asOf and global seq can change on a read without any project change.
  return JSON.stringify([status?.state, status?.stale, p?.workerEpoch, p?.projectRev, p?.scopeRev,
    p?.viewId, p?.state, p?.stale, list(p?.attempts).map(a => [a?.taskId, a?.stepId, a?.attemptId, a?.state]),
    list(p?.tasks).map(t => [t?.taskId, t?.phase, t?.paused, t?.planRev, t?.displayNo])])
}
function notify(fn, value) {
  try { Promise.resolve(fn(value)).catch(() => {}) } catch { /* A consumer cannot break the loop. */ }
}

// One explicitly selected project per host surface. Call close() on disposal.
export function createBoard(gateway, { staleMs = 45000, now = Date.now, maxPages = 128 } = {}) {
  if (!(staleMs > 0 && staleMs <= 2147483647) || !Number.isSafeInteger(maxPages) || maxPages < 1) {
    throw new TypeError('INVALID_LIMIT')
  }
  let current, closed = false
  const caches = new Map()
  function check(projectId) {
    if (closed) throw new Error('BOARD_CLOSED')
    if (!id(projectId)) throw new Error('INVALID_PROJECT')
  }
  function selected(projectId) {
    check(projectId)
    if (current?.projectId !== projectId) throw new Error('PROJECT_NOT_SELECTED')
    return current
  }
  function stop(s) {
    clearTimeout(s.timer)
    clearTimeout(s.expiry)
    s.listener = null
    s.poller?.abort()
    s.controller.abort()
  }
  function select(projectId) {
    check(projectId)
    if (current?.projectId === projectId) return current
    if (current) stop(current)
    const controller = new AbortController()
    current = { projectId, controller, signal: controller.signal, snapshot: empty(projectId),
      selected: new Set(), numbers: caches.get(projectId) ?? new Map(), freshAt: 0, retries: 0 }
    return current
  }
  function expire(s) {
    if (s.snapshot.connection === 'ready' && now() - s.freshAt >= staleMs) {
      s.snapshot.connection = 'stale'
      gap(s.snapshot, 'expired')
      s.interrupted = true
      return true
    }
    return false
  }
  function view(projectId = current?.projectId) {
    if (!current || projectId !== current.projectId) return null
    expire(current)
    return structuredClone(current.snapshot)
  }
  function emit(s) {
    if (s.listener && !s.signal.aborted) notify(s.listener, view(s.projectId))
  }
  function heartbeat(s) {
    s.freshAt = now()
    clearTimeout(s.expiry)
    s.expiry = setTimeout(() => { if (expire(s)) emit(s) }, staleMs)
    s.expiry.unref?.()
  }
  function disconnected(s, reason, connection = 'offline') {
    clearTimeout(s.expiry)
    s.interrupted = true
    s.snapshot.connection = connection
    gap(s.snapshot, reason)
    emit(s)
    return view(s.projectId)
  }
  async function refresh(s, retry = true) {
    const { projectId, signal } = s
    try {
      signal.throwIfAborted()
      const status = await gateway.statusRead({ signal })
      signal.throwIfAborted()
      const project = projectOf(status, projectId), cursor = cursorOf(status)
      if (!project || status.state !== 'ready' || !['open','ready','needs_reconcile'].includes(project.state)) {
        return disconnected(s, project?.state === 'closed' ? 'project_closed' : 'project_unavailable')
      }
      if (status.stale || project.stale) return disconnected(s, 'stale_snapshot', 'stale')
      const rev = revision(project.projectRev)
      const restarted = s.cursor && (s.cursor.instanceId !== cursor?.instanceId || s.workerEpoch !== project.workerEpoch)
      const skipped = s.cursor && cursor && rev !== null && s.rev != null &&
        cursor.seq > s.cursor.seq + 1 && rev > s.rev + 1
      if (!restarted && ((s.cursor && cursor && cursor.seq < s.cursor.seq) ||
          (rev !== null && s.rev != null && rev < s.rev))) {
        return disconnected(s, 'snapshot_regressed', 'stale')
      }
      const next = await readProject(gateway, project, status.asOf, {
        previous: s.snapshot, numbers: s.numbers, selected: new Set(s.selected), signal, maxPages
      })
      signal.throwIfAborted()
      // Reads are separate RPCs. A worker change during pagination invalidates the whole assembly.
      if (rev !== null) {
        const after = await gateway.statusRead({ signal })
        signal.throwIfAborted()
        const end = projectOf(after, projectId)
        const endCursor = cursorOf(after)
        if (fingerprint(status, project) !== fingerprint(after, end) ||
            cursor?.instanceId !== endCursor?.instanceId || (cursor && endCursor.seq < cursor.seq)) {
          if (retry) return refresh(s, false)
          return disconnected(s, 'snapshot_changed', 'stale')
        }
        s.cursor = endCursor
      } else s.cursor = cursor
      if (s.interrupted || restarted || skipped) s.historyGap = true
      if (s.historyGap) gap(next.view, 'history_incomplete')
      if (!s.cursor) gap(next.view, 'subscription_unavailable')
      s.interrupted = false
      s.snapshot = next.view
      s.numbers = next.numbers
      caches.set(projectId, s.numbers)
      s.version = fingerprint(status, project)
      s.rev = rev
      s.workerEpoch = project.workerEpoch
      heartbeat(s)
      emit(s)
      return view(projectId)
    } catch (error) {
      if (signal.aborted) return null
      if (error?.code === 'WRONG_VIEW' && retry) return refresh(s, false)
      return disconnected(s, 'read_unavailable')
    }
  }
  function update(s) {
    if (s.signal.aborted) return Promise.resolve(null)
    // Reuse a read for identical concurrent requests. A changed expansion set queues one follow-up.
    if (s.pending) return s.pending
    s.pending = (async () => {
      let value
      do {
        s.dirty = false
        value = await refresh(s)
      } while (s.dirty && !s.signal.aborted)
      return value
    })().finally(() => { s.pending = null })
    return s.pending
  }
  function sync(projectId) { return update(select(projectId)) }
  function expandTask(projectId, taskId) {
    const s = selected(projectId)
    if (!id(taskId) || !s.snapshot.tasks.some(t => t.taskId === taskId)) throw new Error('TASK_NOT_LISTED')
    if (!s.selected.has(taskId)) { s.selected.add(taskId); s.dirty = true }
    return update(s)
  }
  function collapseTask(projectId, taskId) {
    const s = selected(projectId)
    if (s.selected.delete(taskId)) s.dirty = true
    return update(s)
  }

  async function poll(s, signal) {
    if (s.pending) return s.pending
    if (!s.cursor || s.snapshot.connection !== 'ready') return update(s)
    try {
      const notice = await gateway.subscribe({ ...s.cursor }, { signal })
      if (signal.aborted) return null
      const incoming = cursorOf(notice), prior = s.cursor
      if (!incoming) return disconnected(s, 'subscription_unavailable')
      if (!prior || incoming.instanceId !== prior.instanceId) {
        s.interrupted = true
        return update(s)
      }
      if (incoming.seq < prior.seq) return view(s.projectId)
      if (s.snapshot.connection !== 'ready') return update(s)
      if (incoming.seq > prior.seq && fingerprint(notice, projectOf(notice, s.projectId)) !== s.version) {
        // Never apply notification data or assume a task change from a global sequence delta.
        return update(s)
      }
      s.cursor = incoming
      heartbeat(s)
      return view(s.projectId)
    } catch {
      if (signal.aborted) return null
      return disconnected(s, 'subscription_interrupted')
    }
  }
  function pollOnce(projectId) {
    const s = selected(projectId)
    if (s.poll) return s.poll
    s.poller = new AbortController()
    s.poll = poll(s, s.poller.signal).finally(() => { s.poll = null; s.poller = null })
    return s.poll
  }
  function watch(projectId, listener) {
    const s = selected(projectId)
    if (typeof listener !== 'function' || s.listener) throw new Error('INVALID_LISTENER')
    s.listener = listener
    const active = () => !s.signal.aborted && s.listener === listener
    // Buffered CLI output may leave the event cursor unchanged for minutes.
    // Only visible subscriptions with an outstanding dispatch need a poll.
    const buffered = () => s.snapshot.connection==='ready'&&s.snapshot.tasks.some(t=>
      !t.paused&&t.steps.some(step=>step.state==='starting'&&['dispatched','native_activity'].includes(step.reason)))
    async function tick() {
      if (!active()) return
      if (buffered()) await update(s)
      else await pollOnce(projectId)
      if (!active()) return
      const ok = s.snapshot.connection === 'ready' && s.cursor
      s.retries = ok ? 0 : Math.min(6, s.retries + 1)
      s.timer = setTimeout(tick, ok ? (buffered()?5000:250) : Math.min(30000, 500 * 2 ** s.retries))
      s.timer.unref?.()
    }
    emit(s)
    void tick()
    return () => {
      if (!active()) return
      s.listener = null
      clearTimeout(s.timer)
      s.poller?.abort()
    }
  }
  function close() {
    closed = true
    if (current) stop(current)
    current = null
    caches.clear()
  }
  return Object.freeze({ sync, view, expandTask, collapseTask, watch, pollOnce, close })
}
