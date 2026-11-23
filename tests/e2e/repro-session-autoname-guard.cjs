'use strict'

/**
 * 真实行为验证（beta.46 会话命名保护修复）：
 *   事故场景：编排 create 的会话"已有名字、无人工首条消息"（messages 为空，
 *   可见用户消息计数=1）。修复前：首次手动输入的名字覆盖会话名；修复后：不覆盖。
 *
 * 流程（dev Electron + 隔离 userData/home，加载最新 dist 构建）：
 *   阶段一：种子 panel-state 预置"编排工人"（已有名+空消息）并激活
 *           → textarea 输入"继续" → 点发送 → 读 panel-state 断言名字仍"编排工人"
 *   阶段二：重启同 userData，激活无名会话 c2
 *           → 输入"自动标题"发送 → 断言名字变为"自动标题"（新会话自动命名不回归）
 *
 * 前置：npx vite build（dist 必须含被测修复）。
 * 用法：node tests/e2e/repro-session-autoname-guard.cjs
 * 发送会触发真实 claudeAgentQuery（隔离环境无 provider 配置，SDK 报错无妨——
 * 命名发生在发送调用前，saveHistory immediate 落盘）。
 */

const { spawn } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { createWebContentsProxy } = require('./e2e-hook-client.cjs')

const ROOT = path.resolve(__dirname, '..', '..')
const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-autoname-ud-'))
const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-autoname-home-'))
const projCwd = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-autoname-proj-'))
const stateFile = path.join(tempUserData, 'claude-panel-state.json')
const electronBin = path.join(ROOT, 'node_modules', 'electron', 'dist',
  process.platform === 'win32' ? 'electron.exe' : 'electron')

let failures = 0
const fail = (msg) => { console.error('[autoname] FAIL:', msg); failures++ }
const pass = (msg) => console.log('[autoname] PASS ✅', msg)
const sleep = (ms) => new Promise(r => setTimeout(r, ms))

// 每阶段只种子一个会话：pickActiveSelection/restore 对空名会话的激活回退
// 会把输入打到别的会话上（实测 activeChatId 回退到 c1），单会话消除选择歧义。
// 注意：发送后 thinking=true 期间持久化 messages 恒为 []（skipStreaming），
// 不能以 messages 断言发送是否发生，以 textarea 清空 + 名字落盘为准。
function seed(chatId, chatName) {
  const chat = {
    id: chatId, name: chatName,
    sessionId: `session-${chatId}-1`,
    createdAt: Date.now(),
    messages: [],
    inputHistory: [],
    thinking: false,
    cliSessionId: null,
    filePath: '',
  }
  fs.writeFileSync(stateFile, JSON.stringify({
    projects: [{
      id: 'p1', name: 'autoname', cwd: projCwd, cwdLocked: true,
      chats: [chat],
    }],
    activeProjectId: 'p1',
    activeChatId: chatId,
    lastCwd: projCwd,
  }))
}

function boot() {
  const readyFile = path.join(tempUserData, `.e2e-ready-${Date.now()}`)
  return new Promise((resolve, reject) => {
    const proc = spawn(electronBin, ['.'], {
      cwd: ROOT,
      env: {
        ...process.env,
        MINDCRAFT_USER_DATA_DIR: tempUserData,
        MINDCRAFT_E2E_TEST: 'boot-smoke',
        MINDCRAFT_E2E_READY_FILE: readyFile,
        MINDCRAFT_E2E_NO_TRAY: '1',
        MINDCRAFT_E2E_NO_AUTO_UPDATE: '1',
        HOME: homeDir,
        USERPROFILE: homeDir,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stderr = ''
    proc.stderr.on('data', d => { stderr += d.toString() })
    const timer = setTimeout(() => {
      try { proc.kill() } catch (_) {}
      reject(new Error(`boot timeout\nstderr: ${stderr.slice(-600)}`))
    }, 90000)
    const poll = setInterval(() => {
      try {
        if (fs.existsSync(readyFile)) {
          const data = JSON.parse(fs.readFileSync(readyFile, 'utf8'))
          clearInterval(poll); clearTimeout(timer)
          setTimeout(() => resolve({ proc, readyData: data }), 1500)
        }
      } catch (_) { /* mid-write race */ }
    }, 400)
    proc.on('exit', (code) => {
      clearInterval(poll); clearTimeout(timer)
      reject(new Error(`electron exited early code=${code}\nstderr: ${stderr.slice(-600)}`))
    })
  })
}

async function waitForFn(fn, timeoutMs = 30000, label = '') {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try { if (await fn()) return true } catch (_) {}
    await sleep(400)
  }
  throw new Error(`waitFor timeout: ${label}`)
}

async function typeAndSend(win, text) {
  await win.executeJavaScript(`(() => {
    const ta = document.querySelector('.cc-textarea')
    if (!ta) throw new Error('textarea not found')
    ta.value = ${JSON.stringify(text)}
    ta.dispatchEvent(new Event('input', { bubbles: true }))
    const btn = document.querySelector('.send-btn')
    if (!btn) throw new Error('send button not found')
    btn.disabled = false
    btn.click()
    return true
  })()`)
  await sleep(2000) // 命名后 saveHistory({immediate:true}) 落盘 + 余量
}

function readChatName(chatId) {
  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
  for (const p of state.projects || []) {
    const c = (p.chats || []).find(c => c.id === chatId)
    if (c) return c.name
  }
  return null
}

async function main() {
  // ── 阶段一：已有名字的会话，首次手动输入不得覆盖 ──
  seed('c1', '编排工人')
  let { proc, readyData } = await boot()
  let win = createWebContentsProxy(readyData.driverPort, 'win')
  try {
    await win.executeJavaScript(`location.hash = '#/main/claudeCode'`)
    await waitForFn(() => win.executeJavaScript(`!!document.querySelector('.cc-textarea')`), 30000, 'claude textarea')
    await sleep(1500) // loadHistory 恢复种子
    const restored = await win.executeJavaScript(`document.body.innerText.includes('编排工人')`)
    if (!restored) throw new Error('种子会话未恢复（panel-state 格式与 applyProjects 不匹配）')
    await typeAndSend(win, '继续')
    const name1 = readChatName('c1')
    if (name1 === '编排工人') pass(`阶段一：已有名会话输入"继续"后名字不变（name=${JSON.stringify(name1)}）`)
    else fail(`阶段一：名字被覆盖为 ${JSON.stringify(name1)}（修复未生效或 dist 未含修复）`)
  } finally {
    try { proc.kill() } catch (_) {}
  }
  await sleep(1200)

  // ── 阶段二：未命名新会话，首条消息自动命名不回归 ──
  seed('c2', '')
  ;({ proc, readyData } = await boot())
  win = createWebContentsProxy(readyData.driverPort, 'win')
  try {
    await win.executeJavaScript(`location.hash = '#/main/claudeCode'`)
    await waitForFn(() => win.executeJavaScript(`!!document.querySelector('.cc-textarea')`), 30000, 'claude textarea (phase2)')
    await sleep(1500)
    await typeAndSend(win, '自动标题')
    // 恢复时空名空会话可能被替换为新建会话，按持久化的 activeChatId 找实际发送目标
    const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
    const activeName = readChatName(state.activeChatId)
    if (activeName && activeName.startsWith('自动标题')) pass(`阶段二：新会话首条消息自动命名保留（active=${state.activeChatId}, name=${JSON.stringify(activeName)}）`)
    else fail(`阶段二：新会话自动命名失效（active=${state.activeChatId}, name=${JSON.stringify(activeName)}）——闸门误伤新会话`)
  } finally {
    try { proc.kill() } catch (_) {}
  }

  for (const dir of [tempUserData, homeDir, projCwd]) {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch (_) {}
  }
  console.log(failures === 0 ? '[autoname] ALL PASS' : `[autoname] ${failures} FAILURE(S)`)
  process.exit(failures === 0 ? 0 : 1)
}

main().catch(err => {
  console.error('[autoname] ERROR:', err.message)
  process.exit(2)
})
