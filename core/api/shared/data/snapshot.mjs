import { agree, directory, detail, gap, grouped, id, inScope, list, revision, summary } from './project.mjs'

const samePlan = (a, b) => revision(a?.planRev) == null || revision(b?.planRev) == null || a.planRev === b.planRev
const official = value => typeof value === 'string' && /^T\d{2,16}$/.test(value) ? value : null
const question = r => r?.question === true || r?.intent === 'question' || r?.phase === 'answered'
const unavailable = ['OFFLINE','PROJECT_OFFLINE','STALE_INSTANCE','NO_PROJECT','STOPPING']

// Abort is terminal for this read. An unsupported optional read is local to the field.
async function optional(options, read) {
  options.signal.throwIfAborted()
  try {
    const result = await read()
    options.signal.throwIfAborted()
    return result
  } catch (error) {
    options.signal.throwIfAborted()
    if (unavailable.includes(error?.code) || error?.code === 'WRONG_VIEW') throw error
    return null
  }
}

async function readPages(gateway, projectId, task, options, maxPages) {
  const pages = [], seen = new Set()
  let offset = 0, total
  for (let index = 0; index < maxPages; index++) {
    const p = await optional(options, () => gateway.l2Read(projectId, task.taskId, offset, options))
    if (!inScope(p, projectId) || p.taskId !== task.taskId || !Array.isArray(p.letters) ||
        revision(p.total) == null || !samePlan(task, p)) break
    if (total !== undefined && total !== p.total) break
    total = p.total
    const before = seen.size
    for (const m of p.letters) {
      if (inScope(m, projectId, task.taskId) && id(m.id)) seen.add(m.id)
    }
    pages.push(p)
    offset += p.letters.length
    if (offset >= total && seen.size === total) return pages
    if (seen.size === before || offset >= total) break
  }
  gap(task, 'letters_incomplete')
  gap(task, 'history_incomplete')
  return pages
}

async function expand(gateway, view, t, activity, options, maxPages, item) {
  const raw = await optional(options, () => gateway.taskRead(view.projectId, t.taskId, options))
  if (!inScope(raw, view.projectId) || raw.taskId !== t.taskId || !samePlan(t, raw) ||
      !Array.isArray(raw.steps) || !Array.isArray(raw.attempts)) {
    t.detail = 'partial'
    gap(t, !samePlan(t, raw) ? 'revision_mismatch' : 'detail_unavailable')
    return
  }
  const pages = raw.l2 === true ? await readPages(gateway, view.projectId, t, options, maxPages) : []
  detail(view, t, raw, pages, activity, item)
}

// Number cache belongs to one project. Only evidence for the same task may extend it.
function numbersFor(project, mine, previous) {
  const numbers = new Map(previous), conflicts = new Set(), owners = new Map()
  function record(taskId, number) {
    if (numbers.has(taskId) && numbers.get(taskId) !== number) conflicts.add(taskId)
    else numbers.set(taskId, number)
    if (owners.has(number) && owners.get(number) !== taskId) {
      conflicts.add(taskId)
      conflicts.add(owners.get(number))
    } else owners.set(number, taskId)
  }
  for (const [taskId, n] of previous) record(taskId, n)
  for (const r of [...list(project.tasks), ...list(mine?.tasks)]) {
    if (!inScope(r, project.projectId) || question(r) || !id(r.taskId) || !official(r.displayNo)) continue
    record(r.taskId, r.displayNo)
  }
  // Do not let a conflicting response become the new stable number on the next refresh.
  for (const key of conflicts) {
    if (previous.has(key)) numbers.set(key, previous.get(key))
    else numbers.delete(key)
  }
  return { numbers, conflicts }
}

function progressItems(rows, projectId) {
  const items = new Map()
  for (const [taskId, group] of grouped(rows, 'taskId', projectId)) {
    if (group.some(question)) continue
    let conflict = false
    const planRev = agree(group.map(r => r.planRev), () => { conflict = true })
    // Never combine steps from different task revisions. The task itself is still proven.
    items.set(taskId, conflict ? null : {
      taskId, planRev, phase: agree(group.map(r => r.phase)), title: agree(group.map(r => r.title)),
      updatedAt: agree(group.map(r => r.updatedAt)), steps: group.flatMap(r => list(r.steps))
    })
  }
  return items
}

export async function readProject(gateway, project, asOf, context) {
  const { signal, previous, selected, maxPages } = context
  const { projectId, viewId } = project
  const options = { signal, viewId }
  const rows = new Map(), questions = new Set()
  const known = new Set([...context.numbers.keys(), ...previous.tasks.map(t => t.taskId)])
  for (const [taskId, group] of grouped(project.tasks, 'taskId', projectId)) {
    const formal = group.filter(r => !question(r))
    if (!formal.length) { questions.add(taskId); continue }
    if (formal.some(r => r.l2 === true || official(r.displayNo))) known.add(taskId)
    rows.set(taskId, { phase: agree(formal.map(r => r.phase)), planRev: agree(formal.map(r => r.planRev)),
      paused: agree(formal.map(r => r.paused)), displayNo: agree(formal.map(r => r.displayNo)) })
  }
  const active = list(project.attempts).filter(a =>
    inScope(a, projectId) && id(a.taskId) && !question(a) && !questions.has(a.taskId))
  let full, errorCode
  try {
    signal.throwIfAborted()
    full = await gateway.progressRead(projectId, undefined, options)
  } catch (error) {
    if (unavailable.includes(error?.code) || error?.code === 'WRONG_VIEW') throw error
    errorCode = error?.code
  }
  signal.throwIfAborted()
  if (!inScope(full, projectId) || !Array.isArray(full.items)) full = null
  const items = progressItems(full?.items, projectId)
  // The activity list is independent of the 60-row summary. An orphan activity
  // warrants a scoped lookup but cannot by itself distinguish work from a question.
  const missingActive = new Set(active.map(a => a.taskId).filter(key => !items.has(key)))
  const wellFormed = !!full && full.items.length === items.size &&
    (revision(full.total) === null || full.total === items.size)
  const coversKnown = () => missingActive.size === 0 && [...known].every(k => items.has(k))
  let mine
  if (gateway.l2Mine && (!wellFormed || !coversKnown() || [...items.keys()].some(key => !official(rows.get(key)?.displayNo)))) {
    mine = await optional(options, () => gateway.l2Mine(projectId, options))
    if (!inScope(mine, projectId)) mine = null
    // l2.mine contains caller-backed tasks only. A missing number does not erase the task.
    for (const [key, group] of grouped(mine?.tasks, 'taskId', projectId)) {
      if (group.some(row => !question(row))) known.add(key)
    }
  }
  const { numbers, conflicts } = numbersFor(project, mine, context.numbers)
  const complete = wellFormed && coversKnown() && (revision(mine?.total) ?? 0) <= items.size
  const view = directory(project, full?.asOf ?? asOf, complete)
  const keys = new Set(items.keys())
  if (!complete) {
    for (const key of known) keys.add(key)
    // Older gateways support only task-specific reads. A denied operation is never retried per task.
    const targeted = new Set([...missingActive, ...selected])
    if (errorCode === 'NOT_FOUND') for (const k of keys) targeted.add(k)
    if (!['NOT_AUTHORIZED','FORBIDDEN','UNSUPPORTED_OPERATION','PERMISSION_DENIED'].includes(errorCode)) {
      let remaining = 64
      for (const key of targeted) {
        if (items.has(key) || questions.has(key)) continue
        if (remaining-- === 0) break
        const one = await optional(options, () => gateway.progressRead(projectId, key, options))
        if (!inScope(one, projectId, key) || question(one)) continue
        const item = progressItems(one.items, projectId).get(key)
        if (item) { items.set(key, item); keys.add(key) }
      }
    }
  }
  for (const key of keys) {
    const item = items.get(key), row = rows.get(key)
    const consistent = item !== null && samePlan(item, row)
    const activity = consistent ? active.filter(a => a.taskId === key) : []
    const number = conflicts.has(key) ? null : numbers.get(key) ?? null
    const t = summary(view, key, number, item, consistent ? row : null, activity)
    if (!consistent) gap(t, 'revision_mismatch')
    if (conflicts.has(key)) gap(t, 'display_no_conflict')
    if (!item && !row && !activity.length) gap(t, 'history_incomplete')
    if (selected.has(key)) await expand(gateway, view, t, activity, options, maxPages, item)
    view.tasks.push(t)
  }
  return { view, numbers }
}
