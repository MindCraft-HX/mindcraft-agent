import { normalizeToolStatus } from '../../agentCommon/composables/createAgentStreamComposable.mjs'
import { buildDiffLinesEnhanced, normalizeDiffText } from '../../agentCommon/utils/helpers.js'

export function normalizeAntigravityDisplayPath(rawPath) {
  return String(rawPath || '').replace(/^\/([A-Za-z]:[\\/])/, '$1')
}

function parseToolObject(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw)
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
    } catch (_) {
      return null
    }
  }
  return null
}

function splitContentLines(value) {
  const text = normalizeDiffText(value)
  if (!text) return []
  return text.replace(/\n$/, '').split('\n')
}

const MAX_SERIALIZED_UNIFIED_DIFF_LINES = 400

function diffLinesToUnifiedDiff(path, diffLines, maxLines = MAX_SERIALIZED_UNIFIED_DIFF_LINES) {
  if (!Array.isArray(diffLines) || !diffLines.length) return ''
  const bodyLines = []
  for (const entry of diffLines) {
    if (entry.type === 'ctx') {
      bodyLines.push(` ${entry.text ?? ''}`)
    } else if (entry.type === 'hunk') {
      for (const line of (entry.del || [])) bodyLines.push(`-${line}`)
      for (const line of (entry.add || [])) bodyLines.push(`+${line}`)
    }
    if (bodyLines.length >= maxLines) break
  }
  if (!bodyLines.length) return ''
  const body = bodyLines.slice(0, maxLines).join('\n')
  return path ? `--- a/${path}\n+++ b/${path}\n@@\n${body}` : body
}

export function antigravityActivityLabel() {
  return ''
}

export function antigravityToolInput(item = {}) {
  const rawObj = parseToolObject(item.rawInput)
  if (rawObj && Object.keys(rawObj).length) return rawObj
  const argObj = parseToolObject(item.arguments)
  if (argObj && Object.keys(argObj).length) return argObj
  return rawObj || argObj || {}
}

export function antigravityToolPath(item = {}) {
  const input = antigravityToolInput(item)
  return normalizeAntigravityDisplayPath(
    item.changes?.[0]?.path
    || item.locations?.[0]?.path
    || input.Path || input.path || input.file_path || input.filePath || input.filename || input.File || input.TargetFile
    || '',
  )
}

export function antigravityToolCommand(item = {}) {
  if (typeof item.command === 'string' && item.command.trim()) return item.command
  const input = antigravityToolInput(item)
  const raw = input.CommandLine ?? input.commandLine ?? input.command ?? input.cmd ?? input.Command
  if (Array.isArray(raw)) return raw.map(part => String(part ?? '')).join(' ').trim()
  return typeof raw === 'string' ? raw : ''
}

export function antigravityMcpIdentity(item = {}) {
  const rawName = String(item.name || '').trim()
  const lower = rawName.toLowerCase()
  const rawInput = parseToolObject(item.rawInput) || {}
  const argInput = parseToolObject(item.arguments) || {}
  const combinedInput = { ...argInput, ...rawInput }

  if (
    item.type === 'mcp_tool_call'
    || lower === 'call_mcp_tool'
    || Boolean(combinedInput.ServerName && combinedInput.ToolName)
    || Boolean(combinedInput.serverName && combinedInput.toolName)
  ) {
    const serverName = String(
      item.server ?? combinedInput.ServerName ?? combinedInput.serverName ?? combinedInput.server_name ?? combinedInput.server ?? '',
    ).trim()
    const mcpToolName = String(
      item.tool ?? combinedInput.ToolName ?? combinedInput.toolName ?? combinedInput.tool_name ?? combinedInput.tool ?? '',
    ).trim()
    let args = {}
    if (item.type === 'mcp_tool_call' && item.arguments !== undefined && !('ServerName' in argInput && 'ToolName' in argInput)) {
      args = parseToolObject(item.arguments) ?? (typeof item.arguments === 'object' && item.arguments ? item.arguments : {})
    } else {
      const nested = combinedInput.Arguments ?? combinedInput.arguments ?? combinedInput.args
      args = parseToolObject(nested) ?? (nested && typeof nested === 'object' ? nested : {})
    }
    return { isMcp: true, serverName, mcpToolName, args }
  }

  if (lower.startsWith('mcp__')) {
    const parts = rawName.split('__')
    const serverName = parts[1] || ''
    const mcpToolName = parts.slice(2).join('__')
    if (serverName && mcpToolName) {
      return { isMcp: true, serverName, mcpToolName, args: antigravityToolInput(item) }
    }
  }

  const slashMatch = /^([A-Za-z0-9._-]+)\/([A-Za-z0-9._:-]+)$/.exec(rawName)
  if (slashMatch) {
    return { isMcp: true, serverName: slashMatch[1], mcpToolName: slashMatch[2], args: antigravityToolInput(item) }
  }

  return { isMcp: false, serverName: '', mcpToolName: '', args: {} }
}

function formatAntigravityMcpOutput(raw) {
  if (raw === undefined || raw === null || raw === '') return ''
  if (typeof raw !== 'string') {
    try { return JSON.stringify(raw, null, 2) } catch (_) { return String(raw) }
  }
  const trimmed = raw.trim()
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try { return JSON.stringify(JSON.parse(trimmed), null, 2) } catch (_) { return raw }
  }
  return raw
}

export function antigravityFileChanges(item = {}) {
  if (Array.isArray(item.changes) && item.changes.length) {
    return item.changes.map(change => {
      const path = normalizeAntigravityDisplayPath(change.path)
      const newText = normalizeDiffText(change.newText ?? '')
      const hasOld = typeof change.oldText === 'string'
      if (hasOld) {
        const diffLines = buildDiffLinesEnhanced(change.oldText, newText, { contextRadius: 3 })
        const hunks = diffLines
          .filter(entry => entry.type === 'hunk')
          .map(entry => ({ del: entry.del || [], add: entry.add || [] }))
        return {
          path,
          operation: 'update',
          unified_diff: diffLinesToUnifiedDiff(path, diffLines),
          ...(hunks.length ? { _diffHunks: hunks } : {}),
          diffLines,
        }
      }
      const newLines = splitContentLines(newText)
      const diffLines = newLines.length ? [{ type: 'hunk', del: [], add: newLines }] : []
      return {
        path,
        operation: 'create',
        unified_diff: diffLinesToUnifiedDiff(path, diffLines),
        ...(newLines.length ? { _diffHunks: [{ del: [], add: newLines }] } : {}),
        diffLines,
      }
    })
  }

  const input = antigravityToolInput(item)
  const path = antigravityToolPath(item)

  if (Array.isArray(input.Edits) && input.Edits.length) {
    const diffLines = []
    const hunks = []
    for (const edit of input.Edits) {
      if (!edit || (edit.Target === undefined && edit.Replacement === undefined)) continue
      const editDiff = buildDiffLinesEnhanced(edit.Target ?? '', edit.Replacement ?? '', { contextRadius: 3 })
      for (const entry of editDiff) {
        diffLines.push(entry)
        if (entry.type === 'hunk' && (entry.del?.length || entry.add?.length)) {
          hunks.push({ del: entry.del || [], add: entry.add || [] })
        }
      }
    }
    if (hunks.length) {
      return [{
        path,
        operation: 'update',
        unified_diff: diffLinesToUnifiedDiff(path, diffLines),
        _diffHunks: hunks,
        diffLines,
      }]
    }
  }

  if (
    input.Target !== undefined || input.Replacement !== undefined
    || input.old_string !== undefined || input.new_string !== undefined
    || input.old_str !== undefined || input.new_str !== undefined
  ) {
    const oldStr = String(input.Target ?? input.old_string ?? input.old_str ?? '')
    const newStr = String(input.Replacement ?? input.new_string ?? input.new_str ?? '')
    const diffLines = buildDiffLinesEnhanced(oldStr, newStr, { contextRadius: 3 })
    const hunks = diffLines
      .filter(entry => entry.type === 'hunk')
      .map(entry => ({ del: entry.del || [], add: entry.add || [] }))
    if (hunks.length) {
      return [{
        path,
        operation: 'update',
        unified_diff: diffLinesToUnifiedDiff(path, diffLines),
        _diffHunks: hunks,
        diffLines,
      }]
    }
  }

  if (typeof (input.Content ?? input.content) === 'string') {
    const content = normalizeDiffText(input.Content ?? input.content)
    const add = splitContentLines(content)
    const diffLines = add.length ? [{ type: 'hunk', del: [], add }] : []
    return [{
      path,
      operation: 'create',
      unified_diff: diffLinesToUnifiedDiff(path, diffLines),
      ...(add.length ? { _diffHunks: [{ del: [], add }] } : {}),
      diffLines,
    }]
  }

  return []
}

function antigravityToolInputText(item = {}, extra = {}, fallbackText = '') {
  const input = antigravityToolInput(item)
  if (!Object.keys(input).length && fallbackText) return fallbackText
  return JSON.stringify({ input, ...extra }, null, 2)
}

function mergeReasoningText(item = {}, existing = null) {
  const incoming = String(item.text || '')
  const prev = String(existing?.text || '')
  if (!incoming) return prev
  if (!prev || item.cumulative === true) return incoming
  if (incoming === prev || incoming.startsWith(prev)) return incoming
  return prev + incoming
}

export const ANTIGRAVITY_ITEM_TOOL_HANDLERS = {
  read: {
    toolName: item => item.name || 'read_file',
    baseProps: item => ({
      filePath: antigravityToolPath(item), expanded: false,
      readContent: item.aggregated_output || '', newContent: '', diffLines: [],
    }),
    mergeProps: (item, existing) => ({
      toolName: item.name || existing?.toolName || 'read_file',
      filePath: antigravityToolPath(item) || existing?.filePath || '',
      readContent: item.aggregated_output || existing?.readContent || '',
      toolResultContent: item.aggregated_output || existing?.toolResultContent || '',
      text: antigravityToolInputText(item, {}, existing?.text || ''),
    }),
    status: (item, isFinal) => normalizeToolStatus(item.status, isFinal),
  },
  reasoning: {
    toolName: 'thinking',
    baseProps: () => ({ expanded: false, newContent: '', diffLines: [] }),
    mergeProps: (item, existing) => {
      const text = mergeReasoningText(item, existing)
      return { text, newContent: text }
    },
    status: (_item, isFinal) => isFinal ? 'done' : 'running',
  },
  command_execution: {
    toolName: 'shell',
    baseProps: (item, tab) => ({
      filePath: '', bashCmd: antigravityToolCommand(item), bashCwd: tab?.cwd || '', expanded: true,
      newContent: item.aggregated_output || '', diffLines: [],
    }),
    mergeProps: (item, existing) => {
      const command = antigravityToolCommand(item) || existing?.bashCmd || ''
      const output = item.aggregated_output || existing?.bashOutput || ''
      return {
        toolName: 'shell',
        bashCmd: command,
        bashOutput: output,
        newContent: output,
        text: JSON.stringify({
          command,
          ...(item.toolSummary ? { summary: item.toolSummary } : {}),
          status: item.status,
        }, null, 2),
      }
    },
    status: (item, isFinal) => normalizeToolStatus(item.status, isFinal),
  },
  file_change: {
    toolName: 'file_change',
    baseProps: item => ({
      filePath: antigravityToolPath(item),
      expanded: true, newContent: item.aggregated_output || '', diffLines: [],
    }),
    mergeProps: (item, existing) => {
      const nextChanges = antigravityFileChanges(item)
      const changes = nextChanges.length ? nextChanges : (existing?._fileChanges || [])
      const output = item.aggregated_output || existing?.toolResultContent || ''
      return {
        toolName: 'file_change',
        filePath: antigravityToolPath(item) || existing?.filePath || '',
        _fileChanges: changes,
        toolResultContent: output,
        newContent: item.aggregated_output || existing?.newContent || '',
        text: antigravityToolInputText(item, {}, existing?.text || ''),
      }
    },
    status: (item, isFinal) => normalizeToolStatus(item.status, isFinal),
  },
  mcp_tool_call: {
    toolName: 'mcp_tool',
    baseProps: item => {
      const { serverName, mcpToolName } = antigravityMcpIdentity(item)
      return {
        expanded: true,
        filePath: '',
        bashCmd: '',
        bashCwd: '',
        newContent: '',
        diffLines: [],
        serverName,
        mcpToolName,
      }
    },
    mergeProps: (item, existing) => {
      const { serverName, mcpToolName, args } = antigravityMcpIdentity(item)
      const hasArgs = Object.keys(args).length > 0
      const prevText = existing?.text && existing.text !== '{}' ? existing.text : ''
      const output = formatAntigravityMcpOutput(item.aggregated_output)
      return {
        toolName: 'mcp_tool',
        filePath: '',
        bashCmd: '',
        bashCwd: '',
        serverName: serverName || existing?.serverName || '',
        mcpToolName: mcpToolName || existing?.mcpToolName || '',
        text: hasArgs ? JSON.stringify(args, null, 2) : (prevText || JSON.stringify(args, null, 2)),
        toolResultContent: output || existing?.toolResultContent || '',
      }
    },
    status: (item, isFinal) => normalizeToolStatus(item.status, isFinal),
  },
  error: {
    toolName: 'error',
    baseProps: () => ({ expanded: true, newContent: '', diffLines: [] }),
    mergeProps: item => ({ text: item.text || item.message || '' }),
    status: () => 'error',
  },
}
