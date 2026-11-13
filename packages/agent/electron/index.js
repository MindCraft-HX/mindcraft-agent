const { ipcMain } = require('electron')
const { setupClaudeHandlers, resetClaudeRuntime } = require('./claudeAgent')
const { setupCodexCliHandlers, resetCodexRuntime } = require('./codexAgent')
const { getDiagnosticsEnabled, setDiagnosticsEnabled } = require('./diagnosticsFileUtils')
const { registerLocalSearchIpc } = require('./localSearch')
const { setupHomeMetricsHandlers } = require('./homeMetrics')
const { registerSessionInstructionIpc } = require('./sessionInstructionIpc')
const { setLocale } = require('./localeHelper')
const { registerSystemImportIpc } = require('./db/import/systemImportIpc')
const { CORE_CHANNELS } = require('../shared/ipcChannels');
const { registerSystemExportIpc } = require('./db/export/systemExportIpc')
const { registerCodehubSessionIndexIpc } = require('./codehubSessionIndex')
const { registerGitWorkspaceIpc } = require('./gitWorkspace')
const { getDb } = require('./db')
const { getLocale: facadeGetLocale, setLocale: facadeSetLocale } = require('./settingsFacade')

function registerAgentIPCs(targetIpcMain = ipcMain, { onWorkspaceOpened, isWorkspaceAuthorized } = {}) {
  setupClaudeHandlers({ onWorkspaceOpened })
  setupCodexCliHandlers({ onWorkspaceOpened })
  registerLocalSearchIpc(targetIpcMain)
  setupHomeMetricsHandlers(targetIpcMain)
  registerSessionInstructionIpc(targetIpcMain)
  registerCodehubSessionIndexIpc(targetIpcMain)
  registerGitWorkspaceIpc(targetIpcMain, { isWorkspaceAuthorized })

  // System-level import IPC (T163): CC Switch SQL may contain both CodeX and Claude providers
  {
    const { getClaudeProviderStorage } = require('./claudeAgent')
    const { getCodexProviderStorage } = require('./codexAgent')
    const claudeStorage = getClaudeProviderStorage()
    const codexStorage = getCodexProviderStorage()
    if (claudeStorage && codexStorage) {
      const deps = {
        readCodexProviders: codexStorage.readProviders,
        claudeGetConfig: claudeStorage.confGet,
        claudeSetConfig: claudeStorage.confSet,
        userDataDir: claudeStorage.getMindCraftUserDataDir(),
        readCodexConfigTomlRaw: codexStorage.readCodexConfigTomlRaw,
        readClaudeRuntimeConfig: claudeStorage.readRuntimeConfigFromUserSettingsFile,
        getDb,  // T174: DB singleton for repository-backed reads
      }
      registerSystemImportIpc(targetIpcMain, deps)
      registerSystemExportIpc(targetIpcMain, deps)
    }
  }

  // Locale persistence (T198: routed through settingsFacade)
  targetIpcMain.handle(CORE_CHANNELS.LOAD_LOCALE, () => {
    const loc = facadeGetLocale()
    if (loc === 'zh' || loc === 'en') setLocale(loc)
    return loc || null
  })
  targetIpcMain.on(CORE_CHANNELS.SAVE_LOCALE, (_e, loc) => {
    if (loc === 'zh' || loc === 'en') {
      facadeSetLocale(loc)
      setLocale(loc)
    }
  })

  targetIpcMain.handle(CORE_CHANNELS.GET_DIAGNOSTICS_ENABLED, () => ({ enabled: getDiagnosticsEnabled() }))
  targetIpcMain.handle(CORE_CHANNELS.SET_DIAGNOSTICS_ENABLED, (_e, { enabled }) => setDiagnosticsEnabled(enabled))

  // 会话编排指挥控制台（渲染端面板 → 编排核心；provider 无关，复用
  // orchestrate_send / orchestrate_stop 全链路：busy 互斥、scan 认领、
  // 预激活、_orchestrated 气泡对面板分派同样生效）
  {
    const orchestrator = require('./claude/orchestrator')
    targetIpcMain.handle(CORE_CHANNELS.ORCHESTRATOR_PANEL_SNAPSHOT, (_e, { cwd } = {}) => {
      if (!cwd || typeof cwd !== 'string') return Promise.resolve({ ok: false, error: 'cwd required' })
      return orchestrator.getOrchestratorPanelSnapshot(cwd)
    })
    targetIpcMain.handle(CORE_CHANNELS.ORCHESTRATOR_PANEL_SEND, (_e, payload = {}) => {
      if (!payload?.cwd || !payload?.session || !payload?.prompt) {
        return Promise.resolve({ content: [{ type: 'text', text: '参数缺失：cwd/session/prompt' }], isError: true })
      }
      return orchestrator.dispatchOrchestratorPanelSend(payload)
    })
    targetIpcMain.handle(CORE_CHANNELS.ORCHESTRATOR_PANEL_STOP, (_e, payload = {}) => {
      if (!payload?.cwd || !payload?.session) {
        return Promise.resolve({ content: [{ type: 'text', text: '参数缺失：cwd/session' }], isError: true })
      }
      return orchestrator.dispatchOrchestratorPanelStop(payload)
    })
  }
}

module.exports = {
  registerAgentIPCs,
  resetCodexRuntime,
  resetClaudeRuntime,
}
