import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { once } from 'node:events'

export function isolate(name) {
  const dir = mkdtempSync(join(tmpdir(), 'api01-' + name + '-'))
  const env = {
    HOME: dir, TMPDIR: dir, PATH: process.env.PATH, LANG: 'en_US.UTF-8',
    CODEX_HOME: join(dir, 'codex-home'), DSH_HOME: join(dir, 'dsh-home'),
    XDG_CACHE_HOME: join(dir, 'cache'), XDG_CONFIG_HOME: join(dir, 'config'),
  }
  mkdirSync(env.CODEX_HOME)
  const cwd = join(dir, 'workspace')
  mkdirSync(cwd)
  return { dir, options: { env, cwd }, clean: () => rmSync(dir, { recursive: true, force: true }) }
}

export async function stop(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
  const exited = once(child, 'exit')
  child.kill('SIGTERM')
  const timeout = setTimeout(() => child.kill('SIGKILL'), 4000)
  try { await exited } finally { clearTimeout(timeout) }
}
