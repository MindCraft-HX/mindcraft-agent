import { isVisibleCodexUserMessage } from '../../codeX/utils/visibleUserMessages.mjs'
import { stripSystemContextTags } from '../../agentCommon/utils/helpers.js'

/**
 * CodeBuddy 历史水合的纯逻辑（不依赖组件，node 下可直接测；接线在 codeBuddy/index.vue）。
 *
 * 背景（上线前审查 P3-9）：扫描出来 / 编排物化的会话是懒加载的（切过去才 GET_SESSION）。
 * 懒加载结果回来之前，会话里可能已经先有了新消息——编排派发的指令气泡比 GET_SESSION
 * 的结果先到，或者用户手快先发了一条。运行中的会话以内存为准
 * （agentCommon/utils/historyHydrationAuthority），这时磁盘历史水合不进来；之后内存非空，
 * 又再也不会触发懒加载，旧历史在面板里就一直缺失（磁盘上明明还在）。
 *
 * 这里给的是「把更早的磁盘历史接到内存消息前面」的规则：只补前缀，不动内存里的任何消息。
 */

function normalizeUserText(message) {
  const contentText = Array.isArray(message?.content)
    ? message.content.map(block => typeof block?.text === 'string' ? block.text : '').join('')
    : ''
  const raw = contentText || (typeof message?.text === 'string' ? message.text : '')
  return stripSystemContextTags(raw).replace(/\r\n?/g, '\n').trim()
}

function collectUserTurns(messages) {
  const turns = []
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]
    // 面板明确知道这条没有被 CLI 接收；它仍留在内存里展示，但不参与磁盘对位
    if (message?._codebuddyNotAccepted || !isVisibleCodexUserMessage(message)) continue
    const text = normalizeUserText(message)
    turns.push({ index, text, comparable: Boolean(text) })
  }
  return turns
}

/** 内存用户轮次的连续后缀与磁盘尾部能匹配多长；附件-only 等无文本轮次不能据此猜测接点 */
function matchingSuffixLength(memoryTurns, diskTurns) {
  const max = Math.min(memoryTurns.length, diskTurns.length)
  for (let length = max; length > 0; length -= 1) {
    let matches = true
    for (let offset = 0; offset < length; offset += 1) {
      const memoryTurn = memoryTurns[memoryTurns.length - length + offset]
      const diskTurn = diskTurns[diskTurns.length - length + offset]
      if (!memoryTurn.comparable || !diskTurn.comparable || memoryTurn.text !== diskTurn.text) {
        matches = false
        break
      }
    }
    if (matches) return length
  }
  return 0
}

/**
 * 算出应该接到内存消息前面的那一段磁盘历史。
 *
 * 对位规则：归一化可见用户文本后，让内存用户轮次的连续后缀对齐磁盘尾部，只补磁盘锚点
 * 之前的内容，不替换内存消息。磁盘落后、内容不同或只有附件而无法比较时返回 disk_behind，
 * 调用方保持「未加载」，本轮结束后再试。
 * - 重复指令按最长连续后缀定位，不会一上来就误配到较早的同文轮次。
 * - 未接收气泡用 _codebuddyNotAccepted 排除；旧数据里没有标记的唯一文本前缀也可跳过。
 *   若未匹配前缀还出现在待接入磁盘里，则可能重复，保守返回 disk_behind。
 * - 内存里没有待对位的用户轮次（只有系统提示 / 全是已标记的未接收气泡）时，磁盘全是更早历史。
 *
 * @param {object[]} memoryMessages - 内存里现有的消息
 * @param {object[]} diskMessages - transcript 映射出来的消息（整个会话）
 * @returns {{ status: 'prepended'|'nothing_older'|'disk_behind', prepend: object[] }}
 *   prepend = 应接在内存消息前面的磁盘消息
 */
export function mergeOlderDiskHistory(memoryMessages, diskMessages) {
  const memory = Array.isArray(memoryMessages) ? memoryMessages : []
  const disk = Array.isArray(diskMessages) ? diskMessages : []
  const memoryTurns = collectUserTurns(memory)
  const diskTurns = collectUserTurns(disk)

  if (!memoryTurns.length) {
    return disk.length
      ? { status: 'prepended', prepend: disk.slice() }
      : { status: 'nothing_older', prepend: [] }
  }
  const matched = matchingSuffixLength(memoryTurns, diskTurns)
  if (!matched) return { status: 'disk_behind', prepend: [] }

  const olderDiskTurns = diskTurns.slice(0, diskTurns.length - matched)
  // 兼容没有未接收标记的旧内存：唯一文本的本地前缀可以跳过；若它也存在于待接入的
  // 磁盘前缀，跳过就会把同一轮接重，因此不能猜。附件-only 同理无法证明不重复。
  const unmatchedMemoryTurns = memoryTurns.slice(0, memoryTurns.length - matched)
  for (const memoryTurn of unmatchedMemoryTurns) {
    if (!memoryTurn.comparable) return { status: 'disk_behind', prepend: [] }
    if (olderDiskTurns.some(diskTurn => diskTurn.comparable && diskTurn.text === memoryTurn.text)) {
      return { status: 'disk_behind', prepend: [] }
    }
  }

  const anchor = diskTurns[diskTurns.length - matched].index
  const prepend = disk.slice(0, anchor)
  return prepend.length
    ? { status: 'prepended', prepend }
    : { status: 'nothing_older', prepend: [] }
}

/**
 * 界面展示的是不是会话尾部：transcript 被截断（只读了最近的一段），或磁盘消息多于界面
 * 保留的条数。是的话在顶部给一条「更早的对话没有显示」的提示。
 */
export function isCodebuddyHistoryCropped({ diskMessageCount = 0, shownCount = 0, truncated = false } = {}) {
  return Boolean(truncated) || diskMessageCount > shownCount
}

/** 「更早的对话没有显示」提示的专用标记：普通消息裁减不能把它当旧消息先删掉 */
export function isCodebuddyHistoryCroppedNotice(message) {
  return Boolean(message?._codebuddyHistoryCroppedNotice)
}

/**
 * 把消息裁到 limit 条。首条若是「更早的对话没有显示」提示则保留它，从其余消息头部裁；
 * 否则维持普通的尾部保留。返回新数组，不改调用方列表（独立验收 B3-2 / B3-3）。
 */
export function capCodebuddyHistoryMessages(messages, limit = Infinity) {
  const list = Array.isArray(messages) ? messages : []
  if (!Number.isFinite(limit) || list.length <= limit) return list.slice()
  const max = Math.max(0, Math.floor(limit))
  if (max === 0) return []
  const keepNotice = isCodebuddyHistoryCroppedNotice(list[0])
  const room = max - (keepNotice ? 1 : 0)
  return [
    ...(keepNotice ? [list[0]] : []),
    ...(room > 0 ? list.slice(keepNotice ? 1 : 0).slice(-room) : []),
  ]
}

/**
 * 懒加载期间扣住目标会话的消息流（接线在 codeBuddy/index.vue）。
 *
 * 懒加载进行中时，这个会话的 AGENT_MESSAGE / AGENT_DONE 先按到达顺序扣住，加载完成后回放：
 * 结果回来之前会话里只要先落了一条流消息且在运行，磁盘历史就水合不进来（内存优先）——
 * 编排派发时指令气泡恰恰比 GET_SESSION 的结果先到。AGENT_DONE 也必须扣：顺序一旦颠倒
 * （先 done、后回放 working 消息），会话会被重新标成「收尾中」且再也等不到 done。
 *
 * @param {(payload: object) => object|null} resolveChat - 按流消息里的 sessionId 找会话
 * @param {(payload: object) => void} applyMessage - 真正处理 AGENT_MESSAGE
 * @param {(payload: object) => void} applyDone - 真正处理 AGENT_DONE
 */
export function createHeldCodebuddyStream({ resolveChat, applyMessage, applyDone }) {
  const held = new Map() // chat.id → [{ kind, payload }]，按到达顺序

  function hold(kind, payload) {
    const chat = resolveChat(payload)
    if (!chat?._loadingMessages) return false
    const queue = held.get(chat.id)
    if (queue) queue.push({ kind, payload })
    else held.set(chat.id, [{ kind, payload }])
    return true
  }

  /**
   * chat 的这一轮加载结束了：按原顺序回放扣下的消息流。回放到一半 chat 又开始加载
   * （done 触发补做历史）的话，剩下的连同这期间新扣下的一起留给那一轮，不丢也不乱序。
   */
  function replay(chat) {
    if (!chat) return
    const queue = held.get(chat.id)
    if (!queue) return
    held.delete(chat.id)
    while (queue.length) {
      const { kind, payload } = queue.shift()
      if (kind === 'done') applyDone(payload)
      else applyMessage(payload)
      if (queue.length && chat._loadingMessages) {
        held.set(chat.id, [...queue, ...(held.get(chat.id) || [])])
        return
      }
    }
  }

  return {
    /** @returns {boolean} true = 已扣下（调用方不要再处理这条消息） */
    message: payload => hold('message', payload),
    done: payload => hold('done', payload),
    replay,
  }
}

/**
 * 内存里还没有消息时采用的列表：磁盘消息的最后 limit 条；是尾部的话顶部加一条提示
 * （提示也占一个名额）。
 */
export function composeCodebuddyHistoryTail({ disk, notice = null, limit = Infinity } = {}) {
  const diskMessages = Array.isArray(disk) ? disk : []
  // 组合入口统一补上专用标记：即使调用方只给了文本，后续 trim 也知道要保留它
  const leadingNotice = notice ? { ...notice, _codebuddyHistoryCroppedNotice: true } : null
  return capCodebuddyHistoryMessages(leadingNotice ? [leadingNotice, ...diskMessages] : diskMessages, limit)
}

/**
 * 内存里已有消息时采用的列表：顶部提示（是尾部的话）+ 放得下的最后一段更早历史 + 内存消息
 * 原样排在后面。更早的历史放不下就只留提示；内存本身已超上限时与普通裁减一样从最旧的消息
 * 让出名额，但顶部提示保留，总数始终不超过 limit。
 */
export function composeCodebuddyHistoryWithPrefix({ memory, older, notice = null, limit = Infinity } = {}) {
  const memoryMessages = Array.isArray(memory) ? memory : []
  const olderMessages = Array.isArray(older) ? older : []
  const leadingNotice = notice ? { ...notice, _codebuddyHistoryCroppedNotice: true } : null
  const room = Math.max(0, limit - memoryMessages.length - (leadingNotice ? 1 : 0))
  return capCodebuddyHistoryMessages([
    ...(leadingNotice ? [leadingNotice] : []),
    ...(room > 0 ? olderMessages.slice(-room) : []),
    ...memoryMessages,
  ], limit)
}
