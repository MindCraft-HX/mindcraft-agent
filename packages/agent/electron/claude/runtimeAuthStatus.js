'use strict'

function readCredential(value) {
  return String(value || '').trim()
}

/**
 * Public, secret-free view of the credentials that the Claude runtime can use.
 * An active provider is authoritative: an incomplete row must not borrow a
 * credential left behind by another channel.
 */
function resolveClaudeRuntimeAuthStatus({ runtimeConfig = {}, settingsJson = null, env = {} } = {}) {
  if (runtimeConfig.activeProvider) {
    return readCredential(runtimeConfig.apiKey)
      ? { hasApiKey: true, source: 'active-provider' }
      : { hasApiKey: false, source: 'none' }
  }
  if (readCredential(runtimeConfig.apiKey)) {
    return { hasApiKey: true, source: 'runtime-config' }
  }
  const settings = settingsJson && typeof settingsJson === 'object' ? settingsJson : {}
  const settingsKey = settings.env?.ANTHROPIC_AUTH_TOKEN
    || settings.env?.ANTHROPIC_API_KEY
    || settings.primaryApiKey
    || settings.apiKey
  if (readCredential(settingsKey)) return { hasApiKey: true, source: 'settings' }
  const environmentKey = env?.ANTHROPIC_AUTH_TOKEN || env?.ANTHROPIC_API_KEY
  if (readCredential(environmentKey)) return { hasApiKey: true, source: 'environment' }
  return { hasApiKey: false, source: 'none' }
}

module.exports = { resolveClaudeRuntimeAuthStatus }
