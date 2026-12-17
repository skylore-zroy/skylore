'use strict'
// A complete, checksummed line is one synchronous transaction. The checkpoint
// selects a journal generation. Neither a tail fragment nor an older generation
// may be used as a new base for a write.
const fs=require('node:fs')
const {createHash}=require('node:crypto')
const {assert}=require('./core')
const hash=s=>createHash('sha256').update(s).digest('hex')
const object=x=>x!==null&&typeof x==='object'
function copy(x){
  if(!object(x))return x
  if(Array.isArray(x))return x.map(copy)
  const result={...x}
  for(const k of Object.keys(result))if(object(x[k]))result[k]=copy(x[k])
  return result
}
function diff(before,after,path=[],changes=[]){
  if(before===after)return changes
  if(typeof before==='string'&&before.length>=256&&typeof after==='string'&&after.startsWith(before)){
    changes.push([path,after.slice(before.length),'append'])
  }else if(!object(before)||!object(after)||Array.isArray(before)!==Array.isArray(after)){
    changes.push(after===undefined?[path]:[path,after])
  }else if(Array.isArray(after)){
    for(let i=0;i<after.length;i++)if(before[i]!==after[i])diff(before[i],after[i],path.concat(i),changes)
    if(before.length>after.length)changes.push([path.concat('length'),after.length])
  }else{
    for(const k of Object.keys(before))if(!Object.hasOwn(after,k))changes.push([path.concat(k)])
    for(const k of Object.keys(after))if(!Object.hasOwn(before,k)||before[k]!==after[k])
      diff(Object.hasOwn(before,k)?before[k]:undefined,after[k],path.concat(k),changes)
  }
  return changes
}
function apply(db,revision,changes){
  assert(revision===db.revision+1,'事务修订不连续，暂停写入')
  for(const entry of changes){
    const [path,value]=entry
    let target=db
    for(const key of path.slice(0,-1)){
      assert(Object.hasOwn(target,key),'事务路径无效')
      target=target[key]
    }
    const key=path.at(-1)
    if(entry[2]==='append'){
      assert(typeof target[key]==='string'&&typeof value==='string','追加正文无效')
      target[key]+=value
    }else if(entry.length===1)delete target[key]
    else if(key==='__proto__')Object.defineProperty(target,key,{value,writable:true,enumerable:true,configurable:true})
    else target[key]=value
  }
  db.revision=revision
}
function read(file,epoch,db){
  const bytes=fs.readFileSync(file)
  const end=bytes.lastIndexOf(10)+1
  const lines=bytes.toString('utf8',0,end).split('\n')
  assert(lines.shift()===epoch,'事务日志与检查点不匹配')
  lines.pop()
  for(const line of lines){
    const body=line.slice(65)
    assert(line[64]===' '&&hash(body)===line.slice(0,64),'事务校验失败，已暂停')
    const [revision,changes]=JSON.parse(body)
    if(revision>db.revision)apply(db,revision,changes)
  }
  return end
}
function append(file,end,revision,changes){
  const body=JSON.stringify([revision,changes])
  const frame=Buffer.from(hash(body)+' '+body+'\n')
  const fd=fs.openSync(file,'r+')
  try{
    if(fs.fstatSync(fd).size!==end)fs.ftruncateSync(fd,end)
    for(let pos=0;pos<frame.length;){
      const n=fs.writeSync(fd,frame,pos,frame.length-pos,end+pos)
      assert(n>0,'事务日志写入失败')
      pos+=n
    }
    try{fs.fsyncSync(fd)}catch(e){
      fs.ftruncateSync(fd,end)
      fs.fsyncSync(fd)
      throw e
    }
  }finally{fs.closeSync(fd)}
  return {end:end+frame.length,changes:JSON.parse(body)[1]}
}
module.exports={copy,diff,apply,read,append}
