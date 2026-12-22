'use strict';

/** WorkBuddy stream-json differences; process lifecycle lives in shared/. */

const { setEnvironmentKey } = require('../shared/envCredentials');
const { toAnthropicRuntimeBaseUrl } = require('../shared/channelProbe');
const { normalizeCodebuddyContextWindowForCli } = require('./contextWindow');

const {
  StreamJsonCliClient,
  StreamJsonCliThread,
  isWindowsCommandShim,
  terminateOwnedChild,
  describeSpawnFailure: describeTransportSpawnFailure,
} = require('../shared/streamJsonTransport');

const PERMISSION_MODES = Object.freeze({
  AUTO: 'auto',
  READONLY: 'readonly',
});

function normalizeCodebuddyPermissionMode(value) {
  return String(value || '').trim() === PERMISSION_MODES.READONLY
    ? PERMISSION_MODES.READONLY
    : PERMISSION_MODES.AUTO;
}

/**
 * API Key 模式下可以放心使用的基址：带主机名的 http / https 地址。
 *
 * CLI 没有 CODEBUDDY_BASE_URL 时会把请求发到 CodeBuddy 官方网关（https://www.codebuddy.ai/v2），
 * 所以对启动来说“基址为空”和“基址不是合法地址”是一回事：Key 都不能交给 CLI
 * （docs/codehub/migration-plan.md 附录 I.5 第 2 条、附录 B“主进程加闸”）。
 */
function isUsableApiBaseUrl(baseUrl) {
  const text = String(baseUrl ?? '').trim();
  if (!text) return false;
  let parsed;
  try {
    parsed = new URL(text);
  } catch (_) {
    return false;
  }
  return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.hostname);
}

const API_BASE_URL_REQUIRED_MESSAGE = 'CodeBuddy CLI not started: the channel has an API key but no valid http(s) API base URL, '
  + 'so the key was not passed to the CLI. Without a base URL the CLI sends requests to the CodeBuddy official gateway '
  + '(https://www.codebuddy.ai/v2). Fill in the channel\'s API base URL in Settings, or switch to account mode.';

/**
 * 渠道存的 API 格式（settingsConfig.api 的取值）：只有 openai-responses 走 Responses，其余一律按 Chat Completions——
 * 与 CLI 自己的判断一致（它只认 openai-responses / openai-codex-responses / azure-openai-responses 三个值）。
 */
const RESPONSES_API = 'openai-responses';

/**
 * Responses 格式靠一条型号配置选出来（docs/codehub/migration-plan.md 附录 I.1）：只给两个环境变量时 CLI 永远发
 * Chat Completions。这里用环境变量 ACC_PRODUCT_CONFIG_V3 内联这条配置，不往用户目录写文件。
 *
 * 选它而不是 models.json 的理由（附录 B“API 格式”一行）：每个 CLI 进程只带自己这一条，多个渠道用同一个型号名
 * 互不干扰；不写 ~/.codebuddy，也不挪 CODEBUDDY_CONFIG_DIR（会话扫描、日志路径都不用跟着改）。
 * 已知代价：它是没有正式文档的内部接口（只在 CLI 2.185.0 上实测过）；里面的 apiKey 不展开 ${VAR}，所以这里
 * 不写 apiKey，Key 仍由 CODEBUDDY_API_KEY 给；型号不带 custom 标记，请求体多出 temperature 与 cache_retention。
 */
const ACC_PRODUCT_CONFIG_ENV = 'ACC_PRODUCT_CONFIG_V3';

/**
 * 型号配置里声明的档位：CLI 认的六个值。不声明 supportedEfforts 时 --effort 到不了请求，档位也到不了请求
 * （附录 I.4）；声明后 Responses 格式下 reasoning.effort 跟着 --effort 变。
 */
const RESPONSES_SUPPORTED_EFFORTS = Object.freeze(['minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
const RESPONSES_DEFAULT_EFFORT = 'medium';

const RESPONSES_MODEL_REQUIRED_MESSAGE = 'CodeBuddy CLI not started: the channel uses the OpenAI Responses format, '
  + 'which needs a model name to build the CLI model configuration. Fill in the channel\'s default model in Settings.';

function isResponsesApi(api) {
  return String(api ?? '').trim() === RESPONSES_API;
}

function isAnthropicApi(api) {
  return /^anthropic/i.test(String(api ?? '').trim());
}

/**
 * Responses 格式的型号配置（ACC_PRODUCT_CONFIG_V3 的值）。请求发往 `{baseUrl}/responses`，型号 id 就是发出去的
 * model，必须是端点认识的真实型号名。里面不出现 Key。
 */
function buildResponsesProductConfig({ baseUrl = '', model = '' } = {}) {
  return JSON.stringify({
    models: [{
      id: model,
      name: model,
      api: RESPONSES_API,
      url: baseUrl,
      supportsReasoning: true,
      supportsToolCall: true,
      reasoning: { defaultEffort: RESPONSES_DEFAULT_EFFORT, supportedEfforts: [...RESPONSES_SUPPORTED_EFFORTS] },
    }],
    availableModels: [model],
  });
}

/**
 * 启动闸：Key 非空而基址不可用时，返回一个带 code / reason 的错误；其余情况返回 null。
 *
 * 账号模式下 agent 传进来的 Key 是空串，不会落到这里。错误文本是固定字面量——不带 Key，也不回显基址。
 * Responses 格式的渠道另有一道：没有型号就建不出型号配置，同样拒绝启动（基址的闸先判）。
 */
function apiConnectionLaunchError({ apiKey, baseUrl, api = '', model = '' } = {}) {
  if (String(apiKey ?? '').trim() && !isUsableApiBaseUrl(baseUrl)) {
    const error = new Error(API_BASE_URL_REQUIRED_MESSAGE);
    error.code = 'CODEBUDDY_BASE_URL_REQUIRED';
    error.reason = String(baseUrl ?? '').trim() ? 'base_url_invalid' : 'base_url_missing';
    return error;
  }
  if (String(apiKey ?? '').trim() && isResponsesApi(api) && !String(model ?? '').trim()) {
    const error = new Error(RESPONSES_MODEL_REQUIRED_MESSAGE);
    error.code = 'CODEBUDDY_RESPONSES_MODEL_REQUIRED';
    error.reason = 'model_missing';
    return error;
  }
  return null;
}

function buildCodebuddyCliArgs({
  threadId = '',
  model = '',
  effort = '',
  contextWindow = '',
  permissionMode = PERMISSION_MODES.AUTO,
  additionalDirectories = [],
  capabilities = null,
  inputFormat = '',
  mcpConfigPath = '',
} = {}) {
  const args = ['-p', '--output-format', 'stream-json'];
  if (model) args.push('--model', model);
  if (effort && capabilities?.effort !== false && ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(effort)) {
    args.push('--effort', effort);
  }
  // 上下文窗口：auto/空省略（由 CLI 决定）；default/max/整数 tokens 透传。
  // 能力探测明确为旧版 CLI（不支持 --context-window）时不传，避免启动失败。
  const contextWindowValue = normalizeCodebuddyContextWindowForCli(contextWindow);
  if (contextWindowValue && capabilities?.contextWindow !== false) {
    args.push('--context-window', contextWindowValue);
  }
  if (threadId) args.push('-r', threadId);
  if (normalizeCodebuddyPermissionMode(permissionMode) === PERMISSION_MODES.AUTO) args.push('-y');
  const dirs = capabilities?.additionalDirectories !== false && Array.isArray(additionalDirectories)
    ? additionalDirectories
    : [];
  for (const directory of dirs) {
    if (directory) args.push('--add-dir', directory);
  }
  if (inputFormat) args.push('--input-format', inputFormat);
  // 每轮编排 MCP 配置走独立临时文件。不传 --strict-mcp-config：实测该参数会
  // 连同用户自己的 ~/.codebuddy/.mcp.json 一起禁掉，我们只追加自己的 server。
  if (mcpConfigPath) args.push('--mcp-config', mcpConfigPath);
  return args;
}

function toContentBlocks(input) {
  const parts = Array.isArray(input)
    ? input
    : [{ type: 'text', text: typeof input === 'string' ? input : '' }];
  const blocks = [];
  for (const part of parts) {
    if (!part || typeof part !== 'object') continue;
    if (part.type === 'text' && typeof part.text === 'string' && part.text) {
      blocks.push({ type: 'text', text: part.text });
    } else if (part.type === 'image' && part.source) {
      const { type, media_type: mediaType, data } = part.source;
      if (type === 'base64' && mediaType && data) {
        blocks.push({ type: 'image', source: { type: 'base64', media_type: mediaType, data } });
      }
    }
  }
  return blocks;
}

class CodebuddyCliThread extends StreamJsonCliThread {}

class CodebuddyCliClient extends StreamJsonCliClient {
  constructor({
    executablePath,
    apiKey = '',
    baseUrl = '',
    api = '',
    capabilities = null,
    env = process.env,
    spawnImpl,
    execFileImpl,
    platform = process.platform,
    resultExitGraceMs,
    abortDrainMs,
    abortExitGraceMs,
  } = {}) {
    super({
      executablePath,
      displayName: 'CodeBuddy CLI',
      env,
      secret: apiKey,
      spawnImpl,
      execFileImpl,
      platform,
      resultExitGraceMs,
      abortDrainMs,
      abortExitGraceMs,
      threadFactory: (client, id, options) => new CodebuddyCliThread(client, id, options),
      prepareInput({ input, threadId, threadOptions, client }) {
        // 启动闸放在构造环境变量之前：拒绝的时候还没有 spawn，Key 不出主进程。
        const blocked = apiConnectionLaunchError({
          apiKey: client.apiKey,
          baseUrl: client.baseUrl,
          api: client.api,
          model: threadOptions.model,
        });
        if (blocked) throw blocked;
        const blocks = toContentBlocks(input);
        const hasImages = blocks.some(block => block.type === 'image');
        const stdinPayload = hasImages
          ? `${JSON.stringify({
            type: 'user',
            message: { role: 'user', content: blocks },
          })}\n`
          : blocks.map(block => block.text).join('\n\n');
        const args = buildCodebuddyCliArgs({
          ...threadOptions,
          threadId,
          capabilities: client.capabilities,
          inputFormat: hasImages ? 'stream-json' : '',
        });
        // Both usage paths are explicit: account mode must not inherit an API
        // credential from the parent shell, and API mode always uses the active row.
        const anthropicChannel = isAnthropicApi(client.api);
        const effectiveBaseUrl = anthropicChannel
          ? toAnthropicRuntimeBaseUrl(client.baseUrl)
          : client.baseUrl;
        let childEnv = setEnvironmentKey({
          ...client.env,
          ...(threadOptions.extraEnv && typeof threadOptions.extraEnv === 'object'
            ? threadOptions.extraEnv
            : null),
        }, 'CODEBUDDY_API_KEY', client.apiKey);
        childEnv = setEnvironmentKey(childEnv, 'CODEBUDDY_BASE_URL', effectiveBaseUrl);
        if (anthropicChannel) {
          childEnv = setEnvironmentKey(childEnv, 'ANTHROPIC_BASE_URL', effectiveBaseUrl);
        }
        // 按渠道存的 API 格式分流：Chat Completions 只靠上面两个环境变量；Responses 另带一条型号配置
        // （附录 I.1、I.5 第 1 条）。Chat 渠道把这个变量清掉，父进程环境里残留的型号配置不会改变它的格式。
        childEnv = setEnvironmentKey(childEnv, ACC_PRODUCT_CONFIG_ENV, isResponsesApi(client.api)
          ? buildResponsesProductConfig({ baseUrl: effectiveBaseUrl, model: String(threadOptions.model || '').trim() })
          : '');
        return { args, stdinPayload, env: childEnv, secret: client.apiKey };
      },
      onEvent(event, thread) {
        if (event?.type === 'system' && event?.subtype === 'init' && event?.session_id) {
          thread.id = event.session_id;
        }
      },
      // Protocol errors are carried by result.is_error and handled by the
      // transform layer; only process crashes use the default exit validator.
      isTerminalEvent: event => event?.type === 'result',
      stopOnTerminal: true,
      abortAfterTerminal: false,
      terminalCloseSuppressesExitError: false,
      exitAfterEof: 'bounded',
    });
    this.apiKey = apiKey;
    this.baseUrl = baseUrl;
    this.api = api;
    this.capabilities = capabilities;
  }
}

function describeSpawnFailure(error, { executablePath = '', workingDirectory = '' } = {}) {
  return describeTransportSpawnFailure(error, {
    displayName: 'CodeBuddy CLI', executablePath, workingDirectory,
  });
}

module.exports = {
  CodebuddyCliClient,
  CodebuddyCliThread,
  buildCodebuddyCliArgs,
  toContentBlocks,
  isWindowsCommandShim,
  terminateOwnedChild,
  describeSpawnFailure,
  isUsableApiBaseUrl,
  apiConnectionLaunchError,
  ACC_PRODUCT_CONFIG_ENV,
  RESPONSES_API,
  RESPONSES_DEFAULT_EFFORT,
  RESPONSES_SUPPORTED_EFFORTS,
  buildResponsesProductConfig,
  isResponsesApi,
  PERMISSION_MODES,
  normalizeCodebuddyPermissionMode,
};
