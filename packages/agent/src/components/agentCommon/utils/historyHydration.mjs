import { isVisibleUserMessage } from './visibleUserMessages.mjs'
import { stripSystemContextTags } from './helpers.js'

function normalizeUserText(message) {
  const contentText = Array.isArray(message?.content)
    ? message.content.map(block => typeof block?.text === 'string' ? block.text : '').join('')
    : ''
  const raw = contentText || (typeof message?.text === 'string' ? message.text : '')
  return stripSystemContextTags(raw).replace(/\r\n?/g, '\n').trim()
}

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
 * Parameterize the lazy-history alignment helpers for a provider's UI markers.
 * Disk history only supplies an older prefix; in-memory messages stay authoritative.
 */
export function createHistoryHydration({
  notAcceptedField = '_notAccepted',
  croppedNoticeField = '_historyCroppedNotice',
} = {}) {
  function collectUserTurns(messages) {
    const turns = []
    for (let index = 0; index < messages.length; index += 1) {
      const message = messages[index]
      if (message?.[notAcceptedField] || !isVisibleUserMessage(message)) continue
      const text = normalizeUserText(message)
      turns.push({ index, text, comparable: Boolean(text) })
    }
    return turns
  }

  function mergeOlderDiskHistory(memoryMessages, diskMessages) {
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

  function isHistoryCropped({ diskMessageCount = 0, shownCount = 0, truncated = false } = {}) {
    return Boolean(truncated) || diskMessageCount > shownCount
  }

  function isHistoryCroppedNotice(message) {
    return Boolean(message?.[croppedNoticeField])
  }

  function capHistoryMessages(messages, limit = Infinity) {
    const list = Array.isArray(messages) ? messages : []
    if (!Number.isFinite(limit) || list.length <= limit) return list.slice()
    const max = Math.max(0, Math.floor(limit))
    if (max === 0) return []
    const keepNotice = isHistoryCroppedNotice(list[0])
    const room = max - (keepNotice ? 1 : 0)
    return [
      ...(keepNotice ? [list[0]] : []),
      ...(room > 0 ? list.slice(keepNotice ? 1 : 0).slice(-room) : []),
    ]
  }

  function createHeldStream({ resolveChat, applyMessage, applyDone }) {
    const held = new Map()

    function hold(kind, payload) {
      const chat = resolveChat(payload)
      if (!chat?._loadingMessages) return false
      const queue = held.get(chat.id)
      if (queue) queue.push({ kind, payload })
      else held.set(chat.id, [{ kind, payload }])
      return true
    }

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
      message: payload => hold('message', payload),
      done: payload => hold('done', payload),
      replay,
    }
  }

  function composeHistoryTail({ disk, notice = null, limit = Infinity } = {}) {
    const diskMessages = Array.isArray(disk) ? disk : []
    const leadingNotice = notice ? { ...notice, [croppedNoticeField]: true } : null
    return capHistoryMessages(leadingNotice ? [leadingNotice, ...diskMessages] : diskMessages, limit)
  }

  function composeHistoryWithPrefix({ memory, older, notice = null, limit = Infinity } = {}) {
    const memoryMessages = Array.isArray(memory) ? memory : []
    const olderMessages = Array.isArray(older) ? older : []
    const leadingNotice = notice ? { ...notice, [croppedNoticeField]: true } : null
    const room = Math.max(0, limit - memoryMessages.length - (leadingNotice ? 1 : 0))
    return capHistoryMessages([
      ...(leadingNotice ? [leadingNotice] : []),
      ...(room > 0 ? olderMessages.slice(-room) : []),
      ...memoryMessages,
    ], limit)
  }

  return {
    mergeOlderDiskHistory,
    isHistoryCropped,
    isHistoryCroppedNotice,
    capHistoryMessages,
    createHeldStream,
    composeHistoryTail,
    composeHistoryWithPrefix,
  }
}
