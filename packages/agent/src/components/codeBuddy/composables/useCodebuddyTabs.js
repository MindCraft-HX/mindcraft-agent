import { useAgentTabs } from '../../agentCommon/composables/useAgentTabs.js'
import { createCodebuddyTabAdapter } from '../../agentCommon/composables/tabProviderAdapter.mjs'

/**
 * CodeBuddy tab 管理 — 薄壳包装共享 useAgentTabs。
 * adapter 注入 CodeBuddy 会话 id 前缀（codebuddy-session-）、
 * 两档 run_mode 默认值（readonly，A.4 决策②）与 abort 通道。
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
  const adapter = createCodebuddyTabAdapter({ getLastProjectCwd })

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
