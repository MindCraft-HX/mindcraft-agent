/**
 * TaskEvent——任务过程事件契约（交接 §5）：单主舞台"过程"视图的数据
 * 源。事件只追加（append-only），渲染层投影为时间线；任务终态由事件
 * 流推导（deriveTaskStatus），不单独存一份可漂移的状态字段。
 *
 * 红线相关：authorization 事件只记录"发生了一次授权/授权范围"，
 * 凭证本体（token/cookie）永远不进事件、不进渲染层。
 *
 * 纯逻辑（无 Vue/DOM/electron），node 下可直接测试。
 */

export const TASK_EVENT_SCHEMA_VERSION = 1

export const TASK_EVENT_KINDS = Object.freeze([
  'task-created',
  'user-input',
  'authorization',
  'tool-call',
  'tool-result',
  'assistant-message',
  'report-generated',
  'awaiting-confirmation',
  'confirmation-decision',
  'error',
  'task-done',
  'task-cancelled',
])

export const TASK_EVENT_LIMITS = Object.freeze({
  MAX_EVENTS: 500,
  MAX_TEXT_CHARS: 4000,
  MAX_DATA_KEYS: 16,
  MAX_DATA_CHARS: 512,
})

export const TASK_STATUSES = Object.freeze([
  'created',
  'running',
  'awaiting',
  'done',
  'failed',
  'cancelled',
])

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/

function boundedString(value, max) {
  return typeof value === 'string' && value.length > 0 && value.length <= max ? value : ''
}

function boundedId(value) {
  return typeof value === 'string' && ID_PATTERN.test(value) ? value : ''
}

/** 事件 data：白名单形状的扁平小对象（tool 名、授权范围、行数等摘要）。 */
function normalizeEventData(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const out = {}
  let count = 0
  for (const [key, value] of Object.entries(raw)) {
    if (count >= TASK_EVENT_LIMITS.MAX_DATA_KEYS) break
    if (!ID_PATTERN.test(key)) continue
    if (typeof value === 'boolean' || typeof value === 'number') {
      out[key] = value
      count += 1
    } else if (typeof value === 'string' && value.length <= TASK_EVENT_LIMITS.MAX_DATA_CHARS) {
      out[key] = value
      count += 1
    }
  }
  return Object.keys(out).length ? out : undefined
}

/**
 * 归一化单条 TaskEvent：{ id, taskId, workspaceKey, kind, at, text?, data? }。
 * 时间用 ISO 字符串（渲染层只显示不解析业务逻辑）；非法返回 null。
 */
export function normalizeTaskEvent(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  if (raw.schemaVersion !== undefined && raw.schemaVersion !== TASK_EVENT_SCHEMA_VERSION) return null
  const id = boundedId(raw.id)
  const taskId = boundedId(raw.taskId)
  const workspaceKey = boundedString(raw.workspaceKey, 128)
  const kind = TASK_EVENT_KINDS.includes(raw.kind) ? raw.kind : ''
  const at = typeof raw.at === 'string' && !Number.isNaN(Date.parse(raw.at)) ? raw.at : ''
  if (!id || !taskId || !workspaceKey || !kind || !at) return null
  const event = { id, taskId, workspaceKey, kind, at }
  const text = boundedString(raw.text, TASK_EVENT_LIMITS.MAX_TEXT_CHARS)
  if (text) event.text = text
  const data = normalizeEventData(raw.data)
  if (data) event.data = data
  return event
}

/**
 * 追加用户输入事件：给定已有事件列表生成下一条（id 由调用方的时间源
 * 驱动；此处只保证不重复、不越上限）。
 */
export function appendUserInputEvent(events, { taskId, workspaceKey, text, at, idBase = 'evt' }) {
  const list = Array.isArray(events) ? events : []
  // 空输入不产生事件（user-input 事件必有文本）。
  if (typeof text !== 'string' || !text.trim()) return list
  const used = new Set(list.map(evt => evt?.id).filter(Boolean))
  let seq = list.length + 1
  let id = `${idBase}-${seq}`
  while (used.has(id)) {
    seq += 1
    id = `${idBase}-${seq}`
  }
  const event = normalizeTaskEvent({
    id,
    taskId,
    workspaceKey,
    kind: 'user-input',
    at,
    text,
  })
  return event ? [...list, event].slice(-TASK_EVENT_LIMITS.MAX_EVENTS) : list
}

/**
 * 事件流 → 时间线投影（"过程"视图直接渲染的形状）：
 * 按时间升序稳定排序（同刻按插入序），返回 { events, counts }。
 */
export function projectTaskTimeline(events) {
  const list = (Array.isArray(events) ? events : [])
    .map(normalizeTaskEvent)
    .filter(Boolean)
    .slice(0, TASK_EVENT_LIMITS.MAX_EVENTS)
  const indexed = list.map((event, index) => ({ event, index }))
  indexed.sort((a, b) => {
    const atA = Date.parse(a.event.at)
    const atB = Date.parse(b.event.at)
    if (atA !== atB) return atA - atB
    return a.index - b.index
  })
  const counts = {}
  for (const kind of TASK_EVENT_KINDS) counts[kind] = 0
  for (const { event } of indexed) counts[event.kind] += 1
  return { events: indexed.map(entry => entry.event), counts }
}

/**
 * 事件流 → 任务状态（唯一事实源推导，顺序敏感，后到者覆盖）：
 * 空事件流返回哨兵 'none'（表示"尚无任务事件"，不在 TASK_STATUSES 内，
 * 渲染层据此显示空态而不是把它当非法状态）：
 * - 无事件/仅 created → 'created'
 * - awaiting-confirmation 后未决 → 'awaiting'（确认/拒绝后回到 running/done）
 * - task-done → 'done'；task-cancelled → 'cancelled'；error 且无终态 → 'failed'
 * - 其余 → 'running'
 */
export function deriveTaskStatus(events) {
  const timeline = projectTaskTimeline(events).events
  if (!timeline.length) return 'none'
  let status = 'created'
  for (const event of timeline) {
    switch (event.kind) {
      case 'user-input':
      case 'tool-call':
      case 'tool-result':
      case 'assistant-message':
      case 'report-generated':
        if (status !== 'awaiting') status = 'running'
        break
      case 'awaiting-confirmation':
        status = 'awaiting'
        break
      case 'confirmation-decision':
        // 确认/拒绝之后任务继续推进（等待后续事件或终态）。
        status = 'running'
        break
      case 'error':
        status = 'failed'
        break
      case 'task-done':
        status = 'done'
        break
      case 'task-cancelled':
        status = 'cancelled'
        break
      default:
        break
    }
  }
  return status
}
