'use strict'

/**
 * 隔离 Electron UI 验证（不触网、不启动真实 Claude 查询、不输出问题正文以外的敏感信息）。
 * 在 userData 中预置一张 pending AskUserQuestion 卡，验证公共壳/Claude 桥：
 *   1. 问题详情（题干、选项、多选标记）真实显示，不再只显示 questions: [1项]；
 *   2. 询问卡不再显示普通权限的允许/拒绝按钮；
 *   3. 点击“回答”可打开回答弹窗并选择选项。
 * 输出截图到 test-results/fix-claude-permission/。
 */

const { spawn } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const driver = require('./e2e-driver.cjs')
const { createWebContentsProxy } = require('./e2e-hook-client.cjs')

const ROOT = path.resolve(__dirname, '..', '..')
const OUT = path.join(ROOT, 'test-results', 'fix-claude-permission')
fs.mkdirSync(OUT, { recursive: true })

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-claude-permission-ui-'))
const userData = path.join(temp, 'userData')
const home = path.join(temp, 'home')
const project = path.join(temp, 'project')
const readyFile = path.join(temp, 'ready.json')
fs.mkdirSync(userData, { recursive: true })
fs.mkdirSync(home, { recursive: true })
fs.mkdirSync(project, { recursive: true })

const chatKey = 'session-perm-ui'
const questionInput = {
  questions: [{
    question: 'Which features should be enabled for the fix?',
    header: 'Features',
    multiSelect: true,
    options: [
      { label: 'Ask detail rendering', description: 'Show question text and options' },
      { label: 'Allow/deny response', description: 'Return SDK control response' },
    ],
  }],
}
const askMsg = {
  id: 'msg-ask-ui',
  role: 'tool',
  toolName: 'AskUserQuestion',
  status: 'pending',
  toolUseId: 'toolu-ui-1',
  requestId: 'req-ui-1',
  sessionId: chatKey,
  chatKey,
  permDesc: '',
  filePath: '',
  bashCmd: '',
  text: JSON.stringify(questionInput, null, 2),
  newContent: '',
  diffLines: [],
  expanded: true,
}
const chat = {
  id: 'c-perm-ui',
  name: 'Permission UI',
  sessionId: chatKey,
  createdAt: Date.now(),
  updatedAt: Date.now(),
  messages: [askMsg],
  inputHistory: [],
  thinking: false,
  runMode: 'edit_automatically',
}
const panelState = {
  projects: [{
    id: 'p-perm-ui', name: 'permission-ui', cwd: project, cwdLocked: true, chats: [chat],
  }],
  activeProjectId: 'p-perm-ui',
  activeChatId: chat.id,
  lastCwd: project,
}
fs.writeFileSync(path.join(userData, 'claude-panel-state.json'), JSON.stringify(panelState))

const electron = path.join(ROOT, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron')
const child = spawn(electron, ['.'], {
  cwd: ROOT,
  env: {
    ...process.env,
    MINDCRAFT_USER_DATA_DIR: userData,
    MINDCRAFT_E2E_TEST: 'claude-permission-ui',
    MINDCRAFT_E2E_READY_FILE: readyFile,
    MINDCRAFT_E2E_NO_TRAY: '1',
    MINDCRAFT_E2E_NO_AUTO_UPDATE: '1',
    HOME: home,
    USERPROFILE: home,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let stderr = ''
child.stderr.on('data', chunk => { stderr += chunk.toString() })
child.stdout.on('data', () => {})

async function main() {
  await driver.waitFor(() => fs.existsSync(readyFile), { timeout: 90000, interval: 250, message: 'Electron readiness' })
  const ready = JSON.parse(fs.readFileSync(readyFile, 'utf8'))
  if (!ready.driverPort) throw new Error('driver port unavailable: ' + JSON.stringify(ready).slice(0, 300))
  const page = createWebContentsProxy(ready.driverPort, 'win')
  const evaluate = code => driver.evalInPage(page, code)
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

  await evaluate(`location.hash = '#/main/codeHub?agent=claudeCode'`)
  await sleep(1800)
  await evaluate(`(() => {
    const opts = [...document.querySelectorAll('.codehub-picker-option')]
    const el = opts.find(o => /claude/i.test(o.innerText || ''))
    if (el) el.click()
    return Boolean(el)
  })()`)
  await sleep(3000)

  // 如果面板还没挂上，尝试从侧栏/会话列表点开该会话
  await driver.waitFor(async () => evaluate(`!!document.querySelector('.msg-tool')`), {
    timeout: 20000, interval: 400, message: 'Claude permission card mounts',
  }).catch(() => {})

  const cardState = await evaluate(`(() => {
    const card = document.querySelector('.msg-tool')
    const askCard = card && card.querySelector('.ask-panel') ? card : document.querySelector('.ask-panel')?.closest('.msg-tool')
    return {
      hasCard: Boolean(card),
      hasAskPanel: Boolean(document.querySelector('.ask-panel')),
      prompt: document.querySelector('.ask-q-prompt')?.textContent || '',
      optionCount: document.querySelectorAll('.ask-q-option').length,
      optionLabels: [...document.querySelectorAll('.ask-q-option-label')].map(el => el.textContent),
      multiBadge: document.querySelector('.ask-q-multi')?.textContent || '',
      hasAllowButton: Boolean(document.querySelector('.msg-tool .perm-btn.allow-once')),
      hasDenyButton: Boolean(document.querySelector('.msg-tool .perm-btn.deny')),
      hasAnswerButton: Boolean(document.querySelector('.ask-reopen-btn')),
    }
  })()`)
  await sleep(300)
  const cardShot = await driver.capturePage(page, path.join(OUT, 'ask-card-fixed.png'))
  console.log('[permission-ui] card shot:', cardShot.bytes, 'bytes', JSON.stringify(cardState))

  // 点击“回答”打开弹窗
  const opened = await evaluate(`(() => {
    const btn = document.querySelector('.ask-reopen-btn')
    if (!btn) return false
    btn.click()
    return true
  })()`)
  await sleep(500)
  const dialogState = await evaluate(`(() => ({
    visible: Boolean(document.querySelector('.ask-dialog')),
    prompt: document.querySelector('.ask-dialog .ask-q-prompt')?.textContent || '',
    optionLabels: [...document.querySelectorAll('.ask-dialog .opt-label')].map(el => el.textContent),
    hasConfirm: Boolean(document.querySelector('.ask-q-confirm')),
  }))()`)
  const dialogShot = await driver.capturePage(page, path.join(OUT, 'ask-dialog-fixed.png'))
  console.log('[permission-ui] dialog shot:', dialogShot.bytes, 'bytes', JSON.stringify(dialogState))

  const result = {
    generatedAt: new Date().toISOString(),
    cardState,
    dialogOpened: opened,
    dialogState,
    screenshots: {
      card: 'test-results/fix-claude-permission/ask-card-fixed.png',
      dialog: 'test-results/fix-claude-permission/ask-dialog-fixed.png',
    },
  }
  fs.writeFileSync(path.join(OUT, 'ui-verify.json'), JSON.stringify(result, null, 2))
  console.log('[permission-ui] result:', JSON.stringify(result))

  const failures = []
  if (!cardState.hasAskPanel) failures.push('ask panel not rendered')
  if (!/Which features/.test(cardState.prompt)) failures.push('question prompt missing from card')
  if (cardState.optionCount !== 2) failures.push('question options missing from card')
  if (!cardState.multiBadge) failures.push('multiSelect badge missing')
  if (cardState.hasAllowButton || cardState.hasDenyButton) failures.push('ask card still renders ordinary permission buttons')
  if (!opened || !dialogState.visible) failures.push('answer dialog did not open')
  if (failures.length) throw new Error('UI verification failed: ' + failures.join('; '))
}

main()
  .catch(error => {
    console.error('[permission-ui] FAILED:', error.message)
    if (stderr.trim()) console.error('[permission-ui] stderr tail:', stderr.slice(-1000))
    process.exitCode = 1
  })
  .finally(async () => {
    try { child.kill() } catch (_) {}
    await new Promise(resolve => setTimeout(resolve, 500))
    try { fs.rmSync(temp, { recursive: true, force: true }) } catch (_) {}
  })
