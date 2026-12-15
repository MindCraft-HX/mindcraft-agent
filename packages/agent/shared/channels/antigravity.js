'use strict'

// 纯数据：ipcChannels.js 初始化时交给 defineChannelGroup，不能反向 import 工厂。
module.exports = {
  CHECK_ENVIRONMENT: { api: 'antigravityCheckEnvironment' },
  GET_EXECUTABLE_PATH: { api: 'antigravityGetExecutablePath' },
  SET_EXECUTABLE_PATH: { api: 'antigravitySetExecutablePath' },
  BROWSE_EXECUTABLE: { api: 'antigravityBrowseExecutable' },
  GET_API_CONFIG: { api: 'antigravityGetApiConfig' },
  SET_API_CONFIG: { api: 'antigravitySetApiConfig' },
  GET_LOGIN_STATUS: { api: 'antigravityGetLoginStatus' },
  AGENT_QUERY: { api: 'antigravityAgentQuery' },
  AGENT_ABORT: { api: 'antigravityAgentAbort' },
  AGENT_ACTIVE_RUNS: { api: 'antigravityAgentActiveRuns' },
  AGENT_MESSAGE: { api: 'onAntigravityAgentMessage', kind: 'on' },
  AGENT_METRICS: { api: 'onAntigravityAgentMetrics', kind: 'on' },
  AGENT_DONE: { api: 'onAntigravityAgentDone', kind: 'on' },
  PERMISSION_REQUEST: { api: 'onAntigravityPermissionRequest', kind: 'on' },
  RESPOND_PERMISSION: { api: 'antigravityRespondPermission' },
  GET_SESSION_CAPABILITIES: { api: 'antigravityGetSessionCapabilities' },
  SET_MODE: { api: 'antigravitySetMode' },
  SET_MODEL: { api: 'antigravitySetModel' },
  SET_CONFIG_OPTION: { api: 'antigravitySetConfigOption' },
  SCAN_SESSIONS: { api: 'antigravityScanSessions' },
  GET_SESSION: { api: 'antigravityGetSession' },
  LOAD_CODE_PANEL_STATE: { api: 'antigravityLoadCodePanelState' },
  SAVE_CODE_PANEL_STATE: { api: 'antigravitySaveCodePanelState' },
  SAVE_CODE_PANEL_STATE_SYNC: { api: 'antigravitySaveCodePanelStateSync', kind: 'sendSync' },
}
