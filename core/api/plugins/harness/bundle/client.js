window.__ModuleLoader__.load({
  id:'@local/skylore-task-board',
  factory(require) {
    const React = require('react'), h = React.createElement
    const mountBoard = /* BOARD */ null
    const labels = /* LABELS */ {}
    const id = 'skylore-task-board'
    function Icon({size=20}={}) {
      return h('svg',{viewBox:'0 0 24 24',width:size,height:size,'aria-hidden':true,stroke:'currentColor',fill:'none',strokeWidth:1.8},
        h('path',{d:'M6 7v10m0-5h7q5 0 5-5m-5 5q5 0 5 5M18 2l3 3-3 3-3-3zM15.5 17h5v5h-5z'}),
        h('circle',{cx:6,cy:5,r:2.5}),h('circle',{cx:6,cy:19,r:2.5}))
    }
    async function request(message,signal) {
      const response = await fetch('/api/skylore-board',{
        method:'POST',credentials:'same-origin',mode:'same-origin',cache:'no-store',redirect:'error',
        headers:{'Content-Type':'application/json'},body:JSON.stringify(message),
        signal:signal ? AbortSignal.any([signal,AbortSignal.timeout(30000)]) : AbortSignal.timeout(4000),
        keepalive:message.op === 'close'
      })
      if (!response.ok) throw Object.assign(Error('BOARD_UNAVAILABLE'),{status:response.status})
      return response.json()
    }
    function connect(element,showList,setKey,status,docked,shown) {
      let current, key = '', disposed = false, retry, catalog, previous, desired = [], disconnected = false, canRemember = false
      const ui = mountBoard(element,{docked,onSelection:tasks => {
        desired = tasks
        return enqueue('select',tasks)
      }})
      const fresh = p => !disposed && current === p && !p.controller.signal.aborted
      function end() {
        clearTimeout(retry)
        if (!current) return
        const p = current
        current = null
        p.controller.abort()
        void request({op:'close',panel:p.panel}).catch(() => {})
      }
      function accept(p,reply) {
        if (!fresh(p) || !reply.view || reply.version <= p.version) return
        if (previous && previous.projectId !== reply.view.projectId) {
          desired = []
          disconnected = false
          ui.loading()
        }
        p.version = reply.version
        const view = reply.view
        if (disconnected && !view.gaps.includes('history_incomplete')) view.gaps.push('history_incomplete')
        if (!ui.update(view,{live:reply.live === true && !disconnected})) throw Error('INVALID_VIEW')
        previous = view
        status('')
      }
      function failed(p,error) {
        if (!fresh(p)) return
        if (previous) disconnected = true
        end()
        if (previous) ui.update({...previous,connection:'offline'})
        else ui.fail()
        if (error?.status === 404 || error?.status === 503) { status('unavailable'); return }
        status('lost')
        retry = setTimeout(() => start(key),2500)
      }
      function enqueue(op,tasks) {
        const p = current
        if (!p?.version) return
        p.queue = p.queue.then(async () => {
          if (!fresh(p)) return
          const value = await request({op,panel:p.panel,...(tasks ? {tasks} : {})},p.controller.signal)
          accept(p,value)
        }).catch(e => failed(p,e))
        return p.queue
      }
      async function start(next,op='open') {
        if (disposed) return
        end()
        if (key !== next) {
          previous = null
          disconnected = false
          desired = []
          ui.loading()
        }
        key = next
        setKey(next)
        if (!key || document.hidden || !shown) { status(''); return }
        if (!previous) { ui.loading(); status('loading') }
        const p = current = {panel:crypto.randomUUID(),controller:new AbortController(),version:0,queue:Promise.resolve()}
        try {
          const initial = await request({op,panel:p.panel,workspace:key},p.controller.signal)
          if (!fresh(p)) return
          const restore = previous && previous.projectId === initial.view?.projectId
          if (restore) desired = desired.filter(k => initial.view.tasks.some(t => t.taskId === k))
          // Restore the selected map and its detail atomically on deliberate re-open.
          if (restore && desired.length) {
            const data = await request({op:'select',panel:p.panel,tasks:desired},p.controller.signal)
            accept(p,{...data,live:false})
          } else accept(p,initial)
          while (fresh(p)) {
            const frame = await request({op:'next',panel:p.panel,after:p.version},p.controller.signal)
            accept(p,frame)
          }
        } catch (e) { failed(p,e) }
      }
      async function load() {
        if (disposed || !shown || document.hidden) return
        catalog?.abort()
        const controller = catalog = new AbortController()
        try {
          const result = await request({op:'list'},controller.signal)
          if (disposed || controller.signal.aborted) return
          showList(result.workspaces)
          canRemember = result.canRemember === true
          const next = result.workspaces.find(w => w.key === key)?.key || result.selected || ''
          void start(next)
          if (!result.workspaces.length && !disposed) status('missing')
        } catch {
          if (!disposed && !controller.signal.aborted) status('disconnected')
        }
      }
      function suspend() {
        catalog?.abort()
        end()
        if (previous) ui.update({...previous,connection:'offline'})
      }
      function visible() {
        if (document.hidden || !shown) suspend()
        else if (!current) void load()
      }
      document.addEventListener('visibilitychange',visible)
      window.addEventListener('pagehide',suspend)
      window.addEventListener('pageshow',visible)
      void load()
      return {
        setShown(value) {
          if (shown === value) return
          shown = value
          visible()
        },
        choose:next => void start(next,canRemember?'choose':'open'),
        refresh:() => current?.version ? enqueue('refresh') : void load(),
        destroy() {
          disposed = true
          catalog?.abort()
          document.removeEventListener('visibilitychange',visible)
          window.removeEventListener('pagehide',suspend)
          window.removeEventListener('pageshow',visible)
          end()
          ui.destroy()
        }
      }
    }
    return {
      inject:['slots','layout','locale','sidebarRight','sidebarRightTabs'],
      apply(ctx) {
        const t = key => ctx.locale.resolveText({zh:labels.zh[key],en:labels.en[key]})
        function Panel({docked=false,visible=true}) {
          const target = React.useRef(null), driver = React.useRef(null)
          const [workspaces,setList] = React.useState([]), [selected,setKey] = React.useState('')
          const [message,status] = React.useState('loading')
          React.useEffect(() => {
            const subscription = driver.current = connect(target.current,setList,setKey,status,docked,visible)
            return () => { driver.current = null; subscription.destroy() }
          },[docked])
          React.useEffect(() => { driver.current?.setShown(visible) },[visible])
          const control = {font:'inherit',color:'inherit',background:'transparent',borderRadius:8,
            padding:'6px 10px',border:'1px solid color-mix(in srgb, currentColor 20%, transparent)',cursor:'pointer'}
          return h('section',{'data-skylore-panel':'','data-skylore-docked':docked || undefined,
            style:{height:'100%',width:'100%',minWidth:0,minHeight:0,boxSizing:'border-box',color:'inherit',
              ...(docked ? {display:'flex',flexDirection:'column',overflow:'hidden'} :
                {overflow:'auto',paddingTop:'var(--dsh-frame-top-clearance, 48px)'})}},
            h('div',{style:{display:'flex',alignItems:'center',gap:8,padding:docked?'6px 12px':'8px 16px',flexWrap:docked?'nowrap':'wrap',fontSize:13}},
              workspaces.length>1 && h('span',{style:{fontWeight:550,whiteSpace:'nowrap'}},t('project')),
              h('select',{'aria-label':t('workspace'),value:selected,style:{...control,maxWidth:'100%',minWidth:0,flex:docked?1:undefined},
                onChange:e => driver.current?.choose(e.target.value)},
                h('option',{value:''},t('choose')),
                ...workspaces.map(w => h('option',{key:w.key,value:w.key},w.label))),
              h('button',{style:control,onClick:() => driver.current?.refresh()},t('refresh')),
              !docked && h('span',{style:{fontSize:12,opacity:.75}},t('hint')),
              !docked && h('button',{style:{...control,marginInlineStart:'auto'},onClick:() => ctx.layout.selectPanel(null)},t('close'))),
            message && h('p',{role:'status',style:{padding:'0 20px',fontSize:13}},t(message)),
            !selected && !message && h('p',{style:{padding:'0 20px'}},t('choose')),
            h('div',{ref:target,hidden:!selected,'data-skylore-board':'',style:docked?{flex:1,minHeight:0,overflow:'hidden'}:undefined}))
        }
        const typeId = '@local/skylore-task-board'
        function Dock({useTabInfo}) {
          const {tab} = useTabInfo()
          return h(Panel,{docked:true,visible:tab.visible !== false})
        }
        function TabTitle({useTabInfo}) {
          const {tab} = useTabInfo()
          return h(React.Fragment,null,h(Icon,{size:16}),tab.title)
        }
        function toggleBoard() {
          const side = ctx.sidebarRight
          if (side.isExpanded() && side.active()?.kind === id) return side.toggleExpanded()
          const tab = side.tabsIn(side.mounted.getSnapshot()).find(item => item.kind === id)
          if (!tab) return side.openTab(id)
          if (!side.isExpanded()) side.toggleExpanded()
          side.focus(tab.id)
        }
        function HeaderButton() {
          return h('button',{type:'button','data-skylore-toggle':'',onClick:toggleBoard,
            'aria-label':t('toggle'),title:t('toggle'),style:{display:'inline-flex',alignItems:'center',
              gap:5,padding:'0 9px',height:28,fontSize:12,fontWeight:550,color:'inherit',
              cursor:'pointer',background:'color-mix(in srgb, #6983ff 12%, transparent)',
              border:'1px solid color-mix(in srgb, #6983ff 20%, transparent)',borderRadius:8,WebkitAppRegion:'no-drag'}},
            h(Icon,{size:16}),'Skylore')
        }
        ctx.effect(() => ctx.sidebarRightTabs.register({
          id:typeId,kind:id,priority:'extension',title:() => 'Skylore',keepMounted:true,
          guide:[{id:'board',order:35,title:() => t('board'),description:() => t('guide'),icon:Icon}]
        }),'Skylore right tab')
        function slot(name,options,view) {
          ctx.effect(() => ctx.slots.inject(name,() => ctx.slots.register({name,...options},view)),'Skylore '+name)
        }
        slot('sidebar.right.pane.tab',{key:typeId},Dock)
        slot('sidebar.right.pane.tab.title',{key:typeId},TabTitle)
        slot('conversation.session.header.utilities',{id,order:-15},HeaderButton)
        slot('main',{key:id},Panel)
        slot('sidebar.panellist',{id,order:11,label:() => t('board')},Icon)
      }
    }
  }
})
