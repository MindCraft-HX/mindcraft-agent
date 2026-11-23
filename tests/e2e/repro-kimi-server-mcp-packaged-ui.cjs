'use strict'

// Packaged-app UI E2E for Kimi server-MCP resume compatibility.
// The MindCraft profile and Claude home are isolated. Complete official
// transcripts, settings, and the provider DB are copied; source files are never
// modified by the E2E boot hook or by provider writes.
// Usage:
//   node tests/e2e/repro-kimi-server-mcp-packaged-ui.cjs <exe> <provider-db> <cwd> <chatKey> <cliSessionId> [...]

const { spawn } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { createWebContentsProxy } = require('./e2e-hook-client.cjs')
const { capturePage } = require('./e2e-driver.cjs')

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function transcriptPath(homeDir, cwd, sessionId) {
  const projectDir = cwd.replace(/[^a-zA-Z0-9]/g, '-')
  return path.join(homeDir, '.claude', 'projects', projectDir, `${sessionId}.jsonl`)
}

function seedPanelState(userData, homeDir, cwd, chatKey, cliSessionId) {
  const filePath = transcriptPath(homeDir, cwd, cliSessionId)
  const state = {
    projects: [{
      id: 'p-kimi-e2e', name: 'kimi-resume-e2e', cwd, cwdLocked: true,
      chats: [{
        id: 'c-kimi-e2e', name: 'Kimi packaged resume E2E', sessionId: chatKey,
        createdAt: Date.now(), messages: [], inputHistory: [], thinking: false,
        cliSessionId, filePath,
      }],
    }],
    activeProjectId: 'p-kimi-e2e',
    activeChatId: 'c-kimi-e2e',
    lastCwd: cwd,
  }
  fs.writeFileSync(path.join(userData, 'claude-panel-state.json'), JSON.stringify(state))
}

function boot(exe, userData, homeDir) {
  const readyFile = path.join(userData, `.e2e-ready-${Date.now()}`)
  return new Promise((resolve, reject) => {
    const proc = spawn(exe, [], {
      cwd: path.dirname(exe),
      env: {
        ...process.env,
        MINDCRAFT_USER_DATA_DIR: userData,
        MINDCRAFT_E2E_TEST: 'kimi-server-mcp-packaged-ui',
        MINDCRAFT_E2E_READY_FILE: readyFile,
        MINDCRAFT_E2E_NO_TRAY: '1',
        MINDCRAFT_E2E_NO_AUTO_UPDATE: '1',
        HOME: homeDir,
        USERPROFILE: homeDir,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stderr = ''
    proc.stderr.on('data', chunk => { stderr += chunk.toString() })
    const timer = setTimeout(() => {
      try { proc.kill() } catch (_) {}
      reject(new Error(`Packaged app boot timeout: ${stderr.slice(-500)}`))
    }, 90000)
    const poll = setInterval(() => {
      try {
        if (!fs.existsSync(readyFile)) return
        const readyData = JSON.parse(fs.readFileSync(readyFile, 'utf8'))
        clearInterval(poll)
        clearTimeout(timer)
        setTimeout(() => resolve({ proc, readyData }), 1500)
      } catch (_) {}
    }, 400)
    proc.once('error', reject)
    proc.once('exit', code => {
      clearInterval(poll)
      clearTimeout(timer)
      reject(new Error(`Packaged app exited before readiness (${code}): ${stderr.slice(-500)}`))
    })
  })
}

function readTranscriptTail(filePath, maxBytes = 4 * 1024 * 1024) {
  if (!fs.existsSync(filePath)) return []
  const size = fs.statSync(filePath).size
  const start = Math.max(0, size - maxBytes)
  const buffer = Buffer.alloc(size - start)
  const fd = fs.openSync(filePath, 'r')
  try { fs.readSync(fd, buffer, 0, buffer.length, start) } finally { fs.closeSync(fd) }
  const lines = buffer.toString('utf8').split(/\r?\n/)
  if (start > 0) lines.shift()
  return lines.filter(Boolean).map(line => {
    try { return JSON.parse(line) } catch { return null }
  }).filter(Boolean)
}

function transcriptAssistantHasToken(filePath, token) {
  return readTranscriptTail(filePath).some(row => {
    if (row.type !== 'assistant' || row.message?.model === '<synthetic>') return false
    return JSON.stringify(row.message?.content || []).includes(token)
  })
}

function recentAssistantTexts(filePath) {
  const assistants = readTranscriptTail(filePath).filter(row => row.type === 'assistant').slice(-3)
  return assistants.map(row => ({
    model: row.message?.model || '',
    text: (Array.isArray(row.message?.content) ? row.message.content : [])
      .filter(block => block?.type === 'text').map(block => block.text || '').join('\n').slice(0, 500),
  }))
}

async function waitFor(fn, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try { if (await fn()) return } catch (_) {}
    await sleep(500)
  }
  throw new Error(`Timed out waiting for ${label}`)
}

function readLifecycle(userData) {
  const file = path.join(userData, 'logs', 'agent-run-lifecycle.log')
  if (!fs.existsSync(file)) return []
  return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map(line => {
    try { return JSON.parse(line) } catch { return null }
  }).filter(Boolean)
}

async function prepareScreenshot(win) {
  if (!win) return
  try {
    await win.executeJavaScript(`(() => {
      for (const button of document.querySelectorAll('button')) {
        if (button.textContent.trim() === '稍后') button.click()
      }
      for (const element of document.querySelectorAll('*')) {
        if (element.scrollHeight > element.clientHeight + 20) element.scrollTop = element.scrollHeight
      }
      return true
    })()`)
    await sleep(500)
  } catch (_) {}
}

async function stop(proc) {
  if (!proc || proc.killed) return
  try { proc.kill() } catch (_) {}
  await sleep(1200)
}

;(async () => {
  const [exeArg, dbArg, cwd, ...sessionArgs] = process.argv.slice(2)
  if (!exeArg || !dbArg || !cwd || sessionArgs.length < 2 || sessionArgs.length % 2 !== 0) {
    throw new Error('Usage: <exe> <provider-db> <cwd> <chatKey> <cliSessionId> [...]')
  }
  const exe = path.resolve(exeArg)
  const sourceDb = path.resolve(dbArg)
  const sessions = []
  for (let index = 0; index < sessionArgs.length; index += 2) {
    sessions.push({ chatKey: sessionArgs[index], cliSessionId: sessionArgs[index + 1] })
  }
  const reports = []
  for (let index = 0; index < sessions.length; index++) {
    const session = sessions[index]
    const token = `MCP_PACKAGED_UI_OK_${index + 1}_${Date.now()}`
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-kimi-packed-ud-'))
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-kimi-packed-home-'))
    fs.copyFileSync(sourceDb, path.join(userData, 'mindcraft.db'))
    const sourceSettings = path.join(os.homedir(), '.claude', 'settings.json')
    fs.mkdirSync(path.join(homeDir, '.claude'), { recursive: true })
    fs.copyFileSync(sourceSettings, path.join(homeDir, '.claude', 'settings.json'))
    const sourceTranscript = transcriptPath(os.homedir(), cwd, session.cliSessionId)
    const copiedTranscript = transcriptPath(homeDir, cwd, session.cliSessionId)
    fs.mkdirSync(path.dirname(copiedTranscript), { recursive: true })
    fs.copyFileSync(sourceTranscript, copiedTranscript)
    seedPanelState(userData, homeDir, cwd, session.chatKey, session.cliSessionId)
    let proc
    let win
    let error = ''
    let proxyEnabled = false
    try {
      const booted = await boot(exe, userData, homeDir)
      proc = booted.proc
      win = createWebContentsProxy(booted.readyData.driverPort, 'win')
      await win.executeJavaScript(`location.hash = '#/main/claudeCode'`)
      await waitFor(() => win.executeJavaScript(`!!document.querySelector('.cc-textarea')`), 30000, 'Claude textarea')
      await sleep(1500)
      await win.executeJavaScript(`(() => {
        const textarea = document.querySelector('.cc-textarea')
        textarea.value = ${JSON.stringify(`这是打包版完整旧会话验证。不要调用工具，不要修改文件，只回复 ${token}。`)}
        textarea.dispatchEvent(new Event('input', { bubbles: true }))
        const button = document.querySelector('.send-btn')
        button.disabled = false
        button.click()
        return true
      })()`)
      await waitFor(() => transcriptAssistantHasToken(copiedTranscript, token), 180000, 'packaged assistant response')
      await waitFor(() => readLifecycle(userData).some(event =>
        event.event === 'claude:server-mcp-history-proxy' && event.enabled === true
      ), 10000, 'proxy lifecycle event')
      proxyEnabled = true
      await prepareScreenshot(win)
      await capturePage(win, path.join(__dirname, '../../test-results', `kimi-packed-${session.cliSessionId}-pass.png`))
      reports.push({ ...session, ok: true, proxyEnabled, expectedReply: true })
      console.log(JSON.stringify({ event: 'packaged-ui-pass', ...session, proxyEnabled, expectedReply: true }))
    } catch (caught) {
      error = String(caught?.message || caught).slice(0, 500)
      const events = readLifecycle(userData).filter(event =>
        event.chatKey === session.chatKey || event.event === 'claude:server-mcp-history-proxy'
      ).slice(-20).map(event => ({
        event: event.event, runId: event.runId, enabled: event.enabled,
        reason: event.reason, resultReceived: event.resultReceived,
      }))
      const recentAssistants = recentAssistantTexts(copiedTranscript)
      proxyEnabled ||= events.some(event => event.event === 'claude:server-mcp-history-proxy' && event.enabled === true)
      if (win) {
        try { await capturePage(win, path.join(__dirname, '../../test-results', `kimi-packed-${session.cliSessionId}-fail.png`)) } catch (_) {}
      }
      reports.push({ ...session, ok: false, proxyEnabled, error, events, recentAssistants })
      console.log(JSON.stringify({ event: 'packaged-ui-fail', ...session, error, events, recentAssistants }))
    } finally {
      await stop(proc)
      for (const dir of [userData, homeDir]) {
        try { fs.rmSync(dir, { recursive: true, force: true }) } catch (_) {}
      }
    }
  }
  console.log(JSON.stringify({ event: 'summary', reports }))
  if (reports.some(report => !report.ok)) process.exitCode = 1
})().catch(error => {
  console.error(JSON.stringify({ event: 'fatal', message: String(error?.message || error).slice(0, 500) }))
  process.exitCode = 1
})
