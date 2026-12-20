'use strict'

const {
  cloneJson,
  getCustomHeader,
  objectValue,
  ownValue,
  redactCcSwitchSecrets,
  stringValue,
} = require('./ccSwitchCodec')

const VALID_RUN_MODES = Object.freeze(['default', 'accept-edits', 'plan'])
const MINDCRAFT_SETTING_FIELDS = [
  'key', 'apiKey', 'url', 'model', 'models', 'thoughtLevel', 'runMode', 'noProxy',
  'settingsConfig', 'ccSwitchAppType', 'ccSwitchId', 'effort', 'authMode',
]

function normalizeAntigravityRunMode(value) {
  const mode = String(value || '').trim()
  return VALID_RUN_MODES.includes(mode) ? mode : 'accept-edits'
}

function normalizeStoredBaseUrl(value) {
  return String(value || '').trim().replace(/\/+$/, '').replace(/\/v1beta$/i, '')
}

function readAntigravityConnection(source = {}, metadata = {}) {
  const settings = objectValue(source.settingsConfig)
  const env = objectValue(settings.env)
  const config = objectValue(settings.config)
  const configModel = objectValue(config.model)
  const gateway = objectValue(settings.gateway)
  const mindcraft = {
    ...objectValue(objectValue(metadata).mindcraft),
    ...objectValue(objectValue(source.meta).mindcraft),
  }
  const headerKey = getCustomHeader(settings, ['x-goog-api-key'])
  const rawModel = ownValue(source, 'model', ownValue(settings, 'model',
    ownValue(configModel, 'name', ownValue(env, 'GEMINI_MODEL', gateway.defaultModel))))
  const models = Array.isArray(gateway.models)
    ? gateway.models
    : (Array.isArray(source.models) ? source.models : [])
  return {
    key: stringValue(ownValue(source, 'key',
      ownValue(settings, 'key', ownValue(settings, 'apiKey',
        ownValue(env, 'GEMINI_API_KEY', ownValue(gateway, 'apiKey', headerKey)))))),
    url: stringValue(ownValue(source, 'url',
      ownValue(settings, 'url', ownValue(env, 'GOOGLE_GEMINI_BASE_URL', gateway.url)))),
    model: typeof rawModel === 'string' ? rawModel.trim() : '',
    thoughtLevel: stringValue(ownValue(source, 'thoughtLevel',
      ownValue(settings, 'thoughtLevel', mindcraft.thoughtLevel))),
    runMode: normalizeAntigravityRunMode(ownValue(source, 'runMode',
      ownValue(settings, 'runMode', mindcraft.runMode))),
    noProxy: ownValue(source, 'noProxy', ownValue(settings, 'noProxy', mindcraft.noProxy)) !== false,
    models: cloneJson(models),
    ccSwitchAppType: stringValue(source.ccSwitchAppType) || 'agy',
  }
}

/** Build the current app_type=agy settings_config shape without inventing a Google endpoint. */
function buildAntigravitySettingsConfig(provider = {}, { includeSecrets = true } = {}) {
  const raw = cloneJson(objectValue(provider.settingsConfig))
  const connection = readAntigravityConnection(provider)
  for (const field of MINDCRAFT_SETTING_FIELDS) delete raw[field]

  const env = objectValue(raw.env)
  const config = objectValue(raw.config)
  const gateway = objectValue(raw.gateway)
  // A live gateway apiKey is represented canonically in env; do not duplicate it in exports.
  delete gateway.apiKey

  let url = connection.url
  const existingUrl = stringValue(env.GOOGLE_GEMINI_BASE_URL)
  if (existingUrl && normalizeStoredBaseUrl(existingUrl) === normalizeStoredBaseUrl(url)) {
    url = existingUrl
  }
  env.GEMINI_API_KEY = includeSecrets ? connection.key : ''
  if (url) env.GOOGLE_GEMINI_BASE_URL = url
  else delete env.GOOGLE_GEMINI_BASE_URL
  env.GEMINI_MODEL = connection.model

  config.model = {
    ...objectValue(config.model),
    name: connection.model,
  }
  gateway.wireProtocol = stringValue(gateway.wireProtocol) || 'genai'
  gateway.models = cloneJson(connection.models)
  if (connection.model && !gateway.models.includes(connection.model)) gateway.models.unshift(connection.model)
  if (connection.model) gateway.defaultModel = connection.model

  const headers = objectValue(gateway.customHeaders)
  if (includeSecrets && connection.key && gateway.wireProtocol === 'genai') {
    // env is canonical. Remove every auto-projected Google header, including a
    // stale value left after the user rotates the channel key.
    for (const name of Object.keys(headers)) {
      if (name.toLowerCase() === 'x-goog-api-key') delete headers[name]
    }
  }
  gateway.customHeaders = headers
  raw.env = env
  raw.config = config
  raw.gateway = gateway
  return includeSecrets ? raw : redactCcSwitchSecrets(raw)
}

function normalizeAntigravityProviderStorageShape({ config = {}, metadata = {}, provider = {} } = {}) {
  const source = { ...objectValue(config), ...objectValue(provider) }
  const nextMetadata = {
    ...objectValue(metadata),
    ...objectValue(source.meta),
  }
  const connection = readAntigravityConnection(source, nextMetadata)
  const settingsConfig = buildAntigravitySettingsConfig({
    ...source,
    ...connection,
    settingsConfig: source.settingsConfig,
  })
  const mindcraft = {
    ...objectValue(nextMetadata.mindcraft),
    thoughtLevel: connection.thoughtLevel,
    runMode: connection.runMode,
    noProxy: connection.noProxy,
  }
  return {
    config: {
      key: connection.key,
      url: normalizeStoredBaseUrl(connection.url),
      model: connection.model,
      // 只保存用户选择，不保存/伪造可选档位；可选值来自 ACP configOptions。
      thoughtLevel: connection.thoughtLevel,
      runMode: connection.runMode,
      noProxy: connection.noProxy,
      settingsConfig,
      ccSwitchAppType: connection.ccSwitchAppType,
      models: connection.models,
    },
    metadata: {
      ...nextMetadata,
      website: stringValue(nextMetadata.website || source.website),
      note: stringValue(nextMetadata.note || source.note),
      mindcraft,
    },
  }
}

function toAntigravityRuntime(config = {}) {
  const connection = readAntigravityConnection(config)
  return {
    apiKey: connection.key,
    baseUrl: normalizeStoredBaseUrl(connection.url),
    model: connection.model,
    thoughtLevel: connection.thoughtLevel,
    runMode: connection.runMode,
    noProxy: connection.noProxy,
    // Importing/applying an API channel selects the API usage path explicitly.
    authMode: 'apiKey',
  }
}

module.exports = {
  VALID_RUN_MODES,
  buildAntigravitySettingsConfig,
  normalizeAntigravityRunMode,
  normalizeAntigravityProviderStorageShape,
  normalizeStoredBaseUrl,
  readAntigravityConnection,
  toAntigravityRuntime,
}
