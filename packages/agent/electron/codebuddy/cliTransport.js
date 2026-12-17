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
  PERMISSION_MODES,
};
