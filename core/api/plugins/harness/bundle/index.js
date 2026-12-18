import { createBridge } from './bridge.mjs'
import { createCliGateway } from './data/index.mjs'
import { isAbsolute } from 'node:path'

export const name = 'skylore-task-board'
export const inject = ['connection','workspaceRegistry']

export function apply(ctx) {
  const env = process.env
  const explicit = env.SKYLORE_BOARD_DIRS
  const locations = () => {
    if (explicit !== undefined) {
      const dirs = JSON.parse(explicit)
      if (!Array.isArray(dirs) || !dirs.every(p => typeof p === 'string' && isAbsolute(p))) return []
      return dirs.map(path => ({path}))
    }
    return ctx.workspaceRegistry.list().map(({path,title}) => ({path,title}))
  }
  // An application-level panel has no evidence of a per-conversation caller.
  const gateway = () => {
    const cliPath = env.SKYLORE_BOARD_CLI
    if (!cliPath || !env.SKYLORE_BOARD_NODE) throw new Error('NOT_CONFIGURED')
    return createCliGateway({
      cliPath, nodePath:env.SKYLORE_BOARD_NODE, home:env.SKYLORE_HOME,
      fixture:env.SKYLORE_BOARD_FIXTURE === '1',
      env:{ HOME:env.HOME, PATH:env.PATH, TMPDIR:env.TMPDIR }
    })
  }
  const bridge = createBridge({ locations, gateway, autoSelect:explicit !== undefined })
  ctx.effect(() => () => bridge.dispose(), 'skylore: release observers')
  ctx.effect(() => ctx.connection.fetch.register({
    path:'/api/skylore-board', methods:['POST'], requestBody:'buffered', fetch:bridge.fetch
  }), 'skylore: private board endpoint')
}
