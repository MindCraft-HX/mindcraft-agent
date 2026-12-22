'use strict'

const MAX_RETAINED_PATCHES = 128
const MAX_RETAINED_FILE_ITEMS = 128
const MAX_PATCH_DIFF_BYTES = 256 * 1024
const MAX_PATCH_DIFF_LINES = 4000

const BINARY_DIFF_MARKER_RE = /^(?:Binary files .* differ|GIT binary patch)$/m

function normalizeDiffLf(value) {
  return String(value || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n')
}

function isBinaryDiffText(text) {
  if (!text || typeof text !== 'string') return false
  if (BINARY_DIFF_MARKER_RE.test(text)) return true
  const sampleLen = Math.min(text.length, 8192)
  let suspicious = 0
  for (let i = 0; i < sampleLen; i += 1) {
    const code = text.charCodeAt(i)
    if (code === 0) return true
    if (code < 32 && code !== 9 && code !== 10 && code !== 13) suspicious += 1
  }
  return sampleLen > 0 && (suspicious / sampleLen) >= 0.02
}

function sanitizeUnifiedDiffText(rawDiff, opts = {}) {
  const maxBytes = Number.isFinite(opts.maxDiffBytes) ? opts.maxDiffBytes : MAX_PATCH_DIFF_BYTES
  const maxLines = Number.isFinite(opts.maxDiffLines) ? opts.maxDiffLines : MAX_PATCH_DIFF_LINES
  const raw = String(rawDiff || '')
  if (!raw) return { unified_diff: '', _noDiffReason: '' }
  if (Buffer.byteLength(raw, 'utf8') > maxBytes) {
    return { unified_diff: '', _noDiffReason: 'file_too_large' }
  }
  if (isBinaryDiffText(raw)) {
    return { unified_diff: '', _noDiffReason: 'binary_file' }
  }
  const normalized = normalizeDiffLf(raw)
  const lineCount = normalized.split('\n').length
  if (lineCount > maxLines) {
    return { unified_diff: '', _noDiffReason: 'file_too_large' }
  }
  return { unified_diff: normalized, _noDiffReason: '' }
}

function synthesizeUnifiedDiffFromContent(filePath, content, operation, opts = {}) {
  const maxBytes = Number.isFinite(opts.maxDiffBytes) ? opts.maxDiffBytes : MAX_PATCH_DIFF_BYTES
  const maxLines = Number.isFinite(opts.maxDiffLines) ? opts.maxDiffLines : MAX_PATCH_DIFF_LINES
  if (typeof content !== 'string') return { unified_diff: '', _noDiffReason: '' }
  if (Buffer.byteLength(content, 'utf8') > maxBytes) {
    return { unified_diff: '', _noDiffReason: 'file_too_large' }
  }
  if (isBinaryDiffText(content)) {
    return { unified_diff: '', _noDiffReason: 'binary_file' }
  }
  const normalized = normalizeDiffLf(content)
  if (!normalized) {
    return { unified_diff: '', _noDiffReason: 'empty_file' }
  }
  const lines = normalized.replace(/\n$/, '').split('\n')
  if (lines.length > maxLines) {
    return { unified_diff: '', _noDiffReason: 'file_too_large' }
  }
  const cleanPath = String(filePath || '').replace(/\\/g, '/')
  if (operation === 'delete') {
    const body = lines.map(line => `-${line}`).join('\n')
    return {
      unified_diff: [
        `--- a/${cleanPath}`,
        '+++ /dev/null',
        `@@ -1,${lines.length} +0,0 @@`,
        body,
      ].join('\n'),
      _noDiffReason: '',
    }
  }
  const body = lines.map(line => `+${line}`).join('\n')
  return {
    unified_diff: [
      '--- /dev/null',
      `+++ b/${cleanPath}`,
      `@@ -0,0 +1,${lines.length} @@`,
      body,
    ].join('\n'),
    _noDiffReason: '',
  }
}

function normalizeChangeOperation(change) {
  if (!change || typeof change !== 'object') return 'modify'
  if (change.move_path || change.movePath) return 'rename'
  const raw = String(change.operation || change.kind || change.type || '').trim().toLowerCase()
  if (raw === 'add' || raw === 'create' || raw === 'added' || raw === 'created') return 'add'
  if (raw === 'delete' || raw === 'remove' || raw === 'deleted' || raw === 'removed') return 'delete'
  if (raw === 'rename' || raw === 'move' || raw === 'renamed' || raw === 'moved') return 'rename'
  return 'modify'
}

function normalizeSinglePatchChange(filePath, change, opts = {}) {
  const operation = normalizeChangeOperation(change)
  const movePath = String(change?.move_path || change?.movePath || '').trim()
  let unified_diff = ''
  let _noDiffReason = String(change?._noDiffReason || '')

  if (change?.unified_diff) {
    const sanitized = sanitizeUnifiedDiffText(change.unified_diff, opts)
    unified_diff = sanitized.unified_diff
    if (sanitized._noDiffReason) _noDiffReason = sanitized._noDiffReason
  } else if ((operation === 'add' || operation === 'delete') && typeof change?.content === 'string') {
    const synthesized = synthesizeUnifiedDiffFromContent(filePath, change.content, operation, opts)
    unified_diff = synthesized.unified_diff
    if (synthesized._noDiffReason) _noDiffReason = synthesized._noDiffReason
  } else if (operation === 'rename' && !_noDiffReason) {
    _noDiffReason = 'rename_only'
  }

  const normalized = {
    path: String(filePath || change?.path || ''),
    operation,
    unified_diff,
  }
  if (movePath) normalized.move_path = movePath
  if (unified_diff) normalized._diffSource = change?._diffSource || 'patch'
  if (_noDiffReason && !unified_diff) normalized._noDiffReason = _noDiffReason
  return normalized
}

function normalizeFileChangePath(value) {
  return String(value || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/+/g, '/')
    .toLowerCase()
}

function makePathSignature(changes) {
  const paths = (Array.isArray(changes) ? changes : [])
    .map(change => normalizeFileChangePath(change?.path || change))
    .filter(Boolean)
    .sort()
  return paths.join('\u0000')
}

function patchChangesToFileChanges(changes, opts = {}) {
  if (Array.isArray(changes)) {
    return changes.map(change => ({
      ...change,
      ...normalizeSinglePatchChange(change?.path || '', change || {}, opts),
    }))
  }

  if (!changes || typeof changes !== 'object') return []
  return Object.entries(changes).map(([filePath, change]) => normalizeSinglePatchChange(filePath, change || {}, opts))
}

function extractPatchPathsFromInput(input) {
  const result = []
  // CodeX can serialize an apply_patch payload inside a JavaScript string, so
  // its line breaks arrive as literal "\\n" sequences in the JSONL.
  const text = String(input || '').replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n')
  const re = /^\*\*\*\s+(?:Update|Add|Delete) File:\s*(.+?)\s*$/gm
  let match
  while ((match = re.exec(text))) result.push(match[1])
  return result
}

function extractMutationPathsFromItem(item) {
  if (!item || typeof item !== 'object') return []
  const type = String(item.type || '')
  const name = String(item.name || '').toLowerCase()
  if (type === 'custom_tool_call' && (name === 'apply_patch' || name === 'exec')) {
    return extractPatchPathsFromInput(item.input)
  }
  if (type !== 'function_call') return []
  if (!['write', 'write_file', 'create_file', 'edit', 'edit_file', 'str_replace', 'str_replace_editor', 'str_replace_based_edit'].includes(name)) return []
  try {
    const args = JSON.parse(item.arguments || '{}')
    const candidate = args.path || args.file_path || args.filePath
    return candidate ? [candidate] : []
  } catch (_) {
    return []
  }
}

function extractExecCommandPatchPaths(call) {
  if (!call || call.type !== 'function_call') return []
  const name = String(call.name || '').toLowerCase()
  if (name !== 'exec_command' && name !== 'shell_command') return []
  try {
    const args = typeof call.arguments === 'string' ? JSON.parse(call.arguments || '{}') : (call.arguments || {})
    const cmd = String(args?.cmd || args?.command || '')
    if (!cmd || !/\bapply_patch\b/i.test(cmd)) return []
    return extractPatchPathsFromInput(cmd)
  } catch (_) {
    return []
  }
}

function isExecCommandPatchCall(call) {
  return extractExecCommandPatchPaths(call).length > 0
}

function isPatchWrapperCall(call) {
  const name = String(call?.name || '').toLowerCase()
  return name === 'apply_patch' || (name === 'exec' && extractPatchPathsFromInput(call?.input).length > 0)
}

function extractRolloutFileChangePayload(payload) {
  if (!payload || typeof payload !== 'object') return null
  if (payload.type === 'patch_apply_end') return payload
  if (payload.type === 'item_completed' && payload.item && payload.item.type === 'FileChange') {
    const item = payload.item
    return {
      type: 'patch_apply_end',
      call_id: String(item.id || payload.call_id || ''),
      status: item.status || 'completed',
      success: item.status !== 'failed',
      changes: item.changes || {},
      _sourceType: 'item_completed_file_change',
    }
  }
  return null
}

function isSamePathSet(leftChanges, rightChanges) {
  const left = makePathSignature(leftChanges)
  return Boolean(left) && left === makePathSignature(rightChanges)
}

function createCanonicalFileChangeItem(patchEnd, options = {}) {
  const changes = patchChangesToFileChanges(patchEnd?.changes)
  const patchId = String(patchEnd?.call_id || options.fallbackId || '')
  const canonicalId = String(options.canonicalId || `patch:${patchId}`)
  return {
    id: canonicalId,
    _fileChangeId: canonicalId,
    call_id: options.callId || patchId || canonicalId,
    type: 'file_change',
    status: patchEnd?.success === false || patchEnd?.status === 'failed' ? 'failed' : 'completed',
    changes,
    _diffAuthority: 'patch_apply_end',
  }
}

function trimQueue(queue, limit) {
  while (queue.length > limit) queue.shift()
}

/**
 * Reducer for one live CodeX run. It never reads files or sends IPC; callers
 * feed SDK/JSONL items and forward the returned canonical file_change item.
 */
function createFileChangeEventReducer() {
  const pendingPatches = []
  const pendingFileItems = []
  const pendingMutations = []

  function findSingleMatch(entries, changes) {
    const matches = entries.filter(entry => !entry.consumed && isSamePathSet(entry.changes, changes))
    return matches.length === 1 ? matches[0] : null
  }

  function ingestFileChange(item) {
    const changes = Array.isArray(item?.changes) ? item.changes : []
    const byCallId = pendingPatches.find(entry => !entry.consumed && entry.patch.call_id && entry.patch.call_id === item?.call_id)
    const patchEntry = byCallId || findSingleMatch(pendingPatches, changes)
    if (!patchEntry) {
      const mutationEntry = pendingMutations.find(entry => !entry.consumed && entry.callId && entry.callId === item?.call_id)
        || findSingleMatch(pendingMutations, changes)
      if (mutationEntry) {
        mutationEntry.consumed = true
        return {
          item: { ...item, id: mutationEntry.callId, call_id: mutationEntry.callId },
          matched: true,
        }
      }
      pendingFileItems.push({
        id: item?.id || '',
        callId: item?.call_id || '',
        changes,
        item,
        consumed: false,
      })
      trimQueue(pendingFileItems, MAX_RETAINED_FILE_ITEMS)
      return { item }
    }

    patchEntry.consumed = true
    const canonical = createCanonicalFileChangeItem(patchEntry.patch, {
      canonicalId: patchEntry.canonicalId,
      callId: item?.call_id || patchEntry.patch.call_id,
    })
    return { item: canonical, matched: true }
  }

  function ingestMutationCall(item) {
    const paths = extractMutationPathsFromItem(item)
    const callId = String(item?.call_id || '')
    if (!callId || !paths.length) return
    pendingMutations.push({ callId, changes: paths.map(path => ({ path })), consumed: false })
    trimQueue(pendingMutations, MAX_RETAINED_FILE_ITEMS)
  }

  function ingestPatchApplyEnd(patchEnd) {
    const changes = patchChangesToFileChanges(patchEnd?.changes)
    if (!changes.length) return null

    const byCallId = pendingFileItems.find(entry => !entry.consumed && entry.callId && entry.callId === patchEnd?.call_id)
    const fileEntry = byCallId || findSingleMatch(pendingFileItems, changes)
    if (fileEntry) {
      fileEntry.consumed = true
      return {
        item: createCanonicalFileChangeItem(patchEnd, {
          canonicalId: fileEntry.id || `patch:${patchEnd.call_id || ''}`,
          callId: fileEntry.callId || patchEnd.call_id,
        }),
        matched: true,
      }
    }

    const mutationEntry = pendingMutations.find(entry => !entry.consumed && entry.callId === patchEnd?.call_id)
      || findSingleMatch(pendingMutations, changes)
    if (mutationEntry) mutationEntry.consumed = true

    const canonicalId = mutationEntry?.callId || `patch:${patchEnd?.call_id || ''}`
    pendingPatches.push({ patch: patchEnd, changes, canonicalId, consumed: false })
    trimQueue(pendingPatches, MAX_RETAINED_PATCHES)
    return {
      item: createCanonicalFileChangeItem(patchEnd, { canonicalId, callId: mutationEntry?.callId || patchEnd?.call_id }),
      matched: Boolean(mutationEntry),
    }
  }

  return {
    ingestFileChange,
    ingestMutationCall,
    ingestPatchApplyEnd,
  }
}

function isInternalExecWrapper(item) {
  return String(item?.type || '') === 'custom_tool_call'
    && String(item?.name || '').toLowerCase() === 'exec'
}

function findPatchWrapperCallId(pendingCalls, patchEnd) {
  if (!pendingCalls || !patchEnd) return ''
  const entries = Object.entries(pendingCalls)
    .filter(([, entry]) => entry?.call && (
      isPatchWrapperCall(entry.call)
      || isExecCommandPatchCall(entry.call)
      || (patchEnd._sourceType === 'item_completed_file_change' && entry.call.type === 'function_call' && ['exec_command', 'shell_command'].includes(String(entry.call.name || '').toLowerCase()))
    ))
  const direct = entries.find(([callId]) => callId === patchEnd.call_id)
  if (direct) return direct[0]

  const changedPaths = patchChangesToFileChanges(patchEnd.changes)
  const matches = entries.filter(([, entry]) => {
    const callPaths = isPatchWrapperCall(entry.call)
      ? extractPatchPathsFromInput(entry.call.input)
      : extractExecCommandPatchPaths(entry.call)
    return isSamePathSet(callPaths, changedPaths)
  })
  return matches.length === 1 ? matches[0][0] : ''
}

module.exports = {
  MAX_PATCH_DIFF_BYTES,
  MAX_PATCH_DIFF_LINES,
  MAX_RETAINED_FILE_ITEMS,
  MAX_RETAINED_PATCHES,
  createCanonicalFileChangeItem,
  createFileChangeEventReducer,
  extractExecCommandPatchPaths,
  extractPatchPathsFromInput,
  extractMutationPathsFromItem,
  extractRolloutFileChangePayload,
  findPatchWrapperCallId,
  isBinaryDiffText,
  isExecCommandPatchCall,
  isPatchWrapperCall,
  isInternalExecWrapper,
  normalizeDiffLf,
  normalizeFileChangePath,
  patchChangesToFileChanges,
  sanitizeUnifiedDiffText,
  synthesizeUnifiedDiffFromContent,
}
