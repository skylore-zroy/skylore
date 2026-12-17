'use strict'
// Cross-platform file identity test for OS-06. Uses real hard links and a
// directory link (NTFS junction on win32, symlink on POSIX), Chinese/space
// names and reloaded Supervisor state. No Windows-only privilege is required.
const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {randomUUID}=require('node:crypto')
const platform=require('../../../../src/platform/index.js')
const {resources,scope}=require('../../../../src/v2/resources')
const {Supervisor}=require('../../../../src/l0/supervisor')
const {timeout}=require('./support.cjs')
const windows=process.platform==='win32'

function linkDir(target,link){
  fs.symlinkSync(target,link,windows?'junction':'dir')
  assert.equal(fs.lstatSync(link).isSymbolicLink(),true)
}
function removeLink(link){
  try{
    const st=fs.lstatSync(link)
    if(!st.isSymbolicLink())return
    try{fs.rmdirSync(link)}catch{try{fs.unlinkSync(link)}catch{}}
  }catch{}
}

test('file alias conflicts exclude hard links, directory links and case aliases across project roots after index reload',{timeout},t=>{
  const base=windows?os.tmpdir():'/private/tmp'
  const dir=fs.realpathSync.native(fs.mkdtempSync(path.join(base,'skylore-os06w-files-')))
  const home=platform.privateDir(path.join(dir,'独立 后台'),true)
  const roots=['中文 项目 甲','中文 项目 乙'].map(name=>{
    const root=path.join(dir,name)
    fs.mkdirSync(root,{mode:0o700})
    return fs.realpathSync.native(root)
  })
  const alias=path.join(roots[1],'目录 别名')
  t.after(()=>{
    removeLink(alias)
    try{fs.rmSync(dir,{recursive:true,force:true})}catch{}
  })
  const target=path.join(roots[0],'Report 结果.txt')
  fs.writeFileSync(target,'不改变内容',{mode:0o600})
  fs.linkSync(target,path.join(roots[1],'硬链接 结果.txt'))
  linkDir(roots[0],alias)

  const start=()=>new Supervisor({home,instanceId:randomUUID(),fixture:true})
  let supervisor=start()
  const owners=roots.map(root=>({projectId:randomUUID(),root}))
  function reserve(i,file){
    const p=owners[i],m={id:randomUUID()}
    const keys=resources(p,m,null,{resources:scope({writes:[file]})})
    let response
    supervisor.send=(_,value)=>{response=value}
    supervisor.reserve(p,{}, {id:randomUUID(),keys})
    return response.ok
  }
  assert.equal(reserve(0,'Report 结果.txt'),true)
  supervisor=start()
  assert.ok(supervisor.index.locks.some(lock=>lock.projectId===owners[0].projectId))
  assert.equal(reserve(1,'硬链接 结果.txt'),false)
  assert.equal(reserve(1,'目录 别名/Report 结果.txt'),false)
  assert.equal(reserve(1,'目录 别名'),false)
  assert.equal(reserve(1,'目录 别名/report 结果.TXT'),false)
  assert.equal(reserve(1,'report 结果.TXT'),true)
  assert.equal(reserve(1,'独立 结果.txt'),true)
  supervisor.release(owners[1],()=>true)
  assert.equal(reserve(1,'硬链接 结果.txt'),false)
  assert.equal(reserve(1,'独立 结果.txt'),true)
  supervisor.release(owners[1],()=>true)
  supervisor.release(owners[0],()=>true)
  assert.equal(reserve(1,'硬链接 结果.txt'),true)
  supervisor.release(owners[1],()=>true)
  assert.equal(reserve(1,'目录 别名/Report 结果.txt'),true)
  assert.equal(fs.readFileSync(target,'utf8'),'不改变内容')
  t.diagnostic('hard link, directory link, case alias and independent reservation checked after index reload')
})
