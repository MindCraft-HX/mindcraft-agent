/**
 * Parameterized tab adapter for useAgentTabs.
 *
 * Provider profiles inject session prefix, tab defaults, abort hook and an
 * optional directory-selection hook. Legacy named factories below are kept
 * only as deprecated compatibility aliases.
 */
export function createTabAdapter({
  sessionPrefix,
  defaults = {},
  abort,
  getLastProjectCwd,
  selectDirectory,
}) {
  return {
    createTab(id, cwd) {
      return {
        id,
        name: '新对话',
        sessionId: `${sessionPrefix}${id}-${Date.now()}`,
        cwd: cwd || getLastProjectCwd?.() || '',
        thinking: false,
        messages: [],
        currentAssistantId: null,
        ...defaults,
      }
    },
    abortSession(sessionId) {
      abort?.(sessionId)
    },
    onActivate() {
      // Scroll/focus are handled by the shared composable.
    },
    selectDirectory,
  }
}

/** @deprecated Use createTabAdapter with an explicit provider profile. */
export const createClaudeTabAdapter = (deps) => createTabAdapter({
  ...deps,
  sessionPrefix: 'session-',
  defaults: { runMode: 'edit_automatically' },
  abort: sessionId => window.electronAPI?.claudeAgentAbort?.(sessionId),
  selectDirectory: async (tab, makeSystemMsg) => {
    if (!window.electronAPI?.claudeSelectDirectory) return
    let dir
    try {
      dir = await window.electronAPI.claudeSelectDirectory()
    } catch (e) {
      console.warn('[selectDir] failed:', e?.message || e)
      return
    }
    if (dir && tab) {
      tab.cwd = dir
      deps.setLastProjectCwd?.(dir)
      tab.messages.push(makeSystemMsg(`✓ 已设置工作目录：${dir}`))
      deps.scrollBottom?.(tab.id)
      deps.saveHistory?.()
    }
  },
})

/** @deprecated Use createTabAdapter with an explicit provider profile. */
export const createCodexTabAdapter = (deps) => createTabAdapter({
  ...deps,
  sessionPrefix: 'codex-session-',
  defaults: { sandboxMode: '' },
  abort: sessionId => window.electronAPI?.codexAgentAbort?.(sessionId),
})

/** @deprecated Use createTabAdapter with an explicit provider profile. */
export const createCodebuddyTabAdapter = (deps) => createTabAdapter({
  ...deps,
  sessionPrefix: 'codebuddy-session-',
  defaults: { runMode: 'readonly' },
  abort: sessionId => window.electronAPI?.codebuddyAgentAbort?.(sessionId),
})
