import assert from 'node:assert/strict'
import test from 'node:test'
import { spawn, execFileSync } from 'node:child_process'
import { join,resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { readFileSync } from 'node:fs'
import { isolated,stop,root,dist } from '../host.mjs'
import { build } from '../build.mjs'
import { boardSource } from '../../../shared/board/index.mjs'
const plugin=join(dist,'marketplace/plugins/skylore-board')
const read=f=>readFileSync(f,'utf8')
const archive='skylore-board-codex.zip'

test('解包和复建逐字节一致，仅打包入口、共用模块、启动器及说明',t=>{
  const run=isolated()
  t.after(run.clean)
  const target=run.folder('build'),unpacked=run.folder('unpacked')
  const {sum,entries}=build(target)
  assert.equal(read(join(dist,'SHA256SUMS')).trim(),sum+'  '+archive)
  assert.ok(readFileSync(join(target,archive)).equals(readFileSync(join(dist,archive))))
  const files=execFileSync('/usr/bin/unzip',['-Z1',join(dist,archive)],{encoding:'utf8'}).trim().split('\n')
  assert.equal(files.length,entries)
  assert.ok(files.every(f=>/^(marketplace\/|host.mjs$|run.mjs$|LOCAL.md$|browser.mjs$)/.test(f)&&!f.includes('..')))
  execFileSync('/usr/bin/unzip',['-q',join(dist,archive),'-d',unpacked])
  for (const file of files) {
    assert.ok(readFileSync(join(unpacked,file)).equals(readFileSync(join(dist,file))))
    assert.doesNotMatch(read(join(unpacked,file)),/\/Users\/|\/private\/tmp\/sky06-\w{6}|\.skylore\/team-v2|skylore-board-samples/)
  }
  for (const f of ['cli','project','snapshot','index']) {
    assert.equal(read(join(plugin,'data',f+'.mjs')),read(resolve(root,'../../shared/data',f+'.mjs')))
  }
  const html=read(join(plugin,'widget.html'))
  assert.ok(html.includes(boardSource().replace(' autofocus>', '>')))
  assert.doesNotMatch(html,/\sautofocus[\s=>]/)
  assert.doesNotMatch(html,/\bfetch\(|XMLHttpRequest|ui\/message|ui\/update-model-context|skylore-team|https?:\/\/(?!www.w3.org)/)
  assert.doesNotMatch(read(join(plugin,'server.mjs')),/\.watch\(|setInterval\(|\.subscribe\(|turn\/start/)
  assert.equal(JSON.parse(read(join(plugin,'plugin.json'))).name,'skylore-board')
  assert.deepEqual(Object.keys(JSON.parse(read(join(plugin,'mcp.json'))).mcpServers),['skylore_board_local'])
})

test('stdio 白名单、非法参数、无绑定、无会话信息、不可订阅和不可写',async t=>{
  const run=isolated(), child=spawn(process.execPath,[join(plugin,'server.mjs')],{cwd:run.base,env:run.env})
  t.after(async()=>{await stop(child);run.clean()})
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]()
  let n=0
  async function rpc(method,params) {
    child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++n,method,params})+'\n')
    const result=JSON.parse((await lines.next()).value)
    assert.equal(result.id,n)
    return result
  }
  const init=await rpc('initialize',{protocolVersion:'2025-11-25'})
  assert.deepEqual(init.result.capabilities,{tools:{},resources:{}})
  const [tool]=(await rpc('tools/list')).result.tools
  assert.equal(tool.name,'skylore_board')
  assert.equal(tool.annotations.readOnlyHint,true)
  assert.equal(tool.annotations.destructiveHint,false)
  assert.deepEqual(Object.keys(tool.inputSchema.properties),['taskIds'])
  for (const args of [null,[],{projectId:'p'},{directory:'/tmp'},{cliPath:'x'},{op:'open'},{taskIds:null},
    {taskIds:['x','y','z']},{taskIds:['x','x']},{taskIds:['../other']},{taskIds:['x\n']},{taskIds:[null]}]) {
    assert.equal((await rpc('tools/call',{name:tool.name,arguments:args})).error.code,-32602)
  }
  const unknown=await rpc('tools/call',{name:tool.name,arguments:{},_meta:{threadId:'other'}})
  assert.equal(unknown.result.structuredContent.status,'scope')
  assert.ok(!unknown.result._meta)
  assert.equal((await rpc('tools/call',{name:'open',arguments:{}})).error.code,-32602)
  for (const method of ['resources/subscribe','task.command','approval','l2.send','quit','open','turn/start']) {
    assert.equal((await rpc(method,{})).error.code,-32601)
  }
  assert.equal((await rpc('resources/read',{uri:'file:///tmp/other'})).error.code,-32002)
  assert.ok((await rpc('resources/read',{uri:tool._meta.ui.resourceUri})).result.contents[0].text.includes('ui/resource-teardown'))
})
