import { applyToolResult } from '../../agentCommon/utils/helpers.js'

const SUBAGENT_RESULT_TOOL_NAMES = new Set([
  'agent',
  'task',
  'sendmessage',
  'send_message',
  'taskoutput',
  'task_output',
])

function hasOwn(object, key) {
  return Boolean(object && typeof object === 'object'
    && Object.prototype.hasOwnProperty.call(object, key))
}

function readOwnToolUseResult(object) {
  if (hasOwn(object, 'tool_use_result')) return object.tool_use_result
  if (hasOwn(object, 'toolUseResult')) return object.toolUseResult
  return undefined
}

/**
 * Resolve structured output for one tool_result block. An outer SDK toolUseResult is
 * unambiguous only when the message contains a single tool_result; never copy it onto
 * multiple parallel tool calls. Block-local structured output always takes precedence.
 */
export function getClaudeToolUseResult(entry, block) {
  const own = readOwnToolUseResult(block)
  if (own !== undefined) return own
  const outer = readOwnToolUseResult(entry)
  if (outer === undefined) return undefined
  const content = entry?.message?.content ?? entry?.content
  if (Array.isArray(content)) {
    const resultBlockCount = content.reduce(
      (count, item) => count + (item?.type === 'tool_result' ? 1 : 0),
      0,
    )
    if (resultBlockCount > 1) return undefined
  }
  return outer
}

function selectSubagentResult(content, structuredResult) {
  if (structuredResult !== undefined && structuredResult !== null) return structuredResult
  if (content && typeof content === 'object' && !Array.isArray(content)) {
    const nested = readOwnToolUseResult(content)
    return nested !== undefined ? nested : content
  }
  return content
}

function serializeSubagentResult(value) {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    if (!value.length) return ''
    try { return JSON.stringify(value) } catch (_) { return '' }
  }
  if (value && typeof value === 'object') {
    if (!Object.keys(value).length) return ''
    try { return JSON.stringify(value) } catch (_) { return '' }
  }
  return ''
}

/**
 * Keep the shared Read/Bash/Edit/todo behavior intact, then supplement only Claude's
 * subagent tools with the full result payload required by their dedicated card.
 * Objects/content blocks stay losslessly JSON-encoded because toolResultContent is a
 * string across the rest of the message pipeline; subagentCard.mjs parses it back.
 */
export function applyClaudeToolResult(
  messages,
  toolUseId,
  content,
  isErrorFlag,
  toolDeps,
  structuredResult,
  preserveExistingResult = false,
) {
  applyToolResult(messages, toolUseId, content, isErrorFlag, toolDeps)
  if (!Array.isArray(messages) || !toolUseId) return
  const target = messages.find(message => message?.role === 'tool' && message.toolUseId === toolUseId)
  if (!target || !SUBAGENT_RESULT_TOOL_NAMES.has(String(target.toolName || '').trim().toLowerCase())) return
  // Late task_notification summaries may fill an empty result, but must not replace
  // a richer structured report that arrived on the tool_result itself.
  if (preserveExistingResult && target.toolResultContent) return
  const serialized = serializeSubagentResult(selectSubagentResult(content, structuredResult))
  if (serialized) target.toolResultContent = serialized
}
