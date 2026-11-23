import { useAgentHistory } from '../../agentCommon/composables/useAgentHistory.js'
import { createCodebuddyHistoryAdapter } from '../../agentCommon/composables/historyProviderAdapter.mjs'
import { buildPersistableCodebuddyChat } from '../utils/codebuddyRuntimeState.mjs'
import { isMeaningfulCodexLocalDraft } from '../../agentCommon/utils/codexEmptyDraft.mjs'
import { isVisibleCodexUserMessage } from '../../codeX/utils/visibleUserMessages.mjs'

/**
 * CodeBuddy history persistence — 薄壳包装共享 useAgentHistory。
 *
 * adapter 注入 CodeBuddy 特有的面板序列化（buildPersistableCodebuddyChat）、
 * 消息归一过滤、chat 去重/排序与 IPC（codebuddy*CodePanelState，主进程
 * 纯 JSON 存储）。消息过滤规则与 codeX 共用（归一事件流协议同构，
 * visibleUserMessages / codexEmptyDraft 均为 agentCommon 级通用逻辑）。
 *
 * 签名与返回值对齐 useCodexHistory，供 codeBuddy/index.vue 消费。
 */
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
  // ── ghost chat 检测（与 codeX 同规则：slash 残留不落库） ─────────────

  function isSuspiciousSlashChat(rawChat, messages) {
    const name = String(rawChat?.name || '').trim()
    if (name !== '/') return false
    const arr = Array.isArray(messages) ? messages : []
    if (!arr.length) return true
    const userTexts = arr
      .filter(isVisibleCodexUserMessage)
      .map(m => String(m?.text || '').trim())
      .filter(Boolean)
    return userTexts.length === 0
  }

  const adapter = createCodebuddyHistoryAdapter({
    buildPersistableChat: buildPersistableCodebuddyChat,
    isSuspiciousSlashChat,
    // 与 codex 同一份判定（agentCommon/codexEmptyDraft）：adapter 的参数名是
    // isMeaningfulCodebuddyLocalDraft。独立验收 B.1：此前这里直接写了一个不存在的
    // 标识符，面板 <script setup> 顶层一执行就 ReferenceError，整个 CodeBuddy 面板打不开
    isMeaningfulCodebuddyLocalDraft: isMeaningfulCodexLocalDraft,
    filterMessage,
    // 会话列表落盘失败（磁盘满 / 文件被占用）：面板据此提示用户（上线前审查 E2）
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
