const fs = require('fs')
const path = require('path')

const { listFiles } = require('./localSearch')

const MARKDOWN_EXTENSIONS = new Set(['.md', '.markdown', '.mdx'])
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.avif'])
const TEXT_EXTENSIONS = new Set([
  '.txt',
  '.log',
  '.js',
  '.cjs',
  '.mjs',
  '.jsx',
  '.ts',
  '.tsx',
  '.vue',
  '.json',
  '.css',
  '.scss',
  '.sass',
  '.less',
  '.html',
  '.htm',
  '.xml',
  '.yml',
  '.yaml',
  '.py',
  '.java',
  '.c',
  '.cc',
  '.cpp',
  '.h',
  '.hpp',
  '.sh',
  '.ps1',
  '.bat',
  '.cmd',
  '.sql',
  '.toml',
  '.ini',
  '.conf',
  '.env',
  '.cfg',
  '.properties',
  '.php',
  '.rb',
  '.go',
  '.rs',
  '.kt',
  '.kts',
  '.swift',
  '.dart',
  '.lua',
  '.r',
  '.scala',
  '.cs',
  '.erl',
  '.hrl',
  '.ex',
  '.exs',
  '.clj',
  '.cljs',
  '.edn',
  '.hs',
  '.groovy',
  '.gradle',
  '.tf',
  '.tfvars',
  '.proto',
  '.graphql',
  '.gql',
  '.csv',
  '.rst',
  '.svg',
  '.lock',
])

function normalizeCandidate(rawText = '') {
  return String(rawText || '')
    .trim()
    .replace(/^[`'\u201c\u201d\u2018\u2019]+|[`'\u201c\u201d\u2018\u2019]+$/g, '')
    .replace(/^file:\/\/\/?/i, '')
    .replace(/[)>.,;:\u3002\uff0c\uff1b\uff1a\u3001\uff09\u3011\u300b]+$/g, '')
    // \u884c\u53f7/\u5217\u53f7\u540e\u7f00\uff08app.js:42 / app.js:42:10 / app.js:42-58\uff09\uff1a
    // renderer \u5df2\u5265\u79bb\uff0c\u6b64\u5904\u515c\u5e95 \u2014\u2014 \u4efb\u4f55\u8c03\u7528\u65b9\u5e26\u884c\u53f7\u8fdb\u6765\u4e5f\u80fd\u6b63\u786e\u89e3\u6790\u5230\u6587\u4ef6
    .replace(/:\d{1,7}(?::\d{1,7})?(?:-\d{1,7})?$/, '')
}

function isAbsoluteFilePath(value = '') {
  const candidate = String(value || '').trim()
  if (!candidate) return false
  if (/^file:\/\//i.test(candidate)) return true
  if (/^\/[a-zA-Z]:[\\/]/.test(candidate)) return true
  // Windows absolute path (D:\) / UNC (\\server) / Unix absolute path (/home/...)
  return /^[a-zA-Z]:[\\/]/.test(candidate) || candidate.startsWith('\\\\') || /^\/(?!\/)./.test(candidate)
}

function normalizeForSearch(value = '') {
  return String(value || '').replace(/\\/g, '/')
}

function pickFallbackMatches(files = [], candidate = '') {
  const normalizedCandidate = normalizeForSearch(candidate).toLowerCase()
  if (!normalizedCandidate) return []
  return (Array.isArray(files) ? files : []).filter((file) => {
    const normalizedFile = normalizeForSearch(file).toLowerCase()
    return normalizedFile === normalizedCandidate || normalizedFile.endsWith(`/${normalizedCandidate}`)
  })
}

/**
 * rg --files 只返回文件路径，文件夹候选（docs/hmi-engine/widgets-basic）永远
 * 不等于任何文件路径 —— 按"文件位于候选目录之下"（路径段包含）推导候选目录的
 * 相对路径。多个文件落在同一候选目录时去重为一个。
 */
function pickDirectoryFallbackMatches(files = [], candidate = '') {
  const normalizedCandidate = normalizeForSearch(candidate).replace(/^\/+/, '').toLowerCase()
  if (!normalizedCandidate) return []
  const dirs = new Set()
  for (const file of Array.isArray(files) ? files : []) {
    const forward = normalizeForSearch(file)
    const lower = forward.toLowerCase()
    if (lower.startsWith(`${normalizedCandidate}/`)) {
      dirs.add(forward.slice(0, normalizedCandidate.length))
      continue
    }
    const idx = lower.indexOf(`/${normalizedCandidate}/`)
    if (idx >= 0) {
      // 保留候选目录的完整前缀：`app/docs/…` 里的 `docs/…` 应推导出
      // `app/docs/…`，而不是截掉 `app/` 前缀。
      dirs.add(forward.slice(0, idx + 1 + normalizedCandidate.length))
    }
  }
  return [...dirs]
}

/**
 * Unix 风格根相对路径（/docs/…）：Windows 上 path.resolve(base, '/docs') 会
 * 丢弃 base 解析到盘符根，workspace/cwd 相对拼接永远落空。追加去斜杠变体，
 * 让 `/docs/hmi-engine/widgets-basic` 也能命中 `<workspace>/docs/…`。
 */
function stripRootRelativeVariants(candidate = '') {
  const value = String(candidate || '')
  if (/^\/(?!\/)/.test(value)) return [value, value.slice(1)]
  return [value]
}

function uniqueList(values = []) {
  return [...new Set(values)]
}

function toAbsoluteIfExists(candidatePath, pathExists) {
  if (!candidatePath) return ''
  const normalizedInput = String(candidatePath || '').replace(/^\/([a-zA-Z]:[\\/])/, '$1')
  const resolved = path.normalize(normalizedInput)
  return pathExists(resolved) ? resolved : ''
}

function isPathInside(parent, child) {
  if (!parent || !child) return false
  const parentResolved = path.resolve(parent)
  const childResolved = path.resolve(child)
  const relative = path.relative(parentResolved, childResolved)
  return relative === '' || (!!relative && !relative.startsWith('..') && !path.isAbsolute(relative))
}

function realpathIfExists(filePath, realpath = fs.realpathSync.native) {
  try {
    return realpath(filePath)
  } catch (_) {
    return ''
  }
}

function isRealPathInside(parent, child, realpath = fs.realpathSync.native) {
  const parentReal = realpathIfExists(parent, realpath)
  const childReal = realpathIfExists(child, realpath)
  if (!parentReal || !childReal) return false
  return isPathInside(parentReal, childReal)
}

function isAgentMessageSource(source = '') {
  return String(source || '') === 'agent-message'
}

// 行号引用上限：与 renderer PATH_LINE_SUFFIX_RE 的 \d{1,7} 一致。
const MAX_LINE_NUMBER = 9_999_999

/**
 * 兜底提取 rawText 尾部行号后缀（renderer 未显式传 line 的调用方）。
 * 必须在 normalizeCandidate strip 之前对原文执行；与 renderer
 * splitLocalPathLineSuffix 同语义（match.index>0 排除 `D:42` 纯盘符形态）。
 */
function extractCandidateLine(rawText = '') {
  const text = String(rawText || '')
    .trim()
    .replace(/^[`'“”‘’]+|[`'“”‘’]+$/g, '')
  const match = text.match(/:(\d{1,7})(?::(\d{1,7}))?(?:-\d{1,7})?$/)
  if (!match || match.index === 0) return 0
  return Math.min(Number(match[1]) || 0, MAX_LINE_NUMBER)
}

/** 行号提示归一化：整数 1..MAX_LINE_NUMBER，否则 0（0 = 无行号）。 */
function normalizeLineHint(value) {
  const n = Math.floor(Number(value))
  return Number.isFinite(n) && n >= 1 && n <= MAX_LINE_NUMBER ? n : 0
}

function isAgentAbsolutePathAllowed(filePath, workspaceRoot, cwd, realpath = fs.realpathSync.native) {
  return [workspaceRoot, cwd].some(base => base && isRealPathInside(base, filePath, realpath))
}

/**
 * Windows 上 shell.openPath 会"直接执行"的扩展名：.exe/.msi 起安装执行，
 * .hta/.vbs/.wsf 起脚本宿主，.lnk/.url 跳转任意目标，.reg 改注册表……
 * 消息里的路径属于 LLM 输出，一键拉起可执行文件等于把执行权交给提示注入。
 * 文本/MD 扩展名走应用内只读查看器（只展示不执行），天然不在列。
 */
const SHELL_EXECUTABLE_EXTENSIONS = new Set([
  '.exe', '.msi', '.msp', '.mst', '.msc', '.msu', '.com', '.scr', '.pif',
  '.cpl', '.hta', '.jar', '.lnk', '.url', '.vbs', '.vbe', '.jse', '.wsf',
  '.wsh', '.ws', '.reg', '.chm', '.appx', '.msix', '.appinstaller',
  '.diagcab', '.gadget',
])

/**
 * 网络路径候选（\\server\share… 或 //server/…）：对不可信主机发起 SMB
 * 探测（哪怕只是 existsSync）就会触发 NTLM 认证握手泄露 —— 消息源候选
 * 必须在任何文件系统访问之前拦截。
 */
function isNetworkPathCandidate(candidate = '') {
  const value = String(candidate || '').trim()
  return value.startsWith('\\\\') || value.startsWith('//')
}

function joinIfPresent(baseDir, relativePath, pathExists) {
  if (!baseDir || !relativePath) return ''
  return toAbsoluteIfExists(path.resolve(baseDir, relativePath), pathExists)
}

async function resolveCandidatePath({
  rawText,
  workspaceRoot,
  cwd,
  pathExists = fs.existsSync,
  searchFiles = listFiles,
} = {}) {
  const candidate = normalizeCandidate(rawText)
  if (!candidate) {
    return { ok: false, reason: 'empty-candidate', matches: [] }
  }

  const absoluteCandidate = isAbsoluteFilePath(candidate)
    ? toAbsoluteIfExists(candidate, pathExists)
    : ''
  if (absoluteCandidate) {
    return {
      ok: true,
      filePath: absoluteCandidate,
      matchType: 'absolute',
      rawText: candidate,
    }
  }

  // workspace/cwd 相对拼接：带 `/docs/…` 根相对斜杠的候选补一个去斜杠变体
  // （Windows path.resolve 语义兜底），优先原样、再去斜杠。
  const joinVariants = stripRootRelativeVariants(candidate)
  for (const [base, matchType] of [[workspaceRoot, 'workspace-relative'], [cwd, 'cwd-relative']]) {
    for (const variant of joinVariants) {
      const joined = joinIfPresent(base, variant, pathExists)
      if (joined) {
        return {
          ok: true,
          filePath: joined,
          matchType,
          rawText: candidate,
        }
      }
    }
  }

  const searchBase = workspaceRoot || cwd || process.cwd()
  // 后备搜索匹配同样带上去斜杠变体（'/docs/…' 带斜杠永远匹配不到相对路径）。
  const fallbackVariants = joinVariants.length > 1 ? [joinVariants[1], joinVariants[0]] : joinVariants
  const collectFallbackMatches = async (noIgnore) => {
    let allFiles = []
    try {
      const searchResult = await searchFiles({
        cwd: searchBase,
        query: normalizeForSearch(candidate),
        maxResults: 20,
        noIgnore,
      })
      allFiles = Array.isArray(searchResult?.files) ? searchResult.files : []
    } catch (_) {
      allFiles = []
    }
    return {
      fileMatches: uniqueList(fallbackVariants.flatMap((variant) => pickFallbackMatches(allFiles, variant))),
      // 文件级匹配之外按目录推导：候选是文件夹时，其下文件能反推目录位置。
      dirMatches: uniqueList(fallbackVariants.flatMap((variant) => pickDirectoryFallbackMatches(allFiles, variant))),
    }
  }

  // rg --files 默认尊重 .gitignore/.ignore —— 生成物目录（文档站产物、构建输出）
  // 常被忽略文件挡住。首轮落空后用 --no-ignore 再兜一次底；首轮有结果就不重试
  //（避免大仓库里 node_modules 之类未忽略垃圾涌入稀释 5000 条枚举上限）。
  let matches = await collectFallbackMatches(false)
  if (!matches.fileMatches.length && !matches.dirMatches.length) {
    matches = await collectFallbackMatches(true)
  }
  const { fileMatches, dirMatches } = matches

  if (fileMatches.length === 1) {
    return {
      ok: true,
      filePath: path.resolve(searchBase, fileMatches[0]),
      matchType: 'rg-fallback',
      rawText: candidate,
    }
  }

  if (fileMatches.length > 1) {
    return {
      ok: false,
      reason: 'multiple-matches',
      matches: fileMatches,
      rawText: candidate,
    }
  }

  if (dirMatches.length === 1) {
    return {
      ok: true,
      filePath: path.resolve(searchBase, dirMatches[0]),
      matchType: 'rg-directory-fallback',
      rawText: candidate,
    }
  }

  if (dirMatches.length > 1) {
    return {
      ok: false,
      reason: 'multiple-matches',
      matches: dirMatches,
      rawText: candidate,
    }
  }

  return {
    ok: false,
    reason: 'not-found',
    matches: [],
    rawText: candidate,
    // 告诉 renderer 实际查找的范围；空串 = 会话没有 workspace/cwd 上下文
    searchBase: workspaceRoot || cwd || '',
  }
}

function inferOpenMode(filePath = '') {
  const ext = path.extname(String(filePath || '')).toLowerCase()
  if (MARKDOWN_EXTENSIONS.has(ext)) return 'mdViewer'
  if (TEXT_EXTENSIONS.has(ext)) return 'textViewer'
  if (IMAGE_EXTENSIONS.has(ext)) return 'imageViewer'
  return 'system-default'
}

/**
 * 目录一律按 system-default 打开（shell.openPath 直接在资源管理器中打开该文件夹），
 * 避免 `xxx.md/` 这类带扩展名的目录名被 inferOpenMode 误路由进 mdViewer。
 */
function statIsDirectoryAtPath(filePath, pathExists, statPath) {
  try {
    if (!filePath || !pathExists(filePath)) return false
    return Boolean(statPath(filePath)?.isDirectory?.())
  } catch (_) {
    return false
  }
}

async function openDocumentCandidate({
  rawText,
  workspaceRoot,
  cwd,
  source = '',
  line = 0,
  pathExists = fs.existsSync,
  searchFiles = listFiles,
  openMdPayload,
  openWithDefault,
  realpath = fs.realpathSync.native,
  statPath = fs.statSync,
} = {}) {
  const fromAgent = isAgentMessageSource(source)
  // 消息源网络路径：连 existsSync 都不能碰（SMB 探测即触发 NTLM 握手泄露），
  // 必须在 resolveCandidatePath 内部任何 pathExists 之前拦截。
  const normalizedText = normalizeCandidate(rawText)
  if (fromAgent && isNetworkPathCandidate(normalizedText)) {
    return { ok: false, reason: 'blocked-network-path', matches: [], rawText: normalizedText }
  }
  const resolved = await resolveCandidatePath({
    rawText,
    workspaceRoot,
    cwd,
    pathExists,
    searchFiles,
  })

  if (!resolved.ok) return resolved
  if (
    fromAgent &&
    resolved.matchType === 'absolute' &&
    !isAgentAbsolutePathAllowed(resolved.filePath, workspaceRoot, cwd, realpath)
  ) {
    // 工作区外绝对路径不再一刀切拦截（beta.6 实测反馈：agent 写到 D:\tmp
    // 的产出物截图点开被拦，"工作区外"本身不是风险 —— agent 本就有全盘
    // 读写权，拦用户查看没有意义）。只拦"点击即执行"：shell.openPath 对
    // 可执行扩展名会直接运行。目录（资源管理器）、文本/MD（应用内只读
    // 查看器）、普通文件（系统默认打开方式）均放行；UNC 已在解析前拦截。
    const isDirectory = statIsDirectoryAtPath(resolved.filePath, pathExists, statPath)
    const ext = path.extname(String(resolved.filePath || '')).toLowerCase()
    if (!isDirectory && SHELL_EXECUTABLE_EXTENSIONS.has(ext)) {
      return {
        ok: false,
        reason: 'blocked-executable-file',
        filePath: resolved.filePath,
        matchType: resolved.matchType,
        rawText: resolved.rawText,
      }
    }
  }

  const openMode = statIsDirectoryAtPath(resolved.filePath, pathExists, statPath)
    ? 'system-default'
    : inferOpenMode(resolved.filePath)
  if (openMode === 'mdViewer' || openMode === 'textViewer' || openMode === 'imageViewer') {
    if (typeof openMdPayload === 'function') {
      let size = 0
      try {
        const stat = pathExists(resolved.filePath) ? fs.statSync(resolved.filePath) : null
        size = stat?.size || 0
      } catch (_) {}
      // 行号引用（app.js:42）：显式参数优先，rawText 尾部后缀兜底（normalizeCandidate
      // strip 之前对原文提取）；0 = 无行号，viewer 侧零值不触发定位。
      const targetLine = normalizeLineHint(line) || extractCandidateLine(rawText)
      await openMdPayload({
        name: path.basename(resolved.filePath),
        filePath: resolved.filePath,
        openMode,
        size,
        source: 'document-candidate',
        line: targetLine,
      })
    }
    return {
      ok: true,
      filePath: resolved.filePath,
      matchType: resolved.matchType,
      openMode,
      rawText: resolved.rawText,
    }
  }

  const shellResult = typeof openWithDefault === 'function'
    ? await openWithDefault(resolved.filePath)
    : ''

  return {
    ok: !shellResult,
    filePath: resolved.filePath,
    matchType: resolved.matchType,
    openMode,
    shellResult: shellResult || '',
    rawText: resolved.rawText,
  }
}

/**
 * 路径右键菜单动作：复制文件路径 / 复制文件 / 打开所在文件夹。
 * 与 openDocumentCandidate 共用 resolveCandidatePath 的解析与错误语义；
 * UNC 门同样在任何文件系统触碰之前拦截（resolve 内部会 existsSync）。
 * 不适用可执行文件黑名单门：复制/定位不会执行文件。
 */
async function runDocumentCandidateAction({
  rawText,
  workspaceRoot,
  cwd,
  source = '',
  action = '',
  pathExists = fs.existsSync,
  searchFiles = listFiles,
  resolveCandidate = null,
  writeClipboardText = null,
  showItemInFolder = null,
  copyFilesToClipboard = null,
} = {}) {
  const fromAgent = isAgentMessageSource(source)
  const normalizedText = normalizeCandidate(rawText)
  if (!normalizedText) {
    return { ok: false, reason: 'empty-candidate', matches: [] }
  }
  if (fromAgent && isNetworkPathCandidate(normalizedText)) {
    return { ok: false, reason: 'blocked-network-path', matches: [], rawText: normalizedText }
  }
  const resolve = typeof resolveCandidate === 'function' ? resolveCandidate : resolveCandidatePath
  const resolved = await resolve({ rawText, workspaceRoot, cwd, pathExists, searchFiles })
  if (!resolved?.ok) return resolved

  const filePath = resolved.filePath
  if (action === 'copy-path') {
    if (typeof writeClipboardText === 'function') await writeClipboardText(filePath)
    return { ok: true, action, filePath, matchType: resolved.matchType, rawText: resolved.rawText }
  }
  if (action === 'copy-file') {
    if (typeof copyFilesToClipboard !== 'function') {
      return { ok: false, reason: 'unsupported-platform', filePath }
    }
    const result = await copyFilesToClipboard([filePath])
    if (!result?.ok) {
      return {
        ok: false,
        reason: result?.reason || 'copy-file-failed',
        error: result?.error || '',
        filePath,
      }
    }
    return { ok: true, action, filePath, matchType: resolved.matchType, rawText: resolved.rawText }
  }
  if (action === 'reveal-in-folder') {
    if (typeof showItemInFolder === 'function') showItemInFolder(filePath)
    return { ok: true, action, filePath, matchType: resolved.matchType, rawText: resolved.rawText }
  }
  return { ok: false, reason: 'unknown-action', filePath }
}

module.exports = {
  resolveCandidatePath,
  inferOpenMode,
  openDocumentCandidate,
  runDocumentCandidateAction,
  __test__: {
    normalizeCandidate,
    isAbsoluteFilePath,
    isPathInside,
    isRealPathInside,
    isAgentAbsolutePathAllowed,
    isNetworkPathCandidate,
    resolveCandidatePath,
    inferOpenMode,
    pickFallbackMatches,
    pickDirectoryFallbackMatches,
    stripRootRelativeVariants,
    extractCandidateLine,
    normalizeLineHint,
  },
}
