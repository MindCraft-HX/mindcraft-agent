'use strict'

// E2E：压缩窗口设置对第三方模型不生效（设置 500K，不到 200K 就自动压缩）
//
// 现象：设置面板把"自动压缩窗口"设成 500K 后，会话仍在 ~167K 自动压缩，状态栏当时只显示 ~33%。
// 根因：Claude Code 对非 claude- 前缀的模型名一律按 200K 模型窗口计算，并把自动压缩窗口封顶
// 在模型窗口内 —— settings.json 的 autoCompactWindow=500000 被压回 180K（阈值 ≈167K）。
// 修复：MindCraft 启动 Claude Code 时在子进程环境里声明模型窗口 = 压缩窗口设置值
// （CLAUDE_CODE_MAX_CONTEXT_TOKENS），设置多少生效多少。
//
// 全程隔离：MindCraft userData / Claude home / 代理工作目录都是临时目录。API 流量只指向本脚本
// 内置的本地假 Anthropic 端点（dummy token，无外网请求、无真实密钥、不复制真实 DB）。假端点把每次
// 响应的 usage.input_tokens 报成"当前上下文占用"（第 1 轮前设成用例给定值，之后保持不变，模拟
// 上下文一直占用这么多）；回复内容是 ACK:<本轮编号>，便于在后续请求体里确认历史是否原样保留。
//
// Usage:
//   node tests/e2e/repro-claude-compact-window.cjs <exe> <fixed|broken> [--repo <repoRoot>]
//     [--repo <repoRoot>]     exe 为 electron.exe 时必填（非打包：electron.exe <repo>）
//     [--window <n>]          自动压缩窗口设置（默认 500000）
//     [--cases a,c,b]         用例，默认 broken: a；fixed: a,c,b
//     [--turns <n>]           每个用例连续发送的轮数（默认 3）
//     [--model <name>]        第三方模型名（默认 GLM-5.3；用于验证"任何非 claude- 名字都自动跟随设置"）
//     [--known-model]         模型名以 claude- 开头（Claude Code 按自带窗口表计算、忽略环境声明）：
//                             期望与 broken 相同 —— 设置超过模型自身窗口时不生效
//     [--keep]                结束后保留临时目录（排障用）
//
// 用例（每个用例一次独立隔离启动，同一会话连续发 3 轮；第 1 轮前把占用设成用例值）：
//   a  190000  不到 200K —— 用户现象。broken：后续某轮开始前自动压缩；fixed：始终不压缩
//   c  450000  低于 500K 窗口的压缩阈值（≈467K）。fixed：始终不压缩
//   b  480000  高于 500K 窗口的压缩阈值（≈467K）。fixed：后续某轮开始前自动压缩（阈值确实抬到了 500K 档）
//
// 判定依据：隔离转录里的 system/compact_boundary（trigger=auto）行 + 假端点收到的请求序列。
// expect=fixed  ：a/c 全程无 compact_boundary，且最后一轮请求体里带着之前每一轮的回复（历史未被压缩）；
//                 b 出现 compact_boundary 且 preTokens ≈ 480000
// expect=broken ：a 出现 compact_boundary 且 preTokens ≈ 190000（设置 500K 仍在不到 200K 处压缩）

const { spawn, spawnSync } = require('child_process')
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')
const { createWebContentsProxy } = require('./e2e-hook-client.cjs')
const { capturePage } = require('./e2e-driver.cjs')

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const SECRET_RE = /(sk-[A-Za-z0-9_-]{4,})|api[_-]?key|authorization|bearer|access[_-]?token/ig
// 隔离实例不得继承宿主进程（可能是编排会话）的 Claude / Anthropic 变量与真实端点凭据
const SCRUB_ENV_RE = /^(CLAUDE|ANTHROPIC)|^MINDCRAFT_(API_KEY|SEED_DB_PATH|DEV_BOOTSTRAP_FROM_PROD)$/i
const DEFAULT_MODEL = 'GLM-5.3'
const SETTLE_MS = 5000
const BASELINE_CONTEXT = 1000
const CASES = {
  a: { usage: 190000, compactWhenBroken: true, compactWhenFixed: false, note: '不到 200K 的上下文（用户现象）' },
  c: { usage: 450000, compactWhenBroken: true, compactWhenFixed: false, note: '低于 500K 窗口的压缩阈值（≈467K）' },
  b: { usage: 480000, compactWhenBroken: true, compactWhenFixed: true, note: '高于 500K 窗口的压缩阈值（≈467K）' },
}

/** 模型名 → 文件名安全的小写片段（截图 / 汇总文件名用） */
function modelSlug(name) {
  const slug = String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  return slug.slice(0, 32) || 'model'
}

function scrub(value, max = 400) {
  if (typeof value !== 'string') return value
  return value.replace(SECRET_RE, '[redacted]').slice(0, max)
}

function log(record) {
  console.log(JSON.stringify(record))
}

function toNum(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

// ==================== 本地假 Anthropic 端点 ====================

function textBlocks(content) {
  if (typeof content === 'string') return [content]
  if (!Array.isArray(content)) return []
  return content.filter(block => block && block.type === 'text').map(block => String(block.text || ''))
}

/** 只提取判定需要的非敏感字段：角色序列、编号、是否压缩请求。不落盘完整请求体。 */
function describeMessagesRequest(body) {
  const messages = Array.isArray(body?.messages) ? body.messages : []
  const lastUser = [...messages].reverse().find(message => message?.role === 'user') || null
  const lastUserText = textBlocks(lastUser?.content).join('\n')
  const acks = new Set()
  for (const message of messages) {
    if (message?.role !== 'assistant') continue
    for (const text of textBlocks(message?.content)) {
      for (const match of text.matchAll(/ACK:CW_E2E_[A-Z0-9_]+/g)) acks.add(match[0])
    }
  }
  return {
    model: String(body?.model || ''),
    maxTokens: toNum(body?.max_tokens),
    messageCount: messages.length,
    roles: messages.map(message => String(message?.role || '?')).join(','),
    userToken: (lastUserText.match(/CW_E2E_[A-Z0-9_]+/) || [null])[0],
    priorAcks: [...acks],
    compactPrompt: /detailed summary of the conversation/i.test(lastUserText),
    mentionsCompact: /compact/i.test(lastUserText),
    lastUserHead: scrub(lastUserText.replace(/\s+/g, ' '), 160),
  }
}

function buildSse({ model, inputTokens, text }) {
  const event = (name, data) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`
  return [
    event('message_start', {
      type: 'message_start',
      message: {
        id: `msg_e2e_${Date.now().toString(36)}`, type: 'message', role: 'assistant', model,
        content: [], stop_reason: null, stop_sequence: null,
        usage: { input_tokens: inputTokens, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 1 },
      },
    }),
    event('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
    event('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }),
    event('content_block_stop', { type: 'content_block_stop', index: 0 }),
    event('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 12 } }),
    event('message_stop', { type: 'message_stop' }),
  ].join('')
}

function startFakeAnthropic() {
  const state = { requests: [], context: BASELINE_CONTEXT }
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      let body = null
      try { body = JSON.parse(raw) } catch (_) {}
      const url = new URL(req.url, 'http://127.0.0.1')
      const isMessages = req.method === 'POST' && /\/v1\/messages$/.test(url.pathname)
      const isCountTokens = req.method === 'POST' && /\/v1\/messages\/count_tokens$/.test(url.pathname)
      if (!isMessages) {
        state.requests.push({ at: Date.now(), method: req.method, path: url.pathname, bytes: Buffer.byteLength(raw), other: true })
        const isHello = /\/api\/hello$/.test(url.pathname)
        const payload = isCountTokens
          ? { input_tokens: state.context }
          : (isHello ? { ok: true } : { type: 'error', error: { type: 'not_found_error', message: 'e2e fake endpoint' } })
        res.writeHead(isCountTokens || isHello ? 200 : 404, { 'content-type': 'application/json' })
        res.end(JSON.stringify(payload))
        return
      }
      const described = describeMessagesRequest(body)
      const inputTokens = state.context
      const record = {
        at: Date.now(), method: 'POST', path: url.pathname + url.search, bytes: Buffer.byteLength(raw),
        userAgent: String(req.headers['user-agent'] || '').slice(0, 120),
        beta: String(req.headers['anthropic-beta'] || '').slice(0, 200),
        ...described, inputTokens,
      }
      state.requests.push(record)
      let text = 'E2E_REPLY'
      if (described.compactPrompt) {
        // 压缩请求：回复一段摘要，之后的占用回落到基线（与真实压缩一致）
        text = 'E2E_SUMMARY：压缩摘要占位文本。'
        state.context = BASELINE_CONTEXT
      } else if (described.userToken) {
        text = `ACK:${described.userToken}`
      }
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      res.end(buildSse({ model: String(body?.model || 'e2e-model'), inputTokens, text }))
    })
  })
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      resolve({
        port,
        baseUrl: `http://127.0.0.1:${port}`,
        state,
        setContext: tokens => { state.context = tokens },
        reset: () => { state.requests = []; state.context = BASELINE_CONTEXT },
        close: () => new Promise(done => {
          try { server.closeAllConnections && server.closeAllConnections() } catch (_) {}
          server.close(() => done())
        }),
      })
    })
  })
}

// ==================== 隔离转录（只有本 E2E 的假会话） ====================

function listTranscripts(homeDir) {
  const root = path.join(homeDir, '.claude', 'projects')
  const files = []
  if (!fs.existsSync(root)) return files
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.name.endsWith('.jsonl')) files.push(full)
    }
  }
  try { walk(root) } catch (_) {}
  return files
}

function readRows(file) {
  try {
    return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map(line => {
      try { return JSON.parse(line) } catch (_) { return null }
    }).filter(Boolean)
  } catch (_) { return [] }
}

function textOf(row) {
  return (Array.isArray(row.message?.content) ? row.message.content : [])
    .filter(block => block?.type === 'text').map(block => block.text || '').join('\n')
}

function transcriptHasAck(homeDir, token) {
  return listTranscripts(homeDir).some(file => readRows(file).some(row => row.type === 'assistant' && textOf(row).includes(`ACK:${token}`)))
}

function compactionsIn(homeDir) {
  const rows = []
  for (const file of listTranscripts(homeDir)) rows.push(...readRows(file))
  return rows.filter(row => row.type === 'system' && row.subtype === 'compact_boundary').map(row => {
    const meta = row.compactMetadata || row.compact_metadata || null
    return {
      trigger: meta?.trigger ?? null,
      preTokens: toNum(meta?.preTokens ?? meta?.pre_tokens),
      postTokens: toNum(meta?.postTokens ?? meta?.post_tokens),
    }
  })
}

function summarizeTranscript(homeDir, tokens) {
  const files = listTranscripts(homeDir)
  const summary = { files: files.map(file => path.basename(file)), rows: 0, byType: {}, system: [], assistantUsage: [], acks: [], apiErrors: 0 }
  for (const file of files) {
    for (const row of readRows(file)) {
      summary.rows += 1
      summary.byType[row.type] = (summary.byType[row.type] || 0) + 1
      if (row.type === 'system') {
        const item = { subtype: String(row.subtype || '') }
        if (row.subtype === 'context_usage') {
          const data = row.data || {}
          item.contextWindowSize = toNum(data.context_window_size)
          item.totalTokens = toNum(data.total_tokens)
        }
        summary.system.push(item)
      }
      if (row.type === 'assistant') {
        if (row.isApiErrorMessage === true) summary.apiErrors += 1
        const usage = row.message?.usage
        if (usage) {
          summary.assistantUsage.push({
            model: String(row.message?.model || ''),
            input: toNum(usage.input_tokens), cacheRead: toNum(usage.cache_read_input_tokens),
            cacheCreation: toNum(usage.cache_creation_input_tokens), output: toNum(usage.output_tokens),
          })
        }
        const text = textOf(row)
        for (const token of tokens) {
          if (text.includes(`ACK:${token}`)) summary.acks.push(token)
        }
      }
    }
  }
  summary.acks = [...new Set(summary.acks)]
  return summary
}

// ==================== 生命周期日志 ====================

function readLifecycle(userData) {
  const file = path.join(userData, 'logs', 'agent-run-lifecycle.log')
  if (!fs.existsSync(file)) return []
  return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map(line => {
    try { return JSON.parse(line) } catch (_) { return null }
  }).filter(Boolean)
}

function countRunEnds(userData, chatKey) {
  return readLifecycle(userData).filter(event => event.chatKey === chatKey && event.event === 'claude:run-end').length
}

function lifecycleFor(userData, chatKey) {
  return readLifecycle(userData)
    .filter(event => event.chatKey === chatKey && /^claude:(run-start|run-end|model-remapped|settings-autocompact-refill|stderr-tail)$/.test(event.event))
    .map(event => ({
      event: event.event,
      model: event.model,
      resumed: Boolean(event.resume),
      reason: event.reason,
      exitCode: event.exitCode,
      resultReceived: event.resultReceived,
      durationMs: event.durationMs,
      value: event.value,
      source: event.source,
      tail: event.tail ? scrub(String(event.tail), 300) : undefined,
    }))
}

// ==================== 应用驱动 ====================

function seedPanelState(userData, cwd, chatKey) {
  const chat = {
    id: 'c-compact-window', name: '新对话', sessionId: chatKey,
    createdAt: Date.now(), updatedAt: Date.now(),
    messages: [], inputHistory: [], thinking: false, runMode: 'edit_automatically',
  }
  const state = {
    projects: [{
      id: 'p-compact-window', name: 'compact-window-e2e', cwd, cwdLocked: true, chats: [chat],
    }],
    activeProjectId: 'p-compact-window',
    activeChatId: chat.id,
    lastCwd: cwd,
  }
  fs.writeFileSync(path.join(userData, 'claude-panel-state.json'), JSON.stringify(state))
}

function buildAppEnv(userData, homeDir, readyFile) {
  const env = {}
  const scrubbed = []
  for (const [key, value] of Object.entries(process.env)) {
    if (SCRUB_ENV_RE.test(key)) { scrubbed.push(key); continue }
    env[key] = value
  }
  return {
    scrubbed,
    env: {
      ...env,
      MINDCRAFT_USER_DATA_DIR: userData,
      MINDCRAFT_E2E_TEST: 'claude-compact-window',
      MINDCRAFT_E2E_READY_FILE: readyFile,
      MINDCRAFT_E2E_NO_TRAY: '1',
      MINDCRAFT_E2E_NO_AUTO_UPDATE: '1',
      HOME: homeDir,
      USERPROFILE: homeDir,
    },
  }
}

function boot(exe, userData, homeDir, repo) {
  const unpacked = /^(electron|electron\.exe)$/i.test(path.basename(exe))
  if (unpacked && !repo) throw new Error('--repo <repoRoot> is required when exe is electron.exe')
  const readyFile = path.join(userData, `.e2e-ready-${Date.now()}`)
  // E2E 窗口通常被其它窗口遮住：关掉 Chromium 原生遮挡检测，页面轮询才不会停转
  const OCCLUSION_SWITCH = '--disable-features=CalculateNativeWinOcclusion'
  return new Promise((resolve, reject) => {
    const { env, scrubbed } = buildAppEnv(userData, homeDir, readyFile)
    const proc = spawn(exe, unpacked ? [repo, OCCLUSION_SWITCH] : [OCCLUSION_SWITCH], {
      cwd: unpacked ? repo : path.dirname(exe),
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stderr = ''
    let stdout = ''
    proc.stderr.on('data', chunk => { stderr += chunk.toString() })
    proc.stdout.on('data', chunk => { stdout += chunk.toString() })
    const timer = setTimeout(() => {
      try { proc.kill() } catch (_) {}
      reject(new Error(`App boot timeout: ${scrub(stderr.slice(-400))}`))
    }, 120000)
    const poll = setInterval(() => {
      try {
        if (!fs.existsSync(readyFile)) return
        const readyData = JSON.parse(fs.readFileSync(readyFile, 'utf8'))
        clearInterval(poll)
        clearTimeout(timer)
        setTimeout(() => resolve({ proc, readyData, scrubbed, tail: () => scrub(`${stdout.slice(-300)}\n${stderr.slice(-600)}`, 900) }), 1500)
      } catch (_) {}
    }, 400)
    proc.once('error', error => { clearInterval(poll); clearTimeout(timer); reject(error) })
    proc.once('exit', code => {
      clearInterval(poll)
      clearTimeout(timer)
      reject(new Error(`App exited before readiness (${code}): ${scrub(stderr.slice(-400))}`))
    })
  })
}

async function evalInPage(win, code) {
  return win.executeJavaScript(code)
}

async function waitFor(fn, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const value = await fn()
      if (value) return value
    } catch (_) {}
    await sleep(500)
  }
  throw new Error(`Timed out waiting for ${label}`)
}

async function screenshot(win, file) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    await capturePage(win, file)
    return path.basename(file)
  } catch (error) {
    return `capture-failed: ${scrub(String(error?.message || error), 160)}`
  }
}

/** 只点"首次使用检查"弹窗的"稍后"（.cc-confirm-btn.cancel）；没有弹窗时什么都不做。 */
async function dismissSetupDialog(win) {
  return evalInPage(win, `(() => {
    const buttons = [...document.querySelectorAll('.cc-confirm-btn.cancel')]
    buttons.forEach(button => button.click())
    return buttons.length
  })()`)
}

/** 只结束本次 spawn 出来的应用进程树（按 PID 精确匹配，不做任何按进程名的批量结束）。 */
async function cleanup(proc, dirs) {
  if (proc && proc.exitCode === null) {
    try { spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore', timeout: 30000 }) } catch (_) {}
    try { proc.kill() } catch (_) {}
  }
  await sleep(1500)
  for (let attempt = 0; attempt < 12; attempt++) {
    let failed = false
    for (const dir of dirs) {
      try { fs.rmSync(dir, { recursive: true, force: true }) } catch (_) { failed = true }
    }
    if (!failed) return []
    await sleep(1000)
  }
  return dirs.filter(dir => fs.existsSync(dir))
}

/** 与设置面板"保存 + 激活"同款 IPC：写入指向本地假端点的 provider 并激活，再设压缩窗口。 */
async function configureProvider(win, provider, compactWindow) {
  return evalInPage(win, `(async () => {
    const api = window.electronAPI
    const providers = [${JSON.stringify(provider)}]
    const out = {}
    const attempt = async (key, fn) => { try { out[key] = await fn() } catch (e) { out[key + 'Error'] = String((e && e.message) || e).slice(0, 200) } }
    await attempt('set', async () => {
      const r = await api.claudeSetProviders({ providers, activeIdx: 0 })
      return { ok: Boolean(r && r.ok), error: r && r.error ? String(r.error).slice(0, 120) : undefined }
    })
    await attempt('activate', async () => {
      const r = await api.claudeActivateProvider({
        providers, activeIdx: 0, selectedTier: 'sonnet',
        tierModels: providers[0].tierModels, model: providers[0].tierModels.sonnet, effortLevel: 'medium',
      })
      return { ok: Boolean(r && r.ok), error: r && r.error ? String(r.error).slice(0, 120) : undefined, model: r && r.model }
    })
    await attempt('compactWindow', async () => {
      const r = await api.claudeSetAutoCompactWindow(${JSON.stringify(compactWindow)})
      return { ok: Boolean(r && r.ok), value: r && r.value }
    })
    await attempt('model', () => api.claudeGetModel())
    await attempt('selectedTier', () => api.claudeGetSelectedTier())
    await attempt('compactWindowReadback', () => api.claudeGetAutoCompactWindow())
    // 与设置面板激活成功后同一事件：让渲染端刷新默认模型
    window.dispatchEvent(new CustomEvent('mindcraft-provider-activated', { detail: { agentType: 'claude' } }))
    return out
  })()`)
}

async function sendFromInput(win, prompt) {
  return evalInPage(win, `(() => {
    const textarea = document.querySelector('.cc-textarea')
    if (!textarea) return 'no-textarea'
    textarea.value = ${JSON.stringify(prompt)}
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
    const button = document.querySelector('.send-btn')
    if (!button) return 'no-send-button'
    button.disabled = false
    button.click()
    return 'sent'
  })()`)
}

async function readStatus(win, cliSessionId, model) {
  return evalInPage(win, `(async () => {
    const out = {}
    out.statusBar = ((document.querySelector('.status-bar-metrics') || {}).innerText || '').replace(/\\s+/g, ' ').slice(0, 200)
    out.visibility = document.visibilityState
    try {
      const m = await window.electronAPI.claudeAgentQueryMetrics({ cliSessionId: ${JSON.stringify(cliSessionId || '')}, model: ${JSON.stringify(model)} })
      out.metrics = m ? { contextUsage: m.contextUsage, contextWindow: m.contextWindow, contextSource: m.contextSource, model: m.model } : null
    } catch (e) { out.metricsError = String((e && e.message) || e).slice(0, 160) }
    const text = (document.querySelector('.cc-messages') || {}).innerText || ''
    out.messagesTail = text.replace(/\\s+/g, ' ').slice(-240)
    return out
  })()`)
}

/** 发一轮：等本轮结束（run-end 与回复落盘）后再留出收尾时间；返回本轮前后的状态栏与请求编号。 */
async function runTurn(win, context, { turn, token }) {
  const { userData, homeDir, chatKey, fake } = context
  const statusBefore = await readStatus(win, context.cliSessionId, context.model)
  const compactionsBefore = compactionsIn(homeDir).length
  const runEndsBefore = countRunEnds(userData, chatKey)
  const requestsBefore = fake.state.requests.length
  const prompt = `这是压缩窗口验证（第 ${turn} 轮）。不要调用工具，不要修改文件，只回复收到的编号：${token}`
  const send = await sendFromInput(win, prompt)
  const deadline = Date.now() + 150000
  let sawRunEnd = false
  let sawAck = false
  while (Date.now() < deadline && !(sawRunEnd && sawAck)) {
    if (!sawRunEnd && countRunEnds(userData, chatKey) > runEndsBefore) sawRunEnd = true
    if (!sawAck && transcriptHasAck(homeDir, token)) sawAck = true
    if (sawRunEnd && !sawAck && countRunEnds(userData, chatKey) > runEndsBefore + 3) break
    await sleep(1000)
  }
  await sleep(SETTLE_MS)
  const requests = fake.state.requests.slice(requestsBefore).filter(record => !record.other)
  const main = requests.filter(record => record.userToken === token)
  await dismissSetupDialog(win)
  return {
    turn, send, sawRunEnd, sawAck,
    requests: requests.length,
    reportedInputs: [...new Set(main.map(record => record.inputTokens))],
    compactRequests: requests.filter(record => record.compactPrompt).length,
    compactionsDuring: compactionsIn(homeDir).slice(compactionsBefore),
    statusBefore,
    statusAfter: await readStatus(win, context.cliSessionId, context.model),
    screenshotAfterTurn: await screenshot(win, path.join(context.resultsDir, `compact-window-${context.expect}-${context.slug}-${context.caseName}-turn${turn}.png`)),
  }
}

function summarizeRequests(records) {
  return records.map((record, index) => ({
    i: index,
    path: record.path,
    bytes: record.bytes,
    other: record.other || undefined,
    inputTokens: record.inputTokens,
    model: record.model,
    messageCount: record.messageCount,
    roles: record.roles,
    userToken: record.userToken,
    priorAcks: record.priorAcks,
    compactPrompt: record.compactPrompt,
    mentionsCompact: record.mentionsCompact,
    lastUserHead: record.userToken ? undefined : record.lastUserHead,
  }))
}

const pickStatus = status => (status ? {
  statusBar: status.statusBar,
  metrics: status.metrics,
  visibility: status.visibility,
} : status)

async function runCase(name, context) {
  const { exe, repo, expect, compactWindow, fake, resultsDir, keep, turns: turnCount, model, knownModel } = context
  const spec = CASES[name]
  const stamp = Date.now().toString(36).toUpperCase()
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-compact-ud-'))
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-compact-home-'))
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-compact-cwd-'))
  const dirs = [userData, homeDir, workDir]
  const chatKey = `session-e2e-compact-${stamp.toLowerCase()}`
  const tokens = Array.from({ length: turnCount }, (_, index) => `CW_E2E_${name.toUpperCase()}${index + 1}_${stamp}`)
  const report = { event: 'case', case: name, note: spec.note, expect, model, knownModel, usage: spec.usage, compactWindow, tokens }
  let proc
  let win
  let booted
  try {
    seedPanelState(userData, workDir, chatKey)
    fake.reset()
    booted = await boot(exe, userData, homeDir, repo)
    proc = booted.proc
    report.scrubbedEnvKeys = booted.scrubbed
    win = createWebContentsProxy(booted.readyData.driverPort, 'win')
    await evalInPage(win, `location.hash = '#/main/claudeCode'`)
    await waitFor(() => evalInPage(win, `!!document.querySelector('.cc-textarea')`), 30000, 'Claude textarea')
    try { await evalInPage(win, `window.focus(); true`) } catch (_) {}
    await sleep(1500)
    // 隔离实例首次进入 Claude 页会弹"首次使用检查"（此刻 provider 还没配）：点"稍后"，不遮挡截图
    await dismissSetupDialog(win)

    // —— provider（本地假端点）+ 压缩窗口 ——
    const provider = {
      id: `e2e-compact-window-${stamp.toLowerCase()}`,
      name: 'E2E 本地假端点',
      key: 'e2e-dummy-token',
      url: fake.baseUrl,
      config: {
        env: {
          ANTHROPIC_AUTH_TOKEN: 'e2e-dummy-token',
          ANTHROPIC_BASE_URL: fake.baseUrl,
          ANTHROPIC_DEFAULT_SONNET_MODEL: model,
        },
      },
      tierModels: { haiku: '', sonnet: model, opus: '', reasoning: '' },
      selectedTier: 'sonnet',
      effortLevel: 'medium',
    }
    report.providerIpc = await configureProvider(win, provider, compactWindow)
    await sleep(1500)
    const settingsFile = path.join(homeDir, '.claude', 'settings.json')
    let settingsJson = null
    try { settingsJson = JSON.parse(fs.readFileSync(settingsFile, 'utf8')) } catch (_) {}
    report.settings = {
      fileAutoCompactWindow: settingsJson ? toNum(settingsJson.autoCompactWindow) : null,
      fileModel: settingsJson ? String(settingsJson.model || '') : null,
      fileBaseIsFake: Boolean(settingsJson && String(settingsJson.env?.ANTHROPIC_BASE_URL || '').startsWith(fake.baseUrl)),
    }
    report.screenshotBefore = await screenshot(win, path.join(resultsDir, `compact-window-${expect}-${context.slug}-${name}-before.png`))

    // —— 连续多轮：第 1 轮前把"当前占用"设成用例值，之后保持 ——
    const turnContext = { userData, homeDir, chatKey, fake, cliSessionId: '', resultsDir, expect, caseName: name, model, slug: context.slug }
    report.turns = []
    for (let turn = 1; turn <= turnCount; turn += 1) {
      if (turn === 1) fake.setContext(spec.usage)
      const result = await runTurn(win, turnContext, { turn, token: tokens[turn - 1] })
      report.turns.push(result)
      if (!result.sawAck) break
      if (result.compactionsDuring.length > 0 && report.firstCompactionInTurn === undefined) report.firstCompactionInTurn = turn
      if (!turnContext.cliSessionId) {
        // 之后按 CLI 会话 ID 查询 metrics（与状态栏同一数据源）
        const own = listTranscripts(homeDir).find(file => readRows(file).some(row => row.type === 'assistant' && textOf(row).includes(`ACK:${tokens[0]}`)))
        if (own) turnContext.cliSessionId = path.basename(own, '.jsonl')
      }
    }
    report.cliSessionId = turnContext.cliSessionId || null
    report.screenshotAfter = await screenshot(win, path.join(resultsDir, `compact-window-${expect}-${context.slug}-${name}-after.png`))

    const transcript = summarizeTranscript(homeDir, tokens)
    const requests = summarizeRequests(fake.state.requests)
    const lifecycle = lifecycleFor(userData, chatKey)
    report.requests = requests
    report.transcript = transcript
    report.lifecycle = lifecycle

    // —— 判定 ——
    const checks = {}
    const compactions = compactionsIn(homeDir)
    const compactRequests = requests.filter(record => record.compactPrompt)
    const lastTurn = turnCount
    checks.settingsApplied = report.providerIpc.compactWindowReadback === compactWindow
      && report.settings.fileAutoCompactWindow === compactWindow && report.settings.fileBaseIsFake === true
    checks.modelConfigured = report.providerIpc.model === model && report.providerIpc.selectedTier === 'sonnet'
      && report.settings.fileModel === model
    checks.contextReported = report.turns[0]?.reportedInputs.length === 1 && report.turns[0].reportedInputs[0] === spec.usage
    checks.allTurnsReplied = report.turns.length === lastTurn && report.turns.every(turn => turn.sawAck === true)
      && tokens.every(token => transcript.acks.includes(token))
    checks.runsEnded = report.turns.every(turn => turn.sawRunEnd === true)
    checks.noApiErrors = transcript.apiErrors === 0
    // claude- 开头的模型名：Claude Code 按自带窗口表计算并忽略环境声明，期望与 broken 相同
    const shouldCompact = expect === 'broken' || knownModel ? spec.compactWhenBroken : spec.compactWhenFixed
    if (shouldCompact) {
      checks.autoCompacted = compactions.length >= 1 && compactions.every(item => item.trigger !== 'manual')
      checks.compactedAtReportedUsage = Boolean(compactions[0] && compactions[0].preTokens
        && Math.abs(compactions[0].preTokens - spec.usage) <= spec.usage * 0.05)
    } else {
      checks.noAutoCompact = compactions.length === 0 && compactRequests.length === 0
      const expectedAcks = tokens.slice(0, -1).map(token => `ACK:${token}`)
      checks.contextPreserved = requests.some(record => record.userToken === tokens[lastTurn - 1]
        && expectedAcks.every(ack => record.priorAcks.includes(ack)))
    }
    // 状态栏分母 = 压缩窗口设置值（修复后它与 Claude Code 实际生效的窗口一致）
    checks.statusBarDenominator = report.turns.every(turn => !turn.statusAfter?.metrics || turn.statusAfter.metrics.contextWindow === compactWindow)
    checks.windowVisible = report.turns.every(turn => turn.statusBefore?.visibility === 'visible')
    report.compactions = compactions
    report.checks = checks
    report.ok = Object.values(checks).every(Boolean)
  } catch (error) {
    report.ok = false
    report.error = scrub(String(error?.message || error), 600)
    if (win) report.screenshotError = await screenshot(win, path.join(resultsDir, `compact-window-${expect}-${context.slug}-${name}-error.png`))
    try { report.lifecycleOnError = lifecycleFor(userData, chatKey) } catch (_) {}
    try { report.requestsOnError = summarizeRequests(fake.state.requests) } catch (_) {}
    try { report.transcriptOnError = summarizeTranscript(homeDir, tokens) } catch (_) {}
  } finally {
    report.appTail = booted ? booted.tail() : undefined
    if (keep) {
      if (proc && proc.exitCode === null) {
        try { spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore', timeout: 30000 }) } catch (_) {}
      }
      report.leftoverDirs = dirs
    } else {
      report.leftoverDirs = await cleanup(proc, dirs)
    }
  }
  return report
}

;(async () => {
  const argv = process.argv.slice(2)
  const positional = []
  const options = { compactWindow: 500000, keep: false, turns: 3, model: DEFAULT_MODEL, knownModel: false }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--repo') options.repo = argv[++index]
    else if (arg === '--window') options.compactWindow = Number(argv[++index])
    else if (arg === '--cases') options.cases = argv[++index]
    else if (arg === '--turns') options.turns = Number(argv[++index])
    else if (arg === '--model') options.model = String(argv[++index] || '').trim()
    else if (arg === '--known-model') options.knownModel = true
    else if (arg === '--keep') options.keep = true
    else positional.push(arg)
  }
  const [exeArg, expect] = positional
  if (!exeArg || !['fixed', 'broken'].includes(expect)) {
    throw new Error('Usage: <exe> <fixed|broken> [--repo <repoRoot>] [--window <n>] [--cases a,c,b] [--turns <n>] [--model <name>] [--known-model] [--keep]')
  }
  if (!options.model) throw new Error('--model must not be empty')
  if (!Number.isFinite(options.compactWindow) || options.compactWindow <= 200000) {
    throw new Error('--window must be greater than 200000 (this E2E verifies that a larger setting takes effect)')
  }
  if (!Number.isInteger(options.turns) || options.turns < 2) {
    throw new Error('--turns must be an integer >= 2')
  }
  const exe = path.resolve(exeArg)
  if (!fs.existsSync(exe)) throw new Error(`exe not found: ${exe}`)
  const caseNames = String(options.cases || (expect === 'broken' ? 'a' : 'a,c,b')).split(',').map(name => name.trim()).filter(Boolean)
  for (const name of caseNames) {
    if (!CASES[name]) throw new Error(`unknown case "${name}" (supported: ${Object.keys(CASES).join(', ')})`)
  }
  const resultsDir = path.join(__dirname, '..', '..', 'test-results')
  const fake = await startFakeAnthropic()
  const context = {
    exe,
    repo: options.repo ? path.resolve(options.repo) : '',
    expect,
    compactWindow: Math.round(options.compactWindow),
    fake,
    resultsDir,
    keep: options.keep,
    turns: options.turns,
    model: options.model,
    knownModel: options.knownModel,
    slug: modelSlug(options.model),
  }
  const reports = []
  try {
    for (const name of caseNames) {
      let report
      try {
        report = await runCase(name, context)
      } catch (error) {
        report = { event: 'case', case: name, expect, ok: false, error: scrub(String(error?.message || error), 500) }
      }
      reports.push(report)
      log(report)
    }
  } finally {
    await fake.close()
  }
  const pct = status => {
    const usage = Number(status?.metrics?.contextUsage)
    const denominator = Number(status?.metrics?.contextWindow)
    return denominator > 0 && Number.isFinite(usage) ? Math.round(usage / denominator * 1000) / 10 : null
  }
  const summary = {
    event: 'summary',
    expect,
    exe,
    model: context.model,
    knownModel: context.knownModel,
    compactWindow: context.compactWindow,
    ok: reports.every(report => report.ok),
    cases: reports.map(report => ({
      case: report.case,
      ok: report.ok,
      usage: report.usage,
      firstCompactionInTurn: report.firstCompactionInTurn,
      compactions: report.compactions,
      failed: Object.entries(report.checks || {}).filter(([, value]) => !value).map(([key]) => key),
      error: report.error,
      // 每轮"发送前"的状态栏占用百分比（= 用户按下发送那一刻看到的数字）
      contextPctBeforeTurn: (report.turns || []).map(turn => pct(turn.statusBefore)),
      contextPctAfterTurn: (report.turns || []).map(turn => pct(turn.statusAfter)),
      leftoverDirs: report.leftoverDirs || [],
    })),
  }
  try {
    fs.mkdirSync(resultsDir, { recursive: true })
    fs.writeFileSync(path.join(resultsDir, `claude-compact-window-${expect}-${context.slug}${context.knownModel ? '-known' : ''}.json`), JSON.stringify({ summary, reports }, null, 2))
  } catch (_) {}
  log(summary)
  if (!summary.ok) process.exitCode = 1
})().catch(error => {
  console.error(JSON.stringify({ event: 'fatal', message: scrub(String(error?.message || error), 500) }))
  process.exitCode = 1
})
