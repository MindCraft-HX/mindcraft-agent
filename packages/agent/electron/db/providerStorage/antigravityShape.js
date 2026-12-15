'use strict'

const VALID_RUN_MODES = Object.freeze(['default', 'accept-edits', 'plan'])

function normalizeAntigravityRunMode(value) {
  const mode = String(value || '').trim()
  return VALID_RUN_MODES.includes(mode) ? mode : 'default'
}

function normalizeStoredBaseUrl(value) {
  return String(value || '').trim().replace(/\/+$/, '').replace(/\/v1beta$/i, '')
}

function normalizeAntigravityProviderStorageShape({ config = {}, metadata = {}, provider = {} } = {}) {
  const source = { ...config, ...provider }
  return {
    config: {
      key: String(source.key || '').trim(),
      url: normalizeStoredBaseUrl(source.url),
      model: String(source.model || '').trim(),
      // 只保存用户选择，不保存/伪造可选档位；可选值来自 ACP configOptions。
      thoughtLevel: String(source.thoughtLevel || '').trim(),
      runMode: normalizeAntigravityRunMode(source.runMode),
      noProxy: source.noProxy !== false,
    },
    metadata: {
      website: String(metadata.website || source.website || '').trim(),
      note: String(metadata.note || source.note || '').trim(),
    },
  }
}

function toAntigravityRuntime({ key = '', url = '', model = '', thoughtLevel = '', runMode = '', noProxy = true } = {}) {
  return {
    apiKey: String(key || '').trim(),
    baseUrl: normalizeStoredBaseUrl(url),
    model: String(model || '').trim(),
    thoughtLevel: String(thoughtLevel || '').trim(),
    runMode: normalizeAntigravityRunMode(runMode),
    noProxy: noProxy !== false,
  }
}

module.exports = {
  VALID_RUN_MODES,
  normalizeAntigravityRunMode,
  normalizeAntigravityProviderStorageShape,
  toAntigravityRuntime,
}
