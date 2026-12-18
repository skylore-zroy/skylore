// Installed in the local DSH desktop profile alongside bridge.mjs.
// Keep workspace paths and project IDs in the local host process.
import fs from 'node:fs'
import path from 'node:path'
import {homedir} from 'node:os'
import {randomUUID} from 'node:crypto'
import {createBridge} from './bridge.mjs'
import {createCliGateway} from './data/index.mjs'

export const name='skylore-task-board'
export const inject=['connection']
const root=path.join(homedir(),'.local/share/skylore-board/1.0.0')
const load=file=>JSON.parse(fs.readFileSync(file,'utf8'))

export function apply(ctx) {
  const config=load(path.join(root,'target.json'))
  const catalog=path.join(root,'dsh-projects.json')
  const saved=path.join(root,'dsh-selection.json')
  const registry=fs.existsSync(catalog)?load(catalog):{projects:[config]}
  const projects=registry.projects.filter(p=>p.project&&path.isAbsolute(p.workspace))
  const locations=()=>projects.map(p=>({path:p.workspace,title:p.name}))
  const preference={
    load(){
      let selected=registry.defaultProject
      try{selected=load(saved).project || selected}catch{}
      return projects.find(p=>p.project===selected)?.workspace
    },
    save(dir,project){
      if(!projects.some(p=>p.workspace===dir&&p.project===project))throw Error('PROJECT_CHANGED')
      const tmp=saved+'.'+randomUUID()
      try{
        fs.writeFileSync(tmp,JSON.stringify({project})+'\n',{flag:'wx',mode:0o600})
        fs.renameSync(tmp,saved)
      } finally {fs.rmSync(tmp,{force:true})}
    }
  }
  const gateway=()=>{
    const {HOME,PATH,TMPDIR}=process.env
    const source=createCliGateway({cliPath:config.cli,nodePath:config.node,home:config.runtime,
      fixture:false,env:{HOME,PATH,TMPDIR}})
    return {...source,async resolveProject(dir,opts){
      const selected=projects.find(p=>p.workspace===dir)
      if(!selected)return null
      const project=await source.resolveProject(dir,opts)
      return project===selected.project ? project : null
    }}
  }
  const bridge=createBridge({locations,gateway,preference,waitMs:4500,autoSelect:true})
  ctx.effect(()=>()=>bridge.dispose(),'skylore: release observers')
  ctx.effect(()=>ctx.connection.fetch.register({
    path:'/api/skylore-board',methods:['POST'],requestBody:'buffered',fetch:bridge.fetch
  }),'skylore: private board endpoint')
}
