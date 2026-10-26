/**
 * 单主舞台模型（交接 §6 第2步）：受管应用工作区的"作业/报告/过程"
 * 互斥舞台 + 任务抽屉 + 底部任务条 + 输入追加。
 *
 * 形态对齐 docs/tmp/webapp-agent-workbench-v2.html：
 * - 三个模式互斥，ERP 原页面（作业）与结构化报告都能拿完整版面；
 * - 当前任务收进底部状态条，点开从左侧弹抽屉，选择后立即收起；
 * - 证据"定位页面"→ 切回作业模式并挂起定位引用（V1 深链接，
 *   宿主蒙板 Phase 5 接管）；
 * - Proposal 确认/拒绝 → 追加 confirmation-decision 事件，确认后
 *   任务收尾（草稿流交还应用，宿主不代写业务数据）。
 *
 * 纯逻辑（无 Vue/DOM/electron）；输入输出均为普通可序列化对象。
 */

import {
  appendUserInputEvent,
  deriveTaskStatus,
  normalizeTaskEvent,
  projectTaskTimeline,
} from './protocol/taskEvent.mjs'

export const STAGE_MODES = Object.freeze(['work', 'report', 'process'])

const MAX_COMPOSER_CHARS = 2000

export function isStageMode(value) {
  return STAGE_MODES.includes(value)
}

function cloneTask(task) {
  return { ...task, events: [...task.events] }
}

/** 由 dataset 工作区条目初始化舞台状态；未知工作区返回 null。 */
export function initWebappStageState(workspaceEntry) {
  const stage = workspaceEntry?.stage
  const manifest = workspaceEntry?.manifest
  if (!stage || !manifest?.workspaceId) return null
  const tasks = [...(stage.tasks || [])]
    .sort((a, b) => (a.order || 0) - (b.order || 0))
    .map(task => ({ ...task, events: [...task.events] }))
  // 用户创建的受管应用初始无任务（空抽屉/空报告是合法状态）
  return {
    workspaceId: manifest.workspaceId,
    displayName: manifest.displayName,
    manifest,
    fictional: Boolean(workspaceEntry.fictional),
    badge: stage.badge || '',
    env: stage.env || '',
    modeChips: Array.isArray(stage.modeChips) ? [...stage.modeChips] : [],
    authSummary: stage.authSummary ? { ...stage.authSummary } : null,
    mode: 'work',
    drawerOpen: false,
    activeTaskId: tasks[0]?.id || null,
    tasks,
    reports: { ...(stage.reports || {}) },
    composerDraft: '',
    /** 挂起的证据定位（stageFocusEvidence 写入，作业面消费后清空）。 */
    pendingFocus: null,
  }
}

// ---------------------------------------------------------------------------
// 选择器
// ---------------------------------------------------------------------------

export function currentTaskOf(state) {
  return state?.tasks?.find(task => task.id === state.activeTaskId) || null
}

export function taskStatusOf(task) {
  if (!task) return 'none'
  return deriveTaskStatus(task.events)
}

export function reportOf(state, taskId) {
  const id = taskId ?? state?.activeTaskId
  return state?.reports?.[id] || null
}

export function timelineOf(task) {
  return projectTaskTimeline(task?.events || [])
}

/** 任务条状态摘要（结构投影；文案由渲染层 i18n）。 */
export function taskStatusChip(task) {
  return { status: taskStatusOf(task), subtitle: task?.subtitle || '' }
}

/** 当前任务是否挂起待确认（底部"停止/确认"与报告徽标的依据）。 */
export function hasPendingProposal(state) {
  const report = reportOf(state)
  return report?.proposal?.status === 'pending' && report.status === 'awaiting-confirmation'
}

// ---------------------------------------------------------------------------
// 操作（纯函数，返回新 state；非法输入原样返回）
// ---------------------------------------------------------------------------

export function stageSetMode(state, mode) {
  if (!state || !isStageMode(mode) || state.mode === mode) return state
  return { ...state, mode }
}

export function stageToggleDrawer(state, open) {
  if (!state) return state
  const next = typeof open === 'boolean' ? open : !state.drawerOpen
  if (next === state.drawerOpen) return state
  return { ...state, drawerOpen: next }
}

/** 抽屉内选择任务：切换当前任务并立即收起抽屉（原型行为）。 */
export function stageSelectTask(state, taskId) {
  if (!state) return state
  const task = state.tasks.find(item => item.id === taskId)
  if (!task || (taskId === state.activeTaskId && !state.drawerOpen)) return state
  return { ...state, activeTaskId: taskId, drawerOpen: false }
}

export function stageSetComposerDraft(state, text) {
  if (!state || typeof text !== 'string') return state
  const draft = text.slice(0, MAX_COMPOSER_CHARS)
  if (draft === state.composerDraft) return state
  return { ...state, composerDraft: draft }
}

/**
 * 底部输入提交：向当前任务追加 user-input 事件（V1 虚拟行为——只入
 * 过程流，不触发真实 Agent；Phase 4 接 Runtime Adapter）。无当前任务
 * 或空文本为 no-op。成功后清空草稿。
 */
export function stageSubmitComposer(state, { at, text } = {}) {
  if (!state) return state
  const draft = typeof text === 'string' ? text.trim() : ''
  if (!draft) return state
  const task = currentTaskOf(state)
  if (!task) return state
  const events = appendUserInputEvent(task.events, {
    taskId: task.id,
    workspaceKey: `webapp:${state.workspaceId}`,
    text: draft,
    at,
    idBase: 'evt',
  })
  if (events === task.events) return state
  return {
    ...state,
    composerDraft: '',
    tasks: state.tasks.map(item => (item.id === task.id ? { ...item, events } : item)),
  }
}

/**
 * Proposal 人工决策（确认/拒绝）：追加 confirmation-decision 事件并按
 * 红线收尾——确认只代表"允许在 ERP 草稿流创建待编辑记录"，宿主不代写
 * 业务表；拒绝只保留审计记录。无待确认 Proposal 时 no-op。
 */
export function stageDecideProposal(state, decision, { at } = {}) {
  if (!state || (decision !== 'confirmed' && decision !== 'rejected')) return state
  const task = currentTaskOf(state)
  const report = reportOf(state)
  if (!task || !report?.proposal || report.proposal.status !== 'pending') return state

  const events = appendDecisionEvents(task, state.workspaceId, decision, at)
  const decidedReport = {
    ...report,
    status: 'final',
    proposal: { ...report.proposal, status: decision },
  }
  return {
    ...state,
    tasks: state.tasks.map(item => (item.id === task.id ? { ...item, events } : item)),
    reports: { ...state.reports, [report.taskId]: decidedReport },
  }
}

function appendDecisionEvents(task, workspaceId, decision, at) {
  const base = {
    taskId: task.id,
    workspaceKey: `webapp:${workspaceId}`,
    at,
  }
  const decisionEvent = normalizeTaskEvent({
    ...base,
    id: `evt-decision-${task.id}`,
    kind: 'confirmation-decision',
    text: decision === 'confirmed'
      ? '已确认 Proposal：3 条跟进草稿进入 ERP 草稿流（待编辑，不自动发送）。'
      : '已拒绝 Proposal：不创建草稿，仅保留审计记录。',
    data: { decision },
  })
  const doneEvent = normalizeTaskEvent({
    ...base,
    id: `evt-done-${task.id}`,
    kind: 'task-done',
    text: decision === 'confirmed' ? '任务完成：草稿已交还应用。' : '任务关闭：未执行任何写入。',
    data: { decision },
  })
  let events = [...task.events]
  for (const event of [decisionEvent, doneEvent]) {
    if (event) events = appendUniqueEvent(events, event)
  }
  return events
}

function appendUniqueEvent(events, event) {
  if (events.some(item => item.id === event.id)) return events
  return [...events, event]
}

/**
 * 证据"定位页面"：切回作业模式并挂起定位引用。V1 语义 = 深链接
 * （route）；锚点信息保留在 targetRef 里，Phase 5 宿主蒙板接管。
 */
export function stageFocusEvidence(state, evidenceId) {
  if (!state) return state
  const report = reportOf(state)
  const evidence = report?.evidence?.find(item => item.id === evidenceId)
  if (!evidence) return state
  return {
    ...state,
    mode: 'work',
    pendingFocus: { evidenceId, targetRef: evidence.targetRef },
  }
}

/** 作业面消费挂起定位后清空（幂等）。 */
export function stageClearPendingFocus(state) {
  if (!state?.pendingFocus) return state
  return { ...state, pendingFocus: null }
}
