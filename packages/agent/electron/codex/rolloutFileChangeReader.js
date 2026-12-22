'use strict'

const fs = require('fs')
const path = require('path')
const { createTwoFilesPatch } = require('diff')
const {
  MAX_PATCH_DIFF_BYTES,
  MAX_PATCH_DIFF_LINES,
  extractRolloutFileChangePayload,
  normalizeDiffLf,
  normalizeFileChangePath,
  patchChangesToFileChanges,
  sanitizeUnifiedDiffText,
  synthesizeUnifiedDiffFromContent,
} = require('./fileChangeEventReducer')

const DEFAULT_INITIAL_TAIL_BYTES = 512 * 1024
const DEFAULT_MAX_DELTA_READ_BYTES = 4 * 1024 * 1024
const DEFAULT_MAX_LINE_BYTES = 4 * 1024 * 1024
const DEFAULT_MAX_RETAINED_ENTRIES = 64
const DEFAULT_MAX_SNAPSHOT_FILES = 16

function resolveNormalizedPath(cwd, candidatePath) {
  const raw = String(candidatePath || '').trim()
  if (!raw) return ''
  const resolved = cwd && !path.isAbsolute(raw) ? path.resolve(cwd, raw) : path.resolve(raw)
  return normalizeFileChangePath(resolved)
}

function makeResolvedPathSignature(changes, cwd) {
  return (Array.isArray(changes) ? changes : [])
    .map(c => resolveNormalizedPath(cwd, c?.path || c))
    .filter(Boolean)
    .sort()
    .join('\u0000')
}

function isTextBuffer(buffer) {
  if (!Buffer.isBuffer(buffer)) return false
  if (!buffer.length) return true
  const sampleLen = Math.min(buffer.length, 8192)
  let suspicious = 0
  for (let i = 0; i < sampleLen; i += 1) {
    const byte = buffer[i]
    if (byte === 0) return false
    if (byte < 32 && byte !== 9 && byte !== 10 && byte !== 13) suspicious += 1
  }
  return (suspicious / sampleLen) < 0.02
}

function formatDateSegments(date) {
  const yyyy = String(date.getFullYear())
  const mm = String(date.getMonth() + 1).padStart(2, '0')
  const dd = String(date.getDate()).padStart(2, '0')
  return [yyyy, mm, dd]
}

function formatUtcDateSegments(date) {
  const yyyy = String(date.getUTCFullYear())
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(date.getUTCDate()).padStart(2, '0')
  return [yyyy, mm, dd]
}

/**
 * Locate the active rollout JSONL for `threadId` without walking the entire
 * `~/.codex/sessions` tree: check registry/fallback first, then today's and
 * yesterday's date directories (local + UTC).
 */
async function findRolloutFileFast({ sessionsDir, threadId, resolveFallback } = {}) {
  const id = String(threadId || '').trim()
  if (!id) return ''

  if (typeof resolveFallback === 'function') {
    try {
      const direct = await resolveFallback(id)
      if (direct && fs.existsSync(direct)) return direct
    } catch (_) {}
  }

  if (!sessionsDir) return ''
  const now = new Date()
  const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000)
  const candidateDirs = new Set([
    path.join(sessionsDir, ...formatDateSegments(now)),
    path.join(sessionsDir, ...formatUtcDateSegments(now)),
    path.join(sessionsDir, ...formatDateSegments(yesterday)),
    path.join(sessionsDir, ...formatUtcDateSegments(yesterday)),
  ])

  for (const dir of candidateDirs) {
    let entries
    try {
      entries = await fs.promises.readdir(dir)
    } catch (_) {
      continue
    }
    const matches = entries
      .filter(name => name.endsWith('.jsonl') && name.includes(id))
      .sort()
      .reverse()
    if (matches.length) {
      return path.join(dir, matches[0])
    }
  }

  return ''
}

function parseFileChangeEntriesFromChunk(chunkText, opts = {}) {
  const maxLineBytes = opts.maxLineBytes || DEFAULT_MAX_LINE_BYTES
  const entries = []
  const lines = String(chunkText || '').split('\n')
  for (const rawLine of lines) {
    if (!rawLine || rawLine.length < 32) continue
    if (!rawLine.includes('"FileChange"') && !rawLine.includes('"patch_apply_end"')) continue
    if (Buffer.byteLength(rawLine, 'utf8') > maxLineBytes) continue
    let parsed
    try {
      parsed = JSON.parse(rawLine)
    } catch (_) {
      continue
    }
    const payload = parsed?.payload
    const patchPayload = extractRolloutFileChangePayload(payload)
    if (!patchPayload) continue
    const normalizedChanges = patchChangesToFileChanges(patchPayload.changes, opts)
    if (!normalizedChanges.length) continue
    entries.push({
      id: String(patchPayload.call_id || `${entries.length}`),
      changes: normalizedChanges,
      status: patchPayload.status || 'completed',
    })
  }
  return entries
}

/**
 * Per-run incremental reader for Codex rollout JSONL FileChange records.
 * Reads only newly appended bytes (O(delta), capped per read), never writes to disk.
 */
function createRolloutFileChangeReader({
  cwd = '',
  getFilePath,
  initialTailBytes = DEFAULT_INITIAL_TAIL_BYTES,
  maxDeltaReadBytes = DEFAULT_MAX_DELTA_READ_BYTES,
  maxLineBytes = DEFAULT_MAX_LINE_BYTES,
  maxDiffBytes = MAX_PATCH_DIFF_BYTES,
  maxDiffLines = MAX_PATCH_DIFF_LINES,
} = {}) {
  let resolvedPath = ''
  let offset = -1
  let partialLine = ''
  const entries = [] // { id, changes, consumed }
  const seenIds = new Set()

  async function resolvePath() {
    if (resolvedPath) return resolvedPath
    if (typeof getFilePath === 'function') {
      const p = await getFilePath()
      if (p) resolvedPath = p
    }
    return resolvedPath
  }

  async function refresh() {
    const filePath = await resolvePath()
    if (!filePath) return
    let stat
    try {
      stat = await fs.promises.stat(filePath)
    } catch (_) {
      return
    }
    const fileSize = stat.size
    if (offset < 0) {
      // On first read for this run, start from at most `initialTailBytes` before EOF
      // (if a session was resumed from a huge file, we only need recent tail entries).
      offset = Math.max(0, fileSize - initialTailBytes)
      partialLine = ''
    }
    if (fileSize <= offset) return

    let readStart = offset
    if (fileSize - readStart > maxDeltaReadBytes) {
      readStart = fileSize - maxDeltaReadBytes
      partialLine = ''
    }
    const toRead = fileSize - readStart
    if (toRead <= 0) return

    let fh
    try {
      fh = await fs.promises.open(filePath, 'r')
      const buf = Buffer.allocUnsafe(toRead)
      let bytesRead = 0
      while (bytesRead < toRead) {
        const res = await fh.read(buf, bytesRead, toRead - bytesRead, readStart + bytesRead)
        if (!res.bytesRead) break
        bytesRead += res.bytesRead
      }
      offset = readStart + bytesRead
      const decoded = partialLine + buf.subarray(0, bytesRead).toString('utf8')
      const lastNl = decoded.lastIndexOf('\n')
      let completeChunk = ''
      if (lastNl >= 0) {
        completeChunk = decoded.slice(0, lastNl + 1)
        partialLine = decoded.slice(lastNl + 1)
      } else {
        // Incomplete line at EOF; keep buffered unless huge
        partialLine = decoded.length <= maxLineBytes ? decoded : ''
      }
      if (completeChunk) {
        const found = parseFileChangeEntriesFromChunk(completeChunk, {
          maxLineBytes,
          maxDiffBytes,
          maxDiffLines,
        })
        for (const entry of found) {
          if (entry.id && seenIds.has(entry.id)) continue
          if (entry.id) seenIds.add(entry.id)
          entries.push({ ...entry, consumed: false })
          while (entries.length > DEFAULT_MAX_RETAINED_ENTRIES) entries.shift()
        }
      }
    } catch (_) {
      // Non-fatal: caller falls back to snapshot/git diff
    } finally {
      if (fh) {
        try { await fh.close() } catch (_) {}
      }
    }
  }

  function matchAndConsume(rawChanges) {
    const targetSig = makeResolvedPathSignature(rawChanges, cwd)
    if (!targetSig) return null

    // Match earliest unconsumed entry with the exact same path set (FIFO for repeated edits).
    const hit = entries.find(entry => !entry.consumed && makeResolvedPathSignature(entry.changes, cwd) === targetSig)
    if (!hit) return null
    hit.consumed = true

    const byNormPath = new Map(
      hit.changes.map(c => [resolveNormalizedPath(cwd, c.path), c])
    )
    return rawChanges.map(raw => {
      const key = resolveNormalizedPath(cwd, raw?.path)
      const rich = byNormPath.get(key)
      if (!rich) return raw
      return {
        ...raw,
        ...rich,
        path: raw?.path || rich.path,
        _diffSource: rich.unified_diff ? 'rollout' : (rich._diffSource || ''),
      }
    })
  }

  async function matchChanges(rawChanges, { retryDelayMs = 80 } = {}) {
    if (!Array.isArray(rawChanges) || !rawChanges.length) return null
    await refresh()
    const first = matchAndConsume(rawChanges)
    if (first) return first
    if (retryDelayMs > 0) {
      await new Promise(resolve => setTimeout(resolve, retryDelayMs))
      await refresh()
      return matchAndConsume(rawChanges)
    }
    return null
  }

  return {
    refresh,
    matchChanges,
    setInitialOffset(pos) {
      if (Number.isFinite(pos) && pos >= 0) {
        offset = pos
        partialLine = ''
      }
    },
  }
}

/**
 * Per-run in-memory pre-edit file snapshot store (Priority ② fallback).
 * Captures bounded text snapshots on `item.started` (`file_change`, `in_progress`)
 * and produces incremental diffs on `item.completed` if rollout data was unavailable.
 * Never writes anything to disk.
 */
function createRunFileSnapshotStore({
  cwd = '',
  maxFileBytes = MAX_PATCH_DIFF_BYTES,
  maxDiffLines = MAX_PATCH_DIFF_LINES,
  maxFiles = DEFAULT_MAX_SNAPSHOT_FILES,
} = {}) {
  const snapshots = new Map() // normalizedAbsPath -> { text?, missing?, tooLarge?, binary? }

  function resolveAbsPath(candidatePath) {
    const raw = String(candidatePath || '').trim()
    if (!raw) return ''
    return path.isAbsolute(raw) ? path.resolve(raw) : (cwd ? path.resolve(cwd, raw) : path.resolve(raw))
  }

  async function readBoundedFile(absPath) {
    let stat
    try {
      stat = await fs.promises.stat(absPath)
    } catch (_) {
      return { missing: true }
    }
    if (!stat.isFile()) return { notFile: true }
    if (stat.size > maxFileBytes) return { tooLarge: true }
    let buf
    try {
      buf = await fs.promises.readFile(absPath)
    } catch (_) {
      return { readFailed: true }
    }
    if (!isTextBuffer(buf)) return { binary: true }
    return { text: normalizeDiffLf(buf.toString('utf8')) }
  }

  async function capturePreEdit(changes) {
    if (!Array.isArray(changes) || !changes.length) return
    const targets = changes.slice(0, maxFiles)
    await Promise.all(targets.map(async (change) => {
      const kind = String(change?.operation || change?.kind || change?.type || '').toLowerCase()
      if (kind === 'add' || kind === 'create') return
      const abs = resolveAbsPath(change?.path)
      if (!abs) return
      const key = normalizeFileChangePath(abs)
      const snap = await readBoundedFile(abs)
      snapshots.set(key, snap)
      if (snapshots.size > maxFiles * 4) {
        snapshots.delete(snapshots.keys().next().value)
      }
    }))
  }

  async function buildDiffForChange(change) {
    if (!change || typeof change !== 'object') return change
    if (change.unified_diff || change._noDiffReason) return change
    const abs = resolveAbsPath(change.path)
    if (!abs) return change

    const key = normalizeFileChangePath(abs)
    const before = snapshots.get(key)
    const kind = String(change.operation || change.kind || change.type || '').toLowerCase()
    const cleanDisplayPath = cwd && !path.relative(path.resolve(cwd), abs).startsWith('..')
      ? path.relative(path.resolve(cwd), abs).split(path.sep).join('/')
      : String(change.path || '').replace(/\\/g, '/')

    if (kind === 'add' || kind === 'create') {
      const after = await readBoundedFile(abs)
      if (after.tooLarge) return { ...change, operation: 'add', _noDiffReason: 'file_too_large' }
      if (after.binary) return { ...change, operation: 'add', _noDiffReason: 'binary_file' }
      if (typeof after.text === 'string') {
        const synthesized = synthesizeUnifiedDiffFromContent(cleanDisplayPath, after.text, 'add', {
          maxDiffBytes: maxFileBytes,
          maxDiffLines,
        })
        if (synthesized.unified_diff) {
          return { ...change, operation: 'add', unified_diff: synthesized.unified_diff, _diffSource: 'snapshot' }
        }
        if (synthesized._noDiffReason) {
          return { ...change, operation: 'add', _noDiffReason: synthesized._noDiffReason }
        }
      }
      return change
    }

    if (kind === 'delete' || kind === 'remove') {
      if (!before) return change
      if (before.tooLarge) return { ...change, operation: 'delete', _noDiffReason: 'file_too_large' }
      if (before.binary) return { ...change, operation: 'delete', _noDiffReason: 'binary_file' }
      if (typeof before.text === 'string') {
        const synthesized = synthesizeUnifiedDiffFromContent(cleanDisplayPath, before.text, 'delete', {
          maxDiffBytes: maxFileBytes,
          maxDiffLines,
        })
        if (synthesized.unified_diff) {
          return { ...change, operation: 'delete', unified_diff: synthesized.unified_diff, _diffSource: 'snapshot' }
        }
        if (synthesized._noDiffReason) {
          return { ...change, operation: 'delete', _noDiffReason: synthesized._noDiffReason }
        }
      }
      return change
    }

    // update / modify
    if (!before) return change
    if (before.tooLarge) return { ...change, _noDiffReason: 'file_too_large' }
    if (before.binary) return { ...change, _noDiffReason: 'binary_file' }
    if (typeof before.text !== 'string') return change

    const after = await readBoundedFile(abs)
    if (after.tooLarge) return { ...change, _noDiffReason: 'file_too_large' }
    if (after.binary) return { ...change, _noDiffReason: 'binary_file' }
    if (typeof after.text !== 'string') return change
    if (before.text === after.text) return change

    const rawPatch = createTwoFilesPatch(
      `a/${cleanDisplayPath}`,
      `b/${cleanDisplayPath}`,
      before.text,
      after.text,
      '',
      '',
      { context: 3 }
    ).replace(/^=+[\r\n]+/, '')

    const sanitized = sanitizeUnifiedDiffText(rawPatch, {
      maxDiffBytes: maxFileBytes,
      maxDiffLines,
    })
    if (sanitized.unified_diff) {
      // Update snapshot so a subsequent edit to the same file in the same turn diffs incrementally.
      snapshots.set(key, after)
      return { ...change, unified_diff: sanitized.unified_diff, _diffSource: 'snapshot' }
    }
    if (sanitized._noDiffReason) {
      return { ...change, _noDiffReason: sanitized._noDiffReason }
    }
    return change
  }

  async function enrichChanges(changes) {
    if (!Array.isArray(changes) || !changes.length) return changes
    return Promise.all(changes.map(change => buildDiffForChange(change)))
  }

  function clear() {
    snapshots.clear()
  }

  return {
    capturePreEdit,
    enrichChanges,
    clear,
  }
}

module.exports = {
  DEFAULT_INITIAL_TAIL_BYTES,
  DEFAULT_MAX_DELTA_READ_BYTES,
  DEFAULT_MAX_LINE_BYTES,
  createRolloutFileChangeReader,
  createRunFileSnapshotStore,
  findRolloutFileFast,
  parseFileChangeEntriesFromChunk,
  resolveNormalizedPath,
}
