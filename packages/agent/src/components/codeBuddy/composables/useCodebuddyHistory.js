import { useAgentHistory } from '../../agentCommon/composables/useAgentHistory.js'
import {
  createHistoryAdapter,
  dedupeRestoredChats,
  getChatSortTime,
} from '../../agentCommon/composables/historyProviderAdapter.mjs'
import { clearStalePendingToolMessage, filterSubagentChats } from '../../agentCommon/utils/historyHelpers.mjs'
import { buildPersistableCodebuddyChat } from '../utils/codebuddyRuntimeState.mjs'
import { isMeaningfulLocalDraft } from '../../agentCommon/utils/localDraft.mjs'
import { isVisibleUserMessage } from '../../agentCommon/utils/visibleUserMessages.mjs'

/** WorkBuddy panel-state strategies over the parameterized shared history factory. */
export function useCodebuddyHistory({
  projects,
  setProjects,
  getProjectCounter,
  setProjectCounter,
  getChatCounter,
  setChatCounter,
  getMsgId,
  setMsgId,
  makeRestoredChat,
  filterMessage,
  onPersistFailed = null,
}) {
  function isSuspiciousSlashChat(rawChat, messages) {
    const name = String(rawChat?.name || '').trim()
    if (name !== '/') return false
    const arr = Array.isArray(messages) ? messages : []
    if (!arr.length) return true
    const userTexts = arr
      .filter(isVisibleUserMessage)
      .map(m => String(m?.text || '').trim())
      .filter(Boolean)
    return userTexts.length === 0
  }

  const adapter = createHistoryAdapter({
    buildPanelState({ projects: currentProjects, lastCwd, skipStreaming }) {
      const streamingIds = skipStreaming
        ? new Set(currentProjects.flatMap(p => (p.chats || []).filter(t => t.thinking || t._awaitingDone).map(t => t.sessionId)))
        : new Set()
      return {
        lastCwd,
        projects: currentProjects.map(project => ({
          id: project.id,
          name: project.name,
          cwd: project.cwd,
          cwdLocked: Boolean(project.cwdLocked),
          hasDoneNotification: false,
          ...(project._lastViewedChatId ? { _lastViewedChatId: project._lastViewedChatId } : {}),
          chats: (project.chats || []).map(chat => {
            const persistable = buildPersistableCodebuddyChat(chat)
            const hasTranscript = Boolean(persistable.filePath || persistable.cliSessionId)
            const stripMessages = streamingIds.has(chat.sessionId) || hasTranscript
            return {
              id: persistable.id,
              name: persistable.name,
              sessionId: persistable.sessionId,
              runMode: persistable.runMode || null,
              messages: stripMessages ? [] : (persistable.messages || []),
              metrics: persistable.metrics || null,
              model: persistable.model || null,
              // 会话在输入框里选过型号：标记和型号一起落盘，重开后这个会话仍用它选的型号（共用壳恢复时读它；
              // 与 Antigravity 的面板状态一致）
              _modelExplicit: Boolean(chat._modelExplicit),
              // 会话在输入框里选过推理强度（只有声明了档位的渠道能选，例如 OpenAI Responses 格式的渠道）：
              // 档位和标记一起落盘，重开后这个会话仍按它选的档位发。没选过的会话不写档位——恢复时照旧跟随
              // 渠道的默认值，Chat 渠道的会话在这里不落任何档位。旧的状态文件没有这两个字段，按“没选过”处理。
              // 字段与 Antigravity 的面板状态相同；那边档位总能到请求，所以无条件落盘。
              effort: chat._effortExplicit ? (persistable.effort || null) : null,
              _effortExplicit: Boolean(chat._effortExplicit),
              _thinkingStart: persistable._thinkingStart,
              _awaitingDone: persistable._awaitingDone,
              cliSessionId: persistable.cliSessionId,
              filePath: persistable.filePath,
              createdAt: persistable.createdAt ?? null,
              updatedAt: persistable.updatedAt ?? null,
              fileSize: persistable.fileSize ?? null,
              titleSource: persistable.titleSource || '',
              _userRenamed: Boolean(persistable._userRenamed),
              _resumeAllowed: persistable._resumeAllowed !== false,
              ...(hasTranscript
                ? { _messagesLoaded: false }
                : (typeof persistable._messagesLoaded === 'boolean'
                  ? { _messagesLoaded: persistable._messagesLoaded }
                  : {})),
              inputHistory: persistable.inputHistory || [],
            }
          }),
        })),
      }
    },

    normalizeMessages(messages, getCurrentMsgId, setCurrentMsgId) {
      const arr = Array.isArray(messages) ? messages : []
      const filtered = typeof filterMessage === 'function' ? filterMessage(arr) : arr
      filtered.forEach(message => {
        if (message?.id > getCurrentMsgId()) setCurrentMsgId(message.id)
        clearStalePendingToolMessage(message)
      })
      filtered.forEach(message => {
        if (message?.role === 'system' && message?.compactTitle && !message?._isCompact) {
          message._isCompact = true
        }
      })
      return filtered
    },

    applyProjects(remote, context) {
      const data = Array.isArray(remote?.projects) ? remote.projects : []
      if (!data.length) return false
      const {
        setProjects: applyProjectsValue,
        getProjectCounter: getCurrentProjectCounter,
        setProjectCounter: setCurrentProjectCounter,
        getChatCounter: getCurrentChatCounter,
        setChatCounter: setCurrentChatCounter,
        makeRestoredChat: restoreChat,
        getMsgId: getCurrentMsgId,
        setMsgId: setCurrentMsgId,
      } = context
      const restored = data.map(project => {
        const projectNumber = parseInt(String(project.id).replace('proj-', '')) || 0
        if (projectNumber > getCurrentProjectCounter()) setCurrentProjectCounter(projectNumber)
        const chats = dedupeRestoredChats(filterSubagentChats(Array.isArray(project.chats) ? project.chats : [])
          .map(chat => {
            const chatNumber = parseInt(String(chat.id).replace('chat-', '')) || 0
            if (chatNumber > getCurrentChatCounter()) setCurrentChatCounter(chatNumber)
            const messages = this.normalizeMessages(chat.messages, getCurrentMsgId, setCurrentMsgId)
            if (isSuspiciousSlashChat(chat, messages)) return null
            if (!isMeaningfulLocalDraft(chat, messages)) return null
            const restoredChat = restoreChat(chat, messages)
            restoredChat._restoredFromPanelState = true
            restoredChat._resumeAllowed = chat._resumeAllowed !== false
            return restoredChat
          })
          .filter(Boolean))
          .sort((a, b) => getChatSortTime(b) - getChatSortTime(a))
        return {
          id: project.id,
          name: project.name,
          cwd: project.cwd || '',
          cwdLocked: Boolean(project.cwdLocked),
          hasDoneNotification: false,
          ...(project._lastViewedChatId ? { _lastViewedChatId: project._lastViewedChatId } : {}),
          chats,
        }
      })
      applyProjectsValue(restored)
      return { loaded: true }
    },

    saveState: payload => window.electronAPI?.codebuddySaveCodePanelState?.(payload),
    saveStateSync: payload => window.electronAPI?.codebuddySaveCodePanelStateSync?.(payload),
    loadState: () => window.electronAPI?.codebuddyLoadCodePanelState?.(),
    flushSkipsStreaming: true,
    onSaveResult: result => {
      if (result?.ok === false) console.warn('[codebuddy] panel state save failed:', String(result.error || ''))
    },
    onSaveFailed: onPersistFailed,
  })

  return useAgentHistory({
    adapter,
    projects,
    setProjects,
    getProjectCounter,
    setProjectCounter,
    getChatCounter,
    setChatCounter,
    getMsgId,
    setMsgId,
    makeRestoredChat,
  })
}
