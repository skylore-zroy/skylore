import assert from 'node:assert/strict'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { mkdirSync,readFileSync,writeFileSync,existsSync,chmodSync } from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { root,dist,launch,isolated } from '../host.mjs'
import { show } from '../browser.mjs'
import { fixture } from './fixture.mjs'

const out=join(root,'evidence')
mkdirSync(out,{recursive:true})
const entries=[]
const log=line=>{console.log(line);entries.push(line)}
const zip=join(dist,'skylore-board-codex.zip')
const hash=createHash('sha256').update(readFileSync(zip)).digest('hex')
const f=await fixture()
const run=isolated(),clients=[run]
const unzipped=run.folder('unzipped')
const audit=join(run.base,'audit.txt')
const cliPath=join(run.base,'observe.mjs')
const commands=()=>existsSync(audit)?readFileSync(audit,'utf8').trim().split('\n'):[]
const projection=status=>status.projects.map(p=>[p.projectId,p.projectRev,p.inFlight,p.queued,p.paused,p.needsReconcile])
const unwrap=result=>{
  const view=result._meta?.skyloreView
  assert.equal(view?.schema,'skylore-board/v1')
  assert.equal(view.projectId,f.selected)
  assert.equal(view.connection,'ready')
  assert.doesNotMatch(JSON.stringify(result),/\/Users\/|\/private\/|\.skylore|allowedActions|sessionId|threadId|"caller":|authorization|credential|runtime\.json|projectRequests|\.journal|resultHash/i)
  assert.ok(!JSON.stringify(result).includes(f.other))
  assert.deepEqual(Object.keys(result.structuredContent).sort(),['count','status'])
  return view
}
let host,ui
try {
  execFileSync('/usr/bin/unzip',['-q',zip,'-d',unzipped])
  log('API-06 · '+process.platform+' · Node '+process.version+' · ZIP SHA256 '+hash)
  const opt={...f.config,market:join(unzipped,'marketplace')}
  // Observer only runs in the disposable profile and logs operation names, never payloads.
  writeFileSync(cliPath,`
    import {appendFileSync} from 'node:fs'
    const a=process.argv.slice(2)
    let op=a[a.indexOf('rpc')+1]
    if(a.includes('here')) op='here'
    if(op==='task.command') op=JSON.parse(a[a.indexOf('rpc')+2]).op
    if(!a.includes('--no-start') || !a.includes('--fixture')) op='INVALID'
    appendFileSync(${JSON.stringify(audit)},op+'\\n')
    await import(${JSON.stringify(pathToFileURL(f.config.cliPath).href)})
  `)
  const before=projection(await f.run('status')),digest=f.digest()
  host=await launch(run,f.workspace,{...opt,cliPath})
  assert.deepEqual(commands(),[])
  assert.equal(host.tool.annotations.readOnlyHint,true)
  assert.equal(host.resource.uri,'ui://skylore-board/tasks-v1.html')
  assert.equal(host.resource.text,readFileSync(join(unzipped,'marketplace/plugins/skylore-board/widget.html'),'utf8'))
  log('宿主实测 · '+host.version+' 安装解压包，列出启用状态，app-server 发现只读工具并读回完全一致的 MCP HTML。安装及取资源时 Skylore 读取 0')
  const first=unwrap(await host.read())
  assert.deepEqual(first.tasks.map(t=>t.displayNo),['T01','T02'])
  assert.ok(first.tasks.every(t=>t.detail==='summary'))
  assert.ok(!commands().some(k=>['task.read','l2.read'].includes(k)))
  const ids=first.tasks.map(t=>t.taskId)
  const one=unwrap(await host.read([ids[0]]))
  assert.deepEqual(one.tasks.map(t=>t.detail),['loaded','summary'])
  assert.deepEqual(one.tasks[0].reviews.map(r=>r.verdict),['revise','pass'])
  assert.ok(one.tasks[0].reviews.every(r=>r.stepId===null))
  assert.equal(one.tasks[0].links.length,2)
  const two=unwrap(await host.read([ids[1]]))
  assert.deepEqual(two.tasks.map(t=>t.detail),['summary','loaded'])
  assert.equal(two.tasks[1].letters[0].readAt,null)
  const both=unwrap(await host.read(ids))
  assert.ok(both.tasks.every(t=>t.detail==='loaded'))
  assert.deepEqual(unwrap(await host.read(ids)).tasks,both.tasks)
  await assert.rejects(host.read(['outside-directory']))
  assert.equal(f.digest(),digest)
  assert.deepEqual(projection(await f.run('status')),before)
  log('宿主实测 · 首个项目有同号 T01，实际按第二项目子目录定位。摘要 2 项，T01 待交付含退修和通过，T02 等待且 1 封未读，切换和双展开后刷新一致。目录外 ID 被拒绝')
  const beforeIdle=commands().length
  await wait(800)
  assert.equal(commands().length,beforeIdle)
  await f.disconnect()
  const offline=await host.read()
  assert.equal(offline.isError,true)
  assert.equal(offline.structuredContent.status,'offline')
  assert.equal(offline._meta,undefined)
  assert.equal((await f.run('status')).projects.find(p=>p.projectId===f.selected).state,'closed')
  await f.reconnect()
  assert.equal(unwrap(await host.read(ids)).tasks[1].letters[0].readAt,null)
  assert.ok(host.methods.every(m=>['initialize','thread/start','mcpServerStatus/list','mcpServer/resource/read','mcpServer/tool/call'].includes(m)))
  log('宿主实测 · 测试程序关闭隔离项目，工具返回 offline 且项目仍关闭。显式重新打开后恢复相同编号和未读标记。无 turn/start')
  const restart=isolated()
  clients.push(restart)
  const other=await launch(restart,f.otherWorkspace,opt)
  try {
    const v=(await other.read())._meta.skyloreView
    assert.equal(v.projectId,f.other)
    assert.equal(v.tasks.length,1)
    assert.equal(v.tasks[0].displayNo,'T01')
    assert.equal(v.tasks[0].state,'attention')
    assert.ok(!JSON.stringify(v).includes(f.selected))
    assert.equal(unwrap(await host.read()).tasks.length,2)
    chmodSync(join(restart.base,'.skylore-board.json'),0o644)
    assert.equal((await other.read()).structuredContent.status,'scope')
  } finally {await other.close()}
  const none=isolated()
  clients.push(none)
  const missing=await launch(none,none.folder('unregistered'),opt)
  try {assert.equal((await missing.read()).structuredContent.status,'offline')} finally {await missing.close()}
  const text=execFileSync(process.execPath,[join(unzipped,'run.mjs'),'--fixture-workspace',f.workspace,f.config.runtime,'--text'],
    {encoding:'utf8',timeout:45000,env:{...run.env,SKYLORE_CLI:f.config.cliPath,CODEX_BIN:process.env.CODEX_BIN||'codex'}})
  assert.match(text,/T01 待交付 · T02 等待/)
  log('宿主实测 · 独立实例的同号 T01 为需关注。未登记工作区无自动回退，宽松权限的绑定被拒绝。解压包直接运行 --fixture-workspace --text 成功')

  const clean=f.digest(),stable=projection(await f.run('status'))
  let hold=false, deferred, resolveHeld
  const observed={...host,async read(request) {
    const result=await host.read(request)
    if(hold) {
      hold=false
      deferred=true
      await new Promise(ok=>{resolveHeld=ok})
    }
    return result
  }}
  ui=await show(observed,run.env,{headless:true,fixture:true})
  const {page}=ui
  page.setDefaultTimeout(10000)
  const card=page.frameLocator('iframe')
  const find=q=>card.locator(q), click=q=>find(q).click(), read=q=>find(q).innerText()
  const idle=async()=>{
    await find('#refresh:not([disabled])').waitFor()
    await find('[data-view=flow]').waitFor()
    assert.match(await read('#status'),/手动刷新/)
  }
  const shot=async name=>page.screenshot({path:join(out,name+'.png')})
  await idle()
  assert.equal(await find('[data-row]').count(),2)
  await shot('01-directory')
  await click('[data-open="'+ids[0]+'"]')
  await idle()
  assert.equal(await find('.hit').count(),2)
  assert.equal(await find('.bar').evaluate(el=>el.getBoundingClientRect().top),0)
  assert.match(await read('.track'),/退回补差/)
  assert.match(await read('.track'),/任务结果/)
  await shot('02-flow')
  await find('.edge').first().click()
  assert.match(await read('dialog'),/请确认范围/)
  assert.equal(await find('dialog [data-close]:focus').count(),1)
  await shot('03-transfer')
  await page.keyboard.press('Escape')
  assert.equal(await find('dialog[open]').count(),0)
  await click('[data-switch="'+ids[1]+'"]')
  await idle()
  assert.doesNotMatch(await read('.track'),/实现离线列表/)
  assert.equal(await find('.edge').count(),1)
  await click('.edge')
  assert.match(await read('dialog'),/未见已读回执/)
  await page.keyboard.press('Escape')
  await click('#refresh')
  await idle()
  await page.setViewportSize({width:390,height:870})
  await find('.chronology').waitFor()
  await shot('04-narrow')
  assert.equal(f.digest(),clean)
  assert.deepEqual(projection(await f.run('status')),stable)
  log('独立浏览器 · Chrome '+ui.browser.version()+' 通过模拟 MCP Apps 父窗口调用真实 Codex 工具。首屏、任务切换、来源按钮、审核、未读详情、刷新和窄容器通过')
  await f.disconnect()
  await click('#refresh')
  await find('.notice').first().waitFor()
  assert.match(await read('#app'),/最后同步.*当前状态未知/)
  assert.match(await read('.track'),/核对导出字段/)
  await shot('05-offline')
  assert.equal((await f.run('status')).projects.find(p=>p.projectId===f.selected).state,'closed')
  await f.reconnect()
  await click('#refresh')
  await idle()
  assert.equal(await find('.notice').count(),0)
  assert.equal(await find('.edge').count(),1)
  assert.equal(await find('.transit').count(),0)
  await page.setViewportSize({width:1360,height:940})
  await find('.lanes').waitFor()
  hold=true
  await click('#refresh')
  for(let i=0;i<150 && !deferred;i++) await wait(50)
  assert.ok(deferred)
  await click('#close')
  const heldCount=commands().length
  resolveHeld()
  await wait(1000)
  assert.equal(commands().length,heldCount)
  assert.equal(await find('#app').count(),0)
  await shot('06-closed')
  await click('#reopen')
  await idle()
  assert.equal(await find('[data-row]').count(),2)
  await page.locator('#toggle').click()
  await page.locator('iframe').waitFor({state:'detached'})
  const unloaded=commands().length
  await wait(1000)
  assert.equal(commands().length,unloaded)
  await page.locator('#toggle').click()
  await idle()
  assert.equal(await find('[data-row]').count(),2)
  const beforeExpiry=commands().length
  assert.deepEqual(ui.errors,[])
  assert.ok(beforeExpiry>unloaded)
  await find('.notice').first().waitFor({timeout:52000})
  assert.match(await read('#status'),/过期/)
  assert.equal(commands().length,beforeExpiry)
  await click('#refresh')
  await idle()
  chmodSync(join(run.base,'.skylore-board.json'),0o644)
  await click('#refresh')
  await find('#status').filter({hasText:'未绑定当前工作区'}).waitFor()
  assert.equal(await find('[data-row]').count(),0)
  chmodSync(join(run.base,'.skylore-board.json'),0o600)
  await click('#refresh')
  await idle()
  assert.equal(await find('[data-row]').count(),2)
  assert.deepEqual(ui.blocked,[])
  assert.deepEqual(ui.errors,[])
  log('独立浏览器 · 离线保留原任务和同步时间，刷新恢复、重连不回播、关闭后忽略迟到回包、卸载确认及重开恢复、实际 45 秒过期、绑定失效清屏、弹窗焦点与 Esc 通过。页面异常和外部请求 0')
  const calls=commands()
  assert.ok(calls.every(op=>['here','status.read','progress.read','task.read','l2.read','mine'].includes(op)))
  assert.equal(unwrap(await host.read([ids[1]])).tasks[1].letters[0].readAt,null)
  log('隔离对照 · 项目存储和日志摘要、项目修订及队列在读取前后不变。观测到的 Skylore 调用均有 --no-start，操作集合 '+[...new Set(calls)].sort().join(' / ')+'。无订阅或写操作')
  log('范围 · 未使用个人 Codex 配置或真实项目，未验证桌面内渲染、常驻刷新、会话跳转或完整双端自主性对照。')
  writeFileSync(join(out,'verification.txt'),entries.join('\n')+'\n')
} finally {
  try {await ui?.close()} finally {
    try {await host?.close()} finally {
      for (const client of clients) client.clean()
      await f.close()
    }
  }
}
