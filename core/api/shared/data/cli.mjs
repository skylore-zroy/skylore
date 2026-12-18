// Host-side only. Never install this module in the browser or expose a generic RPC.
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { id } from './project.mjs'

const execute = promisify(execFile)
const entry = fileURLToPath(new URL('../../../l0/cli.mjs', import.meta.url))
const identities = ['SKYLORE_CONVERSATION_ID', 'CLAUDE_CODE_SESSION_ID', 'CODEX_THREAD_ID']
const failure = code => Object.assign(new Error(code), { code })

function key(value) {
  if (!id(value)) throw failure('INVALID_ID')
  return value
}

export function createCliGateway({ cliPath = entry, nodePath = process.execPath, home,
  fixture = false, env = process.env } = {}) {
  if (!isAbsolute(cliPath) || !isAbsolute(nodePath) || (fixture && !home) ||
      (home !== undefined && !isAbsolute(home))) throw failure('INVALID_PATH')
  const flags = [cliPath, '--no-start', ...(fixture ? ['--fixture'] : []), ...(home ? ['--home', home] : [])]
  const childEnv = {}
  if (!fixture) {
    childEnv.SKYLORE_BOARD_ACTIVITY = '1'
    childEnv.SKYLORE_BOARD_CHAT = '1'
  }
  for (const name of ['PATH', 'HOME', 'TMPDIR', 'SKYLORE_HOME']) {
    if (env[name]) childEnv[name] = env[name]
  }
  const identity = identities.find(name => env[name])
  const mineEnv = identity ? { ...childEnv, [identity]: env[identity] } : null

  async function run(args, { signal } = {}, timeout = 9000, environment = childEnv) {
    signal?.throwIfAborted()
    let stdout
    try {
      ;({ stdout } = await execute(nodePath, [...flags, ...args], {
        env: environment, signal, timeout, maxBuffer: 2 ** 21, windowsHide: true
      }))
    } catch (error) {
      signal?.throwIfAborted()
      if (!error.stdout || error.killed) throw failure('READ_UNAVAILABLE')
      stdout = error.stdout
    }
    let response
    try { response = JSON.parse(stdout) } catch { throw failure('INVALID_RESPONSE') }
    if (response?.ok !== true) {
      const code = response?.error
      throw failure(typeof code === 'string' && /^[A-Z_]{2,48}$/.test(code) ? code : 'READ_UNAVAILABLE')
    }
    return response.data
  }

  return Object.freeze({
    async resolveProject(directory, options) {
      if (!isAbsolute(directory)) throw failure('INVALID_PATH')
      const row = await run(['here', directory], options)
      return ['ready', 'needs_reconcile'].includes(row?.state) ? id(row.projectId) : null
    },
    statusRead: options => run(['rpc', 'status.read', '{}'], options),
    subscribe(cursor, options) {
      if (!Number.isSafeInteger(cursor?.seq) || cursor.seq < 0) throw failure('INVALID_CURSOR')
      const params = { cursor: { instanceId: key(cursor.instanceId), seq: cursor.seq } }
      return run(['rpc', 'events.subscribe', JSON.stringify(params)], options, 23000)
    },
    progressRead(projectId, taskId, options) {
      const commandId = randomUUID()
      const envelope = {
        v: 2, type: 'command', op: 'progress.read', commandId, projectId: key(projectId),
        viewId: key(options?.viewId), payload: taskId === undefined ? {} : { taskId: key(taskId) }
      }
      return run(['--id', commandId, 'rpc', 'task.command', JSON.stringify(envelope), projectId], options)
    },
    taskRead(projectId, taskId, options) {
      return run(['rpc', 'task.read', JSON.stringify({ taskId: key(taskId) }), key(projectId)], options)
    },
    l2Read(projectId, taskId, offset, options) {
      if (!Number.isSafeInteger(offset) || offset < 0) throw failure('INVALID_OFFSET')
      return run(['rpc', 'l2.read', JSON.stringify({ taskId: key(taskId), offset }), key(projectId)], options)
    },
    l2Mine(projectId, options) {
      return mineEnv ? run(['mine', key(projectId)], options, 9000, mineEnv) : { tasks: [] }
    }
  })
}
