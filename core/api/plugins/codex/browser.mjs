// Standalone MCP Apps container. Only the resource and read-only results come from Codex.
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { writeFileSync } from 'node:fs'
const require=createRequire(import.meta.url)
function chrome() {
  const locations=[process.env.PLAYWRIGHT_CORE,'playwright-core','playwright',
    join(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright-core'),
    join(homedir(),'Applications/ChatGPT.app/Contents/Resources/cua_node/lib/node_modules/playwright-core')]
  for (const p of locations) {
    if (!p) continue
    try {return require(p).chromium} catch {}
  }
  throw Error('需要 playwright-core。可使用 --text 查看文字结果。')
}

function parentBridge(html) {
  const toggle=document.querySelector('#toggle')
  let card, generation=0
  const send=body=>card?.contentWindow.postMessage({jsonrpc:'2.0',...body},'*')
  const outstanding=new Set()
  async function read(ids,id) {
    const round=generation
    const key=id ?? 'initial'
    if (outstanding.has(key)) return
    outstanding.add(key)
    let result
    try {result=await window.readBoard(ids)}
    catch {result={isError:true,structuredContent:{status:'offline'}}}
    if (round!==generation || !outstanding.delete(key)) return
    if (id==null) send({method:'ui/notifications/tool-result',params:result})
    else send({id,result})
  }
  window.addEventListener('message',event=>{
    if (!card || event.source!==card.contentWindow || event.origin!=='null') return
    const {jsonrpc,method,id,params,result}=event.data || {}
    if (jsonrpc!=='2.0') return
    if (method==='ui/initialize') send({id,result:{protocolVersion:'2026-01-26',
      hostInfo:{name:'skylore-independent-container',version:'1.0.0'},hostCapabilities:{serverTools:{}},hostContext:{displayMode:'inline'}}})
    if (method==='ui/notifications/initialized') void read([])
    if (method==='tools/call' && params?.name==='skylore_board' && Number.isSafeInteger(id)) void read(params.arguments?.taskIds,id)
    if (method==='notifications/cancelled') outstanding.delete(params?.requestId)
    if (id==='teardown' && result) {
      generation++
      outstanding.clear()
      card.remove()
      card=null
      toggle.disabled=false
      toggle.textContent='重载卡片'
    }
  })
  function mount() {
    card=document.createElement('iframe')
    card.sandbox='allow-scripts'
    card.title='Skylore 只读看板'
    card.srcdoc=html
    document.body.append(card)
    toggle.textContent='卸载卡片'
  }
  toggle.onclick=()=>{
    if (!card) return mount()
    toggle.disabled=true
    send({id:'teardown',method:'ui/resource-teardown',params:{}})
  }
  mount()
}
export async function show(host,env,{headless=false,fixture=false}={}) {
  // The launcher owns signal cleanup for the whole profile, including app-server.
  const browser=await chrome().launch({headless,env,chromiumSandbox:true,timeout:20000,
    handleSIGINT:false,handleSIGTERM:false,handleSIGHUP:false,
    ...(process.env.CHROME_BIN?{executablePath:process.env.CHROME_BIN}:{channel:'chrome'})})
  try {
    const ctx=await browser.newContext({locale:'zh-CN',viewport:headless?{width:1360,height:940}:null})
    const blocked=[],errors=[]
    const file=join(env.TMPDIR,'skylore-local.html')
    const url=pathToFileURL(file).href
    await ctx.route('**/*',route=>{
      if (route.request().url()===url) return route.continue()
      blocked.push('blocked')
      return route.abort()
    })
    const page=await ctx.newPage()
    page.on('pageerror',()=>errors.push('page error'))
    page.on('console',msg=>{if (msg.type()==='error') errors.push('console error')})
    await page.exposeBinding('readBoard',({frame},ids)=>{
      if (frame!==page.mainFrame() || frame.url()!==url || !Array.isArray(ids) ||
          ids.length>2 || ids.some(k=>typeof k!=='string'||k.length>192)) throw Error('Invalid selection')
      return host.read(ids)
    })
    writeFileSync(file,`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-src 'self' about:; base-uri 'none'">
      <title>Skylore · 独立浏览器</title><style>
      body{margin:0;display:flex;flex-direction:column;height:100dvh;background:#f5f7fa;font:13px/1.5 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif}
      header{display:flex;align-items:center;gap:6px 14px;padding:10px 3%;background:#192f49;color:white;flex-wrap:wrap}
      header b{font-size:14px}header span{color:#c2d3e8;margin-right:auto}
      button{font:inherit;color:white;background:#26425e;border-radius:6px;border:1px solid #7390aa;cursor:pointer;padding:5px 11px}
      iframe{width:100%;border:0;flex:1;min-height:0}
      </style></head><body><header><b>独立浏览器</b><span>Codex app-server · ${fixture?'隔离数据':'所选工作区'} · 非桌面宿主</span><button id="toggle">卸载卡片</button></header></body></html>`)
    await page.goto(url)
    await page.evaluate(parentBridge,host.resource.text)
    return {page,browser,errors,blocked,close:()=>browser.close()}
  } catch (error) {await browser.close();throw error}
}
