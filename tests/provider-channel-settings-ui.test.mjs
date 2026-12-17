import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { parse, compileScript, compileTemplate } = require('vue/compiler-sfc')

const FILES = [
  'packages/agent/src/components/agentCommon/components/ProviderChannelsSettings.vue',
  'packages/agent/src/components/codeBuddy/components/APISetting.vue',
  'packages/agent/src/components/antigravity/components/APISetting.vue',
]

test('shared channel manager and both provider settings compile', () => {
  for (const filename of FILES) {
    const source = fs.readFileSync(filename, 'utf8')
    const { descriptor, errors } = parse(source, { filename })
    assert.deepEqual(errors, [], filename)
    const script = compileScript(descriptor, { id: `channels-${filename.split('/').at(-2)}` })
    const template = compileTemplate({
      source: descriptor.template.content,
      filename,
      id: `channels-${filename.split('/').at(-2)}`,
      compilerOptions: { bindingMetadata: script.bindings },
    })
    assert.deepEqual(template.errors, [], filename)
  }
})

test('both settings expose mutually exclusive account/API paths and shared multi-channel CRUD', () => {
  const manager = fs.readFileSync(FILES[0], 'utf8')
  for (const operation of ['addProvider', 'openEdit', 'copyProvider', 'removeProvider', 'activate']) assert.match(manager, new RegExp(`function ${operation}\\(`))
  // 列表只知道“这一行是否已存有 Key”，编辑草稿不带秘密；密码输入在公共表单里，默认掩码。
  assert.match(manager, /draftHadApiKey\.value = provider\.hasApiKey === true/)
  assert.match(manager, /draft\.value = cleanProvider\(\{ \.\.\.provider, key: '' \}\)/)
  assert.match(manager, /:had-api-key="draftHadApiKey"/)
  assert.match(fs.readFileSync('packages/agent/src/components/agentCommon/components/ProviderChannelForm.vue', 'utf8'), /:type="showKey \? 'text' : 'password'"/)
  for (const [filename, provider] of [[FILES[1], 'codebuddy'], [FILES[2], 'antigravity']]) {
    const source = fs.readFileSync(filename, 'utf8')
    assert.match(source, /ProviderChannelsSettings/)
    assert.match(source, /authMode === 'account'/)
    assert.match(source, new RegExp(`${provider}GetProviders`))
    assert.match(source, new RegExp(`${provider}SetAuthMode`))
  }
})

test('clearing Antigravity effort does not resurrect the previous thoughtLevel', () => {
  const source = fs.readFileSync(FILES[0], 'utf8')
  const start = source.indexOf('function cleanProvider(')
  const end = source.indexOf('\nasync function loadProviders', start)
  assert.ok(start >= 0 && end > start)
  const cleanProvider = new Function('props', `${source.slice(start, end)}\nreturn cleanProvider`)({ kind: 'antigravity' })
  assert.equal(cleanProvider({ effort: '', thoughtLevel: 'high' }).thoughtLevel, '')
  assert.equal(cleanProvider({ thoughtLevel: 'low' }).thoughtLevel, 'low')
})

test('import partial failures stay visible and Antigravity login progress is restorable', () => {
  const importSource = fs.readFileSync('packages/agent/src/components/agentCommon/components/ImportConfig.vue', 'utf8')
  assert.match(importSource, /runtimeWarnings/)
  assert.match(importSource, /provider\._action = 'skip'/)
  const agySource = fs.readFileSync(FILES[2], 'utf8')
  assert.match(agySource, /loginStatus\.value\.loginProgress\?\.state/)
  assert.match(agySource, /loginStatus\.value\.loginProgress\.authorizationUrl/)
})

test('product settings do not expose the retired internal deployment category', () => {
  for (const filename of FILES) assert.doesNotMatch(fs.readFileSync(filename, 'utf8'), /账号反代|Account proxy|antigravityProxyAuth|antigravityAiStudioAuth/)
  for (const locale of ['zh-CN', 'en']) {
    const dict = JSON.parse(fs.readFileSync(`src/locales/${locale}.json`, 'utf8'))
    for (const key of ['usageMethod', 'accountLogin', 'apiKeyChannels', 'usageMethodHint', 'channelNameRequired', 'apiKeyRequired']) {
      assert.ok(dict.agent[key], `${locale}.${key}`)
    }
    assert.doesNotMatch(JSON.stringify(dict.agent), /账号反代|Account proxy/)
  }
})
