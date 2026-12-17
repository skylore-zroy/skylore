'use strict'
const fs=require('node:fs'),path=require('node:path')
const {need,str}=require('./common')
const {isCLI}=require('../connect')
const core=require('../core')
function scope(job){
  if(!Object.hasOwn(job,'writes')&&!Object.hasOwn(job,'environments'))return
  const list=(v,parse)=>{
    need(Array.isArray(v)&&v.length<=80,'INVALID_SCOPE')
    return [...new Set(v.map(x=>parse(str(x,512).trim())))]
  }
  const writes=list(job.writes??['.'],x=>{
    need(!path.isAbsolute(x)&&!x.split(/[\\/]/).includes('..')&&!/[*?\[\]\\:]/.test(x),'INVALID_SCOPE')
    return path.normalize(x)
  })
  const environments=list(job.environments??[],x=>x.normalize('NFKC').toLowerCase())
  return {writes,environments}
}
// Use the same comparison for declared names and physical destinations,
// including a not-yet-created file in a project without a working directory.
const file=x=>'file:'+(process.platform==='linux'?x:x.normalize('NFC').toLowerCase())
// Keep both the declared name and its physical destination. An unresolved
// symlink may still name the exact file another worker is about to create.
function fileKeys(root,name){
  const absolute=path.resolve(root,name)
  let parent=absolute,hops=0
  const rest=[]
  for(;;){
    // For a live path use the OS-resolved target, especially when a
    // relative symlink traverses another link before a ".." component.
    const info=fs.statSync(parent,{bigint:true,throwIfNoEntry:false})
    if(info){
      const physical=path.join(fs.realpathSync.native(parent),...rest)
      return [file(absolute),file(physical),...(!rest.length?['inode:'+info.dev+'/'+info.ino]:[])]
    }
    const entry=fs.lstatSync(parent,{throwIfNoEntry:false})
    if(!entry){
      need(parent!==path.dirname(parent),'INVALID_SCOPE')
      rest.unshift(path.basename(parent));parent=path.dirname(parent)
    }else if(entry.isSymbolicLink()){
      need(++hops<=40,'INVALID_SCOPE')
      // Relative links are anchored at the physical parent, not the calling cwd.
      parent=path.resolve(fs.realpathSync(path.dirname(parent)),fs.readlinkSync(parent))
    }else need(false,'INVALID_SCOPE')
  }
}
function resources(p,m,profile,s={}){
  const room=core.boundRoom(p,m)
  const keys=['member:'+m.id,'binding:'+(room?.id||m.id)]
  if(room?.codexThread?.id)keys.push('thread:'+room.codexThread.id)
  const cli=!profile||isCLI(profile)
  if(s.resources){
    for(const env of s.resources.environments)keys.push('environment:'+env)
    for(const name of s.resources.writes){
      if(!p.root)keys.push(file(path.resolve('project',p.id,name)))
      else try{keys.push(...fileKeys(p.root,name))}catch{keys.push('workspace:unconfined')}
    }
  }else if(cli){
    // Pure coordination has no file output. Undeclared implementation,
    // integration and generic CLI commands stay exclusive for safety.
    if(profile?.kind!=='codex'||s.kind==='work'&&s.mode!=='proposal'||['delivery','review'].includes(s.kind)){
      if(profile?.kind==='codex'&&p.root){
        try{keys.push(...fileKeys(p.root,'.'))}catch{keys.push('workspace:unconfined')}
      }else keys.push('workspace:unconfined')
    }
  }
  return [...new Set(keys)]
}
const write=k=>/^(?:workspace|file|inode|environment):/.test(k)
function overlaps(k,j){
  if(k===j)return true
  if(!write(k)||!write(j))return false
  if(k==='workspace:unconfined'||j==='workspace:unconfined')return true
  if(!k.startsWith('file:')||!j.startsWith('file:'))return false
  const a=k.slice(5),b=j.slice(5)
  const inside=(x,y)=>{const rel=path.relative(x,y);return !rel||!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel)}
  return inside(a,b)||inside(b,a)
}
module.exports={resources,scope,overlaps,write}
