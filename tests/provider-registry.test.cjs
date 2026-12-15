'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const registryCore = require('../packages/agent/electron/providers/registry')
const compositionRoot = require('../packages/agent/electron/providers')
const {
  createProviderRegistry,
  getProvider,
  getProviders,
  getProviderIds,
  resolveProvider,
} = registryCore
const channels = require('../packages/agent/shared/ipcChannels')

// 组合根与注册核心导出同一个默认注册表；注册项在加载期不触碰 Electron / agent 模块，
// 普通 Node 进程 require 即完成内建三家的登记。
assert.equal(compositionRoot, registryCore)

test('provider registry preserves declaration order and exposes the CLI alias', () => {
  const registry = createProviderRegistry()
  const first = { id: 'first-cli', displayName: 'First CLI' }
  const second = { id: 'second-cli', displayName: 'Second CLI' }

  assert.equal(registry.registerProvider(first), first)
  assert.equal(registry.registerCliProvider(second), second)
  assert.deepEqual(registry.getProviderIds(), ['first-cli', 'second-cli'])
  assert.deepEqual(registry.getProviders(), [first, second])
  assert.equal(registry.getProvider('first-cli'), first)
  assert.equal(registry.getProvider('missing'), null)
  assert.equal(registry.hasProvider('second-cli'), true)
})

test('provider registry rejects incomplete, malformed or duplicate declarations', () => {
  const registry = createProviderRegistry()
  assert.throws(() => registry.registerProvider(null), /must be an object/)
  assert.throws(() => registry.registerProvider({ id: 'Bad ID', displayName: 'Bad' }), /lowercase identifier/)
  assert.throws(() => registry.registerProvider({ id: 'valid' }), /requires a displayName/)
  assert.throws(() => registry.registerProvider({ id: 'valid', displayName: 'V', setupHandlers: 'nope' }), /setupHandlers must be a function/)
  assert.throws(() => registry.registerProvider({ id: 'valid', displayName: 'V', resetRuntime: 42 }), /resetRuntime must be a function/)
  assert.throws(() => registry.registerProvider({ id: 'valid', displayName: 'V', channels: 'claude-get-key' }), /channels must be a channel group/)
  assert.throws(() => registry.registerProvider({ id: 'valid', displayName: 'V', aliases: 'claude' }), /aliases must be an array/)
  assert.equal(registry.getProviderIds().length, 0, '校验失败不留下半成品')
  registry.registerProvider({ id: 'valid', displayName: 'Valid' })
  assert.throws(
    () => registry.registerProvider({ id: 'valid', displayName: 'Duplicate' }),
    /already registered/,
  )
})

test('registering a provider joins its channel group to the IPC registry; duplicates fail first', () => {
  const registry = createProviderRegistry()
  const group = channels.defineChannelGroup('reg-probe', { AGENT_QUERY: { api: 'regProbeAgentQuery' } })
  registry.registerProvider({ id: 'reg-probe', displayName: 'Reg Probe', channels: group })
  assert.equal(channels.getChannelGroup('reg-probe'), group)
  assert.equal(channels.ALL_CHANNELS.has('reg-probe:agent-query'), true)

  // 与既有组撞名的通道：注册失败，且 provider 不进注册表
  const colliding = channels.createChannelGroup({ A: 'get-setting' })
  assert.throws(
    () => registry.registerProvider({ id: 'reg-collide', displayName: 'Collide', channels: colliding }),
    /duplicate IPC channel get-setting in reg-collide and core/,
  )
  assert.equal(registry.getProvider('reg-collide'), null)
  assert.equal(channels.getChannelGroup('reg-collide'), null)
})

test('resolveProvider matches the id and aliases case-insensitively', () => {
  const registry = createProviderRegistry()
  registry.registerProvider({ id: 'acme', displayName: 'Acme', aliases: ['acme-cli', 'ac'] })
  assert.equal(registry.resolveProvider('acme').id, 'acme')
  assert.equal(registry.resolveProvider(' ACME-CLI ').id, 'acme')
  assert.equal(registry.resolveProvider('unknown'), null)
  assert.equal(registry.resolveProvider(''), null)
})

test('subscribeProviders notifies later registrations and can be unsubscribed', () => {
  const registry = createProviderRegistry()
  const seen = []
  const unsubscribe = registry.subscribeProviders((definition) => seen.push(definition.id))
  registry.registerProvider({ id: 'seen-1', displayName: 'One' })
  unsubscribe()
  registry.registerProvider({ id: 'seen-2', displayName: 'Two' })
  assert.deepEqual(seen, ['seen-1'])
})

test('built-in composition root: existing providers are registered with channels and lifecycle', () => {
  // 内建三家的注册顺序即生产入口的挂载顺序（claude → codex → codebuddy，与逐家手写时一致）
  assert.deepEqual(getProviderIds().slice(0, 3), ['claude', 'codex', 'codebuddy'])
  for (const provider of getProviders()) {
    const { id } = provider
    assert.equal(typeof provider.setupHandlers, 'function', `${id} setupHandlers`)
    assert.equal(typeof provider.resetRuntime, 'function', `${id} resetRuntime`)
    assert.ok(provider.channels && Object.isFrozen(provider.channels), `${id} channels`)
    assert.equal(channels.getChannelGroup(id), provider.channels, `${id} 的通道组即 IPC 注册表里的那张表`)
    const compatAlias = channels[`${id.toUpperCase()}_CHANNELS`]
    assert.ok(compatAlias, `${id} 的兼容别名常量存在（缺口 N5）`)
    assert.deepEqual({ ...compatAlias }, { ...provider.channels }, `${id}.${'channels'} 与兼容别名一致`)
    assert.equal(typeof provider.displayName, 'string')
    assert.ok(provider.aliases.includes(id), `${id} 的 aliases 含规范 id`)
  }
  assert.equal(resolveProvider('code-buddy').id, 'codebuddy')
  assert.equal(resolveProvider('code-x').id, 'codex')
  assert.equal(resolveProvider('claude-code').id, 'claude')
  assert.equal(resolveProvider('nope'), null)
})
