'use strict'

/**
 * Codex 面板状态启动恢复编排（SQLite 优先，session-registry JSON 兜底）。
 *
 * 两类状态必须区分：
 *  - 文件迁移/旧版本漏保存导致的“缺失”：需要从 SQLite/registry 回填；
 *  - 用户主动关闭项目标签/删除聊天后的“缺失”：不能再次回填。
 *
 * 关闭信息以 `_closedProjects` / `_closedChats` 墓碑保存在 Codex 自己的
 * panel-state JSON 中（主进程在保存时根据前后集合差异生成），无需改 SQLite
 * schema 或公共 UI。渲染端只回传 lastCwd/projects 时，主进程会继承已有墓碑。
 */

const CLOSED_PROJECTS_FIELD = '_closedProjects'
const CLOSED_CHATS_FIELD = '_closedChats'

function cloneJson(value, fallback) {
  try { return JSON.parse(JSON.stringify(value)) } catch (_) { return fallback }
}

function normalizePath(value) {
  return String(value || '').trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

function normalizeProjectTombstone(value) {
  if (!value || typeof value !== 'object') return null
  const id = String(value.id || '').trim()
  const cwd = String(value.cwd || '').trim()
  if (!id && !cwd) return null
  return { id, cwd, closedAt: Number(value.closedAt) || 0 }
}

function normalizeChatTombstone(value) {
  if (!value || typeof value !== 'object') return null
  const sessionId = String(value.sessionId || '').trim()
  const cliSessionId = String(value.cliSessionId || '').trim()
  const filePath = String(value.filePath || '').trim()
  if (!sessionId && !cliSessionId && !filePath) return null
  return {
    sessionId,
    cliSessionId,
    filePath,
    projectId: String(value.projectId || '').trim(),
    cwd: String(value.cwd || '').trim(),
    closedAt: Number(value.closedAt) || 0,
  }
}

function normalizeCodexPanelStateClosure(state = {}) {
  const projects = Array.isArray(state?.[CLOSED_PROJECTS_FIELD]) ? state[CLOSED_PROJECTS_FIELD] : []
  const chats = Array.isArray(state?.[CLOSED_CHATS_FIELD]) ? state[CLOSED_CHATS_FIELD] : []
  return {
    [CLOSED_PROJECTS_FIELD]: projects.map(normalizeProjectTombstone).filter(Boolean),
    [CLOSED_CHATS_FIELD]: chats.map(normalizeChatTombstone).filter(Boolean),
  }
}

function sameProjectIdentity(left, right) {
  const leftId = String(left?.id || '').trim()
  const rightId = String(right?.id || '').trim()
  if (leftId && rightId && leftId === rightId) return true
  const leftCwd = normalizePath(left?.cwd)
  const rightCwd = normalizePath(right?.cwd)
  return Boolean(leftCwd && rightCwd && leftCwd === rightCwd)
}

function sameChatIdentity(left, right) {
  const leftSession = String(left?.sessionId || '').trim()
  const rightSession = String(right?.sessionId || '').trim()
  if (leftSession && rightSession && leftSession === rightSession) return true
  const leftCli = String(left?.cliSessionId || '').trim()
  const rightCli = String(right?.cliSessionId || '').trim()
  if (leftCli && rightCli && leftCli === rightCli) return true
  const leftFile = normalizePath(left?.filePath)
  const rightFile = normalizePath(right?.filePath)
  return Boolean(leftFile && rightFile && leftFile === rightFile)
}

function listChats(state) {
  const result = []
  for (const project of Array.isArray(state?.projects) ? state.projects : []) {
    for (const chat of Array.isArray(project?.chats) ? project.chats : []) {
      result.push({ chat, project })
    }
  }
  return result
}

function upsertProjectTombstone(list, project, closedAt) {
  const normalized = normalizeProjectTombstone({ ...project, closedAt })
  if (!normalized || list.some(item => sameProjectIdentity(item, normalized))) return
  list.push(normalized)
}

function upsertChatTombstone(list, chat, project, closedAt) {
  const normalized = normalizeChatTombstone({
    ...chat,
    projectId: project ? String(project?.id || '') : String(chat?.projectId || ''),
    cwd: project ? String(project?.cwd || '') : String(chat?.cwd || ''),
    closedAt,
  })
  if (!normalized || list.some(item => sameChatIdentity(item, normalized))) return
  list.push(normalized)
}

/**
 * 根据一次面板保存前后的集合并集维护关闭墓碑。显式重新出现在面板里的项目会
 * 解除对应项目及其聊天墓碑；普通字段更新/消息保存不会改变恢复语义。
 */
function recordCodexPanelStateRemovals(previousState = {}, nextState = {}, { now = Date.now() } = {}) {
  const previous = previousState && typeof previousState === 'object' ? previousState : {}
  const next = nextState && typeof nextState === 'object' ? nextState : {}
  const closure = normalizeCodexPanelStateClosure(previous)
  const nextProjects = Array.isArray(next.projects) ? next.projects : []
  const nextChats = listChats(next)
  const reopenedProjects = []

  const closedProjects = []
  for (const tombstone of closure[CLOSED_PROJECTS_FIELD]) {
    if (nextProjects.some(project => sameProjectIdentity(tombstone, project))) {
      reopenedProjects.push(tombstone)
    } else {
      upsertProjectTombstone(closedProjects, tombstone, tombstone.closedAt)
    }
  }

  const previousProjects = Array.isArray(previous.projects) ? previous.projects : []
  const hasNewProject = nextProjects.some(candidate => (
    !previousProjects.some(project => sameProjectIdentity(project, candidate))
  ))
  // 只有“现有集合的子集”才视为显式关闭。若同一次保存出现了新项目，可能是
  // 启动失败后的空占位或迁移重建，不能把旧项目永久隐藏；后续恢复仍可补回。
  if (!hasNewProject) {
    for (const project of previousProjects) {
      const stillPresent = nextProjects.some(candidate => sameProjectIdentity(project, candidate))
      if (!stillPresent) upsertProjectTombstone(closedProjects, project, now)
    }
  }

  const closedChats = []
  for (const tombstone of closure[CLOSED_CHATS_FIELD]) {
    if (nextChats.some(({ chat }) => sameChatIdentity(tombstone, chat))) continue
    if (reopenedProjects.some(project => sameProjectIdentity(project, tombstone))) continue
    upsertChatTombstone(closedChats, tombstone, null, tombstone.closedAt)
  }

  for (const { chat, project } of listChats(previous)) {
    const stillPresent = nextChats.some(({ chat: candidate }) => sameChatIdentity(chat, candidate))
    if (!stillPresent) upsertChatTombstone(closedChats, chat, project, now)
  }

  return {
    ...next,
    [CLOSED_PROJECTS_FIELD]: closedProjects,
    [CLOSED_CHATS_FIELD]: closedChats,
  }
}

function panelStateContent(state) {
  return {
    lastCwd: typeof state?.lastCwd === 'string' ? state.lastCwd : '',
    projects: Array.isArray(state?.projects) ? state.projects : [],
  }
}

/** 过滤本次恢复新加入的显式关闭项；启动前已存在的项目/聊天绝不被误删。 */
function filterRestoredClosedItems(baselineState, candidateState) {
  const closure = normalizeCodexPanelStateClosure(candidateState)
  if (!closure[CLOSED_PROJECTS_FIELD].length && !closure[CLOSED_CHATS_FIELD].length) {
    return { changed: false, panelState: candidateState }
  }
  const baselineChats = listChats(baselineState)
  const baselineProjects = Array.isArray(baselineState?.projects) ? baselineState.projects : []
  let changed = false
  const projects = []

  for (const project of Array.isArray(candidateState?.projects) ? candidateState.projects : []) {
    const existed = baselineProjects.some(candidate => sameProjectIdentity(project, candidate))
    const closed = closure[CLOSED_PROJECTS_FIELD].some(tombstone => sameProjectIdentity(tombstone, project))
    if (closed && !existed) {
      changed = true
      continue
    }
    const chats = Array.isArray(project?.chats) ? project.chats : []
    const keptChats = chats.filter(chat => {
      const chatExisted = baselineChats.some(({ chat: candidate }) => sameChatIdentity(chat, candidate))
      const chatClosed = closure[CLOSED_CHATS_FIELD].some(tombstone => sameChatIdentity(tombstone, chat))
      if (chatClosed && !chatExisted) {
        changed = true
        return false
      }
      return true
    })
    projects.push(keptChats.length === chats.length ? project : { ...project, chats: keptChats })
  }

  return {
    changed,
    panelState: changed ? { ...candidateState, projects } : candidateState,
  }
}

async function restoreCodexPanelStateFromSources({
  state,
  db,
  backfillUserTitlesFromPanelState,
  restorePanelState,
  restorePanelStateFromSessionRegistry,
  persistDb,
  writePanelState,
  registryOptions,
} = {}) {
  // 两个 restore 实现都会原地修改 projects/chats；先克隆，才能判断“过滤关闭项后
  // 是否真的还有迁移变化”，避免每次启动重复写回同一份状态。
  const baseline = cloneJson(state, { lastCwd: '', projects: [] })
  let current = cloneJson(state, { lastCwd: '', projects: [] })
  const initialContent = JSON.stringify(panelStateContent(baseline))

  if (db) {
    const titleBackfill = backfillUserTitlesFromPanelState(db, 'codex', current)
    if (titleBackfill?.changed) await persistDb()
    const backfill = restorePanelState(db, 'codex', current)
    if (backfill?.changed) current = backfill.panelState || current
  }

  const jsonBackfill = restorePanelStateFromSessionRegistry('codex', current, registryOptions)
  if (jsonBackfill?.changed) current = jsonBackfill.panelState || current

  current = filterRestoredClosedItems(baseline, current).panelState
  const changed = JSON.stringify(panelStateContent(current)) !== initialContent
  if (changed) writePanelState(current)
  return { state: current, changed }
}

module.exports = {
  CLOSED_PROJECTS_FIELD,
  CLOSED_CHATS_FIELD,
  normalizeCodexPanelStateClosure,
  recordCodexPanelStateRemovals,
  filterRestoredClosedItems,
  restoreCodexPanelStateFromSources,
}
