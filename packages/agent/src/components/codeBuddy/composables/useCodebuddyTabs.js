import { useAgentTabs } from '../../agentCommon/composables/useAgentTabs.js'
import { createTabAdapter } from '../../agentCommon/composables/tabProviderAdapter.mjs'

/**
 * CodeBuddy tab 管理 — 薄壳包装共享 useAgentTabs。
 * adapter 注入 CodeBuddy 会话 id 前缀（codebuddy-session-）、
 * 两档 run_mode 默认值（auto，统一执行模式契约）与 abort 通道。
 */
export function useCodebuddyTabs({
  tabs,
  activeId,
  inputEl,
  confirmDialogRef,
  saveHistory,
  scrollBottom,
  setupHistoryTopObserver,
  getLastProjectCwd,
  nextTabId,
}) {
  const adapter = createTabAdapter({
    sessionPrefix: 'codebuddy-session-',
    defaults: { runMode: 'auto' },
    abort: sessionId => window.electronAPI?.codebuddyAgentAbort?.(sessionId),
    getLastProjectCwd,
  })

  const { sidebarOpen } = useAgentTabs({
    adapter,
    tabs,
    activeId,
    inputEl,
    confirmDialogRef,
    saveHistory,
    scrollBottom,
    setupHistoryTopObserver,
    getLastProjectCwd,
    nextTabId,
  })

  return { sidebarOpen }
}
