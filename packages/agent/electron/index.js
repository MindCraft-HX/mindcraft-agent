const { ipcMain } = require('electron')
const { getProviders, getProvider } = require('./providers')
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
const { registerSystemStorageIpc } = require('./shared/tempCacheCleaner')
const { registerChatDirectIpc } = require('./chat/chatDirectIpc')
const { registerVoiceIpc } = require('./voice/voiceIpc')
const { resetVoiceRuntime } = require('./voice/voiceService')

/**
 * 生产入口挂载（指南 H6）：遍历注册项注册各自的 handler。
 * ctx 原样交给每个注册项，由注册项挑自己需要的回调；setup 抛错不吞——启动期失败必须可见。
 * 顺序即注册顺序（内建：claude → codex → codebuddy，与逐家手写时一致）。
 */
function mountProviderHandlers(ctx = {}, providers = getProviders()) {
  for (const provider of providers) provider.setupHandlers?.(ctx)
}

/**
 * 退出 / 升级前回收全部 provider 的运行态。逐家故障隔离：一家 reset 抛错不阻断其余各家。
 * @returns {Array<{provider: string, error: unknown}>} 抛错的 provider
 */
function resetProviderRuntimes(providers, reason) {
  const failures = []
  for (const provider of providers) {
    try {
      provider.resetRuntime?.(reason)
    } catch (error) {
      failures.push({ provider: provider.id, error })
      console.warn(`[provider:${provider.id}] reset runtime before exit failed:`, error?.message || error)
    }
  }
  return failures
}

function resetAllProviderRuntimes(reason) {
  try {
    resetVoiceRuntime(reason)
  } catch (error) {
    console.warn('[voice] reset runtime before exit failed:', error?.message || error)
  }
  return resetProviderRuntimes(getProviders(), reason)
}

function registerAgentIPCs(targetIpcMain = ipcMain, { onWorkspaceOpened, isWorkspaceAuthorized, getParentWindow } = {}) {
  mountProviderHandlers({ onWorkspaceOpened, isWorkspaceAuthorized, getParentWindow })
  registerLocalSearchIpc(targetIpcMain)
  setupHomeMetricsHandlers(targetIpcMain)
  registerSessionInstructionIpc(targetIpcMain)
  registerCodehubSessionIndexIpc(targetIpcMain)
  registerGitWorkspaceIpc(targetIpcMain, { isWorkspaceAuthorized })
  registerSystemStorageIpc(targetIpcMain)
  const defaultUserDataDir = require('./userDataPath').getMindCraftUserDataDir()
  registerChatDirectIpc(targetIpcMain, { getDb, userDataDir: defaultUserDataDir })
  registerVoiceIpc(targetIpcMain, { userDataDir: defaultUserDataDir })

  // System-level import/export IPC：deps 由各注册项声明，平台只负责遍历与共享 DB 注入。
  {
    const providerDeps = {}
    let userDataDir = ''
    for (const provider of getProviders()) {
      if (!provider.importExport) continue
      const created = provider.importExport.createDeps
        ? provider.importExport.createDeps()
        : {
            readRuntime: provider.importExport.readRuntime,
            writeRuntime: provider.importExport.writeRuntime,
          }
      if (!created) continue
      providerDeps[provider.id] = created
      if (!userDataDir && created.userDataDir) userDataDir = created.userDataDir
    }
    if (Object.keys(providerDeps).length > 0) {
      if (!userDataDir) userDataDir = require('./userDataPath').getMindCraftUserDataDir()
      const deps = { getDb, userDataDir, providers: providerDeps }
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

  // 会话编排总开关（beta.31）：默认开启；关闭后 MCP 不注入 + 控制台隐藏 +
  // 面板分派/停止拒绝（读侧每次现查 facade，开关即时生效无需重启会话）
  {
    const {
      getOrchestrationEnabled,
      setOrchestrationEnabled,
      getOrchestrationModelControlEnabled,
      setOrchestrationModelControlEnabled,
    } = require('./settingsFacade')
    targetIpcMain.handle(CORE_CHANNELS.GET_ORCHESTRATION_ENABLED, () => ({ enabled: getOrchestrationEnabled() }))
    targetIpcMain.handle(CORE_CHANNELS.SET_ORCHESTRATION_ENABLED, (_e, { enabled } = {}) => {
      setOrchestrationEnabled(Boolean(enabled))
      return { enabled: getOrchestrationEnabled() }
    })
    targetIpcMain.handle(CORE_CHANNELS.GET_ORCHESTRATION_MODEL_CONTROL_ENABLED, () => ({
      enabled: getOrchestrationModelControlEnabled(),
    }))
    targetIpcMain.handle(CORE_CHANNELS.SET_ORCHESTRATION_MODEL_CONTROL_ENABLED, (_e, { enabled } = {}) => {
      setOrchestrationModelControlEnabled(Boolean(enabled))
      return { enabled: getOrchestrationModelControlEnabled() }
    })
  }

  // 会话编排指挥控制台（渲染端面板 → 编排核心；provider 无关，复用
  // orchestrate_send / orchestrate_stop 全链路：busy 互斥、scan 认领、
  // 预激活、_orchestrated 气泡对面板分派同样生效）
  {
    const orchestrator = require('./shared/orchestrator')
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

// 兼容导出：既有调用方与测试仍可按名字取单家 reset，内部走注册项。
function resetClaudeRuntime(reason) { return getProvider('claude')?.resetRuntime?.(reason) }
function resetCodexRuntime(reason) { return getProvider('codex')?.resetRuntime?.(reason) }
function resetCodebuddyRuntime(reason) { return getProvider('codebuddy')?.resetRuntime?.(reason) }

module.exports = {
  registerAgentIPCs,
  mountProviderHandlers,
  resetProviderRuntimes,
  resetAllProviderRuntimes,
  resetCodexRuntime,
  resetClaudeRuntime,
  resetCodebuddyRuntime,
  resetVoiceRuntime,
}
