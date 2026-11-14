'use strict'

/**
 * 复现脚本（beta.38 用户反馈"切换项目没回到上次查看的会话，自动选中第一个"）：
 *   阶段一（运行时）：点选 A2 → 切 Beta → 切回 Alpha → 断言选中 A2
 *   阶段二（重启/装新包）：kill 重启（同环境）→ 断言恢复 A2；切走再切回 → 断言 A2
 *                    （验证 _lastViewedChatId 持久化——此前恢复时被剥，装包必失败）
 * 用法：node tests/e2e/repro-project-chat-restore.cjs [exe绝对路径]
 */

const { spawn } = require('child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const EXE = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.resolve(__dirname, '../../dist_electron/win-unpacked/MindCraft-Agent.exe')
const PORT = 9339

const sleep = ms => new Promise(r => setTimeout(r, ms))
let failures = 0
const fail = (msg) => { console.error('[repro] FAIL:', msg); failures++ }
const pass = (msg) => console.log('[repro] PASS ✅', msg)

async function waitForTarget(timeoutMs = 40000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json`)
      const pages = (await res.json()).filter(t => t.type === 'page')
      if (pages.length) return pages
    } catch (_) {}
    await sleep(400)
  }
  throw new Error('CDP target timeout')
}
function attach(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl)
    let mid = 0; const pending = new Map()
    ws.onopen = () => resolve({ send: (method, params = {}) => new Promise((res2, rej2) => {
      const id = ++mid; pending.set(id, { res2, rej2 }); ws.send(JSON.stringify({ id, method, params }))
    }) })
    ws.onerror = e => reject(new Error('ws: ' + (e.message || e.type)))
    ws.onmessage = ev => {
      const m = JSON.parse(ev.data)
      if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej2(new Error(m.error.message)) : p.res2(m.result) }
    }
  })
}

const DOM_STATE_PROBE = `(() => {
  const SESSION_NAMES = ['Alpha一号工人会话', 'Alpha二号指挥会话', 'Beta一号工人会话', 'Beta二号指挥会话']
  const tabs = [...document.querySelectorAll('[class*="wb-tab"]')].filter(el => el.offsetParent !== null)
    .map(el => ({ cls: String(el.className), txt: (el.innerText || '').replace(/\\s+/g, ' ').trim() }))
  const activeTab = tabs.find(t => /(^|\\s)active|is-active/.test(t.cls) && t.txt)
  const sessions = {}
  for (const name of SESSION_NAMES) {
    const leaf = [...document.querySelectorAll('body *')].filter(el =>
      !el.childElementCount && (el.innerText || '').includes(name) && el.offsetParent !== null)
    if (!leaf.length) { sessions[name] = null; continue }
    let active = false, n = leaf[0]
    for (let i = 0; i < 6 && n; i++) {
      if (/(^|\\s)(active|selected|current)(\\s|$)/.test(String(n.className || ''))) active = true
      n = n.parentElement
    }
    sessions[name] = active
  }
  return { tabs, activeTab: activeTab ? activeTab.txt : null, sessions }
})()`

async function clickByText(c, text) {
  const r = await c.send('Runtime.evaluate', {
    expression: `(() => {
      const want = ${JSON.stringify(text)}
      const leaves = [...document.querySelectorAll('body *')].filter(el =>
        !el.childElementCount && (el.innerText || '').trim() === want && el.offsetParent !== null)
      for (const leaf of leaves.slice(0, 3)) {
        let node = leaf
        for (let i = 0; i < 6 && node; i++) { node.click(); node = node.parentElement }
        return 'clicked'
      }
      return 'not-found:' + want
    })()`,
    returnByValue: true,
  })
  return r.result?.value
}
async function getState(c) {
  const r = await c.send('Runtime.evaluate', { expression: DOM_STATE_PROBE, returnByValue: true })
  return r.result?.value
}
function activeSessions(s) {
  return Object.keys(s?.sessions || {}).filter(k => s.sessions[k])
}
function fmt(s) {
  return `tab=${s?.activeTab || '(?)'} active=[${activeSessions(s).join(',') || '-'}]`
}

// claude CLI 目录编码：每个非字母数字字符 → '-'
const claudeNamePart = cwd => String(cwd).split('').map(c => (/[a-zA-Z0-9]/).test(c) ? c : '-').join('')

async function launchApp(env) {
  const proc = spawn(EXE, [`--remote-debugging-port=${PORT}`], {
    cwd: path.dirname(EXE), env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'],
  })
  const log = []
  proc.stdout.on('data', d => log.push(d.toString()))
  proc.stderr.on('data', d => log.push(d.toString()))
  const pages = await waitForTarget()
  const c = await attach(pages[0].webSocketDebuggerUrl)
  await c.send('Runtime.enable')
  await sleep(3000)
  await c.send('Runtime.evaluate', { expression: `location.hash = '#/main/codeHub?agent=claudeCode'` })
  await sleep(1500)
  await c.send('Runtime.evaluate', {
    expression: `(() => { const o = [...document.querySelectorAll('.codehub-picker-option')].find(x => /claude/i.test(x.innerText || '')); if (o) { o.click(); return 'picked' } return 'no-picker' })()`,
  })
  await sleep(6000)
  return { proc, c, log }
}
async function stopApp(proc) {
  proc.kill()
  await sleep(1500)
}

async function main() {
  if (!fs.existsSync(EXE)) throw new Error('exe not found: ' + EXE)
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-restore-'))
  const userData = path.join(tmpRoot, 'userData')
  const homeDir = path.join(tmpRoot, 'home')
  fs.mkdirSync(userData, { recursive: true }); fs.mkdirSync(homeDir, { recursive: true })

  const projA = path.join(tmpRoot, 'alpha-proj'); const projB = path.join(tmpRoot, 'beta-proj')
  fs.mkdirSync(projA, { recursive: true }); fs.mkdirSync(projB, { recursive: true })
  const mkSession = (projCwd, sid, firstMsg, ageSec) => {
    const dir = path.join(homeDir, '.claude', 'projects', claudeNamePart(projCwd))
    fs.mkdirSync(dir, { recursive: true })
    const fp = path.join(dir, `${sid}.jsonl`)
    fs.writeFileSync(fp, JSON.stringify({ type: 'user', message: { role: 'user', content: firstMsg }, cwd: projCwd, sessionId: sid, timestamp: new Date(Date.now() - ageSec * 1000).toISOString() }) + '\n')
    const t = new Date(Date.now() - ageSec * 1000)
    fs.utimesSync(fp, t, t)
    return { sid, fp, firstMsg }
  }
  const a1 = mkSession(projA, 'aaaa1111-seed-a1', 'Alpha一号工人会话', 60)
  const a2 = mkSession(projA, 'aaaa2222-seed-a2', 'Alpha二号指挥会话', 600)
  const b1 = mkSession(projB, 'bbbb1111-seed-b1', 'Beta一号工人会话', 30)
  const b2 = mkSession(projB, 'bbbb2222-seed-b2', 'Beta二号指挥会话', 900)

  const chat = (id, s, name) => ({
    id, name, sessionId: `claude::${s.sid}`, cliSessionId: s.sid, filePath: s.fp,
    createdAt: null, updatedAt: null, model: null, effort: 'medium',
    thinking: false, messages: [], currentAssistantId: null, taskState: null, metrics: {},
  })
  fs.writeFileSync(path.join(userData, 'claude-panel-state.json'), JSON.stringify({
    lastCwd: projA, activeProjectId: 'proj-alpha', activeChatId: 'chat-a2',
    projects: [
      { id: 'proj-alpha', name: 'alpha-proj', cwd: projA, cwdLocked: true, _lastViewedChatId: 'chat-a2', chats: [chat('chat-a1', a1, 'Alpha一号工人会话'), chat('chat-a2', a2, 'Alpha二号指挥会话')] },
      { id: 'proj-beta', name: 'beta-proj', cwd: projB, cwdLocked: true, _lastViewedChatId: 'chat-b2', chats: [chat('chat-b1', b1, 'Beta一号工人会话'), chat('chat-b2', b2, 'Beta二号指挥会话')] },
    ],
  }))

  const env = {
    MINDCRAFT_USER_DATA_DIR: userData,
    MINDCRAFT_E2E_TEST: 'repro-chat-restore',
    MINDCRAFT_E2E_NO_TRAY: '1', MINDCRAFT_E2E_NO_AUTO_UPDATE: '1',
    HOME: homeDir, USERPROFILE: homeDir,
  }

  console.log('[repro] exe =', EXE)
  try {
    // ── 阶段一：运行时切换 ──
    let app = await launchApp(env)
    let c = app.c
    let s = await getState(c)
    console.log('[阶段一|初始]', fmt(s))
    if (!s.tabs?.some(t => (t.txt || '').includes('alpha-proj'))) { fail('未恢复出项目 Tab'); return }

    await clickByText(c, 'alpha-proj'); await sleep(1200)
    await clickByText(c, 'Alpha二号指挥会话'); await sleep(800)
    s = await getState(c)
    console.log('[阶段一|选A2]', fmt(s))
    await clickByText(c, 'beta-proj'); await sleep(1500)
    s = await getState(c)
    console.log('[阶段一|在Beta]', fmt(s))
    await clickByText(c, 'alpha-proj'); await sleep(1500)
    s = await getState(c)
    console.log('[阶段一|回Alpha]', fmt(s))
    if (activeSessions(s).includes('Alpha二号指挥会话')) pass('阶段一：运行时切回项目恢复上次查看会话')
    else fail(`阶段一：切回选中 [${activeSessions(s).join(',') || '-'}]，期望 Alpha二号`)

    // ── 阶段二：重启（同环境，模拟装新包/重启 app）──
    await stopApp(app.proc)
    // 诊断：dump 重启前保存到磁盘的 panel state（lastViewed 是否保存 + id 是否与 chats 一致）
    try {
      const saved = JSON.parse(fs.readFileSync(path.join(userData, 'claude-panel-state.json'), 'utf8'))
      const diag = (saved.projects || []).map(p => ({
        id: p.id, lastViewed: p._lastViewedChatId || null,
        activeChatIdInList: (p.chats || []).some(c => c.id === p._lastViewedChatId),
        chats: (p.chats || []).map(c => ({ id: c.id, name: (c.name || '').slice(0, 12), sessionId: c.sessionId })),
      }))
      console.log('[诊断|保存的state] activeProjectId=', saved.activeProjectId, 'activeChatId=', saved.activeChatId, JSON.stringify(diag))
    } catch (e) { console.log('[诊断|保存的state] 读取失败:', e.message) }
    app = await launchApp(env)
    c = app.c
    s = await getState(c)
    console.log('[阶段二|重启初始]', fmt(s))
    // 重启后直接切走再切回（不点任何会话）——验证 _lastViewedChatId 持久化
    await clickByText(c, 'beta-proj'); await sleep(1500)
    s = await getState(c)
    console.log('[阶段二|在Beta]', fmt(s))
    await clickByText(c, 'alpha-proj'); await sleep(1500)
    s = await getState(c)
    console.log('[阶段二|回Alpha]', fmt(s))
    if (activeSessions(s).includes('Alpha二号指挥会话')) pass('阶段二：重启后切换项目仍恢复上次查看会话（持久化生效）')
    else fail(`阶段二：重启后切回选中 [${activeSessions(s).join(',') || '-'}]，期望 Alpha二号（_lastViewedChatId 未持久化/未恢复）`)
    await stopApp(app.proc)

    console.log(failures === 0 ? '\n[repro] 全部通过 ✅' : `\n[repro] ${failures} 项失败 ❌`)
    process.exitCode = failures === 0 ? 0 : 1
  } finally {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }) } catch (_) {}
  }
}

main().catch(e => { console.error('[repro] FAILED:', e.message); process.exitCode = 1 })
