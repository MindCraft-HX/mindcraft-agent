import { resolveToolMeta } from '../tools/toolMeta.js'
import { buildFileChangeDiffLines, getFileChangeOpenPath } from './fileChangeDiff.mjs'

export const WORKBENCH_CATEGORIES = Object.freeze(['all', 'think', 'read', 'edit', 'cmd', 'other'])
export const DEFAULT_TOOL_WORKBENCH_SORT_ORDER = 'desc'
export const DEFAULT_TOOL_DISPLAY_MODE = 'workbench'

const EDIT_GROUPS = new Set(['write', 'edit', 'change'])
const READ_GROUPS = new Set(['read', 'search'])
const HIGH_LEVEL_DETAIL_KINDS = new Set(['orchestrator', 'agent', 'plan', 'question'])

export function normalizeToolWorkbenchSortOrder(value) {
  return value === 'asc' ? 'asc' : DEFAULT_TOOL_WORKBENCH_SORT_ORDER
}

export function normalizeToolDisplayMode(value) {
  return value === 'classic' ? 'classic' : DEFAULT_TOOL_DISPLAY_MODE
}

export function resolveWorkbenchToolMeta(msg) {
  return resolveToolMeta({
    toolName: msg?.toolName,
    rawType: msg?.rawType,
    activityLabel: msg?.activityLabel,
    serverName: msg?.serverName,
    mcpToolName: msg?.mcpToolName,
    text: msg?.text,
  })
}

export function isWorkbenchSingleMessage(msg, meta = null) {
  if (!msg || msg.role !== 'tool') return true
  const protocolType = String(msg.toolName || msg.rawType || '').trim().toLowerCase()
  if (protocolType === 'error') return true
  const resolved = meta || resolveWorkbenchToolMeta(msg)
  return HIGH_LEVEL_DETAIL_KINDS.has(resolved.detailKind) || resolved.group === 'agent'
}

export function getWorkbenchCategory(meta) {
  if (meta?.group === 'think' || meta?.detailKind === 'think') return 'think'
  if (READ_GROUPS.has(meta?.group)) return 'read'
  if (EDIT_GROUPS.has(meta?.group)) return 'edit'
  if (meta?.group === 'terminal') return 'cmd'
  return 'other'
}

function firstText(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim()
    if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  }
  return ''
}

function readToolInput(msg) {
  const candidates = [
    msg?.input,
    msg?.args,
    msg?.arguments,
    msg?.parameters,
    msg?.toolInput,
    msg?._input,
    msg?._diffInput,
    msg?.text,
  ]
  for (const candidate of candidates) {
    if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) return candidate
    if (typeof candidate !== 'string') continue
    const text = candidate.trim()
    if (!text.startsWith('{') || text.length > 32768) continue
    try {
      const parsed = JSON.parse(text)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
    } catch (_) {
      // Tool text is not necessarily JSON; direct message fields remain authoritative.
    }
  }
  return {}
}

export function getWorkbenchFileChanges(msg) {
  if (Array.isArray(msg?._fileChanges)) return msg._fileChanges.filter(Boolean)
  if (msg?._fileChanges && typeof msg._fileChanges === 'object') return [msg._fileChanges]
  return []
}

function getFileChangePath(change) {
  return firstText(change?.move_path, change?.movePath, change?.path, change?.filePath, change?.file_path)
}

export function basename(filePath) {
  const normalized = String(filePath || '').trim().replace(/[\\/]+$/, '')
  if (!normalized) return ''
  return normalized.split(/[\\/]/).pop() || normalized
}

function firstCommandLine(value) {
  for (const line of String(value || '').split(/\r?\n/)) {
    const command = line.trim()
    if (command) return command
  }
  return ''
}

function readShellToken(source, start) {
  let cursor = start
  while (cursor < source.length && /\s/.test(source[cursor])) cursor += 1
  if (cursor >= source.length) return null
  const quote = source[cursor] === '"' || source[cursor] === "'" ? source[cursor] : ''
  if (!quote) {
    const end = source.slice(cursor).search(/\s/)
    const tokenEnd = end < 0 ? source.length : cursor + end
    return { value: source.slice(cursor, tokenEnd), end: tokenEnd }
  }
  const valueStart = cursor + 1
  const closing = source.indexOf(quote, valueStart)
  if (closing < 0) return null
  return { value: source.slice(valueStart, closing), end: closing + 1 }
}

function hasReasonableOuterQuotes(command, quote) {
  for (let index = 1; index < command.length - 1; index += 1) {
    if (command[index] !== quote) continue
    let backslashes = 0
    for (let cursor = index - 1; cursor >= 0 && command[cursor] === '\\'; cursor -= 1) backslashes += 1
    if (backslashes % 2 === 0) return false
  }
  return true
}

function cleanShellPayload(payload) {
  let command = String(payload || '').trim()
  const quote = command[0]
  if (
    command.length >= 2
    && (quote === '"' || quote === "'")
    && command.at(-1) === quote
    && hasReasonableOuterQuotes(command, quote)
  ) {
    command = command.slice(1, -1).trim()
    if (quote === '"') command = command.replace(/\\"/g, '"')
  }
  return firstCommandLine(command)
}

/**
 * Return the useful first command line without executing or otherwise interpreting it.
 * Only the short workbench label uses this projection; fullLabel retains the raw command.
 */
export function stripShellCommandWrapper(rawCommand) {
  const source = String(rawCommand || '').trim()
  if (!source) return ''
  const executable = readShellToken(source, 0)
  if (!executable) return firstCommandLine(source)
  const executableName = executable.value.split(/[\\/]+/).pop()?.toLowerCase() || ''
  const shell = ['powershell', 'powershell.exe', 'pwsh', 'pwsh.exe'].includes(executableName)
    ? 'powershell'
    : ['cmd', 'cmd.exe'].includes(executableName)
      ? 'cmd'
      : ['sh', 'bash', 'zsh'].includes(executableName)
        ? 'posix'
        : ''
  if (!shell) return firstCommandLine(source)

  let cursor = executable.end
  while (cursor < source.length) {
    const token = readShellToken(source, cursor)
    if (!token) break
    cursor = token.end
    const option = token.value.toLowerCase()
    const isCommandOption = shell === 'powershell'
      ? /^(?:-{1,2}|\/)(?:command|c)$/.test(option)
      : shell === 'cmd'
        ? option === '/c'
        : /^-[a-z]*c[a-z]*$/.test(option)
    if (isCommandOption) return cleanShellPayload(source.slice(cursor))

    const isOption = shell === 'cmd' ? option.startsWith('/') : option.startsWith('-')
    if (!isOption) return firstCommandLine(source)
    if (shell === 'powershell' && /^(?:-{1,2}|\/)(?:executionpolicy|ep)$/.test(option)) {
      const policy = readShellToken(source, cursor)
      if (!policy) break
      cursor = policy.end
    }
  }
  return firstCommandLine(source)
}

function resolveLabels(msg, meta, category) {
  if (category === 'think') {
    const normalized = String(msg?.text || '').replace(/\s+/g, ' ').trim()
    const firstLine = String(msg?.text || '').split(/\r?\n/).map(line => line.replace(/\s+/g, ' ').trim()).find(Boolean) || ''
    return {
      shortLabel: (firstLine || '思考过程').slice(0, 72),
      fullLabel: (normalized || '思考过程').slice(0, 160),
    }
  }

  const input = readToolInput(msg)
  const fileChanges = getWorkbenchFileChanges(msg)
  const changePaths = fileChanges.map(getFileChangePath).filter(Boolean)

  if (category === 'cmd') {
    const command = firstText(
      msg?.bashCmd,
      msg?.command,
      msg?.commandLine,
      input.command,
      input.cmd,
      input.commandLine,
      input.shell_command,
    )
    if (command) {
      return {
        shortLabel: stripShellCommandWrapper(command) || meta.label,
        fullLabel: command,
      }
    }
  }

  if (meta?.group === 'search') {
    const pattern = firstText(msg?.pattern, msg?.query, input.pattern, input.query, input.glob, input.file_pattern)
    if (pattern) {
      const searchPath = firstText(msg?.searchPath, input.path, input.directory, input.cwd)
      return {
        shortLabel: `"${pattern}"`,
        fullLabel: searchPath ? `${pattern} · ${searchPath}` : pattern,
      }
    }
  }

  const messageFilePaths = typeof msg?.filePath === 'string'
    ? msg.filePath.split(/\r?\n/).map(value => value.trim()).filter(Boolean)
    : []
  const allPaths = changePaths.length ? changePaths : messageFilePaths
  const filePath = firstText(
    allPaths[0],
    msg?.filePath,
    input.file_path,
    input.filePath,
    input.path,
  )
  if (filePath) {
    const extraCount = Math.max(0, allPaths.length - 1)
    return {
      shortLabel: `${basename(filePath)}${extraCount ? ` +${extraCount}` : ''}`,
      fullLabel: allPaths.length > 1 ? allPaths.join('\n') : filePath,
    }
  }

  const toolName = firstText(
    msg?.mcpToolName,
    input.skill,
    meta?.overrideLabel,
    meta?.label,
    msg?.toolName,
    msg?.rawType,
    'tool',
  )
  return { shortLabel: toolName, fullLabel: toolName }
}

export function resolveWorkbenchStepOpenPath(msg) {
  const fileChanges = getWorkbenchFileChanges(msg)
  if (fileChanges.length) {
    for (const change of fileChanges) {
      const openPath = getFileChangeOpenPath(change)
      if (openPath) return openPath
    }
    return ''
  }
  return typeof msg?.filePath === 'string'
    ? msg.filePath.split(/\r?\n/, 1)[0].trim()
    : ''
}

function countDiffLines(diffLines) {
  let added = 0
  let deleted = 0
  for (const line of Array.isArray(diffLines) ? diffLines : []) {
    if (typeof line === 'string') {
      if (line.startsWith('+') && !line.startsWith('+++')) added += 1
      else if (line.startsWith('-') && !line.startsWith('---')) deleted += 1
      continue
    }
    if (!line || typeof line !== 'object') continue
    if (line.type === 'hunk') {
      added += Array.isArray(line.add) ? line.add.length : 0
      deleted += Array.isArray(line.del) ? line.del.length : 0
      continue
    }
    const type = String(line.type || line.kind || '').toLowerCase()
    if (['add', 'added', 'insert', 'inserted'].includes(type)) added += 1
    else if (['del', 'delete', 'deleted', 'remove', 'removed'].includes(type)) deleted += 1
    else {
      const text = firstText(line.text, line.content, line.prefix)
      if (text.startsWith('+') && !text.startsWith('+++')) added += 1
      else if (text.startsWith('-') && !text.startsWith('---')) deleted += 1
    }
  }
  return { added, deleted }
}

function addDiffStat(target, stat) {
  target.added += stat.added
  target.deleted += stat.deleted
}

export function getMessageDiffStat(msg, meta = null) {
  const resolved = meta || resolveWorkbenchToolMeta(msg)
  if (getWorkbenchCategory(resolved) !== 'edit') return null

  const stat = { added: 0, deleted: 0 }
  const toolType = String(msg?.rawType || msg?.toolName || '').trim().toLowerCase()
  const fileChanges = getWorkbenchFileChanges(msg)
  const preferFileChanges = fileChanges.length > 0 && ['file_change', 'apply_patch'].includes(toolType)

  if (!preferFileChanges && Array.isArray(msg?.diffLines) && msg.diffLines.length) {
    return countDiffLines(msg.diffLines)
  }

  if (fileChanges.length) {
    for (const change of fileChanges) {
      addDiffStat(stat, countDiffLines(buildFileChangeDiffLines(change).diffLines))
    }
    return stat
  }

  return Array.isArray(msg?.diffLines) ? countDiffLines(msg.diffLines) : stat
}

export function getWorkbenchStepStatus(msg) {
  const status = String(msg?.status || '').trim().toLowerCase()
  if (status === 'pending' || status === 'running' || status === 'denied') return status
  if (status === 'error' || status === 'failed' || msg?.toolError || msg?.isError) return 'error'
  return 'done'
}

// Owner: this module. Key: message object; source of truth: tab.messages.
// Invalidation: lightweight scalar signature; lifetime: WeakMap/GC; values are read-only.
// Positional fields deliberately stay outside the cache so inserting a preceding step never
// invalidates JSON/Diff derivation for messages that themselves did not change.
const workbenchStepDerivedCache = new WeakMap()

function fileChangesSignature(fileChanges) {
  if (!fileChanges || typeof fileChanges !== 'object') return ''
  const changes = Array.isArray(fileChanges) ? fileChanges : [fileChanges]
  return changes.map(change => [
    firstText(change?.move_path, change?.movePath, change?.path, change?.filePath, change?.file_path),
    firstText(change?.operation, change?.kind, change?.type),
    typeof change?.unified_diff === 'string' ? change.unified_diff.length : 0,
    typeof change?.diff === 'string' ? change.diff.length : 0,
    Array.isArray(change?.diffLines) ? change.diffLines.length : 0,
    typeof change?.oldContent === 'string' ? change.oldContent.length : 0,
    typeof change?.newContent === 'string' ? change.newContent.length : 0,
  ]).map(parts => parts.join(':')).join('|')
}

function workbenchStepSignature(msg) {
  return JSON.stringify([
    msg?.toolName || '', msg?.rawType || '', msg?.activityLabel || '',
    msg?.serverName || '', msg?.mcpToolName || '', msg?.status || '',
    msg?.filePath || '', msg?.bashCmd || '', msg?.command || '', msg?.commandLine || '',
    msg?.pattern || '', msg?.query || '', msg?.searchPath || '',
    (msg?.text || '').length,
    Array.isArray(msg?.diffLines) ? msg.diffLines.length : 0,
    fileChangesSignature(msg?._fileChanges),
    Boolean(msg?.toolError), Boolean(msg?.isError),
  ])
}

function resolveCachedWorkbenchToolMeta(msg) {
  if (!msg || (typeof msg !== 'object' && typeof msg !== 'function')) return resolveWorkbenchToolMeta(msg)
  const cached = workbenchStepDerivedCache.get(msg)
  if (cached?.sig === workbenchStepSignature(msg)) return cached.derived.meta
  return resolveWorkbenchToolMeta(msg)
}

export function buildWorkbenchStep(msg, messageIndex, stepNumber, meta = null) {
  const cacheable = Boolean(msg && (typeof msg === 'object' || typeof msg === 'function'))
  const sig = cacheable ? workbenchStepSignature(msg) : ''
  const cached = cacheable ? workbenchStepDerivedCache.get(msg) : null
  let derived = cached?.sig === sig ? cached.derived : null
  if (!derived) {
    const resolved = meta || resolveWorkbenchToolMeta(msg)
    const cat = getWorkbenchCategory(resolved)
    derived = {
      meta: resolved,
      cat,
      labels: resolveLabels(msg, resolved, cat),
      openPath: resolveWorkbenchStepOpenPath(msg),
      diffStat: getMessageDiffStat(msg, resolved),
      status: getWorkbenchStepStatus(msg),
    }
    if (cacheable) workbenchStepDerivedCache.set(msg, { sig, derived })
  }
  return {
    id: String(msg?.id ?? `message-${messageIndex}`),
    msg,
    messageIndex,
    stepNumber,
    cat: derived.cat,
    meta: derived.meta,
    shortLabel: derived.labels.shortLabel,
    fullLabel: derived.labels.fullLabel,
    openPath: derived.openPath,
    diffStat: derived.diffStat,
    status: derived.status,
  }
}

function createSingleBlock(msg, messageIndex) {
  return {
    kind: 'single',
    key: msg?.id ?? `single-${messageIndex}`,
    id: String(msg?.id ?? `message-${messageIndex}`),
    firstMsgId: String(msg?.id ?? `message-${messageIndex}`),
    msg,
    message: msg,
    messageIndex,
  }
}

function finalizeWorkbenchBlock(messages, startIndex, isGroupLive, workbenchCounts) {
  const steps = messages.map((entry, index) => buildWorkbenchStep(
    entry.msg,
    entry.index,
    index + 1,
    entry.meta,
  ))
  const counts = { all: steps.length, think: 0, read: 0, edit: 0, cmd: 0, other: 0 }
  let totalAdded = 0
  let totalDeleted = 0
  for (const step of steps) {
    counts[step.cat] += 1
    if (step.diffStat) {
      totalAdded += step.diffStat.added
      totalDeleted += step.diffStat.deleted
    }
  }
  const firstMsgId = String(messages[0]?.msg?.id ?? `message-${startIndex}`)
  const pendingStep = steps.find(step => step.status === 'pending') || null
  const latestStep = steps[steps.length - 1] || null
  const hasRunningStep = steps.some(step => step.status === 'running')
  const hasError = steps.some(step => step.status === 'error')
  const hasUnresolvedError = getWorkbenchStepStatus(latestStep?.msg) === 'error'
  const textLength = value => typeof value === 'string' ? value.length : 0
  // Primitive-only v-memo token. Never use an object/array here: MessageList must be able
  // to skip the entire historical card VNode subtree while unrelated assistant text streams.
  const memoKey = [
    steps.length,
    isGroupLive ? 1 : 0,
    totalAdded,
    totalDeleted,
    hasRunningStep ? 1 : 0,
    hasError ? 1 : 0,
    hasUnresolvedError ? 1 : 0,
    pendingStep?.id || '',
    pendingStep?.msg?.requestId || '',
    pendingStep?.msg?.permDesc || '',
    latestStep?.id || '',
    latestStep?.status || '',
    textLength(latestStep?.msg?.text),
    textLength(latestStep?.msg?.bashOutput),
    textLength(latestStep?.msg?.newContent),
    textLength(latestStep?.msg?.toolResultContent),
    textLength(latestStep?.msg?.toolError),
  ].join('|')
  return {
    kind: 'workbench',
    key: `workbench:${firstMsgId}`,
    id: firstMsgId,
    firstMsgId,
    msg: messages[0]?.msg,
    messageIds: steps.map(step => step.id),
    messages: steps.map(step => step.msg),
    steps,
    counts,
    actionCount: workbenchCounts.actionCount,
    thinkCount: workbenchCounts.thinkCount,
    totalAdded,
    totalDeleted,
    latestStep,
    pendingStep,
    hasRunningStep,
    hasError,
    hasUnresolvedError,
    isGroupLive,
    memoKey,
  }
}

/**
 * Pure renderer projection. It never mutates messages or provider transcript data.
 * opts: { toolDisplayMode, thinking, awaitingDone }
 */
export function buildWorkbenchDisplayBlocks(messages, opts = {}) {
  const source = Array.isArray(messages) ? messages : []
  if (normalizeToolDisplayMode(opts.toolDisplayMode) === 'classic') {
    return source.map(createSingleBlock)
  }

  const blocks = []
  let pendingTools = []
  let pendingStart = -1
  let pendingCompacts = []

  function flushCompacts() {
    for (const entry of pendingCompacts) blocks.push(createSingleBlock(entry.msg, entry.index))
    pendingCompacts = []
  }

  function flushTools(isLastGroup = false) {
    if (!pendingTools.length) return
    const actionCount = pendingTools.filter(entry => getWorkbenchCategory(entry.meta) !== 'think').length
    const thinkCount = pendingTools.length - actionCount
    if (actionCount === 0 && pendingTools.length === 1) {
      blocks.push(createSingleBlock(pendingTools[0].msg, pendingTools[0].index))
      pendingTools = []
      pendingStart = -1
      return
    }
    const hasRunningStep = pendingTools.some(entry => String(entry.msg?.status || '').toLowerCase() === 'running')
    const awaitingLatest = isLastGroup && Boolean(opts.thinking || opts.awaitingDone || opts._awaitingDone)
    blocks.push(finalizeWorkbenchBlock(
      pendingTools,
      pendingStart,
      hasRunningStep || awaitingLatest,
      { actionCount, thinkCount },
    ))
    pendingTools = []
    pendingStart = -1
  }

  source.forEach((msg, messageIndex) => {
    const isAutoCompact = msg?.role === 'system' && msg?._isCompact === true
    // 纯自动压缩边界不切分同一轮连续工具。暂存压缩记录，等工作台收拢后
    // 紧贴着渲染；消息原数组与所有压缩标题/摘要均保持不变。
    if (isAutoCompact && pendingTools.length) {
      pendingCompacts.push({ msg, index: messageIndex })
      return
    }

    const meta = msg?.role === 'tool' ? resolveCachedWorkbenchToolMeta(msg) : null
    if (isWorkbenchSingleMessage(msg, meta)) {
      flushTools(false)
      flushCompacts()
      blocks.push(createSingleBlock(msg, messageIndex))
      return
    }
    if (!pendingTools.length) pendingStart = messageIndex
    pendingTools.push({ msg, index: messageIndex, meta })
  })
  flushTools(true)
  flushCompacts()
  return blocks
}

export function filterWorkbenchSteps(block, category = 'all') {
  const steps = Array.isArray(block?.steps) ? block.steps : []
  return WORKBENCH_CATEGORIES.includes(category) && category !== 'all'
    ? steps.filter(step => step.cat === category)
    : steps
}

export function orderWorkbenchSteps(steps, sortOrder = DEFAULT_TOOL_WORKBENCH_SORT_ORDER) {
  const ordered = [...(Array.isArray(steps) ? steps : [])]
  if (normalizeToolWorkbenchSortOrder(sortOrder) === 'desc') ordered.reverse()
  return ordered
}

/**
 * Resolve transient card UI state without touching Vue or message objects.
 * interaction: { drawerOpen, manuallyCollapsed, selectedStepId, userPinnedStepId, category }
 */
export function resolveWorkbenchViewState(block, interaction = {}, sortOrder = DEFAULT_TOOL_WORKBENCH_SORT_ORDER) {
  const drawerOpen = Boolean(interaction.drawerOpen)
  const manuallyCollapsed = Boolean(interaction.manuallyCollapsed)
  const pendingStep = block?.pendingStep || null
  const requestedCategory = WORKBENCH_CATEGORIES.includes(interaction.category) ? interaction.category : 'all'
  const category = pendingStep && !['all', pendingStep.cat].includes(requestedCategory) ? 'all' : requestedCategory
  const filteredSteps = filterWorkbenchSteps(block, category)
  const orderedSteps = orderWorkbenchSteps(filteredSteps, sortOrder)
  const latestStep = block?.latestStep || null
  const latestFilteredStep = filteredSteps[filteredSteps.length - 1] || latestStep
  const isGroupLive = Boolean(block?.isGroupLive)
  const pinnedStep = block?.steps?.find(step => step.id === interaction.userPinnedStepId) || null
  const selectedStep = filteredSteps.find(step => step.id === interaction.selectedStepId) || null

  let activeStep = null
  if (pendingStep) activeStep = pendingStep
  else if (pinnedStep) activeStep = pinnedStep
  else if (isGroupLive) activeStep = drawerOpen ? latestFilteredStep : latestStep
  else if (drawerOpen) activeStep = selectedStep || latestFilteredStep

  const stageVisible = Boolean(
    pendingStep
    || (isGroupLive && !manuallyCollapsed)
    || drawerOpen,
  )
  if (!stageVisible) activeStep = null

  return {
    activeStep,
    stageVisible,
    directoryVisible: drawerOpen && stageVisible,
    filteredSteps,
    orderedSteps,
    category,
    isFollowingLatest: Boolean(isGroupLive && !pinnedStep && activeStep?.id === latestStep?.id),
    showBackToLatest: Boolean(isGroupLive && pinnedStep && pinnedStep.id !== latestStep?.id),
  }
}
