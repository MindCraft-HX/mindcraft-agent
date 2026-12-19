import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

function read(relative) {
  return fs.readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8')
}

test('CodeX active-provider edits persist before notifying model consumers', () => {
  const apiSetting = read('packages/agent/src/components/codeX/components/APISetting.vue')
  const channels = read('packages/agent/src/components/agentCommon/components/ProviderChannelsSettings.vue')

  // 公共渠道列表：等待 api.set / api.activate 成功后才 emit('changed')
  const persistStart = channels.indexOf('async function persist(providers')
  const persistEnd = channels.indexOf('\nfunction addProvider()', persistStart)
  const persistBody = channels.slice(persistStart, persistEnd)
  assert.ok(persistStart >= 0 && persistEnd > persistStart)
  assert.ok(persistBody.indexOf('await props.api.') >= 0)
  assert.ok(persistBody.indexOf("emit('changed')") > persistBody.indexOf('await props.api.'))

  // Codex 设置页：收到 changed 后才通知壳重读默认配置；渠道 API 走 Codex 桥
  assert.match(apiSetting, /@changed="handleProviderChanged"/)
  const handlerStart = apiSetting.indexOf('function handleProviderChanged()')
  const handlerBody = apiSetting.slice(handlerStart, apiSetting.indexOf('\n}', handlerStart) + 2)
  assert.match(handlerBody, /emitActivated\(\)/)
  assert.match(apiSetting, /defineEmits\(\['providerActivated'\]\)/)
  assert.match(apiSetting, /codexSetProviders/)
  assert.match(apiSetting, /codexActivateProvider/)
})
