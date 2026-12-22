import { computed, isReactive } from 'vue'

/**
 * Shared lightweight project tab summary helper — Phase 1
 *
 * 职责：为 ProjectTabs / CodeHub unifiedTabs 提供只包含必要字段的 summary，
 * 禁止 ...project spread，禁止把 chats/messages 传给 UI 层。
 *
 * ClaudeCode 和 CodeX 共享 getRunningCount / hasPendingToolInChats，
 * buildProjectTabSummary 通过 isPendingTool 参数适配两者的差异判断。
 *
 * 性能隔离（Cache Registration）：
 *   - _defaultChatPendingCache / _customChatPendingCache（WeakMap<chat, ComputedRef<boolean>>）：
 *     将会话级 messages 遍历封装在独立的布尔 computed 内。后台流式追加文本或普通工具从
 *     running -> done 时，布尔值保持 false === false，Vue 3 ComputedRef 不会使顶栏
 *     projectTabSummaries / unifiedTabs 失效，彻底消除 O(P × C × M) 跨会话重算。
 *   - _lastProjectSummaryCache（WeakMap<project, Summary>）：
 *     所有轻量字段未变时复用上一次 summary 引用，避免单项目状态变化牵连其余项目重渲。
 */

const _defaultChatPendingCache = new WeakMap()
const _customChatPendingCache = new WeakMap()
const _lastProjectSummaryCache = new WeakMap()

/**
 * 提取 cwd 的最后一段作为项目名称。
 * 使用 filter(Boolean) 防止尾部斜杠产生空字符串（统一 ClaudeCode / CodeX 行为）。
 *
 * @param {string} cwd
 * @returns {string} 最后路径段，如果 cwd 为空则返回空字符串
 */
export function getCwdBasename(cwd) {
  if (!cwd) return ''
  return cwd.replace(/\\/g, '/').split('/').filter(Boolean).pop() || ''
}

/**
 * 统计正在 thinking 的 chat 数量。
 * ClaudeCode: chat.thinking === true
 * CodeX:      chat.thinking === true
 */
export function getRunningCount(chats) {
  let count = 0
  for (const chat of chats || []) {
    if (chat?.thinking) count += 1
  }
  return count
}

function scanSingleChatPendingTool(chat, isPendingTool) {
  const messages = chat?.messages
  if (!Array.isArray(messages) || messages.length === 0) return false
  if (typeof isPendingTool === 'function') {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (isPendingTool(messages[i])) return true
    }
    return false
  }
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.status === 'pending') return true
  }
  return false
}

export function hasPendingToolInChat(chat, isPendingTool) {
  if (!chat || typeof chat !== 'object') return false
  if (!isReactive(chat)) return scanSingleChatPendingTool(chat, isPendingTool)

  if (typeof isPendingTool === 'function') {
    let perFnMap = _customChatPendingCache.get(isPendingTool)
    if (!perFnMap) {
      perFnMap = new WeakMap()
      _customChatPendingCache.set(isPendingTool, perFnMap)
    }
    let cachedRef = perFnMap.get(chat)
    if (!cachedRef) {
      cachedRef = computed(() => scanSingleChatPendingTool(chat, isPendingTool))
      perFnMap.set(chat, cachedRef)
    }
    return cachedRef.value
  }

  let cachedRef = _defaultChatPendingCache.get(chat)
  if (!cachedRef) {
    cachedRef = computed(() => scanSingleChatPendingTool(chat, null))
    _defaultChatPendingCache.set(chat, cachedRef)
  }
  return cachedRef.value
}

/**
 * 扫描 chats/messages 中是否有待处理工具调用。
 *
 * @param {Array} chats
 * @param {Function} [isPendingTool] 自定义判断函数。
 *   ClaudeCode 通过此参数传入 msg.requestId / AskUserQuestion 校验；
 *   CodeX 不传，默认使用 status === 'pending'。
 */
export function hasPendingToolInChats(chats, isPendingTool) {
  for (const chat of chats || []) {
    if (hasPendingToolInChat(chat, isPendingTool)) return true
  }
  return false
}

function isSameProjectSummary(a, b) {
  if (!a || !b) return false
  return a.id === b.id
    && a.name === b.name
    && a.cwd === b.cwd
    && a.cwdLocked === b.cwdLocked
    && a.runningCount === b.runningCount
    && a.hasPendingTool === b.hasPendingTool
    && a.hasDoneNotification === b.hasDoneNotification
    && a.createdAt === b.createdAt
}

/**
 * 构建 lightweight project tab summary。
 *
 * 输出只包含 UI 层需要的字段，严禁 spread 完整 project。
 *
 * @param {Object} project 原始 project 对象
 * @param {Object} opts
 * @param {Function} [opts.isPendingTool] ClaudeCode 自定义 pending 判断
 * @param {Function} [opts.getName] 自定义 name 字段。ClaudeCode/CodeX 从 cwd 提取
 * @returns {Object} { id, name, cwd, cwdLocked, runningCount, hasPendingTool, hasDoneNotification, createdAt }
 */
export function buildProjectTabSummary(project, { isPendingTool, getName } = {}) {
  const chats = project.chats || []
  const name = typeof getName === 'function' ? getName(project) : (project.name || '')
  const next = {
    id: project.id,
    name,
    cwd: project.cwd,
    cwdLocked: project.cwdLocked,
    runningCount: getRunningCount(chats),
    hasPendingTool: hasPendingToolInChats(chats, isPendingTool),
    hasDoneNotification: Boolean(project.hasDoneNotification),
    createdAt: project.createdAt || 0,
  }
  if (project && typeof project === 'object') {
    const prev = _lastProjectSummaryCache.get(project)
    if (isSameProjectSummary(prev, next)) return prev
    _lastProjectSummaryCache.set(project, next)
  }
  return next
}
