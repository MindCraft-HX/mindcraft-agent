/**
 * Shared file-change diff parser and size-protection utility.
 *
 * Ownership:
 *   - packages/agent/src/components/agentCommon/utils/fileChangeDiff.mjs
 *   - Pure renderer-side utility shared by ToolWrite.vue and ToolMessageCard.vue
 *     across all providers (Claude Code, CodeX, Antigravity, WorkBuddy).
 *   - Reuses normalizeDiffText & buildDiffLinesEnhanced from helpers.js so CRLF
 *     normalization and DiffSplitView hunk shapes stay single-sourced.
 */

import { buildDiffLinesEnhanced, normalizeDiffText } from './helpers.js'

export const DEFAULT_MAX_DIFF_BYTES = 256 * 1024
export const DEFAULT_MAX_DIFF_LINES = 4000

const BINARY_PATCH_RE = /^(?:Binary files .* differ|GIT binary patch)$/m

export function isBinaryDiffText(text) {
  if (!text || typeof text !== 'string') return false
  if (BINARY_PATCH_RE.test(text)) return true
  const sampleLen = Math.min(text.length, 8192)
  let suspicious = 0
  for (let i = 0; i < sampleLen; i += 1) {
    const code = text.charCodeAt(i)
    if (code === 0) return true
    if (code < 32 && code !== 9 && code !== 10 && code !== 13) suspicious += 1
  }
  return sampleLen > 0 && (suspicious / sampleLen) >= 0.02
}

export function isDegradedDiffReason(reason) {
  return reason === 'file_too_large'
    || reason === 'patch_too_large'
    || reason === 'binary_file'
}

export function normalizeFileChangeOperation(input) {
  if (input && typeof input === 'object') {
    if (input.move_path || input.movePath) return 'rename'
    return normalizeFileChangeOperation(input.operation || input.kind || input.type || '')
  }
  const raw = String(input || '').trim().toLowerCase()
  if (raw === 'add' || raw === 'create' || raw === 'added' || raw === 'created') return 'add'
  if (raw === 'delete' || raw === 'remove' || raw === 'deleted' || raw === 'removed') return 'delete'
  if (raw === 'rename' || raw === 'move' || raw === 'renamed' || raw === 'moved') return 'rename'
  return 'modify'
}

export function formatFileChangeLabel(fc) {
  if (!fc || typeof fc !== 'object') return ''
  const src = String(fc.path || '').trim()
  const dst = String(fc.move_path || fc.movePath || '').trim()
  if (dst && src && dst !== src) return `${src} → ${dst}`
  return dst || src
}

export function getFileChangeOpenPath(fc) {
  if (!fc || typeof fc !== 'object') return ''
  if (normalizeFileChangeOperation(fc) === 'delete') return ''
  return String(fc.move_path || fc.movePath || fc.path || '').trim()
}

function isUnifiedDiffFileHeader(line) {
  return line.startsWith('diff --git ')
    || line.startsWith('index ')
    || line.startsWith('new file mode ')
    || line.startsWith('deleted file mode ')
    || line.startsWith('old mode ')
    || line.startsWith('new mode ')
    || line.startsWith('similarity index ')
    || line.startsWith('dissimilarity index ')
    || line.startsWith('rename from ')
    || line.startsWith('rename to ')
    || line.startsWith('copy from ')
    || line.startsWith('copy to ')
    || line.startsWith('--- ')
    || line.startsWith('+++ ')
}

function compactHunkEntries(parsed, contextRadius) {
  if (!parsed.length) return []
  const keep = new Set()
  if (contextRadius === Infinity) {
    for (let i = 0; i < parsed.length; i += 1) keep.add(i)
  } else {
    for (let i = 0; i < parsed.length; i += 1) {
      if (parsed[i].type === 'del' || parsed[i].type === 'add') {
        const start = Math.max(0, i - contextRadius)
        const end = Math.min(parsed.length - 1, i + contextRadius)
        for (let j = start; j <= end; j += 1) keep.add(j)
      }
    }
  }

  const compact = parsed.filter((_, i) => keep.has(i))
  const out = []
  let i = 0
  while (i < compact.length) {
    if (compact[i].type === 'ctx') {
      out.push({ type: 'ctx', text: compact[i].text })
      i += 1
      continue
    }
    const h = { type: 'hunk', del: [], add: [] }
    while (i < compact.length && compact[i].type !== 'ctx') {
      if (compact[i].type === 'del') h.del.push(compact[i].text)
      else if (compact[i].type === 'add') h.add.push(compact[i].text)
      i += 1
    }
    if (h.del.length || h.add.length) out.push(h)
  }
  return out
}

/**
 * Parse unified diff text into DiffSplitView hunk/ctx entries.
 *
 * Accepts both full `git diff` output and bare Codex `@@ ... @@` hunks.
 * Preserves deleted `--` (`---`) and added `++` (`+++`) lines inside hunks
 * instead of mistaking them for file headers.
 *
 * @param {string} diffText
 * @param {{ maxBytes?: number, maxLines?: number, contextRadius?: number }} [options]
 * @returns {{ diffLines: Array, reason: string }}
 */
export function parseUnifiedDiffToSplitLines(diffText, options = {}) {
  if (!diffText || typeof diffText !== 'string') {
    return { diffLines: [], reason: '' }
  }

  const maxBytes = Number.isFinite(options.maxBytes) ? options.maxBytes : DEFAULT_MAX_DIFF_BYTES
  const maxLines = Number.isFinite(options.maxLines) ? options.maxLines : DEFAULT_MAX_DIFF_LINES
  const contextRadius = Number.isFinite(options.contextRadius)
    ? Math.max(0, options.contextRadius)
    : (options.contextRadius === Infinity ? Infinity : 3)

  if (diffText.length > maxBytes) {
    return { diffLines: [], reason: 'file_too_large' }
  }
  if (isBinaryDiffText(diffText)) {
    return { diffLines: [], reason: 'binary_file' }
  }

  const normalized = normalizeDiffText(diffText)
  const rawLines = normalized.split('\n')
  if (rawLines.length > maxLines) {
    return { diffLines: [], reason: 'file_too_large' }
  }

  // Drop single trailing empty split artifact from trailing newline
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
    rawLines.pop()
  }

  const hasExplicitHunkHeader = rawLines.some(l => l.startsWith('@@'))
  let inHunk = !hasExplicitHunkHeader
  const result = []
  let currentParsed = []

  function flushHunkBlock() {
    if (!currentParsed.length) return
    result.push(...compactHunkEntries(currentParsed, contextRadius))
    currentParsed = []
  }

  for (const line of rawLines) {
    if (line.startsWith('diff --git ')) {
      flushHunkBlock()
      inHunk = false
      continue
    }
    if (line.startsWith('@@')) {
      flushHunkBlock()
      inHunk = true
      continue
    }
    if (!inHunk) {
      if (isUnifiedDiffFileHeader(line)) continue
      // Bare diff lines without @@ header
      if (line.startsWith(' ')) {
        inHunk = true
        currentParsed.push({ type: 'ctx', text: line.slice(1) })
      } else if (line.startsWith('-')) {
        inHunk = true
        currentParsed.push({ type: 'del', text: line.slice(1) })
      } else if (line.startsWith('+')) {
        inHunk = true
        currentParsed.push({ type: 'add', text: line.slice(1) })
      }
      continue
    }

    if (line.startsWith('\\')) continue // "\ No newline at end of file"
    if (line.startsWith(' ')) currentParsed.push({ type: 'ctx', text: line.slice(1) })
    else if (line.startsWith('-')) currentParsed.push({ type: 'del', text: line.slice(1) })
    else if (line.startsWith('+')) currentParsed.push({ type: 'add', text: line.slice(1) })
  }

  flushHunkBlock()
  return { diffLines: result, reason: '' }
}

/**
 * Single source of truth for converting one `_fileChanges` item into
 * DiffSplitView lines + optional degradation reason.
 *
 * @param {Object} fc
 * @param {{ maxBytes?: number, maxLines?: number, contextRadius?: number }} [options]
 * @returns {{ diffLines: Array, reason: string }}
 */
export function buildFileChangeDiffLines(fc, options = {}) {
  if (!fc || typeof fc !== 'object') return { diffLines: [], reason: '' }

  if (Array.isArray(fc.diffLines) && fc.diffLines.length) {
    return { diffLines: fc.diffLines, reason: '' }
  }

  if (fc.unified_diff) {
    const parsed = parseUnifiedDiffToSplitLines(fc.unified_diff, options)
    if (parsed.diffLines.length || parsed.reason) return parsed
  }

  if (fc._oldStr || fc._newStr) {
    const maxBytes = Number.isFinite(options.maxBytes) ? options.maxBytes : DEFAULT_MAX_DIFF_BYTES
    const oldStr = String(fc._oldStr || '')
    const newStr = String(fc._newStr || '')
    if (oldStr.length + newStr.length > maxBytes * 2) {
      return { diffLines: [], reason: 'file_too_large' }
    }
    if (isBinaryDiffText(oldStr) || isBinaryDiffText(newStr)) {
      return { diffLines: [], reason: 'binary_file' }
    }
    const diffLines = buildDiffLinesEnhanced(oldStr, newStr, options)
    return { diffLines, reason: '' }
  }

  const rawHunks = Array.isArray(fc._diffHunks) && fc._diffHunks.length
    ? fc._diffHunks
    : (Array.isArray(fc.diffHunks) && fc.diffHunks.length ? fc.diffHunks : null)
  if (rawHunks) {
    const diffLines = rawHunks.map(h => ({
      type: 'hunk',
      del: (Array.isArray(h.del) ? h.del : []).map(line => normalizeDiffText(line)),
      add: (Array.isArray(h.add) ? h.add : []).map(line => normalizeDiffText(line)),
    }))
    return { diffLines, reason: '' }
  }

  return { diffLines: [], reason: String(fc._noDiffReason || '') }
}
