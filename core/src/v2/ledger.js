'use strict'
const {need,digest,now,event}=require('./common')
const valid=n=>Number.isSafeInteger(n)&&n>=0?n:null
const amount=n=>typeof n==='string'&&/^\d{1,14}(?:\.\d{1,12})?$/.test(n)?n:null
const scale=10n**12n
function decimal(n){
  need(amount(n),'INVALID_AMOUNT')
  const [i,f='']=n.split('.')
  return BigInt(i)*scale+BigInt(f.padEnd(12,'0'))
}
function format(n){
  const abs=n<0n?-n:n
  return (n<0n?'-':'')+String(abs/scale)+'.'+String(abs%scale).padStart(12,'0').replace(/0+$/,'').padEnd(2,'0')
}
function estimate(f,price){
  if(!price?.version||!price.currency||[f.input,f.output,f.cached].some(n=>valid(n)===null))return null
  return format((BigInt(f.input-f.cached)*decimal(price.input)+BigInt(f.cached)*decimal(price.cached)+
    BigInt(f.output)*decimal(price.output)+500000n)/1000000n)
}
// Only host adapters may append facts. An observed request key survives transport replay.
function record(b,ref,raw={},revision=1){
  need(ref.requestId&&ref.providerId&&Number.isSafeInteger(revision)&&revision>0,'INVALID_USAGE')
  const granularity=ref.granularity||'request'
  const key=digest([ref.accountScope,ref.providerId,granularity,ref.providerRequestId||ref.requestId])
  const prior=b.usage.findLast(f=>f.key===key)
  if(prior&&prior.revision>=revision)return prior
  if(b.access?.pendingScope&&b.access.providerId===ref.providerId&&ref.accountScope){
    b.access.accountScope=ref.accountScope
    delete b.access.pendingScope
  }
  const input=valid(raw.prompt_tokens??raw.input), output=valid(raw.completion_tokens??raw.output)
  const hit=valid(raw.prompt_tokens_details?.cached_tokens??raw.prompt_cache_hit_tokens??raw.cached)
  const miss=valid(raw.prompt_cache_miss_tokens)
  const bad=hit!==null&&input!==null&&(hit>input||miss!==null&&hit+miss!==input)
  const cached=bad||input===null?null:hit
  const fact={...ref,requestId:prior?.requestId||ref.requestId,attemptId:prior?.attemptId||ref.attemptId,
    at:prior?.at||now(),key,revision,granularity,input,output,cached,uncached:cached===null?null:input-cached,
    missingReason:bad?'invalid_usage':input===null||output===null?'missing_usage':null}
  if(prior&&['input','output','cached','missingReason','model','actualModel'].every(k=>fact[k]===prior[k])){
    // Keep the highest revision without invalidating the value's original price basis.
    fact.valueRevision=prior.valueRevision||prior.revision
  }
  if(prior)fact.correctionOf=prior.revision
  b.usage.push(fact)
  event(b,prior?'usage.corrected':'usage.reported')
  return fact
}
// Scope the lookup to the same locked store snapshot as the write. For a
// pre-upgrade duplicate, preserve history and count only the first recorded
// owner. Corrections never move the original claim. Do not expose the owner.
function claims(boards,keys){
  const result=new Map()
  for(const board of boards)for(const row of board.charges){
    if(!keys.has(row.key))continue
    const prior=result.get(row.key)
    if(!prior||prior.at>row.at)result.set(row.key,{board,at:row.at,usageKey:row.usageKey})
  }
  return result
}
function charge(b,fact,entry,boards=[b]){
  need(['estimate','bill','provider'].includes(entry.sourceKind)&&amount(entry.amountDecimal)&&/^[A-Z]{3}$/.test(entry.currency),'INVALID_AMOUNT')
  if(entry.sourceKind==='bill')need(entry.billLineRef&&entry.uniqueAttribution===true,'NO_ATTRIBUTION')
  if(entry.sourceKind==='estimate')need(entry.priceVersion,'MISSING_PRICE')
  const key=digest([fact.providerId,fact.accountScope,entry.sourceKind,entry.billLineRef||fact.key])
  if(entry.sourceKind!=='estimate'){
    const owner=claims(boards,new Set([key])).get(key)
    need(!owner||owner.board===b&&owner.usageKey===fact.key,'NO_ATTRIBUTION')
  }
  const previous=b.charges.findLast(c=>c.key===key)
  const revision=entry.revision??1
  need(Number.isSafeInteger(revision)&&revision>0,'INVALID_AMOUNT')
  need(!previous||previous.usageKey===fact.key,'NO_ATTRIBUTION')
  if(previous&&previous.revision>=revision)return
  b.charges.push({...entry,key,revision,correctionOf:previous?.revision,usageKey:fact.key,usageRevision:fact.revision,at:now()})
}
// Only a user-verified, one-to-one statement entry may become a charge.
function attach(b,scopeRev,entry,boards=[b]){
  need(b.access&&b.scopeRev===scopeRev,'SCOPE_CHANGED')
  const {requestId,sourceKind,currency,amountDecimal,revision,billLineRef}=entry
  const matches=b.usage.filter(f=>f.requestId===requestId&&f.providerId===b.access.providerId&&
    b.access.accountScope&&f.accountScope===b.access.accountScope)
  need(new Set(matches.map(f=>f.key)).size===1,'NO_ATTRIBUTION')
  const fact=matches.at(-1)
  need(fact&&['bill','provider'].includes(sourceKind)&&typeof billLineRef==='string'&&/^[a-zA-Z0-9._:-]{1,96}$/.test(billLineRef),'NO_ATTRIBUTION')
  charge(b,fact,{sourceKind,currency,amountDecimal,revision,billLineRef,uniqueAttribution:true},boards)
}
function priceFact(b,fact,prices){
  if(!fact.accountScope||!Array.isArray(prices)||!fact.actualModel||fact.granularity!=='request')return
  const at=Date.parse(fact.at)
  const matching=prices.filter(p=>p&&p.providerId===fact.providerId&&p.model===fact.actualModel&&
    Date.parse(p.from)<=at&&at<Date.parse(p.to)&&typeof p.version==='string'&&p.version&&
    /^[A-Z]{3}$/.test(p.currency)&&[p.input,p.cached,p.output].every(amount))
  if(matching.length!==1)return
  const p=matching[0],value=estimate(fact,p)
  if(value&&amount(value))charge(b,fact,{sourceKind:'estimate',amountDecimal:value,currency:p.currency,
    priceVersion:p.version,priceSource:p.source||null,revision:fact.revision})
}
function selected(b){
  const unsent=new Set(b.attempts.filter(a=>a.status==='abandoned'&&a.deliveryState==='not_sent').map(a=>a.attemptId))
  const facts=[...new Map(b.usage.map(x=>[x.key,x])).values()].filter(f=>!unsent.has(f.attemptId)||!f.missingReason)
  const groups=new Map()
  for(const f of facts){
    const g=digest([f.accountScope,f.providerId,f.coverageGroup||f.key])
    if(!groups.has(g))groups.set(g,[])
    groups.get(g).push(f)
  }
  return [...groups.values()].flatMap(group=>{
    const requests=group.filter(f=>f.granularity==='request')
    const rollup=group.find(f=>['native_step','turn'].includes(f.granularity)&&!f.missingReason)
    if(requests.length&&!requests.some(f=>f.missingReason))return requests
    return rollup?[rollup]:requests.length?requests:group.slice(-1)
  })
}
function summary(b,scope={},personal=false,boards=[b]){
  if(personal)need(b.access&&b.scopeRev===scope.scopeRev&&(!scope.accountScope||scope.accountScope===b.access.accountScope),'NOT_AUTHORIZED')
  const rows=selected(b).filter(r=>(!personal||r.providerId===b.access.providerId&&
    (r.accountScope||null)===b.access.accountScope)&&
    ['taskId','memberId','stepId','attemptId'].every(k=>!scope[k]||scope[k]===r[k])&&
    (scope.from==null||Date.parse(r.at)>=scope.from)&&(scope.to==null||Date.parse(r.at)<scope.to))
  const coverageByGranularity=[...new Set(rows.map(r=>r.granularity))].map(coverageUnit=>{
    const list=rows.filter(r=>r.granularity===coverageUnit)
    return {coverageUnit,known:list.length,reported:list.filter(r=>!r.missingReason).length}
  })
  const req=coverageByGranularity.find(g=>g.coverageUnit==='request')
  const coverage={coverageByGranularity,coverageUnit:coverageByGranularity.length===1?coverageByGranularity[0].coverageUnit:null,
    knownRequests:req?.known??null,reported:req?.reported??null,asOf:now()}
  if(!personal)return coverage
  const facts=new Map(rows.map(r=>[r.key,r]))
  const candidates=new Map(b.access.accountScope?b.charges.map(c=>[c.key,c]):[])
  const keys=new Set([...candidates.values()].filter(c=>c.sourceKind!=='estimate'&&facts.has(c.usageKey)).map(c=>c.key))
  const owners=keys.size?claims(boards,keys):null
  const charges=[...candidates.values()].filter(c=>{
    const f=facts.get(c.usageKey)
    if(!f)return false
    if(c.sourceKind==='estimate')return c.usageRevision>=(f.valueRevision||f.revision)&&c.usageRevision<=f.revision
    const owner=owners.get(c.key)
    return owner?.board===b&&owner.usageKey===c.usageKey
  })
  const totals=[]
  for(const c of charges){
    const {currency,sourceKind}=c
    let t=totals.find(x=>x.currency===currency&&x.sourceKind===sourceKind)
    if(!t){t={currency,sourceKind,amountDecimal:'0'};totals.push(t)}
    t.amountDecimal=format(decimal(t.amountDecimal)+decimal(c.amountDecimal))
  }
  const samples=b.samples.filter(s=>s.providerId===b.access.providerId&&s.epoch===b.access.epoch&&s.accountScope===b.access.accountScope)
  const asOf=Date.now()
  return {...coverage,accountState:b.access.accountScope?'known':'unknown',accessState:'allowed',scopeRev:b.scopeRev,rows,charges,totals,
    priceable:rows.filter(r=>charges.some(c=>c.usageKey===r.key&&c.sourceKind==='estimate')).length,
    actualMissingReason:totals.some(c=>c.sourceKind==='bill')?null:'no_attributed_bill',
    samples:samples.map(s=>({...s,expired:Date.parse(s.freshUntil)<=asOf})),observations:movements(samples)}
}
function movements(samples){
  const groups=new Map()
  for(const s of samples){
    if(!amount(s.balance)||!s.currency||!s.wallet)continue
    const k=digest([s.wallet,s.currency])
    if(!groups.has(k))groups.set(k,[])
    groups.get(k).push(s)
  }
  return [...groups.values()].map(ss=>{
    let up=0n,down=0n
    for(let i=1;i<ss.length;i++){
      const change=decimal(ss[i].balance)-decimal(ss[i-1].balance)
      if(change>=0)up+=change;else down-=change
    }
    return {currency:ss[0].currency,samples:ss.length,observedIncrease:ss.length>1?format(up):null,
      observedDecrease:ss.length>1?format(down):null,net:ss.length>1?format(up-down):null,attribution:null}
  })
}
function permission(b,providerId,accountScope){
  // Only the internal ledger import API can infer an unambiguous scope.
  // Production passes a credential fingerprint or explicit null.
  const inferred=accountScope===undefined
  const candidates=inferred?new Set(b.usage.filter(f=>f.providerId===providerId).map(f=>f.accountScope)):[]
  if(inferred)accountScope=candidates.size===1?[...candidates][0]:null
  b.scopeRev++
  b.access=providerId?{providerId,epoch:b.scopeRev,accountScope:accountScope||null,pendingScope:inferred}:null
  b.samples=[]
  event(b,'access.changed',{scopeRev:b.scopeRev})
}
function sample(b,rev,providerId,values){
  need(b.scopeRev===rev&&b.access?.providerId===providerId,'SCOPE_CHANGED')
  need(values.every(v=>!v.accountScope||v.accountScope===b.access.accountScope),'SCOPE_CHANGED')
  if(!b.access.accountScope)b.samples=[]
  b.samples.push(...values.map(v=>({...v,providerId,epoch:b.access.epoch,accountScope:b.access.accountScope,observedAt:now(),freshUntil:new Date(Math.min(
    Date.now()+300000,v.resetsAt||Infinity)).toISOString()})))
}
async function refresh(profile,key,fetcher=fetch){
  if(profile.kind==='deepseek'){
    const u=new URL(profile.url)
    need(key&&u.origin==='https://api.deepseek.com'&&!u.username&&!u.password,'UNSUPPORTED')
    const res=await fetcher('https://api.deepseek.com/user/balance',{headers:{Authorization:'Bearer '+key},redirect:'error',signal:AbortSignal.timeout(10000)})
    need(res.ok,'ACCOUNT_UNAVAILABLE')
    const data=await res.json()
    return data.balance_infos.map(x=>({source:'deepseek',wallet:digest([profile.id,key]),currency:x.currency,
      balance:amount(x.total_balance),granted:amount(x.granted_balance),toppedUp:amount(x.topped_up_balance)}))
  }
  need(profile.kind==='codex'&&profile.exe,'UNSUPPORTED')
  const data=await require('../native').withServer(profile.exe,AbortSignal.timeout(12000),
    ({request})=>request('account/rateLimits/read',{}))
  const limits=data.rateLimitsByLimitId||{default:data.rateLimits}
  return Object.entries(limits).flatMap(([limitId,r])=>['primary','secondary'].flatMap(k=>{
    const w=r?.[k]
    if(!w)return []
    return [{source:'codex',limitId,window:k,windowMinutes:valid(w.windowDurationMins),
      usedPercent:typeof w.usedPercent==='number'&&w.usedPercent>=0&&w.usedPercent<=100?w.usedPercent:null,
      resetsAt:valid(w.resetsAt)?w.resetsAt*1000:null}]
  }))
}
module.exports={attach,priceFact,record,charge,summary,permission,sample,refresh,estimate,movements}
