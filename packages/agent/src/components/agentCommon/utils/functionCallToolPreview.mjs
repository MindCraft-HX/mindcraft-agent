import {
  isBashToolName,
  isEditToolName,
  isReadToolName,
  isWriteToolName,
} from './toolNameMatchers.mjs'

function pickFirstString(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value) return value
  }
  return ''
}

export function buildFunctionCallToolState({
  toolName,
  args = {},
  isWriteTool = () => false,
  isEditTool = () => false,
  isBashTool = () => false,
  isReadTool = () => false,
} = {}) {
  const normalizedToolName = String(toolName || '')
  const isAgent = normalizedToolName === 'multi_agent_v1'
  const isWrite = isWriteTool(normalizedToolName) || isWriteToolName(normalizedToolName)
  const isEdit = isEditTool(normalizedToolName) || isEditToolName(normalizedToolName)
  const isBash = isBashTool(normalizedToolName) || isBashToolName(normalizedToolName)
  const isRead = isReadTool(normalizedToolName) || isReadToolName(normalizedToolName)

  const filePath = pickFirstString(args.path, args.Path, args.file_path, args.filePath, args.filename, args.File, args.TargetFile)
  const bashCmd = isBash ? pickFirstString(args.CommandLine, args.commandLine, args.command, args.cmd, args.Command) : ''
  const readContent = isRead ? pickFirstString(args.content, args.Content, args.file_content, args.output) : ''

  const newContent = isWrite
    ? pickFirstString(args.content, args.Content, args.new_content, args.file_content, args.new_string, args.new_str)
    : isEdit
      ? pickFirstString(args.new_string, args.Replacement, args.new_str, args.new_content, args.content, args.Content)
      : ''

  const oldStr = isWrite
    ? pickFirstString(args.old_string, args.old_str, args.old_content, args._oldContent)
    : isEdit
      ? pickFirstString(args.old_string, args.Target, args.old_str, args.old_content)
      : ''

  const newStr = isWrite || isEdit ? newContent : ''

  const agentPayload = isAgent
    ? {
        subagent_type: pickFirstString(args.subagent_type, args.agent_type, args.type) || 'general',
        model: pickFirstString(args.model, args.agent_model),
        description: pickFirstString(args.description, args.task, args.summary),
        prompt: pickFirstString(args.prompt, args.instructions),
      }
    : {}

  return {
    filePath,
    bashCmd,
    readContent,
    newContent,
    diffLines: [],
    _diffInput: (isWrite || isEdit)
      ? {
          oldStr,
          newStr,
        }
      : null,
    ...agentPayload,
  }
}
