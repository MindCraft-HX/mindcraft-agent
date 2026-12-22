/**
 * CodeHub SessionIndex — Phase 1: Read-only loader (T184)
 *
 * Reads panel-state and session-registry files WITHOUT triggering:
 * - provider full scan
 * - session registry mutations (repair/backfill/sync)
 * - JSONL parsing
 *
 * Returns a lightweight tab list for the CodeHub unified tab bar,
 * decoupling tab existence from provider panel readiness.
 */

const fs = require('fs')
const { getProviders, resolveProvider } = require('./providers')
const { getMindCraftUserDataDir } = require('./userDataPath')
const { getDb } = require('./db')
const { listSessions } = require('./sessionRepository')
const { CORE_CHANNELS } = require('../shared/ipcChannels')

// ---------------------------------------------------------------------------
// Agent type mapping: provider id / alias → renderer registry key
// ---------------------------------------------------------------------------

function toCodeHubAgentType(raw) {
  return resolveProvider(raw)?.rendererKey || null
}

// ---------------------------------------------------------------------------
// Panel-state reading (read-only, no side effects)
// ---------------------------------------------------------------------------

// 读取失败的异常上抛给 loadCodehubSessionIndex，按 provider 记为 warning。
function readPanelState(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null
  return JSON.parse(fs.readFileSync(filePath, 'utf8'))
}

// ---------------------------------------------------------------------------
// Session registry: build per-project supplemental index (read-only)
// ---------------------------------------------------------------------------

/**
 * Reads all session records and returns a Map<projectKey, {maxUpdatedAt, sessionCount}>
 * where projectKey = `${agentType}:${projectId}`.
 *
 * This is read-only: it queries the SQLite session repository without
 * triggering provider scans or mutations.
 */
async function buildRegistryProjectIndex() {
  const index = new Map()
  let records
  try {
    // T201: SQLite-first session list
    let db = null
    try { db = await getDb({ userDataDir: getMindCraftUserDataDir() }) } catch (_) {}
    records = db ? listSessions(db) : []
  } catch (_) {
    return index
  }
  if (!Array.isArray(records)) return index

  for (const record of records) {
    if (!record) continue
    const agentType = toCodeHubAgentType(record.agent)
    if (!agentType) continue
    const projectId = record.projectId
    if (!projectId) continue
    const key = `${agentType}:${projectId}`
    const existing = index.get(key)
    const updatedAt = typeof record.updatedAt === 'number' ? record.updatedAt : 0
    if (!existing) {
      index.set(key, { maxUpdatedAt: updatedAt, sessionCount: 1 })
    } else {
      if (updatedAt > existing.maxUpdatedAt) existing.maxUpdatedAt = updatedAt
      existing.sessionCount++
    }
  }
  return index
}

// ---------------------------------------------------------------------------
// Tab extraction from panel-state
// ---------------------------------------------------------------------------

const TAB_WHITELIST = [
  'id',
  'projectId',
  'agentType',
  'name',
  'cwd',
  'cwdLocked',
  'runningCount',
  'hasPendingTool',
  'hasDoneNotification',
  'createdAt',
  'updatedAt',
  'source',
]

function toSafeTab(raw) {
  const tab = {}
  for (const key of TAB_WHITELIST) {
    if (Object.prototype.hasOwnProperty.call(raw, key)) {
      tab[key] = raw[key]
    }
  }
  return tab
}

const DEFAULT_PROJECT_NAMES = new Set(['未命名项目', '新项目', 'New Project'])

function deriveProjectName(project) {
  if (project.name && !DEFAULT_PROJECT_NAMES.has(project.name)) return project.name
  if (project.cwd) {
    const segs = project.cwd.replace(/\\/g, '/').split('/').filter(Boolean)
    return segs[segs.length - 1] || project.name || ''
  }
  return project.name || ''
}

function isEmptyPlaceholderProject(project) {
  const cwd = typeof project?.cwd === 'string' ? project.cwd.trim() : ''
  const cwdLocked = Boolean(project?.cwdLocked)
  const hasChats = Array.isArray(project?.chats) && project.chats.length > 0
  return !cwd && !cwdLocked && !hasChats
}

function extractTabsFromPanelState(panelState, agentType, registryIndex, warnings) {
  const tabs = []
  const projects = panelState?.projects
  if (!Array.isArray(projects)) return tabs

  for (const project of projects) {
    try {
      if (!project || typeof project !== 'object') {
        warnings.push(`Skipping invalid project entry in ${agentType} panel-state`)
        continue
      }
      const projectId = project.id
      if (!projectId) {
        warnings.push(`Skipping project without id in ${agentType} panel-state`)
        continue
      }
      if (isEmptyPlaceholderProject(project)) {
        continue
      }

      const name = deriveProjectName(project)
      const cwd = typeof project.cwd === 'string' ? project.cwd : ''
      const cwdLocked = Boolean(project.cwdLocked)

      // Find the latest chat timestamp to use as updatedAt
      let derivedUpdatedAt = project.createdAt || 0
      if (Array.isArray(project.chats)) {
        for (const chat of project.chats) {
          if (!chat) continue
          const chatUpdated = chat.updatedAt || chat.createdAt || 0
          if (chatUpdated > derivedUpdatedAt) derivedUpdatedAt = chatUpdated
        }
      }

      // Supplement from session registry index
      const registryKey = `${agentType}:${projectId}`
      const registryInfo = registryIndex.get(registryKey)
      const registryUpdatedAt = registryInfo?.maxUpdatedAt || 0
      const updatedAt = Math.max(derivedUpdatedAt, registryUpdatedAt)

      const tab = toSafeTab({
        id: `${agentType}:${projectId}`,
        projectId,
        agentType,
        name,
        cwd,
        cwdLocked,
        runningCount: 0,
        hasPendingTool: false,
        // 瞬态提醒不跨冷启动恢复（避免上次残留/未刷盘的绿点复燃）
        hasDoneNotification: false,
        createdAt: project.createdAt || 0,
        updatedAt: updatedAt || project.createdAt || 0,
        source: 'panel-state',
      })

      tabs.push(tab)
    } catch (err) {
      warnings.push(`Error processing project in ${agentType} panel-state: ${err.message}`)
    }
  }

  return tabs
}

// ---------------------------------------------------------------------------
// Main loader
// ---------------------------------------------------------------------------

/**
 * Loads the CodeHub session index.
 *
 * @returns {{ ok: boolean, tabs: Array, warnings: string[] }}
 *   - tabs: lightweight tab items suitable for the unified tab bar
 *   - warnings: non-fatal issues encountered during loading
 */
async function loadCodehubSessionIndex() {
  const warnings = []
  const tabs = []

  // Phase 1: Read registry index for supplemental data
  let registryIndex
  try {
    registryIndex = await buildRegistryProjectIndex()
  } catch (err) {
    warnings.push(`Failed to read session registry: ${err.message}`)
    registryIndex = new Map()
  }

  // Phase 2+: read each registered provider's panel state. The provider item
  // only declares where its panel-state file lives; reading and tab extraction
  // are shared. Registration order = tab order (unchanged for the built-ins).
  for (const provider of getProviders()) {
    if (typeof provider.sessionIndex?.panelStateFile !== 'function') continue
    try {
      const state = readPanelState(provider.sessionIndex.panelStateFile())
      if (state) {
        tabs.push(...extractTabsFromPanelState(state, provider.rendererKey, registryIndex, warnings))
      }
    } catch (err) {
      warnings.push(`Failed to read ${provider.displayName} panel-state: ${err.message}`)
    }
  }

  return {
    ok: true,
    tabs,
    warnings,
  }
}

// ---------------------------------------------------------------------------
// IPC registration
// ---------------------------------------------------------------------------

function registerCodehubSessionIndexIpc(ipcMain) {
  ipcMain.handle(CORE_CHANNELS.LOAD_CODEHUB_SESSION_INDEX, async () => {
    try {
      return await loadCodehubSessionIndex()
    } catch (err) {
      console.error('[codehubSessionIndex] load failed:', err.message)
      return { ok: false, tabs: [], warnings: [err.message] }
    }
  })
}

module.exports = {
  loadCodehubSessionIndex,
  registerCodehubSessionIndexIpc,
  // Exported for testing
  __test__: {
    toCodeHubAgentType,
    deriveProjectName,
    extractTabsFromPanelState,
    buildRegistryProjectIndex,
    toSafeTab,
    TAB_WHITELIST,
  },
}
