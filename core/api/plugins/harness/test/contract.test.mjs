import {test,after} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'
import {build,dist,dataFiles} from '../build.mjs'
import {boardSource} from '../../../shared/board/index.mjs'
import {projectModel} from '../../../shared/board/model.mjs'
import reads from '../../../contract/reads.json' with {type:'json'}
import samples from '../../../contract/samples.json' with {type:'json'}

const temp = mkdtempSync(join(tmpdir(),'skylore-api07-unit-'))
after(()=>rmSync(temp,{recursive:true,force:true}))
const built = build(temp)
execFileSync('tar',['-xzf',built.archive,'-C',temp])
const path = name => join(temp,'package',name)
const read = name => readFileSync(path(name),'utf8')
const {createBridge} = await import(pathToFileURL(path('bridge.mjs')))
const sample = samples.projects[2], task = sample.tasks[0].taskId

function channel(t,options={}) {
  const calls = [], watchers = []
  const locations = [{path:'/demo/review'},{path:'/demo/closed'}]
  const gateway = {
    async resolveProject(path) {
      calls.push(['here',path])
      return path==='/demo/review' ? sample.projectId : null
    },
    subscribe(cursor,{signal}) {
      return new Promise((resolve,reject)=>{
        watchers.push({signal,resolve,cursor})
        signal.addEventListener('abort',()=>reject(signal.reason),{once:true})
      })
    }
  }
  for (const [method,source] of Object.entries({statusRead:'status.read',progressRead:'progress.read',
    taskRead:'task.read',l2Read:'l2.read'})) {
    gateway[method] = (...args) => {
      calls.push([method,...args])
      return structuredClone(reads[source])
    }
  }
  const bridge = createBridge({locations:()=>locations,gateway:()=>gateway,waitMs:90,...options})
  t.after(()=>bridge.dispose())
  const send = async (body,code=200,signal) => {
    const response = await bridge.fetch(new Request('http://localhost/api/skylore-board',{
      method:'POST',body:JSON.stringify(body),headers:{'content-type':'application/json'},signal
    }))
    assert.equal(response.status,code,body.op)
    assert.equal(response.headers.get('cache-control'),'no-store')
    const data = await response.json()
    if (code!==200) assert.deepEqual(data,{ok:false})
    return data
  }
  const list = () => send({op:'list'})
  const open = async (panel,signal,code) => send({op:'open',panel,workspace:(await list()).workspaces[0].key},code,signal)
  return {bridge,calls,gateway,locations,watchers,send,list,open,panel:randomUUID()}
}

test('Desktop remembers explicit valid choices only, and never guesses an unavailable project',async t=>{
  const saved=[]
  const preference={load:()=>saved.at(-1)?.path||'/demo/closed',save:(path,project)=>saved.push({path,project})}
  const {send,list,locations}=channel(t,{preference})
  const {selected,workspaces}=await list()
  assert.equal(selected,workspaces[1].key)
  const choose=async(i,code=200,op='choose')=>send({op,panel:randomUUID(),workspace:workspaces[i].key},code)
  await choose(1,404)
  assert.equal(saved.length,0)
  await choose(0)
  assert.deepEqual(saved,[{path:'/demo/review',project:sample.projectId}])
  await choose(0,200,'open')
  assert.equal(saved.length,1)
  assert.equal((await list()).selected,workspaces[0].key)
  locations.shift()
  assert.equal((await list()).selected,null)
  await choose(0,404)
  assert.equal(saved.length,1)
})

test('repeatable tarball, exact installed data code and statically embedded board source',()=>{
  const again = build(join(temp,'again'))
  assert.equal(again.sha256,built.sha256)
  assert.deepEqual(readFileSync(built.archive),readFileSync(join(dist,'skylore-task-board-1.0.0.tgz')))
  assert.deepEqual(readFileSync(join(temp,'SHA256SUMS')),readFileSync(join(dist,'SHA256SUMS')))
  const files = execFileSync('tar',['-tzf',built.archive],{encoding:'utf8'}).trim().split('\n')
  const expected = ['README.md','package.json','index.js','bridge.mjs','client.js','launch.mjs','icon.svg',
    'cordis.patch.yml','locale/zh.json','locale/en.json',...dataFiles.map(n=>'data/'+n)].sort()
  assert.deepEqual(files,expected.map(n=>'package/'+n))
  for (const name of expected) {
    assert.deepEqual(readFileSync(path(name)),readFileSync(join(dist,'skylore-task-board',name)))
    if (name.endsWith('js')) execFileSync(process.execPath,['--check',path(name)])
  }
  for (const name of dataFiles) assert.deepEqual(readFileSync(path('data/'+name)),
    readFileSync(new URL('../../../shared/data/'+name,import.meta.url)))
  const pkg = JSON.parse(read('package.json'))
  assert.equal(pkg.private,true)
  assert.equal(pkg.dsh.client.platform,'web')
  assert.ok(read('cordis.patch.yml').includes(pkg.name))
  assert.ok(read('client.js').includes(boardSource()))
  assert.doesNotMatch(read('client.js'),/process\.env|node:child_process|SKYLORE_HOME|\.skylore\/|eval\(/)
  for (const code of ['zh','en']) assert.ok(read('client.js').includes(JSON.parse(read('locale/'+code+'.json')).board))
})

test('only one POST route, workspace registry supplies labels, disposal unregisters without agent hooks',async()=>{
  const plugin = await import(pathToFileURL(path('index.js')))
  const enabled = process.env.SKYLORE_BOARD_DIRS
  delete process.env.SKYLORE_BOARD_DIRS
  let route
  const cleanup = []
  try {
    plugin.apply({
      connection:{fetch:{register(spec) { route=spec; return ()=>{route=null} }}},
      workspaceRegistry:{list:()=>[{path:'/mock/work',title:'Local test',sessionId:'excluded'}]},
      effect:fn=>cleanup.push(fn())
    })
    assert.deepEqual(plugin.inject,['connection','workspaceRegistry'])
    assert.equal(route.path,'/api/skylore-board')
    assert.deepEqual(route.methods,['POST'])
    const request = () => new Request('http://localhost/',{
      method:'POST',headers:{'content-type':'application/json'},body:'{"op":"list"}'
    })
    const send = route.fetch
    const result = await (await send(request())).json()
    assert.equal(result.selected,null)
    assert.equal(result.workspaces[0].label,'1 · Local test')
    assert.doesNotMatch(JSON.stringify(result),/mock|excluded|sessionId/)
    for (const fn of cleanup.reverse()) fn()
    assert.equal(route,null)
    assert.equal((await send(request())).status,410)
  } finally {if (enabled !== undefined) process.env.SKYLORE_BOARD_DIRS=enabled}
})

test('opaque workspace keys, no fallback to first project, only an explicit sole choice auto-selects',async t=>{
  const {locations,list,send,panel,calls} = channel(t,{autoSelect:true})
  locations.push({path:'relative'},{path:'/demo/review'},{path:'/demo/other',title:'ｔｏｋｅｎ test'})
  const initial = await list()
  assert.equal(initial.selected,null)
  assert.deepEqual(initial.workspaces.map(x=>x.label),['1 · review','2 · closed','3 · #3'])
  assert.doesNotMatch(JSON.stringify(initial),/demo|token|other/i)
  await send({op:'open',panel,workspace:initial.workspaces[1].key},404)
  locations.splice(1)
  const single = await list()
  assert.equal(single.selected,initial.workspaces[0].key)
  await send({op:'open',panel,workspace:initial.workspaces[1].key},404)
  assert.deepEqual(calls,[['here','/demo/closed']])
})

test('reject unknown commands, arbitrary paths, oversized payloads, invalid cursors and foreign task IDs',async t=>{
  const {send,bridge,open,panel,calls} = channel(t)
  for (const body of [{op:'constructor'},{op:'task.command'},{op:'open',panel,workspace:'/demo/review'},
    {op:'list',directory:'/demo/review'},{op:'next',panel,after:-1},{op:'select',panel,tasks:[task,task]},
    {op:'select',panel,tasks:['a','b','c']},{op:'refresh',panel,projectId:sample.projectId}]) await send(body,400)
  await send({op:'list',extra:'a'.repeat(2050)},413)
  assert.equal((await bridge.fetch(new Request('http://localhost/'))).status,400)
  assert.equal((await bridge.fetch(new Request('http://localhost/',{method:'POST',body:'{"op":"list"}'}))).status,400)
  assert.equal(calls.length,0)
  await open(panel)
  const before = calls.length
  await send({op:'select',panel,tasks:['foreign']},400)
  await send({op:'open',panel,workspace:randomUUID()},409)
  await send({op:'next',panel,after:2},409)
  assert.equal(calls.length,before)
})

test('API-02 replay matches shared projection, details are lazy and two panel sessions are independent',async t=>{
  const {send,open,panel,watchers,calls} = channel(t)
  const other = randomUUID()
  const summary = await open(panel)
  await open(other)
  assert.equal(summary.live,false)
  assert.equal(summary.view.tasks[0].detail,'summary')
  assert.ok(!calls.find(([method])=>['taskRead','l2Read'].includes(method)))
  const poll = send({op:'next',panel,after:summary.version})
  const expanded = await send({op:'select',panel,tasks:[task]})
  assert.deepEqual(await poll,expanded)
  assert.deepEqual(expanded.view,sample)
  const model = projectModel(expanded.view).byId.get(task)
  assert.equal(model.theme,'blue')
  assert.equal(model.number,'T01')
  assert.equal(model.state,'done')
  assert.ok(model.steps.some(s=>s.actor==='工程师'))
  const otherView = await send({op:'next',panel:other,after:0})
  assert.deepEqual(otherView,summary)
  const collapsed = await send({op:'select',panel,tasks:[]})
  assert.deepEqual(collapsed.view,summary.view)
  await send({op:'close',panel})
  await send({op:'close',panel})
  assert.deepEqual(watchers.map(w=>w.signal.aborted),[true,false])
  await send({op:'refresh',panel},410)
  await send({op:'close',panel:other})
  assert.ok(watchers.every(w=>w.signal.aborted))
})

test('a timed out poll returns only its version; closing during the next poll releases watcher and waiter',async t=>{
  const {send,open,panel,watchers} = channel(t,{waitMs:30})
  const {version} = await open(panel)
  assert.deepEqual(await send({op:'next',panel,after:version}),{version})
  const pending = send({op:'next',panel,after:version},410)
  await send({op:'next',panel,after:version},409)
  await send({op:'close',panel})
  await pending
  assert.equal(watchers[0].signal.aborted,true)
})

test('aborting an in-flight directory lookup cancels the read and removes the provisional panel',async t=>{
  const {gateway,send,open,panel,watchers} = channel(t)
  const started = Promise.withResolvers()
  gateway.resolveProject = (_, {signal}) => new Promise((resolve,reject)=>{
    started.resolve(signal)
    signal.addEventListener('abort',()=>reject(signal.reason),{once:true})
  })
  const controller = new AbortController()
  const pending = open(panel,controller.signal,503)
  const signal = await started.promise
  controller.abort()
  await pending
  assert.equal(signal.aborted,true)
  assert.equal(watchers.length,0)
  await send({op:'next',panel,after:0},410)
})

test('abandoned clients expire; disposing the plugin also closes active readers',async t=>{
  const {bridge,open,panel,watchers,send} = channel(t,{leaseMs:80})
  await open(panel)
  await delay(120)
  assert.equal(watchers[0].signal.aborted,true)
  await send({op:'refresh',panel},410)
  await open(panel)
  bridge.dispose()
  assert.equal(watchers[1].signal.aborted,true)
  await send({op:'list'},410)
})

test('a notification invalidates the snapshot, never supplying view text; skipped versions are not live',async t=>{
  const {gateway,open,panel,watchers,send} = channel(t)
  const first = await open(panel)
  const current = structuredClone(reads['status.read'])
  current.cursor.seq++
  current.projects[0].projectRev++
  current.projects[0].name = 'verified update'
  gateway.statusRead = ()=>structuredClone(current)
  const notice = structuredClone(current)
  notice.projects[0].name = 'ignore notification content'
  const update = send({op:'next',panel,after:first.version})
  watchers[0].resolve(notice)
  const frame = await update
  assert.equal(frame.view.name,'verified update')
  assert.equal(frame.live,true)
  const missed = await send({op:'next',panel,after:0})
  assert.equal(missed.version,frame.version)
  assert.equal(missed.live,false)
})
