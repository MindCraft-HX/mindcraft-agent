'use strict'
// 跨项目、跨 agent 编排：目标项目窗口必须实时出现新会话、运行状态与流式消息。
// 隔离 userData/HOME/CODEX_HOME/项目目录；Codex 子进程为本地假 CLI，无真实模型流量。
// Claude 源窗口 → Codex 目标窗口的专项真实 E2E。
// 用法：node tests/e2e/repro-orchestrator-cross-project-codex-target.cjs <exe> <fixed|broken> [repoRoot]
//   fixed：目标在手动刷新前已出现且运行中；broken：复现旧行为（刷新后才出现）。
//   exe 为 electron.exe 时，repoRoot 用于传入应用目录；打包 exe 可省略。
const { spawn, spawnSync } = require('child_process')
const fs = require('fs')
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
function createFakeCodex(dir, codexHome) {
  fs.mkdirSync(dir, { recursive: true })
  const script = path.join(dir, 'fake-codex.cjs')
  const cmd = path.join(dir, 'codex.cmd')
  fs.writeFileSync(script, `
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const args = process.argv.slice(2);
const marker = name => fs.writeFileSync(path.join(${JSON.stringify(dir)}, name), '');
process.on('uncaughtException', error => {
  fs.writeFileSync(path.join(${JSON.stringify(dir)}, 'fake-error'), String(error && error.message || error));
  process.exit(1);
});
if (args[0] === '--version') { console.log('codex-cli 9.9.9-e2e'); process.exit(0); }
if (args[0] === 'exec' && args[1] === '--help') {
  console.log('Usage: codex exec [OPTIONS] [PROMPT]');
  console.log('  --json                 Run in JSONL mode');
  console.log('  --image PATH           Attach image');
  console.log('  --add-dir DIR          Add directory');
  console.log('  --skip-git-repo-check  Skip git repo check');
  console.log('  resume  THREAD_ID      Resume a thread');
  process.exit(0);
}
if (args[0] !== 'exec') process.exit(1);
let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { prompt += chunk; });
process.stdin.on('end', () => {
  marker('run-started');
  const id = crypto.randomUUID();
  const now = new Date();
  const dayDir = path.join(process.env.CODEX_HOME, 'sessions', String(now.getFullYear()), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0'));
  fs.mkdirSync(dayDir, { recursive: true });
  const transcript = path.join(dayDir, 'rollout-' + now.toISOString().replace(/[:.]/g, '-') + '-' + id + '.jsonl');
  const append = (type, payload) => fs.appendFileSync(transcript, JSON.stringify({ timestamp: new Date().toISOString(), type, payload }) + '\\n');
  append('session_meta', { id, cwd: process.cwd(), model: 'e2e-model', timestamp: now.toISOString() });
  append('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: prompt }] });
  console.log(JSON.stringify({ type: 'thread.started', thread_id: id }));
  console.log(JSON.stringify({ type: 'turn.started' }));
  console.log(JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: {
    total_token_usage: { input_tokens: 20, output_tokens: 5 },
    last_token_usage: { input_tokens: 20, output_tokens: 5, total_tokens: 25 }
  } } }));
  setTimeout(() => {
    marker('timer-fired');
    console.log(JSON.stringify({ type: 'item.completed', item: { id: 'msg-' + id, type: 'agent_message', text: '跨窗口运行中。' } }));
    console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 20, output_tokens: 5 } }));
    marker('events-written');
  }, 15000);
});
`, 'utf8')
  const syntax = spawnSync(process.execPath, ['--check', script], { encoding: 'utf8' })
  if (syntax.status !== 0) throw new Error('fake Codex syntax: ' + String(syntax.stderr || '').slice(0, 300))
  fs.writeFileSync(cmd, ['@echo off', `node "${script}" %*`, ''].join('\r\n'), 'ascii')
  const health = spawnSync('cmd.exe', ['/c', cmd, '--version'], { encoding: 'utf8', env: scrubEnv(), timeout: 5000, windowsHide: true })
  if (health.status !== 0) throw new Error('fake Codex health check failed')
  return {
    async close() {},
    diagnostics() {
      return {
        started: fs.existsSync(path.join(dir, 'run-started')),
        timerFired: fs.existsSync(path.join(dir, 'timer-fired')),
        eventsWritten: fs.existsSync(path.join(dir, 'events-written')),
        error: fs.existsSync(path.join(dir, 'fake-error')),
      }
    },
    requests() {
      const sessionsRoot = path.join(codexHome, 'sessions')
      const count = dirPath => {
        let total = 0
        let entries = []
        try { entries = fs.readdirSync(dirPath, { withFileTypes: true }) } catch (_) { return 0 }
        for (const entry of entries) {
          const itemPath = path.join(dirPath, entry.name)
          if (entry.isDirectory()) total += count(itemPath)
          else if (/^rollout-.*\.jsonl$/.test(entry.name)) total += 1
        }
        return total
      }
      return count(sessionsRoot)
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
    projects: [{ id: 'project-a', name: 'project-a', cwd: projA, cwdLocked: true, chats: [] }],
    activeProjectId: 'project-a', activeChatId: null, lastCwd: projA,
  }))
  fs.writeFileSync(path.join(userData, 'codex-panel-state.json'), JSON.stringify({
    projects: [{ id: 'project-b', name: 'project-b', cwd: projB, cwdLocked: true, chats: [] }],
    activeProjectId: 'project-b', activeChatId: null, lastCwd: projB,
  }))
  const fakeDir = path.join(root, 'fake-bin')
  const codexDir = path.join(home, '.codex')
  const fake = createFakeCodex(fakeDir, codexDir)
  fs.mkdirSync(codexDir, { recursive: true })
  fs.writeFileSync(path.join(codexDir, 'config.toml'), [
    'model = "e2e-model"', 'model_provider = "e2e"', '',
    '[model_providers.e2e]', 'name = "E2E"', 'base_url = "https://e2e.invalid/v1"',
    'wire_api = "responses"', 'experimental_bearer_token = "e2e-dummy-token"', '',
  ].join('\n'))
  fs.writeFileSync(path.join(userData, 'mindcraft-codex.json'), JSON.stringify({
    codexExecutablePath: path.join(fakeDir, 'codex.cmd'),
  }, null, 2))
  const env = {
    ...scrubEnv(),
    MINDCRAFT_USER_DATA_DIR: userData,
    MINDCRAFT_E2E_TEST: 'orchestrator-cross-window-repro',
    MINDCRAFT_E2E_READY_FILE: path.join(userData, 'ready.json'),
    MINDCRAFT_E2E_NO_TRAY: '1', MINDCRAFT_E2E_NO_AUTO_UPDATE: '1',
    HOME: home, USERPROFILE: home, CODEX_HOME: codexDir,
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
    await evaluate(main, `location.hash = '#/main/codeHub?agent=codex'; true`)
    await evaluate(main, 'window.electronAPI.openClaudeWin()')
    const sourceTarget = await waitFor(async () => (await pages()).find(page => /#\/main\/claude|agent=claudeCode/.test(page.url || '')), 30000, 'standalone Claude page')
    const source = await attach(sourceTarget.webSocketDebuggerUrl); clients.push(source)
    await source.send('Runtime.enable')
    await waitFor(() => evaluate(source, 'Boolean(window.electronAPI?.orchestratorPanelSend)'), 30000, 'source preload')
    // The target is the original main-window Codex panel. Wait until its initial restore and
    // scans have completely finished; otherwise an initialization scan can mask the lost event.
    await waitFor(() => evaluate(main, 'document.querySelectorAll(".sidebar-refresh-btn").length > 0 && !document.querySelector(".cc-init-overlay")'), 60000, 'target Codex sidebar ready')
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
    const codex = main
    report.beforeSend = await evaluate(codex, SIDEBAR_PROBE)
    report.send = await evaluate(source, `(async () => {
      const result = await window.electronAPI.orchestratorPanelSend({ cwd: ${JSON.stringify(projB)}, originCwd: ${JSON.stringify(projA)}, session: ${JSON.stringify(TITLE)}, prompt: '保持运行，等待本地假端点结束。', provider: 'codex' })
      const text = String(result?.content?.[0]?.text || '')
      let parsed = null
      try { parsed = JSON.parse(text) } catch (_) {}
      return { ok: !result?.isError, created: Boolean(parsed?.created || parsed?.autoCreated), target: parsed?.target || null, text: text.slice(0, 500) }
    })()`)
    await sleep(4000)
    report.beforeRefresh = await evaluate(codex, SIDEBAR_PROBE)
    report.checks.dispatchCreated = Boolean(report.send?.ok && report.send?.created)
    const targetBefore = report.beforeRefresh.items.find(item => item.title.includes(TITLE))
    if (expect === 'fixed') {
      report.checks.targetVisibleBeforeRefresh = Boolean(targetBefore)
      report.checks.runningBeforeRefresh = Boolean(targetBefore?.thinking)
      report.clickedTarget = await evaluate(codex, `(() => {
        const item = [...document.querySelectorAll('.sidebar-item')].find(el => el.offsetParent !== null && String(el.querySelector('.sidebar-item-title')?.textContent || '').includes(${JSON.stringify(TITLE)}))
        if (!item) return false
        item.click()
        return true
      })()`)
      await waitFor(() => evaluate(codex, `document.body.innerText.includes('保持运行，等待本地假端点结束。')`), 15000, 'orchestrated user message in target window')
      report.checks.userMessageVisible = true
    } else {
      report.checks.targetMissingBeforeRefresh = !targetBefore
    }
    const resultsDir = path.join(repo, 'test-results')
    fs.mkdirSync(resultsDir, { recursive: true })
    const screenshot = await codex.send('Page.captureScreenshot', { format: 'png' })
    fs.writeFileSync(path.join(resultsDir, `orchestrator-cross-project-codex-target-${expect}.png`), Buffer.from(screenshot.data, 'base64'))
    if (expect === 'fixed') {
      // fixed 路径全程不刷新：回复也必须经实时 IPC 到达目标窗口。
      await waitFor(() => evaluate(codex, `document.body.innerText.includes('跨窗口运行中。')`), 25000, 'completed assistant text in target window without refresh')
      report.checks.liveMessageVisible = true
    } else {
      report.clickedRefresh = await evaluate(codex, `(() => {
        const button = [...document.querySelectorAll('.sidebar-refresh-btn')].find(el => el.offsetParent !== null)
        if (!button) return false
        button.click()
        return true
      })()`)
      await waitFor(() => evaluate(codex, `(() => [...document.querySelectorAll('.sidebar-item-title')].some(el => String(el.textContent || '').includes(${JSON.stringify(TITLE)})))()`), 30000, 'target appears after refresh')
      report.afterRefresh = await evaluate(codex, SIDEBAR_PROBE)
      report.checks.targetAppearsAfterRefresh = report.afterRefresh.items.some(item => item.title.includes(TITLE))
    }
    report.fakeTranscripts = fake.requests()
    report.fakeDiagnostics = fake.diagnostics()
    report.checks.codexCliInvoked = report.fakeTranscripts === 1
    report.ok = Object.values(report.checks).every(Boolean)
    fs.writeFileSync(path.join(resultsDir, `orchestrator-cross-project-codex-target-${expect}.json`), JSON.stringify(report, null, 2))
    console.log(JSON.stringify(report, null, 2))
    process.exitCode = report.ok ? 0 : 1
  } catch (error) {
    report.ok = false
    report.error = String(error.message || error).slice(0, 500)
    report.fakeTranscripts = fake.requests()
    report.fakeDiagnostics = fake.diagnostics()
    try { report.visibleText = await evaluate(main, 'document.body.innerText.slice(-1200)') } catch (_) {}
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
