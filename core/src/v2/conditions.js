'use strict'
// Confirmation requirements are facts about the source contract, never grants.
// Retain input locations and digests. The original text stays in the inbox,
// brief or change record and is checked again whenever a ruling is used.
const {digest,need}=require('./common')
const valid=x=>need(x,'STALE_SUBMISSION')
const approval=/确认|批准|同意|审核|审批|拍板|点头|签[署字批收]|认可|过目|首肯|许可|授权|放行|接受|把关|核准|审定|说了算|批复|核可|准许|允许|答应|复核|认定|审阅|验收通过|签核|盖章|保留.{0,10}决定权|approve|approval|confirm|consent|signoff|permission|greenlight/u
const person=/用户|本人|我(?!们的系统)|需求方|委托方|甲方|发起人|客户|业主|提单人|楼主|my|user|customer|client/u
const design=/设计|方案|提案|定稿|实施|生效|开工|开发|动工|执行|编码|动手|动代码|写代码|design|proposal|implement/u
const gate=/必须|务必|须|需|待|先|再|才能|才可|方可|之后|后才|后方|不得|不准|不可|禁止|除非|才允许|未经|未获|等到|通过后|before|until|required/u
const normalize=text=>text.normalize('NFKC').toLowerCase().replace(/[\s\u200b-\u200f\ufeff]/gu,'')
// In a completion dependency, 放行 names the scheduling of the successor.
// Mask only that verb in the matching view. Keep independent approval clauses
// and any named approver intact, including when no comma separates the two.
function conditionText(raw){
  const order=/(^|[,。;!?])(?:请)?(?:先?完成[\p{L}\p{N}_.-]{1,80}?(?:之?后)?|[\p{L}\p{N}_.-]{1,80}?完成之?后),?(?:再|才|才能|方可)(?:自动)?放行(?=[\p{L}\p{N}_])/gu
  return normalize(raw).replace(order,phrase=>{
    const prefix=phrase.slice(0,-2)
    return person.test(prefix)||approval.test(prefix)||/您|你|审批人|经理|负责人|由|人工|手动|通知|指令/u.test(prefix)
      ?phrase:prefix+'接续'
  })
}
function assess(raw){
  // Classify authority, action and gate independently of word order. A scoped
  // filename acknowledgement and manager-only decisions are not user grants.
  const source=conditionText(raw)
  // Resolve an explicit issuer before interpreting a quoted word as a label.
  for(const part of source.split(/[。！？!?;；]/u)){
    if(delegated(part))continue
    if(/(?:等|待|等到)(?:我|用户|本人)(?:先|再|来)?(?:确认|批准|同意)(?:$|[,。]|后|再|才)/u.test(part)&&
      !/无需|不用|不必|不需要/u.test(part))return 'required'
    if(/[“"「『‘]/u.test(part)&&/(?:我|本人|用户)(?:本人|亲自)?(?:说出?|发出?的|喊|通知)/u.test(part)&&
      /(?:才|再|方)(?:可|能|允许|准许|开始|动手|实施|执行|开工|启动)/u.test(part)&&startAuthority(part)==='required')return 'required'
  }
  const text=source.replace(signalLabel,'字段')
  let result='none'
  for(let part of text.split(/[。！？!?;；]/u)){
    if(!part||part.includes('经理')&&delegated(part))continue
    // A prohibition applying while an existing review is pending does not
    // appoint an additional approver. Keep explicit actors in all clauses.
    if(!person.test(part)&&/^(?:(?:退回|暂缓|否决|待确认|未定稿|未通过)(?:或|、|和|及)?)+(?:时|期间)(?:不得|禁止|不能)(?:实施|执行|开发|开工)$/u.test(part))continue
    part=part.replace(/(?:^|,)(?:本版|当版|当前)?(?:设计|方案|提案)?(?:用户|我|本人)?(?:无需|无须|不需要|不用|不必)(?:再|另行|额外|由|经)*(?:用户|我|本人)?(?:本人|亲自|另行|再次|额外)*(?:确认|批准|同意|签字)/gu,'')
      .replace(/(?:只|仅)确认(?:增加|新增|添加)(?:这项|该项)?(?:条件|前提)[,、]?(?:设计稿尚未提交[,]?)?(?:未批准设计)?$/gu,'')
      .replace(/(?:用户|我|本人)?(?:只|仅)?(?:同意|确认|批准)(?:采用|变更|修改|补充|新增|使用|更改|调整|输出|导出|的)*文件名/gu,'文件名')
      .replace(/(?:项目)?经理(?:明确|负责|最终|单独|单方|自行|直接|独立|完成|再次)*(?:确认|批准|同意|审核|审批|拍板|定稿|审定|签字|核准)/gu,'经理')
    // Resolve the approving party before filtering UI labels. In '由我确认页面'
    // the page is the object of an approval, even when its name is also a control.
    const party=part.replace(/用户(?:界面|体验|中心|头像|账号|表单|列表|登录|点击|操作|手册)/gu,'')
    const actor=person.test(party)
    const start=startAuthority(party)
    if(start==='required')return start
    if(start==='uncertain')result=start
    // A check of a named field does not reserve approval of the whole job.
    if(!start&&lastField(part)&&/核对|确认/u.test(part)&&
        !/批准|授权|同意|决定|指令|否决权|另行通知|等我|待核实|未明确|待定|尚不明确|答复|回复|指示|做主|定夺/u.test(part)&&
        questionScope(part,work.test(part))==='none')continue
    if(actor&&approval.test(part))return 'required'
    if(actor&&(design.test(part)||gate.test(part))&&
      /(?:经|由|交给|交由|等|待|须|给|让|过)(?:我们|我|用户|本人|客户|委托方|甲方)(?:本人|亲自|先|来)?(?:看|审|过|定|核|选|检查|验收|签|决定|把关)|(?:我|用户|本人|甲方|客户)(?:亲自|本人|自己)?(?:来定|来审|决定|定夺|敲定|拍板|把关|来选|看了|看完|看过|确认)/u.test(part))return 'required'
    if(!actor)part=part.replace(/确认(?:按钮|框|对话框|文案|弹窗)/gu,'控件').replace(/(?:独立|交付|代码)审核/gu,'复审')
    if(/(?:用户|我|本人).{0,16}(?:确认权|否决权|决定权|审批权|签字权)|交(?:给|由)(?:用户|我|本人)(?:来)?(?:定|看|审|决定)|等(?:待)?(?:用户|我|本人)(?:的)?(?:回复|答复|指示|指令|许可|通知)/u.test(part))return 'required'
    const action=approval.test(part),scope=design.test(part),limit=gate.test(part)
    if(actor&&(scope||limit)&&/最后决定|做主|决定权|等我|说可以|说行|看稿|看过|看完|答复|过了|再说|反馈|审阅|检查过|验过|验收后/u.test(part))return 'required'
    if(action&&(scope||limit)||
      scope&&/(?:谁|哪一方|尚不明确|尚未明确|待核实|未授权|另行通知|待定|另议|未获准|通过才|待审)/u.test(part))result='uncertain'
  }
  return result
}
function declaration(meta){
  if(!Object.hasOwn(meta,'designConfirmation'))return 'unspecified'
  return ['none','required','uncertain'].includes(meta.designConfirmation)?meta.designConfirmation:'uncertain'
}
// Only an unqualified delegation can answer an authority question without
// a later confirmation. A second clause reserving a user check is not a waiver.
function delegated(text){
  const parts=normalize(text).replace(/[。.!]$/u,'').split(/[,。;]/u)
  const waiver=/^(?:无需|不必|不用|不需要)(?:用户|我|本人)?(?:再次|再|另行)?(?:确认|批准)$/u
  const assigned=v=>managerAuthority.test(v.replace(quotedOrder,'$1'))
  if(parts.length===1)return assigned(parts[0])||waiver.test(parts[0])
  return parts.length===2&&parts.some(assigned)&&parts.some(v=>waiver.test(v))
}
// An approval can have its own object on either side. Never discard a whole
// question because a format word also occurs in the work to be authorized.
const activity=/开工|动工|实施|开发|实现|生效|执行|动手|编码(?!方式)|写代码|上线|落地|implement|takeeffect/u
const onset=/开始|启动|着手|start/u
// A job or unit name is a noun, regardless of the qualifiers preceding it.
// Keep looking for the predicate in "本项目开发团队开发…" after the noun.
const roleHead=/团队|小?组(?!件)|部(?!分)门?|中心|人员|工程师|同事|负责人/u
const work=new RegExp('(?:'+activity.source+'|'+onset.source+')(?!'+roleHead.source+')','u')
const confirmation=new RegExp('('+approval.source+'|决定|定夺|敲定|签名|验收|核对|过审|审查|看稿|看过|看完|sign[-_]?off)','u')
const attribute=/(?:(?:设计稿?|方案|提案|原型)(?:中|里)?的?)?(?:导出|输出|保存)?(?:文件名称?|扩展名|后缀|格式|编码方式|字符集|分隔符|列名|字体|字号|颜色|控件)/gu
// A noun modifier can itself contain an action or prepositional phrase.
// Only protect it together with its field head, up to a clause boundary.
// Keep a field qualifier between 的 and the head in either word
// order. The phrase cannot cross a pause or another relative clause.
const qualifier=/[^,:的]*?/u
const qualifiedField=new RegExp('^([^,:]+?的'+qualifier.source+')'+attribute.source,'u')
const fieldLabel=/^(?:[a-z0-9._+-]+|默认|自定义|当前|原有|现有|(?:新|旧|本|上|下)(?:版本?)?)$/u
const workHead=new RegExp('^(?:进行|开展)?(?:'+work.source+')','u')
// A condition and its consequence are separate even if the latter has
// no known work verb. A time clause may also precede the confirmation.
const consequence=/才|方(?=能|可|有权)|不得|不准|禁止/u
const sequence=/^[,:]?(?:[之以然随]后|后|再)/u
// A numeral needs a unit ("后两批"), just as a unit needs its numeral.
// Neither "后一起…" nor "后批量…" starts a numbered noun phrase.
const numbered=/[一二两三四五六七八九十几数多\d]+(?:个|版|轮|期|批|阶段|周期)/u
const timeModifier=new RegExp('^(?:[之以随]?后(?:的|续|期|面的|版|阶段|周期|'+numbered.source+')|再下)','u')
const deadline=/(?:之|以)?前(?=[,:]|是否|是不是|必须|应|先|需|须|要|请|由|经|$)/u
const workObject=/针对|对|把|围绕|就/u
// A feature word used to qualify an actor is not a feature being approved.
const feature=/(?:功能|模块|组件|服务|特性|工具|接口|插件|能力)(?![端侧方])/u
const value=/utf-?8|csv|pdf/u
const literal=new RegExp('^(?:为|使用|用|以)?(?:'+value.source+')$','u')
const designObject=/设计|方案|提案|原型|草稿|图稿|蓝图|design|proposal|prototype/u
const lastField=text=>Array.from(text.matchAll(attribute)).at(-1)
const timeAdjunct=new RegExp('(?:在)?(?:'+work.source+')(?:之)?前','gu')
const participant=new RegExp(person.source+'|您|你|贵方|委托人|you','gu')

// Recognize a local start signal, not any mention of a user and work in
// the same sentence. Quote marks delimit the command, not the actor. Keep
// pauses between clauses intact and allow a colon only at a speech boundary.
const principal='(?:'+person.source+'|您|你|贵方|委托人)'
const speakerRole=principal+'(?:本人|亲自|自己|单独|最终|明确|来)*'
const issue='(?:发出?|发来|下达|给出|发送|签发)'
const speech='(?:说出?|通知|指示|下令|发话|喊)'
const choice='(?:决定|定夺|拍板):?(?:是否要?|能否|何时|什么时候|可否)?'
const modifier='(?:现在|立即|马上|正式|直接|可以|允许|准许|开始|着手|继续|重新|先行)'
const actionHead='(?:'+work.source+')'
const launch=modifier+'*'+actionHead
// 开始日期 and 开工指令列名 are labels. A quote around just the
// predicate or the complete order does not change who issues it.
const label='(?!(?:的)?(?:日期|时间列|按钮|字段|标题|标签|文案|'+attribute.source+'))'
const orderMode='(?:书面|口头|明确)'
const orderName='(?:'+modifier+'|'+orderMode+')*'+actionHead+'(?:的)?(?:'+orderMode+'|正式)*(?:指令|指示|通知|命令|口令|信号)'
const order=orderName+label
// A quoted name immediately qualifying a column, format or button is a
// field label. Replace only that name; an independent gate stays visible.
const quote=/["'“”‘’「」『』《》〈〉«»‹›\u0060]/gu
const quotedOrder=new RegExp(quote.source+'('+orderName+'|'+launch+')'+quote.source,'gu')
const signalLabel=new RegExp(quotedOrder.source+'(?=(?:的)?(?:按钮|字段|'+attribute.source+'))','gu')
const byUser=speakerRole+'(?:的)?(?:'+issue+'(?:的)?)?'
const receive='(?:收到|接到|得到|等候|等待|等到|未获)'
const ownOrder=new RegExp(byUser+':?'+order,'u')
const waitOrder=new RegExp('(?:'+receive+'|'+issue+'):?'+order,'u')
// In direct speech the closing quote itself ends the instruction. The
// next word can be any executor, not necessarily a time or result marker.
const signalEnd='(?=$|'+quote.source+'|[,:.]|[之以然]?后|才|方|再|时|就|并)'
const sayStart=new RegExp(speakerRole+'(?:'+speech+'|'+issue+')[:,]?'+quote.source+'*'+launch+'(?:吧|了)?'+signalEnd,'u')
const decideStart=new RegExp(speakerRole+choice+':?'+launch+label,'u')
const instructed=new RegExp(receive+byUser+':?'+launch+'(?=之后|后|才|方|[,.:]|$)','u')
// A delegation must cover the entire statement. Do not swallow a second
// clause reserving the user's own start signal.
const managerRole='(?:(?:我|本人)?(?:明确)?(?:授权|同意|委托|交由|交给|仅由|只需|由|请))?(?:项目)?经理(?:自行|直接|独立|全权|最终|负责|单独|来)?'
const managerDecision='(?:批准|确认|定稿|拍板|决定)(?:当前|本版)?(?:设计|方案|提案)?(?:即可|就行|定稿)?'
const managerAuthority=new RegExp('^'+managerRole+'(?:'+managerDecision+'|(?:'+choice+launch+'|'+issue+order+')(?:即可|就行)?)$','u')
function startAuthority(part){
  if(!work.test(part))return
  // Only the matching view is folded. Never digest or persist this view.
  const signal=part.replace(quote,'')
  if(sayStart.test(part)||decideStart.test(signal)||ownOrder.test(signal)||instructed.test(signal))return 'required'
  if(gate.test(signal)&&waitOrder.test(signal))return 'uncertain'
}

// A leading time word may qualify a noun. Protect it only together with
// a field in the same phrase, never across a pause or a result marker.
function consequenceAt(text){
  const result=text.search(consequence)
  if(!sequence.test(text)||/^后[缀端台]/u.test(text))return result
  const modifier=timeModifier.exec(text)
  if(modifier){
    const phrase=text.slice(modifier[0].length,result<0?undefined:result).split(/[,:]|再(?!次)/u,1)[0]
    if(lastField(phrase))return result
  }
  return 0
}

// Keep an object local to its confirmation. A task clause can itself have
// a qualified object ("适配客户指定的格式"). That relative clause alone
// does not turn the whole task into the topic of a later confirmation.
const purpose=/为了?|以便|以期|旨在/u
const assignsValue=/(?:设[置定]?|[改转变]换?|作|成|认)$/u
const projectModifier=/(?:为|给|供|针对)([^,:]*?)项目/u
const projectField=new RegExp('(?:为|给|供|针对)[^,:]*?项目[^,:]*?的'+qualifier.source+attribute.source,'gu')
// These transitive predicates can take an entire qualified field as
// their object. They are local to the noun analysis, not start events.
const fieldAction=/适配|兼容|支持|迁移|切换|转换|替换|改用|沿用|采用|启用|使用|导入|读取|解析|写入|生成|调整|修改|更新|变更|更换|统一|合并|校验|验证|接入|对接|试用|保留|优化|加密|本地化|处理/u
const operation=new RegExp('(?:'+work.source+'|'+fieldAction.source+')','u')
const selection=/(?:[选指拟约设规确制]定|[采沿选使]用|选择|配置|设置|选出|推荐|建议)的/u
// A unit is a single subject. Match the head before looking for any
// predicate, including in the modifier of a field after the check.
// An outer task can still take that whole unit's recommendation as object.
const intent=/需(?!求)|须|计划|准备|打算|将|拟(?!定)|有意|应当|想要|正在/u
// A short actor can govern another unit's recommendation without a modal.
// Keep a domain qualifier attached to its own unit ("后端数据处理团队").
// When the actor and the unit are separated by a predicate, leave that
// predicate outside the name, even if it isn't in the action vocabulary.
const shortActor=/^[^,:的]+?[端侧方](?!案)/u
const unitDomain=new RegExp('(?:'+feature.source+'|'+attribute.source+'|数据|系统|应用|业务|平台|安全|技术|产品|项目|用户|网络|算法|通用|专用)','u')
const nameSuffix=new RegExp('(?:'+intent.source+')$','u')
const speaker=/^(?:[你您我他她咱]们?|本方|大家)/u
const specialization=new RegExp('^(?:'+activity.source+')$','u')
// Instrument, direction or change of state before the field owner. These
// forms can introduce a task even when the actor has been omitted.
const governsField=/^(?:按(?:照)?|依(?:照|据)?|以(?!前|后)|用|把|[移删去清剔排解]除|[停启弃改选沿采使禁试套]用)/u
// In a direct 确认, a department may itself qualify the actor's unit.
// Match the whole specialty, never a suffix of an outer predicate:
// 后端合规团队 vs 后端撤下合规团队. 核对 accepts arbitrary unit names.
const department=/^(?:合规|风控|审计|财务|法务|人事|行政|运营|研发|测试|运维|质检|质量|采购|生产|销售|客服|售后|预算|资源|权限)(?:管理|保障|支持|规划|调配|计划|准备|审计)?$/u
function hasObject(predicate,relative,scope){
  if(!predicate||!selection.test(relative))return false
  if(predicate.search(unitDomain)===0||specialization.test(predicate))return false
  if(governsField.test(predicate)||predicate.search(fieldAction)===0)return true
  // With a separate actor and an approval before work, retain an
  // unfamiliar predicate governing the recommending unit and its field.
  if(scope==='confirm')return !department.test(predicate)
  return scope==='approval'
}
function subjectEnd(text,scope='field'){
  const head=roleHead.exec(text)
  const prefix=head?text.slice(0,head.index):text
  if(!head)return Math.max(0,prefix.search(intent))
  const end=head.index+head[0].length
  const relative=text.slice(end)
  const actor=(shortActor.exec(prefix)||speaker.exec(prefix))?.[0]||''
  // A modal directly adjoining the head can be a nominal suffix. If
  // it introduces work, the whole following unit is already an object.
  const body=prefix.replace(nameSuffix,'')
  const modal=intent.exec(body)
  if(modal&&(!modal.index||modal.index===actor.length||scope==='approval'||
      body.slice(modal.index+modal[0].length).search(operation)===0))return modal.index
  if(purpose.test(prefix))return 0
  // Without a separate actor the prefix can be the entire unit name.
  // An inferred task requires both an actor and a following recommendation.
  if(hasObject(body.slice(actor.length),relative,actor?scope:'field'))return actor.length
  // In "适配开发团队推荐的…" the outside action is not part of
  // the name. Keep it when it governs a further qualified subject.
  const outer=operation.exec(prefix)
  if(outer&&outer[0]!==prefix){
    const rest=prefix.slice(outer.index+outer[0].length)
    // Coordinated names can contain several actions. Otherwise a
    // predicate followed by another unit's modifier keeps its object.
    if(outer.index===0||operation.test(rest)&&!/[和与及、]/u.test(rest))return 0
  }
  return end
}
function fieldPredicate(modifier,scope='field'){
  const split=modifier.lastIndexOf('的')+1
  if(split){
    const relation=modifier.slice(0,split),label=modifier.slice(split)
    if(fieldLabel.test(label)||selection.test(relation)&&!work.test(label)&&!intent.test(label))
      modifier=relation
  }
  modifier=modifier.slice(subjectEnd(modifier,scope))
  // Exclude a project name (possibly containing 开发 or 设计), but
  // not a predicate before a project-qualified object. "为适配项目…"
  // introduces a purpose, "为项目适配…" introduces a beneficiary.
  const project=projectModifier.exec(modifier)
  if(!project)return modifier
  const leading=fieldAction.exec(project[1])
  if(leading?.index===0&&leading[0]!==project[1])return modifier
  return modifier.slice(0,project.index)+modifier.slice(project.index+project[0].length)
}
// Only a nominal time/edition binds to a recommendation. A wildcard
// before 版本 would also swallow the entire task leading up to it.
const periodName=/再?(?:第|前|后|上|下|本|当|新|旧|历|现|后续|当前|最新|[以之][前后]的?)?(?:[一二两三四五六七八九十几数多]+|v?[\d.]+)?个?(?:版本?|阶段|批次|年度|期|轮|次|项目)/u
const attribution=new RegExp('^(?:由|为|给|供|经|针对)?(?:'+participant.source+'|'+periodName.source+')?(?:已|曾|共同|统一|重新|最终|再次|商议后|所)*'+selection.source+'$','u')
function nominalTopic(modifier,prerequisite,scope){
  const permission=scope!=='field'
  const phrase=fieldPredicate(modifier,scope)
  if(!phrase)return true
  const prep=phrase.search(purpose)
  if(prep>=0&&!assignsValue.test(phrase.slice(0,prep))){
    // 为 may also introduce the recipient of a qualified field.
    const tail=phrase.slice(prep+1)
    if(phrase[prep]!=='为'||!phrase.endsWith('的')||tail.search(operation)===0||tail.search(designObject)===0)return false
  }
  // Examine the outer clause before looking at the inner recommendation.
  if(prerequisite&&intent.test(phrase))return false
  // The initial subject is already gone. A remaining unit belongs to
  // the object of the task. Its name cannot turn the task into a field.
  if(permission&&roleHead.test(phrase))return false
  const verb=operation.exec(phrase)
  if(!verb){
    if(!prerequisite||fieldLabel.test(phrase))return true
    if(prep>=0&&assignsValue.test(phrase.slice(0,prep))&&phrase.endsWith('的'))return true
    // A relative description can end in 的 without naming any known
    // verb. A task with a qualified object is still a separate clause.
    if(!phrase.endsWith('的'))return false
    if(permission)return phrase==='的'||fieldLabel.test(phrase.slice(0,-1))||
      attribution.test(phrase)||feature.test(phrase)&&!subjectEnd(modifier)
    const owner=phrase.replace(/^(?:由|为|给|经|供|针对)/u,'').search(participant)
    return owner<=0&&!roleHead.test(phrase)
  }
  const object=phrase.slice(verb.index+verb[0].length)
  // In "团队采用的格式" the verb modifies the field itself. In
  // "团队适配系统采用的格式" the outer verb governs the whole noun
  // phrase. Neither its adjectives nor the speaker's modality matter.
  if(/^(?:过|好|后|完成)?的/u.test(object)){
    const owner=phrase.slice(0,verb.index)
    if(permission&&(roleHead.test(owner)||/(?:版本?|阶段|批次|年度)$/u.test(owner)||owner.search(participant)>0))
      return attribution.test(phrase)
    return true
  }
  // A preceding adverb may qualify the choice itself (统一选择的).
  if(verb[0]==='统一'&&object.search(selection)===0)return true
  // The field can be a property of a named feature, not its deliverable.
  return work.test(verb[0])&&!onset.test(verb[0])&&object.endsWith('的')&&feature.test(object)
}
// Both 需要您确认 and 需要由您确认 can reserve approval. A direct
// 确认 can also take an ordinary field as its topic. Resolve that
// ambiguity at the owner, independently of who grants permission.
// Read up to the first work predicate, not just the last word in the
// complement. Its own object or a following verb ("我们开始实施导出")
// need not be part of the subject. A relative clause naming a field,
// e.g. "我们开发的导出格式", still belongs to the field check.
function permitsWork(verb,right){
  if(verb==='核对'||consequenceAt(right)===0)return false
  const clause=right.split(/[,:]/u,1)[0]
  const action=work.exec(clause)
  if(!action)return false
  const prefix=clause.slice(0,action.index),tail=clause.slice(action.index+action[0].length)
  // In 确认团队再开发 the action follows the check, outside its object.
  if(verb==='确认'&&prefix.endsWith('再'))return false
  if(lastField(prefix)||/的/u.test(prefix)||/^(?:之|以)?前/u.test(tail))return false
  if(lastField(tail)&&/的/u.test(tail)&&fieldComplement('',clause))return false
  const subject=prefix.replace(/^(?:让|由)/u,'').replace(/(?:现在|就|正式|立即|马上|直接|可以|先行|先|再|继续|着手|准备)+$/u,'')
  return !subject||speaker.test(subject)||shortActor.test(subject)||roleHead.test(subject)
}
function confirmationScope(verb,after,right,boundary,permit){
  if(verb==='核对')return 'field'
  if(permit)return 'approval'
  if(boundary<0&&!deadline.test(after)&&!/^为前提/u.test(right))return 'field'
  if(verb==='确认'&&approver(after)&&!/[经由]/u.test(after))return 'confirm'
  return 'approval'
}
function confirmationContext(left,verb,right,workContext){
  const field=lastField(left)
  if(!field){
    // People named only in a purpose clause do not grant permission.
    return left.replace(/[^,:]+(?=[,:])/gu,part=>
      purpose.test(part)&&!gate.test(part)&&!designObject.test(part)?'':part)
  }
  const before=left.slice(0,field.index),after=left.slice(field.index+field[0].length)
  const modifier=before.split(/[,:]/u).at(-1)
  // Both 再 and 后再 can connect authorization to work. Only a field
  // owned by this check may make it a detail instead of an approval.
  const boundary=consequenceAt(right)
  const prerequisite=deadline.test(after)||boundary>=0||/^为前提/u.test(right)||workContext&&gate.test(after)
  const permit=permitsWork(verb,right)
  const scope=confirmationScope(verb,after,right,boundary,permit)
  if(!permit&&nominalTopic(modifier,prerequisite,scope))return left
  // Preserve an approver before a purpose or time clause, and the local
  // question after the work object, including any explicit deadline.
  const at=before.lastIndexOf('在')
  const start=at>=0&&deadline.test(after)?at:before.search(purpose)
  return (start<0?'':before.slice(0,start))+after
}

// The head of "导出功能的格式" is a field. In "格式转换功能" the
// field merely qualifies the feature. A work verb also governs its own
// object, independently of the words connecting it to the approval.
function fieldTopic(left){
  const field=lastField(left)
  if(!field)return false
  const before=left.slice(0,field.index),after=left.slice(field.index+field[0].length)
  // A topical action ("开始…新的格式") can be the thing that needs
  // permission. The adjective before the field does not end the action.
  const phrase=fieldPredicate(before.split(/[,:]/u).at(-1))
  const action=onset.test(phrase)||work.test(phrase.split('的').at(-1))
  if(workHead.test(after)||action)return false
  // Allow the approver, modality and a time adjunct between topic and verb.
  // A statement about a prior setting cannot supply the next verb's object.
  const link=after.replace(timeAdjunct,'').replace(participant,'')
    .replace(/是否|是不是|要不要|需不需要|应当|应该|必须|务必|需要|先行|事先|提前|首先|亲自|单独|再次|进行|做出|作出|取值|设置|选项|内容|这一项|这项|[,、:的由经待请要需须让来应先再也还得给]/gu,'')
  return !link
}
function beforeWork(prefix){
  // Exclude the preposed work object in "对…进行开发".
  const stem=prefix.replace(/,?(?:进行|开展)$/u,'')
  const clause=stem.lastIndexOf(',')+1
  const tail=stem.slice(clause)
  const object=tail.search(workObject)
  return object<0?stem:stem.slice(0,clause+object)
}
function fieldComplement(left,right){
  const phrase=qualifiedField.exec(right)
  if(phrase){
    const modifier=fieldPredicate(phrase[1]),verb=work.exec(modifier)
    const rest=right.slice(phrase[0].length)
    // A predicate inside the phrase may govern the field itself
    // ("团队开发客户指定的格式"). A relative verb ends with 的.
    const governs=verb&&modifier[verb.index+verb[0].length]!=='的'
    if(!governs&&(!rest||consequenceAt(rest)===0||rest.startsWith(',')&&!workHead.test(rest.slice(1))))return true
  }
  const action=right.search(work)
  const object=action<0?right:beforeWork(right.slice(0,action))
  const field=lastField(object)
  const head=field?object.slice(field.index+field[0].length):object
  if(feature.test(head))return false
  const prompt=/(?:请|麻烦|劳烦|想)(?:您|你)?(?:先|再|帮忙)?$/u.test(left)
  const asksValue=/是否|是不是|要不要|需不需要|希望|选用|采用|设为|改为/u.test(object)
  if(!field)return literal.test(object)||value.test(object)&&(prompt||asksValue)
  // A prompt may introduce a value question across a pause. A separate
  // declarative clause ("格式沿用…") does not cancel a prior approval.
  return !/^[,:]/u.test(object)||prompt||asksValue||field.index===1&&!head
}
function approver(left,time=deadline.exec(left)){
  // A customer named in a time clause ("兼容客户指定的格式前") is
  // not its approver. Preserve a separate actor before 在 or after 前.
  if(time){
    const event=left.slice(0,time.index)
    if(lastField(event)||feature.test(event)){
      const at=event.lastIndexOf('在')
      left=(at<0?'':event.slice(0,at))+left.slice(time.index+time[0].length)
    }
  }
  // "开发用户…功能" names a deliverable, not the person granting permission.
  const start=left.search(work)
  if(start>=0){
    const tail=left.slice(start),name=tail.search(feature)
    left=beforeWork(left.slice(0,start))+(name>=0?tail.slice(name):tail)
  }
  return left.replace(/我/gu,'').search(participant)>=0
}
function questionScope(sentence,workContext){
  const parts=sentence.split(confirmation)
  // Only the initial prefix is unshared. Later prefixes may still be the
  // previous verb's object, so evaluate those locally inside the loop.
  if(parts.length>1)parts[0]=confirmationContext(parts[0],parts[1],parts[2],workContext)
  // A unit name inside a qualified field does not name the design
  // being approved. Leave the original text intact for the receipts.
  const scoped=parts.map(part=>part.replace(/[^,:]+/gu,clause=>{
    const modifier=qualifiedField.exec(clause)?.[1]
    if(modifier)clause=clause.slice(subjectEnd(modifier))
    return clause.replace(projectField,' ')
  })).join('').replace(attribute,' ')
  const target=designObject.test(scoped),timing=workContext||feature.test(sentence)&&gate.test(sentence)
  const signoff=/定稿|确认权|决定权|否决权|签批|拍板|最终决定|finalapproval/u.test(sentence)
  const authority=/生效|授权|放行|批准|审批|签字|许可|approval|sign[-_]?off/u.test(sentence)
  const who=/谁|哪一方|何人|哪位|whose|who/u.test(sentence)
  const prerequisites=(target||timing)&&(who||/前提|需经|等候|等您|等你|由您把关/u.test(sentence))
  let independent=false,user=false,consumed=false,conditional=false
  for(let i=1;i<parts.length;i+=2){
    const verb=parts[i],right=parts[i+1]
    const left=i===1?parts[0]:confirmationContext(parts[i-1],verb,right,workContext)
    // Passive permission in the result names no additional approver.
    // An active grant ("再由您授权") remains a separate action.
    if(i>1&&verb==='允许'&&left.endsWith('被')&&work.test(right)&&!approver(left))continue
    // A field already assigned to the preceding verb cannot suppress a
    // second approval, even if there is no punctuation between them.
    const boundary=consequenceAt(right)
    const object=boundary<0?right:right.slice(0,boundary)
    const front=!consumed&&fieldTopic(left)
    consumed=fieldComplement(left,object)
    if(!target&&!signoff&&!authority&&(front||consumed))continue
    independent=true
    const time=deadline.exec(left)
    conditional||=boundary>=0||!!time||/^为前提/u.test(right)||gate.test(left)&&/^[,:]/u.test(right)
    user||=approver(left,time)
  }
  if(signoff){independent=true;user||=approver(sentence)}
  if(independent&&(target||timing||conditional||signoff))return user?'required':'uncertain'
  if(authority||independent&&(user||who)||parts.length===1&&(prerequisites||/获准/u.test(sentence)))return 'uncertain'
  return 'none'
}
// The answer inherits a requirement, never an approval of the design.
function clarificationRequirement(question,answer){
  const q=conditionText(question).replace(signalLabel,'字段')
    .replace(/确认(?:按钮|弹窗|对话框|文案|框)|用户(?:界面|体验|中心|头像|表单)/gu,'控件')
  // A semicolon may separate the prerequisite from its consequence.
  // Share only work context across it, never an actor or a field object.
  const scopes=q.split(/[。!?]/u).flatMap(sentence=>{
    const clauses=sentence.split(';').filter(Boolean)
    const workContext=work.test(sentence)||clauses.slice(0,-1).some(part=>part.endsWith('前'))||
      clauses.slice(1).some(part=>consequenceAt(part)>=0)
    return clauses.map(part=>startAuthority(part)||questionScope(part,workContext))
  })
  if(scopes.every(s=>s==='none'))return 'none'
  const yes=/^(?:需要|需|要|是|是的|对|对的|必须|当然|同意|好的?|可以|可以的|没错|保留|yes|y)[。.!]*$/u.test(normalize(answer))
  const ambiguous=/谁|哪一方|何人|哪位|whose|who|经理|负责人|审核人|manager|无需|无须|不必|不用|不需要|能否不|免去|跳过|取消|放弃|或者|还是|\?.+\?/u.test(q)
  return yes&&!ambiguous&&!scopes.includes('uncertain')?'required':'uncertain'
}
// Declarations affect the outcome only. Even a matching declaration
// cannot stand in for a source or change its own independently derived status.
function aggregate(sources,declared){
  if(declared==='uncertain'||sources.some(x=>x.status==='uncertain'))return 'uncertain'
  if(sources.some(x=>x.status==='required'))return declared==='none'?'uncertain':'required'
  return declared==='required'?'required':'none'
}
function collect(inputs,declared,clarification){
  const sources=[]
  const authorized=clarification&&delegated(inputs.answer[0])
  for(const [field,items] of Object.entries(inputs))for(const [index,text] of items.entries()){
    valid(typeof text==='string')
    const grant=authorized&&field!=='supplement'&&
      (text===inputs.answer[0]||text.endsWith(inputs.answer[0])&&/^(?:采纳以下前提|采纳答复|采纳|同意)[。.:：]$/u.test(text.slice(0,-inputs.answer[0].length)))
    const status=grant?'none':assess(text)
    if(status!=='none')sources.push({field,index,status,textHash:digest(text)})
  }
  if(inputs.answer&&/未(?:曾)?(?:批准|同意|确认)(?:本版|当前)?设计/u.test(inputs.answer[0])&&!sources.some(x=>x.status==='required'))
    sources.push({field:'answer',index:0,status:'uncertain',textHash:digest(inputs.answer[0])})
  if(clarification&&!authorized&&!sources.some(x=>x.field==='answer')){
    const answer=inputs.answer[0]
    const status=clarificationRequirement(clarification.question,answer)
    if(status!=='none')sources.push({field:'answer',index:0,status,textHash:digest(answer),questionHash:digest(clarification.question)})
  }
  return {declared,status:aggregate(sources,declared),sources,inputHash:digest(inputs)}
}
function base(t,s,declared){
  const {remaining,waits}=require('./intervention').scoped(t.goal)
  const extra=t.adoption?.manifest.supplements?.map(text=>require('./intervention').scoped(text).remaining)
  const basis=collect({goal:[remaining],acceptance:t.acceptance,prerequisites:t.prerequisites,...(extra?.length?{supplement:extra}:{})},declared)
  if(waits.length){
    basis.scoped=waits
    for(const x of basis.sources)if(x.field==='goal')x.textHash=digest(t.goal)
    basis.inputHash=digest({goal:[t.goal],acceptance:t.acceptance,prerequisites:t.prerequisites})
  }
  return {taskId:t.taskId,stepId:s.stepId,planRev:s.planRev,goalRef:t.inboxId,...basis}
}
function establish(b,t,s,meta){
  const basis=base(t,s,declaration(meta))
  s.conditionBasis=basis
  b.attempts.find(x=>x.attemptId===s.activeAttemptId).conditionHash=digest(basis)
  // An earlier blocked brief may already have received a binding answer.
  return basis.status!=='none'||t.decisions.some(d=>d.conditionChange&&
    ['required','uncertain'].includes(b.steps.find(x=>x.stepId===d.conditionChange.stepId)?.conditionBasis?.status))
}
// Only manager questions about the task brief enter this path. Objections,
// step-local routing and design confirmation keep their own receipt kinds.
const isChange=h=>h?.kind==='change'||h?.kind==='clarification'
function ask(t,s,a,question,meta){
  const h=t.hold
  if(h.kind!=='change')h.kind='clarification'
  h.clarificationId=s.stepId
  s.clarification={taskId:t.taskId,planRev:s.planRev,stepId:s.stepId,attemptId:a.attemptId,
    evidenceId:s.evidenceId,resultHash:s.resultHash,ownerId:s.ownerId,bindingRev:s.bindingRev,
    decisionId:h.decisionId,question,declared:declaration(meta),promptHash:digest(h.reason),inboxId:h.inboxId}
  a.clarificationHash=h.clarificationHash=digest(s.clarification)
}
function questionSource(b,t,id,rev,decisionId,prompt,inboxId){
  const s=b.steps.find(x=>x.stepId===id),q=s?.clarification
  valid(q&&s.kind==='brief'&&s.taskId===t.taskId&&s.planRev===rev&&s.ownerId===t.roles.agentId&&
    t.roster.some(x=>x.id===s.ownerId&&x.rev===s.bindingRev))
  const a=b.attempts.find(x=>x.attemptId===s.activeAttemptId)
  const e=b.evidence.find(x=>x.evidenceId===s.evidenceId)
  const m=b.messages.findLast(x=>x.attemptId===s.activeAttemptId&&x.channel==='answer'&&x.item==='main')
  valid(a?.taskId===t.taskId&&a.stepId===id&&a.planRev===rev&&a.bindingRev===s.bindingRev&&
    a.resultRef===s.evidenceId&&a.dispatchAt&&a.clarificationHash===digest(q)&&
    (a.status==='succeeded'&&s.state==='succeeded'||a.status==='blocked'&&['blocked','superseded'].includes(s.state))&&
    e?.kind==='result'&&e.taskId===t.taskId&&e.stepId===id&&e.attemptId===a.attemptId&&
    digest(e.body)===s.resultHash&&e.sha256===s.resultHash&&m?.sealed&&m.senderId===s.ownerId&&
    m.taskId===t.taskId&&m.stepId===id&&m.text===e.body)
  valid(q.taskId===t.taskId&&q.stepId===id&&q.planRev===rev&&q.decisionId===decisionId&&
    q.attemptId===a.attemptId&&q.ownerId===s.ownerId&&q.bindingRev===s.bindingRev&&
    q.evidenceId===s.evidenceId&&q.resultHash===s.resultHash&&q.inboxId===inboxId&&
    q.promptHash===digest(prompt)&&q.question&&
    (inboxId?prompt.endsWith('\n'+q.question):prompt===q.question))
  return q
}
function receipt(ref,commandId,commandHash){
  return digest([ref.clarificationHash,commandId,commandHash])
}
function answerReceipt(b,t,ref,rev,decisionId,text){
  const c=b.commands.find(x=>x.id===ref.commandId)
  const payload={taskId:t.taskId,planRev:rev,decisionId,text}
  valid(c&&c.result?.commandId===c.id&&c.result.taskId===t.taskId)
  if(c.result.changeHash){
    const i=b.inbox.find(i=>i.inboxId===ref.inboxId)
    valid(!ref.clarificationId&&i&&i.commandId===c.id&&c.result.inboxId===i.inboxId&&i.text===text&&
      c.result.changeHash===digest([i.inboxId,t.taskId,rev,decisionId,text])&&!c.result.designConfirmationHash)
  }else valid(c.hash===digest({op:'decision.answer',payload}))
  if(ref.clarificationId)valid(c.result.clarificationHash===receipt(ref,c.id,c.hash)&&!c.result.designConfirmationHash)
  return c
}
function pending(b,t,answered){
  const h=t.hold
  const source=b.steps.find(x=>x.taskId===t.taskId&&x.planRev===t.planRev&&x.clarification)
  if(!source&&!h?.clarificationId&&h?.kind!=='clarification'){
    // Do not silently treat a pre-upgrade unbound brief question as permission.
    valid(!h?.sourceStepId||!b.steps.some(s=>s.stepId===h.sourceStepId&&s.kind==='brief'))
    return
  }
  valid(source&&isChange(h)&&h.requiresUser&&h.clarificationId===source.stepId&&
    (h.kind==='change')===!!h.inboxId)
  const q=questionSource(b,t,h.clarificationId,t.planRev,h.decisionId,h.reason,h.inboxId)
  valid(h.clarificationHash===digest(q))
  if(answered){
    valid(h.userAnswer&&h.changeCommandId)
    answerReceipt(b,t,{...h,commandId:h.changeCommandId},t.planRev,h.decisionId,h.userAnswer)
  }
}
function change(b,t,s,d,ref){
  const source={},inputs={}
  if(ref.inboxId){
    const i=b.inbox.find(x=>x.inboxId===ref.inboxId)
    const m=i&&b.messages.find(x=>x.messageId===i.sourceMessageId)
    valid(i?.state==='linked'&&i.intent==='supplement'&&!i.stepId&&i.taskId===t.taskId&&i.linkedTaskId===t.taskId&&
      i.planRev===d.fromPlanRev&&m?.channel==='request'&&m.taskId===t.taskId&&m.senderId==='user'&&m.text===i.text&&
      m.recipientIds.length===1&&m.recipientIds[0]===i.memberId&&i.memberId===t.roles.agentId&&
      (d.question===i.text||d.question.startsWith(i.text+'\n')))
    inputs.supplement=[i.text]
    Object.assign(source,{inboxId:i.inboxId,sourceMessageId:m.messageId,sourceHash:digest([i,m])})
  }
  let question
  if(ref.clarificationId){
    const q=questionSource(b,t,ref.clarificationId,d.fromPlanRev,d.decisionId,d.question,ref.inboxId)
    valid(ref.clarificationHash===digest(q))
    question=q
    Object.assign(source,{clarificationId:q.stepId,clarificationHash:digest(q)})
  }
  valid(ref.inboxId||ref.clarificationId)
  const c=answerReceipt(b,t,ref,d.fromPlanRev,d.decisionId,d.answer)
  const e=b.evidence.find(x=>x.evidenceId===s.evidenceId)
  const reply=b.messages.findLast(x=>x.attemptId===s.activeAttemptId&&x.channel==='answer'&&x.item==='main')
  valid(s.kind==='resolve'&&s.ownerId===t.roles.agentId&&s.ownerId===d.by&&s.taskId===t.taskId&&
    s.planRev===d.fromPlanRev&&d.toPlanRev===s.planRev+1&&s.state==='succeeded'&&
    e?.taskId===t.taskId&&e.stepId===s.stepId&&e.attemptId===s.activeAttemptId&&e.kind==='result'&&
    digest(e.body)===s.resultHash&&e.sha256===s.resultHash&&reply?.sealed&&reply.senderId===d.by&&reply.text===e.body)
  Object.assign(inputs,{answer:[d.answer],body:[e.body],decision:[d.decision],reason:[d.reason]})
  const basis=collect(inputs,ref.declared,question)
  if(question){
    const a=b.attempts.find(x=>x.attemptId===s.activeAttemptId)
    valid(a?.stepId===s.stepId&&a.taskId===t.taskId&&a.planRev===s.planRev&&a.bindingRev===s.bindingRev&&
      a.dispatchAt&&a.resultRef===s.evidenceId&&reply.stepId===s.stepId&&reply.taskId===t.taskId&&
      t.roster.some(x=>x.id===d.by&&x.rev===s.bindingRev))
    // A blocked brief can be superseded before establishment. Its explicit
    // confirmation condition still applies when the clarification is adopted.
    if(question.declared==='uncertain'||question.declared==='none'&&basis.status==='required')basis.status='uncertain'
    if(question.declared==='required'&&basis.status==='none')basis.status='required'
  }
  // A manager cannot remove a user prerequisite. Only an explicit withdrawal
  // of this particular pending note by both parties can retire its requirement.
  if(!ref.clarificationId&&d.answer==='撤回本次补充'&&d.decision==='撤回本次补充'&&e.body===d.decision&&
    assess(d.reason)==='none'&&['unspecified','none'].includes(ref.declared))basis.status='withdrawn'
  return {...basis,taskId:t.taskId,stepId:s.stepId,evidenceId:s.evidenceId,...source,
    commandId:c.id,commandHash:c.hash,
    decisionId:d.decisionId,fromPlanRev:d.fromPlanRev,planRev:d.toPlanRev,questionHash:digest(d.question)}
}
function adopt(b,t,s,a,d,h,meta){
  if(!isChange(h))return false
  const basis=change(b,t,s,d,{inboxId:h.inboxId,commandId:h.changeCommandId,declared:declaration(meta),
    clarificationId:h.clarificationId,clarificationHash:h.clarificationHash})
  s.conditionBasis=basis
  a.conditionHash=digest(basis)
  d.conditionChange={stepId:s.stepId,inboxId:h.inboxId,clarificationId:h.clarificationId,conditionHash:a.conditionHash}
  return ['required','uncertain'].includes(basis.status)
}
function current(b,t,rev=t.planRev){
  const brief=b.steps.find(s=>s.stepId===t.briefId&&s.taskId===t.taskId)
  valid(brief)
  const initial=base(t,brief,brief.conditionBasis?.declared??'unspecified')
  const entries=[]
  function verify(s,basis){
    const a=b.attempts.find(x=>x.attemptId===s.activeAttemptId)
    const hash=digest(basis)
    valid(a?.stepId===s.stepId&&a.taskId===t.taskId&&a.planRev===s.planRev&&a.status==='succeeded'&&
      a.conditionHash===hash&&digest(s.conditionBasis)===hash)
    entries.push({stepId:s.stepId,planRev:basis.planRev,status:basis.status,hash})
    return hash
  }
  if(brief.conditionBasis)verify(brief,initial)
  else{
    // Legacy non-design work with no confirmation clause can still finish.
    // Never manufacture missing design or supplement authorization.
    const a=b.attempts.find(x=>x.attemptId===brief.activeAttemptId)
    valid(a&&!a.conditionHash&&!brief.designRequired&&!t.designPending&&initial.status==='none'&&
      !t.decisions.some(d=>d.design)&&!b.steps.some(s=>s.taskId===t.taskId&&s.proposalIds))
  }
  const changes=t.decisions.filter(d=>d.fromPlanRev<rev&&d.conditionChange)
  const items=b.inbox.filter(i=>i.intent==='supplement'&&!i.stepId&&i.linkedTaskId===t.taskId&&i.planRev<rev)
  const questions=b.steps.filter(x=>x.taskId===t.taskId&&x.planRev<rev&&x.clarification)
  const recorded=b.attempts.filter(a=>a.taskId===t.taskId&&a.planRev<rev&&a.clarificationHash)
  const adoptions=b.steps.filter(x=>x.taskId===t.taskId&&x.planRev<rev&&x.kind==='resolve'&&x.conditionBasis)
  valid(questions.length===recorded.length&&adoptions.length===changes.length)
  // Older replies from before the first plan without a verifiable source
  // must not be treated as unconditional approval on reload.
  for(const d of t.decisions)if(d.fromPlanRev<rev&&d.answer&&!d.conditionChange&&!d.design)
    valid(b.steps.some(x=>x.taskId===t.taskId&&x.planRev===d.fromPlanRev&&x.kind==='plan'))
  let inboxIndex=0,questionIndex=0
  for(const [index,d] of changes.entries()){
    const ref=d.conditionChange,s=adoptions[index]
    valid(s.stepId===ref.stepId&&s.conditionBasis.inboxId===ref.inboxId&&
      s.conditionBasis.clarificationId===ref.clarificationId)
    if(ref.inboxId)valid(ref.inboxId===items[inboxIndex++]?.inboxId)
    if(ref.clarificationId)valid(ref.clarificationId===questions[questionIndex++]?.stepId)
    valid(verify(s,change(b,t,s,d,s.conditionBasis))===ref.conditionHash)
  }
  valid(inboxIndex===items.length&&questionIndex===questions.length)
  const status=entries.some(x=>x.status==='uncertain')?'uncertain':entries.some(x=>x.status==='required')?'required':'none'
  return {taskId:t.taskId,planRev:rev,status,entries}
}
function local(text){
  need(assess(text)==='none','INVALID_INPUT','设计授权条件需要任务级裁决，请在任务补充中提交，不能作为单步补充生效')
}
module.exports={assess,establish,adopt,current,local,isChange,ask,pending,receipt}
