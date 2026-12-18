import { styles } from './styles.mjs'
import { projectModel } from './model.mjs'
import { createTeamMap } from './architecture.mjs'

// A static, self-contained expression for the two local plugin builders. No runtime eval.
export function boardSource() {
  return `(() => { const styles = ${JSON.stringify(styles)}; ${projectModel.toString()}; ${createTeamMap.toString()}; return ${mountBoard.toString()} })()`
}

export function mountBoard(element, { onSelection, initialView, docked = false } = {}) {
  const root = element.shadowRoot || element.attachShadow({mode:'open'})
  if (root.childNodes.length) throw new Error('BOARD_ALREADY_MOUNTED')
  const $ = (q, base = root) => base.querySelector(q)
  const all = (q, base = root) => [...base.querySelectorAll(q)]
  const style = document.createElement('style')
  style.textContent = styles
  root.append(style)
  const ui = document.createElement('div')
  ui.classList.toggle('docked',docked)
  ui.innerHTML = '<button class="skip">跳至当前视图</button><div id="app"></div><dialog aria-labelledby="detail-title"></dialog><div class="sr-only" role="status" aria-live="polite"></div>'
  root.append(ui)
  const app = $('#app'), dialog = $('dialog'), live = $('[role=status]')
  const reduce = matchMedia('(prefers-reduced-motion: reduce)')
  const logo = `<svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24">
  <defs><linearGradient id="dawn" x1="0.38" y1="0" x2="0.62" y2="1"><stop stop-color="#ff8ebc"/><stop offset=".47" stop-color="#b099fc"/><stop offset="1" stop-color="#45adfb"/></linearGradient></defs>
  <path fill="url(#dawn)" fill-rule="evenodd" d="M.2 11C4.6 8.9 3.1 1 12 1S19.4 8.9 23.8 11Q21.95 12.5 20 11.85Q20 15.6 23.65 19.05Q21.25 20.55 18.35 19.35Q15.85 22.6 12 22.6T5.65 19.35Q2.75 20.55.35 19.05Q4 15.6 4 11.85Q2.05 12.5.2 11ZM7.5 11.25a1.5 1.5 0 0 1 3 0v3a1.5 1.5 0 0 1-3 0ZM13.5 11.25a1.5 1.5 0 0 1 3 0v3a1.5 1.5 0 0 1-3 0Z"/>
</svg>`
  const icons = {
    grid:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
    team:'M15 21v-2a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v2M8.5 3a4 4 0 1 0 .01 0M16 3.5a4 4 0 0 1 0 7.2M18 14a5 5 0 0 1 4 5v2',
    flow:'M3 3h7v6H3zM14 15h7v6h-7zM6.5 9v7a2 2 0 0 0 2 2H14M15 4h3v6m-3-3 3 3 3-3',
    folder:'M2 6a2 2 0 0 1 2-2h5l3 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z',
    down:'m6 9 6 6 6-6', right:'m9 6 6 6-6 6', arrow:'M4 12h16m-6-6 6 6-6 6',
    pin:'M8 3h8m-7 0v7l-4 4v1h14v-1l-4-4V3m-3 12v6',
    compare:'M3 4h7v16H3zM14 4h7v16h-7z',
    search:'M10.5 3a7.5 7.5 0 1 0 .001 0M16 16l5 5',
    running:'M12 3a9 9 0 1 0 .001 0M10 8l6 4-6 4z',
    waiting:'M12 3a9 9 0 1 0 .001 0M9.5 9v6m5-6v6',
    dispatched:'M3 11 21 3l-8 18-2-8-8-2Zm8 2L21 3',
    pending:'M12 3a9 9 0 1 0 .001 0M12 7v5l3 2',
    alert:'M10.3 4a2 2 0 0 1 3.4 0l8 14a2 2 0 0 1-1.7 3H4a2 2 0 0 1-1.7-3zM12 9v4m0 3v.3',
    done:'M12 3a9 9 0 1 0 .001 0M8 12l3 3 5-6',
    returned:'M4 10h11a5 5 0 0 1 0 10h-3M9 5l-5 5 5 5',
    unknown:'M12 3a9 9 0 1 0 .001 0M9 9a3 3 0 1 1 4.8 2.4Q12 12.5 12 14m0 3v.1',
    close:'M6 6l12 12M18 6 6 18', order:'M4 6h12M4 11h8M4 16h4M18 10v11m-3-3 3 3 3-3',
    demo:'M9 3h6M10 3v6L3 19a1.4 1.4 0 0 0 1 2h16a1.4 1.4 0 0 0 1-2L14 9V3M7 14h10',
    off:'M3 3l18 18M2 8q2-2 4-2.5M10 4q7-.5 12 4M5 12q3-2.5 6-2.5M15 10l3 1.5M8.5 16q3.5-3 7 0M12 20h.1',
    end:'M12 3v14m-6-6 6 6 6-6M5 21h14', inbox:'M3 13l4-9h10l4 9v7H3zM3 13h5l2 3h4l2-3h5',
    mail:'M3 5h18v14H3zM3 6l9 7 9-7', eye:'M2 12Q12-3 22 12 12 27 2 12M12 9a3 3 0 1 0 .01 0'
  }
  function icon(name, size=16) {
    return `<svg aria-hidden="true" class="ic" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${icons[name]}"/></svg>`
  }
  const views = {grid:'任务总览', team:'团队视图', flow:'任务流程'}
  const filters = {all:'全部',running:'执行中',dispatched:'已派发',waiting:'等待',alert:'需关注',done:'已结束',unknown:'未知'}
  const gapLabels = {directory_incomplete:'任务目录不完整',history_incomplete:'记录不完整',review_step_unknown:'审核对应步骤未知',
    source_step_unknown:'发信步骤未知',display_no_unknown:'编号待核实',display_no_conflict:'编号冲突',
    dependencies_unavailable:'步骤依赖未知',letter_endpoint_unknown:'部分来信端点未知',owner_conflict:'执行人冲突',
    attempt_step_unknown:'尝试所属步骤未知',review_conflict:'审核记录冲突',letter_conflict:'信件记录冲突',
    letters_incomplete:'信件不完整',progress_unavailable:'进度不可用',project_closed:'项目已关闭',project_unavailable:'项目不可用',
    read_unavailable:'读取失败',snapshot_regressed:'快照版本回退',subscription_unavailable:'订阅不可用',
    revision_mismatch:'计划版本不一致',detail_unavailable:'详情不可用',step_conflict:'步骤记录冲突',
    attempt_conflict:'尝试记录冲突',event_conflict:'事件记录冲突',
    snapshot_changed:'读取期间快照已变化',expired:'同步超时',stale_snapshot:'快照过期'}
  const initial = () => ({view:'grid', filter:'all', search:'', order:'number', member:'', compare:false, active:null, timeline:false})
  const pinsByProject = new Map(), seen = new Set()
  let config = initial(), pins = [], view, model, detail, disposed = false, reduced = false
  let width = element.getBoundingClientRect().width, selection = [], pageState = 'loading'
  const byId = id => model.byId.get(id)
  const ready = () => view?.connection==='ready'
  const animated = () => ready() && !(reduced || reduce.matches)
  const say = msg => { live.textContent = msg }
  const h = v => String(v ?? '未知').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;')
  const pick = (map,k) => Object.hasOwn(map,k) ? map[k] : k || '未知'
  const sel = (attr,key) => `[data-${attr}="${CSS.escape(key)}"]`
  const identity = t => `<span class="identity ${t.theme}"><i aria-hidden="true"></i>${h(t.number)}</span>`
  const flag = (state,label) => `<span class="flag ${state}">${icon(state,15)}${h(label)}</span>`
  const select = (id,label,value,items,cls='') => `<span class="choice ${cls}"><select id="${id}" aria-label="${label}">${items.map(([k,v])=>`<option value="${h(k)}" ${value===k?'selected':''}>${h(v)}</option>`).join('')}</select>${icon('down',14)}</span>`
  function date(value,mode='full') {
    const d = new Date(value)
    if (!value || !Number.isFinite(+d)) return '未知'
    const pad = n => String(n).padStart(2,'0')
    const day = pad(d.getMonth()+1)+'-'+pad(d.getDate())
    const minute = pad(d.getHours())+':'+pad(d.getMinutes())
    const time = minute+':'+pad(d.getSeconds())
    if (mode==='row') return day+'\n'+minute
    if (mode==='time') return time
    return d.getFullYear()+'-'+day+' '+time+(d.getMilliseconds()?'.'+String(d.getMilliseconds()).padStart(3,'0'):'')
  }
  function stamp(at,mode='row') {
    return `<time title="${date(at)}">${date(at,mode)}</time>`
  }
  function snapshot() {
    return !ready() ? `<div class="notice">${icon('off',17)}<span>${view.connection==='stale'?'数据已过期':'连接已断开'} · 最后同步 ${date(view.syncedAt)}。${view.syncedAt?'以下为历史快照，':''}当前状态未知。</span></div>` : ''
  }
  function header() {
    const gaps = new Set(view.gaps.map(g=>pick(gapLabels,g)))
    if (view.coverage!=='complete') gaps.add(view.coverage==='partial'?'任务目录不完整':'任务覆盖范围未知')
    const sync = ready()?'已同步':view.connection==='stale'?'数据过期':'已断开'
    return `<header><div class="frame mast"><div class="brand">${logo}Skylore</div>
      <div class="project">${icon('folder',17)}<span title="${h(view.name)}">${h(view.name || '项目名称未知')}</span></div>
      <nav aria-label="主视图">${Object.entries(views).map(([k,v])=>`<button data-view="${k}" ${k===config.view?'aria-current="page"':''}>${icon(k,17)}${v}</button>`).join('')}</nav>
      <span class="sync ${ready()?'ok':'warn'}"><i></i>${sync} ${stamp(view.syncedAt,'time')}</span>
    </div></header>
    <div class="frame tools"><span class="sample">${icon('eye')}只读 · 本地时间</span>
      <label class="motion"><input type="checkbox" id="motion" ${reduced||reduce.matches?'checked':''} ${reduce.matches?'disabled':''}><span></span>减少动态效果${reduce.matches?'（系统）':''}</label>
    </div><div class="frame">${snapshot()}${gaps.size?`<div class="notice">${icon('alert')}${h([...gaps].join(' · '))}</div>`:''}</div>`
  }
  function heading(extra='',note='') {
    return `<div class="heading"><div><h1 tabindex="-1">${views[config.view]}${config.view==='flow'?'':`<small>${model.tasks.length} 个任务</small>`}</h1>${note?`<p>${note}</p>`:''}</div>${extra}</div>`
  }
  function compareButton() {
    if (model.tasks.length<2) return ''
    return `<div class="pinset" aria-label="已固定任务">${pins.map(id=>`<button data-pin="${h(id)}" class="pin-tag" aria-label="取消固定 ${h(byId(id).number)}">${identity(byId(id))}${icon('close',13)}</button>`).join('')}
      <button class="primary" data-action="compare" ${pins.length===2?'':'disabled'}>${icon('compare')}${config.compare?'退出对照':pins.length===2?'双任务对照':'固定对照 · '+pins.length+'/2'}</button></div>`
  }
  function empty(filtered=false) {
    const complete = ready() && view.coverage==='complete'
    return `<div class="empty">${icon(filtered?'search':'inbox',38)}<h2>${filtered?'没有符合条件的任务':complete?'暂无任务':'暂无可用任务记录'}</h2>
      <p>${filtered?'试试其他编号、标题或执行人。':complete?'当前项目还没有正式任务。':'当前无法确认完整目录。'}</p>
      ${filtered?'<button class="secondary" data-action="reset">清除筛选</button>':''}</div>`
  }
  function overview() {
    return heading(compareButton()) + `<section class="panel" aria-label="任务列表"><div class="toolbar">
      <div class="filters" role="group" aria-label="按状态筛选">${Object.entries(filters).map(([k,v])=>`<button data-filter="${k}" aria-pressed="${config.filter===k}">${v} <span>${model.tasks.filter(t=>k==='all'||t.state===k).length}</span></button>`).join('')}</div>
      <div class="queries"><label class="search">${icon('search')}<input id="search" type="search" aria-label="搜索编号、标题或执行人" placeholder="编号、标题、执行人" value="${h(config.search)}"></label>
      ${select('order','排序方式',config.order,[['number','任务编号'],['updated','最近更新']])}</div>
      </div><div id="rows">${rows()}</div></section>
      <div class="note">${icon('pin',15)}通过行尾图钉选择两项任务，固定后可并排对照。</div>`
  }
  function rows() {
    const list = model.tasks.filter(t=>(config.filter==='all'||t.state===config.filter) &&
      [t.number,t.title,t.owners,...t.steps.map(s=>s.actor)].join(' ').toLowerCase().includes(config.search.trim().toLowerCase()))
    if (config.order==='updated') list.sort((a,b)=>(b.raw.updatedAt||'').localeCompare(a.raw.updatedAt||''))
    if (!list.length) return empty(true)
    return `<table><thead><tr>${['任务','状态与分支','执行人 / 待办人','阶段','等待原因','更新时间','固定'].map(v=>`<th scope="col">${v}</th>`).join('')}</tr></thead><tbody>
      ${list.map(t=>{
        const pinned = pins.includes(t.id)
        return `<tr data-row="${h(t.id)}"><td><button class="task-link" data-open="${h(t.id)}">${identity(t)}<strong>${h(t.title)}</strong></button></td>
        <td class="state">${flag(t.state,t.label)}<small>${t.counts}</small></td>
        <td data-label="执行人 / 待办人">${h(t.owners)}</td><td data-label="阶段">${h(t.phase)}</td>
        <td data-label="等待原因" class="reason">${h(t.reasons)}</td><td data-label="更新">${stamp(t.raw.updatedAt)}</td>
        <td><button class="pin" aria-pressed="${pinned}" data-pin="${h(t.id)}" aria-label="${pinned?'取消固定':'固定'} ${h(t.number)}" title="${pinned?'取消固定':'固定对照'}">${icon('pin',17)}</button></td></tr>`
      }).join('')}</tbody></table>`
  }
  function node(t,n,place='lane') {
    const attempts = n.attempts?.length ? n.attempts.length+' 次尝试' : ''
    const pulse = animated() && n.state==='running'
    const caption = n.type==='letter' ? '发给 '+n.recipient+(n.link?'':' · 关联未知') : n.type==='event' ? n.data.text || '详情未知' : ''
    const actor = place!=='lane' || n.type!=='step' || n.position!=='worker'
    return `<button class="node ${n.type} ${t.theme} ${pulse?'pulse':''} ${n.special?'special':''}" data-node="${h(n.key)}" data-task="${h(t.id)}"
      aria-label="${h([t.number,date(n.at),n.actor,n.title,n.label,caption,attempts].filter(Boolean).join(' '))}">
      ${actor?`<span class="actor">${h(n.actor)}</span>`:''}
      <strong>${n.type==='letter'?icon('mail',14)+' ':''}${h(n.title)}</strong>
      ${caption?`<span class="caption">${h(caption)}</span>`:''}
      <span class="node-meta">${n.state?flag(n.state,n.label):''}${attempts?`<small>${attempts}</small>`:''}${place==='team'?stamp(n.at,'time'):''}</span>
    </button>`
  }
  function team() {
    const roles = {agent:'Project / 用户',planner:'Delivery',worker:'执行成员',advisor:'技术顾问',review:'Review'}
    if (![...model.members.values()].some(m=>m.position==='advisor')) delete roles.advisor
    const people = new Map()
    const activity = model.tasks.map(t=>{
      const latest = new Map()
      for (const n of t.nodes) {
        if (n.type==='event') continue
        if (n.owner) people.set(n.owner,n.actor)
        const key = n.owner || n.key
        const priority=x=>x?.state==='running'?2:x?.state==='dispatched'?1:0
        if (!latest.has(key) || n.at&&priority(n)>=priority(latest.get(key))) latest.set(key,n)
      }
      return {t,latest:[...latest.values()]}
    })
    const list = activity.filter(({latest})=>!config.member||latest.some(n=>n.owner===config.member))
    return heading(select('member','按参与人筛选',config.member,[['','全部参与人'],...people],'member'),
      '按任务显示每位参与人的最近记录。空栏表示没有记录。')+
      `<section class="panel matrix" aria-label="团队与任务对应关系"><div class="matrix-head"><b>任务</b>${Object.values(roles).map(r=>`<b>${r}</b>`).join('')}</div>
      ${list.map(({t,latest})=>`<article class="matrix-row"><button data-open="${h(t.id)}">${identity(t)}<strong>${h(t.title)}</strong>${flag(t.state,t.label)}</button>
          ${Object.entries(roles).map(([k,r])=>{
            const group = latest.filter(n=>n.position===k || (k==='worker' && n.position==='unknown'))
            return `<div class="cell" data-label="${r}">${group.length?group.map(s=>node(t,s,'team')).join(''):'<span class="no-record">无记录</span>'}</div>`
          }).join('')}</article>`).join('') || empty(true)}</section>`
  }
  const graph = createTeamMap({h,icon,date,identity,flag,getModel:()=>model,byId,ready,animated,refresh:()=>render()})
  function flowTasks() {
    if (config.compare && width>=1100) return pins.map(byId)
    return [byId(config.active)]
  }
  function flow() {
    const choices = config.compare ? pins.map(byId) : model.tasks
    const visible = flowTasks()
    const rail = choices.map(t=>`<button data-switch="${h(t.id)}" ${t.id===config.active?'aria-current="true"':''} aria-label="${h(t.number+' '+t.title)}">${identity(t)}</button>`).join('')
    const toggle=`<div class="graph-switch"><button data-action="map" aria-pressed="${!config.timeline}">${icon('flow',15)}架构图</button><button data-action="timeline" aria-pressed="${config.timeline}">${graph.glyph('clock',15)}时间线</button></div>`
    return `<div class="flow-tools"><h1 tabindex="-1" class="sr-only">任务流程</h1><div role="group" aria-label="切换任务" class="rail">${rail}</div>${pins.length===2?compareButton():''}${toggle}
      ${!ready()?`<span class="snapshot">${view.connection==='offline'?'已断开':'数据过期'} · ${date(view.syncedAt)} 快照</span>`:''}</div>
      <div class="tracks ${visible.length>1?'dual':''}">${visible.map(config.timeline?track:graph.map).join('')}</div>
      ${config.timeline?'<div class="note">按时间排列，虚线表示特殊交接。</div>':''}`
  }
  function reviewLabel(r) {
    return r.verdict==='pass' ? flag('done','通过') : r.verdict==='revise' ? flag('returned','退回补差') : flag('unknown','结论未知')
  }
  function taskRecords(t) {
    const reviews = t.reviews.map(r=>{
      const s = t.stepMap.get(r.stepId)
      return `<p>${reviewLabel(r)}${h(r.submissionId)} · ${s? h(s.title):'对应步骤未知'}${r.planRev!=null?' · 计划版本 '+h(r.planRev):''}</p>`
    })
    return (reviews.length?`<section class="meta"><h3>审核记录 · 任务级</h3>${reviews.join('')}</section>`:'')+
      (t.raw.result?`<section class="meta"><h3>任务结果</h3><p>${h(t.raw.result)}</p></section>`:'')
  }
  function track(t) {
    const workers = new Map()
    for (const n of t.nodes) if (n.position==='worker') workers.set('worker:'+n.owner,n.actor)
    const cols = new Map([['agent','Project / 用户'],['planner','Delivery'],...workers,['review','Review']])
    if (t.nodes.some(n=>n.position==='advisor')) cols.set('advisor','技术顾问')
    if (t.nodes.some(n=>n.position==='unknown')) cols.set('unknown','成员未知')
    if (t.nodes.some(n=>n.type==='event')) cols.set('event','特殊事件')
    const compact = config.compare || width<1100 || cols.size>6 || t.edges.length>30
    const focus=t.active.filter(s=>['running','dispatched','alert'].includes(s.state))
    const queued=t.active.filter(s=>!focus.includes(s))
    const group=(name,list)=>list.length?`<div class="quick"><b>${name}</b>${list.map(s=>`<button class="loc-${s.state}" data-locate="${h(s.key)}" data-task="${h(t.id)}">${icon(s.state,14)}${h(s.actor)} · ${h(s.title)} · ${h(s.state==='waiting'&&s.reason!=='未知'?s.reason:s.label)}</button>`).join('')}</div>`:''
    const head = `<div class="track-head"><div class="track-title">${identity(t)}<h2>${h(t.title)}</h2>${flag(t.state,t.label)}
      ${t.nodes.some(n=>n.at)?`<button class="jump" data-last="${h(t.id)}">${icon('end',15)}最新</button>`:''}</div>
      <div class="summary">${h(t.phase)}<span>${t.counts}</span><span>更新 ${date(t.raw.updatedAt)}</span></div>
      ${group('当前',focus)}${group('待处理',queued)}</div>`
    const gaps = new Set(t.raw.gaps.map(g=>pick(gapLabels,g)))
    if (t.raw.detail==='summary') gaps.add('目前仅有摘要')
    if (t.raw.detail==='partial') gaps.add('记录不完整')
    if (!t.edges.length && t.nodes.length) gaps.add('没有可核实的交接线')
    const gap = `<div class="gaps">点击上方步骤定位，点击记录查看详情。时间从早到晚排列。<br>步骤数包含派工、来信和审核。${gaps.size?`<details><summary>${t.raw.detail==='partial'?'记录不完整 · ':''}数据说明</summary>${h([...gaps].join(' · '))}</details>`:''}</div>`
    const incoming = new Map()
    for (const e of t.edges) {
      if (!incoming.has(e.target)) incoming.set(e.target,[])
      incoming.get(e.target).push(edgeButton(t,e))
    }
    const cell = n => (incoming.get(n.key)||[]).join('') + node(t,n,compact?'compact':'lane')
    let graph
    if (!t.nodes.length) graph = '<div class="meta">暂无步骤或事件记录，流程未知。</div>'
    else if (compact) {
      graph = `<ol class="chronology">${t.nodes.map(n=>`<li>${stamp(n.at)}<div>${cell(n)}</div></li>`).join('')}</ol>`
    } else {
      const groups = new Map()
      for (const n of t.nodes) {
        const key = n.at || 'missing:'+n.key
        if (!groups.has(key)) groups.set(key,{at:n.at,slots:new Map()})
        const {slots} = groups.get(key)
        const col = n.position==='worker'?'worker:'+n.owner:n.position
        if (!slots.has(col)) slots.set(col,[])
        slots.get(col).push(cell(n))
      }
      graph = `<div class="lanes" style="--columns:${cols.size}">
        <div class="lane-head"><span>时间 ↓</span>${[...cols.values()].map(c=>`<span>${h(c)}</span>`).join('')}</div>
        <div class="map"><div class="lines"></div>${[...groups.values()].map(({at,slots})=>
          `<div class="lane-row">${stamp(at)}${[...cols.keys()].map(c=>`<div class="slot">${(slots.get(c)||[]).join('')}</div>`).join('')}</div>`).join('')}
        </div></div>`
    }
    return `<article class="panel track ${t.theme}" data-track="${h(t.id)}" aria-label="${h(t.number+' '+t.title)}">${head}${gap}${graph}${taskRecords(t)}</article>`
  }
  function edgeButton(t,e) {
    const m = e.letter
    return `<button class="edge ${e.special?'special':''}" data-edge="${h(e.key)}" data-task="${h(t.id)}" aria-label="${h([t.number,m.title,m.actor,'到',m.recipient,date(m.at)].join(' '))}">${icon('mail',14)}${h(m.actor)} → ${h(m.recipient)} · ${h(m.title)}</button>`
  }
  // The path ends at the labelled incoming handoff just above its receiving step.
  function draw(map) {
    const t = byId(map.closest('[data-track]').dataset.track)
    const bounds = map.getBoundingClientRect()
    const paths = []
    for (const e of t.edges) {
      const src = $(sel('node',e.source),map), dest = $(sel('edge',e.key),map)
      const a = src.getBoundingClientRect(), b = dest.getBoundingClientRect()
      const x = a.left-bounds.left+a.width/2, y = a.bottom-bounds.top
      const u = b.left-bounds.left+b.width/2, v = b.top-bounds.top-3
      const startRow = src.closest('.lane-row'), endRow = dest.closest('.lane-row')
      const mid = (y+v)/2
      let d
      if (startRow.nextElementSibling===endRow && y<v) {
        d = `M${x} ${y} C${x} ${mid}, ${u} ${mid}, ${u} ${v}`
      } else {
        const gutter = src.parentElement.getBoundingClientRect().left-bounds.left+5
        const out = startRow.getBoundingClientRect().bottom-bounds.top-7
        const into = endRow.getBoundingClientRect().top-bounds.top+6
        d = `M${x} ${y} V${out} H${gutter} V${into} H${u} V${v}`
      }
      paths.push(`<path class="line ${e.special?'dashed':''}" d="${d}" marker-end="url(#arrow)"/><path class="hit" data-path="${h(e.key)}" data-task="${h(t.id)}" d="${d}"/>`)
    }
    $('.lines',map).innerHTML = paths.length ? `<svg aria-hidden="true" width="100%" height="100%" fill="none"><defs><marker id="arrow" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto"><path d="M0 0L6 3 0 6Z" fill="var(--line)"/></marker></defs>${paths.join('')}</svg>` : ''
  }
  const fields = rows => `<dl>${rows.map(([k,v])=>`<dt>${k}</dt><dd>${h(v)}</dd>`).join('')}</dl>`
  const excerpt = (title,text) => `<div class="excerpt"><b>${title}</b><p>${h(text || '未知')}</p></div>`
  function attemptPanel(n) {
    const attempts = n.attempts
    if (!attempts.length) return '<p class="muted">没有可用的尝试记录。</p>'
    const a = attempts.find(a=>a.attemptId===detail.attempt) || attempts.find(a=>a.attemptId===n.data.attemptId) || attempts.at(-1)
    const chosen = a.attemptId
    const retry = a.retryOf && attempts.some(other=>other!==a && other.attemptId===a.retryOf)
    const status = value=>pick({starting:'启动中',abandoned:'已放弃',running:'执行中',succeeded:'已完成',failed:'失败',cancelled:'已取消',unknown:'未知',
      claimed:'已认领',started:'已开工',sent:'已发送',acknowledged:'已确认',not_sent:'未发送',sending:'发送中'},value)
    const current = r=>r.attemptId===n.data.attemptId&&r.status==='starting'&&['running','dispatched'].includes(n.state)?n.label:status(r.status)
    const buttons = attempts.map((r,i)=>`<button class="related" data-attempt="${h(r.attemptId)}" aria-pressed="${r===a}">记录 ${i+1} · ${h(current(r))} · ${h(model.name(r.memberId))} ${stamp(r.claimedAt||r.dispatchAt,'time')}</button>`)
    return `<h3>同一步骤的执行尝试 · ${attempts.length}</h3>${buttons.join('')}<div class="attempt">${fields([
      ['尝试标识',chosen],['执行人',model.name(a.memberId)],['尝试状态',current(a)],
      ['送达状态',a.deliveryState==='unknown'?'未知，待核实':status(a.deliveryState)],
      ['认领时间',date(a.claimedAt)],['发送时间',date(a.dispatchAt)],['结束时间',date(a.finishedAt)],
      ['重试来源',retry?a.retryOf:'未记录'],['原因',a.reason || '未记录']
    ])}</div>`
  }
  function stepDetail(t,n) {
    const s = n.data
    const waiting = ['waiting','pending'].includes(n.state)
    const linked = t.edges.filter(e=>e.source===n.key || e.target===n.key)
    const reviews = t.reviews.filter(r=>r.stepId===s.stepId)
    return fields([['执行人',n.actor],['更新时间',date(n.at)],['记录状态',n.label],
      ['进度依据',s.reason==='native_activity'?'原生客户端已记录本轮活动':n.state==='dispatched'?'已发送，尚无开工回执':'任务记录'],
      ['等待原因',waiting?n.reason:n.state==='unknown'?'未知':'—'],['后续动作',s.next],['步骤标识',s.stepId],
      ['计划版本',s.planRev],['记录来源',pick({caller:'项目发起方',handoff:'交接汇总'},s.source)]])+
      (s.kind==='review' && !reviews.length ? '<p class="muted">此步骤没有关联审核结论。复核动作完成不代表通过。</p>':'')+
      reviews.map(r=>`<p>${reviewLabel(r)} ${h(r.submissionId)}</p>`).join('')+
      attemptPanel(n)+
      (linked.length?`<h3>关联交接</h3>${linked.map(e=>edgeButton(t,e)).join('')}`:'<p class="muted">没有关联交接记录，前后关系未知。</p>')+
      (t.raw.result?excerpt('任务级结果',t.raw.result):'')
  }
  function letterDetail(t,n) {
    const m = n.data, link = n.link
    const from = t.stepMap.get(link?.fromStepId), to = t.stepMap.get(link?.toStepId)
    return fields([['发件人',n.actor],['收件人',n.recipient],['信件时间',date(m.createdAt)],
      ['信件标识',m.messageId],['交接标识',link?.id],['来源步骤',from?.title],['接收步骤',to?.title],
      ['本地信箱',m.readAt?'读取于 '+date(m.readAt):'未见已读回执']])+
      excerpt('关联消息摘录',m.text)+'<p class="muted">信箱读取时间不能证明实际开工。</p>'
  }
  function eventDetail(t,n) {
    const e = n.data
    return fields([['发生时间',date(n.at)],['事件标识',e.eventId],['关联步骤',t.stepMap.get(e.stepId)?.title],
      ['关联尝试',t.stepMap.get(e.stepId)?.attempts.find(a=>a.attemptId===e.attemptId)?.attemptId]])+
      excerpt('事件记录',e.text)
  }
  function details(keep=false) {
    if (!detail) return
    const t = byId(detail.task)
    if (detail.person && t) {
      const scroll=keep?dialog.scrollTop:0
      const content=graph.conversation(t,detail.person,detail.thread)
      if(dialog.open&&detail.html===content)return
      detail.html=content
      dialog.classList.add('conversations')
      dialog.innerHTML=content
      if (!dialog.open) openDetail()
      dialog.scrollTop=scroll
      return
    }
    const n = detail.edge ? t?.edges.find(e=>e.key===detail.edge)?.letter : t?.nodes.find(n=>n.key===detail.node)
    if (!n) { closeDetail(); return }
    const previous = dialog.scrollTop
    const focused = root.activeElement?.dataset?.attempt
    const title = n.type==='letter' ? n.link?'交接详情':'独立来信' : n.type==='event'?'事件详情':'步骤详情'
    const content = n.type==='step' ? stepDetail(t,n) : n.type==='event' ? eventDetail(t,n) : letterDetail(t,n)
    dialog.innerHTML = `<div class="detail-head">${identity(t)}<span>${title}</span><button data-close aria-label="关闭详情" autofocus>${icon('close',20)}</button></div>
      <div class="detail-body"><p class="muted">${h(view.name)} / ${h(t.title)}</p>
      <h2 id="detail-title">${h(n.title)}</h2>${snapshot()}${content}</div>
      <div class="detail-foot"><small>只读 · ${t.raw.detail==='summary'?'仅摘要':t.raw.detail==='partial'?'记录不完整':'本地时间'}</small>
      ${config.view==='team'?`<button data-open="${h(t.id)}" class="primary">查看任务流程 ${icon('arrow')}</button>`:'<button data-close class="secondary">关闭</button>'}</div>`
    if (!dialog.open) openDetail()
    else if (!docked || focused) (focused && $(sel('attempt',focused),dialog) || $('[data-close]',dialog)).focus({preventScroll:true})
    dialog.scrollTop = keep?previous:0
  }
  function openDetail() {
    if (docked) dialog.show()
    else dialog.showModal()
  }
  function closeDetail(restore=true) {
    const origin = detail?.origin
    detail = null
    if (dialog.open) dialog.close()
    dialog.classList.remove('conversations')
    dialog.replaceChildren()
    if (restore && origin) ($(origin,app) || $('h1',app))?.focus({preventScroll:true})
  }
  function keyOf(el) {
    if (!el || !app.contains(el)) return null
    if (el.id) return '#'+CSS.escape(el.id)
    for (const key of ['view','pin','action','open','filter','switch','locate','last','node','edge','thread','person','roster','replay']) {
      if (!el.dataset[key]) continue
      const prefix = key==='pin' ? el.classList.contains('pin')?'.pin':'.pin-tag' : ''
      return prefix+sel(key,el.dataset[key])+(el.dataset.task?sel('task',el.dataset.task):'')
    }
    return null
  }
  const resizeMap = new ResizeObserver(entries=>{
    for (const {target} of entries) if (app.contains(target)) target.hasAttribute('data-net')?graph.draw(target):draw(target)
  })
  const resize = new ResizeObserver(([entry])=>{
    const w = entry.contentRect.width
    const change = (w>=1100)!==(width>=1100)
    width = w
    if (change && model && config.view==='flow') {
      if (detail && config.compare) config.active = detail.task
      render()
    }
  })
  // A selection is a read-only request for the whole set. A host may supply static snapshots only.
  function selectionChanged() {
    if (!onSelection || !model || disposed) return
    const ids = config.view==='flow' ? config.compare?[...pins]:[config.active] : detail?[detail.task]:[]
    const next = ids.filter(id=>byId(id))
    if (JSON.stringify(selection)===JSON.stringify(next)) return
    selection = next
    const failed = () => {
      if (!disposed && selection===next) {
        const error = $('.load-error')
        if (error) { error.hidden=false; error.textContent='详情读取失败，保留已有记录。' }
        say('详情读取失败')
      }
    }
    try { Promise.resolve(onSelection([...next])).catch(failed) } catch { failed() }
  }
  function render(focus) {
    if (disposed) return
    resizeMap.disconnect()
    if (!model) {
      app.innerHTML = `<main class="empty" tabindex="-1" role="status">${icon(pageState==='loading'?'pending':'alert',28)}<h2>${pageState==='loading'?'正在读取项目…':'无法读取项目'}</h2>${pageState==='loading'?'':'<p>请检查当前工作区和连接。</p>'}</main>`
      return
    }
    const original = root.activeElement
    const selector = focus || keyOf(original)
    const caret = original?.id==='search' ? [original.selectionStart,original.selectionEnd] : null
    const body = !model.tasks.length ? heading()+'<section class="panel">'+empty()+'</section>' :
      ({grid:overview,team,flow})[config.view]()
    app.innerHTML = header()+`<main class="frame" tabindex="-1"><p class="load-error attention" role="alert" hidden></p>${body}</main>`
    for (const map of all('.map')) { draw(map); resizeMap.observe(map) }
    for (const map of all('.network')) { graph.draw(map); resizeMap.observe(map) }
    if (detail) details(true)
    else if (selector) {
      const next = $(selector,app) || $('h1',app)
      next?.focus({preventScroll:true})
      if (caret && next?.id==='search') next.setSelectionRange(...caret)
    }
    const active = $('.rail [aria-current]')
    if (active) active.parentElement.scrollLeft = Math.max(active.offsetLeft-8,0)
  }
  function transit(t,e) {
    const track = $(sel('track',t.id),app)
    if (!track || !animated()) return
    const path = $(sel('path',e.key),track)
    if (!path) {
      $(sel('edge',e.key),track)?.animate([{background:'#cee3ff'},{background:'white'}],{duration:850})
      return
    }
    const dot = document.createElement('i')
    dot.className='transit'
    dot.style.offsetPath=`path("${path.getAttribute('d')}")`
    $('.map',track).append(dot)
    const motion=dot.animate([{offsetDistance:'0%'},{offsetDistance:'100%'}],{duration:850,easing:'ease-in-out'})
    motion.onfinish=()=>dot.remove()
  }
  // Only an explicit live transition between two loaded, continuous snapshots may animate.
  function update(next, {live:continuous=false}={}) {
    if (disposed) return false
    let nextModel
    try { next = structuredClone(next); nextModel=projectModel(next) }
    catch { reset('failed'); return false }
    const switched = view?.projectId !== next.projectId
    const newLinks = []
    if (switched) {
      graph.reset()
      closeDetail(false)
      seen.clear()
      config = initial()
      selection = []
      live.textContent=''
    }
    for (const t of nextModel.tasks) {
      const prior = !switched && model.byId.get(t.id)
      for (const e of t.edges) {
        const key = JSON.stringify([next.projectId,t.id,e.letter.data.messageId])
        if (continuous && prior && prior.raw.detail==='loaded' && t.raw.detail==='loaded' &&
            prior.raw.planRev===t.raw.planRev && ready() && next.connection==='ready' &&
            !next.gaps.includes('history_incomplete') && !t.raw.gaps.includes('history_incomplete') &&
            !seen.has(key) && Date.parse(e.letter.at)>Date.parse(view.syncedAt) &&
            Date.parse(e.letter.at)<=Date.parse(next.syncedAt)) newLinks.push([t,e])
        seen.add(key)
      }
    }
    view = next
    model = nextModel
    const openDock = docked && switched && model.tasks.length > 0
    if (openDock) {
      const recent = [...model.tasks].reverse().sort((a,b) => (Date.parse(b.raw.updatedAt)||0) - (Date.parse(a.raw.updatedAt)||0))
      const live = recent.filter(t=>!t.raw.paused&&t.raw.state!=='ended')
      config.active = (live.find(t => t.raw.state==='running') || live.find(t => t.raw.state==='attention') || live[0] || recent[0]).id
      config.view = 'flow'
    }
    pins = (pinsByProject.get(view.projectId)||[]).filter(id=>byId(id))
    if (view.coverage==='complete') pinsByProject.set(view.projectId,pins)
    if (pins.length!==2) config.compare = false
    if (!byId(config.active)) {
      if (config.active) { config.view='grid'; config.compare=false; selection=[] }
      config.active = model.tasks[0]?.id
    }
    if (config.compare && !pins.includes(config.active)) config.active=pins[0]
    if (!config.active) config.view='grid'
    if (config.member && !model.tasks.some(t=>t.nodes.some(n=>n.owner===config.member))) config.member=''
    render()
    if (openDock) selectionChanged()
    if (newLinks.length && config.timeline) {
      const message = '收到 '+newLinks.length+' 条新交接记录'
      say(message)
      const tools = $('.flow-tools')
      if (tools && ready()) {
        const latest = newLinks.filter(([t])=>$(sel('track',t.id),app))
          .sort((a,b)=>Date.parse(b[1].letter.at)-Date.parse(a[1].letter.at))[0]
        if (latest) {
          const [t,e] = latest
          const button = document.createElement('button')
          button.className='secondary'
          button.textContent=t.number+' · 查看新交接'
          button.dataset.fresh=e.key
          button.dataset.task=t.id
          tools.append(button)
        }
      }
      for (const [t,e] of newLinks) transit(t,e)
    }
    return true
  }
  function reset(state) {
    if (disposed) return
    graph.reset()
    closeDetail(false)
    view = model = null
    selection = []
    seen.clear()
    config = initial()
    pageState = state
    live.textContent = ''
    render()
  }
  function navigate(viewName,id) {
    closeDetail(false)
    graph.stop()
    if(id)config.timeline=false
    config.view = viewName
    config.compare = false
    if (id) config.active=id
    render('h1')
    if (docked) app.scrollTop = 0
    else element.scrollIntoView({block:'start',behavior:'instant'})
    selectionChanged()
  }
  ui.addEventListener('input',e=>{
    if (e.target.id!=='search') return
    config.search=e.target.value
    $('#rows').innerHTML=rows()
    say('匹配 '+all('[data-row]').length+' 个任务')
  })
  ui.addEventListener('change',e=>{
    const {id,value,checked}=e.target
    if (id==='motion') reduced=checked
    else if (id==='member'||id==='order') config[id]=value
    else return
    render('#'+id)
  })
  if (docked) dialog.addEventListener('keydown',e=>{
    if (e.key !== 'Escape') return
    e.preventDefault()
    e.stopPropagation()
    closeDetail()
    selectionChanged()
  })
  dialog.addEventListener('cancel',e=>{
    e.preventDefault()
    closeDetail()
    selectionChanged()
  })
  ui.addEventListener('click',e=>{
    const target=e.target.closest('button,[data-path],[data-row]')
    if (!target || target.disabled) return
    const d = target.dataset
    if (target.matches('.skip')) { $('main').focus(); return }
    if ('close' in d) { closeDetail(); selectionChanged(); return }
    if(d.person){
      if(target.closest('.team-map.history')){graph.stop();render()}
      detail={task:d.task,person:d.person,thread:d.thread,origin:keyOf(target)}
      details()
      selectionChanged()
      return
    }
    if(d.roster){graph.toggle(d.roster);return}
    if(d.replay){graph.play(d.replay);return}
    if(d.action==='timeline'||d.action==='map'){
      graph.stop()
      config.timeline=d.action==='timeline'
      render()
      return
    }
    if (d.view) { navigate(d.view); return }
    if (d.open||d.row) { navigate('flow',d.open||d.row); return }
    if (d.fresh) {
      const edge = $(sel('edge',d.fresh)+sel('task',d.task),app)
      edge?.focus({preventScroll:true})
      edge?.scrollIntoView({block:'center',behavior:'instant'})
      target.remove()
      return
    }
    if (d.attempt) {
      detail.attempt=d.attempt
      details(true)
      return
    }
    if (d.edge||d.path||d.node) {
      const origin = d.path ? $(sel('edge',d.path),app) : target
      detail={task:d.task,node:d.node,edge:d.edge||d.path,origin:detail?.origin || keyOf(origin)}
      details()
      selectionChanged()
      return
    }
    if (d.locate||d.last) {
      const id=d.task||d.last, key=d.locate||byId(id).nodes.findLast(n=>n.at)?.key
      const node=$(sel('node',key)+sel('task',id),app)
      node?.focus({preventScroll:true})
      node?.scrollIntoView({block:'center',behavior:'instant'})
      return
    }
    if (d.filter) {
      config.filter=d.filter
      render()
      say('显示 '+all('[data-row]').length+' 个任务')
      return
    }
    if (d.pin) {
      const i=pins.indexOf(d.pin)
      if (i>=0) { pins.splice(i,1); config.compare=false }
      else if (pins.length===2) {
        const notice=$('.note')
        notice.classList.add('attention')
        notice.textContent='已固定两项。请先取消一个图钉，再固定新任务。'
        say(notice.textContent)
        return
      } else pins.push(d.pin)
      pinsByProject.set(view.projectId,[...pins])
      render('.pin'+sel('pin',d.pin))
      say('已固定 '+pins.length+' 个任务')
      selectionChanged()
      return
    }
    if (d.switch) {
      graph.stop()
      config.active=d.switch
      const scrolled=$('.flow-tools').getBoundingClientRect().top<=0
      render(sel('switch',d.switch))
      if (scrolled) $('.flow-tools').scrollIntoView({block:'start',behavior:'instant'})
      if (config.compare && width>=1100) $('.jump',$(sel('track',d.switch)))?.focus({preventScroll:true})
      selectionChanged()
      return
    }
    if (d.action==='compare' && pins.length===2) {
      graph.stop()
      config.compare=!config.compare
      config.view='flow'
      if (!pins.includes(config.active)) config.active=pins[0]
      render('[data-action=compare]')
      element.scrollIntoView({block:'start',behavior:'instant'})
      selectionChanged()
    } else if (d.action==='reset') {
      Object.assign(config,{filter:'all',search:'',member:''})
      render('h1')
    }
  })
  const motionChange = () => render()
  reduce.addEventListener('change',motionChange)
  resize.observe(element)
  if (initialView) update(initialView)
  else render()
  function destroy() {
    if (disposed) return
    graph.reset()
    disposed=true
    reduce.removeEventListener('change',motionChange)
    resize.disconnect()
    resizeMap.disconnect()
    closeDetail(false)
    root.replaceChildren()
    app.replaceChildren()
    live.textContent=''
    seen.clear()
    pinsByProject.clear()
    view=model=null
  }
  return {update, loading:()=>reset('loading'), fail:()=>reset('failed'), destroy, dispose:destroy}
}
