'use strict';

/**
 * CodeBuddy provider shape（参照 claudeShape.js 的 shape 边界模式）。
 *
 * 存储形态（config_json 列）：
 * - key：API Key（免登录自备 key，运行时经 CODEBUDDY_API_KEY 注入，
 *   不写明文文件 —— A.7 鉴权路径）
 * - url：API Base URL（CODEBUDDY_BASE_URL；OpenAI 兼容端点，含协议与版本段）
 * - model：默认模型 id（--model 透传；自定义模型 id 须被端点接受，
 *   GLM responses 端点要求真实模型名 —— A.8 移植结论）
 * - permissionMode：run_mode 两档 'auto'|'readonly'（A.4 决策②）
 *
 * metadata_json 列：website / note / appLanguage 等 UI 字段（与 claude 对齐，
 * P2 设置页消费）。
 */

const VALID_PERMISSION_MODES = ['auto', 'readonly'];

function normalizeCodebuddyPermissionMode(value) {
  const raw = String(value || '').trim();
  return VALID_PERMISSION_MODES.includes(raw) ? raw : 'readonly';
}

function normalizeCodebuddyUrl(value) {
  return String(value || '').trim().replace(/\s+/g, '');
}

/**
 * legacy provider payload（UI 形态）→ DAO config/metadata。
 * legacy 形态：{ name, key, url, model, permissionMode, website, note }
 */
function normalizeCodebuddyProviderStorageShape({ config = {}, metadata = {}, provider = {} } = {}) {
  const source = { ...config, ...provider };
  const storedConfig = {
    key: String(source.key || '').trim(),
    url: normalizeCodebuddyUrl(source.url),
    model: String(source.model || '').trim(),
    permissionMode: normalizeCodebuddyPermissionMode(source.permissionMode),
  };
  const storedMetadata = {
    website: String(metadata.website || source.website || '').trim(),
    note: String(metadata.note || source.note || '').trim(),
  };
  return { config: storedConfig, metadata: storedMetadata };
}

/**
 * DAO row config → 运行时注入参数（cliTransport 消费）。
 */
function toCodebuddyRuntime({ key = '', url = '', model = '', permissionMode = '' } = {}) {
  return {
    apiKey: String(key || '').trim(),
    baseUrl: normalizeCodebuddyUrl(url),
    model: String(model || '').trim(),
    permissionMode: normalizeCodebuddyPermissionMode(permissionMode),
  };
}

module.exports = {
  VALID_PERMISSION_MODES,
  normalizeCodebuddyPermissionMode,
  normalizeCodebuddyProviderStorageShape,
  normalizeCodebuddyUrl,
  toCodebuddyRuntime,
};
