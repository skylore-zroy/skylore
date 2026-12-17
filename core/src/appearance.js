'use strict'
// These fields belong to the local member only. No routing names, roles,
// prompts, provider settings or thread data are derived from them.
const {createHash}=require('node:crypto')
const {broadcastNames}=require('../media/routing')
const avatarIds=Object.freeze(Array.from({length:12},(_,i)=>'avatar-'+String(i+1).padStart(2,'0')))
const themeColors=Object.freeze(['#3867D6','#008778','#AD4A76','#714FBA','#A86413','#397A3D',
  '#007A99','#BC4C39','#5D62B5','#946026','#A33E51','#3B6D85'])
const options=Object.freeze({avatarIds,themeColors,aliasMaxLength:12})
const reserved=new Set([...broadcastNames,'用户','我','系统','代理人','指挥','策划','执行策划','审核','独立审核'])
const names=('云舟 星野 沐晴 远岚 望舒 晨曦 南溪 林深 青禾 霁月 知夏 松风 '+
  '予安 竹影 岁宁 映雪 清和 长乐 初阳 西洲 书白 知秋 怀瑾 澄心 '+
  '若水 明川 听雨 轻舟 星河 怀远 沐风 安然 小满 冬青 鹿鸣 景明 '+
  '云杉 新竹 松雪 晓春 秋实 长庚 青溪 白露 溪桥 暖阳 山岚 行舟').split(' ')
const fields=['alias','avatarId','themeColor']
const canonical=name=>typeof name==='string'?name.trim().normalize('NFKC'):''
function alias(value){
  if(typeof value!=='string'||value.length>48||/[\p{Cc}\p{Cf}]/u.test(value))return ''
  const clean=canonical(value)
  return Array.from(clean).length<=options.aliasMaxLength&&/^[\p{Unified_Ideograph}〇][\p{Unified_Ideograph}〇0-9]*$/u.test(clean)&&
    !reserved.has(clean)?clean:''
}
const avatar=value=>avatarIds.includes(value)?value:''
const color=value=>typeof value==='string'&&/^#[a-fA-F0-9]{6}$/.test(value)?value.toUpperCase():''
function nextAlias(seed,taken){
  for(let i=0;;i++){
    const round=Math.floor(i/names.length)
    const candidate=names[(seed+i)%names.length]+(round?round+1:'')
    if(!taken.has(candidate))return candidate
  }
}
const originalNames=members=>new Set(members.map(m=>canonical(m.name)))
const seedFor=id=>createHash('sha256').update(String(id)).digest()
// A new member should first get a distinct portrait and colour, then an
// unused combination. An explicit choice of either field is always kept.
function allocator(members){
  const taken=originalNames(members),faces=new Set(),colors=new Set(),pairs=new Set()
  function reserve(m){
    if(m.alias)taken.add(m.alias)
    if(m.avatarId)faces.add(m.avatarId)
    if(m.themeColor)colors.add(m.themeColor)
    if(m.avatarId&&m.themeColor)pairs.add(m.avatarId+m.themeColor)
  }
  members.forEach(reserve)
  return function allocate({id,alias,avatarId,themeColor}){
    const seed=seedFor(id)
    const portraits=avatarId?[avatarId]:avatarIds
    const palette=themeColor?[themeColor]:themeColors
    let best=-1
    for(let i=0;i<portraits.length&&best<3;i++){
      const face=portraits[(seed[4]+i)%portraits.length]
      for(let j=0;j<palette.length;j++){
        const tone=palette[(seed[5]+j)%palette.length]
        const score=Number(!pairs.has(face+tone))+Number(!faces.has(face))+Number(!colors.has(tone))
        if(score>best){avatarId=face;themeColor=tone;best=score}
        if(best===3)break
      }
    }
    const value={alias:alias||nextAlias(seed.readUInt32LE(0),taken),avatarId,themeColor}
    reserve(value)
    return value
  }
}
function views(members){
  const taken=originalNames(members)
  const result=members.map(m=>({...m,alias:alias(m.alias),avatarId:avatar(m.avatarId),themeColor:color(m.themeColor)}))
  // Stored roster order breaks collisions. New additions append, so their
  // randomly generated UUIDs never jump ahead of existing members.
  for(const m of result){
    if(taken.has(m.alias))m.alias=''
    if(m.alias)taken.add(m.alias)
  }
  // A temporarily masked manual alias and its visible fallback can coexist.
  // Resolve real names and saved aliases first. Keep the fallback internal.
  for(const m of result)if(Object.hasOwn(m,'fallbackAlias')){
    const saved=alias(m.fallbackAlias)
    delete m.fallbackAlias
    if(!m.alias&&saved&&!taken.has(saved)){m.alias=saved;taken.add(saved)}
  }
  if(result.every(m=>m.alias&&m.avatarId&&m.themeColor))return result
  // Reserve a default slot for every ID, including members who have since
  // customized their look. Editing one must not reshuffle legacy neighbours.
  const allocate=allocator(result.map(({name})=>({name})))
  for(const m of result){
    const fallback=allocate({id:m.id})
    if(!m.alias&&!taken.has(fallback.alias)){
      m.alias=fallback.alias
      taken.add(m.alias)
    }
    m.avatarId||=fallback.avatarId
    m.themeColor||=fallback.themeColor
  }
  // Stored names win over a conflicting fallback imported from an old file.
  for(const m of result)if(!m.alias){
    m.alias=nextAlias(seedFor(m.id).readUInt32LE(0),taken)
    taken.add(m.alias)
  }
  return result
}
// A legacy default depends on the slots occupied by the old roster. Pin a
// displaced field in the roster transaction, never while rendering a view.
function preserveDefaults(before,members,editedId){
  const previous=new Map(before.map(m=>[m.id,m]))
  const names=originalNames(members),priorNames=originalNames(before)
  const next=views(members)
  // A newly pinned alias can free another slot. Reserve the complete set
  // of displayed defaults together if any alias would be displaced.
  const pinAliases=next.some(m=>m.id!==editedId&&previous.get(m.id)?.alias!==m.alias)
  for(const [i,m] of members.entries()){
    const saved=alias(m.alias)
    if(!names.has(saved)||names.has(m.fallbackAlias))delete m.fallbackAlias
    const old=previous.get(m.id)
    if(!old||m.id===editedId)continue
    if(pinAliases&&saved!==old.alias&&!names.has(old.alias)){
      // A real name can temporarily mask a manual choice. In contrast, a
      // duplicated alias in an imported roster is not a valid reservation.
      if(names.has(saved))m.fallbackAlias=old.alias
      else if(!priorNames.has(saved)||next[i].alias!==saved)m.alias=old.alias
    }
    if(old.avatarId!==next[i].avatarId)m.avatarId=old.avatarId
    if(old.themeColor!==next[i].themeColor)m.themeColor=old.themeColor
  }
}
function values(members,member,input,existing=views(members)){
  const previous=existing.find(m=>m.id===member.id)
  const others=existing.filter(m=>m.id!==member.id)
  const next={...previous,id:member.id,name:member.name}
  if(next.alias===canonical(member.name))next.alias=''
  if(Object.hasOwn(input,'alias')){
    next.alias=alias(input.alias)
    if(!next.alias)throw Error('别名须以汉字开头，仅限 1 至 12 个汉字或数字，不能使用保留称呼')
    if(next.alias===canonical(member.name)||others.some(m=>m.alias===next.alias||canonical(m.name)===next.alias))
      throw Error('别名与项目成员名称或已有别名重复，请换一个')
  }else if(previous){
    // Editing a different field must not commit a temporary display alias.
    const stored=members.find(m=>m.id===member.id)
    const saved=alias(stored.alias)
    if(saved&&others.some(m=>canonical(m.name)===saved))next.alias=stored.alias
  }
  if(Object.hasOwn(input,'avatarId')){
    next.avatarId=avatar(input.avatarId)
    if(!next.avatarId)throw Error('请选择有效的成员头像')
  }
  if(Object.hasOwn(input,'themeColor')){
    next.themeColor=color(input.themeColor)
    if(!next.themeColor)throw Error('主题色须为六位十六进制颜色，例如 #3867D6')
  }
  if(next.alias&&next.avatarId&&next.themeColor)return {alias:next.alias,avatarId:next.avatarId,themeColor:next.themeColor}
  return allocator([...others,{name:member.name}])(next)
}
function update(members,member,input){
  if(!input||typeof input!=='object'||Array.isArray(input)||!Object.keys(input).length||
     Object.keys(input).some(k=>!fields.includes(k)))throw Error('外观仅可修改别名、头像和主题色')
  const next=values(members,member,input)
  if(Object.hasOwn(input,'alias'))delete member.fallbackAlias
  return Object.assign(member,next)
}
module.exports={options,views,values,update,preserveDefaults}
