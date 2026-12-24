'use strict';

/**
 * IPC Channel Registry — single source of truth for all IPC channel names.
 *
 * Every ipcMain.handle/on and ipcRenderer.invoke/send/on MUST reference a
 * value from a group below. Raw strings are forbidden for new code and should
 * be replaced on touch for existing code.
 *
 * Naming:
 *   legacy (not renamed — preload fallback and existing contracts depend on them):
 *     claude-<verb>-<noun>, codex-<verb>-<noun>
 *   current convention (codebuddy, core and every new provider):
 *     <provider>:<verb>-<noun>, core:<verb>-<noun>
 *
 * Channel group factory (provider onboarding guide §4.3, M10):
 *   - createChannelGroup(table, { bridges })   freeze an existing KEY → name table
 *   - defineChannelGroup(id, entries)          new providers: names are generated
 *     from the keys as `<id>:<verb>-<noun>`; each entry declares its preload bridge
 *   - registerChannelGroup(id, group)           make a group visible to ALL_CHANNELS,
 *     the registry checks and the preload bridge generator
 *
 * Bridge declaration (per entry):
 *   { api, kind?: 'invoke' | 'send' | 'sendSync' | 'on', name?, payload?, map? }
 *   api      method name on window.electronAPI
 *   name     channel name override, when `<verb>-<noun>` derived from the key is wrong
 *   payload  (...args) => ipc argument list (default: the call arguments, passed through)
 *   map      kind 'on': transform the event payload before it reaches the callback
 * Every 'on' entry returns an unsubscribe function. A group with 'on' entries also
 * gets `off<Provider>AgentListeners()`, removing every listener of those channels.
 *
 * 新 provider 的通道组定义须为纯数据模块（preload 在打包期静态可达，且不得依赖
 * Electron），在下方「额外通道组登记」处登记一行。
 */

const channelGroups = new Map();
const channelBridges = new WeakMap();
const ALL_CHANNELS = new Set();
const BRIDGE_KINDS = new Set(['invoke', 'send', 'sendSync', 'on']);

const toKebab = (key) => String(key).toLowerCase().replace(/_/g, '-');
const toPascal = (id) => String(id).replace(/(^|[-_])([a-z0-9])/g, (_, __, c) => c.toUpperCase());

function createChannelGroup(channels, { bridges = [] } = {}) {
  if (!channels || typeof channels !== 'object') throw new TypeError('channels must be an object');
  const group = Object.freeze({ ...channels });
  const apis = new Set();
  for (const bridge of bridges) {
    const label = `bridge ${bridge.api || '(missing api)'}`;
    if (typeof bridge.api !== 'string' || !/^[a-z][A-Za-z0-9]*$/.test(bridge.api)) {
      throw new TypeError(`${label}: api must be a camelCase identifier`);
    }
    if (!BRIDGE_KINDS.has(bridge.kind)) throw new TypeError(`${label}: unsupported kind '${bridge.kind}'`);
    if (typeof group[bridge.channel] !== 'string') throw new TypeError(`${label}: unknown channel key '${bridge.channel}'`);
    if (bridge.kind === 'on' && bridge.payload) throw new TypeError(`${label}: 'on' bridges take a callback, not a payload`);
    if (bridge.payload !== undefined && typeof bridge.payload !== 'function') throw new TypeError(`${label}: payload must be a function`);
    if (bridge.map !== undefined && typeof bridge.map !== 'function') throw new TypeError(`${label}: map must be a function`);
    if (apis.has(bridge.api)) throw new Error(`${label}: api is declared twice in this group`);
    apis.add(bridge.api);
  }
  channelBridges.set(group, Object.freeze(bridges.map((bridge) => Object.freeze({ ...bridge }))));
  return group;
}

/** New-provider factory: `<id>:<verb>-<noun>` names plus declarative preload bridges. */
function defineChannelGroup(providerId, entries) {
  if (!/^[a-z][a-z0-9_-]*$/.test(String(providerId))) throw new TypeError(`channel group id must be lowercase: ${providerId}`);
  if (!entries || typeof entries !== 'object') throw new TypeError('channel entries must be an object');
  const channels = {};
  const bridges = [];
  for (const [key, spec] of Object.entries(entries)) {
    if (!/^[A-Z][A-Z0-9_]*$/.test(key)) throw new TypeError(`channel key must be UPPER_SNAKE_CASE: ${key}`);
    const declaration = spec && typeof spec === 'object' && !Array.isArray(spec) ? spec : {};
    const name = typeof spec === 'string' ? spec : (declaration.name || `${providerId}:${toKebab(key)}`);
    if (!name.startsWith(`${providerId}:`) || !/^[a-z][a-z0-9-]*:[a-z][a-z0-9-]*$/.test(name)) {
      throw new Error(`channel ${key}: '${name}' is not <provider>:<verb>-<noun> with provider '${providerId}'`);
    }
    channels[key] = name;
    if (!declaration.api) continue;
    bridges.push({
      api: declaration.api,
      kind: declaration.kind || 'invoke',
      channel: key,
      ...(declaration.payload ? { payload: declaration.payload } : {}),
      ...(declaration.map ? { map: declaration.map } : {}),
    });
  }
  return createChannelGroup(channels, { bridges });
}

/** Register a group once. New values join ALL_CHANNELS in place. */
function registerChannelGroup(id, channels, { apiConfigBridge = false } = {}) {
  if (typeof id !== 'string' || !id) throw new TypeError('channel group id must be a non-empty string');
  if (!channels || typeof channels !== 'object') throw new TypeError(`channel group ${id} must be an object`);
  if (channelGroups.get(id) === channels) return channels;
  if (channelGroups.has(id)) throw new Error(`channel group ${id} is already registered`);
  const incoming = new Set(Object.values(channels));
  for (const [owner, group] of channelGroups) {
    for (const value of Object.values(group)) {
      if (incoming.has(value)) throw new Error(`duplicate IPC channel ${value} in ${id} and ${owner}`);
    }
  }
  channelGroups.set(id, channels);
  if (apiConfigBridge) {
    if (typeof channels.GET_API_CONFIG !== 'string') throw new TypeError(`channel group ${id} has no GET_API_CONFIG`);
    const bridges = channelBridges.get(channels) || [];
    channelBridges.set(channels, Object.freeze([
      ...bridges,
      Object.freeze({ channel: 'GET_API_CONFIG', api: `${id}GetApiConfig`, kind: 'invoke' }),
    ]));
  }
  for (const value of incoming) ALL_CHANNELS.add(value);
  return channels;
}

function getChannelGroup(id) {
  return channelGroups.get(id) || null;
}

function getChannelGroups() {
  return Array.from(channelGroups, ([id, channels]) => {
    const bridges = channelBridges.get(channels) || [];
    const hasListeners = bridges.some((bridge) => bridge.kind === 'on');
    return { id, channels, bridges, ...(hasListeners ? { offApi: `off${toPascal(id)}AgentListeners` } : {}) };
  });
}

function parseProviderChannelPrefix(channels) {
  const raw = String(channels.GET_PROVIDERS || '');
  const sep = raw.includes(':') ? ':' : '-';
  const providerId = raw.split(sep)[0];
  if (!providerId) throw new TypeError('GET_PROVIDERS is required to derive provider channels');
  return { providerId, sep };
}

function withDerivedChannelKeys(channels, keys) {
  const { providerId, sep } = parseProviderChannelPrefix(channels);
  return {
    ...channels,
    ...Object.fromEntries(keys.map(key => [key, `${providerId}${sep}${toKebab(key)}`])),
  };
}

function createLegacyProviderChannelGroup(channels, { derivedKeys = [], invokeKeys = [] } = {}) {
  const extended = withDerivedChannelKeys(channels, derivedKeys);
  const { providerId } = parseProviderChannelPrefix(channels);
  return createChannelGroup(extended, {
    bridges: invokeKeys.map(key => ({
      channel: key,
      api: `${providerId}${toPascal(toKebab(key))}`,
      kind: 'invoke',
    })),
  });
}

const CLAUDE_CHANNELS = createLegacyProviderChannelGroup({
  GET_KEY: 'claude-get-key',
  SET_KEY: 'claude-set-key',
  GET_ENABLED: 'claude-get-enabled',
  SET_ENABLED: 'claude-set-enabled',
  CHECK_ENV: 'claude-check-env',
  GET_API_CONFIG: 'claude-get-api-config',
  SET_API_CONFIG: 'claude-set-api-config',
  SET_THEME: 'claude-set-theme',
  SET_AUTO_COMPACT_WINDOW: 'claude-set-auto-compact-window',
  SET_BASE_URL: 'claude-set-base-url',
  SET_EXECUTABLE_PATH: 'claude-set-executable-path',
  SET_LANGUAGE: 'claude-set-language',
  SET_MODELS: 'claude-set-models',
  SET_PERMISSION_POLICY: 'claude-set-permission-policy',
  SET_PROVIDERS: 'claude-set-providers',
  SET_SKIP_WEBFETCH_PREFLIGHT: 'claude-set-skip-webfetch-preflight',
  SET_THINKING_ENABLED: 'claude-set-thinking-enabled',
  GET_THEME: 'claude-get-theme',
  CHAT_SEND: 'claude-chat-send',
  CHAT_ABORT: 'claude-chat-abort',
  CHAT_INTERRUPT: 'claude-chat-interrupt',
  GET_SKILLS_STATE: 'claude-skills-get-state',
  INSTALL_SKILL: 'claude-skills-install',
  UNINSTALL_SKILL: 'claude-skills-uninstall',
  MARKET_INSTALL_SKILL: 'claude-skills-market-install',
  GET_PLUGINS_STATE: 'claude-plugins-get-state',
  ENABLE_PLUGIN: 'claude-plugins-enable',
  DISABLE_PLUGIN: 'claude-plugins-disable',
  INSTALL_PLUGIN: 'claude-plugins-install',
  UNINSTALL_PLUGIN: 'claude-plugins-uninstall',
  GET_MEMORY: 'claude-memory-get',
  SET_MEMORY: 'claude-memory-set',
  DELETE_MEMORY: 'claude-memory-delete',
  MEMORY_GET_INJECT_MODE: 'claude-memory-get-inject-mode',
  MEMORY_SET_INJECT_MODE: 'claude-memory-set-inject-mode',
  MEMORY_LIST: 'claude-memory-list',
  MEMORY_READ: 'claude-memory-read',
  MEMORY_WRITE: 'claude-memory-write',
  GET_METRICS: 'claude-get-metrics',
  GET_CONTEXT_USAGE: 'claude-get-context-usage',
  GET_AUTO_COMPACT_WINDOW: 'claude-get-auto-compact-window',
  GET_BASE_URL: 'claude-get-base-url',
  GET_EFFORT_LEVEL: 'claude-get-effort-level',
  GET_EXECUTABLE_PATH: 'claude-get-executable-path',
  GET_FILE_STAT: 'claude-get-file-stat',
  GET_LANGUAGE: 'claude-get-language',
  GET_LAST_COMPACT_SUMMARY: 'claude-get-last-compact-summary',
  GET_MODEL: 'claude-get-model',
  GET_MODELS: 'claude-get-models',
  GET_PERMISSION_POLICY: 'claude-get-permission-policy',
  GET_PROVIDERS: 'claude-get-providers',
  GET_PROVIDERS_PUBLIC: 'claude-get-providers-public',
  PROBE_CHANNEL: 'claude-probe-channel',
  GET_SUPPORTED_MODELS: 'claude-get-supported-models',
  GET_SELECTED_TIER: 'claude-get-selected-tier',
  GET_SKIP_WEBFETCH_PREFLIGHT: 'claude-get-skip-webfetch-preflight',
  GET_THINKING_ENABLED: 'claude-get-thinking-enabled',
  GET_TIER_MODELS: 'claude-get-tier-models',
  SCAN_SESSIONS: 'claude-scan-sessions',
  GET_SESSION: 'claude-get-session',
  READ_SESSION: 'claude-read-session-file',
  DELETE_SESSION: 'claude-delete-session',
  RENAME_SESSION: 'claude-rename-session',
  GET_SESSION_TITLE: 'claude-get-session-title',
  GET_TASK_STATE: 'claude-get-task-state',
  SETTINGS_REPAIR: 'claude-settings-repair',
  ACTIVATE_PROVIDER: 'claude-activate-provider',
  ADD_MODEL: 'claude-add-model',
  REMOVE_MODEL: 'claude-remove-model',
  BROWSE_EXECUTABLE: 'claude-browse-executable',
  CHAT: 'claude-chat',
  CHAT_CONTINUE: 'claude-chat-continue',
  CHECK_ENVIRONMENT: 'claude-check-environment',
  CHECK_LATEST_VERSION: 'claude-check-latest-version',
  DELETE_SESSION_FILE: 'claude-delete-session-file',
  IMPORT_LEGACY_CONFIG: 'claude-import-legacy-config',
  INSTALL_CLAUDE_CODE: 'claude-install-claude-code',
  LIST_FILES: 'claude-list-files',
  LIST_LOCAL_SKILLS: 'claude-list-local-skills',
  LIST_SLASH_COMMANDS: 'claude-list-slash-commands',
  LOAD_CODE_PANEL_STATE: 'claude-load-code-panel-state',
  PATCH_SETTINGS_JSON: 'claude-patch-settings-json',
  READ_SESSION_FILE_RANGE: 'claude-read-session-file-range',
  READ_SESSION_META: 'claude-read-session-meta',
  READ_SETTINGS_JSON: 'claude-read-settings-json',
  REGISTER_CLI_SESSIONS: 'claude-register-cli-sessions',
  REPAIR_SETTINGS_JSON: 'claude-repair-settings-json',
  SAVE_CODE_PANEL_STATE: 'claude-save-code-panel-state',
  SAVE_CODE_PANEL_STATE_SYNC: 'claude-save-code-panel-state-sync',
  SCAN_CLI_SESSIONS: 'claude-scan-cli-sessions',
  SCANNER_PROJECTS_SESSIONS: 'claude-scanner-projects-sessions',
  SELECT_DIRECTORY: 'claude-select-directory',
  VALIDATE_KEY: 'claude-validate-key',
  WRITE_CLIPBOARD: 'claude-write-clipboard',
  WRITE_SESSION_META: 'claude-write-session-meta',
  SET_PERMISSION_MODE: 'claude-set-permission-mode',
  GIT_MIRROR_GET: 'claude-git-mirror-get',
  GIT_MIRROR_SET: 'claude-git-mirror-set',
  SANDBOX_GET_MODE: 'claude-sandbox-get-mode',
  SANDBOX_SET_MODE: 'claude-sandbox-set-mode',
  CONFIG_IMPORT_PICK_FILE: 'claude-config-import-pick-file',
  CONFIG_IMPORT_PREVIEW: 'claude-config-import-preview',
  CONFIG_IMPORT_COMMIT: 'claude-config-import-commit',

  // Agent lifecycle
  AGENT_QUERY: 'claude-agent-query',
  AGENT_ABORT: 'claude-agent-abort',
  AGENT_UPDATE_RUNMODE: 'claude-agent-update-runmode',
  AGENT_QUERY_METRICS: 'claude-agent-query-metrics',
  AGENT_MESSAGE: 'claude-agent-message',
  AGENT_DONE: 'claude-agent-done',
  AGENT_PERMISSION: 'claude-agent-permission',
  AGENT_ASK_QUESTION: 'claude-agent-ask-question',
  AGENT_PLAN_REVIEW: 'claude-agent-plan-review',
  AGENT_METRICS: 'claude-agent-metrics',
  AGENT_EARLY_CLI_SESSION: 'claude-agent-early-cli-session',
  // beta.43 运行态对账：渲染端查询主进程当前运行中的 run 列表（agentSessions 权威）。
  // 侧栏 thinking 是易失内存态，扫描重建/项目重开/启动恢复后会丢失——用户报告
  // "会话明明在跑侧栏却不亮运行中"即此因。对齐 codex 侧 AGENT_ACTIVE_RUNS。
  AGENT_ACTIVE_RUNS: 'claude-agent-active-runs',
  PERMISSION_RESPONSE: 'claude-permission-response',
  ASK_QUESTION_RESPONSE: 'claude-ask-question-response',
  PLAN_REVIEW_RESPONSE: 'claude-plan-review-response',

  // Streaming push events
  STREAM_CHUNK: 'claude-stream-chunk',
  STREAM_THINKING: 'claude-stream-thinking',
  STREAM_TOOL_START: 'claude-stream-tool-start',
  STREAM_TOOL_INPUT: 'claude-stream-tool-input',

  // 会话编排：主进程 → 渲染端，程序化发送前确保目标 chat 已在侧栏物化
  ORCHESTRATE_ENSURE_SESSION: 'claude-orchestrate-ensure-session',
  ORCHESTRATE_ACTIVE_PROJECT: 'claude-orchestrate-active-project',
}, {
  derivedKeys: ['QUERY_QUOTA'],
  invokeKeys: ['QUERY_QUOTA'],
});

const CODEX_CHANNELS = createLegacyProviderChannelGroup({
  GET_KEY: 'codex-get-key',
  SET_KEY: 'codex-set-key',
  GET_ENABLED: 'codex-get-enabled',
  SET_ENABLED: 'codex-set-enabled',
  CHECK_ENV: 'codex-check-env',
  GET_API_CONFIG: 'codex-get-api-config',
  GET_CLI_CAPABILITIES: 'codex-get-cli-capabilities',
  SET_API_CONFIG: 'codex-set-api-config',
  GET_SANDBOX_MODE: 'codex-get-sandbox-mode',
  SET_SANDBOX_MODE: 'codex-set-sandbox-mode',
  GET_NETWORK_ACCESS: 'codex-get-network-access',
  SET_NETWORK_ACCESS: 'codex-set-network-access',
  GET_WEB_SEARCH: 'codex-get-web-search',
  SET_WEB_SEARCH: 'codex-set-web-search',
  GET_API_FORMAT: 'codex-get-api-format',
  SET_API_FORMAT: 'codex-set-api-format',
  GET_CONTEXT_WINDOW: 'codex-get-context-window',
  SET_CONTEXT_WINDOW: 'codex-set-context-window',
  GET_BASE_URL: 'codex-get-base-url',
  GET_EXECUTABLE_PATH: 'codex-get-executable-path',
  SET_BASE_URL: 'codex-set-base-url',
  SET_EXECUTABLE_PATH: 'codex-set-executable-path',
  GET_DEFAULT_NETWORK_ACCESS: 'codex-get-default-network-access',
  SET_DEFAULT_NETWORK_ACCESS: 'codex-set-default-network-access',
  GET_DEFAULT_WEB_SEARCH: 'codex-get-default-web-search',
  SET_DEFAULT_WEB_SEARCH: 'codex-set-default-web-search',
  GET_LAST_CWD: 'codex-get-last-cwd',
  GET_MODEL: 'codex-get-model',
  SET_MODEL: 'codex-set-model',
  GET_PROJECT_SETTINGS: 'codex-get-project-settings',
  SET_PROJECT_SETTINGS: 'codex-set-project-settings',
  GET_PROVIDERS: 'codex-get-providers',
  GET_PROVIDERS_PUBLIC: 'codex-get-providers-public',
  SET_PROVIDERS: 'codex-set-providers',
  ACTIVATE_PROVIDER: 'codex-activate-provider',
  PROBE_CHANNEL: 'codex-probe-channel',
  GET_REASONING_EFFORT: 'codex-get-reasoning-effort',
  CHAT_SEND: 'codex-chat-send',
  CHAT_ABORT: 'codex-chat-abort',
  CHAT_CONTINUE: 'codex-chat-continue',
  GET_SKILLS_STATE: 'codex-skills-get-state',
  INSTALL_SKILL: 'codex-skills-install',
  UNINSTALL_SKILL: 'codex-skills-uninstall',
  MARKET_INSTALL_SKILL: 'codex-skills-market-install',
  GET_PLUGINS_STATE: 'codex-plugins-get-state',
  ENABLE_PLUGIN: 'codex-plugins-enable',
  DISABLE_PLUGIN: 'codex-plugins-disable',
  INSTALL_PLUGIN: 'codex-plugins-install',
  UNINSTALL_PLUGIN: 'codex-plugins-uninstall',
  GET_METRICS: 'codex-get-metrics',
  GET_CONTEXT_USAGE: 'codex-get-context-usage',
  SCAN_SESSIONS: 'codex-scan-sessions',
  GET_SESSION: 'codex-get-session',
  DELETE_SESSION: 'codex-delete-session',
  RENAME_SESSION: 'codex-rename-session',
  GET_SESSION_TITLE: 'codex-get-session-title',
  REPAIR_CONFIG: 'codex-repair-config',
  IMPORT_CONFIG: 'codex-import-config',
  GET_RUNTIME_CONFIG: 'codex-get-runtime-config',
  SET_REASONING_EFFORT: 'codex-set-reasoning-effort',
  GET_FILE_CHANGE_PREVIEW: 'codex-get-file-change-preview',
  GET_CURRENT_PLAN: 'codex-get-current-plan',
  CONFIG_IMPORT_PICK_FILE: 'codex-config-import-pick-file',
  CONFIG_IMPORT_PREVIEW: 'codex-config-import-preview',
  CONFIG_IMPORT_COMMIT: 'codex-config-import-commit',
  GET_FILE_STAT: 'codex-get-file-stat',

  // Agent lifecycle
  AGENT_QUERY: 'codex-agent-query',
  AGENT_ABORT: 'codex-agent-abort',
  AGENT_DONE: 'codex-agent-done',
  AGENT_MESSAGE: 'codex-agent-message',
  AGENT_METRICS: 'codex-agent-metrics',
  AGENT_QUERY_METRICS: 'codex-agent-query-metrics',
  AGENT_ACTIVE_RUNS: 'codex-agent-active-runs',

  // Streaming push events
  STREAM_CHUNK: 'codex-stream-chunk',
  STREAM_THINKING: 'codex-stream-thinking',
  STREAM_TOOL_DELTA: 'codex-stream-tool-delta',

  // 会话编排：主进程 → 渲染端，程序化发送前确保目标 chat 已在侧栏物化
  ORCHESTRATE_ENSURE_SESSION: 'codex-orchestrate-ensure-session',
  ORCHESTRATE_ACTIVE_PROJECT: 'codex-orchestrate-active-project',

  // Chat
  CHAT: 'codex-chat',

  // Environment & updates
  CHECK_ENVIRONMENT: 'codex-check-environment',
  CHECK_LATEST_VERSION: 'codex-check-latest-version',
  INSTALL_CODEX: 'codex-install-codex',

  // Session lifecycle
  LIST_SESSIONS_BY_CWD: 'codex-list-sessions-by-cwd',
  REGISTER_CLI_SESSIONS: 'codex-register-cli-sessions',
  CLAIM_CLI_SESSION: 'codex-claim-cli-session',
  UNREGISTER_CLI_SESSION: 'codex-unregister-cli-session',
  DELETE_SESSION_FILE: 'codex-delete-session-file',
  READ_SESSION_FILE_RANGE: 'codex-read-session-file-range',

  // Commands & skills
  LIST_SLASH_COMMANDS: 'codex-list-slash-commands',
  LIST_LOCAL_SKILLS: 'codex-list-local-skills',
  SKILLS_GET_CATALOG: 'codex-skills-get-catalog',

  // Panel state
  LOAD_CODE_PANEL_STATE: 'codex-load-code-panel-state',
  SAVE_CODE_PANEL_STATE: 'codex-save-code-panel-state',
  SAVE_CODE_PANEL_STATE_SYNC: 'codex-save-code-panel-state-sync',

  // Auth & config
  VALIDATE_KEY: 'codex-validate-key',
  LIST_AVAILABLE_MODELS: 'codex-list-available-models',
  WRITE_AUTH_JSON: 'codex-write-auth-json',

  // Config TOML
  READ_CONFIG_TOML: 'codex-read-config-toml',
  WRITE_CONFIG_TOML: 'codex-write-config-toml',
  REPAIR_CONFIG_TOML: 'codex-repair-config-toml',
  IMPORT_LEGACY_CONFIG: 'codex-import-legacy-config',
  BROWSE_EXECUTABLE: 'codex-browse-executable',

  // Git
  RUN_GIT_DIFF: 'codex-run-git-diff',

  // Directory
  SELECT_DIRECTORY: 'codex-select-directory',
}, {
  derivedKeys: ['QUERY_QUOTA', 'GET_AUTO_COMPACT_WINDOW', 'SET_AUTO_COMPACT_WINDOW'],
  invokeKeys: ['QUERY_QUOTA', 'GET_AUTO_COMPACT_WINDOW', 'SET_AUTO_COMPACT_WINDOW'],
});

// CodeBuddy（腾讯 CodeBuddy CLI）通道。
// 命名约定：`codebuddy:<verb>-<noun>`（P1 最小闭环 + P2 预留），
// 语义对齐 CODEX_CHANNELS 同名条目，便于前端按 provider 前缀泛化。
const CODEBUDDY_CHANNELS = createLegacyProviderChannelGroup({
  // Environment & CLI
  CHECK_ENVIRONMENT: 'codebuddy:check-environment',
  CHECK_LATEST_VERSION: 'codebuddy:check-latest-version',
  INSTALL_CLI: 'codebuddy:install-cli',
  GET_EXECUTABLE_PATH: 'codebuddy:get-executable-path',
  SET_EXECUTABLE_PATH: 'codebuddy:set-executable-path',
  BROWSE_EXECUTABLE: 'codebuddy:browse-executable',

  // Provider / channel config（SQLite 为权威存储）
  GET_PROVIDERS: 'codebuddy:get-providers',
  SET_PROVIDERS: 'codebuddy:set-providers',
  GET_API_CONFIG: 'codebuddy:get-api-config',
  SET_API_CONFIG: 'codebuddy:set-api-config',
  GET_MODEL: 'codebuddy:get-model',
  SET_MODEL: 'codebuddy:set-model',
  LIST_AVAILABLE_MODELS: 'codebuddy:list-available-models',
  GET_CONTEXT_WINDOW: 'codebuddy:get-context-window',
  SET_CONTEXT_WINDOW: 'codebuddy:set-context-window',

  // Agent lifecycle（主进程 → 渲染端推送 + 渲染端调用）
  AGENT_QUERY: 'codebuddy:agent-query',
  AGENT_ABORT: 'codebuddy:agent-abort',
  AGENT_DONE: 'codebuddy:agent-done',
  AGENT_MESSAGE: 'codebuddy:agent-message',
  AGENT_METRICS: 'codebuddy:agent-metrics',
  AGENT_ACTIVE_RUNS: 'codebuddy:agent-active-runs',
  // 会话编排（P3）：程序化派发前预激活——目标 chat 未在窗口打开过时渲染端
  // 物化 chat 对象，否则流式消息被丢弃（与 claude/codex 同名通道同语义）
  ORCHESTRATE_ENSURE_SESSION: 'codebuddy:orchestrate-ensure-session',

  // Session lifecycle
  SCAN_SESSIONS: 'codebuddy:scan-sessions',
  GET_SESSION: 'codebuddy:get-session',
  DELETE_SESSION: 'codebuddy:delete-session',
  RENAME_SESSION: 'codebuddy:rename-session',
  GET_SESSION_TITLE: 'codebuddy:get-session-title',

  // In-App Login（P2 一等特性：pty 托管 + 状态推送）
  LOGIN_START: 'codebuddy:login-start',
  LOGIN_CANCEL: 'codebuddy:login-cancel',
  LOGIN_STATE: 'codebuddy:login-state',
  LOGIN_GET_STATUS: 'codebuddy:login-get-status',
  OPEN_AUTH_WINDOW: 'codebuddy:open-auth-window',
  LOGOUT: 'codebuddy:logout',

  // 渠道连通性探测 + 模型列表（设置页“测试连接 / 获取模型列表”共用；见 shared/channelProbe.js）
  PROBE_CHANNEL: 'codebuddy:probe-channel',

  // Panel state（前端会话面板持久化；纯 JSON 存储，语义对齐 codex 同名条目）
  LOAD_CODE_PANEL_STATE: 'codebuddy:get-panel-state',
  SAVE_CODE_PANEL_STATE: 'codebuddy:save-panel-state',
  SAVE_CODE_PANEL_STATE_SYNC: 'codebuddy:save-panel-state-sync',

  // 工作区
  SELECT_DIRECTORY: 'codebuddy:select-directory',
}, {
  derivedKeys: ['ACTIVATE_PROVIDER', 'GET_AUTH_MODE', 'SET_AUTH_MODE', 'QUERY_QUOTA'],
  invokeKeys: ['GET_PROVIDERS', 'SET_PROVIDERS', 'ACTIVATE_PROVIDER', 'GET_AUTH_MODE', 'SET_AUTH_MODE', 'PROBE_CHANNEL', 'QUERY_QUOTA'],
});

const CORE_CHANNELS = Object.freeze({
  // Settings & config
  GET_SETTING: 'get-setting',
  SET_SETTING: 'set-setting',
  GET_ALL_SETTINGS: 'get-all-settings',

  // Window management
  OPEN_MAIN_WINDOW: 'open-main-window',
  OPEN_CODE_WINDOW: 'open-code-window',
  OPEN_SETTINGS: 'open-settings',

  // App lifecycle
  CHECK_FOR_UPDATES: 'check-for-updates',
  DOWNLOAD_UPDATE: 'download-update',
  INSTALL_UPDATE: 'install-update',

  // File system
  SELECT_DIRECTORY: 'select-directory',
  SELECT_FILE: 'select-file',
  READ_FILE: 'read-file',
  WRITE_FILE: 'write-file',
  OPEN_EXTERNAL: 'open-external',
  OPEN_EXTERNAL_CONFIRM: 'open-external-confirm',
  READ_FILE_BY_PATH: 'read-file-by-path',
  READ_FILE_SYNC: 'read-file-sync',
  WRITE_FILE_SYNC: 'write-file-sync',
  UNLINK_FILE_SYNC: 'unlink-file-sync',
  RMDIR_SYNC: 'rmdir-sync',
  EXISTS_FILE_SYNC: 'exists-file-sync',
  MKDIR_SYNC: 'mkdir-sync',
  COPY_FILE_SYNC: 'copy-file-sync',
  RENAME_FILE_SYNC: 'rename-file-sync',
  READ_DIR_SYNC: 'read-dir-Sync',
  EXEC_CMD: 'exec-cmd',
  OPEN_FILE_DIALOG: 'open-file-dialog',
  OPEN_FILE_WITH_DEFAULT: 'open-file-with-default',
  OPEN_FOLDER: 'open-folder',
  // 在系统文件管理器中显示并选中文件（"打开所在文件夹"语义，边界14）
  SHOW_ITEM_IN_FOLDER: 'show-item-in-folder',
  OPEN_EMAIL: 'openEmail',
  SELECT_AND_READ_FILE: 'select-and-read-file',
  UNCOMPRESS_ZIP_FILE: 'unCompress-zip-file',

  // Window / document
  OPEN_DOCUMENT_CANDIDATE: 'open-document-candidate',
  RESOLVE_DOCUMENT_CANDIDATE: 'resolve-document-candidate',
  // 路径右键菜单动作（复制路径/复制文件/打开所在文件夹）：解析 + 安全门
  // 与 OPEN_DOCUMENT_CANDIDATE 共用 resolveCandidatePath 语义。
  DOCUMENT_CANDIDATE_ACTION: 'document-candidate-action',
  DOCUMENT_DESCRIBE: 'document-describe',
  DOCUMENT_READ: 'document-read',
  DOCUMENT_WRITE: 'document-write',
  DOCUMENT_WATCH: 'document-watch',
  DOCUMENT_UNWATCH: 'document-unwatch',
  DOCUMENT_CHANGED: 'document-changed',
  OPEN_CLAUDE_WIN: 'open-claude-win',
  OPEN_CODEX_WIN: 'open-codex-win',
  OPEN_EXTERNAL_WINDOW: 'open-external-window',
  OPEN_MD_VIEWER: 'open-md-viewer',
  OPEN_MD_WIN: 'open-md-win',
  // 验收反馈（2026-08-02）：main -> workbench renderer 打开浏览器预览模块
  // （终端 web-link 等 main 侧来源）→ renderer 归一为 open-preview intent。
  OPEN_PREVIEW: 'open-preview',
  OPEN_SYSTEM_SETTINGS: 'open-system-settings',
  OPEN_TAB_BY_NAME: 'open-tab-by-name',

  // Window management
  WINDOW_MINIMIZE: 'window-minimize',
  WINDOW_MAXIMIZE: 'window-maximize',
  WINDOW_CLOSE: 'window-close',
  WINDOW_IS_MAXIMIZED: 'window-is-maximized',
  WINDOW_PERFORMANCE_STATE: 'window-performance-state',
  WINDOW_ROLE_GET: 'window-role-get',

  // Workbench platform (main-workbench only)
  WORKBENCH_LAYOUT_LOAD: 'workbench-layout-load',
  WORKBENCH_LAYOUT_SAVE: 'workbench-layout-save',
  // Terminal (Phase 4)：control plane 只收 main-workbench/standalone-agent role；
  // data plane 只收已注册 terminal view（sender 校验在 electron/terminal/terminalIpc.js）
  TERMINAL_VIEW_ENSURE: 'terminal-view-ensure',
  TERMINAL_VIEW_VISIBILITY: 'terminal-view-visibility',
  TERMINAL_VIEW_BOUNDS: 'terminal-view-bounds',
  TERMINAL_VIEW_FOCUS: 'terminal-view-focus',
  TERMINAL_VIEW_NEW: 'terminal-view-new',
  TERMINAL_VIEW_SELECT: 'terminal-view-select',
  TERMINAL_VIEW_KILL_ACTIVE: 'terminal-view-kill-active',
  TERMINAL_VIEW_ACTIVATE_WORKSPACE: 'terminal-view-activate-workspace',
  TERMINAL_VIEW_REAP_WORKSPACE: 'terminal-view-reap-workspace',
  TERMINAL_VIEW_STATE: 'terminal-view-state',
  TERMINAL_VIEW_ERROR: 'terminal-view-error',
  TERMINAL_VIEW_READY: 'terminal-view-ready',
  TERMINAL_CREATE: 'terminal-create',
  TERMINAL_ATTACH: 'terminal-attach',
  TERMINAL_WRITE: 'terminal-write',
  TERMINAL_RESIZE: 'terminal-resize',
  TERMINAL_KILL: 'terminal-kill',
  TERMINAL_CREATE_GRANT: 'terminal-create-grant',
  TERMINAL_ACTIVATE: 'terminal-activate',
  TERMINAL_DATA: 'terminal-data',
  TERMINAL_EXIT: 'terminal-exit',
  TERMINAL_HOST_CRASHED: 'terminal-host-crashed',
  TERMINAL_SET_THEME: 'terminal-set-theme',
  TERMINAL_VIEW_THEME: 'terminal-view-theme',
  // T5d：view -> main 外部链接打开（Ctrl/Cmd+点击 web-link；
  // main 侧 sanitizeExternalUrl 校验协议后 shell.openExternal）
  TERMINAL_OPEN_EXTERNAL: 'terminal-open-external',
  // 验收反馈（2026-08-02）：终端 web-link Ctrl/Cmd+点击 → app 内浏览器
  // 预览模块（localhost/dev server 主场景）。terminalIpc 校验后经注入端口
  // openInApp(url, windowId) 路由到宿主窗口的 workbench renderer。
  TERMINAL_OPEN_IN_APP: 'terminal-open-in-app',

  // Browser preview（线A，B2/B3）：控制面只收 main-workbench role；
  // 页面状态经 webContents 事件在 main 侧采集（无数据面通道——预览 view
  // 不加 preload，加载任意 http(s) 页面时不向页面暴露任何桥）。
  PREVIEW_VIEW_OPEN: 'preview-view-open',
  PREVIEW_VIEW_NAVIGATE: 'preview-view-navigate',
  PREVIEW_VIEW_BACK: 'preview-view-back',
  PREVIEW_VIEW_FORWARD: 'preview-view-forward',
  PREVIEW_VIEW_RELOAD: 'preview-view-reload',
  PREVIEW_VIEW_STOP: 'preview-view-stop',
  PREVIEW_VIEW_CLOSE_TAB: 'preview-view-close-tab',
  PREVIEW_VIEW_DEVTOOLS: 'preview-view-devtools',
  PREVIEW_VIEW_VISIBILITY: 'preview-view-visibility',
  PREVIEW_VIEW_BOUNDS: 'preview-view-bounds',
  PREVIEW_VIEW_FOCUS: 'preview-view-focus',
  // 投影（main -> workbench renderer，单播）
  PREVIEW_VIEW_STATE: 'preview-view-state',
  PREVIEW_VIEW_ERROR: 'preview-view-error',

  CLOSE_COORDINATOR_REQUEST: 'close-coordinator-request',
  CLOSE_COORDINATOR_RESPONSE: 'close-coordinator-response',

  // Local search
  LOCAL_SEARCH: 'local-search',
  LOCAL_SEARCH_INDEX: 'local-search-index',
  LOCAL_SEARCH_CAPABILITY: 'local-search-capability',
  LOCAL_SEARCH_TEXT: 'local-search-text',
  LOCAL_SEARCH_FILES: 'local-search-files',
  LOCAL_SEARCH_DIAGNOSE: 'local-search-diagnose',

  // Session instruction
  GET_SESSION_INSTRUCTION: 'get-session-instruction',
  SET_SESSION_INSTRUCTION: 'set-session-instruction',
  GET_ATTACHMENTS: 'get-attachments',
  SET_ATTACHMENTS: 'set-attachments',
  AGENT_GET_SESSION_INSTRUCTION: 'agent-get-session-instruction',
  AGENT_SET_SESSION_INSTRUCTION: 'agent-set-session-instruction',
  AGENT_SET_SESSION_TITLE: 'agent-set-session-title',
  AGENT_OPEN_SESSION_ATTACHMENT_DIALOG: 'agent-open-session-attachment-dialog',
  AGENT_RESOLVE_SESSION_ATTACHMENTS: 'agent-resolve-session-attachments',
  AGENT_BUILD_SESSION_INSTRUCTION_PROMPT: 'agent-build-session-instruction-prompt',
  AGENT_EVENT: 'agent:event',

  // Home / codeHub
  GET_HOME_METRICS: 'get-home-metrics',
  GET_RECENT_PROJECTS: 'get-recent-projects',
  HOME_GET_RECENT_PROJECT: 'home-get-recent-project',
  HOME_GET_TODAY_STATS: 'home-get-today-stats',
  HOME_GET_TOKEN_TREND: 'home-get-token-trend',

  // Chat
  CHAT_WEB_SEARCH: 'chat-web-search',

  // Skills (cross-agent)
  SKILLS_GET_CATALOG: 'skills-get-catalog',
  SKILLS_GET_STATE: 'skills-get-state',
  SKILLS_INSTALL: 'skills-install',
  SKILLS_UNINSTALL: 'skills-uninstall',
  SKILLS_MARKET_INSTALL: 'skills-market-install',

  // Plugin system
  PLUGIN_GET_INSTALLED: 'plugin-get-installed',
  PLUGIN_MARKETPLACE_LISTING: 'plugin-marketplace-listing',
  PLUGIN_MARKETPLACE_INSTALL: 'plugin-marketplace-install',
  PLUGIN_MARKETPLACE_UNINSTALL: 'plugin-marketplace-uninstall',
  PLUGIN_MARKETPLACE_ENABLE: 'plugin-marketplace-enable',
  PLUGIN_MARKETPLACE_DISABLE: 'plugin-marketplace-disable',
  PLUGIN_GET_DATA: 'plugin-get-data',
  PLUGIN_SET_DATA: 'plugin-set-data',
  PLUGIN_DELETE_DATA: 'plugin-delete-data',
  PLUGIN_READ_ASSET: 'plugin-read-asset',
  PLUGIN_READ_ENTRY: 'plugin-read-entry',
  PLUGIN_REGISTRY_CHANGED: 'plugin-registry-changed',
  PLUGINS_GET_STATE: 'plugins-get-state',
  PLUGINS_SAVE_STATE: 'plugins-save-state',
  PLUGINS_INSTALL: 'plugins-install',
  PLUGINS_UNINSTALL: 'plugins-uninstall',
  PLUGINS_ENABLE: 'plugins-enable',
  PLUGINS_DISABLE: 'plugins-disable',

  // Config import (system-level, cross-agent)
  CONFIG_IMPORT_PICK_FILE: 'config-import-pick-file',
  CONFIG_IMPORT_PREVIEW: 'config-import-preview',
  CONFIG_IMPORT_COMMIT: 'config-import-commit',
  CONFIG_EXPORT_PREVIEW: 'config-export-preview',
  CONFIG_EXPORT_SAVE: 'config-export-save',

  // Cross-agent
  SKILLS_INSTALL_PROGRESS: 'skills-install-progress',
  LOG: 'log',
  NOTIFICATION_AUDIO_UNLOCK: 'notification-audio-unlock',

  // Chat persistence & unified direct streaming (cross-agent)
  CHAT_LIST_SESSIONS: 'chat-list-sessions',
  CHAT_GET_SESSION: 'chat-get-session',
  CHAT_SAVE_SESSION: 'chat-save-session',
  CHAT_DELETE_SESSION: 'chat-delete-session',
  CHAT_GENERATE_TITLE: 'chat-generate-title',
  CHAT_LIST_CHANNELS: 'chat-list-channels',
  CHAT_QUERY_QUOTA: 'chat-query-quota',
  CHAT_DIRECT_STREAM: 'chat-direct-stream',
  CHAT_DIRECT_ABORT: 'chat-direct-abort',
  CHAT_STREAM_CHUNK: 'chat-stream-chunk',
  CHAT_STREAM_THINKING: 'chat-stream-thinking',
  CHAT_STREAM_TOOL_START: 'chat-stream-tool-start',
  CHAT_STREAM_TOOL_DELTA: 'chat-stream-tool-delta',

  // Auto-start on boot
  GET_LOGIN_ITEM: 'get-login-item-settings',
  SET_LOGIN_ITEM: 'set-login-item-settings',

  // CodeHub SessionIndex (T184)
  LOAD_CODEHUB_SESSION_INDEX: 'agent-load-codehub-session-index',

  // Session draft (cross-agent sessionInstruction)
  GET_SESSION_DRAFT: 'agent-get-session-draft',
  SET_SESSION_DRAFT: 'agent-set-session-draft',
  SET_SESSION_DRAFT_SYNC: 'agent-set-session-draft-sync',
  CLEAR_SESSION_DRAFT: 'agent-clear-session-draft',

  // Git workspace changes (shared drawer for ClaudeCode + CodeX)
  GIT_WORKSPACE_CHANGES: 'core-git-workspace-changes',
  GIT_FILE_DIFF: 'core-git-file-diff',

  // 会话编排指挥控制台（渲染端面板 → 主进程编排核心；provider 无关）
  ORCHESTRATOR_PANEL_SNAPSHOT: 'core-orchestrator-panel-snapshot',
  ORCHESTRATOR_PANEL_SEND: 'core-orchestrator-panel-send',
  ORCHESTRATOR_PANEL_STOP: 'core-orchestrator-panel-stop',
  // beta.39 会话控制台行操作：重命名/删除会话
  ORCHESTRATOR_PANEL_RENAME: 'core-orchestrator-panel-rename',
  ORCHESTRATOR_PANEL_DELETE: 'core-orchestrator-panel-delete',
  // 主进程 → 渲染层：会话被控制台删除/重命名（所有窗口的内存 chats 同步更新）
  ORCHESTRATOR_SESSION_DELETED: 'core-orchestrator-session-deleted',
  ORCHESTRATOR_SESSION_RENAMED: 'core-orchestrator-session-renamed',
  // 主进程 → 渲染层：编排目标登记、运行、队列或标题发生变化（60ms 合并推送）
  ORCHESTRATOR_ACTIVITY_CHANGED: 'core-orchestrator-activity-changed',

  // Performance diagnostics
  SET_PERF_ENABLED: 'agent-set-perf-enabled',

  // E2E test infrastructure (T196: only active when MINDCRAFT_E2E_TEST is set)
  E2E_GET_PROVIDER_COUNT: '__e2e_get_provider_count',
  E2E_PING: '__e2e_ping',

  // App lifecycle & system settings
  GET_APP_VERSION: 'get-app-version',
  // 会话编排总开关（beta.31：默认开启，关闭后不注入编排 MCP、隐藏指挥控制台）
  GET_ORCHESTRATION_ENABLED: 'get-orchestration-enabled',
  SET_ORCHESTRATION_ENABLED: 'set-orchestration-enabled',
  // 编排指定模型与思考强度开关（1.5.0：默认开启，关闭后隐藏 model/effort 参数与目录）
  GET_ORCHESTRATION_MODEL_CONTROL_ENABLED: 'get-orchestration-model-control-enabled',
  SET_ORCHESTRATION_MODEL_CONTROL_ENABLED: 'set-orchestration-model-control-enabled',
  GET_APP_UPDATE_STATUS: 'get-app-update-status',
  GET_UPDATE_INFO_DATA: 'get-update-info-data',
  APP_UPDATE_STATUS: 'app-update-status',
  CLIENT_UPDATE_INFO_DATA: 'client-update-info-data',
  LOAD_LOCALE: 'load-locale',
  SAVE_LOCALE: 'save-locale',
  LOAD_THEME: 'load-theme',
  SAVE_THEME: 'save-theme',
  FLASH_TASKBAR: 'flash-taskbar',
  FOCUS_MAIN_WINDOW: 'focus-main-window',
  DESKTOP_TOAST_SHOW: 'desktop-toast-show',
  DESKTOP_TOAST_CLICKED: 'desktop-toast-clicked',
  DESKTOP_TOAST_ACTION: 'desktop-toast-action',
  DESKTOP_TOAST_PUSH: 'desktop-toast-push',
  DESKTOP_TOAST_THEME: 'desktop-toast-theme',
  GET_TEMP_CACHE_STATS: 'get-temp-cache-stats',
  CLEAR_TEMP_CACHE: 'clear-temp-cache',
  OPEN_APP_DATA_DIR: 'open-app-data-dir',
  MD_CONTENT: 'md-content',
  MD_VIEWER_READY: 'md-viewer-ready',
  // 主窗口渲染端就绪握手（Main.vue onMounted 注册完 OPEN_MD_VIEWER 监听后发出）：
  // 冷启动/首帧期间排队的关联文档只在此之后投递——ready-to-show 早于懒加载的
  // Main.vue 挂载，那时推送无人监听会被丢弃（冷启动双击 .md 时有时不打开）
  MAIN_RENDERER_READY: 'main-renderer-ready',
  EDITOR_OPEN_SEARCH: 'editor-open-search',
  EDITOR_SEARCH_ENABLED: 'editor-search-enabled',

  // Local offline streaming voice input (SenseVoice-Small int8 + Silero VAD)
  VOICE_GET_STATUS: 'voice-get-status',
  VOICE_INSTALL_MODEL: 'voice-install-model',
  VOICE_CANCEL_INSTALL: 'voice-cancel-install',
  VOICE_REMOVE_MODEL: 'voice-remove-model',
  VOICE_WARMUP: 'voice-warmup',
  VOICE_START_SESSION: 'voice-start-session',
  VOICE_PUSH_AUDIO: 'voice-push-audio',
  VOICE_FLUSH_SESSION: 'voice-flush-session',
  VOICE_STOP_SESSION: 'voice-stop-session',
  VOICE_EVENT: 'voice-event',
  VOICE_INSTALL_PROGRESS: 'voice-install-progress',
});

const ANTIGRAVITY_CHANNELS = defineChannelGroup('antigravity', require('./channels/antigravity'));

registerChannelGroup('claude', CLAUDE_CHANNELS, { apiConfigBridge: true });
registerChannelGroup('codex', CODEX_CHANNELS);
registerChannelGroup('codebuddy', CODEBUDDY_CHANNELS);
registerChannelGroup('core', CORE_CHANNELS);
registerChannelGroup('antigravity', ANTIGRAVITY_CHANNELS);

// ── 额外通道组登记 ──
// 新 provider 在此登记一行（定义模块须为纯数据：不依赖 Electron、不在加载期产生副作用）：
//   registerChannelGroup('<id>', require('./channels/<id>'));
// 主进程注册项（electron/providers/<id>.js）用 getChannelGroup('<id>') 取同一张表，
// preload 桥、ALL_CHANNELS 与通道注册表校验据此派生，preload/index.js 不再需要改。
// 通道名查重覆盖全部已登记的组（含 core）。

module.exports = {
  createChannelGroup,
  defineChannelGroup,
  registerChannelGroup,
  getChannelGroup,
  getChannelGroups,
  CLAUDE_CHANNELS,
  CODEX_CHANNELS,
  CODEBUDDY_CHANNELS,
  CORE_CHANNELS,
  ANTIGRAVITY_CHANNELS,
  ALL_CHANNELS,
};
