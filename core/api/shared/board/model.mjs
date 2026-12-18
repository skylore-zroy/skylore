// A pure projection of one API-02 ProjectView. Also embedded by boardSource().
export function projectModel(view) {
  const validId = v => typeof v === 'string' && v.length > 0
  if (view?.schema !== 'skylore-board/v1' || !validId(view.projectId) ||
      !Array.isArray(view.gaps) || !['ready','offline','stale'].includes(view.connection)) throw new TypeError('INVALID_PROJECT_VIEW')
  const dictionary = (rows, field) => {
    if (!Array.isArray(rows)) throw new TypeError('INVALID_ROWS')
    const map = new Map(), conflicts = new Set()
    for (const r of rows) {
      if (!validId(r?.[field])) continue
      if (map.has(r[field])) conflicts.add(r[field])
      else map.set(r[field], r)
    }
    for (const id of conflicts) map.delete(id)
    return map
  }
  const members = dictionary(view.members, 'id')
  const label = (map,key,other = key || '未知') => Object.hasOwn(map,key) ? map[key] : other
  const name = key => key === 'user' ? '用户' : members.get(key)?.name || '未知'
  const reason = key => label({
    binding_busy:'成员忙，等待空闲', write_scope:'等待写入范围释放', environment_busy:'等待环境空闲',
    task_paused:'任务暂停', ready:'等待派发', waiting_dependency:'等待前置步骤', waiting_decision:'等待裁决',
    needs_result:'等待前置步骤交付', dispatched:'已派发，尚无开工回执', native_activity:'已观察到本轮工作活动',
    reconciling:'核实送达与执行状态', starting:'等待开工信号', queued:'等待派发', pausing:'正在暂停',
    paused:'已暂停', blocked:'已阻塞', unknown:'未知', running:'执行中', failed:'执行失败', succeeded:'已完成'
  },key)
  const phases = { executing:'执行阶段', planning:'制定计划', reviewing:'审核阶段', waiting_decision:'等待裁决',
    delivery_ready:'待交付', delivered:'已交付', terminated:'已终止', cancelled:'已取消', blocked:'已阻塞',
    failed:'失败', reconciling:'待核实', paused:'已暂停', created:'已创建', unknown:'未知' }
  const statuses = {running:'执行中', dispatched:'已派发', waiting:'等待', pending:'待复核', alert:'需关注', done:'已完成', unknown:'未知'}
  const taskStates = {running:'running', waiting:'waiting', attention:'alert', ended:'done', unknown:'unknown'}
  const waiting = new Set(['queued','waiting_dependency','waiting_decision','starting','pausing','paused','waiting'])
  function stepState(s,task) {
    if (s.state === 'succeeded') return 'done'
    if (['failed','reconciling','blocked'].includes(s.state)) return 'alert'
    if (['cancelled','terminated','skipped','superseded'].includes(s.state)) return 'done'
    if (s.state==='starting'&&!task.paused&&s.reason!=='task_paused'&&task.state!=='ended') {
      if (s.reason==='native_activity'&&view.connection==='ready') return 'running'
      if (s.reason==='dispatched') return 'dispatched'
    }
    if (s.state === 'running' && !task.paused && s.reason !== 'task_paused' && task.state !== 'ended') return 'running'
    if (s.state === 'running' && task.state === 'ended') return 'unknown'
    if (waiting.has(s.state) || s.state === 'running') {
      return s.state === 'queued' && s.kind === 'review' && !task.paused && s.reason !== 'task_paused' ? 'pending' : 'waiting'
    }
    return 'unknown'
  }
  function byTime(a,b) {
    const ta = Date.parse(a.at), tb = Date.parse(b.at)
    return (Number.isFinite(ta) ? ta : Infinity) - (Number.isFinite(tb) ? tb : Infinity)
  }
  function build(t) {
    const id = t.taskId
    if (!Array.isArray(t.gaps)) throw new TypeError('INVALID_TASK')
    const scoped = r => (r.projectId == null || r.projectId === view.projectId) && (r.taskId == null || r.taskId === id)
    const rows = (k,field) => dictionary(t[k].filter(scoped),field)
    const attempts = new Map(), stepMap = new Map()
    for (const a of rows('attempts','attemptId').values()) {
      if (!attempts.has(a.stepId)) attempts.set(a.stepId,[])
      attempts.get(a.stepId).push(a)
    }
    const number = /^T\d{2,}$/.test(t.displayNo) ? t.displayNo : null
    const short = id.length > 12 ? id.slice(0,5)+'…'+id.slice(-5) : id
    const theme = number ? ['blue','violet','cyan','amber','pink'][(Number(number.at(-1))+4)%5] : 'neutral'
    let state = label(taskStates,t.state,'unknown')
    const nodes = [], edges = [], seenLinks = new Set()
    const counts = {running:0,dispatched:0,pending:0,waiting:0,alert:0,unknown:0,done:0}
    for (const s of rows('steps','stepId').values()) {
      const state = stepState(s,t)
      counts[state]++
      const attached = attempts.get(s.stepId) || []
      attached.sort((a,b)=>byTime({at:a.claimedAt || a.dispatchAt},{at:b.claimedAt || b.dispatchAt}))
      const owner = members.get(s.ownerId)
      const position = owner?.position || (s.source==='caller' ? 'agent' : 'unknown')
      const actor = !owner && s.source==='caller' ? 'Project（成员未知）' : name(s.ownerId)
      const step = {key:'s:'+s.stepId, type:'step', data:s, at:s.updatedAt, actor, owner:s.ownerId, position,
        title:s.title || label({brief:s.source==='caller'?'Project 发起任务':'明确目标与验收条件',
          plan:'拆分任务与派工',work:'执行工作项',delivery:'协调交付',review:'独立审核',
          handoff:'交接成果',summary:'汇总任务结果',l2Advisor:'顾问答疑',l2Worker:'处理团队来信',l2Delivery:'协调团队来信',
          l2Review:'处理审核来信',l2Project:'处理项目来信'},s.kind,'步骤名称未知'), state, attempts:attached,
        label:label({failed:'失败',reconciling:'待核实',blocked:'已阻塞',cancelled:'已取消',terminated:'已终止',
          skipped:'已跳过',superseded:'已替代',waiting_decision:'等待裁决',paused:'已暂停',
          starting:state==='running'?'执行中':state==='dispatched'?'已派发':'启动中'},s.state,statuses[state]),
        reason:t.paused && state==='waiting' ? '任务暂停' : reason(s.reason ||
          (['waiting_decision','waiting_dependency','paused','starting'].includes(s.state) ? s.state : null))}
      nodes.push(step)
      stepMap.set(s.stepId,step)
    }
    const steps = nodes.slice().sort(byTime)
    const letters = rows('letters','messageId'), links = rows('links','id')
    const linked = new Map()
    for (const l of links.values()) {
      const m = letters.get(l.messageId)
      const dest = stepMap.get(l.toStepId), src = stepMap.get(l.fromStepId)
      if (!m || !dest || !members.has(m.to) || !(members.has(m.from) || m.from==='user') ||
          m.stepId !== l.toStepId || dest.owner !== m.to || (l.fromStepId !== null && (!src || src.owner!==m.from || src===dest))) continue
      if (seenLinks.has(m.messageId)) linked.delete(m.messageId)
      else linked.set(m.messageId,l)
      seenLinks.add(m.messageId)
    }
    for (const m of letters.values()) {
      const link = linked.get(m.messageId)
      const special = !!link?.special || m.from==='user' || ['alert','intervention','transfer','recovery'].includes(m.kind)
      const title = m.from === 'user' ? '用户介入' : label({consult:'咨询',reply:'答复',alert:'异常提醒',
        intervention:'直接介入',transfer:'换人',recovery:'恢复',receipt:'回执',review:'送审',handoff:'交接'},m.kind,'来信')
      const key = 'm:'+m.messageId
      const letter = {key,type:'letter',data:m,at:m.createdAt,actor:name(m.from),owner:m.from,
        position:m.from==='user' ? 'agent' : members.get(m.from)?.position || 'unknown',
        title,special,link,recipient:name(m.to)}
      if (!link?.fromStepId) nodes.push(letter)
      if (link) edges.push({key:link.id,source:link.fromStepId ? 's:'+link.fromStepId : key,
        target:'s:'+link.toStepId,letter,special})
    }
    for (const e of rows('events','eventId').values()) {
      const title = label({notice:'提醒',transfer:'换人',ruling:'裁决',decision:'决定',staffing:'人员申请'},e.source,'特殊事件')
      const operation = label({approved:'已批准',rejected:'已拒绝',pending:'待处理',requested:'已申请',
        delivery_unknown:'送达待核实',alert:'异常提醒',recovery:'恢复',unknown:'未知'},e.operation)
      nodes.push({key:'e:'+e.eventId,type:'event',data:e,at:e.at,position:'event',actor:'事件记录',
        title:title+' · '+operation,special:true})
    }
    nodes.sort(byTime)
    const order=['running','dispatched','alert','pending','waiting']
    const active = steps.filter(s=>order.includes(s.state)).sort((a,b)=>order.indexOf(a.state)-order.indexOf(b.state))
    if (state==='waiting'&&counts.dispatched&&!t.paused&&!t.pendingDecision) state='dispatched'
    if (state==='running'&&!counts.running&&view.connection!=='ready') state='unknown'
    const owners = [...new Set(active.map(s=>s.actor+(active.length>1?' · '+s.label:'')))]
    const reasons = new Set(active.filter(s=>s.state==='waiting'||s.state==='pending').map(s=>s.reason))
    if (t.pendingDecision || t.phase==='waiting_decision') reasons.add('等待裁决')
    if (t.paused) reasons.add('任务暂停')
    const reasonsText = [...reasons].join('、') || (['unknown','waiting'].includes(state) ? '未知' : '—')
    const parts = Object.entries(counts).filter(([key,value])=>value && (key!=='done' || value===steps.length))
    const endedLabel = steps.every(s=>s.data.state==='succeeded') ? '已完成' : '已结束'
    return {id,theme,number:number || '编号待核实 · '+short,official:number, title:t.title || '标题未知',
      state, label:state==='done' ? '已结束' : statuses[state], phase:label(phases,t.phase),
      counts:parts.map(([key,n])=>n+' 项'+(key==='done'?endedLabel:statuses[key])).join(' · ') || '分支未知',
      owners:owners.join('\n') || (state==='done'?'—':'未知'), reasons:reasonsText, active,
      raw:t,nodes,steps,edges,stepMap,reviews:[...rows('reviews','submissionId').values()]}
  }
  const tasks = [...dictionary(view.tasks,'taskId').values()].filter(t=>t.projectId==null || t.projectId===view.projectId).map(build)
  tasks.sort((a,b)=>a.official && b.official ? a.official.localeCompare(b.official,'en',{numeric:true}) :
    a.official ? -1 : b.official ? 1 : a.id.localeCompare(b.id))
  return {tasks,members,name,reason,byId:new Map(tasks.map(t=>[t.id,t]))}
}
