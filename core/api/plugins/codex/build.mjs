import { mkdirSync, readFileSync, writeFileSync, chmodSync, utimesSync, mkdtempSync, rmSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { boardSource } from '../../shared/board/index.mjs'
import { root,dist } from './host.mjs'

const read=path=>readFileSync(resolve(root,path),'utf8')
export function build(out=dist) {
  const prefix='marketplace/plugins/skylore-board/'
  const files=new Map([['marketplace/.agents/plugins/marketplace.json',read('marketplace.json')]])
  for(const f of ['plugin.json','mcp.json']) files.set(prefix+f,read(f))
  for (const f of ['index.mjs','cli.mjs','project.mjs','snapshot.mjs']) files.set(prefix+'data/'+f,read('../../shared/data/'+f))
  files.set(prefix+'server.mjs',read('src/server.mjs'))
  // Cross-origin sandbox frames block HTML autofocus. showModal() already focuses
  // the first control (the close button), without granting same-origin access.
  const source=boardSource().replace('data-close aria-label="关闭详情" autofocus>', 'data-close aria-label="关闭详情">')
  if (/<\/script/i.test(source)) throw Error('Embedded source would end script')
  files.set(prefix+'widget.html',read('src/widget.html').replace('/* BOARD */',()=> 'const mountBoard = '+source+';'))
  for(const f of ['host.mjs','run.mjs','browser.mjs','LOCAL.md']) files.set(f,read(f))
  const time=new Date('2026-01-01T00:00:00Z')
  for (const [path,body] of files) {
    const file=join(out,path)
    mkdirSync(dirname(file),{recursive:true})
    writeFileSync(file,body)
    chmodSync(file,0o644)
    utimesSync(file,time,time)
  }
  const tmp=mkdtempSync(join(out,'.zip-'))
  const name='skylore-board-codex.zip'
  try {
    const zip=join(tmp,name)
    execFileSync('/usr/bin/zip',['-X','-q',zip,...[...files.keys()].sort()],{cwd:out,env:{TZ:'UTC'}})
    const bytes=readFileSync(zip)
    const sum=createHash('sha256').update(bytes).digest('hex')
    writeFileSync(join(out,name),bytes)
    writeFileSync(join(out,'SHA256SUMS'),sum+'  '+name+'\n')
    return {sum,bytes:bytes.length,entries:files.size}
  } finally {rmSync(tmp,{recursive:true,force:true})}
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) console.log(build())
