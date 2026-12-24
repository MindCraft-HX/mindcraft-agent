let CORE_CHANNELS, CLAUDE_CHANNELS, CODEX_CHANNELS, CODEBUDDY_CHANNELS
let getChannelGroups = () => []
try {
  const ipcChannels = require('../shared/ipcChannels')
  CORE_CHANNELS = ipcChannels.CORE_CHANNELS
  CLAUDE_CHANNELS = ipcChannels.CLAUDE_CHANNELS
  CODEX_CHANNELS = ipcChannels.CODEX_CHANNELS
  CODEBUDDY_CHANNELS = ipcChannels.CODEBUDDY_CHANNELS
  getChannelGroups = ipcChannels.getChannelGroups
} catch (_) {
  // Fallback: ONLY covers streaming push events.
  // Push events MUST survive a failed require because ipcRenderer.on(undefined)
  // silently drops all stream data, breaking the entire renderer.
  //
  // All other channels (CLAUDE_CHANNELS.*, CODEX_CHANNELS.*, and most
  // CORE_CHANNELS.*) will be undefined — the app is already broken if
  // ../shared/ipcChannels cannot be required.
  // When adding new channels to this bridge, prefer registering them in
  // ipcChannels.js; do NOT add them here.
  CORE_CHANNELS = {}
  CLAUDE_CHANNELS = {
    STREAM_CHUNK: 'claude-stream-chunk',
    STREAM_THINKING: 'claude-stream-thinking',
    STREAM_TOOL_START: 'claude-stream-tool-start',
    STREAM_TOOL_INPUT: 'claude-stream-tool-input',
  }
  CODEX_CHANNELS = {
    STREAM_CHUNK: 'codex-stream-chunk',
    STREAM_THINKING: 'codex-stream-thinking',
    STREAM_TOOL_DELTA: 'codex-stream-tool-delta',
  }
  CODEBUDDY_CHANNELS = {
    AGENT_DONE: 'codebuddy:agent-done',
    AGENT_MESSAGE: 'codebuddy:agent-message',
    AGENT_METRICS: 'codebuddy:agent-metrics',
    LOGIN_STATE: 'codebuddy:login-state',
  }
}

// 声明式桥：由通道组携带的桥接声明生成（新 provider 不再逐方法手写本文件）。
// 既有三组的桥仍是下方手写的兼容实现；声明与手写同名时在创建期报错，不静默覆盖。
function createDeclaredBridges(ipcRenderer) {
  const declared = {}
  for (const { channels, bridges, offApi } of getChannelGroups()) {
    for (const declaration of bridges) {
      const channel = channels[declaration.channel]
      if (declaration.kind === 'on') {
        declared[declaration.api] = (callback) => {
          const handler = (_, data) => callback(declaration.map ? declaration.map(data) : data)
          ipcRenderer.on(channel, handler)
          return () => ipcRenderer.removeListener(channel, handler)
        }
      } else {
        const method = declaration.kind
        declared[declaration.api] = (...args) => ipcRenderer[method](
          channel,
          ...(declaration.payload ? declaration.payload(...args) : args),
        )
      }
    }
    if (offApi) {
      const listenerChannels = bridges.filter((b) => b.kind === 'on').map((b) => channels[b.channel])
      declared[offApi] = () => { for (const ch of listenerChannels) ipcRenderer.removeAllListeners(ch) }
    }
  }
  return declared
}

function createAgentBridge(ipcRenderer) {
  const bridge = {
  claudeGetKey: () => ipcRenderer.invoke(CLAUDE_CHANNELS.GET_KEY),
  claudeSetKey: (key) => ipcRenderer.invoke(CLAUDE_CHANNELS.SET_KEY, key),
  claudeGetBaseURL: () => ipcRenderer.invoke(CLAUDE_CHANNELS.GET_BASE_URL),
  claudeSetBaseURL: (url) => ipcRenderer.invoke(CLAUDE_CHANNELS.SET_BASE_URL, url),
  claudeGetPermissionPolicy: () => ipcRenderer.invoke(CLAUDE_CHANNELS.GET_PERMISSION_POLICY),
  claudeSetPermissionPolicy: (policy) => ipcRenderer.invoke(CLAUDE_CHANNELS.SET_PERMISSION_POLICY, policy),
  claudeGetLanguage: () => ipcRenderer.invoke(CLAUDE_CHANNELS.GET_LANGUAGE),
  claudeSetLanguage: (language) => ipcRenderer.invoke(CLAUDE_CHANNELS.SET_LANGUAGE, language),
  claudeGetEffortLevel: () => ipcRenderer.invoke(CLAUDE_CHANNELS.GET_EFFORT_LEVEL),
  claudeGetThinkingEnabled: () => ipcRenderer.invoke(CLAUDE_CHANNELS.GET_THINKING_ENABLED),
  claudeSetThinkingEnabled: (enabled) => ipcRenderer.invoke(CLAUDE_CHANNELS.SET_THINKING_ENABLED, enabled),
  claudeGetModel: () => ipcRenderer.invoke(CLAUDE_CHANNELS.GET_MODEL),
  claudeGetModels: () => ipcRenderer.invoke(CLAUDE_CHANNELS.GET_MODELS),
  claudeSetModels: (models) => ipcRenderer.invoke(CLAUDE_CHANNELS.SET_MODELS, models),
  claudeAddModel: (model) => ipcRenderer.invoke(CLAUDE_CHANNELS.ADD_MODEL, model),
  claudeRemoveModel: (modelId) => ipcRenderer.invoke(CLAUDE_CHANNELS.REMOVE_MODEL, modelId),
  claudeGetProviders: () => ipcRenderer.invoke(CLAUDE_CHANNELS.GET_PROVIDERS),
  claudeGetPublicProviders: () => ipcRenderer.invoke(CLAUDE_CHANNELS.GET_PROVIDERS_PUBLIC),
  claudeSetProviders: (data) => ipcRenderer.invoke(CLAUDE_CHANNELS.SET_PROVIDERS, data),
  claudeActivateProvider: (data) => ipcRenderer.invoke(CLAUDE_CHANNELS.ACTIVATE_PROVIDER, data),
  claudeProbeChannel: (payload) => ipcRenderer.invoke(CLAUDE_CHANNELS.PROBE_CHANNEL, payload),
  claudeGetSupportedModels: () => ipcRenderer.invoke(CLAUDE_CHANNELS.GET_SUPPORTED_MODELS),
  claudeGetTierModels: () => ipcRenderer.invoke(CLAUDE_CHANNELS.GET_TIER_MODELS),
  claudeGetSelectedTier: () => ipcRenderer.invoke(CLAUDE_CHANNELS.GET_SELECTED_TIER),
  claudeValidateKey: (key, baseURL, model) => ipcRenderer.invoke(CLAUDE_CHANNELS.VALIDATE_KEY, { key, baseURL, model }),
  claudeCheckEnvironment: (forceRefresh = false) => ipcRenderer.invoke(CLAUDE_CHANNELS.CHECK_ENVIRONMENT, forceRefresh),
  claudeCheckLatestVersion: () => ipcRenderer.invoke(CLAUDE_CHANNELS.CHECK_LATEST_VERSION),
  claudeInstallClaudeCode: () => ipcRenderer.invoke(CLAUDE_CHANNELS.INSTALL_CLAUDE_CODE),
  claudeGetExecutablePath: () => ipcRenderer.invoke(CLAUDE_CHANNELS.GET_EXECUTABLE_PATH),
  claudeSetExecutablePath: (p) => ipcRenderer.invoke(CLAUDE_CHANNELS.SET_EXECUTABLE_PATH, p),
  claudeBrowseExecutable: () => ipcRenderer.invoke(CLAUDE_CHANNELS.BROWSE_EXECUTABLE),
  claudeReadSettingsJson: () => ipcRenderer.invoke(CLAUDE_CHANNELS.READ_SETTINGS_JSON),
  claudePatchSettingsJson: (patch) => ipcRenderer.invoke(CLAUDE_CHANNELS.PATCH_SETTINGS_JSON, patch),
  claudeRepairSettingsJson: (content) => ipcRenderer.invoke(CLAUDE_CHANNELS.REPAIR_SETTINGS_JSON, content),
  claudeGetSkipWebFetchPreflight: () => ipcRenderer.invoke(CLAUDE_CHANNELS.GET_SKIP_WEBFETCH_PREFLIGHT),
  claudeSetSkipWebFetchPreflight: (v) => ipcRenderer.invoke(CLAUDE_CHANNELS.SET_SKIP_WEBFETCH_PREFLIGHT, v),
  claudeGetAutoCompactWindow: () => ipcRenderer.invoke(CLAUDE_CHANNELS.GET_AUTO_COMPACT_WINDOW),
  claudeSetAutoCompactWindow: (v) => ipcRenderer.invoke(CLAUDE_CHANNELS.SET_AUTO_COMPACT_WINDOW, v),
  claudeImportLegacyConfig: (customPath) => ipcRenderer.invoke(CLAUDE_CHANNELS.IMPORT_LEGACY_CONFIG, customPath),
  claudeConfigImportPickFile: () => ipcRenderer.invoke(CLAUDE_CHANNELS.CONFIG_IMPORT_PICK_FILE),
  claudeConfigImportPreview: (payload) => ipcRenderer.invoke(CLAUDE_CHANNELS.CONFIG_IMPORT_PREVIEW, payload),
  claudeConfigImportCommit: (payload) => ipcRenderer.invoke(CLAUDE_CHANNELS.CONFIG_IMPORT_COMMIT, payload),
  // Claude Agent SDK
  claudeAgentQuery: (payload) => ipcRenderer.invoke(CLAUDE_CHANNELS.AGENT_QUERY, payload),
  claudeAgentAbort: (sessionId) => ipcRenderer.invoke(CLAUDE_CHANNELS.AGENT_ABORT, sessionId),
  claudeAgentUpdateRunMode: (sessionId, runMode) => ipcRenderer.invoke(CLAUDE_CHANNELS.AGENT_UPDATE_RUNMODE, { sessionId, runMode }),
  claudeAgentQueryMetrics: (payload) => ipcRenderer.invoke(CLAUDE_CHANNELS.AGENT_QUERY_METRICS, payload),
  setPerfEnabled: (v) => ipcRenderer.invoke(CORE_CHANNELS.SET_PERF_ENABLED, v),
  claudeSelectDirectory: () => ipcRenderer.invoke(CLAUDE_CHANNELS.SELECT_DIRECTORY),
  claudeListFiles: (payload) => ipcRenderer.invoke(CLAUDE_CHANNELS.LIST_FILES, payload),
  claudeListSlashCommands: (payload) => ipcRenderer.invoke(CLAUDE_CHANNELS.LIST_SLASH_COMMANDS, payload),
  claudeListLocalSkills: (payload) => ipcRenderer.invoke(CLAUDE_CHANNELS.LIST_LOCAL_SKILLS, payload),
  claudeGetLastCompactSummary: (sessionId) => ipcRenderer.invoke(CLAUDE_CHANNELS.GET_LAST_COMPACT_SUMMARY, sessionId),
  claudeReadSessionMeta: (payload) => ipcRenderer.invoke(CLAUDE_CHANNELS.READ_SESSION_META, payload),
  claudeWriteSessionMeta: (payload) => ipcRenderer.invoke(CLAUDE_CHANNELS.WRITE_SESSION_META, payload),
  claudeLoadCodePanelState: (cwd) => ipcRenderer.invoke(CLAUDE_CHANNELS.LOAD_CODE_PANEL_STATE, { cwd }),
  claudeSaveCodePanelState: (payload) => ipcRenderer.invoke(CLAUDE_CHANNELS.SAVE_CODE_PANEL_STATE, payload),
  claudeSaveCodePanelStateSync: (payload) => ipcRenderer.sendSync(CLAUDE_CHANNELS.SAVE_CODE_PANEL_STATE_SYNC, payload),
  getSessionInstruction: (chatKey) => ipcRenderer.invoke(CORE_CHANNELS.AGENT_GET_SESSION_INSTRUCTION, { chatKey }),
  setSessionInstruction: (payload) => ipcRenderer.invoke(CORE_CHANNELS.AGENT_SET_SESSION_INSTRUCTION, payload),
  setSessionTitle: (payload) => ipcRenderer.invoke(CORE_CHANNELS.AGENT_SET_SESSION_TITLE, payload),
  getSessionDraft: (chatKey) => ipcRenderer.invoke(CORE_CHANNELS.GET_SESSION_DRAFT, { chatKey }),
  setSessionDraft: (payload) => ipcRenderer.invoke(CORE_CHANNELS.SET_SESSION_DRAFT, payload),
  setSessionDraftSync: (payload) => ipcRenderer.sendSync(CORE_CHANNELS.SET_SESSION_DRAFT_SYNC, payload),
  clearSessionDraft: (chatKey) => ipcRenderer.invoke(CORE_CHANNELS.CLEAR_SESSION_DRAFT, { chatKey }),
  openSessionAttachmentDialog: () => ipcRenderer.invoke(CORE_CHANNELS.AGENT_OPEN_SESSION_ATTACHMENT_DIALOG),
  resolveSessionAttachments: (attachments) => ipcRenderer.invoke(CORE_CHANNELS.AGENT_RESOLVE_SESSION_ATTACHMENTS, { attachments }),
  buildSessionInstructionPrompt: (instruction) => ipcRenderer.invoke(CORE_CHANNELS.AGENT_BUILD_SESSION_INSTRUCTION_PROMPT, { instruction }),
  pluginsGetState: () => ipcRenderer.invoke(CORE_CHANNELS.PLUGINS_GET_STATE),
  pluginsInstall: (pluginId) => ipcRenderer.invoke(CORE_CHANNELS.PLUGINS_INSTALL, pluginId),
  pluginsUninstall: (pluginId) => ipcRenderer.invoke(CORE_CHANNELS.PLUGINS_UNINSTALL, pluginId),
  pluginsEnable: (pluginId) => ipcRenderer.invoke(CORE_CHANNELS.PLUGINS_ENABLE, pluginId),
  pluginsDisable: (pluginId) => ipcRenderer.invoke(CORE_CHANNELS.PLUGINS_DISABLE, pluginId),
  skillsGetCatalog: () => ipcRenderer.invoke(CORE_CHANNELS.SKILLS_GET_CATALOG),
  skillsGetState: (cwd) => ipcRenderer.invoke(CORE_CHANNELS.SKILLS_GET_STATE, { cwd }),
  skillsInstall: (payload) => ipcRenderer.invoke(CORE_CHANNELS.SKILLS_INSTALL, payload),
  skillsUninstall: (payload) => ipcRenderer.invoke(CORE_CHANNELS.SKILLS_UNINSTALL, payload),
  skillsMarketInstall: (payload) => ipcRenderer.invoke(CORE_CHANNELS.SKILLS_MARKET_INSTALL, payload),
  onSkillsInstallProgress: (callback) => {
    const handler = (_, data) => callback(data)
    ipcRenderer.on(CORE_CHANNELS.SKILLS_INSTALL_PROGRESS, handler)
    return () => ipcRenderer.removeListener(CORE_CHANNELS.SKILLS_INSTALL_PROGRESS, handler)
  },
  claudeScanProjectsSessions: (cwd) => ipcRenderer.invoke(CLAUDE_CHANNELS.SCANNER_PROJECTS_SESSIONS, { cwd }),
  claudeRenameSession: (payload) => ipcRenderer.invoke(CLAUDE_CHANNELS.RENAME_SESSION, payload),
  claudeReadSessionFile: (filePath) => ipcRenderer.invoke(CLAUDE_CHANNELS.READ_SESSION, { filePath }),
  // 主题持久化（IPC 文件存储，绕过 Chromium localStorage）
  loadTheme: () => ipcRenderer.sendSync(CORE_CHANNELS.LOAD_THEME),
  saveTheme: (name) => ipcRenderer.send(CORE_CHANNELS.SAVE_THEME, name),
  claudeReadSessionFileRange: (params) => ipcRenderer.invoke(CLAUDE_CHANNELS.READ_SESSION_FILE_RANGE, params),
  claudeGetFileStat: (filePath) => ipcRenderer.invoke(CLAUDE_CHANNELS.GET_FILE_STAT, { filePath }),
  claudeDeleteSessionFile: (filePath) => ipcRenderer.invoke(CLAUDE_CHANNELS.DELETE_SESSION_FILE, { filePath }),
  claudeWriteClipboard: (text) => ipcRenderer.invoke(CLAUDE_CHANNELS.WRITE_CLIPBOARD, text),
  claudeScanCliSessions: (cwd) => ipcRenderer.invoke(CLAUDE_CHANNELS.SCAN_CLI_SESSIONS, { cwd }),
  claudeRegisterCliSessions: (map) => ipcRenderer.invoke(CLAUDE_CHANNELS.REGISTER_CLI_SESSIONS, map),
  // beta.43 运行态对账：主进程当前运行中的 claude run 列表（对齐 codexGetActiveRuns）
  claudeGetActiveRuns: () => ipcRenderer.invoke(CLAUDE_CHANNELS.AGENT_ACTIVE_RUNS),
  // Memory 管理
  claudeMemoryList: (cwd, scope) => ipcRenderer.invoke(CLAUDE_CHANNELS.MEMORY_LIST, { cwd, scope }),
  claudeMemoryRead: ({ cwd, filename, scope }) => ipcRenderer.invoke(CLAUDE_CHANNELS.MEMORY_READ, { cwd, filename, scope }),
  claudeMemoryWrite: (payload) => ipcRenderer.invoke(CLAUDE_CHANNELS.MEMORY_WRITE, payload),
  claudeMemoryDelete: ({ cwd, filename, scope }) => ipcRenderer.invoke(CLAUDE_CHANNELS.DELETE_MEMORY, { cwd, filename, scope }),
  claudeMemoryGetInjectMode: () => ipcRenderer.invoke(CLAUDE_CHANNELS.MEMORY_GET_INJECT_MODE),
  claudeMemorySetInjectMode: (mode) => ipcRenderer.invoke(CLAUDE_CHANNELS.MEMORY_SET_INJECT_MODE, mode),
  localSearchCapability: () => ipcRenderer.invoke(CORE_CHANNELS.LOCAL_SEARCH_CAPABILITY),
  localSearchText: (payload) => ipcRenderer.invoke(CORE_CHANNELS.LOCAL_SEARCH_TEXT, payload),
  localSearchFiles: (payload) => ipcRenderer.invoke(CORE_CHANNELS.LOCAL_SEARCH_FILES, payload),
  localSearchDiagnose: () => ipcRenderer.invoke(CORE_CHANNELS.LOCAL_SEARCH_DIAGNOSE),
  onClaudeAgentMessage: (callback) => ipcRenderer.on(CLAUDE_CHANNELS.AGENT_MESSAGE, (_, data) => callback(data)),
  onClaudeAgentDone: (callback) => ipcRenderer.on(CLAUDE_CHANNELS.AGENT_DONE, (_, data) => callback(data)),
  onClaudeAgentPermission: (callback) => ipcRenderer.on(CLAUDE_CHANNELS.AGENT_PERMISSION, (_, data) => callback(data)),
  onClaudeAgentAskQuestion: (callback) => ipcRenderer.on(CLAUDE_CHANNELS.AGENT_ASK_QUESTION, (_, data) => callback(data)),
  onClaudeAgentPlanReview: (callback) => ipcRenderer.on(CLAUDE_CHANNELS.AGENT_PLAN_REVIEW, (_, data) => callback(data)),
  onClaudeAgentMetrics: (callback) => ipcRenderer.on(CLAUDE_CHANNELS.AGENT_METRICS, (_, data) => callback(data)),
  onClaudeAgentEarlyCliSession: (callback) => ipcRenderer.on(CLAUDE_CHANNELS.AGENT_EARLY_CLI_SESSION, (_, data) => callback(data)),
  onClaudeOrchestrateEnsureSession: (callback) => ipcRenderer.on(CLAUDE_CHANNELS.ORCHESTRATE_ENSURE_SESSION, (_, data) => callback(data)),
  claudeOrchestratorNoteActiveProject: (cwd) => ipcRenderer.invoke(CLAUDE_CHANNELS.ORCHESTRATE_ACTIVE_PROJECT, { cwd }),
  offClaudeAgentMetrics: (callback) => ipcRenderer.removeListener(CLAUDE_CHANNELS.AGENT_METRICS, callback),
  claudePermissionResponse: (payload) => ipcRenderer.invoke(CLAUDE_CHANNELS.PERMISSION_RESPONSE, payload),
  claudeAskQuestionResponse: (payload) => ipcRenderer.invoke(CLAUDE_CHANNELS.ASK_QUESTION_RESPONSE, payload),
  claudePlanReviewResponse: (payload) => ipcRenderer.invoke(CLAUDE_CHANNELS.PLAN_REVIEW_RESPONSE, payload),
  offClaudeAgentListeners: () => {
    ipcRenderer.removeAllListeners(CLAUDE_CHANNELS.AGENT_MESSAGE)
    ipcRenderer.removeAllListeners(CLAUDE_CHANNELS.AGENT_DONE)
    ipcRenderer.removeAllListeners(CLAUDE_CHANNELS.AGENT_PERMISSION)
    ipcRenderer.removeAllListeners(CLAUDE_CHANNELS.AGENT_ASK_QUESTION)
    ipcRenderer.removeAllListeners(CLAUDE_CHANNELS.AGENT_PLAN_REVIEW)
    ipcRenderer.removeAllListeners(CLAUDE_CHANNELS.AGENT_METRICS)
    ipcRenderer.removeAllListeners(CLAUDE_CHANNELS.AGENT_EARLY_CLI_SESSION)
    ipcRenderer.removeAllListeners(CLAUDE_CHANNELS.ORCHESTRATE_ENSURE_SESSION)
  },
  // 简易对话：Claude
  claudeChat: (payload) => ipcRenderer.invoke(CLAUDE_CHANNELS.CHAT, payload),
  claudeChatContinue: (payload) => ipcRenderer.invoke(CLAUDE_CHANNELS.CHAT_CONTINUE, payload),
  claudeChatAbort: (payload) => ipcRenderer.invoke(CLAUDE_CHANNELS.CHAT_ABORT, payload),
  chatWebSearch: (payload) => ipcRenderer.invoke(CORE_CHANNELS.CHAT_WEB_SEARCH, payload),
  onClaudeStreamChunk: (callback) => {
    const handler = (_, data) => callback(data)
    ipcRenderer.on(CLAUDE_CHANNELS.STREAM_CHUNK, handler)
    return () => ipcRenderer.removeListener(CLAUDE_CHANNELS.STREAM_CHUNK, handler)
  },
  onClaudeStreamThinking: (callback) => {
    const handler = (_, data) => callback(data)
    ipcRenderer.on(CLAUDE_CHANNELS.STREAM_THINKING, handler)
    return () => ipcRenderer.removeListener(CLAUDE_CHANNELS.STREAM_THINKING, handler)
  },
  onClaudeStreamToolStart: (callback) => {
    const handler = (_, data) => callback(data)
    ipcRenderer.on(CLAUDE_CHANNELS.STREAM_TOOL_START, handler)
    return () => ipcRenderer.removeListener(CLAUDE_CHANNELS.STREAM_TOOL_START, handler)
  },
  onClaudeStreamToolInput: (callback) => {
    const handler = (_, data) => callback(data)
    ipcRenderer.on(CLAUDE_CHANNELS.STREAM_TOOL_INPUT, handler)
    return () => ipcRenderer.removeListener(CLAUDE_CHANNELS.STREAM_TOOL_INPUT, handler)
  },
  // 简易对话：会话管理
  chatListSessions: () => ipcRenderer.invoke(CORE_CHANNELS.CHAT_LIST_SESSIONS),
  chatGetSession: (id) => ipcRenderer.invoke(CORE_CHANNELS.CHAT_GET_SESSION, id),
  chatSaveSession: (id, data) => ipcRenderer.invoke(CORE_CHANNELS.CHAT_SAVE_SESSION, { id, data }),
  chatDeleteSession: (id) => ipcRenderer.invoke(CORE_CHANNELS.CHAT_DELETE_SESSION, id),
  chatGenerateTitle: (payload) => ipcRenderer.invoke(CORE_CHANNELS.CHAT_GENERATE_TITLE, payload),
  // Codex Agent SDK
  codexAgentQuery: (payload) => ipcRenderer.invoke(CODEX_CHANNELS.AGENT_QUERY, payload),
  codexAgentAbort: (sessionId) => ipcRenderer.invoke(CODEX_CHANNELS.AGENT_ABORT, sessionId),
  codexSelectDirectory: () => ipcRenderer.invoke(CODEX_CHANNELS.SELECT_DIRECTORY),
  codexRegisterCliSessions: (map) => ipcRenderer.invoke(CODEX_CHANNELS.REGISTER_CLI_SESSIONS, map),
  codexClaimCliSession: (payload) => ipcRenderer.invoke(CODEX_CHANNELS.CLAIM_CLI_SESSION, payload),
  codexUnregisterCliSession: (sessionId) => ipcRenderer.invoke(CODEX_CHANNELS.UNREGISTER_CLI_SESSION, sessionId),
  codexListSessionsByCwd: (cwd) => ipcRenderer.invoke(CODEX_CHANNELS.LIST_SESSIONS_BY_CWD, cwd),
  codexRenameSession: (payload) => ipcRenderer.invoke(CODEX_CHANNELS.RENAME_SESSION, payload),
  codexDeleteSession: (payload) => ipcRenderer.invoke(CODEX_CHANNELS.DELETE_SESSION, payload),
  codexDeleteSessionFile: (filePath) => ipcRenderer.invoke(CODEX_CHANNELS.DELETE_SESSION_FILE, { filePath }),
  codexReadSessionFileRange: (params) => ipcRenderer.invoke(CODEX_CHANNELS.READ_SESSION_FILE_RANGE, params),
  codexGetFileStat: (filePath) => ipcRenderer.invoke(CODEX_CHANNELS.GET_FILE_STAT, { filePath }),
  codexListSlashCommands: (payload) => ipcRenderer.invoke(CODEX_CHANNELS.LIST_SLASH_COMMANDS, payload),
  codexListLocalSkills: (payload) => ipcRenderer.invoke(CODEX_CHANNELS.LIST_LOCAL_SKILLS, payload),
  codexAgentQueryMetrics: (payload) => ipcRenderer.invoke(CODEX_CHANNELS.AGENT_QUERY_METRICS, payload),
  codexGetActiveRuns: () => ipcRenderer.invoke(CODEX_CHANNELS.AGENT_ACTIVE_RUNS),
  onCodexAgentMessage: (callback) => ipcRenderer.on(CODEX_CHANNELS.AGENT_MESSAGE, (_, data) => callback(data)),
  onCodexAgentDone: (callback) => ipcRenderer.on(CODEX_CHANNELS.AGENT_DONE, (_, data) => callback(data)),
  onCodexAgentMetrics: (callback) => ipcRenderer.on(CODEX_CHANNELS.AGENT_METRICS, (_, data) => callback(data)),
  onCodexOrchestrateEnsureSession: (callback) => ipcRenderer.on(CODEX_CHANNELS.ORCHESTRATE_ENSURE_SESSION, (_, data) => callback(data)),
  codexOrchestratorNoteActiveProject: (cwd) => ipcRenderer.invoke(CODEX_CHANNELS.ORCHESTRATE_ACTIVE_PROJECT, { cwd }),
  offCodexAgentListeners: () => {
    ipcRenderer.removeAllListeners(CODEX_CHANNELS.AGENT_MESSAGE)
    ipcRenderer.removeAllListeners(CODEX_CHANNELS.AGENT_DONE)
    ipcRenderer.removeAllListeners(CODEX_CHANNELS.AGENT_METRICS)
    ipcRenderer.removeAllListeners(CODEX_CHANNELS.ORCHESTRATE_ENSURE_SESSION)
  },
  // Codex 配置管理
  codexGetProviders: () => ipcRenderer.invoke(CODEX_CHANNELS.GET_PROVIDERS),
  codexGetPublicProviders: () => ipcRenderer.invoke(CODEX_CHANNELS.GET_PROVIDERS_PUBLIC),
  codexSetProviders: (data) => ipcRenderer.invoke(CODEX_CHANNELS.SET_PROVIDERS, data),
  codexActivateProvider: (data) => ipcRenderer.invoke(CODEX_CHANNELS.ACTIVATE_PROVIDER, data),
  codexProbeChannel: (payload) => ipcRenderer.invoke(CODEX_CHANNELS.PROBE_CHANNEL, payload),
  codexGetApiConfig: () => ipcRenderer.invoke(CODEX_CHANNELS.GET_API_CONFIG),
  codexGetCliCapabilities: () => ipcRenderer.invoke(CODEX_CHANNELS.GET_CLI_CAPABILITIES),
  codexWriteAuthJson: (obj) => ipcRenderer.invoke(CODEX_CHANNELS.WRITE_AUTH_JSON, obj),
  codexReadConfigToml: () => ipcRenderer.invoke(CODEX_CHANNELS.READ_CONFIG_TOML),
  codexWriteConfigToml: (content) => ipcRenderer.invoke(CODEX_CHANNELS.WRITE_CONFIG_TOML, content),
  codexRepairConfigToml: (content) => ipcRenderer.invoke(CODEX_CHANNELS.REPAIR_CONFIG_TOML, content),
  codexGetExecutablePath: () => ipcRenderer.invoke(CODEX_CHANNELS.GET_EXECUTABLE_PATH),
  codexSetExecutablePath: (p) => ipcRenderer.invoke(CODEX_CHANNELS.SET_EXECUTABLE_PATH, p),
  codexBrowseExecutable: () => ipcRenderer.invoke(CODEX_CHANNELS.BROWSE_EXECUTABLE),
  codexGetLastCwd: () => ipcRenderer.invoke(CODEX_CHANNELS.GET_LAST_CWD),
  codexCheckEnvironment: (forceRefresh = false) => ipcRenderer.invoke(CODEX_CHANNELS.CHECK_ENVIRONMENT, forceRefresh),
  codexCheckLatestVersion: () => ipcRenderer.invoke(CODEX_CHANNELS.CHECK_LATEST_VERSION),
  codexInstallCodex: () => ipcRenderer.invoke(CODEX_CHANNELS.INSTALL_CODEX),
  codexGetKey: () => ipcRenderer.invoke(CODEX_CHANNELS.GET_KEY),
  codexSetKey: (key) => ipcRenderer.invoke(CODEX_CHANNELS.SET_KEY, key),
  codexGetBaseURL: () => ipcRenderer.invoke(CODEX_CHANNELS.GET_BASE_URL),
  codexSetBaseURL: (url) => ipcRenderer.invoke(CODEX_CHANNELS.SET_BASE_URL, url),
  codexGetModel: () => ipcRenderer.invoke(CODEX_CHANNELS.GET_MODEL),
  codexSetModel: (model) => ipcRenderer.invoke(CODEX_CHANNELS.SET_MODEL, model),
  codexGetReasoningEffort: () => ipcRenderer.invoke(CODEX_CHANNELS.GET_REASONING_EFFORT),
  codexSetReasoningEffort: (effort) => ipcRenderer.invoke(CODEX_CHANNELS.SET_REASONING_EFFORT, effort),
  codexGetApiFormat: () => ipcRenderer.invoke(CODEX_CHANNELS.GET_API_FORMAT),
  codexSetApiFormat: (format) => ipcRenderer.invoke(CODEX_CHANNELS.SET_API_FORMAT, format),
  codexGetContextWindow: () => ipcRenderer.invoke(CODEX_CHANNELS.GET_CONTEXT_WINDOW),
  codexSetContextWindow: (value) => ipcRenderer.invoke(CODEX_CHANNELS.SET_CONTEXT_WINDOW, value),
  codexImportLegacyConfig: (customPath) => ipcRenderer.invoke(CODEX_CHANNELS.IMPORT_LEGACY_CONFIG, customPath),
  codexConfigImportPickFile: () => ipcRenderer.invoke(CODEX_CHANNELS.CONFIG_IMPORT_PICK_FILE),
  codexConfigImportPreview: (payload) => ipcRenderer.invoke(CODEX_CHANNELS.CONFIG_IMPORT_PREVIEW, payload),
  codexConfigImportCommit: (payload) => ipcRenderer.invoke(CODEX_CHANNELS.CONFIG_IMPORT_COMMIT, payload),
  // System-level config import (T163: CC Switch global import)
  configImportPickFile: () => ipcRenderer.invoke(CORE_CHANNELS.CONFIG_IMPORT_PICK_FILE),
  configImportPreview: (payload) => ipcRenderer.invoke(CORE_CHANNELS.CONFIG_IMPORT_PREVIEW, payload),
  configImportCommit: (payload) => ipcRenderer.invoke(CORE_CHANNELS.CONFIG_IMPORT_COMMIT, payload),
  // System-level config export (mindcraft-providers.sql)
  configExportPreview: () => ipcRenderer.invoke(CORE_CHANNELS.CONFIG_EXPORT_PREVIEW),
  configExportSave: (payload) => ipcRenderer.invoke(CORE_CHANNELS.CONFIG_EXPORT_SAVE, payload),
  codexGetSandboxMode: () => ipcRenderer.invoke(CODEX_CHANNELS.GET_SANDBOX_MODE),
  codexSetSandboxMode: (mode) => ipcRenderer.invoke(CODEX_CHANNELS.SET_SANDBOX_MODE, mode),
  codexGetProjectSettings: (cwd) => ipcRenderer.invoke(CODEX_CHANNELS.GET_PROJECT_SETTINGS, { cwd }),
  codexSetProjectSettings: (cwd, settings) => ipcRenderer.invoke(CODEX_CHANNELS.SET_PROJECT_SETTINGS, { cwd, settings }),
  codexGetDefaultNetworkAccess: () => ipcRenderer.invoke(CODEX_CHANNELS.GET_DEFAULT_NETWORK_ACCESS),
  codexSetDefaultNetworkAccess: (val) => ipcRenderer.invoke(CODEX_CHANNELS.SET_DEFAULT_NETWORK_ACCESS, val),
  codexGetDefaultWebSearch: () => ipcRenderer.invoke(CODEX_CHANNELS.GET_DEFAULT_WEB_SEARCH),
  codexSetDefaultWebSearch: (val) => ipcRenderer.invoke(CODEX_CHANNELS.SET_DEFAULT_WEB_SEARCH, val),
  codexValidateKey: (key, baseURL, model) => ipcRenderer.invoke(CODEX_CHANNELS.VALIDATE_KEY, { key, baseURL, model }),
  codexListAvailableModels: () => ipcRenderer.invoke(CODEX_CHANNELS.LIST_AVAILABLE_MODELS),
  codexRunGitDiff: (cwd) => ipcRenderer.invoke(CODEX_CHANNELS.RUN_GIT_DIFF, { cwd }),
  // Git workspace changes drawer (shared: ClaudeCode + CodeX)
  gitGetWorkspaceChanges: (cwd) => ipcRenderer.invoke(CORE_CHANNELS.GIT_WORKSPACE_CHANGES, { cwd }),
  gitGetFileDiff: (cwd, relativePath, changeKind) => ipcRenderer.invoke(CORE_CHANNELS.GIT_FILE_DIFF, { cwd, relativePath, changeKind }),
  // 会话编排指挥控制台（shared：ClaudeCode / CodeX 视图的面板）
  orchestratorPanelSnapshot: (cwd) => ipcRenderer.invoke(CORE_CHANNELS.ORCHESTRATOR_PANEL_SNAPSHOT, { cwd }),
  orchestratorPanelSend: (payload) => ipcRenderer.invoke(CORE_CHANNELS.ORCHESTRATOR_PANEL_SEND, payload),
  orchestratorPanelStop: (payload) => ipcRenderer.invoke(CORE_CHANNELS.ORCHESTRATOR_PANEL_STOP, payload),
  // beta.39 会话控制台行操作：重命名/删除会话（删除=先 DELETE_SESSION_FILE
  // 清 transcript/SQLite，再注销登记表并广播各窗口清内存 chats）
  orchestratorPanelRenameSession: (payload) => ipcRenderer.invoke(CORE_CHANNELS.ORCHESTRATOR_PANEL_RENAME, payload),
  orchestratorPanelDeleteSession: (payload) => ipcRenderer.invoke(CORE_CHANNELS.ORCHESTRATOR_PANEL_DELETE, payload),
  onOrchestratorSessionDeleted: (callback) => {
    const handler = (_, data) => callback(data)
    ipcRenderer.on(CORE_CHANNELS.ORCHESTRATOR_SESSION_DELETED, handler)
    return () => ipcRenderer.removeListener(CORE_CHANNELS.ORCHESTRATOR_SESSION_DELETED, handler)
  },
  onOrchestratorSessionRenamed: (callback) => {
    const handler = (_, data) => callback(data)
    ipcRenderer.on(CORE_CHANNELS.ORCHESTRATOR_SESSION_RENAMED, handler)
    return () => ipcRenderer.removeListener(CORE_CHANNELS.ORCHESTRATOR_SESSION_RENAMED, handler)
  },
  onOrchestratorActivityChanged: (callback) => {
    const handler = (_, data) => callback(data)
    ipcRenderer.on(CORE_CHANNELS.ORCHESTRATOR_ACTIVITY_CHANGED, handler)
    return () => ipcRenderer.removeListener(CORE_CHANNELS.ORCHESTRATOR_ACTIVITY_CHANGED, handler)
  },
  // 会话编排总开关（beta.31）：默认开启；关闭后 MCP 不注入 + 指挥控制台隐藏
  getOrchestrationEnabled: () => ipcRenderer.invoke(CORE_CHANNELS.GET_ORCHESTRATION_ENABLED),
  setOrchestrationEnabled: (enabled) => ipcRenderer.invoke(CORE_CHANNELS.SET_ORCHESTRATION_ENABLED, { enabled }),
  // 编排指定模型与思考强度开关（1.5.0）：默认开启；关闭后隐藏 model/effort 参数与目录
  getOrchestrationModelControlEnabled: () => ipcRenderer.invoke(CORE_CHANNELS.GET_ORCHESTRATION_MODEL_CONTROL_ENABLED),
  setOrchestrationModelControlEnabled: (enabled) => ipcRenderer.invoke(CORE_CHANNELS.SET_ORCHESTRATION_MODEL_CONTROL_ENABLED, { enabled }),
  codexLoadCodePanelState: () => ipcRenderer.invoke(CODEX_CHANNELS.LOAD_CODE_PANEL_STATE),
  codexSaveCodePanelState: (payload) => ipcRenderer.invoke(CODEX_CHANNELS.SAVE_CODE_PANEL_STATE, payload),
  codexSaveCodePanelStateSync: (payload) => ipcRenderer.sendSync(CODEX_CHANNELS.SAVE_CODE_PANEL_STATE_SYNC, payload),
  // CodeX 插件管理
  codexPluginsGetState: () => ipcRenderer.invoke(CODEX_CHANNELS.GET_PLUGINS_STATE),
  codexPluginsInstall: (pluginId) => ipcRenderer.invoke(CODEX_CHANNELS.INSTALL_PLUGIN, pluginId),
  codexPluginsUninstall: (pluginId) => ipcRenderer.invoke(CODEX_CHANNELS.UNINSTALL_PLUGIN, pluginId),
  codexPluginsEnable: (pluginId) => ipcRenderer.invoke(CODEX_CHANNELS.ENABLE_PLUGIN, pluginId),
  codexPluginsDisable: (pluginId) => ipcRenderer.invoke(CODEX_CHANNELS.DISABLE_PLUGIN, pluginId),
  codexSkillsGetCatalog: () => ipcRenderer.invoke(CODEX_CHANNELS.SKILLS_GET_CATALOG),
  codexSkillsGetState: (cwd) => ipcRenderer.invoke(CODEX_CHANNELS.GET_SKILLS_STATE, { cwd }),
  codexSkillsInstall: (payload) => ipcRenderer.invoke(CODEX_CHANNELS.INSTALL_SKILL, payload),
  codexSkillsUninstall: (payload) => ipcRenderer.invoke(CODEX_CHANNELS.UNINSTALL_SKILL, payload),
  codexSkillsMarketInstall: (payload) => ipcRenderer.invoke(CODEX_CHANNELS.MARKET_INSTALL_SKILL, payload),
  onCodexSkillsInstallProgress: (callback) => {
    const handler = (_, data) => callback(data)
    ipcRenderer.on(CORE_CHANNELS.SKILLS_INSTALL_PROGRESS, handler)
    return () => ipcRenderer.removeListener(CORE_CHANNELS.SKILLS_INSTALL_PROGRESS, handler)
  },
  // 简易对话：CodeX（旧兼容）
  codexChat: (payload) => ipcRenderer.invoke(CODEX_CHANNELS.CHAT, payload),
  codexChatContinue: (payload) => ipcRenderer.invoke(CODEX_CHANNELS.CHAT_CONTINUE, payload),
  codexChatAbort: (payload) => ipcRenderer.invoke(CODEX_CHANNELS.CHAT_ABORT, payload),
  onCodexStreamChunk: (callback) => {
    const handler = (_, data) => callback(data)
    ipcRenderer.on(CODEX_CHANNELS.STREAM_CHUNK, handler)
    return () => ipcRenderer.removeListener(CODEX_CHANNELS.STREAM_CHUNK, handler)
  },
  onCodexStreamThinking: (callback) => {
    const handler = (_, data) => callback(data)
    ipcRenderer.on(CODEX_CHANNELS.STREAM_THINKING, handler)
    return () => ipcRenderer.removeListener(CODEX_CHANNELS.STREAM_THINKING, handler)
  },
  onCodexStreamToolDelta: (callback) => {
    const handler = (_, data) => callback(data)
    ipcRenderer.on(CODEX_CHANNELS.STREAM_TOOL_DELTA, handler)
    return () => ipcRenderer.removeListener(CODEX_CHANNELS.STREAM_TOOL_DELTA, handler)
  },
  // 简易对话：四家渠道统一四协议直连流式引擎
  chatListChannels: () => ipcRenderer.invoke(CORE_CHANNELS.CHAT_LIST_CHANNELS),
  chatQueryQuota: (payload) => ipcRenderer.invoke(CORE_CHANNELS.CHAT_QUERY_QUOTA, payload),
  chatDirectStream: (payload) => ipcRenderer.invoke(CORE_CHANNELS.CHAT_DIRECT_STREAM, payload),
  chatDirectAbort: (payload) => ipcRenderer.invoke(CORE_CHANNELS.CHAT_DIRECT_ABORT, payload),
  onChatStreamChunk: (callback) => {
    const handler = (_, data) => callback(data)
    ipcRenderer.on(CORE_CHANNELS.CHAT_STREAM_CHUNK, handler)
    return () => ipcRenderer.removeListener(CORE_CHANNELS.CHAT_STREAM_CHUNK, handler)
  },
  onChatStreamThinking: (callback) => {
    const handler = (_, data) => callback(data)
    ipcRenderer.on(CORE_CHANNELS.CHAT_STREAM_THINKING, handler)
    return () => ipcRenderer.removeListener(CORE_CHANNELS.CHAT_STREAM_THINKING, handler)
  },
  onChatStreamToolStart: (callback) => {
    const handler = (_, data) => callback(data)
    ipcRenderer.on(CORE_CHANNELS.CHAT_STREAM_TOOL_START, handler)
    return () => ipcRenderer.removeListener(CORE_CHANNELS.CHAT_STREAM_TOOL_START, handler)
  },
  onChatStreamToolDelta: (callback) => {
    const handler = (_, data) => callback(data)
    ipcRenderer.on(CORE_CHANNELS.CHAT_STREAM_TOOL_DELTA, handler)
    return () => ipcRenderer.removeListener(CORE_CHANNELS.CHAT_STREAM_TOOL_DELTA, handler)
  },
  // CodeHub SessionIndex (T184)
  loadCodehubSessionIndex: () => ipcRenderer.invoke(CORE_CHANNELS.LOAD_CODEHUB_SESSION_INDEX),
  // CodeBuddy Agent（P2：会话体验 + 环境变量渠道 + In-App Login）
  codebuddyCheckEnvironment: (forceRefresh = false) => ipcRenderer.invoke(CODEBUDDY_CHANNELS.CHECK_ENVIRONMENT, forceRefresh),
  codebuddyCheckLatestVersion: () => ipcRenderer.invoke(CODEBUDDY_CHANNELS.CHECK_LATEST_VERSION),
  codebuddyInstallCli: () => ipcRenderer.invoke(CODEBUDDY_CHANNELS.INSTALL_CLI),
  codebuddyGetExecutablePath: () => ipcRenderer.invoke(CODEBUDDY_CHANNELS.GET_EXECUTABLE_PATH),
  codebuddySetExecutablePath: (p) => ipcRenderer.invoke(CODEBUDDY_CHANNELS.SET_EXECUTABLE_PATH, p),
  codebuddyBrowseExecutable: () => ipcRenderer.invoke(CODEBUDDY_CHANNELS.BROWSE_EXECUTABLE),
  codebuddySelectDirectory: () => ipcRenderer.invoke(CODEBUDDY_CHANNELS.SELECT_DIRECTORY),
  codebuddyGetApiConfig: () => ipcRenderer.invoke(CODEBUDDY_CHANNELS.GET_API_CONFIG),
  codebuddySetApiConfig: (payload) => ipcRenderer.invoke(CODEBUDDY_CHANNELS.SET_API_CONFIG, payload),
  codebuddyGetModel: () => ipcRenderer.invoke(CODEBUDDY_CHANNELS.GET_MODEL),
  codebuddySetModel: (model) => ipcRenderer.invoke(CODEBUDDY_CHANNELS.SET_MODEL, model),
  codebuddyListAvailableModels: () => ipcRenderer.invoke(CODEBUDDY_CHANNELS.LIST_AVAILABLE_MODELS),
  codebuddyGetContextWindow: () => ipcRenderer.invoke(CODEBUDDY_CHANNELS.GET_CONTEXT_WINDOW),
  codebuddySetContextWindow: (value) => ipcRenderer.invoke(CODEBUDDY_CHANNELS.SET_CONTEXT_WINDOW, value),
  codebuddyAgentQuery: (payload) => ipcRenderer.invoke(CODEBUDDY_CHANNELS.AGENT_QUERY, payload),
  codebuddyAgentAbort: (sessionId) => ipcRenderer.invoke(CODEBUDDY_CHANNELS.AGENT_ABORT, sessionId),
  codebuddyGetActiveRuns: () => ipcRenderer.invoke(CODEBUDDY_CHANNELS.AGENT_ACTIVE_RUNS),
  onCodebuddyAgentMessage: (callback) => ipcRenderer.on(CODEBUDDY_CHANNELS.AGENT_MESSAGE, (_, data) => callback(data)),
  onCodebuddyAgentDone: (callback) => ipcRenderer.on(CODEBUDDY_CHANNELS.AGENT_DONE, (_, data) => callback(data)),
  onCodebuddyAgentMetrics: (callback) => ipcRenderer.on(CODEBUDDY_CHANNELS.AGENT_METRICS, (_, data) => callback(data)),
  // 会话编排（P3）：程序化派发前预激活物化（与 claude/codex 同名方法同语义）
  onCodebuddyOrchestrateEnsureSession: (callback) => ipcRenderer.on(CODEBUDDY_CHANNELS.ORCHESTRATE_ENSURE_SESSION, (_, data) => callback(data)),
  offCodebuddyAgentListeners: () => {
    ipcRenderer.removeAllListeners(CODEBUDDY_CHANNELS.AGENT_MESSAGE)
    ipcRenderer.removeAllListeners(CODEBUDDY_CHANNELS.AGENT_DONE)
    ipcRenderer.removeAllListeners(CODEBUDDY_CHANNELS.AGENT_METRICS)
    ipcRenderer.removeAllListeners(CODEBUDDY_CHANNELS.ORCHESTRATE_ENSURE_SESSION)
    ipcRenderer.removeAllListeners(CODEBUDDY_CHANNELS.LOGIN_STATE)
  },
  codebuddyScanSessions: (payload) => ipcRenderer.invoke(CODEBUDDY_CHANNELS.SCAN_SESSIONS, payload),
  codebuddyGetSession: (payload) => ipcRenderer.invoke(CODEBUDDY_CHANNELS.GET_SESSION, payload),
  codebuddyDeleteSession: (payload) => ipcRenderer.invoke(CODEBUDDY_CHANNELS.DELETE_SESSION, payload),
  codebuddyRenameSession: (payload) => ipcRenderer.invoke(CODEBUDDY_CHANNELS.RENAME_SESSION, payload),
  codebuddyGetSessionTitle: (payload) => ipcRenderer.invoke(CODEBUDDY_CHANNELS.GET_SESSION_TITLE, payload),
  codebuddyLoginStart: () => ipcRenderer.invoke(CODEBUDDY_CHANNELS.LOGIN_START),
  codebuddyLoginCancel: () => ipcRenderer.invoke(CODEBUDDY_CHANNELS.LOGIN_CANCEL),
  codebuddyLoginGetStatus: () => ipcRenderer.invoke(CODEBUDDY_CHANNELS.LOGIN_GET_STATUS),
  codebuddyLogout: () => ipcRenderer.invoke(CODEBUDDY_CHANNELS.LOGOUT),
  codebuddyOpenAuthWindow: (url) => ipcRenderer.invoke(CODEBUDDY_CHANNELS.OPEN_AUTH_WINDOW, url),
  // 返回解绑函数（与 onAgentEvent 同款）：登录状态有多个订阅方（面板内嵌的设置实例 +
  // 共享设置页里的实例），设置页关掉时按监听器摘除。面板卸载时的整频道清空
  //（offCodebuddyAgentListeners）管不到「只关设置页」这一步，不摘会一直泄漏
  onCodebuddyLoginState: (callback) => {
    const handler = (_, data) => callback(data)
    ipcRenderer.on(CODEBUDDY_CHANNELS.LOGIN_STATE, handler)
    return () => ipcRenderer.removeListener(CODEBUDDY_CHANNELS.LOGIN_STATE, handler)
  },
  // 面板持久化（P2 批次 B：纯 JSON panel state）
  codebuddyLoadCodePanelState: () => ipcRenderer.invoke(CODEBUDDY_CHANNELS.LOAD_CODE_PANEL_STATE),
  codebuddySaveCodePanelState: (payload) => ipcRenderer.invoke(CODEBUDDY_CHANNELS.SAVE_CODE_PANEL_STATE, payload),
  codebuddySaveCodePanelStateSync: (payload) => ipcRenderer.sendSync(CODEBUDDY_CHANNELS.SAVE_CODE_PANEL_STATE_SYNC, payload),
  // Home 页数据
  loadRecentProject: () => ipcRenderer.invoke(CORE_CHANNELS.HOME_GET_RECENT_PROJECT),
  loadTodayStats: () => ipcRenderer.invoke(CORE_CHANNELS.HOME_GET_TODAY_STATS),
  loadTokenTrend: (days) => ipcRenderer.invoke(CORE_CHANNELS.HOME_GET_TOKEN_TREND, days),
  // Locale
  loadLocale: () => ipcRenderer.invoke(CORE_CHANNELS.LOAD_LOCALE),
  saveLocale: (locale) => ipcRenderer.send(CORE_CHANNELS.SAVE_LOCALE, locale),
  // 应用临时缓存与数据目录
  getTempCacheStats: () => ipcRenderer.invoke(CORE_CHANNELS.GET_TEMP_CACHE_STATS),
  clearTempCache: () => ipcRenderer.invoke(CORE_CHANNELS.CLEAR_TEMP_CACHE),
  openAppDataDir: () => ipcRenderer.invoke(CORE_CHANNELS.OPEN_APP_DATA_DIR),
  // 本地离线流式语音输入（SenseVoice-Small int8 + Silero VAD）
  voiceGetStatus: () => ipcRenderer.invoke(CORE_CHANNELS.VOICE_GET_STATUS),
  voiceInstallModel: (payload) => ipcRenderer.invoke(CORE_CHANNELS.VOICE_INSTALL_MODEL, payload),
  voiceCancelInstall: () => ipcRenderer.invoke(CORE_CHANNELS.VOICE_CANCEL_INSTALL),
  voiceRemoveModel: () => ipcRenderer.invoke(CORE_CHANNELS.VOICE_REMOVE_MODEL),
  voiceWarmup: () => ipcRenderer.invoke(CORE_CHANNELS.VOICE_WARMUP),
  voiceStartSession: (payload) => ipcRenderer.invoke(CORE_CHANNELS.VOICE_START_SESSION, payload),
  voicePushAudio: (sessionIdOrPayload, samples) => {
    const payload = typeof sessionIdOrPayload === 'string'
      ? { sessionId: sessionIdOrPayload, samples }
      : sessionIdOrPayload
    ipcRenderer.send(CORE_CHANNELS.VOICE_PUSH_AUDIO, payload)
  },
  voiceFlushSession: (payload) => ipcRenderer.invoke(CORE_CHANNELS.VOICE_FLUSH_SESSION, payload),
  voiceStopSession: (payload) => ipcRenderer.invoke(CORE_CHANNELS.VOICE_STOP_SESSION, payload),
  onVoiceEvent: (callback) => {
    const handler = (_, data) => callback(data)
    ipcRenderer.on(CORE_CHANNELS.VOICE_EVENT, handler)
    return () => ipcRenderer.removeListener(CORE_CHANNELS.VOICE_EVENT, handler)
  },
  onVoiceInstallProgress: (callback) => {
    const handler = (_, data) => callback(data)
    ipcRenderer.on(CORE_CHANNELS.VOICE_INSTALL_PROGRESS, handler)
    return () => ipcRenderer.removeListener(CORE_CHANNELS.VOICE_INSTALL_PROGRESS, handler)
  },
  // Agent 领域事件（PR 2：Main 双发，Renderer 暂不消费）
  onAgentEvent: (callback) => {
    const handler = (_, data) => callback(data)
    ipcRenderer.on(CORE_CHANNELS.AGENT_EVENT, handler)
    return () => ipcRenderer.removeListener(CORE_CHANNELS.AGENT_EVENT, handler)
  },
  }
  const declared = createDeclaredBridges(ipcRenderer)
  for (const name of Object.keys(declared)) {
    if (name in bridge) throw new Error(`preload bridge ${name} is both handwritten and declared`)
  }
  return Object.assign(bridge, declared)
}

module.exports = { createAgentBridge }
