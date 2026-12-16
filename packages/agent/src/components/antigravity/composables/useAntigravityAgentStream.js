import { useI18n } from 'vue-i18n'
import { createAgentStreamComposable } from '../../agentCommon/composables/createAgentStreamComposable.mjs'
import {
  getAcpRuntimeSelectors,
  normalizeAcpCapabilities,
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

function applyRuntimeSelections(tab) {
  const selectors = getAcpRuntimeSelectors(tab?._sessionCapabilities, tab?.model)
  if (selectors.model.currentValue) tab.model = selectors.model.currentValue
  if (selectors.runMode.currentValue && selectors.runMode.options.some(option => option.id === selectors.runMode.currentValue)) {
    tab.runMode = selectors.runMode.currentValue
  }
  if (selectors.effort.options.some(option => option.id === selectors.effort.currentValue)) {
    tab.effort = selectors.effort.currentValue
  } else if (selectors.effort.options.length && !selectors.effort.options.some(option => option.id === tab.effort)) {
    tab.effort = selectors.effort.currentValue || null
  }
}

export function useAntigravityAgentStream(options) {
  const { t, te } = useI18n()
  const { onNewMessage, errorText } = options

  function handleSystemMessage({ tab, msg, nextMsgId: nextId, throttledScroll, throttledSave }) {
    if (msg.subtype === 'init') {
      tab._sessionCapabilities = normalizeAcpCapabilities(msg)
      applyRuntimeSelections(tab)
      if (msg.session_id) {
        tab.cliSessionId = String(msg.session_id)
        throttledSave()
      }
      return true
    }
    if (msg.subtype === 'config_options') {
      tab._sessionCapabilities = normalizeAcpCapabilities({
        ...tab._sessionCapabilities,
        configOptions: msg.configOptions,
      })
      applyRuntimeSelections(tab)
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

  return {
    ...stream,
    onAgentMessage(payload = {}) {
      // session/load 回放只负责恢复 ACP 上下文；可见历史由官方 transcript 水合，避免重复追加。
      if (payload.msg?._historyReplay || payload.msg?._eventPhase === 'replay') return
      return stream.onAgentMessage(payload)
    },
  }
}
