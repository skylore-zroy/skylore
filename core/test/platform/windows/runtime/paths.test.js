'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {paths}=require('./support.cjs')

test('defaultHome honours SKYLORE_HOME and Windows profile defaults',()=>{
  assert.equal(paths.defaultHome({
    env:{SKYLORE_HOME:'D:\\隔离 目录\\skylore'},platform:'win32',cwd:'C:\\work',
    homedir:'C:\\Users\\测试 用户'
  }),'D:\\隔离 目录\\skylore')
  assert.equal(paths.defaultHome({
    env:{},platform:'win32',cwd:'C:\\work',homedir:'C:\\Users\\测试 用户'
  }),'C:\\Users\\测试 用户\\.skylore\\l2-development')
  // A relative --home is resolved against the current directory like the CLI.
  assert.equal(paths.defaultHome({
    env:{SKYLORE_HOME:'relative 目录'},platform:'win32',cwd:'C:\\work',homedir:'C:\\Users\\x'
  }),'C:\\work\\relative 目录')
})

test('Windows path validation accepts Chinese, spaces and UNC but rejects unsafe components',()=>{
  for(const good of [
    'C:\\Users\\测试 用户\\.skylore\\l2-development',
    'D:\\工作 区\\项目 甲\\.skylore\\团队',
    'c:/Users/name/home',
    '\\\\server\\share\\项目 目录'
  ])assert.equal(paths.assertWindowsPath(good),true,good)
  for(const bad of [
    '', 'relative\\path', 'C:relative', 'C:\\', 'CON', 'C:\\temp\\CON', 'C:\\temp\\NUL.txt',
    'C:\\temp\\COM1', 'C:\\temp\\lpt9.log', 'C:\\temp\\bad.', 'C:\\temp\\bad ',
    'C:\\temp\\a<b', 'C:\\temp\\a|b', 'C:\\temp\\a?b', 'C:\\temp\\a*b',
    'C:\\temp\\a"b', 'C:\\temp\\a\x01b', 'C:\\temp\\..\\escape', 'C:\\temp\\.'
  ]){
    if(bad==='C:\\')continue // drive root is a valid absolute path
    assert.throws(()=>paths.assertWindowsPath(bad),{code:'INVALID_PATH'},bad)
  }
  assert.equal(paths.assertWindowsPath('C:\\'),true)
})

test('Windows path validation handles extended-length prefix only when explicitly allowed',()=>{
  const extended='\\\\?\\C:\\Users\\测试 用户\\home'
  assert.throws(()=>paths.assertWindowsPath(extended),{code:'INVALID_PATH'})
  assert.equal(paths.assertWindowsPath(extended,{allowExtended:true}),true)
  assert.throws(()=>paths.assertWindowsPath('\\\\server\\share\\x',{allowUnc:false}),{code:'INVALID_PATH'})
})

test('path keys normalise case and trailing separators for isolation comparisons',()=>{
  assert.equal(paths.homeKey('C:\\Users\\测试 用户\\Skylore\\','win32'),'c:\\users\\测试 用户\\skylore')
  assert.equal(paths.homeKey('C:\\Users\\测试 用户\\Skylore','win32'),'c:\\users\\测试 用户\\skylore')
  assert.equal(paths.homeKey('C:\\Users\\Cafe\u0301','win32'),paths.homeKey('C:\\Users\\Caf\u00e9','win32'))
  assert.equal(paths.samePath('C:\\Users\\甲\\Home','c:\\users\\甲\\home\\',{platform:'win32'}),true)
  assert.equal(paths.samePath('/Users/甲/Home','/users/甲/home',{platform:'posix'}),false)
  assert.equal(paths.samePath('/Users/甲/Home/','/Users/甲/Home',{platform:'posix'}),true)
  assert.throws(()=>paths.homeKey('relative','win32'),{code:'INVALID_PATH'})
})

test('realpath comparison tolerates Windows case and extended prefix only',()=>{
  assert.equal(paths.sameRealPath('C:\\Users\\甲\\Home','c:\\users\\甲\\home',{platform:'win32'}),true)
  assert.equal(paths.sameRealPath('C:\\Users\\甲','\\\\?\\C:\\Users\\甲',{platform:'win32'}),true)
  assert.equal(paths.sameRealPath('\\\\server\\share','\\\\?\\UNC\\server\\share',{platform:'win32'}),true)
  assert.equal(paths.sameRealPath('C:\\Users\\甲','C:\\Users\\乙',{platform:'win32'}),false)
  assert.equal(paths.sameRealPath('/Users/a','/private/Users/a',{platform:'posix'}),false)
})

test('isInside uses component boundaries and stays case-insensitive on Windows',()=>{
  assert.equal(paths.isInside('C:\\工作 区','C:\\工作 区\\项目 甲\\src',{platform:'win32'}),true)
  assert.equal(paths.isInside('C:\\工作 区','C:\\工作 区 2\\src',{platform:'win32'}),false)
  assert.equal(paths.isInside('C:\\工作 区','c:\\工作 区\\Src',{platform:'win32'}),true)
  assert.equal(paths.isInside('/tmp/a','/tmp/a/b',{platform:'posix'}),true)
  assert.equal(paths.isInside('/tmp/a','/tmp/ab',{platform:'posix'}),false)
  assert.equal(paths.platformFor({windowsPaths:false}),'posix')
  assert.equal(paths.platformFor({windowsPaths:true}),'win32')
  assert.equal(paths.platformFor({}),'win32')
})
