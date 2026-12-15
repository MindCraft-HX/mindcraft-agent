'use strict'
// 跨项目、跨 agent 编排：目标项目窗口必须实时出现新会话、运行状态与流式消息。
// 隔离 userData/HOME/项目目录；唯一模型流量到本脚本本地假 Anthropic 端点。
// 用法：node tests/e2e/repro-orchestrator-cross-project-window.cjs <exe> <fixed|broken> [repoRoot]
//   fixed：目标在手动刷新前已出现且运行中；broken：复现旧行为（刷新后才出现）。
//   exe 为 electron.exe 时，repoRoot 用于传入应用目录；打包 exe 可省略。
const { spawn, spawnSync } = require('child_process')
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')

const exe = path.resolve(process.argv[2] || '')
const expect = process.argv[3] || 'fixed'
const repo = process.argv[4] ? path.resolve(process.argv[4]) : path.resolve(__dirname, '..', '..')
if (!process.argv[2] || !['fixed', 'broken'].includes(expect)) throw new Error('Usage: <exe> <fixed|broken> [repoRoot]')
const unpacked = /^(electron|electron\.exe)$/i.test(path.basename(exe))
if (unpacked && !repo) throw new Error('repoRoot is required with electron.exe')
const PORT = 9457
const TITLE = '跨窗口目标会话E2E'
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const scrubEnv = () => {
  const env = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(CLAUDE|ANTHROPIC|OPENAI|CODEX)|^MINDCRAFT_(API_KEY|SEED_DB_PATH|DEV_BOOTSTRAP_FROM_PROD)$/i.test(key)) continue
    env[key] = value
  }
  return env
}
async function waitFor(fn, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs
  let last
  while (Date.now() < deadline) {
    try { const value = await fn(); if (value) return value } catch (error) { last = error }
    await sleep(400)
  }
  throw new Error('timeout: ' + label + (last ? ' :: ' + String(last.message || last).slice(0, 180) : ''))
}
async function pages() {
  const response = await fetch(`http://127.0.0.1:${PORT}/json/list`, { signal: AbortSignal.timeout(3000) })
  return (await response.json()).filter(item => item.type === 'page')
}
function attach(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl)
    let id = 0
    const pending = new Map()
    ws.onopen = () => resolve({
      send(method, params = {}) {
        return new Promise((res, rej) => {
          const callId = ++id
          pending.set(callId, { res, rej })
          ws.send(JSON.stringify({ id: callId, method, params }))
        })
      },
      close() { try { ws.close() } catch (_) {} },
    })
    ws.onerror = event => reject(new Error(event.message || event.type || 'websocket error'))
    ws.onmessage = event => {
      const msg = JSON.parse(event.data)
      if (!msg.id || !pending.has(msg.id)) return
      const item = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) item.rej(new Error(msg.error.message))
      else item.res(msg.result)
    }
  })
}
async function evaluate(client, expression) {
  const result = await client.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (result.exceptionDetails) throw new Error(String(result.exceptionDetails.exception?.description || result.exceptionDetails.text || 'eval failed').slice(0, 300))
  return result.result?.value
}
async function startFake() {
  const timers = new Set()
  const state = { requests: 0 }
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      const raw = Buffer.concat(chunks)
      if (req.method === 'POST' && /\/v1\/messages$/.test(new URL(req.url, 'http://127.0.0.1').pathname)) {
        state.requests += 1
        let body = {}
        try { body = JSON.parse(raw.toString('utf8')) } catch (_) {}
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
        const event = (name, data) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`
        res.write(event('message_start', { type: 'message_start', message: { id: 'msg_cross_window', type: 'message', role: 'assistant', model: body.model || 'e2e', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 1 } } }))
        res.write(event('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }))
        res.write(event('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '跨窗口运行中。' } }))
        const timer = setTimeout(() => {
          timers.delete(timer)
          try {
            res.write(event('content_block_stop', { type: 'content_block_stop', index: 0 }))
            res.write(event('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 20 } }))
            res.write(event('message_stop', { type: 'message_stop' }))
            res.end()
          } catch (_) {}
        }, 15000)
        timers.add(timer)
        return
      }
      if (req.method === 'POST' && /\/v1\/messages\/count_tokens$/.test(req.url)) {
        res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"input_tokens":10}'); return
      }
      if (/\/api\/hello$/.test(req.url)) { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}'); return }
      res.writeHead(404, { 'content-type': 'application/json' }); res.end('{}')
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return {
    state,
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    async close() {
      for (const timer of timers) clearTimeout(timer)
      try { server.closeAllConnections?.() } catch (_) {}
      await new Promise(resolve => server.close(resolve))
    },
  }
}
const SIDEBAR_PROBE = `(() => ({
  hash: location.hash,
  items: [...document.querySelectorAll('.sidebar-item')].map(el => ({
    title: String(el.querySelector('.sidebar-item-title')?.textContent || '').trim(),
    thinking: Boolean(el.querySelector('.sidebar-item-title .thinking-dot')),
  })),
  refreshButtons: document.querySelectorAll('.sidebar-refresh-btn').length,
}))()`

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-orch-crosswin-'))
  const userData = path.join(root, 'userData')
  const home = path.join(root, 'home')
  const projA = path.join(root, 'project-a')
  const projB = path.join(root, 'project-b')
  for (const dir of [userData, home, projA, projB]) fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(userData, 'claude-panel-state.json'), JSON.stringify({
    projects: [{ id: 'project-b', name: 'project-b', cwd: projB, cwdLocked: true, chats: [] }],
    activeProjectId: 'project-b', activeChatId: null, lastCwd: projB,
  }))
  fs.writeFileSync(path.join(userData, 'codex-panel-state.json'), JSON.stringify({
    projects: [{ id: 'project-a', name: 'project-a', cwd: projA, cwdLocked: true, chats: [] }],
    activeProjectId: 'project-a', activeChatId: null, lastCwd: projA,
  }))
  const fake = await startFake()
  const env = {
    ...scrubEnv(),
    MINDCRAFT_USER_DATA_DIR: userData,
    MINDCRAFT_E2E_TEST: 'orchestrator-cross-window-repro',
    MINDCRAFT_E2E_READY_FILE: path.join(userData, 'ready.json'),
    MINDCRAFT_E2E_NO_TRAY: '1', MINDCRAFT_E2E_NO_AUTO_UPDATE: '1',
    HOME: home, USERPROFILE: home,
  }
  const proc = spawn(exe, [...(unpacked ? [repo] : []), `--remote-debugging-port=${PORT}`, '--disable-features=CalculateNativeWinOcclusion'], { cwd: unpacked ? repo : path.dirname(exe), env, stdio: ['ignore', 'pipe', 'pipe'] })
  const appLog = []
  proc.stdout.on('data', chunk => appLog.push(chunk.toString()))
  proc.stderr.on('data', chunk => appLog.push(chunk.toString()))
  const clients = []
  const report = { checks: {} }
  try {
    const mainTarget = await waitFor(async () => (await pages()).find(page => String(page.url || '').includes('#/main/')), 60000, 'main CDP page')
    const main = await attach(mainTarget.webSocketDebuggerUrl); clients.push(main)
    await main.send('Runtime.enable')
    await waitFor(() => evaluate(main, 'Boolean(window.electronAPI?.claudeSetProviders)'), 60000, 'preload')
    await evaluate(main, `location.hash = '#/main/codeHub?agent=claudeCode'; true`)
    const provider = {
      id: 'e2e-cross-window', name: 'E2E fake', key: 'e2e-dummy-token', url: fake.baseUrl,
      config: { env: { ANTHROPIC_AUTH_TOKEN: 'e2e-dummy-token', ANTHROPIC_BASE_URL: fake.baseUrl, ANTHROPIC_DEFAULT_SONNET_MODEL: 'E2E-Model' } },
      tierModels: { haiku: '', sonnet: 'E2E-Model', opus: '', reasoning: '' }, selectedTier: 'sonnet', effortLevel: 'medium',
    }
    report.provider = await evaluate(main, `(async () => {
      const providers = [${JSON.stringify(provider)}]
      const set = await window.electronAPI.claudeSetProviders({ providers, activeIdx: 0 })
      const active = await window.electronAPI.claudeActivateProvider({ providers, activeIdx: 0, selectedTier: 'sonnet', tierModels: providers[0].tierModels, model: 'E2E-Model', effortLevel: 'medium' })
      return { set: Boolean(set?.ok), active: Boolean(active?.ok) }
    })()`)
    await evaluate(main, 'window.electronAPI.openCodexWin()')
    const sourceTarget = await waitFor(async () => (await pages()).find(page => /#\/main\/codex|agent=codex/.test(page.url || '')), 30000, 'standalone Codex page')
    const source = await attach(sourceTarget.webSocketDebuggerUrl); clients.push(source)
    await source.send('Runtime.enable')
    await waitFor(() => evaluate(source, 'Boolean(window.electronAPI?.orchestratorPanelSend)'), 30000, 'source preload')
    // The target is the original main-window Claude panel. Wait until its initial restore and
    // scans have completely finished; otherwise an initialization scan can mask the lost event.
    await waitFor(() => evaluate(main, 'document.querySelectorAll(".sidebar-refresh-btn").length > 0 && !document.querySelector(".cc-init-overlay")'), 60000, 'target Claude sidebar ready')
    await sleep(2500)
    const clickedTargetProject = await evaluate(main, `(() => {
      const want = 'project-b'
      const leaves = [...document.querySelectorAll('body *')].filter(el => !el.childElementCount && String(el.innerText || '').trim() === want && el.offsetParent !== null)
      for (const leaf of leaves.slice(0, 4)) {
        let node = leaf
        for (let i = 0; i < 6 && node; i += 1) { node.click(); node = node.parentElement }
        return true
      }
      return false
    })()`)
    if (!clickedTargetProject) throw new Error('visible project-b label not found')
    await sleep(1500)
    const claude = main
    report.beforeSend = await evaluate(claude, SIDEBAR_PROBE)
    report.send = await evaluate(source, `(async () => {
      const result = await window.electronAPI.orchestratorPanelSend({ cwd: ${JSON.stringify(projB)}, originCwd: ${JSON.stringify(projA)}, session: ${JSON.stringify(TITLE)}, prompt: '保持运行，等待本地假端点结束。', provider: 'claude' })
      const text = String(result?.content?.[0]?.text || '')
      let parsed = null
      try { parsed = JSON.parse(text) } catch (_) {}
      return { ok: !result?.isError, created: Boolean(parsed?.created || parsed?.autoCreated), target: parsed?.target || null, text: text.slice(0, 500) }
    })()`)
    await sleep(4000)
    report.beforeRefresh = await evaluate(claude, SIDEBAR_PROBE)
    report.checks.dispatchCreated = Boolean(report.send?.ok && report.send?.created)
    const targetBefore = report.beforeRefresh.items.find(item => item.title.includes(TITLE))
    if (expect === 'fixed') {
      report.checks.targetVisibleBeforeRefresh = Boolean(targetBefore)
      report.checks.runningBeforeRefresh = Boolean(targetBefore?.thinking)
      report.clickedTarget = await evaluate(claude, `(() => {
        const item = [...document.querySelectorAll('.sidebar-item')].find(el => el.offsetParent !== null && String(el.querySelector('.sidebar-item-title')?.textContent || '').includes(${JSON.stringify(TITLE)}))
        if (!item) return false
        item.click()
        return true
      })()`)
      await waitFor(() => evaluate(claude, `document.body.innerText.includes('保持运行，等待本地假端点结束。')`), 15000, 'orchestrated user message in target window')
      report.checks.userMessageVisible = true
    } else {
      report.checks.targetMissingBeforeRefresh = !targetBefore
    }
    const resultsDir = path.join(repo, 'test-results')
    fs.mkdirSync(resultsDir, { recursive: true })
    const screenshot = await claude.send('Page.captureScreenshot', { format: 'png' })
    fs.writeFileSync(path.join(resultsDir, `orchestrator-cross-project-window-${expect}.png`), Buffer.from(screenshot.data, 'base64'))
    report.clickedRefresh = await evaluate(claude, `(() => {
      const button = [...document.querySelectorAll('.sidebar-refresh-btn')].find(el => el.offsetParent !== null)
      if (!button) return false
      button.click()
      return true
    })()`)
    await waitFor(() => evaluate(claude, `(() => [...document.querySelectorAll('.sidebar-item-title')].some(el => String(el.textContent || '').includes(${JSON.stringify(TITLE)})))()`), 30000, 'target appears after refresh')
    report.afterRefresh = await evaluate(claude, SIDEBAR_PROBE)
    report.checks.targetAppearsAfterRefresh = report.afterRefresh.items.some(item => item.title.includes(TITLE))
    if (expect === 'fixed') {
      report.checks.runningAfterRefresh = report.afterRefresh.items.some(item => item.title.includes(TITLE) && item.thinking)
      await waitFor(() => evaluate(claude, `document.body.innerText.includes('跨窗口运行中。')`), 25000, 'completed assistant text in target window')
      report.checks.liveMessageVisible = true
    }
    report.fakeRequests = fake.state.requests
    report.ok = Object.values(report.checks).every(Boolean)
    fs.writeFileSync(path.join(resultsDir, `orchestrator-cross-project-window-${expect}.json`), JSON.stringify(report, null, 2))
    console.log(JSON.stringify(report, null, 2))
    process.exitCode = report.ok ? 0 : 1
  } catch (error) {
    report.ok = false
    report.error = String(error.message || error).slice(0, 500)
    report.fakeRequests = fake.state.requests
    report.appTail = appLog.join('').replace(/(sk-[A-Za-z0-9_-]{4,})|api[_-]?key|authorization|bearer|access[_-]?token/ig, '[redacted]').slice(-1200)
    console.log(JSON.stringify(report, null, 2))
    process.exitCode = 1
  } finally {
    for (const client of clients) client.close()
    if (proc.exitCode === null) { try { spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore', timeout: 30000 }) } catch (_) {} }
    await fake.close()
    await sleep(1000)
    try { fs.rmSync(root, { recursive: true, force: true }) } catch (_) {}
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
