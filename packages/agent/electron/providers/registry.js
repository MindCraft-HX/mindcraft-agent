'use strict'

/**
 * Main-process provider registration.
 *
 * This module deliberately contains no built-in provider imports. Capability
 * consumers depend on this small registry, while providers/index.js owns the
 * built-in composition root. Tests and future transports can therefore add a
 * provider without changing any platform consumer.
 */
function createProviderRegistry() {
  const providers = new Map()

  function registerProvider(definition) {
    if (!definition || typeof definition !== 'object') {
      throw new TypeError('provider definition must be an object')
    }
    const { id, displayName } = definition
    if (typeof id !== 'string' || !/^[a-z][a-zA-Z0-9_-]*$/.test(id)) {
      throw new TypeError('provider id must be an alphanumeric identifier')
    }
    if (typeof displayName !== 'string' || !displayName.trim()) {
      throw new TypeError(`provider ${id} requires a displayName`)
    }
    if (providers.has(id)) {
      throw new Error(`provider ${id} is already registered`)
    }
    providers.set(id, definition)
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

  return {
    registerProvider,
    registerCliProvider: registerProvider,
    getProvider,
    getProviders,
    getProviderIds,
    hasProvider,
  }
}

const defaultRegistry = createProviderRegistry()

module.exports = {
  createProviderRegistry,
  registerProvider: defaultRegistry.registerProvider,
  registerCliProvider: defaultRegistry.registerCliProvider,
  getProvider: defaultRegistry.getProvider,
  getProviders: defaultRegistry.getProviders,
  getProviderIds: defaultRegistry.getProviderIds,
  hasProvider: defaultRegistry.hasProvider,
}
