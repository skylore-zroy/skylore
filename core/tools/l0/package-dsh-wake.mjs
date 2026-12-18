// Produce a standalone DSH Host plugin. No board dependency or user data.
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
const root=fileURLToPath(new URL('../../src/l0/',import.meta.url))
if(!process.argv[2])throw Error('Please specify a new output directory')
const dest=path.resolve(process.argv[2])
fs.mkdirSync(dest,{mode:0o700})
for(const file of ['dsh-wake.mjs','local.js','rpc-client.js','project-wake.js']){
  fs.copyFileSync(path.join(root,file),path.join(dest,file))
}
const meta={name:'@local/skylore-project-wake',version:'1.0.2',private:true,
  description:'Skylore 项目原会话通知',type:'commonjs',main:'./dsh-wake.mjs',
  exports:{'.':'./dsh-wake.mjs','./package.json':'./package.json'},
  dsh:{bundle:{patch:'./cordis.patch.yml'}}}
fs.writeFileSync(path.join(dest,'package.json'),JSON.stringify(meta,null,2)+'\n')
fs.writeFileSync(path.join(dest,'cordis.patch.yml'),"- insert:\n    - id: skylore-project-wake\n      name: '@local/skylore-project-wake'\n")
