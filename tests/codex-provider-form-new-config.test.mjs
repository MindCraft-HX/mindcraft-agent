import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

import { codexPanelProfile } from '../packages/agent/src/components/codeX/panelProfile.mjs'
import { readCodexChannelProvider } from '../packages/agent/src/components/codeX/utils/channelAdapter.mjs'

function read(relative) {
  return fs.readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8')
}

test('new Codex providers start empty instead of inheriting config.toml', () => {
  assert.deepEqual(codexPanelProfile.channelDefaults, {
    defaultAuthMode: 'apiKey',
    model: '',
    models: [],
  })
  const apiSetting = read('packages/agent/src/components/codeX/components/APISetting.vue')
  assert.match(apiSetting, /:channel-defaults="codexPanelProfile\.channelDefaults"/)
  // 新增渠道由公共列表按 channelDefaults 初始化；不读本地 config.toml
  const channels = read('packages/agent/src/components/agentCommon/components/ProviderChannelsSettings.vue')
  const start = channels.indexOf('function addProvider()')
  const end = channels.indexOf('\nasync function copyProvider', start)
  const body = channels.slice(start, end)
  assert.ok(start >= 0 && end > start)
  assert.doesNotMatch(body, /codexReadConfigToml/)
  assert.match(body, /name:\s*''/)
  assert.match(body, /key:\s*''/)
  assert.match(body, /url:\s*''/)

  const emptyDraft = readCodexChannelProvider({})
  assert.equal(emptyDraft.name, '')
  assert.equal(emptyDraft.key, '')
  assert.equal(emptyDraft.url, '')
  assert.equal(emptyDraft.model, '')
  assert.deepEqual(emptyDraft.models, [])
  assert.equal(emptyDraft.otherModels, undefined)
  // 旧配置里的 env_key / token 不会在新建空草稿时被带入
  assert.doesNotMatch(emptyDraft.tomlText, /experimental_bearer_token/)
})

test('API Base input exposes a button that can show all presets', () => {
  const source = read('packages/agent/src/components/agentCommon/components/ApiBaseInput.vue')

  assert.match(source, /class="api-base-input__toggle"/)
  assert.match(source, /@mousedown\.prevent="togglePresetMenu"/)
  assert.match(source, /showAll\.value\s*\?\s*getApiBasePresets/)
})
