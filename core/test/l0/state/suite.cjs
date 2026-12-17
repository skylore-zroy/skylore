'use strict'
// helper.cjs blocks child processes, network sockets and fetch for this suite.
const {assert,fs,path,Store,fixture,temp,gate,delay}=require('../../helper.cjs')
const {test}=require('node:test')
const {id,board,digest,binding}=require('../../../src/v2/common')
const core=require('../../../src/core')
const state=require('../../../src/l0/state')
const profiles=require('../../../src/l0/host-connection').profiles(true)
const native=[{id:'codex',name:'合成原生连接',kind:'codex'},{id:'alternate',name:'合成其他连接',kind:'claude'}]
function project(t,options={}){
  // Model the controller's canonical paths even when macOS TMPDIR is /var.
  const root=fs.realpathSync.native(temp(t)),home=fs.realpathSync.native(temp(t))
  const args={root,home,name:'合成工程',projectId:id(),profiles,fixture:true,...options}
  const store=state.openProject(args)
  const read=()=>board(store.load(),args.projectId)
  const edit=fn=>store.change(db=>fn(board(db,args.projectId)))
  const op=(op,payload,commandId)=>state.projectOp({...args,store,op,payload,commandId})
  const memberId=read().p.leaderId
  const list=(mid=memberId)=>op('sessions.list',{memberId:mid})
  function query(choice,mid=memberId){
    const {bindingRev,routeRev}=list(mid)
    return {memberId:mid,expectedRouteRev:routeRev,bindingRev,choice}
  }
  function prepare(choice,mid){
    const x=query(choice,mid)
    const {previewHash}=op('sessions.preview',x)
    return {...x,previewHash}
  }
  const change=(choice,mid)=>op('sessions.commit',prepare(choice,mid),id())
  return {...args,args,store,read,edit,op,memberId,list,query,prepare,change}
}
module.exports={test,assert,fs,path,Store,fixture,temp,gate,delay,id,board,digest,binding,core,state,profiles,native,project}
