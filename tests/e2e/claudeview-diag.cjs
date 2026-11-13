'use strict'

// 临时诊断（beta.24/25 用户报"ClaudeCode 打开后白屏"）：CDP 驱动打包产物，
// seed 一个 Claude 会话（同 smoke-boot Phase 3 方案）让 claudeCode 面板真正
// 挂载（CodeHub 只在发现会话后才 mount provider 面板），再切路由收集
// 渲染进程运行时异常。隔离环境与 smoke-boot 相同。
// 用法：node tests/e2e/claudeview-diag.cjs [exe绝对路径]

const { spawn } = require('child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const EXE = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.resolve(__dirname, '../../dist_electron/win-unpacked/MindCraft-Agent.exe')
const PORT = 9333

function sleep(ms) { return new Promise(r => setTimeout(r, ms)) }

async function waitForTarget(timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json`)
      const list = await res.json()
      const pages = list.filter(t => t.type === 'page')
      if (pages.length) return pages
    } catch (_) { /* not up yet */ }
    await sleep(400)
  }
  throw new Error('CDP target timeout')
}

function attach(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl)
    const events = []
    let mid = 0
    const pending = new Map()
    ws.onopen = () => resolve({
      ws, events,
      send(method, params = {}) {
        return new Promise((res2, rej2) => {
          const id = ++mid
          pending.set(id, { res2, rej2 })
          ws.send(JSON.stringify({ id, method, params }))
        })
      },
    })
    ws.onerror = (e) => reject(new Error('ws error: ' + (e.message || e.type)))
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data)
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id)
        pending.delete(msg.id)
        msg.error ? p.rej2(new Error(msg.error.message)) : p.res2(msg.result)
        return
      }
      if (msg.method) events.push(msg)
    }
  })
}

function fmtException(d) {
  const det = d.exceptionDetails || {}
  const txt = det.exception?.description || det.text || ''
  return `[${det.lineNumber ?? '?'}:${det.columnNumber ?? '?'}] ${txt.split('\n').slice(0, 8).join(' | ')}`
}

async function main() {
  if (!fs.existsSync(EXE)) throw new Error('exe not found: ' + EXE)
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-diag-'))
  const userData = path.join(tmpRoot, 'userData')
  const homeDir = path.join(tmpRoot, 'home')
  fs.mkdirSync(userData, { recursive: true })
  fs.mkdirSync(homeDir, { recursive: true })

  // ── seed Claude + CodeX 会话（smoke-boot Phase 3 同款）──
  const seedCwd = 'D:\\e2e-seed'
  const namePart = seedCwd.split('').map(c => (/[a-zA-Z0-9]/).test(c) ? c : '-').join('')
  const seedProjectDir = path.join(homeDir, '.claude', 'projects', namePart)
  fs.mkdirSync(seedProjectDir, { recursive: true })
  const seedSessionId = 'e2e-seed-001'
  fs.writeFileSync(
    path.join(seedProjectDir, `${seedSessionId}.jsonl`),
    JSON.stringify({ type: 'user', message: { role: 'user', content: 'e2e' }, cwd: seedCwd, sessionId: seedSessionId }) + '\n'
  )
  const seedCodexDir = path.join(homeDir, '.codex', 'sessions', namePart)
  fs.mkdirSync(seedCodexDir, { recursive: true })
  fs.writeFileSync(
    path.join(seedCodexDir, 'e2e-seed-cdx-001.jsonl'),
    JSON.stringify({ type: 'session_meta', payload: { id: 'e2e-seed-cdx-001', cwd: seedCwd } }) + '\n' +
    JSON.stringify({ type: 'user', message: { role: 'user', content: 'e2e' } }) + '\n'
  )

  console.log('[diag] exe =', EXE)
  const proc = spawn(EXE, [`--remote-debugging-port=${PORT}`], {
    cwd: path.dirname(EXE),
    env: {
      ...process.env,
      MINDCRAFT_USER_DATA_DIR: userData,
      MINDCRAFT_E2E_TEST: 'claudeview-diag',
      MINDCRAFT_E2E_SEED_CWD: seedCwd,
      MINDCRAFT_E2E_NO_TRAY: '1',
      MINDCRAFT_E2E_NO_AUTO_UPDATE: '1',
      HOME: homeDir,
      USERPROFILE: homeDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let mainStderr = ''
  proc.stderr.on('data', d => { mainStderr += d.toString() })
  proc.stdout.on('data', d => { mainStderr += d.toString() })

  try {
    const pages = await waitForTarget()
    console.log('[diag] pages:', pages.map(p => p.url))
    const c = await attach(pages[0].webSocketDebuggerUrl)
    await c.send('Runtime.enable')
    await c.send('Log.enable').catch(() => {})

    // 等应用稳定（会话扫描/恢复）
    await sleep(4000)
    for (const route of ['#/main/codeHub?agent=claudeCode', '#/main/codeHub?agent=codex']) {
      const before = c.events.length
      await c.send('Runtime.evaluate', { expression: `location.hash = '${route}'` })
      await sleep(1500)
      // 首启弹"选择智能体" picker：点对应选项完成面板挂载链
      const picked = await c.send('Runtime.evaluate', {
        expression: `(() => {
          const opts = [...document.querySelectorAll('.codehub-picker-option')]
          const want = location.hash.includes('codex') ? /codex/i : /claude/i
          const el = opts.find(o => want.test(o.innerText || ''))
          if (el) { el.click(); return 'clicked:' + (el.innerText || '').replace(/\\s+/g, ' ').slice(0, 40) }
          return 'no-picker:' + opts.length
        })()`,
        returnByValue: true,
      })
      console.log(`[diag] picker:`, picked.result?.value)
      await sleep(4000)
      const evs = c.events.slice(before)
      const exc = evs.filter(e => e.method === 'Runtime.exceptionThrown').map(e => fmtException(e.params))
      const conErr = evs.filter(e => e.method === 'Runtime.consoleAPICalled' && /error|warn/i.test(e.params.type || ''))
        .map(e => `${e.params.type}: ${e.params.args.map(a => a.value || a.description || '').join(' ').slice(0, 260)}`)
      console.log(`\n===== ${route} =====`)
      if (exc.length) exc.forEach(x => console.log('  EXC', x)); else console.log('  exceptions: (none)')
      conErr.slice(0, 12).forEach(x => console.log('  CON', x))
      const dom = await c.send('Runtime.evaluate', {
        expression: `JSON.stringify({
          hash: location.hash,
          ccWrap: !!document.querySelector('.cc-wrap'),
          messagesArea: !!document.querySelector('.cc-messages-area'),
          topDock: !!document.querySelector('.top-dock'),
          taskBar: !!document.querySelector('.claude-task-bar'),
          orchPanel: !!document.querySelector('.orch-panel'),
          visibleText: (document.querySelector('.cc-wrap')?.innerText || document.body.innerText || '').replace(/\\s+/g, ' ').slice(0, 160),
        })`,
        returnByValue: true,
      }).catch(e => ({ result: { value: String(e) } }))
      console.log('  dom:', dom.result?.value)
      // 直调面板快照 IPC：验证 seed 的双 provider 会话是否被列出（chatKey 缺失会被
      // orchestrator 静默 continue → 面板"暂无其他会话"但侧栏正常，beta.28 用户反馈）
      const snap = await c.send('Runtime.evaluate', {
        expression: `(async () => {
          const api = window.electronAPI || {}
          const rows = await (api.orchestratorPanelSnapshot
            ? api.orchestratorPanelSnapshot('D:\\\\e2e-seed') : null)
          if (!Array.isArray(rows)) return 'IPC-missing:' + typeof rows
          return JSON.stringify(rows.map(r => ({
            p: r.provider, key: r.chatKey ? String(r.chatKey).slice(0, 6) + '..' + String(r.chatKey).slice(-6) : 'EMPTY', t: (r.title || '').slice(0, 14),
          })))
        })()`,
        awaitPromise: true,
        returnByValue: true,
      }).catch(e => ({ result: { value: 'ERR:' + e.message } }))
      console.log('  snapshot:', snap.result?.value)
    }
  } finally {
    proc.kill()
    await sleep(800)
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }) } catch (_) {}
    if (mainStderr.trim()) console.log('\n[diag] main stderr (tail):\n' + mainStderr.slice(-1200))
  }
}

main().catch(e => { console.error('[diag] FAILED:', e.message); process.exitCode = 1 })
