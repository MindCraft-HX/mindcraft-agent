const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const {
  explainKimiServerMcpHistoryError,
  isKimiRuntime,
  isSyntheticInvalidRequest400,
  recordHasServerMcpHistory,
  transcriptHasServerMcpHistory,
} = require('../packages/agent/electron/claude/providerHistoryCompatibility')

const NOTICE = 'Use a new Kimi chat with a handoff summary.'

function synthetic400() {
  return {
    type: 'assistant',
    message: {
      model: '<synthetic>',
      role: 'assistant',
      content: [{ type: 'text', text: 'API Error: 400 {"error":{"message":"Invalid request Error"}}' }],
    },
  }
}

function assistantRecord(content) {
  return {
    type: 'assistant',
    message: { role: 'assistant', model: 'GLM-5.3', content },
  }
}

test('detects the Kimi runtime without treating other model providers as Kimi', () => {
  assert.equal(isKimiRuntime({ model: 'k3.1-pro' }), true)
  assert.equal(isKimiRuntime({ model: 'custom', baseURL: 'https://api.moonshot.cn/anthropic' }), true)
  assert.equal(isKimiRuntime({ model: 'kimi-k3' }), true)
  assert.equal(isKimiRuntime({ model: 'GLM-5.3', baseURL: 'https://example.test/anthropic' }), false)
})

test('matches only the synthetic upstream invalid-request 400', () => {
  assert.equal(isSyntheticInvalidRequest400(synthetic400()), true)
  assert.equal(isSyntheticInvalidRequest400({ ...synthetic400(), type: 'result' }), false)
  const ordinaryAssistant = synthetic400()
  ordinaryAssistant.message.model = 'k3.1-pro'
  assert.equal(isSyntheticInvalidRequest400(ordinaryAssistant), false)
  const other400 = synthetic400()
  other400.message.content[0].text = 'API Error: 400 model is unavailable'
  assert.equal(isSyntheticInvalidRequest400(other400), false)
})

test('recognizes canonical server MCP blocks, not ordinary tools or quoted text', () => {
  assert.equal(recordHasServerMcpHistory(assistantRecord([
    { type: 'mcp_tool_use', id: 'call_1', name: 'webReader', server_name: 'web_reader', input: {} },
  ])), true)
  assert.equal(recordHasServerMcpHistory(assistantRecord([
    { type: 'mcp_tool_result', tool_use_id: 'call_1', content: [] },
  ])), true)
  assert.equal(recordHasServerMcpHistory(assistantRecord([
    { type: 'tool_use', id: 'call_1', name: 'mcp__orchestrator__status', input: {} },
  ])), false)
  assert.equal(recordHasServerMcpHistory(assistantRecord([
    { type: 'text', text: 'The literal text mcp_tool_use is only an example.' },
  ])), false)
})

test('streams JSONL and stops at the first canonical server MCP record', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-server-mcp-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const transcript = path.join(dir, 'session.jsonl')
  fs.writeFileSync(transcript, [
    JSON.stringify(assistantRecord([{ type: 'text', text: 'mcp_tool_use in prose' }])),
    '{not-json mcp_tool_use}',
    JSON.stringify(assistantRecord([{ type: 'tool_use', id: 'call_1', name: 'Read', input: {} }])),
    JSON.stringify(assistantRecord([{ type: 'mcp_tool_use', id: 'call_2', name: 'webReader', input: {} }])),
    JSON.stringify(assistantRecord([{ type: 'mcp_tool_result', tool_use_id: 'call_2', content: [] }])),
  ].join('\n'))
  assert.equal(await transcriptHasServerMcpHistory(transcript), true)
  assert.equal(await transcriptHasServerMcpHistory(path.join(dir, 'missing.jsonl')), false)
})

test('annotates the verified Kimi compatibility failure without mutating the SDK message', async () => {
  const original = synthetic400()
  const originalText = original.message.content[0].text
  const result = await explainKimiServerMcpHistoryError(original, {
    model: 'k3.1-pro',
    transcriptPath: 'session.jsonl',
    notice: NOTICE,
    hasServerMcpHistory: async () => true,
  })
  assert.notEqual(result, original)
  assert.equal(original.message.content[0].text, originalText)
  assert.equal(result.message.content[0].text, `${originalText}\n\n${NOTICE}`)
})

test('does not scan or annotate unrelated messages and unverified failures', async () => {
  let scans = 0
  const hasServerMcpHistory = async () => { scans += 1; return true }
  const ordinary = { type: 'assistant', message: { model: 'k3.1-pro', content: [{ type: 'text', text: 'ok' }] } }
  assert.equal(await explainKimiServerMcpHistoryError(ordinary, {
    model: 'k3.1-pro', transcriptPath: 'session.jsonl', notice: NOTICE, hasServerMcpHistory,
  }), ordinary)
  assert.equal(await explainKimiServerMcpHistoryError(synthetic400(), {
    model: 'GLM-5.3', transcriptPath: 'session.jsonl', notice: NOTICE, hasServerMcpHistory,
  }).then(msg => msg.message.content[0].text.includes(NOTICE)), false)
  assert.equal(scans, 0)

  const noHistory = await explainKimiServerMcpHistoryError(synthetic400(), {
    model: 'k3.1-pro', transcriptPath: 'session.jsonl', notice: NOTICE,
    hasServerMcpHistory: async () => false,
  })
  assert.equal(noHistory.message.content[0].text.includes(NOTICE), false)
})
