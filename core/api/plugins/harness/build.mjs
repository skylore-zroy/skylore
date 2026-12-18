import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { boardSource } from '../../shared/board/index.mjs'

export const root = fileURLToPath(new URL('.',import.meta.url))
export const dist = fileURLToPath(new URL('../../dist/harness/',import.meta.url))
export const dataFiles = ['cli.mjs','index.mjs','snapshot.mjs','project.mjs']
const source = name => readFileSync(join(root,'bundle',name),'utf8')
const hash = data => createHash('sha256').update(data).digest('hex')

// Fixed names, modes, UID/GID and timestamp. No developer paths, caches or test fixtures.
function tarEntry(name,data) {
  const h = Buffer.alloc(512)
  function octal(pos,len,value) {h.write(value.toString(8).padStart(len-1,'0'),pos,len-1,'ascii')}
  h.write('package/'+name)
  octal(100,8,0o644); octal(108,8,0); octal(116,8,0)
  octal(124,12,data.length); octal(136,12,0)
  h.fill(32,148,156); h.write('0',156); h.write('ustar\0'+'00',257)
  octal(148,7,h.reduce((a,b) => a+b,0))
  return [h,data,Buffer.alloc((512-data.length%512)%512)]
}
export function build(out=dist) {
  const dir = join(out,'skylore-task-board')
  const files = new Map()
  for (const name of ['package.json','index.js','bridge.mjs','launch.mjs','locale/en.json','locale/zh.json',
    'icon.svg','cordis.patch.yml','README.md']) files.set(name,Buffer.from(source(name)))
  const labels = Object.fromEntries(['zh','en'].map(lang => [lang,JSON.parse(source('locale/'+lang+'.json'))]))
  const client = source('client.js').replace('/* LABELS */ {}',() => JSON.stringify(labels))
    .replace('/* BOARD */ null',() => boardSource())
  files.set('client.js',Buffer.from(client))
  for (const name of dataFiles) files.set('data/'+name,readFileSync(join(root,'../../shared/data',name)))
  const tar = [], sums = []
  for (const name of [...files.keys()].sort()) {
    const bytes = files.get(name)
    const path = join(dir,name)
    mkdirSync(join(path,'..'),{recursive:true})
    writeFileSync(path,bytes)
    sums.push(hash(bytes)+'  skylore-task-board/'+name)
    tar.push(...tarEntry(name,bytes))
  }
  const archive = 'skylore-task-board-'+JSON.parse(source('package.json')).version+'.tgz'
  const bytes = gzipSync(Buffer.concat([...tar,Buffer.alloc(1024)]),{level:9})
  writeFileSync(join(out,archive),bytes)
  writeFileSync(join(out,'SHA256SUMS'),sums.concat(hash(bytes)+'  '+archive).join('\n')+'\n')
  return {dir,archive:join(out,archive),sha256:hash(bytes)}
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) console.log('SHA256',build().sha256)
