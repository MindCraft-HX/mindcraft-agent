const WRITE_TOOL_NAMES = new Set([
  'write',
  'write_file',
  'create_file',
  'writefile',
])

const EDIT_TOOL_NAMES = new Set([
  'edit',
  'edit_file',
  'str_replace',
  'str_replace_editor',
  'str_replace_based_edit',
])

const READ_TOOL_NAMES = new Set([
  'read',
  'read_file',
])

const BASH_TOOL_NAMES = new Set([
  'bash',
  'shell',
  'shell_command',
  'execute',
  'command_execution',
  'run_command',
  'powershell',
])

function normalizeToolName(name) {
  return String(name || '').toLowerCase()
}

export function isWriteToolName(name) {
  return WRITE_TOOL_NAMES.has(normalizeToolName(name))
}

export function isEditToolName(name) {
  return EDIT_TOOL_NAMES.has(normalizeToolName(name))
}

export function isReadToolName(name) {
  return READ_TOOL_NAMES.has(normalizeToolName(name))
}

export function isBashToolName(name) {
  return BASH_TOOL_NAMES.has(normalizeToolName(name))
}

export function isFileMutationToolName(name) {
  const normalized = normalizeToolName(name)
  return normalized === 'file_change'
    || normalized === 'apply_patch'
    || isWriteToolName(normalized)
    || isEditToolName(normalized)
}
