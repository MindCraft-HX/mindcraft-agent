'use strict'

// Real-provider E2E repro. This resumes the specified official Claude sessions and
// therefore appends a harmless verification turn to their transcripts.
// Usage: node tests/e2e/repro-kimi-server-mcp-resume.cjs <cwd> <session-id> [...]

const fs = require('fs')
const os = require('os')
const path = require('path')
const {
  startServerMcpHistoryProxy,
} = require('../../packages/agent/electron/claude/serverMcpHistoryProxy')

function readActiveRuntime() {
  const settingsPath = path.join(os.homedir(), '.claude', 'settings.json')
  const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'))
  const env = settings.env || {}
  return {
    apiKey: env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY || settings.primaryApiKey || settings.apiKey || '',
    baseURL: env.ANTHROPIC_BASE_URL || '',
  }
}

async function runSession(query, { cwd, sessionId, proxyBaseUrl, apiKey }) {
  let sawSuccess = false
  let sawSynthetic400 = false
  let result = null
  let exception = ''
  try {
    const q = query({
      prompt: (async function* () {
        yield {
          type: 'user',
          session_id: '',
          parent_tool_use_id: null,
          message: {
            role: 'user',
            content: [{
              type: 'text',
              text: '这是 MindCraft 的完整旧会话兼容性验证。不要调用任何工具，不要修改文件，只回复 MCP_RESUME_OK。',
            }],
          },
        }
      })(),
      options: {
        cwd,
        resume: sessionId,
        model: 'k3.1-pro',
        maxTurns: 1,
        permissionMode: 'default',
        settingSources: ['user'],
        settings: { env: { ANTHROPIC_BASE_URL: proxyBaseUrl } },
        env: {
          ...process.env,
          PYTHONUTF8: '1',
          ANTHROPIC_AUTH_TOKEN: apiKey,
          ANTHROPIC_BASE_URL: proxyBaseUrl,
        },
      },
    })
    for await (const msg of q) {
      if (msg.type === 'system' && msg.subtype === 'init') {
        console.log(JSON.stringify({ event: 'init', sessionId: msg.session_id, model: msg.model }))
      } else if (msg.type === 'assistant') {
        const content = Array.isArray(msg.message?.content) ? msg.message.content : []
        const text = content.filter(block => block?.type === 'text').map(block => block.text || '').join('\n')
        const synthetic400 = msg.message?.model === '<synthetic>' && /API Error:\s*400/i.test(text)
        sawSynthetic400 ||= synthetic400
        sawSuccess ||= !synthetic400 && text.includes('MCP_RESUME_OK')
        console.log(JSON.stringify({
          event: 'assistant', sessionId, synthetic400,
          expectedReply: text.includes('MCP_RESUME_OK'), text: text.slice(0, 500),
        }))
      } else if (msg.type === 'result') {
        result = {
          subtype: msg.subtype,
          isError: msg.is_error === true,
          stopReason: msg.stop_reason || '',
        }
        console.log(JSON.stringify({ event: 'result', sessionId, ...result }))
      }
    }
  } catch (error) {
    exception = String(error?.message || error).slice(0, 1000)
    console.log(JSON.stringify({ event: 'exception', sessionId, message: exception }))
  }
  return {
    sessionId,
    ok: sawSuccess && !sawSynthetic400 && result?.isError === false,
    sawSuccess,
    sawSynthetic400,
    result,
    exception,
  }
}

;(async () => {
  const [cwd, ...sessionIds] = process.argv.slice(2)
  if (!cwd || sessionIds.length === 0) {
    throw new Error('Usage: node tests/e2e/repro-kimi-server-mcp-resume.cjs <cwd> <session-id> [...]')
  }
  const runtime = readActiveRuntime()
  if (!runtime.apiKey || !runtime.baseURL) throw new Error('Active Claude runtime is incomplete')
  const { query } = await import('@anthropic-ai/claude-agent-sdk')
  const proxy = await startServerMcpHistoryProxy({ upstreamUrl: runtime.baseURL })
  const reports = []
  try {
    for (const sessionId of sessionIds) {
      reports.push(await runSession(query, {
        cwd,
        sessionId,
        proxyBaseUrl: proxy.baseUrl,
        apiKey: runtime.apiKey,
      }))
    }
  } finally {
    await proxy.close()
  }
  console.log(JSON.stringify({ event: 'summary', reports }))
  if (reports.some(report => !report.ok)) process.exitCode = 1
})().catch(error => {
  console.error(JSON.stringify({ event: 'fatal', message: String(error?.message || error).slice(0, 1000) }))
  process.exitCode = 1
})
