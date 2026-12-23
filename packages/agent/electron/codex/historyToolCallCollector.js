'use strict'

const {
  createCanonicalFileChangeItem,
  extractRolloutFileChangePayload,
  findPatchWrapperCallId,
  isExecCommandPatchCall,
  isInternalExecWrapper,
  isPatchWrapperCall,
} = require('./fileChangeEventReducer')

const EXEC_PATCH_FAILURE_OUTPUT_RE = /(?:Process exited with code|Exit code:)\s*(?!0\b)-?\d+|Invalid patch:|Invalid patch\b|apply_patch verification failed/i

function hasRecordedOutput(entry) {
  return Boolean(entry && (entry.hasOutput || Object.prototype.hasOwnProperty.call(entry, 'output')))
}

function isFailedExecPatchOutput(outputText) {
  return typeof outputText === 'string' && EXEC_PATCH_FAILURE_OUTPUT_RE.test(outputText)
}

const STEP_BOUNDARY_PAYLOAD_TYPES = new Set([
  'reasoning',
  'agent_reasoning',
  'message',
  'agent_message',
  'user_message',
  'task_complete',
  'task_started',
])

/**
 * Replays the JSONL tool-call triplet without making UI assumptions. The caller
 * maps emitted actions to renderer messages, so both history pagination paths
 * share the same association rules.
 */
function createHistoryToolCallCollector({ onAction }) {
  const pendingCalls = Object.create(null)
  const seenCallIds = new Set()
  const seenPatchIds = new Set()

  function isInternalControlCall(payload) {
    return payload?.type === 'function_call' && String(payload.name || '').toLowerCase() === 'wait'
  }

  function emitCanonicalPatch(patchEnd, callId = '') {
    const patchId = String(patchEnd?.call_id || '')
    if (!patchId || seenPatchIds.has(patchId)) return
    seenPatchIds.add(patchId)
    onAction({
      kind: 'file_change',
      item: createCanonicalFileChangeItem(patchEnd, {
        canonicalId: callId || `patch:${patchId}`,
        callId: callId || patchId,
      }),
    })
  }

  function tryFlushCall(callId, { isFinalFlush = false } = {}) {
    const entry = pendingCalls[callId]
    if (!entry?.call || seenCallIds.has(callId)) return
    const hasOutput = hasRecordedOutput(entry)
    // Native apply_patch emits patch_apply_end under the same call ID. An exec
    // wrapper can use a different ID, so wait for path-based association.
    if (isPatchWrapperCall(entry.call) && !entry.patchEnd) return
    // Codex 0.162+ invokes apply_patch via function_call(exec_command); wait
    // until item_completed(FileChange) arrives unless output already proved no
    // FileChange will follow (non-zero exit / patch error / CommandExecution)
    // or a step/final boundary flushes completed calls in timeline order.
    if (
      !isFinalFlush
      && isExecCommandPatchCall(entry.call)
      && !entry.patchEnd
      && !(hasOutput && (entry.isCommandExecution || isFailedExecPatchOutput(entry.output)))
    ) {
      return
    }
    if (!entry.patchEnd && !hasOutput && !isInternalExecWrapper(entry.call)) return

    seenCallIds.add(callId)
    if (entry.patchEnd && (isPatchWrapperCall(entry.call) || isExecCommandPatchCall(entry.call) || entry.patchEnd._sourceType === 'item_completed_file_change')) {
      emitCanonicalPatch(entry.patchEnd, callId)
    } else if (!isPatchWrapperCall(entry.call) && !isInternalExecWrapper(entry.call)) {
      onAction({ kind: 'tool', call: entry.call, output: entry.output ?? '' })
    }
    delete pendingCalls[callId]
  }

  function ingest(payload) {
    if (!payload || typeof payload !== 'object') return false

    if (payload.type === 'custom_tool_call' || payload.type === 'function_call') {
      flushCompleted()
      if (!payload.call_id) return true
      if (isInternalControlCall(payload)) return true
      pendingCalls[payload.call_id] = { call: payload, hasOutput: false }
      return true
    }

    if (payload.type === 'custom_tool_call_output' || payload.type === 'function_call_output') {
      if (seenCallIds.has(payload.call_id)) return true
      const entry = pendingCalls[payload.call_id]
      if (entry) {
        entry.output = typeof payload.output === 'string' ? payload.output : String(payload.output ?? '')
        entry.hasOutput = true
        tryFlushCall(payload.call_id)
      }
      return true
    }

    const patchPayload = extractRolloutFileChangePayload(payload)
    if (patchPayload) {
      const wrapperCallId = findPatchWrapperCallId(pendingCalls, patchPayload)
      if (wrapperCallId) {
        pendingCalls[wrapperCallId].patchEnd = patchPayload
        tryFlushCall(wrapperCallId)
      } else {
        emitCanonicalPatch(patchPayload)
      }
      return true
    }

    if (payload.type === 'item_completed' && payload.item?.type === 'CommandExecution' && payload.item.id) {
      const entry = pendingCalls[payload.item.id]
      if (entry) {
        entry.isCommandExecution = true
        tryFlushCall(payload.item.id)
      }
      return false
    }

    if (
      STEP_BOUNDARY_PAYLOAD_TYPES.has(payload.type)
      || (payload.type === 'item_completed' && (payload.item?.type === 'Reasoning' || payload.item?.type === 'AgentMessage'))
    ) {
      flushCompleted()
      return false
    }

    return false
  }

  function flushCompleted() {
    for (const callId in pendingCalls) {
      const entry = pendingCalls[callId]
      if (!hasRecordedOutput(entry) && !isInternalExecWrapper(entry?.call)) continue
      tryFlushCall(callId, { isFinalFlush: true })
    }
  }

  return { ingest, flushCompleted }
}

module.exports = { createHistoryToolCallCollector }
