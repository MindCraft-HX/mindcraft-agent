import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {
  resolveAvatarLetter,
  channelDisplayName,
  channelRowDetail,
  nextActiveIndexAfterDelete,
  buildCopyRow,
  isWorkspaceWriteOptionVisible,
} from '../packages/agent/src/components/agentCommon/utils/channelListModel.mjs'

const MANAGER = 'packages/agent/src/components/agentCommon/components/ProviderChannelsSettings.vue'

test('avatar letters fall back name → url (protocol stripped) → fallback → ?', () => {
  assert.equal(resolveAvatarLetter({ name: 'alpha' }), 'A')
  assert.equal(resolveAvatarLetter({ name: '  名称' }), '名')
  assert.equal(resolveAvatarLetter({ name: '', url: 'https://api.example.com/v1' }), 'A')
  assert.equal(resolveAvatarLetter({ name: '  ', url: 'http://10.0.0.2:8080' }), '1')
  assert.equal(resolveAvatarLetter({ name: '', url: 'https:///path/to' }), 'P')
  assert.equal(resolveAvatarLetter({ name: '', url: 'example.com/v1' }), 'E')
  assert.equal(resolveAvatarLetter({ url: 'https://[::1]:9000' }), '[')
  assert.equal(resolveAvatarLetter({}, { fallback: 'z' }), 'Z')
  assert.equal(resolveAvatarLetter({ name: '', url: '' }, { fallback: '?' }), '?')
  assert.equal(resolveAvatarLetter(null), '?')
  assert.equal(resolveAvatarLetter({ name: 42 }), '4')
})

test('display name and row detail follow the unified contract', () => {
  assert.equal(channelDisplayName({ name: 'Alpha' }, { defaultName: '默认' }), 'Alpha')
  assert.equal(channelDisplayName({ name: '  ' }, { defaultName: '默认' }), '默认')
  assert.equal(channelDisplayName({}, { defaultName: '默认' }), '默认')

  // 副文案“地址 · 默认模型”，缺一项只显示另一项，都没有时用兜底文案
  assert.equal(channelRowDetail({ url: 'https://api.example.com/v1', model: 'gpt-5.2' }, { fallbackLabel: '默认地址' }), 'https://api.example.com/v1 · gpt-5.2')
  assert.equal(channelRowDetail({ url: 'https://api.example.com/v1' }, { fallbackLabel: '默认地址' }), 'https://api.example.com/v1')
  assert.equal(channelRowDetail({ model: 'gpt-5.2' }, { fallbackLabel: '默认地址' }), 'gpt-5.2')
  assert.equal(channelRowDetail({ models: [{ id: 'first' }, 'second'] }, { fallbackLabel: '默认地址' }), 'first')
  assert.equal(channelRowDetail({ model: '', models: ['only'] }, { fallbackLabel: '默认地址' }), 'only')
  assert.equal(channelRowDetail({}, { fallbackLabel: '默认地址' }), '默认地址')
  assert.equal(channelRowDetail({ url: ' https://a ', model: ' m ' }), 'https://a · m')
  assert.equal(channelRowDetail({ url: 'a', model: 'b' }, { separator: ' | ' }), 'a | b')
})

test('nextActiveIndexAfterDelete keeps adjacent activation only when declared', () => {
  // activate-adjacent：优先原下标，越界取末项
  assert.equal(nextActiveIndexAfterDelete(0, 3, 'activate-adjacent'), 0)
  assert.equal(nextActiveIndexAfterDelete(1, 3, 'activate-adjacent'), 1)
  assert.equal(nextActiveIndexAfterDelete(2, 3, 'activate-adjacent'), 2)
  assert.equal(nextActiveIndexAfterDelete(2, 2, 'activate-adjacent'), 1)
  assert.equal(nextActiveIndexAfterDelete(5, 2, 'activate-adjacent'), 1)
  assert.equal(nextActiveIndexAfterDelete(0, 1, 'activate-adjacent'), 0)
  assert.equal(nextActiveIndexAfterDelete(0, 0, 'activate-adjacent'), -1)
  // none（及未知策略）：不留 active
  assert.equal(nextActiveIndexAfterDelete(0, 3, 'none'), -1)
  assert.equal(nextActiveIndexAfterDelete(1, 3), -1)
  assert.equal(nextActiveIndexAfterDelete(1, 3, 'unknown'), -1)
  assert.equal(nextActiveIndexAfterDelete(1, 0, 'none'), -1)
  assert.equal(nextActiveIndexAfterDelete(1, -2, 'activate-adjacent'), -1)
  assert.equal(nextActiveIndexAfterDelete(-1, 3, 'activate-adjacent'), 0)
})

test('copy rows get a suffix, a source marker and no id, without mutating the source', () => {
  const source = {
    id: 'row-1', name: 'Alpha', url: 'https://api.example.com', model: 'm',
    settingsConfig: { nested: { models: ['m'] } },
  }
  const byId = buildCopyRow(source, 2, { copySuffix: ' (副本)', unnamedLabel: '未命名' })
  assert.equal(byId.id, undefined)
  assert.equal(byId.name, 'Alpha (副本)')
  assert.equal(byId.copyFromId, 'row-1')
  assert.equal(byId.copyFromIndex, undefined)
  assert.deepEqual(byId.settingsConfig, { nested: { models: ['m'] } })
  assert.notEqual(byId.settingsConfig, source.settingsConfig)
  assert.equal(source.id, 'row-1', 'source is not mutated')

  const unnamed = buildCopyRow({ name: '', url: 'https://x' }, 4, { copySuffix: ' (副本)', unnamedLabel: '未命名' })
  assert.equal(unnamed.name, '未命名 (副本)')
  assert.equal(unnamed.copyFromIndex, 4)
  assert.equal(unnamed.copyFromId, undefined)
  const noId = buildCopyRow({ id: '', name: '  Beta  ' }, 0, { copySuffix: ' 2', unnamedLabel: 'x' })
  assert.equal(noId.name, 'Beta 2')
  assert.equal(buildCopyRow(null, 0, {}).name, '')
})

test('workspace-write sandbox option visibility is generic', () => {
  assert.equal(isWorkspaceWriteOptionVisible('workspace-write'), true)
  assert.equal(isWorkspaceWriteOptionVisible('read-only'), false)
  assert.equal(isWorkspaceWriteOptionVisible('danger-full-access'), false)
  assert.equal(isWorkspaceWriteOptionVisible(undefined), false)
})

test('channel manager uses the list model, policy, probe contract and slots', () => {
  const source = fs.readFileSync(MANAGER, 'utf8')
  // 头像 / 名称 / 副文案 / 副本 / 删除边界走纯函数
  for (const fn of ['resolveAvatarLetter', 'channelDisplayName', 'channelRowDetail', 'nextActiveIndexAfterDelete', 'buildCopyRow']) {
    assert.match(source, new RegExp(`\\b${fn}\\b`), fn)
  }
  assert.match(source, /resolveAvatarLetter\(provider, \{ fallback: props\.avatarLetter \}\)/)
  assert.match(source, /channelRowDetail\(provider, \{ fallbackLabel: t\('settings\.defaultAddress'\) \}\)/)
  assert.match(source, /buildCopyRow\(cleanProvider\(source\), index, \{[\s\S]*?copySuffix: t\('settings\.copySuffix'\),[\s\S]*?unnamedLabel: t\('settings\.unnamed'\),/)
  assert.match(source, /props\.listPolicy\?\.onDeleteActive === 'activate-adjacent' \? 'activate-adjacent' : 'none'/)
  assert.match(source, /nextActiveIndexAfterDelete\(index, remaining\.length, policy\)/)
  assert.match(source, /persist\(cleaned, \{ activateIndex: nextIdx \}\)/)
  assert.match(source, /ElMessage\.info\(t\('agent\.activeChannelDeleted'\)\)/)
  // 验证只用 api.probe（providerId + url），绝不把 key 传给主进程
  assert.match(source, /props\.api\.probe\(\{ providerId: provider\.id \|\| '', url: provider\.url \|\| '' \}\)/)
  assert.doesNotMatch(source, /api\.probe\(\{[^}]*key/)
  assert.match(source, /const canValidate = computed\(\(\) => typeof props\.api\?\.probe === 'function'\)/)
  // 验证中文字 + 转圈，且只禁用当前验证按钮
  assert.match(source, /validatingIdx === index \? 'is-validating' : 'icon'/)
  assert.match(source, /:disabled="validatingIdx === index"/)
  assert.match(source, /sp-validating-dot/)
  assert.match(source, /\$t\('settings\.validating'\)/)
  // 行操作顺序 & 插槽：启用/使用中 → 编辑 → 复制 → #row-actions → 验证 → 删除
  const order = ['settings.inUse', 'settings.enable', 'settings.edit', 'settings.copy', "row-actions", 'settings.validateKey', 'settings.delete']
  let at = -1
  for (const needle of order) {
    const next = source.indexOf(needle)
    assert.ok(next > at, `${needle} should appear after the previous action`)
    at = next
  }
  assert.match(source, /\$slots\['title-actions'\]/)
  assert.match(source, /<slot name="row-actions" :provider="provider" :index="index" \/>/)
  // 标题用“启用”的 title + 使用中徽章
  assert.match(source, /:title="\$t\('settings\.useThisConfig'\)"/)
  assert.match(source, /:title="\$t\('settings\.currentInUse'\)"/)
  // 表单可接收 adapter / copy / listPolicy 等新契约，且旧 kind 仅作为兼容入口
  for (const prop of ['adapter', 'listPolicy', 'avatarLetter', 'channelDefaults', 'keyApplyUrl', 'copy', 'apiBaseType']) {
    assert.match(source, new RegExp(`${prop}: \\{`), prop)
  }
  assert.match(source, /:adapter="resolvedAdapter"/)
  assert.match(source, /:copy="formCopy"/)
  assert.match(source, /listPolicy: \{ type: Object, default: \(\) => \(\{ onDeleteActive: 'none' \}\) \}/)
})
