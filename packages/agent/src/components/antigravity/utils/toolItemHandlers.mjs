import { normalizeToolStatus } from '../../agentCommon/composables/createAgentStreamComposable.mjs'

export function antigravityActivityLabel(toolName) {
  const name = String(toolName || '').toLowerCase()
  if (['shell', 'bash', 'execute', 'command_execution', 'run_command'].includes(name)) return 'Ran'
  if (['file_change', 'write_file', 'edit', 'str_replace'].includes(name)) return 'Edited'
  if (['thinking', 'reasoning'].includes(name)) return 'Thinking'
  return 'Tool'
}

export function antigravityFileChanges(item = {}) {
  return (Array.isArray(item.changes) ? item.changes : []).map(change => {
    const newText = String(change.newText || '')
    const additions = newText.split('\n').map(line => `+${line}`).join('\n')
    return {
      path: String(change.path || ''),
      operation: 'update',
      unified_diff: change.path ? `--- a/${change.path}\n+++ b/${change.path}\n@@\n${additions}` : additions,
      diffLines: [],
    }
  })
}

export const ANTIGRAVITY_ITEM_TOOL_HANDLERS = {
  reasoning: {
    toolName: 'thinking',
    baseProps: () => ({ expanded: false, newContent: '', diffLines: [] }),
    mergeProps: item => ({ text: item.text || '', newContent: item.text || '' }),
    status: (_item, isFinal) => isFinal ? 'done' : 'running',
  },
  command_execution: {
    toolName: 'shell',
    baseProps: (item, tab) => ({
      filePath: '', bashCmd: item.command || '', bashCwd: tab.cwd || '', expanded: true,
      newContent: item.aggregated_output || '', diffLines: [],
    }),
    mergeProps: (item, existing) => ({
      bashCmd: item.command || existing?.bashCmd || '',
      bashOutput: item.aggregated_output || '',
      newContent: item.aggregated_output || '',
      text: JSON.stringify({ command: item.command || existing?.bashCmd || '', status: item.status }, null, 2),
    }),
    status: (item, isFinal) => normalizeToolStatus(item.status, isFinal),
  },
  file_change: {
    toolName: 'file_change',
    baseProps: item => ({
      filePath: item.changes?.[0]?.path || item.locations?.[0]?.path || '',
      expanded: true, newContent: item.aggregated_output || '', diffLines: [],
    }),
    mergeProps: item => ({
      _fileChanges: antigravityFileChanges(item),
      toolResultContent: item.aggregated_output || '',
      newContent: item.aggregated_output || '',
      text: JSON.stringify({ changes: antigravityFileChanges(item) }, null, 2),
    }),
    status: (item, isFinal) => normalizeToolStatus(item.status, isFinal),
  },
  error: {
    toolName: 'error',
    baseProps: () => ({ expanded: true, newContent: '', diffLines: [] }),
    mergeProps: item => ({ text: item.text || item.message || '' }),
    status: () => 'error',
  },
}
