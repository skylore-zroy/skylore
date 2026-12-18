// Explicit headed smoke test. Report only our own launcher's temporary directory names over IPC.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'

if (process.argv[2]==='--child' && process.send) {
  const temp=fs.mkdtempSync
  fs.mkdtempSync=(base,...args)=>{
    const name=temp(base,...args)
    if (base==='/private/tmp/sky06-') process.send({name})
    return name
  }
  syncBuiltinESMExports()
  process.argv.splice(2,1,'--fixture')
  await import('../run.mjs')
} else {
  const {root,dist}=await import('../host.mjs')
  const sha=createHash('sha256').update(fs.readFileSync(join(dist,'skylore-board-codex.zip'))).digest('hex')
  const entries=['API-06 · 图形退出测试 · ZIP SHA256 '+sha]
  for (const signal of ['SIGINT','SIGTERM']) {
    const child=fork(new URL(import.meta.url),['--child'],{silent:true,detached:true})
    const end=once(child,'exit')
    const created=[]
    child.on('message',m=>{if(m.name) created.push(m.name)})
    let ready=false, errors=false
    child.stderr.on('data',()=>{errors=true})
    child.stdout.on('data',buf=>{
      if (!ready && String(buf).includes('已连接临时')) {
        ready=true
        setTimeout(()=>{
          if(child.exitCode!==null || child.signalCode!==null) return
          if (signal==='SIGINT') process.kill(-child.pid,signal)
          else child.kill(signal)
        },1800)
      }
    })
    const timer=setTimeout(()=>child.kill('SIGTERM'),40000)
    const [code]=await end
    clearTimeout(timer)
    await wait(300)
    assert.ok(ready)
    assert.equal(code,0)
    assert.equal(errors,false)
    assert.equal(created.length,2)
    assert.ok(created.every(path=>!fs.existsSync(path)))
    entries.push(signal+' · 独立图形入口已启动。退出码 0，临时 Codex 和测试项目目录均已清理。')
  }
  fs.writeFileSync(join(root,'evidence/exit.txt'),entries.join('\n')+'\n')
  console.log(entries.join('\n'))
}
