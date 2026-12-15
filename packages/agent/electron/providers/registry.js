'use strict'

/**
 * Main-process provider registration (provider onboarding guide §4.1, M1).
 *
 * This module deliberately contains no built-in provider imports. Capability
 * consumers depend on this small registry, while providers/index.js owns the
 * built-in composition root. Tests and future transports can therefore add a
 * provider without changing any platform consumer.
 *
 * A registration item is plain data plus lazy loaders. It must not require
 * Electron or an agent module at load time: the item is evaluated when the
 * composition root loads, which can happen in a plain Node test process.
 */
const { registerChannelGroup } = require('../../shared/ipcChannels')

const ID_PATTERN = /^[a-z][a-z0-9_-]*$/

// Parts of a registration item that must be functions when declared.
const FUNCTION_PARTS = ['setupHandlers', 'resetRuntime']

function validateProviderDefinition(definition) {
  const errors = []
  const { id } = definition || {}
  if (!definition || typeof definition !== 'object' || Array.isArray(definition)) {
    return ['provider definition must be an object']
  }
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
    errors.push('provider id must be a lowercase identifier')
  }
  if (typeof definition.displayName !== 'string' || !definition.displayName.trim()) {
    errors.push(`provider ${id} requires a displayName`)
  }
  for (const part of FUNCTION_PARTS) {
    if (definition[part] !== undefined && typeof definition[part] !== 'function') {
      errors.push(`provider ${id}: ${part} must be a function`)
    }
  }
  if (definition.channels !== undefined && (typeof definition.channels !== 'object' || definition.channels === null)) {
    errors.push(`provider ${id}: channels must be a channel group object`)
  }
  if (definition.aliases !== undefined && !Array.isArray(definition.aliases)) {
    errors.push(`provider ${id}: aliases must be an array of lowercase strings`)
  }
  return errors
}

function createProviderRegistry() {
  const providers = new Map()
  const listeners = new Set()

  function registerProvider(definition) {
    const errors = validateProviderDefinition(definition)
    const id = definition && definition.id
    if (errors.length) throw new TypeError(errors.join('; '))
    if (providers.has(id)) {
      throw new Error(`provider ${id} is already registered`)
    }
    // The channel group joins the IPC registry first: a duplicate channel fails
    // the registration before any provider state is visible.
    if (definition.channels) registerChannelGroup(id, definition.channels)
    providers.set(id, definition)
    for (const listener of listeners) listener(definition)
    return definition
  }

  function getProvider(id) {
    return providers.get(id) || null
  }

  function getProviders() {
    return Array.from(providers.values())
  }

  function getProviderIds() {
    return Array.from(providers.keys())
  }

  function hasProvider(id) {
    return providers.has(id)
  }

  /** Resolve a provider by id or alias (lower-cased). Returns null when unknown. */
  function resolveProvider(value) {
    const raw = String(value || '').trim().toLowerCase()
    if (!raw) return null
    const direct = providers.get(raw)
    if (direct) return direct
    return getProviders().find((provider) => provider.aliases?.includes(raw)) || null
  }

  function subscribeProviders(listener) {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }

  return {
    registerProvider,
    registerCliProvider: registerProvider,
    getProvider,
    getProviders,
    getProviderIds,
    hasProvider,
    resolveProvider,
    subscribeProviders,
  }
}

const defaultRegistry = createProviderRegistry()

module.exports = {
  createProviderRegistry,
  validateProviderDefinition,
  registerProvider: defaultRegistry.registerProvider,
  registerCliProvider: defaultRegistry.registerCliProvider,
  getProvider: defaultRegistry.getProvider,
  getProviders: defaultRegistry.getProviders,
  getProviderIds: defaultRegistry.getProviderIds,
  hasProvider: defaultRegistry.hasProvider,
  resolveProvider: defaultRegistry.resolveProvider,
  subscribeProviders: defaultRegistry.subscribeProviders,
}
