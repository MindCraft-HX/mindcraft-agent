function emptySummary() {
  return {
    total: 0,
    pending: 0,
    inProgress: 0,
    completed: 0,
    skipped: 0,
    failed: 0,
    cancelled: 0,
  }
}

function emptyResult() {
  return {
    isValid: false,
    items: [],
    summary: emptySummary(),
    currentItem: null,
    singleAction: null,
    taskCreate: null,
  }
}

export function normalizeTodoItemStatus(status, completed) {
  const raw = String(status || '').trim().toLowerCase()
  if (raw === 'completed' || raw === 'done' || completed === true) return 'completed'
  if (raw === 'in_progress' || raw === 'running' || raw === 'active') return 'in_progress'
  if (raw === 'skipped') return 'skipped'
  if (raw === 'failed' || raw === 'error') return 'failed'
  if (raw === 'cancelled' || raw === 'canceled' || raw === 'deleted') return 'cancelled'
  return 'pending'
}

function unwrapPayloadObject(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  if (
    parsed.input
    && typeof parsed.input === 'object'
    && !Array.isArray(parsed.input)
    && !Array.isArray(parsed.todos)
    && !Array.isArray(parsed.steps)
    && !Array.isArray(parsed.plan)
    && !Array.isArray(parsed.entries)
  ) {
    return { ...parsed.input, ...parsed }
  }
  return parsed
}

export function parseTodoListPayload(raw) {
  if (!raw) return emptyResult()

  let parsed = raw
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw)
    } catch (_) {
      return emptyResult()
    }
  }
  const obj = unwrapPayloadObject(parsed)
  if (!obj) return emptyResult()

  // Claude/WB 用 todos/tasks[{content,status}]；Codex 用 todos/items/plan；AGY 用 steps[{title,status}] 或 ACP entries[{content,status}]。
  const source = Array.isArray(obj.todos)
    ? obj.todos
    : Array.isArray(obj.steps)
      ? obj.steps
      : Array.isArray(obj.entries)
        ? obj.entries
        : Array.isArray(obj.tasks)
          ? obj.tasks
          : Array.isArray(obj.items)
            ? obj.items
            : Array.isArray(obj.plan)
              ? obj.plan
              : []

  const items = source
    .map((item, index) => ({
      id: item?.id ?? item?.taskId ?? item?.task_id ?? `todo-${index}`,
      content: String(
        item?.content
        || item?.text
        || item?.title
        || item?.step
        || item?.description
        || item?.task
        || item?.subject
        || '',
      ).trim(),
      status: normalizeTodoItemStatus(item?.status, item?.completed),
    }))
    .filter(item => item.content)

  const summary = items.reduce((acc, item) => {
    acc.total += 1
    if (item.status === 'completed') acc.completed += 1
    else if (item.status === 'in_progress') acc.inProgress += 1
    else if (item.status === 'skipped') acc.skipped += 1
    else if (item.status === 'failed') acc.failed += 1
    else if (item.status === 'cancelled') acc.cancelled += 1
    else acc.pending += 1
    return acc
  }, emptySummary())

  let singleAction = null
  let taskCreate = null

  if (!items.length) {
    const rawTaskId = obj.taskId ?? obj.task_id ?? obj.toolUseResult?.taskId ?? obj.toolUseResult?.task_id
    const rawStatus = obj.status ?? obj.statusChange?.to ?? obj.toolUseResult?.statusChange?.to
    if (rawStatus && rawTaskId !== undefined && rawTaskId !== null) {
      singleAction = {
        id: String(rawTaskId),
        status: normalizeTodoItemStatus(rawStatus),
        rawStatus: String(rawStatus),
        description: String(obj.description || obj.subject || obj.activeForm || '').trim(),
      }
    } else if (obj.description || obj.subject || obj.activeForm || obj.task) {
      const label = String(obj.activeForm || obj.subject || obj.description || obj.task || '').trim()
      if (label) {
        taskCreate = {
          status: normalizeTodoItemStatus(obj.status),
          label,
        }
      }
    }
  }

  return {
    isValid: items.length > 0 || Boolean(singleAction) || Boolean(taskCreate),
    items,
    summary,
    currentItem: items.find(item => item.status === 'in_progress') || null,
    singleAction,
    taskCreate,
  }
}

function truncateInlineText(text, maxLen = 68) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim()
  if (!clean) return ''
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean
}

function fallbackTranslate(key, params = {}) {
  if (key === 'agent.completedFraction') return `${params.completed}/${params.total} 已完成`
  if (key === 'agent.failedN') return `失败 ${params.n}`
  if (key === 'agent.skippedN') return `已跳过 ${params.n}`
  if (key === 'agent.taskStatus') return `任务 #${params.id} ${params.status}`
  if (key === 'agent.completed') return '已完成'
  if (key === 'agent.inProgress') return '进行中'
  if (key === 'agent.skipped') return '已跳过'
  if (key === 'agent.failed') return '失败'
  if (key === 'agent.cancelled') return '已取消'
  if (key === 'agent.deleted') return '已删除'
  if (key === 'agent.pending') return '待处理'
  return ''
}

function resolveStatusWord(status, tr) {
  const s = String(status || 'pending').toLowerCase()
  if (s === 'completed' || s === 'done') return tr('agent.completed')
  if (s === 'in_progress' || s === 'running') return tr('agent.inProgress')
  if (s === 'skipped') return tr('agent.skipped')
  if (s === 'failed' || s === 'error') return tr('agent.failed')
  if (s === 'deleted') return tr('agent.deleted')
  if (s === 'cancelled' || s === 'canceled') return tr('agent.cancelled')
  return tr('agent.pending')
}

/**
 * Generates a compact 1-line inline trail summary for collapsed task/plan tool cards
 * in the message stream (eliminates multi-card snapshot bloat once sticky TaskPanel is active).
 */
export function formatTaskToolInlineSummary(msg, t = null) {
  if (!msg || typeof msg !== 'object') return ''
  const tr = typeof t === 'function' ? t : fallbackTranslate
  const toolName = String(msg.toolName || '').trim().toLowerCase()

  if (toolName === 'taskdelete' || toolName === 'task_delete') {
    let obj = null
    try { obj = typeof msg.text === 'string' ? JSON.parse(msg.text) : null } catch (_) {}
    const id = obj?.taskId ?? obj?.task_id ?? obj?.id
    if (id !== undefined && id !== null) {
      return tr('agent.taskStatus', { id, status: tr('agent.deleted') })
    }
  }

  const rawText = msg.text || (Array.isArray(msg.todoItems) ? JSON.stringify({ todos: msg.todoItems }) : '')
  if (!rawText) return ''

  let rawObj = null
  if (typeof rawText === 'string') {
    try { rawObj = JSON.parse(rawText) } catch (_) { return '' }
  }
  const obj = unwrapPayloadObject(rawObj)
  if (!obj) return ''

  const explanation = typeof obj.explanation === 'string' ? truncateInlineText(obj.explanation, 56) : ''
  const parsed = parseTodoListPayload(obj)

  if (parsed.items.length > 0) {
    const parts = [
      tr('agent.completedFraction', {
        completed: parsed.summary.completed,
        total: parsed.summary.total,
      }),
    ]
    if (parsed.summary.failed > 0) {
      parts.push(tr('agent.failedN', { n: parsed.summary.failed }))
    }
    if (parsed.summary.skipped > 0) {
      parts.push(tr('agent.skippedN', { n: parsed.summary.skipped }))
    }
    const focus = parsed.currentItem?.content
      || explanation
      || parsed.items.find(item => item.status === 'failed')?.content
      || parsed.items.find(item => item.status === 'pending')?.content
      || ''
    if (focus) {
      parts.push(truncateInlineText(focus, 56))
    }
    return parts.filter(Boolean).join(' · ')
  }

  if (explanation) {
    return explanation
  }

  if (parsed.singleAction) {
    const statusText = resolveStatusWord(parsed.singleAction.rawStatus || parsed.singleAction.status, tr)
    const base = tr('agent.taskStatus', { id: parsed.singleAction.id, status: statusText })
    return parsed.singleAction.description
      ? `${base} · ${truncateInlineText(parsed.singleAction.description, 48)}`
      : base
  }

  if (parsed.taskCreate) {
    return truncateInlineText(parsed.taskCreate.label, 64)
  }

  return ''
}
