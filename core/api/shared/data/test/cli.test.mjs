import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

test('macOS L0 isolated CLI, worker, storage, paging and long-poll abort', { skip: process.platform !== 'darwin' }, () => {
  const dir = mkdtempSync('/private/tmp/skylore-api04-')
  try {
    const child = spawnSync(process.execPath, [fileURLToPath(new URL('../fixtures/verify.mjs', import.meta.url))], {
      cwd: dir, stdio: 'inherit', timeout: 105000,
      env: { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, CODEX_HOME: join(dir,'codex'),
        DSH_HOME: join(dir,'dsh'), SKYLORE_HOME: join(dir,'runtime') }
    })
    if (child.error) throw child.error
    assert.equal(child.status, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
