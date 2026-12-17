'use strict'
const {test} = require('node:test')
const assert = require('node:assert/strict')
const {readFileSync} = require('node:fs')
const {execFileSync} = require('node:child_process')
const {resolve} = require('node:path')
const cwd = resolve(__dirname, '../../..')
const read = file => readFileSync(resolve(cwd, file), 'utf8')
const api = 'l0/RuntimeCore/Public.swift'
const fixture = 'test/l0/contract/main.swift'

test('management v1 fixtures distinguish persistence, receipt, execution and progress', () => {
  const spec = JSON.parse(read('protocol/l0-management.v1.json'))
  assert.equal(spec.stage, 'draft')
  assert.equal(spec.protocolRev, 1)
  const {events, commandRead, statusRead, sessionChanged} = spec.examples
  assert.deepEqual(events.map(e => e.data.state), ['sent','delivered','started','progress','completed'])
  const query = commandRead.receipt.data
  assert.equal(query.committed, true)
  assert.equal(query.turnId, undefined)
  assert.equal(query.state, undefined)
  assert.deepEqual(statusRead.receipt.data.projects[0].attempts[0], events[0].data)
  for (const [i, e] of events.entries()) {
    assert.equal(e.seq, i + 1)
    assert.equal(e.data.deliveryId, query.deliveryId)
    assert.equal(e.data.turnId, i === 0 ? undefined : 'turn1')
    assert.equal(e.data.routeRev, sessionChanged.data.pinnedAttempts[0].routeRev)
    assert.notEqual(e.data.sessionId, sessionChanged.data.sessionId)
  }
})

test('Swift 6 public contract type checks and replays isolated fixtures', () => {
  const options = {cwd, encoding: 'utf8', timeout: 60000}
  execFileSync('swiftc', ['-swift-version','6','-typecheck',api,fixture], options)
  const result = execFileSync('swift', ['-swift-version','6','-'],
    {...options, input: read(api) + '\n' + read(fixture)})
  assert.match(result, /PASS management-v1 draft/)
})
