import { join, resolve, isAbsolute } from 'node:path'
import { homedir } from 'node:os'
import { existsSync } from 'node:fs'
import { once } from 'node:events'
import { launch,isolated,root } from './host.mjs'
import { show } from './browser.mjs'

const args=process.argv.slice(2)
const text=args.at(-1)==='--text'
if (text) args.pop()
const usage='用法：node run.mjs --workspace DIR [--text] | --fixture-workspace DIR RUNTIME [--text] | --fixture [--text]（源码目录）'
const run=isolated()
let demo, host, ui, stopping=false
let quit
const done=new Promise(resolve=>{quit=resolve})
const signal=()=>{stopping=true;quit()}
process.once('SIGINT',signal)
process.once('SIGTERM',signal)
process.once('SIGHUP',signal)
try {
  let workspace,config
  if (args.length===1 && args[0]==='--fixture' && existsSync(join(root,'test/fixture.mjs'))) {
    const {fixture}=await import('./test/fixture.mjs')
    demo=await fixture()
    ;({workspace,config}=demo)
  } else if ((args[0]==='--workspace' && args.length===2) || (args[0]==='--fixture-workspace' && args.length===3)) {
    if (!args.slice(1).every(v=>isAbsolute(v))) throw Error(usage)
    workspace=resolve(args[1])
    const cliPath=process.env.SKYLORE_CLI || join(homedir(),'.local/bin/skylore-team')
    if (!isAbsolute(cliPath) || !existsSync(cliPath)) throw Error('未找到 Skylore CLI，请将 SKYLORE_CLI 指向 l0/cli.mjs。')
    config={cliPath,fixture:args[0]==='--fixture-workspace',runtime:args[2] || process.env.SKYLORE_HOME || join(homedir(),'.skylore/l2-development')}
  } else throw Error(usage)
  if (!stopping) host=await launch(run,workspace,config)
  if (!stopping && text) {
    const result=await host.read()
    console.log(result.content[0].text)
    if (result.isError) process.exitCode=1
  } else if (!stopping) {
    ui=await show(host,run.env,{fixture:config.fixture})
    console.log('已连接临时 Codex app-server。关闭独立浏览器或按 Ctrl+C 退出。')
    if (!stopping && !ui.page.isClosed()) await Promise.race([done,once(ui.page,'close')])
  }
} catch (e) {
  if (!stopping) {
    const message=e.message===usage || e.message.startsWith('未找到 Skylore') || e.message.startsWith('需要 playwright')
      ? e.message : '本地接入失败。请检查绝对路径、Node、Codex、浏览器和安装包，或使用 --text。'
    console.error(message)
    process.exitCode=1
  }
} finally {
  try {await ui?.close()} finally {
    try {await host?.close()} finally {run.clean();await demo?.close()}
  }
}
