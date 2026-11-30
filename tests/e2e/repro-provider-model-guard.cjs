'use strict'

// E2E（beta.51）：
//   问题 1：会话控制台空态展开后每 3s "跳一下"（空态节点随轮询卸载/重挂）。
//   问题 2：切 provider 后其他会话仍记着旧 provider 的模型 → 激活后发送 / 被编排派发
//          时"模型不能调用"。
//
// MindCraft userData 与 Claude home 全程隔离：provider DB、settings.json、官方转录都只
// 复制进临时目录，E2E 结束即删除；源文件从不被改写。代理的 cwd 是真实项目目录，提示词
// 要求"不要调用工具，不要修改文件"。
//
// Usage:
//   node tests/e2e/repro-provider-model-guard.cjs <exe> <provider-db> <cwd> <fixed|broken>
//     --stale <chatKey>=<cliSessionId>        过期会话（会话库里记着旧 provider 模型的会话）
//     [--repo <repoRoot>]                     exe 为 electron.exe 时必填（非打包：electron.exe <repo>）
//     [--stale-model <model>]                 该会话记录的旧模型名（默认 k3.1-pro）
//     [--stale-tier <tier>]                   该会话记录的旧档位（默认不记）。给一个与当前 provider
//                                             默认档不同的档位（模型也取该档的），即可区分
//                                             "默认档"规则（现规则）与"同档位"规则（已否决）
//     [--origin-cwd <dir>]                    预热派发登记归属的"发起项目"（默认 cwd 的上级目录）
//     [--flows ui,orchestrate,ui-ipc]         默认 ui,orchestrate
//     [--transcript <jsonl>]                  覆盖源转录路径
//
// 流程（每个流程一次独立隔离启动；过期会话一律以"非激活"启动，草稿为激活会话）：
//   ui          （可选）先经 IPC 把带档位的过期记录写进隔离实例的会话库 → 点击侧栏切到
//               过期会话（与用户点击一致）→ 激活对齐状态 → UI 输入框发送
//   orchestrate （可选）同上写入过期记录 → orchestratorPanelSend 派发（主进程权威校验）
//               问题 1 的"空且展开"也在这里采样：会话监控 tab 只在编排登记表非空时出现
//               （主进程内存态，启动为空），所以先做一次预热派发（新会话，发起项目记为
//               --origin-cwd 即另一个目录）→ 登记表非空、本项目视图 tab 可见但 0 行。
//               等预热本轮结束再采样（对应"任务完成 → 落到会话监控 tab 且保持展开"）。
//   ui-ipc      以 UI 同款 IPC payload（显式带过期 model / 档位）直接调用 claudeAgentQuery
//
// expect=fixed  ：空面板 0 次卸载、高度不变；发送实际使用的模型 = 当前 provider 默认档模型；
//                 会话记录的档位被替换为默认档；全程不出现系统提示；收到回复
// expect=broken ：空面板每 3s 卸载一次；发送实际使用过期模型；API 报"模型不存在"、收不到回复

const { spawn, spawnSync } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { createWebContentsProxy } = require('./e2e-hook-client.cjs')
const { capturePage } = require('./e2e-driver.cjs')

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const SECRET_RE = /(sk-[A-Za-z0-9_-]{4,})|api[_-]?key|authorization|bearer|access[_-]?token/ig
const FLOWS = ['ui', 'orchestrate', 'ui-ipc']

function scrub(value, max = 400) {
  if (typeof value !== 'string') return value
  return value.replace(SECRET_RE, '[redacted]').slice(0, max)
}

function transcriptPath(homeDir, cwd, sessionId) {
  const projectDir = cwd.replace(/[^a-zA-Z0-9]/g, '-')
  return path.join(homeDir, '.claude', 'projects', projectDir, `${sessionId}.jsonl`)
}

// 对齐必须静默：这些文案只用来断言"不出现"（旧版的系统提示气泡，已去掉）
const NOTICE_NEEDLES = ['当前 API 不提供', 'is not available on the current API']
const LIVE_EVENTS = /^claude:(run-start|model-remapped|run-end|stderr-tail|orchestrate-.*)$/
const normalizeKey = value => String(value).replace(/[\\/]+$/, '').toLowerCase()
const STALE_CHAT_ID = 'c-guard-stale'

function log(record) {
  console.log(JSON.stringify(record))
}

function staleChat({ id, chatKey, cliSessionId, filePath, fileSize, model, modelTier }) {
  return {
    id, name: 'Model guard E2E', sessionId: chatKey,
    createdAt: Date.now(), updatedAt: Date.now(),
    messages: [], inputHistory: [], thinking: false,
    cliSessionId, filePath, fileSize,
    model, effort: 'medium', modelTier: modelTier || null, runMode: 'edit_automatically',
  }
}

function seedPanelState(userData, cwd, chats, activeChatId) {
  const state = {
    projects: [{
      id: 'p-model-guard-e2e', name: 'model-guard-e2e', cwd, cwdLocked: true, chats,
    }],
    activeProjectId: 'p-model-guard-e2e',
    activeChatId,
    lastCwd: cwd,
  }
  fs.writeFileSync(path.join(userData, 'claude-panel-state.json'), JSON.stringify(state))
}

function boot(exe, userData, homeDir, repo) {
  const readyFile = path.join(userData, `.e2e-ready-${Date.now()}`)
  const unpacked = /^(electron|electron\.exe)$/i.test(path.basename(exe))
  if (unpacked && !repo) throw new Error('--repo <repoRoot> is required when exe is electron.exe')
  // E2E 窗口通常被用户的其它窗口完全遮住：Chromium 的原生遮挡检测会把页面判为
  // hidden（document.hidden=true），应用的轮询与 rAF 都会停转（会话监控 tab 的 5s
  // 探测直接 return）。关掉遮挡检测 → 被遮住也算可见，不必把窗口顶到用户面前。
  const OCCLUSION_SWITCH = '--disable-features=CalculateNativeWinOcclusion'
  return new Promise((resolve, reject) => {
    const proc = spawn(exe, unpacked ? [repo, OCCLUSION_SWITCH] : [OCCLUSION_SWITCH], {
      cwd: unpacked ? repo : path.dirname(exe),
      env: {
        ...process.env,
        MINDCRAFT_USER_DATA_DIR: userData,
        MINDCRAFT_E2E_TEST: 'provider-model-guard',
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
      reject(new Error(`App boot timeout: ${scrub(stderr.slice(-400))}`))
    }, 120000)
    const poll = setInterval(() => {
      try {
        if (!fs.existsSync(readyFile)) return
        const readyData = JSON.parse(fs.readFileSync(readyFile, 'utf8'))
        clearInterval(poll)
        clearTimeout(timer)
        setTimeout(() => resolve({ proc, readyData }), 1500)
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

function textOf(row) {
  return (Array.isArray(row.message?.content) ? row.message.content : [])
    .filter(block => block?.type === 'text').map(block => block.text || '').join('\n')
}

function transcriptAssistantHasToken(filePath, token) {
  return readTranscriptTail(filePath).some(row =>
    row.type === 'assistant' && row.message?.model !== '<synthetic>' && textOf(row).includes(token))
}

// 只汇总 E2E 开始之后新写入的行（不输出 E2E 之前的历史内容）
function summarizeNewTranscriptRows(filePath, sinceIso, token) {
  const rows = readTranscriptTail(filePath).filter(row => String(row.timestamp || '') >= sinceIso)
  const summary = { newRows: rows.length, byType: {}, assistant: [] }
  for (const row of rows) {
    summary.byType[row.type] = (summary.byType[row.type] || 0) + 1
    if (row.type === 'assistant') {
      const text = textOf(row)
      summary.assistant.push({
        model: row.message?.model || '',
        isApiErrorMessage: row.isApiErrorMessage === true,
        hasToken: text.includes(token),
        textHead: row.isApiErrorMessage === true ? scrub(text, 300) : scrub(text, 120),
      })
    }
  }
  // 同一次回复可能拆成多行（多 content block / 流式分片）：只保留汇总 + 去重后的模型名
  const models = [...new Set(summary.assistant.map(row => row.model))]
  const apiErrors = summary.assistant.filter(row => row.isApiErrorMessage)
  return {
    newRows: summary.newRows,
    byType: summary.byType,
    assistantRows: summary.assistant.length,
    assistantModels: models,
    anyAssistantHasToken: summary.assistant.some(row => row.hasToken),
    apiErrors: apiErrors.slice(0, 2).map(row => ({ model: row.model, textHead: row.textHead })),
  }
}

function readLifecycle(userData) {
  const file = path.join(userData, 'logs', 'agent-run-lifecycle.log')
  if (!fs.existsSync(file)) return []
  return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map(line => {
    try { return JSON.parse(line) } catch { return null }
  }).filter(Boolean)
}

function lifecycleFor(userData, chatKey) {
  return readLifecycle(userData)
    .filter(event => (event.chatKey === chatKey || event.targetChatKey === chatKey) && LIVE_EVENTS.test(event.event))
    .map(event => ({
      event: event.event,
      model: event.model,
      resume: event.resume,
      from: event.from,
      to: event.to,
      source: event.source,
      tier: event.tier,
      reason: event.reason,
      exitCode: event.exitCode,
      resultReceived: event.resultReceived,
      sawAnySdkResult: event.sawAnySdkResult,
      durationMs: event.durationMs,
      remaining: event.remaining,
      tail: event.tail ? scrub(String(event.tail), 300) : undefined,
    }))
}

// beta.51 任务结束提示取证：渲染端上报的两类事实（提示音闸门 / 播放；完成提醒判定）。
// 这些行不含敏感字段（白名单：会话键、状态、布尔与毫秒数），原样进报告。
function notifyDiagFor(userData, chatKey) {
  return readLifecycle(userData)
    .filter(event => (event.event === 'ui:notify-sound' || event.event === 'ui:task-done') && event.chatKey === chatKey)
    .map(event => ({
      event: event.event,
      panel: event.panel,
      kind: event.kind,
      gate: event.gate,
      ctxBefore: event.ctxBefore,
      resumed: event.resumed,
      resumeMs: event.resumeMs,
      resumeStuck: event.resumeStuck,
      ctxAfter: event.ctxAfter,
      err: event.err,
      tones: event.tones,
      hasOut: event.hasOut,
      ageMs: event.ageMs,
      vis: event.vis,
      focus: event.focus,
      hasTab: event.hasTab,
      hasOwner: event.hasOwner,
      ownerActive: event.ownerActive,
      panelActive: event.panelActive,
      notified: event.notified,
    }))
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

async function evalInPage(win, code) {
  return win.executeJavaScript(code)
}

/** 展开顶部信息坞（已展开则不点），返回 'already' | 'clicked' | 'no-header' */
async function expandDock(win) {
  return evalInPage(win, `(() => {
    if (document.querySelector('.top-dock__body')) return 'already'
    const header = document.querySelector('.top-dock__header')
    if (!header) return 'no-header'
    header.click()
    return 'clicked'
  })()`)
}

/** 页内采样：空态节点被卸载/重挂次数（MutationObserver）+ 信息坞高度（50ms）。 */
async function sampleEmptyPanel(win, { durationMs = 9500, intervalMs = 50 } = {}) {
  return evalInPage(win, `new Promise(resolve => {
    const mark = '__e2eEmptyMark'
    const stats = { removed: 0, added: 0, rebirths: 0, nulls: 0, samples: 0, dockHeights: [], bodyHeights: [], visibility: {} }
    const recordVisibility = () => {
      const key = document.visibilityState
      stats.visibility[key] = (stats.visibility[key] || 0) + 1
    }
    const panel = document.querySelector('.orch-panel')
    const observer = panel ? new MutationObserver(records => {
      for (const record of records) {
        for (const node of record.removedNodes) {
          if (node.nodeType === 1 && node.classList.contains('orch-panel__empty')) stats.removed++
        }
        for (const node of record.addedNodes) {
          if (node.nodeType === 1 && node.classList.contains('orch-panel__empty')) stats.added++
        }
      }
    }) : null
    if (observer) observer.observe(panel, { childList: true })
    let seen = false
    const timer = setInterval(() => {
      const empty = document.querySelector('.orch-panel__empty')
      if (!empty) stats.nulls++
      else if (empty[mark] !== 1) {
        if (seen) stats.rebirths++
        empty[mark] = 1
        seen = true
      }
      const dock = document.querySelector('.top-dock')
      const body = document.querySelector('.top-dock__body')
      stats.dockHeights.push(dock ? Math.round(dock.getBoundingClientRect().height * 10) / 10 : -1)
      stats.bodyHeights.push(body ? Math.round(body.getBoundingClientRect().height * 10) / 10 : -1)
      stats.samples++
      recordVisibility()
    }, ${intervalMs})
    setTimeout(() => {
      clearInterval(timer)
      if (observer) observer.disconnect()
      stats.distinctDockHeights = [...new Set(stats.dockHeights)]
      stats.distinctBodyHeights = [...new Set(stats.bodyHeights)]
      delete stats.dockHeights
      delete stats.bodyHeights
      stats.observerAttached = Boolean(observer)
      resolve(stats)
    }, ${durationMs})
  })`)
}

async function readUiState(win, { cwd, cliSessionId }) {
  return evalInPage(win, `(async () => {
    const api = window.electronAPI
    const out = {}
    const attempt = async (key, fn) => { try { out[key] = await fn() } catch (e) { out[key + 'Error'] = String((e && e.message) || e) } }
    await attempt('meta', () => api.claudeReadSessionMeta({ cwd: ${JSON.stringify(cwd)}, cliSessionId: ${JSON.stringify(cliSessionId)} }))
    await attempt('tierModels', () => api.claudeGetTierModels())
    await attempt('selectedTier', () => api.claudeGetSelectedTier())
    await attempt('primaryModel', () => api.claudeGetModel())
    await attempt('appVersion', () => api.getAppVersion ? api.getAppVersion() : null)
    const messages = document.querySelector('.cc-messages')
    const text = messages ? messages.innerText : ''
    out.notice = ${JSON.stringify(NOTICE_NEEDLES)}.some(needle => text.includes(needle))
    out.statusBar = ((document.querySelector('.status-bar-metrics') || {}).innerText || '').replace(/\\s+/g, ' ').slice(0, 200)
    out.emptyPanelText = ((document.querySelector('.orch-panel__empty') || {}).innerText || '').slice(0, 80)
    out.orchCards = document.querySelectorAll('.orch-card').length
    out.dockHeader = ((document.querySelector('.top-dock__header') || {}).innerText || '').replace(/\\s+/g, ' ').slice(0, 80)
    out.visibility = document.visibilityState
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

/** 与渲染端 persistClaudeTabMeta 同款 IPC：改写过期会话在会话库里记录的模型 / 档位（只在隔离实例内）。 */
async function writeSessionMeta(win, { cwd, cliSessionId, filePath, chatKey, model, modelTier }) {
  return evalInPage(win, `(async () => {
    try {
      const res = await window.electronAPI.claudeWriteSessionMeta({
        cwd: ${JSON.stringify(cwd)},
        cliSessionId: ${JSON.stringify(cliSessionId)},
        filePath: ${JSON.stringify(filePath)},
        chatKey: ${JSON.stringify(chatKey)},
        data: { model: ${JSON.stringify(model)}, effort: 'medium', modelTier: ${JSON.stringify(modelTier)} },
      })
      return { ok: Boolean(res && res.ok), isError: Boolean(res && res.isError) }
    } catch (e) { return { ok: false, threw: String((e && e.message) || e).slice(0, 200) } }
  })()`)
}

/** 侧栏点击切到指定会话（与用户点击一致：switchTab → switchChat → 激活对齐）。 */
async function clickSidebarSession(win, chatId) {
  return evalInPage(win, `(async () => {
    const sidebar = document.querySelector('.cc-sidebar')
    if (!sidebar) return 'no-sidebar'
    if (sidebar.classList.contains('collapsed')) {
      const toggle = sidebar.querySelector('.sidebar-toggle')
      if (!toggle) return 'no-toggle'
      toggle.click()
      await new Promise(resolve => setTimeout(resolve, 400))
    }
    const item = sidebar.querySelector('.sidebar-item[data-kb-sid=' + ${JSON.stringify(chatId)} + ']')
    if (!item) return 'no-item'
    item.click()
    return 'clicked'
  })()`)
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

/**
 * 只结束本次 spawn 出来的应用进程树（按 PID 精确匹配，不做任何按进程名的批量结束），
 * 然后删除隔离目录（含 provider DB 副本，必须删干净）。
 */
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

/** 等本轮结束（转录出现 token 或 run-end），结束后再给转录落盘 4s。 */
async function waitRunEnd(userData, transcript, chatKey, token, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  let endedBy = 'timeout'
  while (Date.now() < deadline) {
    if (transcriptAssistantHasToken(transcript, token)) { endedBy = 'token'; break }
    if (readLifecycle(userData).some(event => event.chatKey === chatKey && event.event === 'claude:run-end')) { endedBy = 'run-end'; break }
    await sleep(1000)
  }
  if (endedBy === 'run-end') {
    const flushDeadline = Date.now() + 4000
    while (Date.now() < flushDeadline && !transcriptAssistantHasToken(transcript, token)) await sleep(500)
  }
  return endedBy
}

/** 会话控制台面板派发（与渲染端面板"派发"按钮同款 IPC）。originCwd=发起项目（登记归属）。 */
async function panelSend(win, { cwd, originCwd = cwd, session, prompt }) {
  return evalInPage(win, `(async () => {
    try {
      const res = await window.electronAPI.orchestratorPanelSend({
        cwd: ${JSON.stringify(cwd)},
        originCwd: ${JSON.stringify(originCwd)},
        session: ${JSON.stringify(session)},
        prompt: ${JSON.stringify(prompt)},
        provider: 'claude',
        runMode: 'edit_automatically',
      })
      const text = String((res && res.content && res.content[0] && res.content[0].text) || '')
      let parsed = null
      try { parsed = JSON.parse(text) } catch (_) {}
      return {
        isError: Boolean(res && res.isError),
        sent: Boolean(parsed && parsed.sent),
        created: Boolean(parsed && parsed.created),
        autoCreated: Boolean(parsed && parsed.autoCreated),
        textHead: text.slice(0, 200),
      }
    } catch (e) { return { isError: true, threw: String((e && e.message) || e).slice(0, 200) } }
  })()`)
}

/** 生命周期日志里 run-end 事件总数（判断"又有本轮结束"）。 */
function countRunEnds(userData) {
  return readLifecycle(userData).filter(event => event.event === 'claude:run-end').length
}

/** 隔离 Claude home 下该项目目录里，是否有助手回复包含 token（新会话的转录文件名未知，按目录扫描）。 */
function projectDirAssistantHasToken(homeDir, cwd, token) {
  const dir = path.join(homeDir, '.claude', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'))
  if (!fs.existsSync(dir)) return false
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.jsonl')) continue
    if (transcriptAssistantHasToken(path.join(dir, name), token)) return true
  }
  return false
}

async function sampleEmptyPanelAfterRegistryFilled(win, report) {
  // 会话监控 tab 只在编排登记表非空时出现（视图级 5s 探测）
  await waitFor(() => evalInPage(win, `!!document.querySelector('.top-dock__header')`), 15000, 'dock header (sessions tab)')
  // 多 tab（任务进度 + 会话监控）时切到会话监控（dockTabs 里它永远排最后）
  report.tabSwitch = await evalInPage(win, `(() => {
    const tabs = document.querySelectorAll('.top-dock__tabs .top-dock__tab')
    if (tabs.length < 2) return 'single'
    tabs[tabs.length - 1].click()
    return 'switched'
  })()`)
  await sleep(600)
  report.expand = await expandDock(win)
  await waitFor(() => evalInPage(win, `!!document.querySelector('.orch-panel__empty')`), 15000, 'empty panel')
  report.panel = await sampleEmptyPanel(win)
}

async function runFlow(flow, context) {
  const { exe, repo, sourceDb, sourceSettings, sourceTranscript, cwd, originCwd, expect, stale, staleModel, staleTier, resultsDir } = context
  const token = `MODEL_GUARD_${flow.toUpperCase().replace(/-/g, '_')}_${expect.toUpperCase()}_${Date.now().toString(36)}`
  const prompt = `这是模型切换后的旧会话验证。不要调用工具，不要修改文件，只回复 ${token}。`
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-model-guard-ud-'))
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-model-guard-home-'))
  const dirs = [userData, homeDir]
  const report = { event: 'flow', flow, expect, token }
  let proc
  let win
  try {
    fs.copyFileSync(sourceDb, path.join(userData, 'mindcraft.db'))
    fs.mkdirSync(path.join(homeDir, '.claude'), { recursive: true })
    fs.copyFileSync(sourceSettings, path.join(homeDir, '.claude', 'settings.json'))
    const copiedTranscript = transcriptPath(homeDir, cwd, stale.cliSessionId)
    fs.mkdirSync(path.dirname(copiedTranscript), { recursive: true })
    fs.copyFileSync(sourceTranscript, copiedTranscript)
    const fileSize = fs.statSync(copiedTranscript).size

    const staleChatSpec = staleChat({
      id: STALE_CHAT_ID, chatKey: stale.chatKey, cliSessionId: stale.cliSessionId,
      filePath: copiedTranscript, fileSize, model: staleModel, modelTier: staleTier,
    })
    // 过期会话一律以"非激活"启动（草稿为激活会话）：orchestrate / ui-ipc 下渲染端激活
    // 对齐不会在发送前改写它的会话记录，走的是主进程权威校验（与"指挥未打开的子会话"
    // 一致）；ui 下稍后经侧栏点击激活，带档位的过期记录可在此之前先写入会话库。
    const draft = {
      id: 'c-guard-draft', name: '新对话', sessionId: `session-e2e-draft-${Date.now()}`,
      createdAt: Date.now(), messages: [], inputHistory: [], thinking: false, runMode: 'edit_automatically',
    }
    seedPanelState(userData, cwd, [draft, staleChatSpec], draft.id)

    const booted = await boot(exe, userData, homeDir, repo)
    proc = booted.proc
    win = createWebContentsProxy(booted.readyData.driverPort, 'win')
    await evalInPage(win, `location.hash = '#/main/claudeCode'`)
    await waitFor(() => evalInPage(win, `!!document.querySelector('.cc-textarea')`), 30000, 'Claude textarea')
    try { await evalInPage(win, `window.focus(); true`) } catch (_) {}
    await sleep(1500)

    // —— 可选：把过期会话在会话库里记录的模型 / 档位写成指定值（隔离实例的 DB 副本）——
    if (staleTier) {
      report.metaWrite = await writeSessionMeta(win, {
        cwd, cliSessionId: stale.cliSessionId, filePath: copiedTranscript, chatKey: stale.chatKey,
        model: staleModel, modelTier: staleTier,
      })
    }

    // —— 问题 2：发送前状态 ——
    let before = await readUiState(win, { cwd, cliSessionId: stale.cliSessionId })
    // 预期结果 = 当前 provider 默认档的模型（与切 provider 时写给当前会话 / 草稿的默认值同源）
    const targetTier = String(before.selectedTier || '').trim()
    const targetModel = String((before.tierModels || {})[targetTier] || before.primaryModel || '').trim()
    report.registrySeeded = { model: before.meta?.model, modelTier: before.meta?.modelTier }
    if (flow === 'ui') {
      // 用户点击侧栏切到过期会话（列表可能还在加载：等到点击生效）
      await waitFor(async () => {
        report.activate = await clickSidebarSession(win, STALE_CHAT_ID)
        return report.activate === 'clicked'
          && await evalInPage(win, `!!document.querySelector('.cc-sidebar .sidebar-item.active[data-kb-sid=' + ${JSON.stringify(STALE_CHAT_ID)} + ']')`)
      }, 30000, 'sidebar activation of the stale session')
      if (expect === 'fixed') {
        // 激活对齐是异步的：等会话库记录就位
        await waitFor(async () => {
          before = await readUiState(win, { cwd, cliSessionId: stale.cliSessionId })
          return before.meta?.model && before.meta.model !== staleModel
        }, 20000, 'activation alignment').catch(() => {})
      }
      await sleep(1500)
    }
    before = await readUiState(win, { cwd, cliSessionId: stale.cliSessionId })
    report.before = {
      meta: before.meta,
      metaError: before.metaError,
      tierModels: before.tierModels,
      selectedTier: before.selectedTier,
      primaryModel: before.primaryModel,
      appVersion: before.appVersion,
      notice: before.notice,
      statusBar: before.statusBar,
      visibility: before.visibility,
      dockHeader: before.dockHeader,
    }
    report.targetTier = targetTier
    report.targetModel = targetModel
    report.screenshotBefore = await screenshot(win, path.join(resultsDir, `model-guard-${expect}-${flow}-before.png`))

    // —— 发送 ——
    let startedAtIso = new Date().toISOString()
    if (flow === 'ui') {
      report.send = await sendFromInput(win, prompt)
    } else if (flow === 'orchestrate') {
      // —— 问题 1 的前置：会话监控 tab 只在编排登记表非空时出现（主进程内存态，
      // 启动为空）。先做一次与缺陷无关、必成功的"预热"派发（新会话；发起项目记为
      // 另一个目录 --origin-cwd）→ 登记表非空 → 本项目视图 tab 可见；面板快照按
      // 发起项目过滤 → 本视图 0 行 = "空且展开"。等预热本轮结束再采样，对应真实路径
      // "任务完成 → 任务 tab 消失 → 信息坞落到会话监控 tab 且保持展开"。
      const warmToken = `WARM_GUARD_${expect.toUpperCase()}_${Date.now().toString(36)}`
      const runEndCountBefore = countRunEnds(userData)
      report.warmup = await panelSend(win, {
        cwd, originCwd, session: `e2e-warmup-${Date.now().toString(36)}`,
        prompt: `这是编排链路的预热验证。不要调用工具，不要修改文件，只回复 ${warmToken}。`,
      })
      if (!report.warmup.isError) {
        report.warmup.endedBy = await waitFor(
          () => (projectDirAssistantHasToken(homeDir, cwd, warmToken) ? 'token' : null),
          150000, 'warm-up reply').catch(() => 'timeout')
        report.warmup.replied = report.warmup.endedBy === 'token'
        // 预热会话是自动新建的（chatKey 未知）：按"新增的 run-end 事件"等本轮收尾
        await waitFor(() => countRunEnds(userData) > runEndCountBefore, 20000, 'warm-up run-end').catch(() => {})
        await sleep(1500)
        try {
          await sampleEmptyPanelAfterRegistryFilled(win, report)
        } catch (error) {
          report.panelError = scrub(String(error?.message || error), 300)
        }
      }
      startedAtIso = new Date().toISOString()
      report.send = await panelSend(win, { cwd, session: stale.chatKey, prompt })
    } else {
      report.send = await evalInPage(win, `(() => {
        window.__e2eIpcResult = null
        window.electronAPI.claudeAgentQuery({
          prompt: ${JSON.stringify(prompt)},
          images: [],
          cwd: ${JSON.stringify(cwd)},
          sessionId: ${JSON.stringify(stale.chatKey)},
          sessionName: 'Model guard E2E',
          model: ${JSON.stringify(staleModel)},
          modelTier: ${JSON.stringify(staleTier)},
          effort: 'medium',
          runMode: 'edit_automatically',
        }).then(
          value => { window.__e2eIpcResult = { resolved: true, value: typeof value === 'object' ? 'object' : String(value) } },
          error => { window.__e2eIpcResult = { resolved: false, error: String((error && error.message) || error).slice(0, 200) } }
        )
        return 'invoked'
      })()`)
    }

    report.endedBy = await waitRunEnd(userData, copiedTranscript, stale.chatKey, token, expect === 'fixed' ? 200000 : 150000)
    await sleep(1500)

    const lifecycle = lifecycleFor(userData, stale.chatKey)
    const runStart = lifecycle.filter(event => event.event === 'claude:run-start').pop() || null
    const runEnd = lifecycle.filter(event => event.event === 'claude:run-end').pop() || null
    const remaps = lifecycle.filter(event => event.event === 'claude:model-remapped')
    const after = await readUiState(win, { cwd, cliSessionId: stale.cliSessionId })
    const transcriptSummary = summarizeNewTranscriptRows(copiedTranscript, startedAtIso, token)
    const ipcResult = flow === 'ui-ipc' ? await evalInPage(win, `window.__e2eIpcResult || null`).catch(() => null) : undefined
    report.screenshotAfter = await screenshot(win, path.join(resultsDir, `model-guard-${expect}-${flow}-after.png`))

    report.run = {
      runStart: runStart ? { model: runStart.model, resumed: Boolean(runStart.resume) } : null,
      remaps: remaps.map(event => ({ from: event.from, to: event.to, source: event.source, tier: event.tier })),
      runEnd: runEnd ? { reason: runEnd.reason, exitCode: runEnd.exitCode, resultReceived: runEnd.resultReceived, sawAnySdkResult: runEnd.sawAnySdkResult, durationMs: runEnd.durationMs } : null,
      lifecycleEvents: lifecycle.map(event => event.event),
      stderrTail: (lifecycle.find(event => event.event === 'claude:stderr-tail') || {}).tail || '',
      transcript: transcriptSummary,
      metaAfter: after.meta,
      noticeAfter: after.notice,
      statusBarAfter: after.statusBar,
      orchCardsAfter: after.orchCards,
      ipcResult,
      notifyDiag: notifyDiagFor(userData, stale.chatKey),
    }

    // —— 判定 ——
    const checks = {}
    // 页面被系统判为 hidden 时轮询 / rAF 停转（见 boot 的遮挡检测开关）：一律不算有效样本
    checks.windowVisible = before.visibility === 'visible'
    if (flow === 'orchestrate') checks.panelSampled = Boolean(report.panel)
    if (report.panel) {
      const panel = report.panel
      const valid = panel.observerAttached && !panel.visibility.hidden && panel.samples >= 150
      checks.panelSamplingValid = valid
      if (expect === 'fixed') {
        checks.panelNoFlicker = valid && panel.nulls === 0 && panel.removed === 0 && panel.added === 0 && panel.rebirths === 0
          && panel.distinctDockHeights.length === 1 && panel.distinctBodyHeights.length === 1
      } else {
        checks.panelFlickerReproduced = valid && panel.removed >= 2 && panel.rebirths >= 2
      }
    }
    checks.expectedModelResolved = Boolean(targetModel)
    // "记录的档位 ≠ 默认档，且两档模型不同"时，结果才能区分"默认档"与"同档位"两条规则
    const recordedTierModel = staleTier ? String((before.tierModels || {})[staleTier] || '').trim() : ''
    const discriminating = Boolean(staleTier) && staleTier !== targetTier
      && Boolean(recordedTierModel) && recordedTierModel !== targetModel
    const runEnded = Boolean(runEnd)
    if (expect === 'fixed') {
      if (flow === 'ui') {
        checks.alignedOnActivation = before.meta?.model === targetModel && before.meta?.modelTier === targetTier
          && String(before.statusBar).includes(targetModel) && !String(before.statusBar).includes(staleModel)
        // 对齐静默：激活后不出现系统提示
        checks.silentOnActivation = before.notice === false
        if (discriminating) {
          checks.recordedTierReplaced = report.registrySeeded?.modelTier === staleTier && before.meta?.modelTier === targetTier
        }
      }
      if (flow === 'orchestrate') {
        checks.staleBeforeDispatch = before.meta?.model === staleModel && (!staleTier || before.meta?.modelTier === staleTier)
        checks.warmupSucceeded = report.warmup?.isError === false && report.warmup?.replied === true
        checks.dispatchAccepted = report.send && report.send.isError === false && report.send.sent === true
        checks.mainGuardRemapped = remaps.length === 1 && remaps[0].from === staleModel
          && remaps[0].to === targetModel && remaps[0].source === 'session' && remaps[0].tier === targetTier
      }
      if (flow === 'ui-ipc') {
        checks.mainGuardRemapped = remaps.length === 1 && remaps[0].from === staleModel
          && remaps[0].to === targetModel && remaps[0].source === 'ui' && remaps[0].tier === targetTier
      }
      checks.silentAlignment = after.notice === false
      checks.runUsedTargetModel = Boolean(runStart) && runStart.model === targetModel
      checks.replyReceived = transcriptSummary.anyAssistantHasToken === true && runEnded && runEnd.resultReceived === true
      // beta.51 提示取证：一次任务结束必须留下"提示音闸门放行 / 播放事实"与"完成提醒判定"两类事实
      const diag = report.run.notifyDiag
      checks.notifyDiagLogged = diag.some(e => e.event === 'ui:notify-sound' && e.gate === 'ok' && e.kind === 'completed')
        && diag.some(e => e.event === 'ui:task-done' && e.hasTab === true)
    } else {
      if (flow === 'ui') {
        checks.notAlignedOnActivation = before.meta?.model === staleModel
          && String(before.statusBar).includes(staleModel)
      }
      if (flow === 'orchestrate') {
        checks.staleBeforeDispatch = before.meta?.model === staleModel
        // 缺陷表现：目标会话带着过期模型启动 → API 报"模型不存在"。启动窗口内退出时
        // 派发直接报错；窗口外退出时派发"成功"但本轮是 API 错误——两种都算命中
        checks.staleDispatchRejected = (report.send && report.send.isError === true)
          || transcriptSummary.apiErrors.length > 0
      }
      checks.noRemapEvent = remaps.length === 0
      checks.runUsedStaleModel = Boolean(runStart) && runStart.model === staleModel
      checks.runEnded = runEnded
      checks.noReply = transcriptSummary.anyAssistantHasToken === false
    }
    report.checks = checks
    report.ok = Object.keys(checks).length > 0 && Object.values(checks).every(Boolean)
  } catch (error) {
    report.ok = false
    report.error = scrub(String(error?.message || error), 500)
    if (win) report.screenshotError = await screenshot(win, path.join(resultsDir, `model-guard-${expect}-${flow}-error.png`))
    try { report.lifecycleOnError = lifecycleFor(userData, stale.chatKey) } catch (_) {}
  } finally {
    report.leftoverDirs = await cleanup(proc, dirs)
  }
  return report
}

;(async () => {
  const argv = process.argv.slice(2)
  const positional = []
  const options = { staleModel: 'k3.1-pro', staleTier: '', flows: 'ui,orchestrate' }
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === '--repo') options.repo = argv[++index]
    else if (arg === '--stale') options.stale = argv[++index]
    else if (arg === '--stale-model') options.staleModel = argv[++index]
    else if (arg === '--stale-tier') options.staleTier = argv[++index]
    else if (arg === '--origin-cwd') options.originCwd = argv[++index]
    else if (arg === '--flows') options.flows = argv[++index]
    else if (arg === '--transcript') options.transcript = argv[++index]
    else positional.push(arg)
  }
  const [exeArg, dbArg, cwdArg, expect] = positional
  if (!exeArg || !dbArg || !cwdArg || !['fixed', 'broken'].includes(expect) || !options.stale) {
    throw new Error('Usage: <exe> <provider-db> <cwd> <fixed|broken> --stale <chatKey>=<cliSessionId> [--repo <repoRoot>] [--flows ...]')
  }
  const [chatKey, cliSessionId] = String(options.stale).split('=')
  if (!chatKey || !cliSessionId) throw new Error('--stale must be <chatKey>=<cliSessionId>')
  const cwd = path.resolve(cwdArg)
  const exe = path.resolve(exeArg)
  if (!fs.existsSync(exe)) throw new Error(`exe not found: ${exe}`)
  const realHome = os.homedir()
  const context = {
    exe,
    repo: options.repo ? path.resolve(options.repo) : '',
    sourceDb: path.resolve(dbArg),
    sourceSettings: path.join(realHome, '.claude', 'settings.json'),
    sourceTranscript: options.transcript
      ? path.resolve(options.transcript)
      : transcriptPath(realHome, cwd, cliSessionId),
    cwd,
    // 预热派发的"发起项目"：与 cwd 不同 → 本项目视图的会话监控 tab 可见但 0 行（空且展开）
    originCwd: options.originCwd ? path.resolve(options.originCwd) : path.dirname(cwd),
    expect,
    stale: { chatKey, cliSessionId },
    staleModel: options.staleModel,
    staleTier: String(options.staleTier || '').trim().toLowerCase(),
    resultsDir: path.join(__dirname, '..', '..', 'test-results'),
  }
  if (!['', 'haiku', 'sonnet', 'opus', 'reasoning'].includes(context.staleTier)) throw new Error('--stale-tier must be haiku|sonnet|opus|reasoning')
  if (!fs.existsSync(context.sourceDb)) throw new Error(`provider db not found: ${context.sourceDb}`)
  if (!fs.existsSync(context.sourceTranscript)) throw new Error(`transcript not found: ${context.sourceTranscript}`)
  if (!fs.existsSync(context.sourceSettings)) throw new Error(`settings not found: ${context.sourceSettings}`)
  if (normalizeKey(context.originCwd) === normalizeKey(cwd)) throw new Error('--origin-cwd must differ from <cwd>')

  const flows = String(options.flows).split(',').map(name => name.trim()).filter(Boolean)
  for (const flow of flows) {
    if (!FLOWS.includes(flow)) throw new Error(`unknown flow "${flow}" (supported: ${FLOWS.join(', ')})`)
  }
  const reports = []
  for (const flow of flows) {
    let report
    try {
      report = await runFlow(flow, context)
    } catch (error) {
      report = { event: 'flow', flow, expect, ok: false, error: scrub(String(error?.message || error), 500) }
    }
    reports.push(report)
    log(report)
  }
  log({
    event: 'summary',
    expect,
    exe,
    ok: reports.every(report => report.ok),
    flows: reports.map(report => ({
      flow: report.flow,
      ok: report.ok,
      failed: Object.entries(report.checks || {}).filter(([, value]) => !value).map(([key]) => key),
      error: report.error,
    })),
    leftoverDirs: reports.flatMap(report => report.leftoverDirs || []),
  })
  if (reports.some(report => !report.ok)) process.exitCode = 1
})().catch(error => {
  console.error(JSON.stringify({ event: 'fatal', message: scrub(String(error?.message || error), 500) }))
  process.exitCode = 1
})
