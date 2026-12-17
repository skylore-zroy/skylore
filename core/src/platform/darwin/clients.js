'use strict'
const fs=require('node:fs'),os=require('node:os'),path=require('node:path')
const {spawn}=require('node:child_process')

// A detached leader may exit while descendants still own its stdio pipes.
// Only our own, still-open group handles can outlive the leader for signalling.
const groups=new WeakMap()
function activeGroup(child){
  return groups.has(child)&&groups.get(child)===child.pid
}

function executable(file){
  try{
    if(!path.isAbsolute(file))return false
    fs.accessSync(file,fs.constants.X_OK)
    return fs.statSync(file).isFile()
  }catch{return false}
}
function findCLI(name){
  const home=os.homedir()
  const folders=[...(process.env.PATH||'').split(path.delimiter),path.join(home,'.local/bin'),
    '/opt/homebrew/bin','/usr/local/bin','/usr/bin',path.join(home,'.bun/bin'),path.join(home,'.npm-global/bin')]
  if(name==='dsh'){
    for(const dir of ['/Applications',path.join(home,'Applications')])
      folders.push(path.join(dir,'DeepSeek Harness.app/Contents/Resources/runtime/cli/bin'))
  }
  if(name==='codex')folders.push(path.join(home,'.local/share/codex/bin'))
  if(name==='kimi')folders.push(path.join(home,'.kimi/bin'))
  for(const dir of folders){
    if(!path.isAbsolute(dir))continue
    const file=path.join(dir,name)
    if(executable(file))return file
  }
  return ''
}
function spawnClient(exe,args,{group,...options}){
  const env={...options.env}
  env.PATH=[path.dirname(exe),env.PATH,'/opt/homebrew/bin','/usr/local/bin'].filter(Boolean).join(path.delimiter)
  const detached=group??options.detached
  const child=spawn(exe,args,{...options,env,detached,shell:false})
  if(detached&&child.pid>1){
    groups.set(child,child.pid)
    child.once('close',()=>groups.delete(child))
  }
  return child
}
module.exports={executable,findCLI,spawnClient,activeGroup}
