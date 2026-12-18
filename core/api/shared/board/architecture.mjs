// Shared by the packaged Codex widget and Harness renderer. All IDs are
// task-local and animation is based on explicit deliveries or submissions.
export function createTeamMap({h,icon,date,identity,flag,getModel,byId,ready,animated,refresh}){
  const graphics={
    user:'M15.8 8a3.8 3.8 0 1 0-7.6 0 3.8 3.8 0 0 0 7.6 0ZM4.5 21a7.5 6 0 0 1 15 0',
    agent:'m12 2 8.5 6.5-3.2 10.2H6.7L3.5 8.5 12 2Zm0 5.2 1.2 3.3 3.4 1.3-3.4 1.2-1.2 3.4-1.2-3.4-3.4-1.2 3.4-1.3Z',
    planner:'M9 3h6v5H9zM3 16h6v5H3zm12 0h6v5h-6zM12 8v4m-6 4v-4h12v4',
    review:'m12 2 8 3v6q0 7-8 11-8-4-8-11V5Zm-4 9 3 3 5-5',
    advisor:'M9 18h6m-5 3h4M9 15c0-2-4-3.5-4-7a7 7 0 1 1 14 0c0 3.5-4 5-4 7ZM12 14V9m-2-1 2 2 2-2',
    worker:'M8 6 2 12l6 6m8-12 6 6-6 6m-3-14-2 16',
    play:'m7 4 12 8-12 8z',stop:'M6 6h12v12H6z',clock:'M3 5v5h5M4 10a8.5 8.5 0 1 1 1 7m7-10v5l3 2'
  }
  const glyph=(type,size=19)=>'<svg width="'+size+'" height="'+size+'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+graphics[type]+'"/></svg>'
  const roles={agent:'Project Lead',planner:'Delivery Lead',review:'Review',user:'你'}
  const roleName={agent:'方案与决策',planner:'调度与交付',review:'独立审核',user:'发起人',worker:'执行成员',advisor:'技术咨询'}
  const stages={brief:'确认方案',plan:'拆分与派工',review:'审核',delivery:'协调交付',summary:'汇总结果',handoff:'成果交接',l2Advisor:'顾问答疑',l2Worker:'处理来信',l2Delivery:'处理来信',l2Project:'处理来信',l2Review:'处理来信',projectRepair:'制定整改方案'}
  const own=(map,k,other)=>Object.hasOwn(map,k)?map[k]:other
  let replay=null,timer=null
  const expanded=new Set()
  function stop(){
    clearInterval(timer)
    timer=null;replay=null
  }
  function reset(){stop();expanded.clear()}
  function layout(t){
    const team=t.raw.team,model=getModel(),members=model.members
    const ids=team?.members||[...members.keys()]
    const first=role=>ids.find(id=>members.get(id)?.position===role)
    const project=team?.agentId||first('agent'),delivery=team?.plannerId||first('planner'),review=team?.reviewerId||first('review')
    const role=id=>id==='user'?'user':id===project?'agent':id===delivery?'planner':id===review?'review':
      members.get(id)?.position==='advisor'?'advisor':'worker'
    const advisors=ids.filter(k=>role(k)==='advisor')
    const name=id=>id===project&&id===delivery?'Project / Delivery':own(roles,role(id),model.name(id))
    const owner=n=>n.data.source==='caller'||n.data.source==='handoff'?project:n.owner
    const used=new Set(t.steps.map(owner))
    const work=new Map((team?.work||[]).map(w=>[w.stepId,w]))
    const routes=[]
    for(const e of team?.routes||[]){
      routes.push(e)
      if(e.replyAt)routes.push({from:e.to,to:e.from,stepId:e.stepId,at:e.replyAt,kind:'reply'})
    }
    for(const l of t.raw.letters){
      if(!l.from||!l.to||!l.stepId||!l.createdAt||!t.stepMap.has(l.stepId))continue
      const s=t.stepMap.get(l.stepId)
      if(owner(s)!==l.to||!['running','dispatched','done'].includes(s.state)||
        s.state==='done'&&s.data.state!=='succeeded')continue
      if(!routes.some(e=>e.stepId===l.stepId))
        routes.push({from:l.from,to:l.to,stepId:l.stepId,at:l.createdAt,kind:l.kind})
    }
    for(const r of routes){used.add(r.from);used.add(r.to)}
    routes.sort((a,b)=>Date.parse(a.at)-Date.parse(b.at))
    const workers=ids.filter(k=>role(k)==='worker')
    const checks=[]
    for(const c of team?.checkpoints||[]){
      const n=t.stepMap.get(c.stepId),src=t.stepMap.get(c.sourceStepId)
      if(!n||!src||n.owner!==review)continue
      const state=c.verdict|| (n.state==='alert'?'alert':n.data.state==='succeeded'?'ended':
        !ready()?'snapshot':t.raw.paused||n.data.state==='paused'?'paused':t.state==='done'?'ended':
        n.state==='running'?'running':c.submitted?'pending':'reserved')
      const status=own({alert:'需核查',ended:'已结束',reserved:'已预约',running:'审核中',paused:'已暂停',
        snapshot:'历史快照',pending:'待审核',pass:'已通过',revise:'已退修'},state,'')
      const key=work.get(c.sourceStepId)?.key
      checks.push({...c,from:src.owner,to:review,state,status,key,via:c.stage==='joint'?'联合审核':c.direct?'直送审核':'协调送审'})
      used.add(src.owner)
    }
    const priority=['running','alert','pending','reserved','paused','snapshot','pass','revise','ended']
    checks.reverse().sort((a,b)=>priority.indexOf(a.state)-priority.indexOf(b.state))
    const direct=e=>['consult','reply'].includes(e.kind)&&[e.from,e.to].every(k=>ids.includes(k)&&['agent','advisor','worker'].includes(role(k)))
    const chats=routes.filter(direct).reverse()
    const questions=t.raw.letters.filter(l=>l.kind==='consult'&&direct(l)&&
      ['queued','waiting_decision','waiting_dependency'].includes(t.stepMap.get(l.stepId)?.data.state)&&
      owner(t.stepMap.get(l.stepId))===l.to)
    for(const q of questions){used.add(q.from);used.add(q.to)}
    const shown=workers.filter(id=>used.has(id)||expanded.has(t.id))
    if(replay?.task===t.id&&(!ready()||replay.events.some(e=>!t.stepMap.has(e.stepId))))stop()
    const history=replay?.task===t.id?replay:null
    const active=ready()&&!t.raw.paused&&t.state!=='done'?t.active.filter(n=>n.state==='running'):[]
    const lines=history?[history.events[history.index]]:routes.filter(r=>active.some(n=>n.data.stepId===r.stepId&&owner(n)===r.to))
    const last=lines.at(-1)||routes.at(-1)
    const label=n=>{
      if(!n)return '任务步骤'
      const c=checks.find(r=>r.stepId===n.data.stepId)
      if(c)return [c.via,c.key].filter(Boolean).join(' · ')
      if(n.data.kind==='summary'&&n.data.source==='handoff')return '汇总交付结果'
      if(n.data.kind==='l2Advisor')return '顾问答疑'
      if(routes.some(r=>r.stepId===n.data.stepId&&direct(r)))return '直接沟通'
      return work.get(n.data.stepId)?.key||((n.title&&n.title!=='步骤名称未知')?n.title:own(stages,n.data.kind,'任务步骤'))
    }
    const eventName=e=>own({consult:'直接咨询',reply:'直接回复',repair:'退回整改',revise:'协调整改'},e.kind,label(t.stepMap.get(e.stepId)))
    const selected=id=>active.find(n=>owner(n)===id)||t.active.find(n=>owner(n)===id)
    return {project,delivery,review,role,name,owner,workers,shown,work,routes,active,lines,last,history,label,selected,
      advisors,checks,chats,questions,eventName}
  }
  function play(id){
    if(replay?.task===id){stop();refresh();return}
    stop()
    const events=layout(byId(id)).routes.slice(-10)
    if(!events.length)return
    replay={task:id,index:0,events}
    refresh()
    timer=setInterval(()=>{
      if(!byId(id)||!ready()||++replay.index>=events.length)stop()
      refresh()
    },2000)
  }
  function toggle(id){
    if(expanded.has(id))expanded.delete(id);else expanded.add(id)
    refresh()
  }
  function map(t){
    const z=layout(t),{project,delivery,review,shown,workers,work,lines,active,last,history}=z
    const next=z.checks[0]
    const reserved=z.checks.filter(c=>c.state==='reserved').length
    const pending=z.checks.filter(c=>c.state==='pending').length
    const node=id=>{
      if(!id)return ''
      const type=z.role(id),s=z.selected(id),past=history&&last.to===id
      const running=!history&&active.includes(s),lit=past||running
      const warning=ready()&&!history&&s?.state==='alert'
      const received=ready()&&!t.raw.paused&&!history&&s?.state==='dispatched'
      const status=history?(past?'回放':''):running?'执行中':warning?'需关注':received?'已派发':''
      const task=past?t.stepMap.get(last.stepId):s
      const reviewState=type==='review'&&next&&!history&&!running&&!warning
      const desc=past?z.eventName(last):reviewState?pending?pending+' 项待审核':reserved?reserved+' 项已预约':next.status:
        status&&task?z.label(task):!history&&ready()&&!t.raw.paused&&z.questions.some(q=>q.to===id)?'待回复':roleName[type]
      return `<button type="button" class="seat seat-${type} ${lit?'lit':''} ${warning?'attention':''} ${received?'sent':''}" data-person="${h(id)}" data-task="${h(t.id)}" aria-label="${h(z.name(id)+' '+(status||'')+' 查看对话')}" title="${h(z.name(id)+' · '+desc+' · 查看对话')}">
        <span class="emblem">${glyph(type)}</span><span class="seat-text"><strong>${h(z.name(id))}</strong><small>${h(desc)}</small></span>
        ${status?`<span class="seat-light" aria-hidden="true"></span>`:''}</button>`
    }
    const count=[...work.values()].filter(q=>q.approved).length
    const extra=workers.length>shown.length||expanded.has(t.id)
    const path=last?h(z.name(last.from))+' '+icon('arrow',14)+' '+h(z.name(last.to)):''
    const now=history?'回放 '+(history.index+1)+' / '+history.events.length:active.length?'当前':t.state==='done'?'最近交接':'最近记录'
    const title=history?z.eventName(last):active.length?active.map(n=>z.label(n)).join('、'):last?z.eventName(last):t.phase
    const chat=z.questions.at(-1)||z.chats.find(e=>z.lines.includes(e))||z.chats[0]
    const shortcut=(e,type,caption,status)=>`<button class="relation ${type}" data-thread="${h(e.stepId)}" data-person="${h(e.to)}" data-task="${h(t.id)}">
      <span>${h(caption)}</span><b>${h(z.name(e.from))} ${icon('arrow',13)} ${h(z.name(e.to))}</b><small>${h(status)}</small></button>`
    const relation=history?'':(chat?shortcut(chat,'consult',chat.kind==='reply'?'直接回复':'直接咨询',
      !ready()?'历史快照':t.raw.paused?'已暂停':z.questions.includes(chat)?'待回复':'查看对话'):'')+
      (next?shortcut(next,'audit '+next.state,next.via,next.status):'')
    const actor=history||!active.length?path:active.map(n=>{
      const edge=lines.find(e=>e.stepId===n.data.stepId)
      return (edge?h(z.name(edge.from))+' '+icon('arrow',14)+' ':'')+h(z.name(z.owner(n)))
    }).join('、')
    const routeButton=z.routes.length>1&&ready()?`<button class="return-flow" data-replay="${h(t.id)}">${glyph(history?'stop':'play',14)}${history?'停止回放':'回放'}</button>`:''
    return `<article class="panel track team-map ${t.theme} ${history?'history':''} ${animated()?'animate':''}" data-track="${h(t.id)}" aria-label="${h(t.number+' '+t.title)}">
      <div class="track-head"><div class="track-title">${identity(t)}<h2 title="${h(t.title)}">${h(t.title)}</h2>${history?'<span class="replay-label">历史回放</span>':!ready()?'<span class="snapshot">历史快照</span>':flag(t.state,t.state==='done'&&t.raw.phase==='delivery_ready'?'交付就绪':t.label)}
      ${work.size?`<span class="accepted"><b>${count}</b> / ${work.size} 项已通过</span>`:''}</div>
      <div class="quick flow-now"><b>${now}</b><span class="flow-pair">${actor}</span><span class="flow-sub">${h(title)}</span>${routeButton}</div></div>
      <div class="network" data-net="${h(t.id)}">
        <svg class="wires" width="100%" height="100%" aria-hidden="true"></svg>
        <div class="leaders ${z.advisors.length?'with-advisors':''}">${node('user')}${node(project)}
          ${z.advisors.length?`<div class="advisors">${z.advisors.map(node).join('')}</div>`:''}
          ${delivery!==project?node(delivery):''}${node(review)}</div>
        ${shown.length?`<div class="crew col-${Math.min(3,shown.length)}">${shown.map(node).join('')}</div>`:''}
      </div>
      ${relation?`<div class="relations">${relation}</div>`:''}
      <div class="map-footer">${history||active.length?'<span><i></i>'+(history?'回放中':'执行中')+'</span><span class="link-sample">任务流转</span>':last?'<span class="last-sample">最近交接</span>':''}${!history&&reserved?'<span class="booking-sample">预约审核</span>':''}<span class="tip">点击成员查看对话</span>
      ${extra?`<button data-roster="${h(t.id)}">${expanded.has(t.id)?'只看参与者':'全体成员'}</button>`:''}</div>
    </article>`
  }
  function draw(box){
    const t=byId(box.dataset.net)
    if(!t||!box.isConnected)return
    const z=layout(t),rect=box.getBoundingClientRect()
    if(!rect.width)return
    const ports=new Map()
    for(const el of box.querySelectorAll('[data-person]')){
      const b=el.getBoundingClientRect(),l=b.left-rect.left,y=b.top-rect.top
      ports.set(el.dataset.person,{l,t:y,r:l+b.width,b:y+b.height,x:l+b.width/2,y:y+b.height/2})
    }
    const tag='tip-'+[...box.getRootNode().querySelectorAll('.network')].indexOf(box)
    const smooth=points=>{
      const dist=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1])
      const list=points.filter((p,i)=>!i||dist(points[i-1],p)>0.5)
      let path='M'+list[0]
      for(let i=1;i<list.length-1;i++){
        const p=list[i],prev=list[i-1],next=list[i+1]
        const n=Math.min(10,dist(p,prev)/2,dist(p,next)/2)
        const toward=q=>p.map((v,j)=>v+(q[j]-v)*n/dist(p,q))
        path+=' L'+toward(prev)+' Q'+p+' '+toward(next)
      }
      return path+' L'+list.at(-1)
    }
    const wire=(from,to,kind='base',dual=false)=>{
      const a=ports.get(from),b=ports.get(to)
      if(!a||!b||from===to)return ''
      const level=Math.min(a.b,b.b)>Math.max(a.t,b.t)
      const rev=a.y>b.y,first=rev?b:a,last=rev?a:b
      let pts
      if(level){
        const right=b.x>a.x
        const across=[...ports.values()].some(c=>c.x>Math.min(a.x,b.x)&&c.x<Math.max(a.x,b.x)&&c.t<=a.y&&c.b>=a.y)
        const y=Math.max(a.b,b.b)+12
        pts=across?[[a.x,a.b],[a.x,y],[b.x,y],[b.x,b.b+3]]:
          [[right?a.r:a.l,a.y],[right?b.l-3:b.r+3,b.y]]
      }else{
        const diff=last.t-first.b
        const bottom=z.role(rev?from:to)==='worker'
        const upper=z.role(rev?to:from)
        const crewTop=Math.min(...z.shown.map(k=>ports.get(k)?.t??Infinity))
        const low=last.t-crewTop>12
        if(bottom&&upper==='advisor'&&!low&&z.advisors.length===1){
          pts=[[first.x,first.b],[first.x,last.t-11],[last.x+16,last.t-11],[last.x+16,last.t]]
        }else if(bottom&&upper==='worker'&&last.t-first.b>40){
          const side=first.x<=rect.width/2?5:rect.width-5
          pts=[[first.x,first.b],[first.x,first.b+12],[side,first.b+12],[side,last.t-12],[last.x,last.t-12],[last.x,last.t]]
        }else if(bottom&&(low||upper==='advisor')){
          const side=upper==='advisor'?rect.width-5:upper==='review'?8:last.x<=rect.width/2?4:rect.width-4
          const y=upper==='advisor'?first.b+6:['agent','user'].includes(upper)?first.b+12:crewTop-20
          const x=last.x+(upper==='review'?-12:upper==='advisor'?12:0)
          pts=[[first.x,first.b],[first.x,y],[side,y],[side,last.t-10],[x,last.t-10],[x,last.t]]
        }else if(bottom&&['agent','user'].includes(upper)&&z.project!==z.delivery){
          const x=upper==='user'?6:first.l-8
          pts=[[first.x,first.b],[first.x,first.b+14],[x,first.b+14],[x,last.t-18],[last.x,last.t-18],[last.x,last.t]]
        }else if(bottom&&upper==='review'){
          pts=[[first.x,first.b],[first.x,last.t-11],[last.x-12,last.t-11],[last.x-12,last.t]]
        }else{
          const y=first.b+diff/2
          pts=[[first.x,first.b],[first.x,y],[last.x,y],[last.x,last.t]]
        }
        if(rev)pts.reverse()
        pts.at(-1)[1]+=rev?3:-3
      }
      const d=smooth(pts),live=kind==='hot'
      const special=from==='user'&&to!==z.project
      return `<path d="${d}" class="link ${kind}${special?' special-link':''}" ${dual?`marker-start="url(#${tag+kind})"`:''} marker-end="url(#${tag+kind})"/>${live?`<path d="${d}" class="beam" pathLength="100" />`:''}`
    }
    const {project:p,delivery:d,review:r}=z
    const paths=new Map()
    function connect(from,to,kind='base',dual=false){
      if(!from||!to||from===to)return
      const key=JSON.stringify([from,to].sort())
      paths.set(key,{from,to,kind,dual})
    }
    connect('user',p)
    connect(p,d)
    for(const id of z.shown)connect(d,id)
    for(const id of z.advisors)connect(p,id,'advice',true)
    if(!z.checks.length||z.checks.some(c=>!c.direct)||z.routes.some(e=>e.from===r&&e.to===d))connect(d,r)
    if(!z.history){
      for(const c of [...z.checks].reverse())connect(c.from,c.to,c.state==='reserved'?'reserved':
        c.state==='pending'?'pending':c.state==='pass'?'reviewed':'base')
      for(const e of z.chats.slice(0,3).reverse())connect(e.from,e.to,'advice')
      for(const e of z.questions)connect(e.from,e.to,'advice')
    }
    const current=z.lines.length?z.lines:z.last&&!z.active.length?[z.last]:[]
    const colors={base:'#aab7cb',advice:'#8561cd',reserved:'#ce891a',pending:'#4278d3',reviewed:'#87a6cf',hot:z.history?'#8154e6':'#0caa83',recent:'#8f78d3'}
    const arrow=Object.entries(colors).map(([kind,color])=>`<marker id="${tag+kind}" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto-start-reverse" markerUnits="userSpaceOnUse"><path d="M0 0 6 3 0 6Z" fill="${color}"/></marker>`).join('')
    const clash=(a,b)=>current.some(e=>e.from===a&&e.to===b||e.from===b&&e.to===a)
    box.querySelector('.wires').innerHTML='<defs>'+arrow+'</defs>'+
      [...paths.values()].filter(e=>!clash(e.from,e.to)).map(e=>wire(e.from,e.to,e.kind,e.dual)).join('')+
      current.map(e=>wire(e.from,e.to,z.lines.length?'hot':'recent')).join('')
  }
  function conversation(t,id,thread){
    const z=layout(t),who=z.name(id),s=thread?t.stepMap.get(thread):z.selected(id)
    const team=t.raw.team
    const notes=(team?.messages||[]).filter(m=>m.from===id||m.to.includes(id))
    for(const m of t.raw.letters){
      if(m.from!==id&&m.to!==id||!m.text||!m.from||!m.to||
        notes.some(x=>x.kind==='mail'&&x.stepId===m.stepId))continue
      notes.push({kind:'mail',from:m.from,to:[m.to],text:m.text,at:m.createdAt,stepId:m.stepId})
    }
    const titles={assignment:'派工',request:'要求',progress:'进度',answer:'回复',mail:'来信'}
    const sorted=notes.filter(m=>!thread||m.stepId===thread).sort((a,b)=>Date.parse(b.at)-Date.parse(a.at))
    const tasks=id===z.review?z.checks.filter(c=>!thread||c.stepId===thread):[]
    const present=(!ready()?'历史快照 · ':'')+(tasks.length?'审核记录 · '+tasks.length+' 项':
      s?z.label(s)+' · '+s.label:t.state==='done'?'任务已结束':'当前没有执行中的步骤')
    const audit=tasks.map(c=>`<div class="audit-line ${c.state}"><span>${h(z.name(c.from))} · ${h(c.via)}${c.key?' · '+h(c.key):''}</span><b>${h(c.status)}</b></div>`).join('')
    const waiting=ready()&&z.active.includes(s)&&!notes.some(m=>m.stepId===s.data.stepId&&m.from===id&&
      (!z.lines.some(e=>e.stepId===m.stepId)||z.lines.some(e=>e.stepId===m.stepId&&Date.parse(e.at)<=Date.parse(m.at))))
    const cards=sorted.map(m=>{
      const target=m.to.map(z.name).join('、'),step=t.stepMap.get(m.stepId)
      const key=step&&(z.work.get(step.data.stepId)?.key||z.checks.find(c=>c.stepId===step.data.stepId)?.key)
      return `<article class="talk ${m.from===id?'out':'in'}"><header><strong>${h(z.name(m.from))}</strong>${target?icon('arrow',13)+h(target):''}
        <span>${h(own(titles,m.kind,'消息'))}${key?' · '+h(key):''}</span><time>${h(date(m.at,'row').replace('\n',' '))}</time></header>
        <p>${h(m.text).replace(/^#{1,4} (.+)$/gm,'<b>$1</b>').replace(/\*\*([^*\n]+)\*\*/g,'<b>$1</b>').replace(/^- /gm,'• ')}</p></article>`
    }).join('')
    return `<div class="detail-head">${identity(t)}<span>任务对话</span><button data-close aria-label="关闭详情">${icon('close',20)}</button></div>
      <div class="detail-body"><h2 id="detail-title">${h(who)}</h2><p class="chat-status">${h(present)}</p>
        <div class="chat-log">${audit?`<div class="audit-log">${audit}</div>`:''}${waiting&&cards?'<div class="await-reply">本轮还没有公开回复，下面是已有消息。</div>':''}${cards||`<p class="muted">${t.raw.detail==='summary'?'正在读取任务消息…':thread?'这一步还没有公开消息。':team?'该成员在本任务中还没有公开消息。':'暂时无法读取任务消息。'}</p>`}</div></div>
      <div class="detail-foot"><small>本任务公开消息 · 最新在前 · 含摘录</small><button class="secondary" data-close>关闭</button></div>`
  }
  return {map,layout,play,toggle,stop,reset,glyph,draw,conversation}
}
