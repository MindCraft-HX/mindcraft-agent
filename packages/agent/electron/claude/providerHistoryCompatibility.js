const fs = require('fs')
const readline = require('readline')

const SERVER_MCP_BLOCK_TYPES = new Set(['mcp_tool_use', 'mcp_tool_result'])

function isKimiRuntime({ model = '', baseURL = '' } = {}) {
  const modelName = String(model).trim().toLowerCase()
  const providerUrl = String(baseURL).trim().toLowerCase()
  return /kimi|moonshot/.test(providerUrl)
    || /kimi|moonshot/.test(modelName)
    || /^k\d+(?:\.\d+)?(?:-|$)/.test(modelName)
}

function isSyntheticInvalidRequest400(msg) {
  if (msg?.type !== 'assistant' || msg?.message?.model !== '<synthetic>') return false
  const content = msg.message.content
  if (!Array.isArray(content)) return false
  const text = content
    .filter(block => block?.type === 'text')
    .map(block => block.text || '')
    .join('\n')
  return /API Error:\s*400/i.test(text) && /Invalid request Error/i.test(text)
}

function appendTextToAssistantMessage(msg, notice) {
  const content = Array.isArray(msg?.message?.content) ? msg.message.content : []
  let appended = false
  const nextContent = content.map(block => {
    if (appended || block?.type !== 'text') return block
    appended = true
    return { ...block, text: `${block.text || ''}\n\n${notice}` }
  })
  if (!appended) nextContent.push({ type: 'text', text: notice })
  return {
    ...msg,
    message: {
      ...msg.message,
      content: nextContent,
    },
  }
}

function recordHasServerMcpHistory(record) {
  const content = record?.message?.content
  return Array.isArray(content) && content.some(block => SERVER_MCP_BLOCK_TYPES.has(block?.type))
}

async function transcriptHasServerMcpHistory(filePath) {
  if (!filePath) return false
  let input
  let lines
  try {
    input = fs.createReadStream(filePath, { encoding: 'utf8' })
    lines = readline.createInterface({ input, crlfDelay: Infinity })
    for await (const line of lines) {
      if (!line.includes('mcp_tool_')) continue
      let record
      try { record = JSON.parse(line) } catch (_) { continue }
      if (!recordHasServerMcpHistory(record)) continue
      lines.close()
      input.destroy()
      return true
    }
  } catch (_) {
    return false
  } finally {
    lines?.close()
    input?.destroy()
  }
  return false
}

async function explainKimiServerMcpHistoryError(msg, {
  model = '',
  baseURL = '',
  transcriptPath = '',
  notice = '',
  hasServerMcpHistory = transcriptHasServerMcpHistory,
} = {}) {
  if (!notice || !transcriptPath || !isKimiRuntime({ model, baseURL })) return msg
  if (!isSyntheticInvalidRequest400(msg)) return msg
  if (!await hasServerMcpHistory(transcriptPath)) return msg
  return appendTextToAssistantMessage(msg, notice)
}

module.exports = {
  appendTextToAssistantMessage,
  explainKimiServerMcpHistoryError,
  isKimiRuntime,
  isSyntheticInvalidRequest400,
  recordHasServerMcpHistory,
  transcriptHasServerMcpHistory,
}
