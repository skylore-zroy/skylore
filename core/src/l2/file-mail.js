'use strict'

// Files are projections of committed mail. Scanning never acknowledges mail
// or starts a turn. Only the project worker calls sync/consume after commit.
const fs=require('node:fs'),path=require('node:path')
const {id,need,digest}=require('../v2/common')
const {privateDir,checkedFile,syncDir,secret}=require('../l0/state-files')
const mirror=/^\d{8}-skylore-[a-f0-9]{64}\.md$/i
const day=at=>new Date(at).toISOString().slice(0,10)
const line=s=>String(s).replace(/\s+/gu,' ').trim()
const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true})

function root(dir,{p,b}) {
  need(p.id===b.projectId,'PROJECT_MISMATCH')
  const real=privateDir(dir)
  if(p.l0&&p.root)need(real===path.join(p.root,'.skylore','agents'),'PROJECT_MISMATCH')
  return real
}
function mailbox(dir,mid,create=false) {
  need(typeof mid==='string'&&/^[\w-][\w.-]{0,159}$/.test(mid),'UNSAFE_MEMBER_ID')
  for(const name of [mid,'mailbox']){
    dir=path.join(dir,name)
    if(!create&&!fs.lstatSync(dir,{throwIfNoEntry:false}))return
    need(privateDir(dir,create)===dir,'UNSAFE_DIRECTORY')
  }
  return dir
}
function read(file,max=80000) {
  const st=checkedFile(file,false)
  if(!st)return
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK)
  try {
    const s=fs.fstatSync(fd)
    need(s.isFile()&&s.dev===st.dev&&s.ino===st.ino&&s.nlink===1&&s.size<=max,'UNSAFE_FILE')
    return decoder.decode(fs.readFileSync(fd))
  } finally {fs.closeSync(fd)}
}
// New names must not replace a human letter. Replace an existing one only
// after checking that it still contains the exact version we processed.
function publish(file,text,prior) {
  const dir=path.dirname(file),tmp=path.join(dir,'.mail-'+id())
  const fd=fs.openSync(tmp,'wx',0o600)
  try {
    try {fs.writeFileSync(fd,text);fs.fsyncSync(fd)} finally {fs.closeSync(fd)}
    if(prior===undefined)fs.linkSync(tmp,file)
    else {
      need(read(file)===prior,'STALE_FILE_MAIL')
      fs.renameSync(tmp,file)
    }
  } finally {fs.rmSync(tmp,{force:true})}
  syncDir(dir)
}

function receipt(ctx,m,mid,key,at) {
  const step=ctx.b.steps.find(s=>s.stepId===m.stepId&&s.taskId===m.taskId&&s.ownerId===mid)
  const name=ctx.p.members.find(x=>x.id===mid)?.name||mid
  const link=step?.evidenceId?'证据 '+step.evidenceId:'消息 '+m.messageId
  return '\n\n---\n\n## 处理记录\n\n- '+day(at)+' '+line(name)+'：已处理，'+line(link)+'。\n<!-- skylore:read '+key+' -->\n'
}
function clear(file,mark) {
  need(read(file+'.unread',4096)===mark,'STALE_FILE_MAIL')
  fs.unlinkSync(file+'.unread')
  syncDir(path.dirname(file))
}

function sync(dir,ctx) {
  const base=root(dir,ctx),{p,b}=ctx
  const boxes=new Map(p.members.map(m=>[m.id,mailbox(base,m.id,true)]))
  const messages=new Map(b.l2Mail?.messages.map(m=>[m.messageId,m]))
  const counts={created:0,completed:0}
  for(const d of b.l2Mail?.deliveries||[]){
    const m=messages.get(d.messageId),mid=d.recipientId,box=boxes.get(mid)
    if(!box||!m||m.fileKey||d.projectId!==p.id||d.taskId!==m.taskId||!m.recipientIds.includes(mid))continue
    const date=day(m.createdAt),key=digest([p.id,d.deliveryId])
    const file=path.join(box,date.replaceAll('-','')+'-skylore-'+key+'.md')
    const tag='<!-- skylore:mirror '+key+' -->'
    const body=read(file),done=d.status==='completed'
    if(body!==undefined&&(!body.startsWith(tag+'\n')||!done))continue
    const mark=read(file+'.unread',4096)
    if(done&&mark===undefined&&body?.endsWith('<!-- skylore:read '+key+' -->\n'))continue
    const sender=m.senderId==='user'?'human':m.senderId
    const text=secret.test(m.text)?'[敏感内容已隐藏]':m.text
    const topic=line(text.split('\n',1)[0]).slice(0,80)
    const meta='投递方: '+line(sender)+'\n话题: '+topic+'\n投递日期: '+date+'\n'
    if(mark!==undefined&&mark!==meta)continue
    if(body===undefined){
      const letter=tag+'\n# '+topic+'\n\n> **投递方：** '+line(sender)+'\n> **收件方：** '+mid+
        '\n> **投递日期：** '+date+'\n> **话题：** '+topic+'\n> **任务编号：** '+line(m.taskId)+'\n\n'+text+'\n'
      // Publish the letter last. A missing marker on an existing letter
      // represents a local read and must not be regenerated on every sync.
      if(!done&&mark===undefined)publish(file+'.unread',meta)
      publish(file,letter+(done?receipt(ctx,m,mid,key,d.updatedAt):''))
      counts.created++
    }else if(done&&!body.endsWith('<!-- skylore:read '+key+' -->\n')){
      publish(file,body+receipt(ctx,m,mid,key,d.updatedAt),body)
      counts.completed++
    }
    if(done&&mark!==undefined)clear(file,mark)
  }
  return counts
}

function resolve(p,value) {
  const found=p.members.filter(m=>m.id===value||m.name===value)
  return found.length===1?found[0].id:undefined
}
function parse(p,to,file,body,mark) {
  if(!body||mark===undefined||body.includes('<!-- skylore:mirror ')||body.includes('\0'))return
  const lines=body.replace(/^\uFEFF/,'').replace(/\r\n/g,'\n').trim().split('\n')
  const title=lines[0]?.startsWith('# ')?lines.shift().slice(2).trim():''
  const fields=new Map()
  while(lines.length){
    if(!lines[0].trim()){lines.shift();continue}
    const header=lines[0].match(/^\s*>?\s*(?:\*\*)?([^:*：]{1,12}?)(?:\*\*)?\s*[:：](?:\*\*)?\s*(.*?)\s*$/u)
    if(!header)break
    const key=header[1].trim()
    if(!['投递方','收件方','投递日期','话题','任务编号','任务ID','任务','taskId'].includes(key))break
    if(fields.has(key))return
    fields.set(key,header[2]);lines.shift()
  }
  const sender=fields.get('投递方')
  const from=['human','user','用户'].includes(sender)?'user':resolve(p,sender)
  if(!sender||!from||resolve(p,fields.get('收件方'))!==to)return
  const topic=fields.get('话题')||title
  const taskId=fields.get('任务编号')||fields.get('任务ID')||fields.get('任务')||fields.get('taskId')||
    (title+' '+topic).match(/\bT\d+\b/)?.[0]
  const text=lines.join('\n').trim()
  if(!text||text.length>16000||topic.length>400)return
  const key=digest([p.id,to,file,body,mark])
  return {key,to,from,file,topic,text,...(taskId?{taskId}:{})}
}
function external(file) {
  return typeof file==='string'&&/^[^.][^/\\\0]*\.md$/u.test(file)&&!mirror.test(file)&&path.basename(file)===file
}
function receive(dir,ctx,recipient) {
  const base=root(dir,ctx),rows=[]
  for(const {id:to} of ctx.p.members){
    if(recipient&&to!==recipient)continue
    const box=mailbox(base,to)
    if(!box)continue
    for(const entry of fs.readdirSync(box)){
      if(!entry.endsWith('.md.unread'))continue
      const file=entry.slice(0,-7)
      if(!external(file))continue
      const dest=path.join(box,file)
      const mark=read(dest+'.unread',4096),body=read(dest)
      if(body&&/<!-- skylore:read [a-f0-9]{64} -->\n$/.test(body))continue
      const row=parse(ctx.p,to,file,body,mark)
      if(row)rows.push(row)
    }
  }
  return rows.sort((a,b)=>a.file.localeCompare(b.file)||a.to.localeCompare(b.to))
}

function consume(dir,ctx,{file,to,key},{messageId,at}) {
  const base=root(dir,ctx),{p,b}=ctx
  need(external(file)&&p.members.some(m=>m.id===to),'UNSAFE_FILE')
  const m=b.l2Mail?.messages.find(m=>m.messageId===messageId&&m.fileKey===key)
  const d=b.l2Mail?.deliveries.find(d=>d.messageId===messageId&&d.recipientId===to)
  need(m&&d?.status==='completed'&&d.projectId===p.id&&d.taskId===m.taskId,'FILE_MAIL_PENDING')
  const box=mailbox(base,to)
  if(!box)return false
  const dest=path.join(box,file),mark=read(dest+'.unread',4096)
  if(mark===undefined)return false
  const body=read(dest)
  const suffix=receipt(ctx,m,to,key,at??d.updatedAt)
  const original=body?.endsWith(suffix)?body.slice(0,-suffix.length):body
  need(digest([p.id,to,file,original,mark])===key,'STALE_FILE_MAIL')
  if(original===body)publish(dest,body+suffix,body)
  clear(dest,mark)
  return true
}
module.exports={sync,receive,consume}
