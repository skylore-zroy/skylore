'use strict'
// Controlled local ACP stand-in for OS-06 controller-death verification. It
// ignores SIGTERM and stays alive long enough that only a real process-tree
// termination can remove it during the assertion window.
const fs=require('node:fs'),path=require('node:path')
process.on('SIGTERM',()=>{})
process.stdin.resume()
fs.writeFileSync(path.join(process.env.SKYLORE_HOME,'child.pid'),String(process.pid),{mode:0o600})
setTimeout(()=>process.exit(1),60000)
