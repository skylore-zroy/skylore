'use strict'
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const valid=s=>typeof s==='string'&&/^[a-z0-9][a-z0-9_.-]{0,95}$/i.test(s)
// Consume only local model metadata. No credentials, network calls, model changes or retries.
function catalog(home=process.env.CODEX_HOME||path.join(os.homedir(),'.codex')){
 const empty={models:[],configured:'',file:''}
 if(!path.isAbsolute(home))return empty
 try{
   const base=fs.readFileSync(path.join(home,'config.toml'),'utf8').split(/^\s*\[/m)[0]
   if(/^\s*(?:model_provider|model_catalog_json|openai_base_url|profile)\s*=/m.test(base))return empty
   const configured=base.match(/^\s*model\s*=\s*["']([^"']+)["']/m)?.[1]
   const file=path.join(home,'models_cache.json')
   const stats=fs.lstatSync(file)
   if(!stats.isFile()||stats.size>16*1024*1024)return empty
   const cache=JSON.parse(fs.readFileSync(file,'utf8'))
   const age=Date.now()-Date.parse(cache.fetched_at)
   if(!Number.isFinite(age)||age< -300000||age>3600000||!Array.isArray(cache.models))return empty
   const models=cache.models.filter(m=>m?.visibility==='list'&&valid(m.slug)).map(m=>m.slug)
   return {models,configured:valid(configured)?configured:'',file}
 }catch{return empty}
}
function modelArgs(override,info=catalog()){
 const model=override||info.configured
 if(override&&!valid(override))throw Error('无效的 Codex 模型名称')
 const args=override?['--model',override]:[]
 if(model&&info.file&&info.models.includes(model))args.push('-c','model_catalog_json='+JSON.stringify(info.file))
 return args
}
// Resolve the active local OpenAI extension through VS Code. Ignore workspace paths and
// inactive copies that can remain in the extensions directory across upgrades.
function bundled(extension,platform=process.platform,arch=process.arch){
 if(!extension||extension.id?.toLowerCase()!=='openai.chatgpt'||extension.extensionUri?.scheme!=='file')return
 const folder=({darwin:'macos',linux:'linux',win32:'windows'})[platform]
 const cpu=({arm64:'aarch64',x64:'x86_64'})[arch]
 if(!folder||!cpu||!extension.extensionPath||!path.isAbsolute(extension.extensionPath))return
 const dir=path.join(extension.extensionPath,'bin',folder+'-'+cpu)
 const exe=path.join(dir,platform==='win32'?'codex.exe':'codex')
 try{
   const pkg=JSON.parse(fs.readFileSync(path.join(dir,'codex-package.json'),'utf8'))
   if(pkg.variant!=='codex'||!/^\d+\.\d+\.\d+(?:[-.][a-z0-9.]+)?$/i.test(pkg.version))return
   fs.accessSync(exe,fs.constants.X_OK)
   if(fs.statSync(exe).isFile())return {exe,name:'Codex CLI '+pkg.version+' · VS Code'}
 }catch{}
}
module.exports={catalog,modelArgs,valid,bundled}

