import { useAgentTabs } from '../../agentCommon/composables/useAgentTabs.js'
import { createTabAdapter } from '../../agentCommon/composables/tabProviderAdapter.mjs'

export function useAntigravityTabs({
  tabs, activeId, inputEl, confirmDialogRef, saveHistory, scrollBottom,
  setupHistoryTopObserver, getLastProjectCwd, nextTabId,
}) {
  const adapter = createTabAdapter({
    sessionPrefix: 'antigravity-session-',
    defaults: { runMode: 'accept-edits' },
    abort: sessionId => window.electronAPI?.antigravityAgentAbort?.(sessionId),
    getLastProjectCwd,
  })
  const { sidebarOpen } = useAgentTabs({
    adapter, tabs, activeId, inputEl, confirmDialogRef, saveHistory,
    scrollBottom, setupHistoryTopObserver, getLastProjectCwd, nextTabId,
  })
  return { sidebarOpen }
}
