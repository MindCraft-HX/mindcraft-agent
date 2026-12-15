'use strict';

/**
 * 渠道移植转换模块（A.8 规格；P2 设置页"一键移植"消费）。
 *
 * 输入：MindCraft providers 表一行（agent_type/name/config_json），任意 agent
 * （claude / codex）的渠道均可移植——渠道与 agent 分离、整体可移植。
 * 输出（双模式）：
 *   runtime     —— 环境变量直配模式（主路径：SET_API_CONFIG 消费，
 *                  spawn 时注入 CODEBUDDY_API_KEY / CODEBUDDY_BASE_URL）
 *   modelsEntry —— models.json 条目模式（自定义多模型场景；apiKey 用
 *                  `${VAR}` 环境变量引用，不落明文文件）
 *
 * 三类协议转换（P0 实测）：
 *   OpenAI Chat    → api:'chat'，url 补 /chat/completions
 *   OpenAI Responses → api:'openai-responses'，url 原样
 *   Anthropic      → 按 base_url 域名匹配同厂商 OpenAI 端点
 *                    （bigmodel→/api/v1、kimi→/coding/v1、mindcraft→/v1）；
 *                    无匹配（如豆包）→ ok:false 列候选，不猜 URL
 */

const crypto = require('crypto');

const ENV_VAR_PREFIX = 'MC_CB_PORT';

/** Anthropic 渠道 → 同厂商 OpenAI 兼容端点映射（域名片段 → responses/chat 端点） */
const ANTHROPIC_VENDOR_ENDPOINTS = [
  { domainMatch: /bigmodel\.cn/i, url: 'https://open.bigmodel.cn/api/v1', api: 'openai-responses', vendor: 'zhipu' },
  { domainMatch: /kimi\.com/i, url: 'https://api.kimi.com/coding/v1', api: 'chat', vendor: 'kimi' },
  { domainMatch: /mindcraft\.com\.cn/i, url: 'https://api.mindcraft.com.cn/v1', api: 'openai-responses', vendor: 'mindcraft' },
];

/** 无厂商匹配时的候选（列出供用户选择，不猜默认） */
const MANUAL_ENDPOINT_CANDIDATES = [
  { vendor: 'volcengine/doubao', note: '火山方舟 OpenAI 兼容端点（ark.cn-beijing.volces.com /api/v3 系列）——以官方文档为准' },
];

function normalizeBaseUrl(raw) {
  return String(raw || '').trim().replace(/\/+$/, '');
}

function chatCompletionsUrl(baseUrl) {
  const base = normalizeBaseUrl(baseUrl);
  if (!base) return '';
  return /\/chat\/completions$/.test(base) ? base : `${base}/chat/completions`;
}

/** models.json 的 id 必须是端点认识的真实模型名（A.8 实测：GLM responses 拒绝自定义 id） */
function pickRealModelId(config = {}) {
  const direct = String(config.model || '').trim();
  if (direct) return direct;
  const list = Array.isArray(config.models) ? config.models : [];
  for (const m of list) {
    const id = String(m?.id || m?.name || '').trim();
    if (id) return id;
  }
  return '';
}

function makeEnvVarName(seed) {
  const hash = crypto.createHash('sha256').update(String(seed || '')).digest('hex').slice(0, 8).toUpperCase();
  return `${ENV_VAR_PREFIX}_${hash}`;
}

/**
 * 判定渠道协议分类。
 * @returns {'chat'|'responses'|'anthropic'|'unknown'}
 */
function classifyApiFormat(config = {}) {
  const format = String(config.apiFormat || config.api_format || '').trim().toLowerCase();
  if (format === 'chat' || format === 'openai-chat' || format === 'chat-completions') return 'chat';
  if (format === 'responses' || format === 'openai' || format === 'openai-responses') return 'responses';
  if (format === 'anthropic' || format === 'claude') return 'anthropic';
  return 'unknown';
}

/**
 * 渠道行 → CodeBuddy 配置（纯函数）。
 *
 * @param {{name:string, config:object, agentType?:string}} providerRow
 * @param {{modelsMode?: boolean}} [options] modelsMode=true 时附带 modelsEntry
 * @returns {{
 *   ok: boolean, reason?: string, warnings: string[],
 *   protocol: string, baseUrl: string, apiKey: string, model: string,
 *   runtime?: {apiKey:string, baseUrl:string, model:string},
 *   modelsEntry?: object, envVarName?: string, envBindings?: {envVar:string}[]
 * }}
 */
function portProviderToCodebuddy(providerRow = {}, options = {}) {
  const config = providerRow.config || {};
  const warnings = [];
  const kind = classifyApiFormat(config);
  const apiKey = String(config.key || config.apiKey || '').trim();
  const rawUrl = normalizeBaseUrl(config.url || config.baseUrl || config.endpoint || '');
  const model = pickRealModelId(config);

  let protocol = kind;
  let baseUrl = rawUrl;

  if (kind === 'chat') {
    baseUrl = chatCompletionsUrl(rawUrl);
  } else if (kind === 'responses') {
    baseUrl = rawUrl;
  } else if (kind === 'anthropic') {
    const vendor = ANTHROPIC_VENDOR_ENDPOINTS.find(v => v.domainMatch.test(rawUrl));
    if (!vendor) {
      return {
        ok: false,
        reason: 'anthropic_no_vendor_endpoint',
        warnings: [...warnings, '未匹配到同厂商 OpenAI 兼容端点，请人工确认'],
        candidates: MANUAL_ENDPOINT_CANDIDATES,
        protocol: kind,
        baseUrl: rawUrl,
        apiKey,
        model,
      };
    }
    protocol = vendor.api === 'chat' ? 'chat' : 'responses';
    baseUrl = vendor.api === 'chat' ? chatCompletionsUrl(vendor.url) : vendor.url;
    warnings.push(`Anthropic 渠道已转换为同厂商 ${vendor.vendor} OpenAI 端点（同 key 双协议）`);
  } else {
    return {
      ok: false,
      reason: 'unknown_api_format',
      warnings: [...warnings, '无法识别渠道协议（apiFormat 缺失或非标准值）'],
      protocol: kind,
      baseUrl: rawUrl,
      apiKey,
      model,
    };
  }

  if (!baseUrl) {
    return { ok: false, reason: 'missing_base_url', warnings, protocol, baseUrl: '', apiKey, model };
  }
  if (!apiKey) warnings.push('渠道未配置 API Key，移植后需补填');
  if (!model) warnings.push('渠道未声明模型名，需手动选择（GLM responses 端点要求真实模型名）');

  const result = {
    ok: true,
    warnings,
    protocol,
    baseUrl,
    apiKey,
    model,
    runtime: { apiKey, baseUrl, model },
  };

  if (options.modelsMode) {
    const envVarName = makeEnvVarName(`${providerRow.name}|${baseUrl}`);
    result.envVarName = envVarName;
    result.envBindings = [{ envVar: envVarName }];
    result.modelsEntry = {
      id: model || 'custom-model',
      name: String(providerRow.name || model || 'WorkBuddy Ported Channel'),
      vendor: String(providerRow.name || 'ported'),
      apiKey: `\${${envVarName}}`,
      url: baseUrl,
      api: protocol === 'chat' ? 'chat' : 'openai-responses',
    };
  }
  return result;
}

module.exports = {
  ANTHROPIC_VENDOR_ENDPOINTS,
  MANUAL_ENDPOINT_CANDIDATES,
  ENV_VAR_PREFIX,
  classifyApiFormat,
  chatCompletionsUrl,
  makeEnvVarName,
  normalizeBaseUrl,
  pickRealModelId,
  portProviderToCodebuddy,
};
