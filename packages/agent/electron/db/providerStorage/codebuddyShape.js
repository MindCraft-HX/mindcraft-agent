'use strict';

const {
  cloneJson,
  normalizeChatCompletionsUrl,
  objectValue,
  ownValue,
  redactCcSwitchSecrets,
  stringValue,
  toOpenAiRuntimeBaseUrl,
} = require('./ccSwitchCodec');
const { toAnthropicRuntimeBaseUrl } = require('../../shared/channelProbe');

function isAnthropicCodebuddyApi(value) {
  return /^anthropic/i.test(String(value || '').trim());
}

const VALID_PERMISSION_MODES = ['auto', 'readonly'];
const SHARED_MODEL_FIELDS = ['vendor', 'url', 'apiKey', 'api'];
const MINDCRAFT_SETTING_FIELDS = [
  'key', 'model', 'permissionMode', 'effort', 'authMode', 'settingsConfig',
  'ccSwitchAppType', 'ccSwitchId',
];

function normalizeCodebuddyPermissionMode(value) {
  const raw = String(value || '').trim();
  return VALID_PERMISSION_MODES.includes(raw) ? raw : 'auto';
}

function normalizeCodebuddyUrl(value) {
  return String(value || '').trim().replace(/\s+/g, '');
}

function directSettingsToModel(settings, model) {
  const entry = cloneJson(settings);
  for (const field of [...SHARED_MODEL_FIELDS, ...MINDCRAFT_SETTING_FIELDS, 'id']) delete entry[field];
  if (model || entry.id) entry.id = model || entry.id;
  return entry;
}

function readCodebuddyConnection(source = {}, metadata = {}) {
  const settings = objectValue(source.settingsConfig);
  const mindcraft = {
    ...objectValue(objectValue(metadata).mindcraft),
    ...objectValue(objectValue(source.meta).mindcraft),
  };
  const hasSourceModels = Array.isArray(source.models);
  const settingsModels = Array.isArray(settings.models) ? settings.models : null;
  const hasDirectSettings = !settingsModels && Object.keys(settings).length > 0;
  const models = settingsModels || (hasSourceModels && !hasDirectSettings ? source.models : null);
  const requestedModel = stringValue(ownValue(source, 'model', ''));
  const selected = Array.isArray(models)
    ? (models.find(item => item && item.id === requestedModel) || models[0] || {})
    : {};
  const rawModel = ownValue(source, 'model',
    ownValue(settings, 'model', ownValue(settings, 'id',
      ownValue(selected, 'id', source.ccSwitchId))));
  const selectedHasKey = Object.prototype.hasOwnProperty.call(selected, 'apiKey')
    || Object.prototype.hasOwnProperty.call(selected, 'key');
  const selectedHasUrl = Object.prototype.hasOwnProperty.call(selected, 'url');
  return {
    key: selectedHasKey
      ? stringValue(ownValue(selected, 'apiKey', selected.key))
      : stringValue(ownValue(source, 'key',
        ownValue(settings, 'apiKey', ownValue(settings, 'key', selected.apiKey)))),
    url: selectedHasUrl
      ? normalizeCodebuddyUrl(selected.url)
      : normalizeCodebuddyUrl(ownValue(source, 'url', ownValue(settings, 'url', selected.url))),
    model: typeof rawModel === 'string' ? rawModel.trim() : '',
    api: stringValue(ownValue(source, 'api', ownValue(settings, 'api', selected.api))) || 'openai-completions',
    permissionMode: normalizeCodebuddyPermissionMode(ownValue(source, 'permissionMode',
      ownValue(settings, 'permissionMode', mindcraft.permissionMode))),
    effort: stringValue(ownValue(source, 'effort', ownValue(settings, 'effort', mindcraft.effort))),
    authMode: stringValue(ownValue(source, 'authMode', ownValue(settings, 'authMode', mindcraft.authMode))),
    models: Array.isArray(models)
      ? cloneJson(models)
      : (Object.keys(settings).length ? [directSettingsToModel(settings, stringValue(rawModel))] : []),
    ccSwitchAppType: stringValue(source.ccSwitchAppType).toLowerCase() || 'workbuddy',
    ccSwitchId: stringValue(source.ccSwitchId),
  };
}

/**
 * Build current WorkBuddy settings, or the direct CodeBuddy model shape when the
 * imported card explicitly retains app_type=codebuddy.
 */
function buildCodebuddySettingsConfig(provider = {}, { includeSecrets = true, appType = '' } = {}) {
  const targetAppType = stringValue(appType || provider.ccSwitchAppType).toLowerCase() === 'codebuddy'
    ? 'codebuddy'
    : 'workbuddy';
  const raw = cloneJson(objectValue(provider.settingsConfig));
  const connection = readCodebuddyConnection(provider);
  for (const field of MINDCRAFT_SETTING_FIELDS) delete raw[field];
  const url = (connection.api === 'openai-responses' || isAnthropicCodebuddyApi(connection.api))
    ? normalizeCodebuddyUrl(connection.url)
    : normalizeChatCompletionsUrl(connection.url);
  const key = includeSecrets ? connection.key : '';

  let result;
  if (targetAppType === 'codebuddy') {
    result = raw;
    if (Array.isArray(raw.models)) delete result.models;
    const selected = connection.models.find(item => item && item.id === connection.model)
      || connection.models[0];
    if (selected && typeof selected === 'object' && !Array.isArray(selected)) {
      Object.assign(result, cloneJson(selected));
      delete result.id;
    }
    result.url = url;
    result.apiKey = key;
    if (provider.vendor !== undefined || result.vendor !== undefined) {
      result.vendor = stringValue(ownValue(provider, 'vendor', result.vendor));
    }
    if (provider.api !== undefined) result.api = provider.api;
  } else {
    const wasDirect = !Array.isArray(raw.models);
    if (wasDirect) {
      const shared = {};
      for (const field of SHARED_MODEL_FIELDS) {
        if (raw[field] !== undefined) shared[field] = raw[field];
      }
      result = shared;
    } else {
      result = raw;
    }
    result.vendor = stringValue(ownValue(provider, 'vendor', raw.vendor));
    result.url = url;
    result.apiKey = key;
    result.api = connection.api;
    const models = cloneJson(connection.models);
    if (connection.model && !models.some(item => item?.id === connection.model)) models.unshift({ id: connection.model });
    result.models = models;
  }

  return includeSecrets ? result : redactCcSwitchSecrets(result);
}

/** legacy provider payload（UI 形态）→ DAO config/metadata，保留完整 CC Switch JSON。 */
function normalizeCodebuddyProviderStorageShape({ config = {}, metadata = {}, provider = {} } = {}) {
  const source = { ...objectValue(config), ...objectValue(provider) };
  const nextMetadata = {
    ...objectValue(metadata),
    ...objectValue(source.meta),
  };
  const connection = readCodebuddyConnection(source, nextMetadata);
  const settingsConfig = buildCodebuddySettingsConfig({
    ...source,
    ...connection,
    settingsConfig: source.settingsConfig,
  }, { appType: connection.ccSwitchAppType });
  const storedConfig = {
    key: connection.key,
    url: connection.url,
    model: connection.model,
    api: connection.api,
    permissionMode: connection.permissionMode,
    effort: connection.effort,
    authMode: connection.authMode,
    settingsConfig,
    ccSwitchAppType: connection.ccSwitchAppType,
    models: connection.models,
  };
  if (connection.ccSwitchId) storedConfig.ccSwitchId = connection.ccSwitchId;
  return {
    config: storedConfig,
    metadata: {
      ...nextMetadata,
      website: stringValue(nextMetadata.website || source.website),
      note: stringValue(nextMetadata.note || source.note),
      mindcraft: {
        ...objectValue(nextMetadata.mindcraft),
        permissionMode: connection.permissionMode,
        effort: connection.effort,
        authMode: connection.authMode,
      },
    },
  };
}

/**
 * DAO row config → 运行时注入参数；CLI baseUrl 始终是基址：Chat Completions 去掉完整的 /chat/completions 后缀，
 * OpenAI Responses 去掉完整的 /responses 后缀。存下来的 api（渠道的 API 格式）原样带给运行时，由传输层决定
 * 怎么分流——此前运行时不看它，openai-responses 的渠道也被当成 Chat 跑（附录 I.5 第 1 条）。
 */
function toCodebuddyRuntime(config = {}) {
  const connection = readCodebuddyConnection(config);
  if (isAnthropicCodebuddyApi(connection.api)) {
    const cleanAnthropicBase = normalizeCodebuddyUrl(connection.url)
      .replace(/\/+$/, '')
      .replace(/\/messages$/i, '')
      .replace(/\/+$/, '')
      .replace(/\/v1$/i, '')
      .replace(/\/+$/, '');
    return {
      apiKey: connection.key,
      baseUrl: toAnthropicRuntimeBaseUrl(cleanAnthropicBase),
      model: connection.model,
      permissionMode: connection.permissionMode,
      effort: connection.effort,
      api: connection.api,
      authMode: 'apiKey',
    };
  }
  const baseUrl = toOpenAiRuntimeBaseUrl(connection.url);
  return {
    apiKey: connection.key,
    baseUrl: connection.api === 'openai-responses'
      ? baseUrl.replace(/\/responses$/i, '')
      : baseUrl,
    model: connection.model,
    permissionMode: connection.permissionMode,
    effort: connection.effort,
    api: connection.api,
    // The global mode lives in runtime Conf; applying an imported API channel selects it explicitly.
    authMode: 'apiKey',
  };
}

module.exports = {
  VALID_PERMISSION_MODES,
  buildCodebuddySettingsConfig,
  isAnthropicCodebuddyApi,
  normalizeCodebuddyPermissionMode,
  normalizeCodebuddyProviderStorageShape,
  normalizeCodebuddyUrl,
  readCodebuddyConnection,
  toCodebuddyRuntime,
};
