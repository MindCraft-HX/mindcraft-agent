'use strict';

/** WorkBuddy stream-json differences; process lifecycle lives in shared/. */

const { setEnvironmentKey } = require('../shared/envCredentials');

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
 * 启动闸：Key 非空而基址不可用时，返回一个带 code / reason 的错误；其余情况返回 null。
 *
 * 账号模式下 agent 传进来的 Key 是空串，不会落到这里。错误文本是固定字面量——不带 Key，也不回显基址。
 */
function apiConnectionLaunchError({ apiKey, baseUrl } = {}) {
  if (!String(apiKey ?? '').trim() || isUsableApiBaseUrl(baseUrl)) return null;
  const error = new Error(API_BASE_URL_REQUIRED_MESSAGE);
  error.code = 'CODEBUDDY_BASE_URL_REQUIRED';
  error.reason = String(baseUrl ?? '').trim() ? 'base_url_invalid' : 'base_url_missing';
  return error;
}

function buildCodebuddyCliArgs({
  threadId = '',
  model = '',
  effort = '',
  permissionMode = PERMISSION_MODES.READONLY,
  additionalDirectories = [],
  capabilities = null,
  inputFormat = '',
} = {}) {
  const args = ['-p', '--output-format', 'stream-json'];
  if (model) args.push('--model', model);
  if (effort && capabilities?.effort !== false && ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(effort)) {
    args.push('--effort', effort);
  }
  if (threadId) args.push('-r', threadId);
  if (permissionMode === PERMISSION_MODES.AUTO) args.push('-y');
  const dirs = capabilities?.additionalDirectories !== false && Array.isArray(additionalDirectories)
    ? additionalDirectories
    : [];
  for (const directory of dirs) {
    if (directory) args.push('--add-dir', directory);
  }
  if (inputFormat) args.push('--input-format', inputFormat);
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
        const blocked = apiConnectionLaunchError({ apiKey: client.apiKey, baseUrl: client.baseUrl });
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
        let childEnv = setEnvironmentKey({
          ...client.env,
          ...(threadOptions.extraEnv && typeof threadOptions.extraEnv === 'object'
            ? threadOptions.extraEnv
            : null),
        }, 'CODEBUDDY_API_KEY', client.apiKey);
        childEnv = setEnvironmentKey(childEnv, 'CODEBUDDY_BASE_URL', client.baseUrl);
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
  PERMISSION_MODES,
};
