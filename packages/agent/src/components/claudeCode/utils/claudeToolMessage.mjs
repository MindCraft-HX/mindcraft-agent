/** Claude 工具卡片消息工厂（与旧 claudeCode/index.vue createToolMessage 形状一致）。 */
export function makeClaudeToolMessage(getNextMsgId) {
  return function createToolMessage({
    toolName,
    status = 'running',
    toolUseId = null,
    requestId = null,
    sessionId = null,
    permDesc = '',
    filePath = '',
    bashCmd = '',
    bashCwd = '',
    text = '',
    newContent = '',
    diffLines = [],
    _diffInput = null,
    expanded = false,
  } = {}) {
    return {
      id: getNextMsgId(),
      role: 'tool',
      toolName: toolName || '',
      status,
      expanded: Boolean(expanded),
      toolUseId,
      requestId,
      sessionId,
      permDesc,
      filePath: filePath || '',
      bashCmd: bashCmd || '',
      bashCwd: bashCwd || '',
      bashOutput: '',
      readContent: '',
      toolError: '',
      toolResultContent: '',
      text: text || '',
      newContent: newContent || '',
      diffLines: Array.isArray(diffLines) ? diffLines : [],
      _diffInput,
    }
  }
}
