import { useI18n } from 'vue-i18n'
import { createAgentStreamComposable } from '../../agentCommon/composables/createAgentStreamComposable.mjs'
import { findChatBySessionId } from '../../agentCommon/utils/sessionRouting.mjs'
import {
  applyAntigravityPermissionRequest,
  expireAntigravityPermissionRequest,
  settleAntigravityPermissionRequests,
} from '../utils/permissionState.mjs'
import {
  applyAcpRuntimeCapabilities,
  applyAcpCurrentMode,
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

  // 渠道或会话里记着的模型 / 思考档位 / 模式不在这次 CLI 会话的可选清单里时，主进程沿用会话当前值；
  // 这里按界面语言说明“设置的哪一项、要的是哪个、实际用了哪个”。
  function selectionFallbackText(ignored) {
    const fieldKeys = { model: 'agent.model', thoughtLevel: 'agent.thinkingEffort', runMode: 'agent.execMode' }
    return (Array.isArray(ignored) ? ignored : []).map(item => {
      const params = {
        field: t(fieldKeys[item?.field] || 'agent.model'),
        requested: String(item?.requested || ''),
        used: String(item?.used || ''),
      }
      return params.used
        ? t('agent.antigravitySelectionFallback', params)
        : t('agent.antigravitySelectionFallbackDefault', params)
    }).filter(Boolean).join('\n')
  }

  function handleSystemMessage({ tab, msg, nextMsgId: nextId, throttledScroll, throttledSave }) {
    if (msg.subtype === 'init') {
      applyAcpRuntimeCapabilities(tab, msg)
      if (msg.hostRunMode) tab.runMode = String(msg.hostRunMode)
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
      if (applyAcpCurrentMode(tab, msg.currentModeId)) throttledSave()
      return true
    }
    if (msg.subtype === 'session_info') {
      if (msg.title && !tab._userRenamed && tab.titleSource !== 'user') tab.name = String(msg.title)
      throttledSave()
      return true
    }
    if (msg.subtype === 'notice') {
      tab.currentAssistantId = null
      const content = msg.message?.content
      const raw = Array.isArray(content) ? content.filter(block => block.type === 'text').map(block => block.text).join('\n') : ''
      let text = raw
      if (msg.reason === 'session_not_found') text = t('agent.antigravityResumeFallback')
      else if (msg.reason === 'selection_not_offered') text = selectionFallbackText(msg.ignored)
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
    // CLI 自己返回的权限拒绝（例如超时被自动拒绝后 CLI 报 permission check failed / user denied permission）
    // 给出可操作说明；用户已点拒绝或超时事件已写入 toolError 时保留更准确的那条。
    resolveToolError: ({ item }) => {
      if (item?.status !== 'failed') return ''
      const text = [item.aggregated_output, item.rawOutput, item.text, item.title]
        .filter(value => typeof value === 'string')
        .join('\n')
      if (!/permission check failed|user denied permission|permission request (?:denied|timed out)|tool permission (?:denied|failed)/i.test(text)) return ''
      return t('system.permissionCliDenied')
    },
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
    if (!tab) return false
    if (payload.expired) {
      const applied = expireAntigravityPermissionRequest(tab, payload, t('system.permissionTimeout'))
      if (applied) options.saveHistory?.()
      return applied
    }
    return applyAntigravityPermissionRequest(tab, payload)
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
