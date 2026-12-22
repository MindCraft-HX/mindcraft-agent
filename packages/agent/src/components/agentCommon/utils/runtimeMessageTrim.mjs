/**
 * 长回合（100+ 步工具调用）运行期高水位消息裁剪纯函数。
 *
 * 设计约束：
 * 1. 采用高低水位迟滞（默认 2×MAX 触发 → 裁至 1.5×MAX），每累积约 30 张新卡才触发一次，避免逐条 splice 抖动；
 * 2. 后台会话（非当前查看会话或面板未激活）与前台贴底跟随态在 2×MAX 即温和裁剪头部已完结旧消息；
 * 3. 前台用户上滚阅读历史时暂缓裁剪，仅在极端上限（5×MAX）触发并要求调用方做 scrollTop 高度补偿；
 * 4. 任何挂起审批的交互工具卡（status === 'pending' 或含 requestId）及当前流式气泡绝不被裁掉；
 * 5. 一旦实际裁掉旧消息，自动补齐/保留顶部的「更早的对话没有显示」提示条。
 */

export function isProtectedRuntimeMessage(msg, currentAssistantId = null) {
  if (!msg || typeof msg !== 'object') return false
  if (msg.status === 'pending') return true
  if (msg.requestId) return true
  if (currentAssistantId !== null && currentAssistantId !== undefined && msg.id === currentAssistantId) {
    return true
  }
  return false
}

export function computeRuntimeHighWaterTrim(messages, {
  maxMessages = 60,
  isBackground = false,
  isPinnedToBottom = true,
  currentAssistantId = null,
  croppedNoticeField = '_historyCroppedNotice',
  createCroppedNotice = null,
} = {}) {
  const list = Array.isArray(messages) ? messages : []
  const baseMax = Math.max(10, Math.floor(Number(maxMessages) || 60))
  const highWater = baseMax * 2
  const extremeWater = baseMax * 5
  const targetCount = Math.max(baseMax, Math.round(baseMax * 1.5))

  if (list.length <= highWater) {
    return { trimmed: false, droppedCount: 0, needsScrollCompensation: false, nextMessages: list }
  }
  if (!isBackground && !isPinnedToBottom && list.length <= extremeWater) {
    return { trimmed: false, droppedCount: 0, needsScrollCompensation: false, nextMessages: list }
  }

  const hasLeadingNotice = Boolean(list[0]?.[croppedNoticeField])
  const bodyStart = hasLeadingNotice ? 1 : 0
  const room = Math.max(1, targetCount - 1)
  const tailStart = Math.max(bodyStart, list.length - room)
  if (tailStart <= bodyStart) {
    return { trimmed: false, droppedCount: 0, needsScrollCompensation: false, nextMessages: list }
  }

  const preservedHead = []
  let droppedCount = 0
  for (let i = bodyStart; i < tailStart; i += 1) {
    const item = list[i]
    if (isProtectedRuntimeMessage(item, currentAssistantId)) {
      preservedHead.push(item)
    } else {
      droppedCount += 1
    }
  }

  if (droppedCount <= 0) {
    return { trimmed: false, droppedCount: 0, needsScrollCompensation: false, nextMessages: list }
  }

  let leadingNotice = hasLeadingNotice ? list[0] : null
  if (!leadingNotice && typeof createCroppedNotice === 'function') {
    const created = createCroppedNotice()
    if (created && typeof created === 'object') {
      leadingNotice = created[croppedNoticeField] ? created : { ...created, [croppedNoticeField]: true }
    }
  }

  const nextMessages = [
    ...(leadingNotice ? [leadingNotice] : []),
    ...preservedHead,
    ...list.slice(tailStart),
  ]

  return {
    trimmed: true,
    droppedCount,
    needsScrollCompensation: !isBackground && !isPinnedToBottom,
    nextMessages,
  }
}
