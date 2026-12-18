// The public runner never accepts a project or home argument.
import { mkdtempSync, rmSync, copyFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import assert from 'node:assert/strict'

assert.equal(process.platform, 'darwin', 'Core L0 requires macOS')
const dir = mkdtempSync('/private/tmp/skylore-api02-')
try {
  const child = spawnSync(process.execPath, [fileURLToPath(new URL('./verify.cjs', import.meta.url))], {
    cwd: dir, stdio: 'inherit', timeout: 110000,
    env: { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, CODEX_HOME: join(dir, 'codex'),
      DSH_HOME: join(dir, 'dsh'), SKYLORE_HOME: join(dir, 'runtime') },
  })
  if (child.error) throw child.error
  process.exitCode = child.status ?? 1
  if (child.status === 0 && process.argv[2] === '--capture') {
    const out = mkdtempSync(fileURLToPath(new URL('./run-', import.meta.url)))
    copyFileSync(join(dir, 'reads.json'), join(out, 'reads.json'))
    console.log('Capture', join(out, 'reads.json'))
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
