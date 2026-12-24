/**
 * Provider-neutral parser for in-process subagent / multi-agent tool cards.
 *
 * This module deliberately has no Vue, Electron, or provider-runtime dependency. It accepts
 * the normalized message shapes emitted by all agent streams and keeps Markdown rendering out
 * of the identity/header path. Cross-session MindCraft orchestration is a different feature and
 * is explicitly rejected here.
 */

import { shortModelName } from '../../../utils/modelDisplay.mjs'
import { stripMarkdownForSingleLine } from './orchestratorCard.mjs'

export { stripMarkdownForSingleLine } from './orchestratorCard.mjs'

export const SUBAGENT_KINDS = Object.freeze({
  SPAWN: 'spawn',
  MESSAGE: 'message',
  WAIT: 'wait',
  DEFINE: 'define',
  MANAGE: 'manage',
  SWARM: 'swarm',
})

const TOOL_KIND = Object.freeze({
  agent: SUBAGENT_KINDS.SPAWN,
  multi_agent_v1: SUBAGENT_KINDS.SPAWN,
  task: SUBAGENT_KINDS.SPAWN,
  invoke_subagent: SUBAGENT_KINDS.SPAWN,
  spawn_agent: SUBAGENT_KINDS.SPAWN,
  dispatch_subagent: SUBAGENT_KINDS.SPAWN,
  subagent: SUBAGENT_KINDS.SPAWN,
  sendmessage: SUBAGENT_KINDS.MESSAGE,
  send_message: SUBAGENT_KINDS.MESSAGE,
  send_input: SUBAGENT_KINDS.MESSAGE,
  wait: SUBAGENT_KINDS.WAIT,
  wait_agent: SUBAGENT_KINDS.WAIT,
  taskoutput: SUBAGENT_KINDS.WAIT,
  task_output: SUBAGENT_KINDS.WAIT,
  define_subagent: SUBAGENT_KINDS.DEFINE,
  manage_subagents: SUBAGENT_KINDS.MANAGE,
  close_agent: SUBAGENT_KINDS.MANAGE,
  resume_agent: SUBAGENT_KINDS.MANAGE,
  teamcreate: SUBAGENT_KINDS.MANAGE,
  team_create: SUBAGENT_KINDS.MANAGE,
  swarm: SUBAGENT_KINDS.SWARM,
  run_workflow: SUBAGENT_KINDS.SWARM,
})

const GENERIC_MULTI_AGENT_NAMES = new Set([
  'multi_agent_v1',
  'collab_tool_call',
  'collab_tool',
  'multi_agent',
])

// These are task/todo tools, not Claude's subagent-spawning `Task` tool.
const EXPLICIT_NON_SUBAGENT_NAMES = new Set([
  'taskcreate', 'task_create', 'taskupdate', 'task_update', 'taskdelete', 'task_delete',
  'tasklist', 'task_list', 'taskget', 'task_get', 'todowrite', 'todo_write', 'todoread',
  'todo_read', 'todolist', 'todo_list', 'update_steps', 'acp_plan',
])

const BADGE_TEXT = Object.freeze({
  spawn: ['派发子代理', 'Dispatch Subagent'],
  message: ['代理消息', 'Message Subagent'],
  wait: ['等待子代理', 'Wait for Subagents'],
  define: ['定义子代理', 'Define Subagent'],
  manage: ['管理子代理', 'Manage Subagents'],
  swarm: ['协作集群', 'Agent Swarm'],
  workflow: ['工作流', 'Workflow'],
})

function canonicalKey(key) {
  return String(key || '').replace(/[_-]/g, '').toLowerCase()
}

function readField(object, ...names) {
  if (!object || typeof object !== 'object' || Array.isArray(object)) return undefined
  const wanted = new Set(names.map(canonicalKey))
  for (const [key, value] of Object.entries(object)) {
    if (wanted.has(canonicalKey(key)) && value !== undefined && value !== null) return value
  }
  return undefined
}

function stringField(object, ...names) {
  const value = readField(object, ...names)
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

function boolField(object, ...names) {
  const value = readField(object, ...names)
  return value === true || value === 1 || String(value || '').toLowerCase() === 'true'
}

function normalizeToolToken(value) {
  return String(value || '').trim().toLowerCase()
}

function tryParseJson(raw) {
  if (raw && typeof raw === 'object') return raw
  if (typeof raw !== 'string') return null
  const text = raw.trim()
  if (!text || (!text.startsWith('{') && !text.startsWith('[') && !text.startsWith('"'))) return null
  try {
    return JSON.parse(text)
  } catch (_) {
    return null
  }
}

function tryParseObject(raw) {
  const parsed = tryParseJson(raw)
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
}

function rawInputObject(msg) {
  return tryParseObject(msg?.text)
    || tryParseObject(msg?.input)
    || tryParseObject(msg?.arguments)
    || (msg?.text && typeof msg.text === 'object' && !Array.isArray(msg.text) ? msg.text : null)
    || {}
}

function identityFromName(rawName) {
  const raw = String(rawName || '').trim()
  if (!raw) return null
  // Arbitrary MCP servers may also expose tools named Task/send_message. Only built-in
  // provider tools are in scope; orchestration MCP has its own dedicated card.
  if (/^mcp__/i.test(raw) || /mindcraft[-_]orchestrator/i.test(raw)) return null
  const token = normalizeToolToken(raw.includes('/') ? raw.slice(raw.lastIndexOf('/') + 1) : raw)
  if (EXPLICIT_NON_SUBAGENT_NAMES.has(token)) return null
  const kind = TOOL_KIND[token]
  return kind ? { isSubagent: true, toolName: token, kind } : null
}

function nestedToolIdentity(input, directName) {
  if (!GENERIC_MULTI_AGENT_NAMES.has(normalizeToolToken(directName))) return null
  const raw = rawInputObject(input)
  const nestedName = stringField(raw, 'tool_name', 'toolName', 'tool', 'method', 'name')
  const identity = identityFromName(nestedName)
  if (identity) return identity
  const nested = readField(raw, 'input', 'payload')
  if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
    const innerName = stringField(nested, 'tool_name', 'toolName', 'tool', 'method', 'name')
    return identityFromName(innerName)
  }
  return null
}

/**
 * Identify built-in subagent tools without confusing them with todo/task tracking or
 * MindCraft's cross-session orchestrator MCP tools.
 */
export function parseSubagentToolIdentity(input) {
  const empty = { isSubagent: false, toolName: '', kind: '' }
  if (!input) return empty
  if (typeof input === 'string') return identityFromName(input) || empty
  if (typeof input !== 'object') return empty

  const explicitName = normalizeToolToken(input.toolName || input.name)
  if (EXPLICIT_NON_SUBAGENT_NAMES.has(explicitName) || /orchestrate_/i.test(explicitName)) return empty

  const directCandidates = [input.toolName, input.mcpToolName, input.rawType, input.name]
  // Generic multi-agent envelopes may name the actual operation inside their JSON arguments.
  for (const candidate of directCandidates) {
    const nested = nestedToolIdentity(input, candidate)
    if (nested) return nested
  }
  for (const candidate of directCandidates) {
    const identity = identityFromName(candidate)
    if (identity) return identity
  }
  return empty
}

export function isSubagentToolMessage(msg) {
  return parseSubagentToolIdentity(msg).isSubagent
}

/** Unwrap direct provider inputs and Codex multi-agent/collab invocation envelopes. */
export function unwrapSubagentArgs(msg = {}) {
  const raw = rawInputObject(msg)
  const nestedName = stringField(raw, 'tool_name', 'toolName', 'tool', 'method')
  const directNames = [msg?.toolName, msg?.rawType, msg?.name].map(normalizeToolToken)
  const isWrapper = directNames.some(name => GENERIC_MULTI_AGENT_NAMES.has(name))
    || Boolean(identityFromName(nestedName) && readField(raw, 'arguments', 'args', 'params') !== undefined)
  if (isWrapper) {
    const nested = readField(raw, 'arguments', 'args', 'params', 'input', 'payload')
    const parsed = tryParseObject(nested)
    if (parsed) return parsed
    if (nested && typeof nested === 'object' && !Array.isArray(nested)) return nested
  }
  // Some stream adapters retain a single `{ input: {...} }` function-call envelope.
  if (raw.input && typeof raw.input === 'object' && !Array.isArray(raw.input)
    && Object.keys(raw).every(key => ['input', 'status', 'summary'].includes(key))) {
    return raw.input
  }
  return raw
}

function stringifyRaw(value) {
  if (typeof value === 'string') return value.trim()
  if (value === undefined || value === null) return ''
  try { return JSON.stringify(value, null, 2) } catch (_) { return String(value) }
}

function textFromContentBlocks(blocks) {
  if (!Array.isArray(blocks)) return ''
  return blocks.map(block => {
    if (typeof block === 'string') return block
    if (!block || typeof block !== 'object') return ''
    const text = readField(block, 'text')
    return typeof text === 'string' ? text : ''
  }).filter(text => text.trim()).join('\n\n').trim()
}

/**
 * Recursively remove JSON strings, MCP content blocks and common Ok/result envelopes.
 * The returned `data` remains available for ID/status extraction; `text` is only genuinely
 * human-readable text, never a JSON serialization manufactured for display.
 */
function unwrapResultValue(value, depth = 0) {
  if (depth > 7 || value === undefined || value === null) return { data: null, text: '', isError: false }
  if (typeof value === 'string') {
    const text = value.trim()
    if (!text) return { data: null, text: '', isError: false }
    const parsed = tryParseJson(text)
    if (parsed !== null && parsed !== value) return unwrapResultValue(parsed, depth + 1)
    return { data: null, text, isError: false }
  }
  if (Array.isArray(value)) {
    const blockText = textFromContentBlocks(value)
    if (blockText) return unwrapResultValue(blockText, depth + 1)
    return { data: value, text: '', isError: false }
  }
  if (typeof value !== 'object') return { data: null, text: String(value), isError: false }

  const isError = boolField(value, 'isError', 'is_error')
  const structured = readField(value, 'structuredContent', 'structured_content')
  if (structured && typeof structured === 'object') {
    const inner = unwrapResultValue(structured, depth + 1)
    return { ...inner, isError: isError || inner.isError }
  }

  const content = readField(value, 'content')
  if (Array.isArray(content) || typeof content === 'string') {
    const contentText = Array.isArray(content) ? textFromContentBlocks(content) : content
    if (contentText.trim()) {
      const inner = unwrapResultValue(contentText, depth + 1)
      // Keep SDK Agent metadata (agentId/status/usage) alongside a plain-text report.
      return { data: inner.data || value, text: inner.text, isError: isError || inner.isError }
    }
  }

  for (const wrapperName of ['Ok', 'ok']) {
    const wrapped = readField(value, wrapperName)
    if (wrapped && typeof wrapped === 'object') {
      const inner = unwrapResultValue(wrapped, depth + 1)
      return { ...inner, isError: isError || inner.isError }
    }
  }
  // A pure `{ result: ... }` transport envelope is different from a meaningful result field
  // accompanied by agent metadata/status, which must stay available to the normalizer.
  const result = readField(value, 'result')
  if (result !== undefined && Object.keys(value).every(key => ['result', 'isError', 'is_error'].includes(key))) {
    const inner = unwrapResultValue(result, depth + 1)
    return { ...inner, isError: isError || inner.isError }
  }
  return { data: value, text: '', isError }
}

export function unwrapSubagentResult(msg = {}) {
  const candidates = [
    msg?.tool_use_result, msg?.toolUseResult, msg?.toolResultContent,
    msg?.output, msg?.result, msg?.bashOutput,
  ]
  let raw = candidates.find(value => {
    if (typeof value === 'string') return Boolean(value.trim())
    return value !== undefined && value !== null
  })
  if (raw === undefined && typeof msg?.toolError === 'string' && msg.toolError.trim()) raw = msg.toolError
  if (raw === undefined) return { hasResult: false, data: null, text: '', rawText: '', isError: false }
  const unwrapped = unwrapResultValue(raw)
  return { hasResult: true, ...unwrapped, rawText: stringifyRaw(raw) }
}

function shortId(value) {
  const id = String(value || '').trim()
  if (!id) return ''
  return (id.length > 8 ? id.slice(-8) : id).replace(/^[-_:]+/, '')
}

function findAgentId(...objects) {
  for (const object of objects) {
    if (!object || typeof object !== 'object' || Array.isArray(object)) continue
    const direct = stringField(object,
      'agent_id', 'agentId', 'conversationId', 'conversation_id', 'receiver_thread_id',
      'thread_id', 'sessionId', 'session_id', 'task_id', 'taskId', 'id')
    if (direct) return direct
    for (const nestedName of ['agent', 'target', 'metadata']) {
      const nested = readField(object, nestedName)
      const nestedId = stringField(nested, 'agent_id', 'agentId', 'conversationId', 'id')
      if (nestedId) return nestedId
    }
  }
  return ''
}

function extractAgentIdFromText(text) {
  const match = /(?:^|\n)\s*(?:agentId|agent_id|conversationId)\s*:\s*([A-Za-z0-9_-]+)\s*(?=\n|$)/i.exec(String(text || ''))
  return match?.[1] || ''
}

function stripTrailingAgentId(text) {
  return String(text || '').replace(
    /(?:\n|^)\s*(?:agentId|agent_id|conversationId)\s*:\s*[A-Za-z0-9_-]+\s*(?=\n|$)/gi,
    '\n',
  ).trim()
}

function readableText(value, depth = 0) {
  if (depth > 5 || value === undefined || value === null) return ''
  if (typeof value === 'string') {
    const unwrapped = unwrapResultValue(value)
    return unwrapped.text || ''
  }
  if (Array.isArray(value)) return textFromContentBlocks(value)
  if (typeof value !== 'object') return ''
  const unwrapped = unwrapResultValue(value)
  if (unwrapped.text) return unwrapped.text
  for (const key of ['report', 'response', 'final_response', 'output', 'message', 'text', 'summary', 'result']) {
    const nested = readField(value, key)
    if (typeof nested === 'string' && nested.trim()) {
      const text = readableText(nested, depth + 1)
      if (text) return text
    }
  }
  return ''
}

function normalizeStatusState(raw, fallback = '') {
  const token = String(raw || fallback || '').trim().toLowerCase().replace(/[\s-]+/g, '_')
  if (['completed', 'complete', 'done', 'success', 'succeeded', 'finished', 'closed'].includes(token)) return 'completed'
  if (['error', 'failed', 'failure', 'cancelled', 'canceled', 'denied'].includes(token)) return 'error'
  if (['running', 'in_progress', 'started', 'working', 'streaming'].includes(token)) return 'running'
  if (['pending', 'waiting', 'queued', 'created', 'idle'].includes(token)) return 'pending'
  return token || 'pending'
}

function normalizeStatusItem(raw, fallbackId = '') {
  if (typeof raw === 'string') {
    const isReport = raw.length > 40 || /[\n*#`]/.test(raw)
    return {
      id: String(fallbackId || ''), agentIdShort: shortId(fallbackId), label: '',
      state: isReport ? 'completed' : normalizeStatusState(raw),
      summary: isReport ? stripMarkdownForSingleLine(raw).slice(0, 160) : '',
      resultMarkdown: isReport ? raw.trim() : '',
    }
  }
  if (!raw || typeof raw !== 'object') return null
  const id = stringField(raw, 'agent_id', 'agentId', 'conversationId', 'conversation_id', 'id', 'task_id') || String(fallbackId || '')
  const label = stringField(raw, 'nickname', 'name', 'Name', 'Role', 'role', 'agent_type', 'subagent_type', 'title')
  const completed = readField(raw, 'completed', 'complete', 'done')
  const failed = readField(raw, 'error', 'failed', 'failure')
  const running = readField(raw, 'running', 'in_progress')
  let state = normalizeStatusState(stringField(raw, 'status', 'state'))
  if (completed !== undefined && completed !== false) state = 'completed'
  else if (failed !== undefined && failed !== false) state = 'error'
  else if (running === true) state = 'running'
  const resultValue = [completed, failed, readField(raw, 'report', 'response', 'output', 'message', 'text', 'summary', 'result')]
    .find(value => typeof value === 'string' && value.trim())
  const resultMarkdown = stripTrailingAgentId(readableText(resultValue))
  return {
    id,
    agentIdShort: shortId(id),
    label,
    state,
    summary: resultMarkdown ? stripMarkdownForSingleLine(resultMarkdown).slice(0, 160) : '',
    resultMarkdown,
  }
}

function collectStatusItems(data) {
  if (!data) return []
  let rows = null
  if (Array.isArray(data)) rows = data
  else if (typeof data === 'object') {
    const statusMap = readField(data, 'status', 'statuses')
    if (statusMap && typeof statusMap === 'object' && !Array.isArray(statusMap)) {
      rows = Object.entries(statusMap).map(([id, value]) => ({ __mapId: id, __value: value }))
    } else if (Array.isArray(statusMap)) rows = statusMap
    else {
      const list = readField(data, 'agents', 'subagents', 'sessions', 'items', 'results', 'tasks')
      if (Array.isArray(list)) rows = list
    }
  }
  if (!rows) return []
  return rows.map(row => {
    if (row && typeof row === 'object' && '__mapId' in row) return normalizeStatusItem(row.__value, row.__mapId)
    return normalizeStatusItem(row)
  }).filter(Boolean).filter(row => row.id || row.label || row.summary || row.state !== 'pending')
}

function extractResultMarkdown(data, plainText, statusItems) {
  if (plainText) return stripTrailingAgentId(plainText)
  if (data && !Array.isArray(data) && typeof data === 'object') {
    const direct = readableText(data)
    if (direct) return stripTrailingAgentId(direct)
  }
  const reports = statusItems.filter(item => item.resultMarkdown)
  if (!reports.length) return ''
  if (reports.length === 1 && statusItems.length === 1) return reports[0].resultMarkdown
  return reports.map((item, index) => {
    const title = item.label || (item.agentIdShort ? `#${item.agentIdShort}` : `Agent ${index + 1}`)
    return `### ${title}\n\n${item.resultMarkdown}`
  }).join('\n\n')
}

function textFromInputItems(items) {
  if (!Array.isArray(items)) return ''
  return items.map(item => {
    if (typeof item === 'string') return item
    if (!item || typeof item !== 'object') return ''
    const direct = stringField(item, 'text', 'prompt', 'message')
    if (direct) return direct
    const content = readField(item, 'content')
    if (typeof content === 'string') return content
    return textFromContentBlocks(content)
  }).filter(text => text.trim()).join('\n\n').trim()
}

function buildPromptMarkdown(kind, toolName, args) {
  const prompt = stringField(args, 'Prompt', 'prompt', 'Message', 'message', 'content', 'instruction', 'instructions', 'input')
  if (kind === SUBAGENT_KINDS.DEFINE) {
    return stringField(args, 'SystemPrompt', 'system_prompt', 'systemPrompt') || prompt || stringField(args, 'Description', 'description')
  }
  if (kind === SUBAGENT_KINDS.SWARM) {
    const brief = stringField(args, 'brief', 'Brief', 'Description', 'description') || prompt
    const script = stringField(args, 'Script', 'script')
    const scriptPath = stringField(args, 'ScriptPath', 'scriptPath', 'script_path')
    const tasks = readField(args, 'tasks')
    const sections = []
    if (brief) sections.push(brief)
    if (Array.isArray(tasks) && tasks.length) {
      const lines = tasks.map((task, index) => {
        if (typeof task === 'string') return `${index + 1}. ${task}`
        const title = stringField(task, 'title', 'name', 'Role', 'role') || `Task ${index + 1}`
        const body = stringField(task, 'prompt', 'Prompt', 'brief', 'description', 'message')
        return `${index + 1}. **${title}**${body ? ` — ${body}` : ''}`
      })
      sections.push(lines.join('\n'))
    }
    if (script) sections.push(`\`\`\`javascript\n${script.replace(/```/g, '`` `')}\n\`\`\``)
    else if (scriptPath) sections.push(`\`${scriptPath}\``)
    return sections.join('\n\n').trim()
  }
  if (kind === SUBAGENT_KINDS.SPAWN) {
    return prompt || textFromInputItems(readField(args, 'items'))
      || stringField(args, 'task', 'brief', 'Description', 'description')
  }
  if (kind === SUBAGENT_KINDS.MESSAGE) return prompt || readableText(readField(args, 'content'))
  return prompt
}

function resolveRoleLabel(kind, args, agentId) {
  if (kind === SUBAGENT_KINDS.DEFINE) {
    return stringField(args, 'Name', 'name', 'Role', 'role', 'Description', 'description')
  }
  if (kind === SUBAGENT_KINDS.MESSAGE) {
    const recipient = stringField(args, 'Recipient', 'recipient', 'to', 'nickname', 'name', 'Name')
    if (recipient) return recipient
    return shortId(stringField(args, 'receiver_thread_id', 'id') || agentId)
  }
  if (kind === SUBAGENT_KINDS.SWARM) {
    return stringField(args, 'name', 'Name', 'title', 'Role', 'role', 'Description', 'description')
  }
  if (kind === SUBAGENT_KINDS.WAIT || kind === SUBAGENT_KINDS.MANAGE) {
    const name = stringField(args, 'nickname', 'name', 'Name', 'Role', 'role', 'Recipient', 'recipient')
    if (name) return name
    return shortId(stringField(args, 'id', 'conversationId') || agentId)
  }
  return stringField(args, 'Role', 'role', 'description', 'Description', 'task', 'summary', 'nickname', 'agent_nickname', 'name', 'Name')
}

function normalizeWorkspace(args) {
  const raw = stringField(args, 'Workspace', 'workspace', 'workspace_mode', 'workspaceMode', 'isolation')
  const token = raw.toLowerCase()
  if (['branch', 'isolated', 'isolate', 'worktree'].includes(token)) return 'branch'
  if (['share', 'shared', 'current', 'inherit'].includes(token)) return 'share'
  return raw
}

function badgeFor(kind, toolName) {
  const variant = toolName === 'run_workflow' ? 'workflow' : kind
  const [actionBadge, actionBadgeEn] = BADGE_TEXT[variant] || BADGE_TEXT.spawn
  return { actionBadge, actionBadgeEn, badgeKey: `subagentCard.badge${variant[0].toUpperCase()}${variant.slice(1)}` }
}

// Message-scoped derived card cache. Values (including null) are immutable view models;
// object identities catch structured input/result replacement without serializing large JSON.
const subagentCardCache = new WeakMap()
const subagentMemoObjectIds = new WeakMap()
let nextSubagentMemoObjectId = 1

function subagentMemoPart(value) {
  if (typeof value === 'string') {
    return `s:${value.length}:${value.slice(0, 48)}:${value.slice(-48)}`
  }
  if (value && typeof value === 'object') {
    let id = subagentMemoObjectIds.get(value)
    if (!id) {
      id = nextSubagentMemoObjectId++
      subagentMemoObjectIds.set(value, id)
    }
    return `o:${id}`
  }
  return `${typeof value}:${String(value ?? '')}`
}

function subagentCardSignature(msg) {
  return [
    msg?.toolName, msg?.rawType, msg?.name, msg?.mcpToolName, msg?.serverName,
    msg?.status, msg?.toolError, msg?.text, msg?.input, msg?.args, msg?.arguments,
    msg?.tool_use_result, msg?.toolUseResult, msg?.toolResultContent,
    msg?.output, msg?.result, msg?.bashOutput,
  ].map(subagentMemoPart).join('|')
}

function normalizeSubagentCardUncached(msg = {}) {
  const identity = parseSubagentToolIdentity(msg)
  if (!identity.isSubagent) return null
  const args = unwrapSubagentArgs(msg)
  const result = unwrapSubagentResult(msg)
  const statusItems = collectStatusItems(result.data)
  const resultMarkdown = extractResultMarkdown(result.data, result.text, statusItems)
  const textAgentId = extractAgentIdFromText(result.text)
  const agentId = findAgentId(result.data, args) || textAgentId
  const roleLabel = resolveRoleLabel(identity.kind, args, agentId)
    || stringField(result.data, 'nickname', 'agent_nickname', 'name', 'Name', 'Role')
  const agentType = stringField(args, 'TypeName', 'subagent_type', 'agent_type', 'agentType', 'type')
  const model = stringField(args, 'Model', 'model', 'agent_model')
  const promptMarkdown = buildPromptMarkdown(identity.kind, identity.toolName, args)
  const status = String(msg?.status || 'done')
  const dataError = stringField(result.data, 'error', 'Error')
  const isError = status === 'error' || status === 'denied' || result.isError
    || Boolean(String(msg?.toolError || '').trim()) || Boolean(dataError)
  const errorMessage = isError
    ? (String(msg?.toolError || '').trim() || dataError || resultMarkdown)
    : ''
  const previewSource = promptMarkdown || resultMarkdown
    || statusItems.map(item => item.summary).filter(Boolean).join(' · ')
  const rawInputDebug = Object.keys(args).length ? stringifyRaw(args) : stringifyRaw(msg?.text)
  const rawOutputDebug = result.rawText
  const workspaceMode = normalizeWorkspace(args)

  return {
    kind: identity.kind,
    toolName: identity.toolName,
    ...badgeFor(identity.kind, identity.toolName),
    roleLabel,
    agentType,
    modelInfo: model ? { model, shortModel: shortModelName(model) } : null,
    workspaceMode,
    isBackground: boolField(args, 'run_in_background', 'runInBackground', 'background')
      || stringField(args, 'isolation').toLowerCase() === 'remote',
    agentId,
    agentIdShort: shortId(agentId),
    singleLinePreview: stripMarkdownForSingleLine(previewSource).slice(0, 160),
    promptMarkdown,
    resultMarkdown,
    statusItems,
    status,
    isRunning: status === 'running' || status === 'pending',
    isError,
    errorMessage,
    rawDebug: { input: rawInputDebug, output: rawOutputDebug },
    args,
    data: result.data,
  }
}

/** Build the complete view model consumed by ToolAgent.vue. Returns null for other tools. */
export function normalizeSubagentCard(msg = {}) {
  if (!msg || typeof msg !== 'object') return normalizeSubagentCardUncached(msg)
  const sig = subagentCardSignature(msg)
  const cached = subagentCardCache.get(msg)
  if (cached?.sig === sig) return cached.value
  const value = normalizeSubagentCardUncached(msg)
  subagentCardCache.set(msg, { sig, value })
  return value
}
