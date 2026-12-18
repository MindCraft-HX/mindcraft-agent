import { useI18n } from 'vue-i18n'
import { createAgentStreamComposable } from '../../agentCommon/composables/createAgentStreamComposable.mjs'
import { findChatBySessionId } from '../../agentCommon/utils/sessionRouting.mjs'
import {
  applyAntigravityPermissionRequest,
  settleAntigravityPermissionRequests,
} from '../utils/permissionState.mjs'
import {
  applyAcpRuntimeCapabilities,
} from '../utils/acpRuntime.mjs'
import {
  ANTIGRAVITY_ITEM_TOOL_HANDLERS,
  antigravityActivityLabel,
} from '../utils/toolItemHandlers.mjs'
import {
  markAntigravityAbortRequested,
  markAntigravityDone,
  markAntigravityStreamActivity,
  markAntigravityTerminalErrorSeen,
  markAntigravityTerminalSeen,
} from '../utils/runtimeState.mjs'

export function useAntigravityAgentStream(options) {
  const { t, te } = useI18n()
  const { onNewMessage, errorText } = options

  function handleSystemMessage({ tab, msg, nextMsgId: nextId, throttledScroll, throttledSave }) {
    if (msg.subtype === 'init') {
      applyAcpRuntimeCapabilities(tab, msg)
      if (msg.session_id) {
        tab.cliSessionId = String(msg.session_id)
        throttledSave()
      }
      return true
    }
    if (msg.subtype === 'capabilities') {
      // CLI 更新了 `/` 命令清单（available_commands_update）：并入本会话的能力数据，
      // 输入框的命令菜单只读这份清单。
      if (Array.isArray(msg.availableCommands)) {
        applyAcpRuntimeCapabilities(tab, { ...tab._sessionCapabilities, availableCommands: msg.availableCommands })
      }
      return true
    }
    if (msg.subtype === 'config_options') {
      applyAcpRuntimeCapabilities(tab, {
        ...tab._sessionCapabilities,
        configOptions: msg.configOptions,
      })
      throttledSave()
      return true
    }
    if (msg.subtype === 'mode') {
      const mode = String(msg.currentModeId || '')
      if (mode && mode !== 'auto') tab.runMode = mode
      return true
    }
    if (msg.subtype === 'session_info') {
      if (msg.title && !tab._userRenamed) tab.name = String(msg.title)
      throttledSave()
      return true
    }
    if (msg.subtype === 'notice') {
      tab.currentAssistantId = null
      const content = msg.message?.content
      const raw = Array.isArray(content) ? content.filter(block => block.type === 'text').map(block => block.text).join('\n') : ''
      const text = msg.reason === 'session_not_found' ? t('agent.antigravityResumeFallback') : raw
      if (text) {
        tab.messages.push({ id: nextId(), role: 'system', text: `⚠️ ${text}` })
        onNewMessage?.()
      }
      throttledScroll(tab.id)
      throttledSave()
      return true
    }
    if (msg.subtype === 'error' && msg.code) {
      const key = `agent.antigravityError.${msg.code}`
      if (te(key)) {
        msg.message = { content: [{ type: 'text', text: t(key) }] }
      } else if (!msg.message?.content && errorText) {
        msg.message = { content: [{ type: 'text', text: errorText() }] }
      }
    }
    return false
  }

  const stream = createAgentStreamComposable({
    ...options,
    runtime: {
      markDone: markAntigravityDone,
      markAbortRequested: markAntigravityAbortRequested,
      markTerminalErrorSeen: markAntigravityTerminalErrorSeen,
      markStreamActivity: markAntigravityStreamActivity,
      markTerminalSeen: markAntigravityTerminalSeen,
    },
    itemHandlers: ANTIGRAVITY_ITEM_TOOL_HANDLERS,
    getActivityLabel: antigravityActivityLabel,
    handleSystemMessage,
    resolveDoneBinding: ({ tab, cliSessionId, filePath }) => ({
      cliSessionId: cliSessionId || undefined,
      filePath: filePath || (cliSessionId && tab.cliSessionId !== cliSessionId ? '' : undefined),
    }),
    streamLogLabel: 'antigravity-stream',
    messageLogLabel: 'antigravity',
  })

  function permissionTab(sessionId) {
    return findChatBySessionId({
      sessionId,
      projects: options.projects?.value,
      tabs: options.tabs?.value,
    })?.tab || null
  }

  function onAgentPermission(payload = {}) {
    const tab = permissionTab(payload.sessionId)
    return tab ? applyAntigravityPermissionRequest(tab, payload) : false
  }

  function settlePermissions(sessionId) {
    const tab = permissionTab(sessionId)
    if (tab) settleAntigravityPermissionRequests(tab)
  }

  return {
    ...stream,
    onAgentPermission,
    onAgentMessage(payload = {}) {
      // session/load 回放只负责恢复 ACP 上下文；可见历史由官方 transcript 水合，避免重复追加。
      if (payload.msg?._historyReplay || payload.msg?._eventPhase === 'replay') return
      if (payload.msg?.type === 'turn.completed'
        || (payload.msg?.type === 'system' && ['abort', 'error'].includes(payload.msg?.subtype))) {
        settlePermissions(payload.sessionId)
      }
      return stream.onAgentMessage(payload)
    },
    onAgentDone(payload = {}) {
      settlePermissions(payload.sessionId)
      return stream.onAgentDone(payload)
    },
  }
}
