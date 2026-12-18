// Wire objects never cross the ProjectView boundary.
// Test the entire normalized string before clipping. Private values may follow
// a long, otherwise safe prefix. Treat any URI scheme as potentially credentialed.
const privateText = [
  /[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]|:\/{2}|\/\/[^/\s@]+:[^/\s@]*@|[a-z]:\\|\\\\|~?\/[\w.-]+\/|\.skylore\b|\x60{3}/iu,
  /authorization|bearer\b|api[-_ ]?key|access[-_ ]?key|password|passwd|credential|token|secret|cookie|private[-_ ]?key|凭据|凭证|密钥|口令|密码|令牌/iu,
  /(?:^|[^a-z0-9])(?:uid|pwd|user[-_ ]?id)["'\]\s]*[:=]/iu,
  /(?:sk-|gh[pousr]_|github_pat_|AKIA|xox[baprs]-)[\w-]{5,}|eyJ[\w-]+\.[\w-]+\.|[A-Za-z0-9_+=-]{36,}/iu,
  /(?:session|thread|conversation|chat)(?:[-_ ]?(?:id|ref|history|log|transcript|content|snippet|excerpt|body)|["'\s]*[:=])|(?:会话|对话|聊天)\s*(?:记录|内容|片段|正文|历史|标识|编号|摘要|ID|[:=])/iu,
  /<\||(?:role|messages|transcript)["'\s]*[:=]|(?:\b(?:system|assistant|user|developer|tool|human|model|ai)\b|用户|助手|系统|开发者|工具|人类|模型)(?:说|回复|消息|输入|输出|发言|[-_ ]?(?:message|prompt|reply))?["'\s]*[:=>\]】]|[<\[【]\s*(?:system|assistant|user|developer|tool|human|用户|助手|系统)\s*[>\]】]/iu
]
const secretId = /^(?:sk-|gh[pousr]_|github_pat_|AKIA|xox[baprs]-|eyJ[\w-]+\.)/i
export const id = v => typeof v === 'string' && /^[\p{L}\p{N}][\p{L}\p{N}_.:-]{0,191}$/u.test(v) && !secretId.test(v) ? v : null
const code = v => id(v) && /^[a-z][a-z0-9._-]{0,63}$/i.test(v) ? v : null
const excerpt = (v, limit = 96) => {
  if (typeof v !== 'string' || !v.trim()) return null
  const normalized = v.normalize('NFKC')
  if (privateText.some(pattern => pattern.test(normalized))) return null
  const chars = Array.from(v.trim())
  return chars.length > limit ? chars.slice(0, limit - 1).join('') + '…' : v.trim()
}
export const list = v => Array.isArray(v) ? v : []
export const revision = v => Number.isSafeInteger(v) && v >= 0 ? v : null
const flag = v => typeof v === 'boolean' ? v : null
export function iso(v) {
  if (!(typeof v === 'number' || (typeof v === 'string' && /^\d{4}-\d\d-\d\dT/.test(v)))) return null
  const d = new Date(v)
  return Number.isFinite(d.getTime()) ? d.toISOString() : null
}
export const inScope = (row, projectId, taskId) => !!row && typeof row === 'object' &&
  (row.projectId == null || row.projectId === projectId) && (taskId == null || row.taskId == null || row.taskId === taskId)
export const gap = (target, reason) => { if (!target.gaps.includes(reason)) target.gaps.push(reason) }

export function grouped(rows, key, projectId, taskId) {
  const byId = new Map()
  for (const r of list(rows)) {
    if (!inScope(r, projectId, taskId) || !id(r[key])) continue
    if (!byId.has(r[key])) byId.set(r[key], [])
    byId.get(r[key]).push(r)
  }
  return byId
}

// Missing fields add no evidence. Once two supplied values disagree, no later
// duplicate may restore the association by winning a majority or arriving last.
export function agree(values, onConflict) {
  const present = new Set(values.filter(v => v != null))
  if (present.size > 1) { onConflict?.(); return null }
  return present.values().next().value ?? null
}

export function empty(projectId) {
  return { schema: 'skylore-board/v1', projectId, name: null, connection: 'offline', syncedAt: null,
    coverage: 'unknown', gaps: [], members: [], tasks: [] }
}

export function directory(project, asOf, complete) {
  const { projectId } = project
  const view = empty(projectId)
  view.name = excerpt(project.name)
  view.syncedAt = iso(asOf)
  view.connection = 'ready'
  view.coverage = complete ? 'complete' : 'partial'
  if (!complete) gap(view, 'directory_incomplete')
  for (const [key, rows] of grouped(project.members, 'id', projectId)) {
    const position = agree(rows.map(m => m.position))
    view.members.push({ id: key, name: excerpt(agree(rows.map(m => m.name)), 48),
      role: excerpt(agree(rows.map(m => m.role))),
      position: ['agent','planner','worker','review','advisor'].includes(position) ? position : 'unknown' })
  }
  return view
}

// Preserve the original attempt and step states. Only a signal from the
// currently dispatched attempt is eligible for the live display.
function liveSteps(t, activity, item, raw) {
  if (t.paused || t.steps.some(s=>s.reason==='task_paused') ||
      ['delivered','delivery_ready','terminated','cancelled'].includes(t.phase)) return
  for (const s of t.steps) {
    if (s.state!=='starting' || !s.ownerId || s.reason!=='starting') continue
    const active=activity.filter(a=>a.taskId===t.taskId && a.stepId===s.stepId && a.memberId===s.ownerId)
    if (active.length!==1) continue
    const [a]=active
    if (!id(a.attemptId) || !['sent','started'].includes(a.state)) continue
    if (raw) {
      const details=list(raw.steps).filter(r=>r.stepId===s.stepId)
      const attempt=t.attempts.find(r=>r.attemptId===s.attemptId)
      if (details.length!==1 || details[0].state!=='starting' || s.attemptId!==a.attemptId ||
          !attempt || attempt.memberId!==s.ownerId || attempt.finishedAt || attempt.deliveryState!=='sent') continue
    }
    const entries=list(item?.steps).filter(r=>r.stepId===s.stepId)
    if (entries.length!==1) continue
    const hint=entries[0].nativeActivity
    const at=iso(hint?.at)
    const live=a.state==='started'||(hint?.attemptId===a.attemptId && at &&
      Number.isFinite(a.lastProgressAt) && hint.at>=a.lastProgressAt)
    s.reason=live?'native_activity':'dispatched'
    s.next=live?'等待本轮结果':'等待开工回执'
    if (live && at && hint.attemptId===a.attemptId) {
      s.updatedAt=at
      if (!t.updatedAt || at>t.updatedAt) t.updatedAt=at
    }
  }
}

export function classify(t, activity) {
  if (['delivered','delivery_ready','terminated','cancelled'].includes(t.phase)) return 'ended'
  if (['blocked','failed','reconciling'].includes(t.phase) ||
      t.steps.some(s => ['reconciling','failed','blocked'].includes(s.state)) ||
      activity.some(a => a.state === 'unknown')) return 'attention'
  if (t.paused || t.steps.some(s => s.reason === 'task_paused')) return 'waiting'
  if (t.steps.some(s => s.state === 'running' || s.reason==='native_activity') || activity.some(a => a.state === 'started')) return 'running'
  if (t.pendingDecision || t.phase === 'waiting_decision' ||
      t.steps.some(s => ['queued','waiting_decision','waiting_dependency','paused','starting','pausing'].includes(s.state)) ||
      activity.some(a => ['sent','sending','retry_wait'].includes(a.state))) return 'waiting'
  return 'unknown'
}

const member = (view, key) => view.members.some(m => m.id === key) ? key : null

export function summary(view, taskId, number, item, row, activity) {
  const t = {
    taskId, displayNo: number, title: excerpt(item?.title), phase: code(item?.phase ?? row?.phase),
    planRev: revision(item?.planRev ?? row?.planRev), paused: flag(row?.paused), pendingDecision: null,
    state: 'unknown', updatedAt: iso(item?.updatedAt), detail: 'summary', result: null,
    gaps: [], steps: [], attempts: [], reviews: [], letters: [], links: [], events: []
  }
  if (!number) gap(t, 'display_no_unknown')
  if (!item) gap(t, 'progress_unavailable')
  projectSteps(view, t, item)
  liveSteps(t, activity, item)
  t.state = classify(t, activity)
  return t
}

function projectSteps(view, task, item, raw, ambiguousPlans) {
  const { projectId } = view, { taskId } = task
  const progress = grouped(item?.steps, 'stepId', projectId, taskId)
  const metadata = grouped(raw?.steps, 'stepId', projectId, taskId)
  const steps = new Map(), bindings = new Map()
  const conflict = () => gap(task, 'step_conflict')
  for (const stepId of new Set([...progress.keys(), ...metadata.keys()])) {
    const states = progress.get(stepId) ?? [], records = metadata.get(stepId) ?? []
    const ownerId = agree([...states.map(s => s.ownerId), ...records.map(s => s.memberId)],
      () => gap(task, 'owner_conflict'))
    const planRev = agree(records.map(s => s.expected?.planRev), () => {
      conflict()
      ambiguousPlans?.add(stepId)
    })
    const step = {
      stepId, title: excerpt(agree(states.map(s => s.title))), kind: code(agree(records.map(s => s.kind), conflict)),
      ownerId: member(view, ownerId), state: code(agree((states.length ? states : records).map(s => s.state), conflict)) ?? 'unknown',
      reason: excerpt(agree(states.map(s => ['dispatched','native_activity'].includes(s.reason)?null:s.reason))), next: excerpt(agree(states.map(s => s.next))),
      updatedAt: iso(agree(states.map(s => s.updatedAt))), planRev: revision(planRev), attemptId: null,
      source: agree(records.map(s => ['caller','handoff'].includes(s.source) ? s.source : null), conflict)
    }
    steps.set(stepId, step)
    for (const r of records) {
      if (!id(r.attemptId)) continue
      if (!bindings.has(r.attemptId)) bindings.set(r.attemptId, new Set())
      bindings.get(r.attemptId).add(stepId)
    }
  }
  task.steps = [...steps.values()]
  if (steps.size) gap(task, 'dependencies_unavailable')
  if (!raw) return steps

  const attempts = new Map()
  for (const [attemptId, rows] of grouped(raw.attempts, 'attemptId', projectId, taskId)) {
    // An Attempt requires a proven stepId. Exclude an unplaceable attempt from
    // every index, including the active pointer, retry chain and event lookup.
    const stepId = agree(rows.map(a => a.stepId))
    const claimed = bindings.get(attemptId)
    if (!steps.has(stepId) || (claimed && (claimed.size !== 1 || !claimed.has(stepId)))) {
      gap(task, 'attempt_step_unknown')
      continue
    }
    const field = key => agree(rows.map(a => a[key]), () => gap(task, 'attempt_conflict'))
    attempts.set(attemptId, { attemptId, stepId, memberId: member(view, field('memberId')),
      status: code(field('status')) ?? 'unknown', deliveryState: code(field('deliveryState')),
      retryOf: id(field('retryOf')), reason: excerpt(field('reason')), claimedAt: iso(field('claimedAt')),
      dispatchAt: iso(field('dispatchAt')), finishedAt: iso(field('finishedAt')) })
  }
  for (const a of attempts.values()) {
    const retry = attempts.get(a.retryOf)
    if (!retry || retry === a || retry.stepId !== a.stepId) a.retryOf = null
  }
  task.attempts = [...attempts.values()]
  for (const [stepId, rows] of metadata) {
    const attemptId = agree(rows.map(s => s.attemptId), conflict)
    if (attempts.get(attemptId)?.stepId === stepId) steps.get(stepId).attemptId = attemptId
  }
  return steps
}

function history(view, task, sources, steps) {
  const events = new Map(), reviews = new Map()
  for (const src of sources) {
    const inTask = r => inScope(r, view.projectId, task.taskId)
    for (const r of list(src.reviews).filter(inTask)) {
      const submissionId = id(r.submissionId)
      if (!submissionId) continue
      const verdict = ['pass','revise'].includes(r.verdict) ? r.verdict : null
      const planRev = revision(r.planRev)
      const previous = reviews.get(submissionId)
      if (previous && (previous.verdict !== verdict || previous.planRev !== planRev)) {
        previous.verdict = null
        if (previous.planRev !== planRev) previous.planRev = null
        gap(task, 'review_conflict')
      } else reviews.set(submissionId, { submissionId, planRev, verdict, stepId: null })
    }
    if (list(src.notices).length >= 60) gap(task, 'history_incomplete')
    function add(source, r, key, type, at, text) {
      if (!id(key)) return
      const operation = code(type) ?? 'unknown'
      const eventId = [source, operation, key].join('/')
      const stepId = steps.has(r.stepId) ? r.stepId : null
      const attemptId = task.attempts.find(a => a.attemptId === r.attemptId && a.stepId === stepId)?.attemptId ?? null
      const next = { eventId, source, operation, at: iso(at), stepId, attemptId, text: excerpt(text) }
      const prev = events.get(eventId)
      if (prev) {
        for (const key of ['stepId','attemptId','at','text']) {
          if (prev[key] !== next[key]) { next[key] = null; gap(task, 'event_conflict') }
        }
        if (!next.stepId) next.attemptId = null
      }
      events.set(eventId, next)
    }
    for (const n of list(src.notices).filter(inTask)) add('notice', n, n.noticeId, n.operation, n.at, n.text)
    for (const r of list(src.transfers).filter(inTask)) add('transfer', r, r.id, r.status, r.decidedAt ?? r.at,
      r.fromName && r.toName ? [r.fromName, r.toName].join(' → ') : null)
    for (const r of list(src.rulings).filter(inTask)) add('ruling', r, r.id, 'requested', r.askedAt, r.question)
    for (const r of list(src.decisions).filter(inTask)) add('decision', r, r.challengeId, r.op, r.askedAt, r.summary)
    for (const r of list(src.staffing).filter(inTask)) add('staffing', r, r.id, r.status, r.askedAt, r.name)
  }
  task.events = [...events.values()]
  task.reviews = [...reviews.values()]
  if (reviews.size) gap(task, 'review_step_unknown')
}

// Only accept public, scoped conversation records from the local read client.
// No native sessions, raw payloads or model input are forwarded to the widget.
function projectTeam(view,t,raw,steps){
  const obj=raw.boardDetail
  if(!obj||raw.taskId!==t.taskId||raw.planRev!==t.planRev)return
  const members=[...new Set(list(obj.members).filter(k=>member(view,k)))]
  const ok=k=>k==='user'||members.includes(k)
  const seat=(k,role)=>members.includes(k)&&view.members.some(m=>m.id===k&&m.position===role)
  if(!seat(obj.agentId,'agent')||!seat(obj.reviewerId,'review')||
    !(obj.plannerId===obj.agentId||seat(obj.plannerId,'planner')))return
  const {agentId,plannerId,reviewerId}=obj
  const team={members,agentId,plannerId,reviewerId,work:[],checkpoints:[],routes:[],messages:[]}
  const owner=s=>s?.source==='caller'||s?.source==='handoff'?agentId:s?.ownerId
  for(const r of list(obj.keys)){
    const s=steps.get(r?.stepId)
    if(s?.kind!=='work'||!ok(s.ownerId)||team.work.some(k=>k.stepId===s.stepId))continue
    team.work.push({stepId:s.stepId,key:excerpt(r.key,48),approved:s.state==='succeeded'&&r.approved===true})
  }
  for(const [key,rows] of grouped(obj.checkpoints,'stepId',view.projectId,t.taskId)){
    const [r]=rows, s=steps.get(key), src=steps.get(r.sourceStepId)
    if(rows.length!==1||s?.kind!=='review'||s.ownerId!==reviewerId||
      (s.planRev!=null&&s.planRev!==t.planRev)||!src||!members.includes(src.ownerId)||
      ['superseded','cancelled','skipped','terminated'].some(state=>s.state===state||src.state===state)||
      !['item','joint'].includes(r.stage)||typeof r.direct!=='boolean'||typeof r.submitted!=='boolean')continue
    if(r.direct?src.kind!=='work'||r.stage!=='item'||!seat(src.ownerId,'worker'):
      src.kind!=='delivery'||src.ownerId!==plannerId)continue
    team.checkpoints.push({stepId:key,sourceStepId:src.stepId,stage:r.stage,direct:r.direct,submitted:r.submitted,
      verdict:r.submitted&&s.state==='succeeded'&&['pass','revise'].includes(r.verdict)?r.verdict:null})
  }
  for(const r of list(obj.routes)){
    const s=steps.get(r?.stepId),at=iso(r?.at)
    if(!s||!at||!ok(r.from)||!ok(r.to)||r.from===r.to||owner(s)!==r.to||!code(r.kind))continue
    const replyAt=r.kind==='consult'&&s.state==='succeeded'&&iso(r.replyAt)
    team.routes.push({from:r.from,to:r.to,kind:r.kind,stepId:s.stepId,at,...(replyAt&&replyAt>=at?{replyAt}:{})})
  }
  for(const r of list(obj.messages).slice(0,240)){
    if(!r||!ok(r.from)||!iso(r.at)||typeof r.text!=='string'||r.text.length>1500||
       !['request','progress','answer','assignment','mail'].includes(r.kind))continue
    const s=steps.get(r.stepId)
    if(r.stepId&&!s||!s&&r.kind!=='request')continue
    if(['progress','answer'].includes(r.kind)&&owner(s)!==r.from)continue
    const to=list(r.to).filter(ok)
    if(['assignment','mail'].includes(r.kind)&&!to.includes(owner(s)))continue
    const text=r.text.split(/\n/).map(line=>line.trim()?excerpt(line,1000)||'［已隐藏］':'').join('\n').trim()
    if(text)team.messages.push({from:r.from,to,kind:r.kind,stepId:s?.stepId||null,at:iso(r.at),text})
  }
  t.team=team
}

export function detail(view, task, raw, pages, activity, item) {
  task.paused = flag(raw.paused) ?? task.paused
  task.pendingDecision = flag(raw.pendingDecision)
  task.phase = code(raw.phase) ?? task.phase
  task.planRev ??= revision(raw.planRev)
  task.result = excerpt(raw.result, 180)
  const ambiguousPlans = new Set()
  const steps = projectSteps(view, task, item, raw, ambiguousPlans)
  projectTeam(view,task,raw,steps)
  task.updatedAt=iso(item?.updatedAt)
  liveSteps(task, activity, item, raw)
  history(view, task, [raw, ...pages], steps)
  const letters = grouped(pages.flatMap(p => p.letters), 'id', view.projectId, task.taskId)
  for (const [messageId, rows] of letters) {
    const [r] = rows
    if (rows.some(row => ['from','to','stepId','planRev','kind'].some(k => row[k] !== r[k]))) {
      gap(task, 'letter_conflict')
      continue
    }
    const from = r.from === 'user' ? 'user' : member(view, r.from)
    const to = member(view, r.to)
    const target = steps.get(r.stepId)
    const plan = target?.planRev ?? task.planRev
    const stepId = target && !ambiguousPlans.has(r.stepId) &&
      (r.planRev == null || plan == null || r.planRev === plan) ? r.stepId : null
    const kind = code(r.kind) ?? 'unknown'
    task.letters.push({ messageId, stepId, from, to, kind,
      createdAt: iso(agree(rows.map(m => m.createdAt))), readAt: iso(agree(rows.map(m => m.readAt))),
      text: excerpt(agree(rows.map(m => m.text)), 120) })
    if (from && to && stepId && steps.get(stepId).ownerId === to) {
      task.links.push({ id: 'letter/' + messageId, messageId, fromStepId: null, toStepId: stepId,
        special: from === 'user' || ['alert','intervention','recovery','transfer'].includes(kind) })
      gap(task, 'source_step_unknown')
    } else gap(task, 'letter_endpoint_unknown')
  }
  task.detail = task.gaps.some(g => ['history_incomplete','owner_conflict','review_conflict',
    'step_conflict','attempt_conflict','event_conflict','attempt_step_unknown','progress_unavailable',
    'letter_conflict','letters_incomplete'].includes(g)) ? 'partial' : 'loaded'
  task.state = classify(task, activity)
}
