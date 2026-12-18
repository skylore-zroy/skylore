// Disposable Web profile. The selected Skylore runtime is read through --no-start.
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {existsSync,mkdirSync,mkdtempSync,realpathSync,rmSync,statSync,symlinkSync,writeFileSync} from 'node:fs'
import {dirname,join,resolve,isAbsolute} from 'node:path'
import {homedir,tmpdir} from 'node:os'
import {fileURLToPath,pathToFileURL} from 'node:url'

const bundle = dirname(fileURLToPath(import.meta.url))
export async function launch({cliPath,directories,home,fixture=false,dshPath=process.env.DSH_BIN}) {
  if (!isAbsolute(cliPath) || !statSync(cliPath).isFile() || !isAbsolute(home) ||
      !directories.length || !directories.every(d => isAbsolute(d) && statSync(d).isDirectory())) {
    throw Error('Expected an absolute CLI, runtime home and selected workspace directories')
  }
  const dir = mkdtempSync(join(tmpdir(),'skylore-api07-web-'))
  const mac = '/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh'
  let child, closing
  const close = () => closing ??= (async () => {
    try {
      if (child?.pid && child.exitCode === null && child.signalCode === null) {
        const exited = once(child,'exit')
        child.kill('SIGTERM')
        const timeout = setTimeout(() => child.kill('SIGKILL'),5000)
        try {await exited} finally {clearTimeout(timeout)}
      }
    } finally {rmSync(dir,{force:true,recursive:true})}
  })()
  try {
    const scope = join(dir,'node_modules/@local')
    mkdirSync(scope,{recursive:true})
    symlinkSync(bundle,join(scope,'skylore-task-board'),'dir')
    const env = {PATH:process.env.PATH,HOME:dir,TMPDIR:dir,LANG:'en_US.UTF-8',
      DSH_HOME:join(dir,'profile'),XDG_CACHE_HOME:join(dir,'cache'),XDG_CONFIG_HOME:join(dir,'config'),
      SKYLORE_HOME:home,SKYLORE_BOARD_NODE:process.execPath,SKYLORE_BOARD_CLI:cliPath,
      SKYLORE_BOARD_DIRS:JSON.stringify([...new Set(directories.map(d => realpathSync(d)))]),
      SKYLORE_BOARD_FIXTURE:fixture ? '1' : '0'}
    child = spawn(dshPath || (existsSync(mac) ? mac : 'dsh'),['web','--patch',join(bundle,'cordis.patch.yml'),
      '--host','127.0.0.1','--port','0','--no-open'],{cwd:dir,env,stdio:['ignore','pipe','pipe']})
    const url = await new Promise((resolve,reject) => {
      let buffer = ''
      const timer = setTimeout(() => reject(Error('Harness Web startup timed out')),30000)
      const read = data => {
        if (buffer === null) return
        buffer = (buffer + data).slice(-8192)
        const link = buffer.match(/http:\/\/127\.0\.0\.1:[1-9]\d*\/\?token=[\w.-]+(?=\s)/)?.[0]
        if (link) { clearTimeout(timer); buffer = null; resolve(link) }
      }
      child.stdout.on('data',read)
      child.stderr.on('data',read)
      child.once('error',() => { clearTimeout(timer); reject(Error('Cannot launch DSH_BIN')) })
      child.once('exit',() => { clearTimeout(timer); reject(Error('Harness Web exited before ready')) })
    })
    const page = join(dir,'open.html')
    // A file:// redirect is cross-site, and the Harness browser trust policy rejects it.
    // Only a user-initiated copy puts the temporary address on the clipboard.
    writeFileSync(page,'<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer">'+
      '<title>Skylore · Harness Web</title><main style="margin:10vh auto;max-width:32rem;font:16px/1.7 system-ui">'+
      '<h1>Skylore · Harness Web</h1><p>复制临时地址，粘贴到浏览器新标签页的地址栏后回车。请勿分享此地址。</p>'+
      '<input type="password" readonly aria-label="临时地址" value="'+url+'"> <button>复制启动地址</button>'+
      '<p role="status"></p></main><script>document.querySelector("button").onclick=async()=>{'+
      'const input=document.querySelector("input"),s=document.querySelector("[role=status]");'+
      'try{await navigator.clipboard.writeText(input.value);s.textContent="已复制，请在新标签页打开。"}'+
      'catch{input.type="text";input.select();s.textContent="请手动复制选中内容。"}}</script>',{mode:0o600})
    return {child,link:pathToFileURL(page).href,close}
  } catch (error) {await close(); throw error}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2)
  if (args.length < 2) throw Error('Usage: node launch.mjs PATH_TO_L0_CLI WORKSPACE [WORKSPACE ...]')
  const home = resolve(process.env.SKYLORE_HOME || join(homedir(),'.skylore/l2-development'))
  const web = await launch({cliPath:resolve(args[0]),directories:args.slice(1).map(p => resolve(p)),home})
  console.log('Harness Web · '+web.link)
  const finish = () => void web.close()
  process.once('SIGINT',finish)
  process.once('SIGTERM',finish)
  web.child.once('exit',finish)
}
