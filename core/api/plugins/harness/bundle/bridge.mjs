import { randomUUID } from 'node:crypto'
import { basename, isAbsolute } from 'node:path'
import { createBoard } from './data/index.mjs'

const commands = {
  list:[], open:['panel','workspace'], choose:['panel','workspace'], next:['panel','after'],
  select:['panel','tasks'], refresh:['panel'], close:['panel']
}
const uuid = v => typeof v === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(v)
const reply = (data, status=200) => Response.json(data, {status, headers:{
  'cache-control':'no-store', 'x-content-type-options':'nosniff'
}})
const fail = status => reply({ok:false},status)
function valid(x) {
  if (!x || typeof x.op !== 'string' || !Object.hasOwn(commands,x.op)) return false
  const fields = commands[x.op]
  if (Object.keys(x).length !== fields.length+1 || !fields.every(k => Object.hasOwn(x,k))) return false
  if (x.op !== 'list' && !uuid(x.panel)) return false
  if (x.op === 'open'||x.op === 'choose') return uuid(x.workspace)
  if (x.op === 'next') return Number.isSafeInteger(x.after) && x.after >= 0
  if (x.op === 'select') return Array.isArray(x.tasks) && x.tasks.length <= 2 &&
    x.tasks.every(k => typeof k === 'string' && k.length > 0 && k.length <= 192) && new Set(x.tasks).size === x.tasks.length
  return true
}

// A label can identify a workspace without sending its directory, session list or Host ID.
function label(title,path,i) {
  const text = ((typeof title === 'string' && title.trim()) || basename(path)).normalize('NFKC')
  return /^[\p{L}\p{N} ._()-]{1,40}$/u.test(text) &&
    !/credential|session|transcript|conversation|thread|(?:api|access|private)[-_ ]?key|token|secret|password|passwd|bearer|authorization|cookie|sk-|gh[pousr]_|AKIA|github_pat_|xox[baprs]-|eyJ[\w-]+\.|凭据|凭证|密钥|口令|密码|令牌|会话|聊天|对话|[a-z0-9_-]{30}/iu.test(text)
    ? text : '#' + i
}

export function createBridge({locations,gateway,autoSelect=false,preference,leaseMs=45000,waitMs=12000}) {
  const panels = new Map(), choices = new Map()
  let disposed = false
  function catalog() {
    const seen = new Set(), result = []
    for (const {path,title} of locations()) {
      if (typeof path !== 'string' || !isAbsolute(path) || seen.has(path)) continue
      seen.add(path)
      if (!choices.has(path)) choices.set(path,randomUUID())
      const i = result.length + 1
      result.push({key:choices.get(path),label:i + ' · ' + label(title,path,i)})
    }
    for (const path of choices.keys()) if (!seen.has(path)) choices.delete(path)
    return result
  }
  function end(p) {
    if (!p || panels.get(p.id) !== p) return
    panels.delete(p.id)
    clearTimeout(p.expiry)
    p.controller.abort()
    p.stop?.()
    p.board?.close()
    p.wake?.()
  }
  function renew(p) {
    clearTimeout(p.expiry)
    p.expiry = setTimeout(() => end(p),leaseMs)
    p.expiry.unref?.()
  }
  const current = p => panels.get(p.id) === p && !disposed
  function publish(p,view,continuous) {
    if (!current(p) || !view || view.projectId !== p.projectId) return
    p.live = !!(continuous && p.view?.connection === 'ready' && view.connection === 'ready' &&
      !view.gaps.includes('history_incomplete'))
    p.view = view
    p.version++
    p.wake?.()
  }
  function snapshot(p,after) {
    if (!current(p)) return fail(410)
    if (p.version === after) return reply({version:after})
    return reply({version:p.version,view:p.view,live:p.live && after === p.version-1})
  }
  async function open(x,signal) {
    if (panels.has(x.panel) || panels.size >= 32) return fail(409)
    catalog()
    const path = [...choices].find(([,k]) => k === x.workspace)?.[0]
    if (!path) return fail(404)
    const p = {id:x.panel,controller:new AbortController(),version:0,expanded:new Set(),busy:true}
    panels.set(p.id,p)
    renew(p)
    const cancel = () => end(p)
    signal.addEventListener('abort',cancel,{once:true})
    try {
      if (signal.aborted) throw new Error()
      const source = gateway()
      p.projectId = await source.resolveProject(path,{signal:p.controller.signal})
      if (!p.projectId || !current(p)) { end(p); return fail(404) }
      p.board = createBoard(source)
      const view = await p.board.sync(p.projectId)
      if (!current(p) || !view) { end(p); return fail(410) }
      publish(p,view,false)
      // Ignore the initial replay and any intermediate snapshots while changing the visible set.
      p.stop = p.board.watch(p.projectId,next => { if (!p.busy) publish(p,next,true) })
      p.busy = false
      // Re-opening a hidden tab must not overwrite another tab's explicit choice.
      if (x.op==='choose' && current(p)) preference.save(path,p.projectId)
      return snapshot(p)
    } catch { end(p); return fail(503) }
    finally { signal.removeEventListener('abort',cancel) }
  }
  async function run(x,signal) {
    if (disposed) return fail(410)
    if (x.op === 'list') {
      const workspaces = catalog()
      const selected=choices.get(preference?.load()) ?? (autoSelect && workspaces.length === 1 ? workspaces[0].key : null)
      return reply({workspaces,selected,...(preference?{canRemember:true}:{})})
    }
    if (x.op === 'choose' && !preference) return fail(400)
    if (x.op === 'open' || x.op==='choose') return open(x,signal)
    const p = panels.get(x.panel)
    if (x.op === 'close') { end(p); return reply({ok:true}) }
    if (!p || !p.view) return fail(410)
    renew(p)
    if (x.op === 'next') {
      if (p.wake || x.after > p.version) return fail(409)
      if (x.after === p.version && !signal.aborted) {
        await new Promise(resolve => {
          const timer = setTimeout(wake,waitMs)
          function wake() {
            clearTimeout(timer)
            signal.removeEventListener('abort',wake)
            p.wake = null
            resolve()
          }
          p.wake = wake
          signal.addEventListener('abort',wake,{once:true})
        })
      }
      return snapshot(p,x.after)
    }
    if (p.busy) return fail(409)
    if (x.op === 'select' && !x.tasks.every(k => p.view.tasks.some(t => t.taskId === k))) return fail(400)
    p.busy = true
    try {
      if (x.op === 'refresh') await p.board.sync(p.projectId)
      else {
        const next = new Set(x.tasks)
        const updates = []
        for (const k of p.expanded) if (!next.has(k)) updates.push(p.board.collapseTask(p.projectId,k))
        for (const k of next) if (!p.expanded.has(k)) updates.push(p.board.expandTask(p.projectId,k))
        await Promise.all(updates)
        p.expanded = next
      }
      publish(p,p.board.view(p.projectId),false)
      return snapshot(p)
    } finally { p.busy = false }
  }
  return {
    async fetch(request) {
      try {
        if (request.method !== 'POST' || request.headers.get('content-type')?.split(';')[0] !== 'application/json') return fail(400)
        const body = await request.text()
        if (body.length > 2048) return fail(413)
        const x = JSON.parse(body)
        if (!valid(x)) return fail(400)
        return await run(x,request.signal)
      } catch { return fail(400) }
    },
    dispose() {
      disposed = true
      for (const p of panels.values()) end(p)
      choices.clear()
    }
  }
}
