'use strict'
// Controlled local process. Ignore TERM and EOF so drain must wait for
// the transport's owned process group to exit. The deadline bounds failures.
const fs=require('node:fs'),path=require('node:path')
process.on('SIGTERM',()=>{})
process.stdin.resume()
fs.writeFileSync(path.join(process.env.SKYLORE_HOME,'child.pid'),String(process.pid),{mode:0o600})
setTimeout(()=>process.exit(1),12000)
