import {spawn} from 'node:child_process'
import {existsSync,mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {homedir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {once} from 'node:events'
import assert from 'node:assert/strict'

assert.equal(process.platform,'darwin','The current L0 fixture requires macOS')
const check = process.argv[2] === '--test'
const dir = mkdtempSync('/private/tmp/skylore-api07-')
try {
  const local = join(homedir(),'Applications/ChatGPT.app/Contents/Resources/cua_node/lib/node_modules/playwright-core')
  const env = {PATH:process.env.PATH,HOME:dir,TMPDIR:dir,SKYLORE_HOME:join(dir,'runtime'),
    CODEX_HOME:join(dir,'codex'),DSH_HOME:join(dir,'dsh'),DSH_BIN:process.env.DSH_BIN,
    CHROME_BIN:process.env.CHROME_BIN,PLAYWRIGHT_CORE:process.env.PLAYWRIGHT_CORE || (existsSync(local) ? local : undefined)}
  const child = spawn(process.execPath,[fileURLToPath(new URL('./test/sandbox.mjs',import.meta.url)),check?'test':'demo'],
    {env,cwd:dir,stdio:'inherit'})
  const done = once(child,'exit')
  const stop = () => child.kill('SIGTERM')
  process.once('SIGINT',stop)
  process.once('SIGTERM',stop)
  const timer = check ? setTimeout(stop,100000) : null
  try {process.exitCode = (await done)[0] ?? 1}
  finally {clearTimeout(timer)}
} finally {
  rmSync(dir,{recursive:true,force:true})
}
