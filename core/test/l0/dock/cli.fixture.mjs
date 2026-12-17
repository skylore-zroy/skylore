import assert from 'node:assert/strict'
import fs from 'node:fs'
assert.equal(fs.realpathSync.native(process.env.SKYLORE_HOME), fs.realpathSync.native(process.env.EXPECTED))
const [, , mode, flag, command, op, json, scope] = process.argv
assert.deepEqual([mode, flag, command], ['--fixture', '--no-start', 'rpc'])
const payload = JSON.parse(json)
const current = fs.existsSync('committed') ? 'S2' : 'S1'
const info = { memberId: 'M', currentSessionId: current, routeRev: 'f'.repeat(64), bindingRev: 'r1' }
const project = { projectId: 'P', name: '示例', root: '/fixture', workerEpoch: 1, state: 'ready',
  stale: false, asOf: 1, members: [{ id: 'M', name: '成员', provider: 'one' }], queued: 2, pendingDecision: 1,
  paused: 1, attempts: [{ taskId: 'T', stepId: 'W', attemptId: 'A', memberId: 'M', sessionId: 'S1',
    state: 'sent', lastProgressAt: 24 }], approvals: [{ challengeId: 'C', op: 'tool', summary: '核对操作' }] }
function respond() {
  if (op.startsWith('sessions.')) {
    assert.equal(scope, 'P')
    assert.equal(payload.memberId, 'M')
  }
  switch (op) {
    case 'status.read':
      assert.deepEqual(payload, {})
      return { state: 'ready', stale: false, asOf: 1, cursor: {instanceId:'id', seq:1}, projects: [project] }
    case 'project.open':
      assert.equal(payload.name, '文件夹 "A" $(exit 1)')
      return project
    case 'sessions.list':
      return { ...info, sessionIds:['S1','S2','S3'], previousSessionId:'S3',
        sessions:[{sessionId:'S1',providerId:'one',model:'M1',throughTurnId:'turn'}],
        references:[{ entryId:'id1', revision:42, title:'第一条' },{entryId:'id2',revision:43,title:'第二条'}],
        providers:[{providerId:'one',name:'一',models:['M1'],canInherit:true,customModel:false},
          {providerId:'two',name:'二',models:['M2'],canInherit:false,customModel:false}] }
    case 'sessions.preview':
      assert.deepEqual(payload.choice, {action:'select',sessionId:'S2'})
      assert.equal(payload.expectedRouteRev, info.routeRev)
      assert.equal(payload.bindingRev, info.bindingRev)
      fs.writeFileSync('preview', json)
      return {...info, previewHash:'a'.repeat(64), pinnedAttempts:project.attempts, warnings:['ATTEMPTS_PINNED']}
    case 'sessions.commit':
      assert.deepEqual(payload, {...JSON.parse(fs.readFileSync('preview')),previewHash:'a'.repeat(64)})
      fs.writeFileSync('committed','ok',{flag:'wx'})
      return {memberId:'M', sessionId:'S2',priorSessionId:'S1'}
    case 'runtime.quit':
      assert.deepEqual(payload, {source:'dock'})
      fs.appendFileSync('quit', '1')
      if (process.env.MODE === 'lost') process.exit(1)
      return {operationId:'o',quitGeneration:1}
    default: throw new Error('unexpected op')
  }
}
console.log(JSON.stringify({ok:true,data:respond()}))
