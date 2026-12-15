'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const {
  createProviderRegistry,
} = require('../packages/agent/electron/providers/registry')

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

test('provider registry rejects incomplete or duplicate declarations', () => {
  const registry = createProviderRegistry()
  assert.throws(() => registry.registerProvider(null), /must be an object/)
  assert.throws(() => registry.registerProvider({ id: 'Bad ID', displayName: 'Bad' }), /alphanumeric identifier/)
  assert.throws(() => registry.registerProvider({ id: 'valid' }), /displayName/)
  registry.registerProvider({ id: 'valid', displayName: 'Valid' })
  assert.throws(
    () => registry.registerProvider({ id: 'valid', displayName: 'Duplicate' }),
    /already registered/,
  )
})
