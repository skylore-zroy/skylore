'use strict'
// No sockets, external services, editor API, providers or project data.
const fs = require('node:fs')
const assert = require('node:assert/strict')
assert.equal(fs.realpathSync.native(process.env.SKYLORE_HOME), fs.realpathSync.native(process.env.EXPECTED))
assert.deepEqual(process.argv.slice(2), ['--dock', '--fixture'])
if (process.env.MODE === 'duplicate') process.exit(0)

setTimeout(() => process.stdout.write('READY\n'), 80)
process.stdin.on('end', () => {
  const expected = process.env.MODE === 'lost'
  fs.writeFileSync('ended', 'eof')
  process.exit(expected ? 0 : 3)
})
process.stdin.resume()
const poll = setInterval(() => {
  if (!fs.existsSync('quit') || process.env.MODE === 'lost') return
  clearInterval(poll)
  // A receipt precedes actual release. The UI must wait for this marker.
  setTimeout(() => {
    fs.writeFileSync('ended', 'released')
    process.exit(0)
  }, 80)
}, 10)
