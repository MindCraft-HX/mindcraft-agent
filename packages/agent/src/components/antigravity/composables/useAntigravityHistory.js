import { useAgentHistory } from '../../agentCommon/composables/useAgentHistory.js'
import {
  createHistoryAdapter,
  dedupeRestoredChats,
  getChatSortTime,
} from '../../agentCommon/composables/historyProviderAdapter.mjs'
import { filterSubagentChats } from '../../agentCommon/utils/historyHelpers.mjs'
import { isMeaningfulLocalDraft } from '../../agentCommon/utils/localDraft.mjs'
import { buildPersistableAntigravityChat } from '../utils/runtimeState.mjs'

export function useAntigravityHistory({
  projects, setProjects, getProjectCounter, setProjectCounter,
  getChatCounter, setChatCounter, getMsgId, setMsgId,
  makeRestoredChat, filterMessage, onPersistFailed = null,
}) {
  const adapter = createHistoryAdapter({
    buildPanelState({ projects: currentProjects, lastCwd, skipStreaming }) {
      const streamingIds = skipStreaming
        ? new Set(currentProjects.flatMap(project => (project.chats || [])
          .filter(chat => chat.thinking || chat._awaitingDone).map(chat => chat.sessionId)))
        : new Set()
      return {
        lastCwd,
        projects: currentProjects.map(project => ({
          id: project.id, name: project.name, cwd: project.cwd,
          cwdLocked: Boolean(project.cwdLocked),
          hasDoneNotification: Boolean(project.hasDoneNotification),
          ...(project._lastViewedChatId ? { _lastViewedChatId: project._lastViewedChatId } : {}),
          chats: (project.chats || []).map(chat => {
            const persisted = buildPersistableAntigravityChat(chat)
            const hasTranscript = Boolean(persisted.filePath || persisted.cliSessionId)
            const stripMessages = streamingIds.has(chat.sessionId) || hasTranscript
            return {
              id: persisted.id, name: persisted.name, sessionId: persisted.sessionId,
              runMode: (!persisted.runMode || persisted.runMode === 'accept-edits') ? 'auto' : persisted.runMode, model: persisted.model || null,
              effort: persisted.effort || null,
              _modelExplicit: Boolean(chat._modelExplicit),
              _effortExplicit: Boolean(chat._effortExplicit),
              messages: stripMessages ? [] : (persisted.messages || []),
              metrics: persisted.metrics || null,
              _thinkingStart: persisted._thinkingStart,
              _awaitingDone: persisted._awaitingDone,
              cliSessionId: persisted.cliSessionId, filePath: persisted.filePath,
              createdAt: persisted.createdAt ?? null, updatedAt: persisted.updatedAt ?? null,
              titleSource: persisted.titleSource || '',
              _userRenamed: Boolean(persisted._userRenamed),
              _resumeAllowed: persisted._resumeAllowed !== false,
              _messagesLoaded: hasTranscript ? false : Boolean(persisted._messagesLoaded),
              inputHistory: persisted.inputHistory || [],
            }
          }),
        })),
      }
    },

    normalizeMessages(messages, getCurrentMsgId, setCurrentMsgId) {
      const filtered = typeof filterMessage === 'function' ? filterMessage(messages || []) : (messages || [])
      for (const message of filtered) {
        if (message?.id > getCurrentMsgId()) setCurrentMsgId(message.id)
        if (message?.role === 'tool' && message.status === 'pending') {
          message.status = 'error'
          message.requestId = ''
          message.permissionOptions = []
        }
        if (message?.role === 'tool' && String(message?.toolName || '').toLowerCase() === 'thinking') {
          message.expanded = false
        }
      }
      return filtered
    },

    applyProjects(remote, context) {
      const data = Array.isArray(remote?.projects) ? remote.projects : []
      if (!data.length) return false
      const {
        setProjects: apply, getProjectCounter: getProject, setProjectCounter: setProject,
        getChatCounter: getChat, setChatCounter: setChat,
        makeRestoredChat: restore, getMsgId: currentMsg, setMsgId: setMsg,
      } = context
      const restored = data.map(project => {
        const projectNumber = parseInt(String(project.id).replace('proj-', '')) || 0
        if (projectNumber > getProject()) setProject(projectNumber)
        const chats = dedupeRestoredChats(filterSubagentChats(project.chats || [])
          .map(chat => {
            const chatNumber = parseInt(String(chat.id).replace('chat-', '')) || 0
            if (chatNumber > getChat()) setChat(chatNumber)
            const messages = this.normalizeMessages(chat.messages, currentMsg, setMsg)
            if (!isMeaningfulLocalDraft(chat, messages)) return null
            const restoredChat = restore(chat, messages)
            restoredChat._restoredFromPanelState = true
            restoredChat._resumeAllowed = chat._resumeAllowed !== false
            return restoredChat
          }).filter(Boolean)).sort((a, b) => getChatSortTime(b) - getChatSortTime(a))
        return {
          id: project.id, name: project.name, cwd: project.cwd,
          cwdLocked: Boolean(project.cwdLocked),
          hasDoneNotification: Boolean(project.hasDoneNotification),
          ...(project._lastViewedChatId ? { _lastViewedChatId: project._lastViewedChatId } : {}),
          chats,
        }
      })
      apply(restored)
      return { loaded: true }
    },

    saveState: payload => window.electronAPI?.antigravitySaveCodePanelState?.(payload),
    saveStateSync: payload => window.electronAPI?.antigravitySaveCodePanelStateSync?.(payload),
    loadState: () => window.electronAPI?.antigravityLoadCodePanelState?.(),
    flushSkipsStreaming: true,
    onSaveResult: result => {
      if (result?.ok === false) console.warn('[antigravity] panel state save failed:', String(result.error || ''))
    },
    onSaveFailed: onPersistFailed,
  })

  return useAgentHistory({
    adapter, projects, setProjects, getProjectCounter, setProjectCounter,
    getChatCounter, setChatCounter, getMsgId, setMsgId, makeRestoredChat,
  })
}
