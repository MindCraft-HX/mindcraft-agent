'use strict'

const fs = require('fs')
const os = require('os')
const path = require('path')
const { getProviders } = require('../providers')
const { createFileDerivedCache } = require('./localDerivedCache')

const PRIVATE_HOME_DIRS = ['.ssh', '.aws', '.gnupg', '.kube', '.claude', '.codex', '.gemini', '.codebuddy']
const WINDOWS_BLOCKED_SEGMENTS = [
  'windows', 'program files', 'program files (x86)', 'programdata', 'appdata',
  'system volume information', '$recycle.bin',
]
const POSIX_BLOCKED_ROOTS = ['/System', '/Library', '/etc', '/usr', '/bin', '/sbin', '/var', '/proc', '/dev', '/boot']

function isWindowsPath(value) {
  return /^[a-zA-Z]:[\\/]/.test(String(value || '')) || String(value || '').startsWith('\\')
}

function normalizeCwdKey(cwd) {
  const raw = String(cwd || '').trim().replace(/\\/g, '/').replace(/\/+$/, '')
  if (!raw) return ''
  return isWindowsPath(raw) || process.platform === 'win32' ? raw.toLowerCase() : raw
}

function projectDisplayName(cwd) {
  const raw = String(cwd || '').trim().replace(/[\\/]+$/, '')
  return raw.split(/[\\/]/).filter(Boolean).pop() || raw || '未命名项目'
}

function isAbsolutePath(raw) {
  return path.isAbsolute(raw) || path.win32.isAbsolute(raw) || path.posix.isAbsolute(raw)
}

function sameOrInside(candidate, parent) {
  const childKey = normalizeCwdKey(candidate)
  const parentKey = normalizeCwdKey(parent)
  if (!childKey || !parentKey) return false
  return childKey === parentKey || childKey.startsWith(`${parentKey}/`)
}

function pathSafetyError(rawCwd, userDataDir = '') {
  const normalized = String(rawCwd || '').trim().replace(/\\/g, '/').replace(/\/+$/, '') || '/'
  if (/^[a-zA-Z]:\/?$/.test(normalized) || normalized === '/') {
    return '安全限制：不能把磁盘根目录或文件系统根目录作为编排项目目录'
  }
  const home = os.homedir()
  if (home && normalizeCwdKey(normalized) === normalizeCwdKey(home)) {
    return '安全限制：不能把用户主目录根本身作为编排项目目录；请选择 Home 下的具体项目子目录'
  }
  const windowsSegments = normalized.toLowerCase().split('/').filter(Boolean)
  if (isWindowsPath(rawCwd) || process.platform === 'win32') {
    const blocked = windowsSegments.find(segment => WINDOWS_BLOCKED_SEGMENTS.includes(segment))
    if (blocked) return `安全限制：目标目录位于操作系统或程序安装禁区（${blocked}），请选择普通业务项目目录`
  }
  for (const blockedRoot of POSIX_BLOCKED_ROOTS) {
    if (sameOrInside(normalized, blockedRoot)) {
      return `安全限制：目标目录位于操作系统禁区（${blockedRoot}），请选择普通业务项目目录`
    }
  }
  for (const dirname of PRIVATE_HOME_DIRS) {
    const privateDir = path.join(home, dirname)
    if (sameOrInside(normalized, privateDir)) {
      return `安全限制：目标目录属于私密凭据或 CLI 官方配置目录（~/${dirname}），禁止编排写入`
    }
  }
  if (userDataDir && sameOrInside(normalized, userDataDir)) {
    return '安全限制：目标目录位于 MindCraft 自身用户数据目录，禁止把内部配置当作项目纳管'
  }
  return ''
}

function validateOrchestrationTargetCwd(rawCwd, { allowCreateDir = false, userDataDir = '' } = {}) {
  const original = String(rawCwd ?? '')
  const cwd = original.trim()
  if (!cwd) return { ok: false, error: '目标项目目录不能为空' }
  if (original.includes('\0')) return { ok: false, error: '目标项目目录包含非法空字符（\\0）' }
  if (/^(?:\\\\|\/\/)/.test(cwd)) {
    return { ok: false, error: '安全限制：不支持 UNC 网络共享路径，请先将项目放到本机目录' }
  }
  if (!isAbsolutePath(cwd)) {
    return { ok: false, error: `目标项目目录必须是绝对路径，收到：${cwd}` }
  }
  const normalizedCwd = path.normalize(cwd)
  let safetyError = pathSafetyError(normalizedCwd, userDataDir)
  if (safetyError) return { ok: false, error: safetyError }

  let stat = null
  try { stat = fs.statSync(normalizedCwd) } catch (error) {
    if (error?.code !== 'ENOENT') return { ok: false, error: `无法访问目标目录：${normalizedCwd}（${error?.message || error}）` }
  }
  if (stat) {
    if (!stat.isDirectory()) return { ok: false, error: `目标路径是文件而非目录：${normalizedCwd}` }
    try {
      const realCwd = fs.realpathSync(normalizedCwd)
      safetyError = pathSafetyError(realCwd, userDataDir)
      if (safetyError) return { ok: false, error: safetyError }
    } catch (_) { /* stat 已成功；realpath 不可用时沿用已校验的绝对路径 */ }
    return { ok: true, cwd: normalizedCwd, createdDir: false }
  }

  if (!allowCreateDir) {
    return {
      ok: false,
      error: `目标目录不存在：${normalizedCwd}；若需自动创建新项目文件夹请传 create_dir: true`,
    }
  }
  const root = path.parse(normalizedCwd).root
  if (!root || !fs.existsSync(root)) {
    return { ok: false, error: `目标目录所属盘符或根目录不存在：${root || normalizedCwd}` }
  }
  // 校验最近的已存在祖先，防止经符号链接把新目录写进黑名单真实路径。
  let ancestor = path.dirname(normalizedCwd)
  while (ancestor && ancestor !== path.dirname(ancestor) && !fs.existsSync(ancestor)) ancestor = path.dirname(ancestor)
  if (!ancestor || !fs.existsSync(ancestor)) {
    return { ok: false, error: `目标目录没有可创建的已存在祖先目录：${normalizedCwd}` }
  }
  try {
    safetyError = pathSafetyError(fs.realpathSync(ancestor), userDataDir)
    if (safetyError) return { ok: false, error: safetyError }
    fs.mkdirSync(normalizedCwd, { recursive: true })
    safetyError = pathSafetyError(fs.realpathSync(normalizedCwd), userDataDir)
    if (safetyError) return { ok: false, error: safetyError }
  } catch (error) {
    return { ok: false, error: `自动创建项目目录失败：${normalizedCwd}（${error?.message || error}）` }
  }
  return { ok: true, cwd: normalizedCwd, createdDir: true }
}

function timestampMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 0 && value < 100000000000 ? value * 1000 : value
  }
  const parsed = new Date(value || 0).getTime()
  return Number.isFinite(parsed) ? parsed : 0
}

function panelStateFilesFor(provider, userDataDir) {
  const files = []
  try {
    const declared = provider?.sessionIndex?.panelStateFile
    if (typeof declared === 'function') files.push(declared(userDataDir))
  } catch (_) {}
  try {
    const recent = provider?.homeMetrics?.recentProject
    if (typeof recent?.stateFiles === 'function') files.push(...(recent.stateFiles() || []))
  } catch (_) {}
  return [...new Set(files.filter(Boolean).map(String))]
}

function resolveUserDataDir(userDataDir) {
  if (userDataDir) return String(userDataDir)
  try { return require('../userDataPath').getMindCraftUserDataDir() } catch (_) { return '' }
}

// Cache contract is documented in docs/session-orchestration.md §3.2.1. The cached value
// contains only project summaries; the parsed projects/chats/messages tree is released here.
const PANEL_STATE_CACHE_LIMIT = 16
const panelStateProjectCache = createFileDerivedCache({
  signature: 'mtimeMs+size',
  clone: projects => projects.map(project => ({ ...project })),
})
const panelStateCacheLru = new Map()

function touchPanelStateCache(stateFile) {
  panelStateCacheLru.delete(stateFile)
  panelStateCacheLru.set(stateFile, true)
  while (panelStateCacheLru.size > PANEL_STATE_CACHE_LIMIT) {
    const oldest = panelStateCacheLru.keys().next().value
    panelStateCacheLru.delete(oldest)
    panelStateProjectCache.delete(oldest)
  }
}

function readPanelStateProjects(stateFile, recent) {
  const cached = panelStateProjectCache.get(stateFile)
  if (cached !== null) {
    touchPanelStateCache(stateFile)
    return cached
  }
  try {
    const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
    const projects = (Array.isArray(state?.projects) ? state.projects : []).map(project => {
      let projectName = ''
      try { projectName = String(recent?.projectName?.(project) || project?.name || '').trim() } catch (_) {}
      const chats = Array.isArray(project?.chats) ? project.chats : []
      const updatedAt = Math.max(
        timestampMs(project?.updatedAt || project?.createdAt),
        ...chats.map(chat => timestampMs(chat?.updatedAt || chat?.createdAt)),
      )
      return {
        cwd: String(project?.cwd || ''),
        projectName: projectName || String(project?.name || ''),
        updatedAt,
      }
    })
    panelStateProjectCache.set(stateFile, projects)
    touchPanelStateCache(stateFile)
    return projects.map(project => ({ ...project }))
  } catch (_) {
    panelStateProjectCache.delete(stateFile)
    panelStateCacheLru.delete(stateFile)
    return []
  }
}

const DATABASE_PROJECT_QUERY = `SELECT agent, cwd, MAX(updated_at) AS max_updated
FROM sessions
WHERE cwd IS NOT NULL AND TRIM(cwd) != ''
GROUP BY agent, cwd`

function readDatabaseSessionRows(db) {
  if (typeof db?.exec === 'function') {
    try {
      const result = db.exec(DATABASE_PROJECT_QUERY)
      const table = result?.[0]
      if (!table) return []
      const columns = Array.isArray(table.columns) ? table.columns : []
      const agentIndex = columns.indexOf('agent')
      const cwdIndex = columns.indexOf('cwd')
      const updatedIndex = columns.indexOf('max_updated')
      if (agentIndex < 0 || cwdIndex < 0 || updatedIndex < 0) throw new Error('Unexpected project aggregate shape')
      return (table.values || []).map(row => ({
        agent: row[agentIndex],
        cwd: row[cwdIndex],
        updatedAt: row[updatedIndex],
      }))
    } catch (_) {
      // Older/test adapters may not implement the aggregate shape; retain the DAO fallback.
    }
  }
  try { return require('../db/dao/sessions').listSessions(db) || [] } catch (_) { return [] }
}

async function readDatabaseSessions({ db, userDataDir }) {
  if (db) return readDatabaseSessionRows(db)
  try {
    const { getDb } = require('../db')
    const database = await getDb({ userDataDir })
    if (!database) return []
    return readDatabaseSessionRows(database)
  } catch (_) {
    return []
  }
}

/**
 * 聚合四家面板项目、SQLite 会话 cwd 与本次进程内编排目标。路径只用于分组去重，
 * 对外保留首次发现的真实 cwd 写法，避免 Windows 大小写/斜杠规范化改写用户路径。
 */
async function discoverKnownProjects({
  userDataDir: rawUserDataDir = '',
  providers = null,
  db = null,
  orchestratedTargets = [],
} = {}) {
  const userDataDir = resolveUserDataDir(rawUserDataDir)
  const projects = new Map()
  const add = ({ cwd, projectName = '', provider = '', updatedAt = 0 }) => {
    const rawCwd = String(cwd || '').trim()
    if (!rawCwd) return
    const key = normalizeCwdKey(rawCwd)
    if (!key) return
    let entry = projects.get(key)
    if (!entry) {
      entry = { projectName: String(projectName || '').trim() || projectDisplayName(rawCwd), cwd: rawCwd, providers: [], updatedAt: 0, exists: false }
      projects.set(key, entry)
    }
    if (projectName && (!entry.projectName || entry.projectName === '未命名项目')) entry.projectName = String(projectName).trim()
    if (provider && !entry.providers.includes(provider)) entry.providers.push(provider)
    entry.updatedAt = Math.max(entry.updatedAt || 0, Number(updatedAt) || 0)
  }

  for (const provider of providers || getProviders()) {
    const recent = provider?.homeMetrics?.recentProject
    for (const stateFile of panelStateFilesFor(provider, userDataDir)) {
      const projects = readPanelStateProjects(stateFile, recent)
      for (const project of projects) {
        add({
          cwd: project.cwd,
          projectName: project.projectName,
          provider: provider.id,
          updatedAt: project.updatedAt,
        })
      }
    }
  }

  const sessions = await readDatabaseSessions({ db, userDataDir })
  for (const session of sessions) {
    add({ cwd: session?.cwd, projectName: projectDisplayName(session?.cwd), provider: session?.agent, updatedAt: timestampMs(session?.updatedAt) })
  }
  for (const target of Array.isArray(orchestratedTargets) ? orchestratedTargets : orchestratedTargets?.values?.() || []) {
    add({ cwd: target?.cwd, projectName: target?.projectName, provider: target?.provider, updatedAt: target?.updatedAt || target?.lastAt })
  }

  const output = [...projects.values()]
  for (const entry of output) {
    try { entry.exists = fs.statSync(entry.cwd).isDirectory() } catch (_) { entry.exists = false }
    entry.providers.sort()
  }
  output.sort((left, right) => (right.updatedAt || 0) - (left.updatedAt || 0) || left.projectName.localeCompare(right.projectName))
  return output
}

function projectCandidates(projects) {
  return projects.map(project => ({ projectName: project.projectName, cwd: project.cwd, providers: project.providers }))
}

async function resolveTargetProjectCwd({
  currentCwd = '', project = '', cwd = '', createDir = false,
  userDataDir = '', providers = null, db = null, orchestratedTargets = [],
} = {}) {
  const rawProject = String(project || '').trim()
  const rawCwd = String(cwd || '').trim()
  if (!rawProject && !rawCwd) {
    return { ok: true, cwd: String(currentCwd || ''), projectName: projectDisplayName(currentCwd), isCrossProject: false, createdDir: false }
  }
  const discoveryOptions = { userDataDir, providers, db, orchestratedTargets }
  const explicitCwd = rawCwd || (rawProject && isAbsolutePath(rawProject) ? rawProject : '')
  if (explicitCwd) {
    const validated = validateOrchestrationTargetCwd(explicitCwd, { allowCreateDir: Boolean(createDir), userDataDir })
    if (!validated.ok) return validated
    return {
      ...validated,
      projectName: projectDisplayName(validated.cwd),
      isCrossProject: normalizeCwdKey(validated.cwd) !== normalizeCwdKey(currentCwd),
    }
  }

  const knownProjects = await discoverKnownProjects(discoveryOptions)
  const query = rawProject.toLowerCase()
  const matchers = [
    list => list.filter(item => String(item.projectName || '').trim().toLowerCase() === query),
    list => list.filter(item => String(item.projectName || '').trim().toLowerCase().startsWith(query)),
    list => list.filter(item => `${item.projectName || ''} ${item.cwd || ''}`.toLowerCase().includes(query)),
  ]
  let matches = []
  for (const match of matchers) {
    matches = match(knownProjects)
    if (matches.length) break
  }
  if (matches.length === 1) {
    const selected = matches[0]
    const validated = validateOrchestrationTargetCwd(selected.cwd, { allowCreateDir: Boolean(createDir), userDataDir })
    if (!validated.ok) return validated
    return {
      ...validated,
      projectName: selected.projectName,
      isCrossProject: normalizeCwdKey(validated.cwd) !== normalizeCwdKey(currentCwd),
    }
  }
  if (matches.length > 1) {
    return {
      ok: false,
      error: `项目 "${rawProject}" 命中 ${matches.length} 个候选，请改传更完整项目名或绝对路径 cwd`,
      candidates: projectCandidates(matches),
    }
  }
  return {
    ok: false,
    error: `未找到已知项目 "${rawProject}"；可改传绝对路径 cwd（新目录同时传 create_dir: true）`,
    candidates: projectCandidates(knownProjects.slice(0, 20)),
  }
}

module.exports = {
  discoverKnownProjects,
  normalizeCwdKey,
  projectDisplayName,
  resolveTargetProjectCwd,
  validateOrchestrationTargetCwd,
}
