function nowTs(now) {
  return Number.isFinite(now) ? Number(now) : Date.now()
}

const TASK_STATE_MARK = '__mindcraftTaskStateNormalized'
const TASK_STATE_CURSOR_MARK = '__mindcraftTaskStateCursor'
const TASK_STATE_LIVE_MARK = '__mindcraftTaskStateLive'
const TASK_STATE_VERSION = 2
const SUPPORTED_VERSIONS = new Set([2, 3])

const DEV = Boolean(import.meta?.env?.DEV ?? (globalThis.process?.env && globalThis.process.env.NODE_ENV !== 'production'))

function defineHidden(target, key, value) {
  if (!target || typeof target !== 'object') return value
  try {
    Object.defineProperty(target, key, {
      value,
      configurable: true,
      enumerable: false,
      writable: true,
    })
  } catch (_) {
    target[key] = value
  }
  return value
}

function markTaskState(state) {
  if (!state || typeof state !== 'object') return state
  defineHidden(state, TASK_STATE_MARK, true)
  if (!state[TASK_STATE_CURSOR_MARK]) {
    defineHidden(state, TASK_STATE_CURSOR_MARK, { len: -1, tailSig: '' })
  }
  if (typeof state[TASK_STATE_LIVE_MARK] !== 'boolean') {
    defineHidden(state, TASK_STATE_LIVE_MARK, false)
  }
  return state
}

function markLiveUpdated(state) {
  if (!state || typeof state !== 'object') return
  defineHidden(state, TASK_STATE_LIVE_MARK, true)
}

export function normalizeTaskStatus(status, fallback = 'pending', completedFlag = undefined) {
  if (completedFlag === true) return 'completed'
  const value = String(status || fallback || 'pending').trim().toLowerCase()
  if (value === 'completed' || value === 'done') return 'completed'
  if (value === 'in_progress' || value === 'running' || value === 'active') return 'in_progress'
  if (value === 'skipped') return 'skipped'
  if (value === 'failed' || value === 'error') return 'failed'
  if (value === 'cancelled' || value === 'canceled') return 'cancelled'
  if (value === 'deleted' || value === 'removed' || value === 'stopped' || value === 'killed') return 'deleted'
  return 'pending'
}

function normalizeRuntimeStepStatus(status, fallback = 'pending') {
  const value = String(status || fallback || 'pending').trim().toLowerCase()
  if (value === 'completed' || value === 'done') return 'completed'
  if (value === 'in_progress' || value === 'running' || value === 'active') return 'in_progress'
  if (value === 'skipped') return 'skipped'
  if (value === 'failed' || value === 'error') return 'failed'
  if (
    value === 'cancelled'
    || value === 'canceled'
    || value === 'deleted'
    || value === 'removed'
    || value === 'stopped'
    || value === 'killed'
  ) {
    return 'deleted'
  }
  return 'pending'
}

export function isTerminalTaskStatus(status) {
  const s = String(status || '').toLowerCase()
  return s === 'completed' || s === 'skipped' || s === 'failed' || s === 'cancelled' || s === 'deleted'
}

function pickItemText(raw = {}) {
  const candidates = [
    raw.description,
    raw.content,
    raw.title,
    raw.step,
    raw.text,
    raw.task,
    raw.subject,
  ]
  for (const val of candidates) {
    if (typeof val === 'string' && val.trim()) return val.trim()
  }
  return typeof raw.description === 'string' ? raw.description : ''
}

function normalizeTodoItem(raw = {}, order = 0, { allowPositionalId = false } = {}) {
  const description = pickItemText(raw)
  let id = String(raw.id ?? raw.taskId ?? raw.task_id ?? '').trim()
  if (!id && allowPositionalId && description) {
    id = `step-${order || 1}`
  }
  if (!id) return null
  const item = {
    id,
    description,
    status: normalizeTaskStatus(raw.status, 'pending', raw.completed),
    order: Number.isFinite(raw.order) ? Number(raw.order) : order,
    createdAt: Number.isFinite(raw.createdAt) ? Number(raw.createdAt) : 0,
    updatedAt: Number.isFinite(raw.updatedAt) ? Number(raw.updatedAt) : 0,
  }
  if (typeof raw.priority === 'string' && raw.priority.trim()) {
    item.priority = raw.priority.trim()
  }
  return item
}

function normalizeRuntimeStep(raw = {}, order = 0) {
  const id = String(raw.id || raw.taskId || raw.task_id || '')
  if (!id) return null
  return {
    id,
    description: raw.description || '',
    status: normalizeRuntimeStepStatus(raw.status, 'pending'),
    toolUseId: raw.toolUseId || '',
    order: Number.isFinite(raw.order) ? Number(raw.order) : order,
    createdAt: Number.isFinite(raw.createdAt) ? Number(raw.createdAt) : 0,
    updatedAt: Number.isFinite(raw.updatedAt) ? Number(raw.updatedAt) : 0,
  }
}

function cloneTodoItems(list = [], options = {}) {
  const next = []
  for (const item of Array.isArray(list) ? list : []) {
    const normalized = normalizeTodoItem(item, next.length + 1, options)
    if (!normalized) continue
    next.push(normalized)
  }
  return next
}

function cloneRuntimeSteps(list = []) {
  const next = []
  for (const item of Array.isArray(list) ? list : []) {
    const normalized = normalizeRuntimeStep(item, next.length + 1)
    if (!normalized) continue
    next.push(normalized)
  }
  return next
}

export function createEmptyTaskState() {
  return markTaskState({
    version: TASK_STATE_VERSION,
    batchId: null,
    phase: 'idle',
    visible: false,
    dismissed: false,
    dismissedKey: '',
    collapsed: false,
    archivedOnNewTurn: false,
    explanation: '',
    sourceMessageId: null,
    sourceToolUseId: '',
    updatedAt: 0,
    todos: [],
    runtimeSteps: [],
  })
}

function createBatchId(now) {
  return `batch-${nowTs(now)}-${Math.random().toString(36).slice(2, 8)}`
}

function setStateUpdated(state, now) {
  state.updatedAt = nowTs(now)
}

function hasDisplayableTaskContent(state) {
  return Boolean(
    (state.todos && state.todos.some(item => String(item?.description || '').trim()))
    || (state.runtimeSteps && state.runtimeSteps.some(item => String(item?.description || '').trim()))
    || String(state.explanation || '').trim(),
  )
}

export function computeTaskSnapshotKey(state) {
  if (!state) return ''
  const todoPart = (state.todos || []).map(item => `${item.id}:${item.status}:${item.description}`).join('|')
  const runtimePart = (state.runtimeSteps || []).map(item => `${item.id}:${item.status}`).join('|')
  const expPart = String(state.explanation || '').trim()
  const msgPart = state.sourceMessageId == null ? '' : String(state.sourceMessageId)
  return `${msgPart}#${expPart}#${todoPart}#${runtimePart}`
}

function allRuntimeStepsFinished(state) {
  if (!state.runtimeSteps.length) return false
  return state.runtimeSteps.every(step => isTerminalTaskStatus(step?.status))
}

function syncPhase(state) {
  const hasRuntime = state.runtimeSteps.length > 0
  const hasTodos = state.todos.length > 0
  if (hasRuntime) {
    if (!allRuntimeStepsFinished(state)) {
      state.phase = 'running'
      return state.phase
    }
    if (!hasTodos) {
      state.phase = 'done'
      return state.phase
    }
  }
  if (hasTodos) {
    const allTodosFinished = state.todos.every(todo => isTerminalTaskStatus(todo?.status))
    state.phase = allTodosFinished ? 'done' : 'running'
    return state.phase
  }
  if (String(state.explanation || '').trim()) {
    state.phase = 'running'
    return state.phase
  }
  state.phase = 'idle'
  return state.phase
}

function buildNormalizedTaskState(incoming) {
  if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) {
    return createEmptyTaskState()
  }
  if (incoming[TASK_STATE_MARK] && incoming.version === TASK_STATE_VERSION) {
    return incoming
  }
  if (!SUPPORTED_VERSIONS.has(Number(incoming.version))) {
    return createEmptyTaskState()
  }

  const state = createEmptyTaskState()
  state.batchId = incoming.batchId || null
  state.phase = typeof incoming.phase === 'string' ? incoming.phase : 'idle'
  state.visible = Boolean(incoming.visible)
  state.dismissed = Boolean(incoming.dismissed)
  state.dismissedKey = typeof incoming.dismissedKey === 'string' ? incoming.dismissedKey : ''
  state.collapsed = Boolean(incoming.collapsed)
  state.archivedOnNewTurn = Boolean(incoming.archivedOnNewTurn)
  state.explanation = typeof incoming.explanation === 'string' ? incoming.explanation.trim() : ''
  state.sourceMessageId = incoming.sourceMessageId ?? null
  state.sourceToolUseId = typeof incoming.sourceToolUseId === 'string' ? incoming.sourceToolUseId : ''
  state.updatedAt = Number.isFinite(incoming.updatedAt) ? Number(incoming.updatedAt) : 0
  const rawTodos = Array.isArray(incoming.todos)
    ? incoming.todos
    : (Array.isArray(incoming.items) ? incoming.items : [])
  const rawRuntimeSteps = Array.isArray(incoming.runtimeSteps)
    ? incoming.runtimeSteps
    : (Array.isArray(incoming.executionItems) ? incoming.executionItems : [])
  state.todos = cloneTodoItems(rawTodos, { allowPositionalId: true })
  repairOrphanTaskUpdates(state)
  state.runtimeSteps = cloneRuntimeSteps(rawRuntimeSteps)
  syncPhase(state)
  return markTaskState(state)
}

export function readTaskState(tab) {
  return buildNormalizedTaskState(tab?.taskState)
}

export function ensureTaskState(tab) {
  const state = buildNormalizedTaskState(tab?.taskState)
  if (tab && tab.taskState !== state) tab.taskState = state
  return state
}

export function beginTaskBatch(tab, { reason = 'user_turn', now } = {}) {
  const state = ensureTaskState(tab)
  const ts = nowTs(now)
  state.batchId = createBatchId(ts)
  state.visible = true
  state.dismissed = false
  state.dismissedKey = ''
  state.archivedOnNewTurn = false
  state.explanation = ''
  state.sourceMessageId = null
  state.sourceToolUseId = ''
  if (reason === 'user_turn') {
    state.collapsed = false
  }
  state.todos = []
  state.runtimeSteps = []
  syncPhase(state)
  setStateUpdated(state, ts)
  return { openedBatch: true, shouldPersistImmediately: true, reason }
}

export function clearTaskStateForNewTurn(tab, { now } = {}) {
  const state = ensureTaskState(tab)
  state.batchId = createBatchId(now)
  state.runtimeSteps = []
  state.visible = state.todos.length > 0 || Boolean(state.explanation)
  state.dismissed = false
  state.dismissedKey = ''
  state.archivedOnNewTurn = false
  state.collapsed = false
  syncPhase(state)
  setStateUpdated(state, now)
  return state
}

/**
 * Smart multi-turn boundary handler:
 * - Always clears single-turn runtimeSteps.
 * - If previous checklist finished (phase === 'done') or was explanation-only, archives & hides it
 *   so an unrelated follow-up question starts with a clean top dock; any new task tool in the new
 *   turn wakes a clean batch automatically.
 * - If previous checklist still has unfinished items (pending / in_progress), preserves them across
 *   the turn boundary so incremental TaskUpdate or snapshot updates can continue seamlessly.
 */
export function prepareTaskStateForUserTurn(tab, { now, markLive = true } = {}) {
  const state = ensureTaskState(tab)
  const ts = nowTs(now)
  if (markLive) markLiveUpdated(state)
  state.runtimeSteps = []

  const hasTodos = state.todos.length > 0
  const allTodosDone = hasTodos && state.todos.every(todo => isTerminalTaskStatus(todo?.status))

  if (!hasTodos && !state.explanation) {
    state.batchId = createBatchId(ts)
    state.visible = false
    state.dismissed = false
    state.dismissedKey = ''
    state.archivedOnNewTurn = false
    syncPhase(state)
    setStateUpdated(state, ts)
    return { archived: false, preservedUnfinished: false, state }
  }

  if (allTodosDone || (!hasTodos && Boolean(state.explanation))) {
    state.archivedOnNewTurn = true
    state.visible = false
    state.dismissed = false
    state.dismissedKey = ''
    syncPhase(state)
    setStateUpdated(state, ts)
    return { archived: true, preservedUnfinished: false, state }
  }

  // Unfinished items exist: keep them visible for cross-turn continuation
  state.archivedOnNewTurn = false
  state.visible = !state.dismissed
  syncPhase(state)
  setStateUpdated(state, ts)
  return { archived: false, preservedUnfinished: true, state }
}

function upsertRuntimeStep(state, { taskId, description = '', toolUseId = '', status, now } = {}) {
  const id = String(taskId || '')
  if (!id) return { created: false, item: null }
  const ts = nowTs(now)
  let item = state.runtimeSteps.find(step => step.id === id) || null
  let created = false

  if (!item) {
    created = true
    item = normalizeRuntimeStep({
      id,
      description,
      toolUseId,
      status,
      order: state.runtimeSteps.length + 1,
      createdAt: ts,
      updatedAt: ts,
    }, state.runtimeSteps.length + 1)
    state.runtimeSteps.push(item)
  }

  item.description = description || item.description || ''
  item.toolUseId = toolUseId || item.toolUseId || ''
  item.status = normalizeRuntimeStepStatus(status, item.status || 'in_progress')
  item.updatedAt = ts
  item.order = state.runtimeSteps.findIndex(step => step.id === id) + 1
  return { created, item }
}

export function registerTaskStarted(tab, { taskId, description = '', toolUseId = '', now } = {}) {
  const state = ensureTaskState(tab)
  markLiveUpdated(state)
  if (state.archivedOnNewTurn) {
    state.todos = []
    state.explanation = ''
    state.archivedOnNewTurn = false
  }
  const meta = upsertRuntimeStep(state, {
    taskId,
    description,
    toolUseId,
    status: 'in_progress',
    now,
  })
  state.visible = true
  state.dismissed = false
  state.dismissedKey = ''
  syncPhase(state)
  setStateUpdated(state, now)
  return {
    created: meta.created,
    adoptedPendingTaskId: '',
    shouldPersistImmediately: meta.created,
  }
}

export function registerTaskUpdated(tab, { taskId, patch = {}, now } = {}) {
  const state = ensureTaskState(tab)
  markLiveUpdated(state)
  const prevPhase = state.phase
  const meta = upsertRuntimeStep(state, {
    taskId,
    description: patch.description || '',
    toolUseId: patch.toolUseId || '',
    status: patch.status,
    now,
  })
  state.visible = true
  state.dismissed = false
  state.dismissedKey = ''
  syncPhase(state)
  setStateUpdated(state, now)
  return {
    created: meta.created,
    becameDone: prevPhase !== 'done' && state.phase === 'done',
    shouldPersistImmediately: meta.created || (prevPhase !== 'done' && state.phase === 'done'),
  }
}

export function dismissTaskBar(tab, now) {
  const state = ensureTaskState(tab)
  state.dismissed = true
  state.dismissedKey = computeTaskSnapshotKey(state)
  state.visible = false
  setStateUpdated(state, now)
  return state
}

export function toggleTaskBarCollapsed(tab, collapsed, now) {
  const state = ensureTaskState(tab)
  state.collapsed = collapsed === undefined ? !state.collapsed : Boolean(collapsed)
  setStateUpdated(state, now)
  return state.collapsed
}

export function summarizePlanItems(items = []) {
  const summary = {
    total: 0,
    completed: 0,
    inProgress: 0,
    pending: 0,
    skipped: 0,
    failed: 0,
    cancelled: 0,
  }
  for (const item of Array.isArray(items) ? items : []) {
    summary.total += 1
    const s = normalizeTaskStatus(item?.status, 'pending')
    if (s === 'completed') summary.completed += 1
    else if (s === 'in_progress') summary.inProgress += 1
    else if (s === 'skipped') summary.skipped += 1
    else if (s === 'failed') summary.failed += 1
    else if (s === 'cancelled' || s === 'deleted') summary.cancelled += 1
    else summary.pending += 1
  }
  return summary
}

export function getTaskViewModel(tab) {
  const state = readTaskState(tab)
  const planItems = cloneTodoItems(state.todos, { allowPositionalId: true })
    .filter(item => String(item.description || '').trim())
  const executionItems = cloneRuntimeSteps(state.runtimeSteps)
    .filter(item => String(item.description || '').trim())
  const summary = summarizePlanItems(planItems)
  const currentItem = planItems.find(item => item.status === 'in_progress') || null
  return {
    planItems,
    executionItems,
    explanation: state.explanation || '',
    sourceMessageId: state.sourceMessageId ?? null,
    sourceToolUseId: state.sourceToolUseId || '',
    summary,
    currentItem,
  }
}

export function getTaskItems(tab) {
  const viewModel = getTaskViewModel(tab)
  return [...viewModel.planItems, ...viewModel.executionItems]
}

export function getTaskDebugSnapshot(tab) {
  const state = readTaskState(tab)
  return {
    phase: state.phase,
    visible: Boolean(state.visible),
    dismissed: Boolean(state.dismissed),
    collapsed: Boolean(state.collapsed),
    todos: state.todos.map(item => ({
      id: item.id,
      description: item.description || '',
      status: item.status || 'pending',
    })),
    runtimeSteps: state.runtimeSteps.map(item => ({
      id: item.id,
      toolUseId: item.toolUseId || '',
      description: item.description || '',
      status: item.status || 'pending',
    })),
  }
}

export function normalizeTaskToolName(name) {
  const n = String(name || '').trim().toLowerCase()
  if (n === 'todowrite' || n === 'todo_write') return 'todowrite'
  if (n === 'tasklist' || n === 'task_list') return 'tasklist'
  if (n === 'taskcreate' || n === 'task_create') return 'taskcreate'
  if (n === 'taskupdate' || n === 'task_update') return 'taskupdate'
  if (n === 'taskdelete' || n === 'task_delete') return 'taskdelete'
  if (n === 'update_steps') return 'update_steps'
  if (n === 'acp_plan') return 'acp_plan'
  if (n === 'update_plan') return 'update_plan'
  if (n === 'todo_list') return 'todo_list'
  return ''
}

export function isTaskToolName(name) {
  return Boolean(normalizeTaskToolName(name))
}

/**
 * True only for task/checklist progress tools whose inline cards should default
 * to a compact 1-line summary when the sticky TaskPanel is active.
 * Explicitly excludes Claude's EnterPlanMode / ExitPlanMode review cards.
 */
export function isInlineCollapsibleTaskTool(name) {
  return Boolean(normalizeTaskToolName(name))
}

const CREATED_TASK_ID_RE = /\bTask\s+#([A-Za-z0-9_-]+)\s+created\b/i

function parseToolPayload(content) {
  if (content && typeof content === 'object' && !Array.isArray(content)) {
    if (content.tool_use_result && typeof content.tool_use_result === 'object') {
      return content.tool_use_result
    }
    if (content.toolUseResult && typeof content.toolUseResult === 'object') {
      return {
        ...content,
        ...content.toolUseResult,
      }
    }
    return content
  }

  if (Array.isArray(content)) {
    const joined = content
      .filter(block => block?.type === 'text' && typeof block.text === 'string')
      .map(block => block.text)
      .join('\n')
    return parseToolPayload(joined)
  }

  if (typeof content === 'string') {
    const raw = content.trim()
    if (!raw) return {}
    try {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object') {
        if (parsed.input && typeof parsed.input === 'object' && !Array.isArray(parsed.input)) {
          return { ...parsed.input, ...parsed }
        }
        return parsed
      }
      return {}
    } catch (_) {
      const match = CREATED_TASK_ID_RE.exec(raw)
      if (match) return { taskId: match[1] }
      return {}
    }
  }

  return {}
}

function extractTaskArray(payload) {
  if (!payload || typeof payload !== 'object') return null
  const candidates = [
    payload.tasks,
    payload.todos,
    payload.steps,
    payload.plan,
    payload.entries,
    payload.items,
    payload.toolUseResult?.tasks,
    payload.toolUseResult?.todos,
    payload.toolUseResult?.steps,
    payload.toolUseResult?.plan,
    payload.toolUseResult?.entries,
    payload.toolUseResult?.items,
  ]
  for (const list of candidates) {
    if (Array.isArray(list)) return list
  }
  return null
}

function pickTaskId(payload = {}, fallbackId = '') {
  const id = payload?.taskId
    ?? payload?.task_id
    ?? payload?.id
    ?? payload?.task?.id
    ?? payload?.toolUseResult?.taskId
    ?? payload?.toolUseResult?.task_id
    ?? payload?.toolUseResult?.task?.id
    ?? fallbackId
  return id === undefined || id === null ? '' : String(id)
}

function pickTaskDescription(payload = {}, fallback = '') {
  if (typeof payload?.description === 'string' && payload.description.trim()) return payload.description
  if (typeof payload?.task?.subject === 'string' && payload.task.subject.trim()) return payload.task.subject
  if (typeof payload?.task?.description === 'string' && payload.task.description.trim()) return payload.task.description
  if (typeof payload?.subject === 'string' && payload.subject.trim()) return payload.subject
  if (typeof payload?.activeForm === 'string' && payload.activeForm.trim()) return payload.activeForm
  if (typeof payload?.title === 'string' && payload.title.trim()) return payload.title
  if (typeof payload?.step === 'string' && payload.step.trim()) return payload.step
  if (typeof payload?.task === 'string' && payload.task.trim()) return payload.task
  if (typeof payload?.toolUseResult?.task?.subject === 'string' && payload.toolUseResult.task.subject.trim()) return payload.toolUseResult.task.subject
  if (typeof payload?.toolUseResult?.task?.description === 'string' && payload.toolUseResult.task.description.trim()) return payload.toolUseResult.task.description
  if (typeof payload?.content === 'string' && payload.content.trim()) return payload.content
  return fallback || ''
}

function hasSemanticTaskDescription(payload = {}) {
  return Boolean(
    (typeof payload?.description === 'string' && payload.description.trim())
      || (typeof payload?.task?.subject === 'string' && payload.task.subject.trim())
      || (typeof payload?.task?.description === 'string' && payload.task.description.trim())
      || (typeof payload?.subject === 'string' && payload.subject.trim())
      || (typeof payload?.activeForm === 'string' && payload.activeForm.trim())
      || (typeof payload?.title === 'string' && payload.title.trim())
      || (typeof payload?.step === 'string' && payload.step.trim())
      || (typeof payload?.task === 'string' && payload.task.trim())
      || (typeof payload?.toolUseResult?.task?.subject === 'string' && payload.toolUseResult.task.subject.trim())
      || (typeof payload?.toolUseResult?.task?.description === 'string' && payload.toolUseResult.task.description.trim()),
  )
}

function pickTaskStatus(payload = {}, fallback = 'pending') {
  const status = payload?.status
    ?? payload?.statusChange?.to
    ?? payload?.status_change?.to
    ?? payload?.toolUseResult?.status
    ?? payload?.toolUseResult?.statusChange?.to
    ?? payload?.toolUseResult?.status_change?.to
    ?? fallback
  return normalizeTaskStatus(status, fallback, payload?.completed)
}

function getTodoOrderIndex(todo, fallbackIndex) {
  const order = Number(todo?.order)
  return Number.isFinite(order) && order > 0 ? order - 1 : fallbackIndex
}

function findPendingTodoByNumericOrder(state, taskId) {
  const numericTaskId = Number(taskId)
  if (!Number.isInteger(numericTaskId) || numericTaskId <= 0) return null

  const targetIndex = numericTaskId - 1
  return state.todos.find((todo, index) => {
    if (!String(todo?.id || '').startsWith('__pending__:')) return false
    if (!String(todo?.description || '').trim()) return false
    return getTodoOrderIndex(todo, index) === targetIndex
  }) || null
}

function repairOrphanTaskUpdates(state) {
  if (!state?.todos?.length) return false

  let changed = false
  const removeIndexes = new Set()

  state.todos.forEach((todo, index) => {
    const id = String(todo?.id || '')
    const hasDescription = String(todo?.description || '').trim()
    if (!id || hasDescription || id.startsWith('__pending__:')) return

    let target = null
    const pendingTodos = state.todos.filter(candidate => (
      String(candidate?.id || '').startsWith('__pending__:')
      && String(candidate?.description || '').trim()
    ))

    if (pendingTodos.length === 1) {
      target = pendingTodos[0]
    } else {
      target = findPendingTodoByNumericOrder(state, id)
    }

    if (!target) return

    target.id = id
    target.status = normalizeTaskStatus(todo.status, target.status || 'pending')
    target.updatedAt = Math.max(Number(target.updatedAt) || 0, Number(todo.updatedAt) || 0)
    removeIndexes.add(index)
    changed = true
  })

  if (!changed) return false

  state.todos = state.todos
    .filter((_, index) => !removeIndexes.has(index))
    .map((todo, index) => ({ ...todo, order: index + 1 }))
  return true
}

function wakeArchivedBatchForNewTool(state, ts, { clearArchivedTodos = false } = {}) {
  if (!state.archivedOnNewTurn) return
  state.archivedOnNewTurn = false
  state.batchId = createBatchId(ts)
  if (clearArchivedTodos) {
    state.todos = []
    state.explanation = ''
  }
}

function replaceSnapshotTodos(state, rawTasks, payload, now, { sourceMessageId = null, toolUseId = '' } = {}) {
  const ts = nowTs(now)
  const hasArray = Array.isArray(rawTasks)
  const nextExplanation = typeof payload?.explanation === 'string' ? payload.explanation.trim() : ''

  if (!hasArray && !nextExplanation) return false

  wakeArchivedBatchForNewTool(state, ts, { clearArchivedTodos: false })

  const nextTodos = []
  if (hasArray) {
    for (const rawTask of rawTasks) {
      const normalized = normalizeTodoItem({
        id: rawTask?.id ?? rawTask?.taskId ?? rawTask?.task_id,
        description: pickItemText(rawTask),
        status: rawTask?.status,
        completed: rawTask?.completed,
        priority: rawTask?.priority,
        order: nextTodos.length + 1,
        createdAt: ts,
        updatedAt: ts,
      }, nextTodos.length + 1, { allowPositionalId: true })
      if (!normalized) continue
      nextTodos.push(normalized)
    }
  }

  const prevComparable = JSON.stringify({
    todos: state.todos.map(t => ({ id: t.id, description: t.description, status: t.status, priority: t.priority || '' })),
    explanation: state.explanation || '',
    sourceMessageId: state.sourceMessageId ?? null,
  })
  const nextComparable = JSON.stringify({
    todos: nextTodos.map(t => ({ id: t.id, description: t.description, status: t.status, priority: t.priority || '' })),
    explanation: nextExplanation,
    sourceMessageId: sourceMessageId ?? state.sourceMessageId ?? null,
  })

  if (prevComparable === nextComparable) return false

  state.todos = nextTodos
  state.explanation = nextExplanation
  if (sourceMessageId !== null && sourceMessageId !== undefined) {
    state.sourceMessageId = sourceMessageId
  }
  if (toolUseId) {
    state.sourceToolUseId = String(toolUseId)
  }

  const nextKey = computeTaskSnapshotKey(state)
  if (state.dismissed && state.dismissedKey && state.dismissedKey === nextKey) {
    state.visible = false
  } else {
    state.dismissed = false
    state.dismissedKey = ''
    state.visible = hasDisplayableTaskContent(state)
  }
  syncPhase(state)
  setStateUpdated(state, ts)
  return true
}

function removeTodo(state, payload, now, { sourceMessageId = null, toolUseId = '' } = {}) {
  const id = String(payload?.taskId ?? payload?.task_id ?? payload?.id ?? '')
  if (!id) return false
  const nextTodos = state.todos.filter(item => item.id !== id)
  if (nextTodos.length === state.todos.length) return false
  const ts = nowTs(now)
  state.todos = nextTodos.map((item, index) => ({ ...item, order: index + 1 }))
  if (sourceMessageId !== null && sourceMessageId !== undefined) state.sourceMessageId = sourceMessageId
  if (toolUseId) state.sourceToolUseId = String(toolUseId)
  state.visible = hasDisplayableTaskContent(state)
  state.dismissed = false
  state.dismissedKey = ''
  state.archivedOnNewTurn = false
  syncPhase(state)
  setStateUpdated(state, ts)
  return true
}

function enrichTodosFromTaskList(state, rawTasks, now) {
  const knownIds = new Set(state.todos.map(todo => String(todo?.id || '')))
  if (!knownIds.size) return false

  const ts = nowTs(now)
  let changed = false

  for (const rawTask of Array.isArray(rawTasks) ? rawTasks : []) {
    const taskId = pickTaskId(rawTask)
    if (!taskId || !knownIds.has(taskId)) continue

    const item = state.todos.find(todo => todo.id === taskId)
    if (!item) continue

    const before = JSON.stringify(item)
    const description = pickTaskDescription(rawTask, item.description || '')
    const status = pickTaskStatus(rawTask, item.status || 'pending')

    if (hasSemanticTaskDescription(rawTask)) {
      item.description = description || item.description || ''
    }
    item.status = status || item.status || 'pending'
    item.updatedAt = ts

    if (before !== JSON.stringify(item)) {
      changed = true
    }
  }

  if (!changed) return false

  state.todos = state.todos.map((todo, index) => ({ ...todo, order: index + 1 }))
  state.visible = hasDisplayableTaskContent(state)
  state.dismissed = false
  state.dismissedKey = ''
  state.archivedOnNewTurn = false
  syncPhase(state)
  setStateUpdated(state, ts)
  return true
}

function upsertTaskTodo(state, payload, now, { toolUseId = '', sourceMessageId = null, allowOrderFallback = false } = {}) {
  const ts = nowTs(now)
  wakeArchivedBatchForNewTool(state, ts, { clearArchivedTodos: true })

  const taskId = pickTaskId(payload)
  const pendingId = toolUseId ? `__pending__:${toolUseId}` : ''
  let item = taskId ? state.todos.find(todo => todo.id === taskId) : null
  const description = pickTaskDescription(payload, item?.description || '')
  const shouldUpdateDescription = !item || hasSemanticTaskDescription(payload)
  const status = pickTaskStatus(payload, item?.status || 'pending')
  let changedId = false

  if (!item && taskId) {
    item = pendingId
      ? state.todos.find(todo => todo.id === pendingId)
      : state.todos.find(todo => String(todo.id || '').startsWith('__pending__:'))
    if (!item) {
      const pendingTodos = state.todos.filter(todo => String(todo.id || '').startsWith('__pending__:'))
      item = pendingTodos.length === 1 ? pendingTodos[0] : null
    }
    if (item) {
      item.id = taskId
      changedId = true
    }
  }

  if (!item && taskId && allowOrderFallback) {
    const pendingTodos = state.todos.filter(todo => (
      String(todo.id || '').startsWith('__pending__:')
      && String(todo.description || '').trim()
    ))

    if (pendingTodos.length === 1) {
      item = pendingTodos[0]
    } else {
      item = findPendingTodoByNumericOrder(state, taskId)
    }
    if (item) {
      item.id = taskId
      changedId = true
    }
  }

  if (!item && !taskId && description) {
    if (pendingId) {
      item = state.todos.find(todo => todo.id === pendingId) || null
    }
    if (!item) {
      item = normalizeTodoItem({
        id: pendingId || `__pending__:${ts}:${state.todos.length + 1}`,
        description,
        status,
        order: state.todos.length + 1,
        createdAt: ts,
        updatedAt: ts,
      }, state.todos.length + 1)
      state.todos.push(item)
      changedId = true
    }
  }

  if (!item && taskId) {
    item = normalizeTodoItem({
      id: taskId,
      description,
      status,
      order: state.todos.length + 1,
      createdAt: ts,
      updatedAt: ts,
    }, state.todos.length + 1)
    state.todos.push(item)
    changedId = true
  }

  if (!item) return false

  const before = JSON.stringify(item)
  if (shouldUpdateDescription) {
    item.description = description || item.description || ''
  }
  item.status = status || item.status || 'pending'
  item.updatedAt = ts
  if (sourceMessageId !== null && sourceMessageId !== undefined) state.sourceMessageId = sourceMessageId
  if (toolUseId) state.sourceToolUseId = String(toolUseId)
  state.todos = state.todos.map((todo, index) => ({ ...todo, order: index + 1 }))
  state.visible = hasDisplayableTaskContent(state)
  state.dismissed = false
  state.dismissedKey = ''
  syncPhase(state)
  setStateUpdated(state, ts)
  return changedId || before !== JSON.stringify(item)
}

function warnOnBrokenTaskState(state, source = '') {
  if (!DEV) return
  const brokenTodo = state?.todos?.find(todo => {
    const description = String(todo?.description || '').trim()
    const status = String(todo?.status || '')
    return !description && status && status !== 'pending'
  })
  if (!brokenTodo) return
  console.error('[task-panel-state] orphan todo detected', {
    source,
    id: brokenTodo.id || '',
    status: brokenTodo.status || '',
  })
}

const SNAPSHOT_TOOL_NAMES = new Set([
  'todowrite',
  'update_steps',
  'acp_plan',
  'update_plan',
  'todo_list',
])

function applyPlanTool(state, normalizedToolName, payload, now, { toolUseId = '', sourceMessageId = null } = {}) {
  if (SNAPSHOT_TOOL_NAMES.has(normalizedToolName)) {
    const rawList = extractTaskArray(payload)
    const changed = replaceSnapshotTodos(state, rawList, payload, now, { sourceMessageId, toolUseId })
    if (changed) warnOnBrokenTaskState(state, normalizedToolName)
    return changed
  }
  if (normalizedToolName === 'tasklist') {
    const changed = enrichTodosFromTaskList(state, extractTaskArray(payload), now)
    if (changed) warnOnBrokenTaskState(state, 'tasklist')
    return changed
  }
  if (normalizedToolName === 'taskcreate' || normalizedToolName === 'taskupdate') {
    const changed = upsertTaskTodo(state, payload, now, {
      toolUseId,
      sourceMessageId,
      allowOrderFallback: normalizedToolName === 'taskupdate',
    })
    if (changed) warnOnBrokenTaskState(state, normalizedToolName)
    return changed
  }
  if (normalizedToolName === 'taskdelete') {
    const changed = removeTodo(state, payload, now, { sourceMessageId, toolUseId })
    if (changed) warnOnBrokenTaskState(state, normalizedToolName)
    return changed
  }
  return false
}

export function applyPlanToolUse(tab, {
  toolName,
  toolUseId,
  input,
  sourceMessageId = null,
  now,
  markLive = true,
} = {}) {
  const normalizedToolName = normalizeTaskToolName(toolName)
  if (!normalizedToolName) {
    return { changed: false, shouldPersistImmediately: false, ignored: true }
  }
  const state = ensureTaskState(tab)
  if (markLive) markLiveUpdated(state)
  const payload = parseToolPayload(input)
  const changed = applyPlanTool(state, normalizedToolName, payload, now, { toolUseId, sourceMessageId })
  return {
    changed,
    shouldPersistImmediately: changed,
    ignored: false,
  }
}

export function applyPlanToolResult(tab, {
  toolName,
  toolUseId,
  content,
  sourceMessageId = null,
  now,
  markLive = true,
} = {}) {
  const normalizedToolName = normalizeTaskToolName(toolName)
  if (!normalizedToolName) {
    return { changed: false, shouldPersistImmediately: false, ignored: true }
  }
  const state = ensureTaskState(tab)
  if (markLive) markLiveUpdated(state)
  const payload = parseToolPayload(content)
  const changed = applyPlanTool(state, normalizedToolName, payload, now, { toolUseId, sourceMessageId })
  return {
    changed,
    shouldPersistImmediately: changed,
    ignored: false,
  }
}

/**
 * Unified stream entrypoint for providers using createAgentStreamComposable
 * (Antigravity, Codex, WorkBuddy) or ACP plan events.
 */
export function applyTaskToolEvent(tab, {
  toolName,
  toolUseId = '',
  input = null,
  output = null,
  sourceMessageId = null,
  now,
  markLive = true,
} = {}) {
  const normalizedToolName = normalizeTaskToolName(toolName)
  if (!normalizedToolName || !tab) {
    return { changed: false, shouldPersistImmediately: false, ignored: true }
  }
  let changed = false
  if (input !== null && input !== undefined && input !== '') {
    const useRes = applyPlanToolUse(tab, {
      toolName: normalizedToolName,
      toolUseId,
      input,
      sourceMessageId,
      now,
      markLive,
    })
    changed = useRes.changed || changed
  }
  if (output !== null && output !== undefined && output !== '') {
    const resRes = applyPlanToolResult(tab, {
      toolName: normalizedToolName,
      toolUseId,
      content: output,
      sourceMessageId,
      now,
      markLive,
    })
    changed = resRes.changed || changed
  }
  return {
    changed,
    shouldPersistImmediately: changed,
    ignored: false,
  }
}

function computeMessagesTailSignature(messages) {
  const len = Array.isArray(messages) ? messages.length : 0
  if (!len) return { len: 0, tailSig: 'empty' }
  const last = messages[len - 1] || {}
  const id = last.id ?? ''
  const role = last.role || ''
  // 仅当尾部消息是任务类工具卡时，才跟踪其文本/结果/条目变化；
  // 普通助手流式输出与非任务工具更新不会改变任务状态，不读取 last.text.length 避免每 chunk 触发 O(N) 重扫与响应式重渲。
  if (role === 'tool' && normalizeTaskToolName(last.toolName)) {
    const textLen = typeof last.text === 'string' ? last.text.length : 0
    const resLen = typeof last.toolResultContent === 'string' ? last.toolResultContent.length : 0
    const todoLen = Array.isArray(last.todoItems) ? last.todoItems.length : 0
    return { len, tailSig: `${id}:${role}:${last.toolName || ''}:${textLen}:${resLen}:${todoLen}` }
  }
  return { len, tailSig: `${id}:${role}` }
}

/**
 * Zero-disk-I/O derivation of taskState from in-memory tab.messages.
 * Uses a non-enumerable cursor so P0 tab switches do O(1) signature comparison
 * with zero JSON parsing when messages have not changed.
 */
export function hydrateTaskStateFromMessages(tab, { force = false, now } = {}) {
  if (!tab || typeof tab !== 'object') return { hydrated: false, cached: false }
  const state = ensureTaskState(tab)
  const messages = Array.isArray(tab.messages) ? tab.messages : []
  const { len, tailSig } = computeMessagesTailSignature(messages)
  const cursor = state[TASK_STATE_CURSOR_MARK] || { len: -1, tailSig: '' }

  if (!force && cursor.len === len && cursor.tailSig === tailSig) {
    return { hydrated: false, cached: true }
  }

  defineHidden(state, TASK_STATE_CURSOR_MARK, { len, tailSig })

  if (!len) {
    return { hydrated: false, cached: false }
  }

  const prevCollapsed = Boolean(state.collapsed)
  const prevDismissed = Boolean(state.dismissed)
  const prevDismissedKey = state.dismissedKey || (prevDismissed ? computeTaskSnapshotKey(state) : '')

  const scratchTab = { taskState: createEmptyTaskState() }
  let sawTaskTool = false
  const baseTs = nowTs(now)

  for (let i = 0; i < len; i += 1) {
    const msg = messages[i]
    if (!msg || typeof msg !== 'object') continue

    if (msg.role === 'user' && !msg._internal) {
      if (sawTaskTool) {
        prepareTaskStateForUserTurn(scratchTab, { now: baseTs + i, markLive: false })
      }
      continue
    }

    if (msg.role !== 'tool') continue
    const normalized = normalizeTaskToolName(msg.toolName)
    if (!normalized) continue

    sawTaskTool = true
    const inputSource = msg.todoItems
      ? { todos: msg.todoItems }
      : (msg.text || msg.input || null)
    const outputSource = msg.toolUseResult || msg.toolResultContent || null

    applyTaskToolEvent(scratchTab, {
      toolName: normalized,
      toolUseId: msg.toolUseId || String(msg.id || `msg-${i}`),
      input: inputSource,
      output: outputSource,
      sourceMessageId: msg.id ?? null,
      now: baseTs + i,
      markLive: false,
    })
  }

  if (!sawTaskTool) {
    return { hydrated: false, cached: false }
  }

  const derived = scratchTab.taskState
  state.batchId = derived.batchId || state.batchId || createBatchId(baseTs)
  state.todos = derived.todos
  state.explanation = derived.explanation
  state.sourceMessageId = derived.sourceMessageId
  state.sourceToolUseId = derived.sourceToolUseId
  state.archivedOnNewTurn = derived.archivedOnNewTurn
  state.collapsed = prevCollapsed

  const nextKey = computeTaskSnapshotKey(state)
  if (prevDismissed && prevDismissedKey && prevDismissedKey === nextKey) {
    state.dismissed = true
    state.dismissedKey = prevDismissedKey
    state.visible = false
  } else {
    state.dismissed = false
    state.dismissedKey = ''
    state.visible = !state.archivedOnNewTurn && hasDisplayableTaskContent(state)
  }

  syncPhase(state)
  setStateUpdated(state, baseTs)
  return { hydrated: true, cached: false }
}

export function getStandardTaskSurfaceView(tab) {
  if (!tab) return null
  const state = ensureTaskState(tab)

  // If no live stream mutations happened yet on this tab, lazily derive/sync from in-memory messages (O(1) cursor-guarded).
  if (!state[TASK_STATE_LIVE_MARK] && Array.isArray(tab.messages) && tab.messages.length > 0) {
    hydrateTaskStateFromMessages(tab)
  }

  const vm = getTaskViewModel(tab)
  const planItems = vm.planItems
  const executionItems = vm.executionItems
  const hasContent = planItems.length > 0 || executionItems.length > 0 || Boolean(vm.explanation)
  const visible = Boolean(
    !state.dismissed
    && !state.archivedOnNewTurn
    && state.visible
    && hasContent,
  )
  const doneCount = vm.summary.completed
  let badge = ''
  if (planItems.length > 0) {
    badge = `${doneCount}/${planItems.length}`
  } else if (executionItems.length > 0) {
    const doneExec = executionItems.filter(item => item.status === 'completed').length
    badge = `${doneExec}/${executionItems.length}`
  }

  return {
    visible,
    phase: state.phase || 'idle',
    collapsed: Boolean(state.collapsed),
    badge,
    explanation: vm.explanation,
    sourceMessageId: vm.sourceMessageId,
    sourceToolUseId: vm.sourceToolUseId,
    summary: vm.summary,
    currentItem: vm.currentItem,
    planItems,
    executionItems,
  }
}

export function createStandardTaskSurface(overrides = {}) {
  return {
    tabKey: 'task',
    labelKey: 'agent.topDockTabTask',
    getView(tab) {
      return getStandardTaskSurfaceView(tab)
    },
    dismiss(tab) {
      if (!tab) return
      dismissTaskBar(tab)
    },
    toggleCollapsed(tab, collapsed) {
      if (!tab) return
      toggleTaskBarCollapsed(tab, collapsed)
    },
    ...overrides,
  }
}
