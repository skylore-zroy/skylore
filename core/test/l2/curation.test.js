'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const {extract,suggest}=require('../../src/l2/curation')

test('提取明确的交接字段与单条知识，保留原文和类型',()=>{
  const checkpoint={progress:'已复现断线重投',next:'补测幂等性'}
  for(const [label,kind] of Object.entries({'已验证事实':'fact','已知问题':'problem','经验':'tip','已确认决策':'decision'})){
    const text='阶段进展：已复现断线重投\r\n下一步: 补测幂等性\n'+label+'：信箱重试 ｜ 使用原消息编号。'
    assert.deepEqual(extract(text),{checkpoint,memory:{kind,topic:'信箱重试',text:'使用原消息编号。'}})
  }
  assert.deepEqual(extract('阶段进展: 已完成\n经验：串口：先确认波特率'),{
    checkpoint:{progress:'已完成'},memory:{kind:'tip',topic:'串口',text:'先确认波特率'}})
})

test('不从普通叙述、提问、推断、引用、示例、代码和敏感数据写入事实',()=>{
  const label='已验证事实：设备｜'
  const fact=label+'可用'
  for(const line of ['测试完成，已验证。','是否可用？','下一步：检查日志','已验证事实：未分隔内容',
    ...['可用吗？','是否可用','可能可用','待确认','未验证','推测可用','“可用”','密码=假数据','Bearer fixtureSecret'].map(x=>label+x),
    '> '+fact,'引用如下\n'+fact,'外部资料\n'+fact,'示例：\n'+fact,'“\n'+fact+'\n”',
    '~~~txt\n'+fact+'\n~~~','```\n'+fact+'\n```','    '+fact,'<blockquote>\n'+fact+'\n</blockquote>',
    fact+'\n'+fact,'阶段进展：'+'甲'.repeat(181),label+'甲'.repeat(1201)]){
    assert.deepEqual(extract(line),{},line.slice(0,50))
  }
  assert.deepEqual(extract('~~~\n'+fact+'\n~~~\n阶段进展：完成录入'),{checkpoint:{progress:'完成录入'}})
})

const row=(id,topic,text='已复验',extra={})=>({id,topic,text,status:'current',memberId:'m',kind:'fact',...extra})
test('建议中文、英文及双语主题合并，保留来源顺序和全部原记录',()=>{
  const rows=[row('a','断线消息重试策略'),row('b','掉线消息重投机制','已复验',{status:'archive'}),
    row('c','串口波特率'),row('d','serial port baud rate'),row('e','cache invalidation policy'),row('f','Cache invalidation rules')]
  const copy=structuredClone(rows)
  const pairs=suggest(rows)
  assert.deepEqual(pairs.map(p=>p.ids),[['a','b'],['c','d'],['e','f']])
  assert.ok(pairs.every(p=>p.reason&&p.topics.length===2))
  assert.deepEqual(rows,copy)
})
test('仅通用词、跨岗位、过期、数值或设备版本有差异时不合并',()=>{
  const a='信箱重试策略',b='信箱重投规则'
  for(const [first,last] of [
    [row('a','系统配置说明'),row('b','设备配置问题')],
    [row('a',a),row('b',b,'已复验',{status:'deprecated'})],
    [row('a',a),row('b',b,'已复验',{memberId:'other'})],
    [row('a',a),row('b',b,'token=fixture')],
    ...[['板卡甲','板卡乙'],['设备 A','设备 B'],['STM32F4','STM32F7'],['v1.2','v1.3'],['重试 2 次','重试 3 次'],['10 ms','10 秒']]
      .map(([x,y])=>[row('a',a,x),row('b',b,y)])
  ])assert.deepEqual(suggest([first,last]),[])
  assert.equal(suggest(Array.from({length:40},(_,i)=>row(String(i),a))).length,4)
})
