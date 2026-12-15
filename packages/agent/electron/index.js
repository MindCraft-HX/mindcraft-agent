const { ipcMain } = require('electron')
const { setupClaudeHandlers, resetClaudeRuntime } = require('./claudeAgent')
const { setupCodexCliHandlers, resetCodexRuntime } = require('./codexAgent')
const { setupCodebuddyCliHandlers, resetCodebuddyRuntime, readCodebuddyRequestRuntime, writeCodebuddyRequestRuntime } = require('./codebuddyAgent')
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
const { registerNotifyDiagnosticIpc } = require('./agentRunLifecycleLog')

function registerAgentIPCs(targetIpcMain = ipcMain, { onWorkspaceOpened, isWorkspaceAuthorized, getParentWindow } = {}) {
  setupClaudeHandlers({ onWorkspaceOpened })
  setupCodexCliHandlers({ onWorkspaceOpened })
  // P2 补线：codebuddy 主进程 IPC 装载（此前仅在 P1 冒烟脚本中直调，
  // 生产入口遗漏——所有 codebuddy:* 通道在真实应用未注册）
  setupCodebuddyCliHandlers({ getParentWindow })
  registerLocalSearchIpc(targetIpcMain)
  setupHomeMetricsHandlers(targetIpcMain)
  registerSessionInstructionIpc(targetIpcMain)
  registerCodehubSessionIndexIpc(targetIpcMain)
  registerGitWorkspaceIpc(targetIpcMain, { isWorkspaceAuthorized })
  // 任务结束提示取证（beta.51）：渲染端单向上报 → logs/agent-run-lifecycle.log
  registerNotifyDiagnosticIpc(targetIpcMain)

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
        // C6：codebuddy 运行时渠道（Conf）与系统导入/导出桥接——导出时 SQLite 无
        // codebuddy 行则据此合成；导入成功后把激活渠道写回运行时。只影响 codebuddy
        readCodebuddyRuntime: readCodebuddyRequestRuntime,
        writeCodebuddyRuntime: writeCodebuddyRequestRuntime,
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

  // 会话编排总开关（beta.31）：默认开启；关闭后 MCP 不注入 + 控制台隐藏 +
  // 面板分派/停止拒绝（读侧每次现查 facade，开关即时生效无需重启会话）
  {
    const { getOrchestrationEnabled, setOrchestrationEnabled } = require('./settingsFacade')
    targetIpcMain.handle(CORE_CHANNELS.GET_ORCHESTRATION_ENABLED, () => ({ enabled: getOrchestrationEnabled() }))
    targetIpcMain.handle(CORE_CHANNELS.SET_ORCHESTRATION_ENABLED, (_e, { enabled } = {}) => {
      setOrchestrationEnabled(Boolean(enabled))
      return { enabled: getOrchestrationEnabled() }
    })
  }

  // 会话编排指挥控制台（渲染端面板 → 编排核心；provider 无关，复用
  // orchestrate_send / orchestrate_stop 全链路：busy 互斥、scan 认领、
  // 预激活、_orchestrated 气泡对面板分派同样生效）
  {
    const orchestrator = require('./claude/orchestrator')
    const { getOrchestrationEnabled } = require('./settingsFacade')
    // beta.30 起快照数据源=编排活动登记表（跨项目）；beta.37 起按 cwd 过滤
    // 发起项目（只显示当前项目指挥的会话），cwd 缺省退化为全局视图
    targetIpcMain.handle(CORE_CHANNELS.ORCHESTRATOR_PANEL_SNAPSHOT, (_e, { cwd } = {}) => {
      return orchestrator.getOrchestratorPanelSnapshot(cwd)
    })
    targetIpcMain.handle(CORE_CHANNELS.ORCHESTRATOR_PANEL_SEND, (_e, payload = {}) => {
      if (!payload?.cwd || !payload?.session || !payload?.prompt) {
        return Promise.resolve({ content: [{ type: 'text', text: '参数缺失：cwd/session/prompt' }], isError: true })
      }
      if (!getOrchestrationEnabled()) {
        return Promise.resolve({ content: [{ type: 'text', text: '会话编排已在设置中关闭' }], isError: true })
      }
      return orchestrator.dispatchOrchestratorPanelSend(payload)
    })
    targetIpcMain.handle(CORE_CHANNELS.ORCHESTRATOR_PANEL_STOP, (_e, payload = {}) => {
      if (!payload?.cwd || !payload?.session) {
        return Promise.resolve({ content: [{ type: 'text', text: '参数缺失：cwd/session' }], isError: true })
      }
      if (!getOrchestrationEnabled()) {
        return Promise.resolve({ content: [{ type: 'text', text: '会话编排已在设置中关闭' }], isError: true })
      }
      return orchestrator.dispatchOrchestratorPanelStop(payload)
    })
    // beta.39 会话控制台行操作：重命名（登记表 + SQLite title_source='user'）
    targetIpcMain.handle(CORE_CHANNELS.ORCHESTRATOR_PANEL_RENAME, (_e, payload = {}) => {
      if (!payload?.chatKey || !payload?.title) {
        return Promise.resolve({ ok: false, error: '参数缺失：chatKey/title' })
      }
      return orchestrator.renameOrchestratorPanelSession(payload)
    })
    // beta.39 删除会话：渲染层已先行 DELETE_SESSION_FILE（transcript/SQLite/
    // 运行回收），此处注销编排登记表并广播——所有窗口的内存 chats 同步清理
    // （跨项目删除时目标项目视图不知道文件已没了，不广播会残留死会话）
    targetIpcMain.handle(CORE_CHANNELS.ORCHESTRATOR_PANEL_DELETE, (_e, payload = {}) => {
      const result = orchestrator.unregisterOrchestratorPanelSession(payload)
      if (result?.ok) {
        try {
          const { webContents } = require('electron')
          for (const wc of webContents.getAllWebContents()) {
            wc.send(CORE_CHANNELS.ORCHESTRATOR_SESSION_DELETED, {
              provider: result.provider, chatKey: result.chatKey, filePath: result.filePath,
            })
          }
        } catch (_) { /* 广播失败不影响注销结果 */ }
      }
      return result
    })
  }
}

module.exports = {
  registerAgentIPCs,
  resetCodexRuntime,
  resetClaudeRuntime,
  resetCodebuddyRuntime,
}
