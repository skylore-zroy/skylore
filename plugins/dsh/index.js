// Use the same capability-scoped host and protocol as the Codex panel.
// The DSH carrier offers no
// trusted host-session context — every candidate identity (request headers,
// tool arguments) is page-self-reported, so per contract none of them may
// become _meta.threadId. No _meta is passed at all: the shared viewer sees
// "missing trusted context" and refuses every open, which is the audited
// denial path. The viewer({client:'dsh'}) stays mounted so refusal behaviour
// is identical to the audited host contract; the UI explains why the board
// stays closed and never falls back to a default project.
import {viewer} from './entry.mjs'
export const name='skylore-task-board'
export const inject=['connection']
export function apply(ctx){
  const host=viewer({client:'dsh'})
  ctx.effect(()=>()=>host.dispose(),'Skylore panel cleanup')
  ctx.effect(()=>ctx.connection.fetch.register({
    path:'/api/skylore-board-v1',methods:['POST'],requestBody:'buffered',
    async fetch(req){
      const fail=()=>new Response(null,{status:400})
      try{
        if(req.method!=='POST'||req.headers.get('content-type')?.split(';')[0]!=='application/json'||req.headers.get('sec-fetch-site')==='cross-site')return fail()
        const raw=await req.text()
        if(raw.length>32768)return fail()
        const {name,arguments:args}=JSON.parse(raw)
        if(!host.tools.some(t=>t.name===name))return fail()
        // Deliberately no _meta.threadId: headers and arguments are never
        // trusted for identity. The viewer refuses without trusted context.
        const result=await host.handle({name,arguments:args},req.signal)
        return Response.json(result,{headers:{'cache-control':'no-store'}})
      }catch{return fail()}
    }
  }),'Skylore 1.0 local board')
}
