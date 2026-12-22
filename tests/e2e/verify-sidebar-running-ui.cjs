'use strict'

/**
 * Isolated real-Electron acceptance for the compact history rail and running indicators.
 * Run after `npm run build` with: node tests/e2e/verify-sidebar-running-ui.cjs
 */

const { spawn, spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const driver = require('./e2e-driver.cjs')
const { createWebContentsProxy } = require('./e2e-hook-client.cjs')

const ROOT = path.resolve(__dirname, '..', '..')
const OUT = path.join(ROOT, 'test-results', 'feature-sidebar-running')
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-sidebar-running-'))
const home = path.join(temp, 'home')
const project = path.join(temp, 'project')
const readyFile = path.join(temp, 'ready.json')
fs.mkdirSync(home, { recursive: true })
fs.mkdirSync(project, { recursive: true })
fs.mkdirSync(OUT, { recursive: true })

const now = Date.now()
const chats = [1, 2, 3].map(index => ({
  id: `chat-${index}`,
  name: `验收会话 ${index}`,
  sessionId: `codex-session-sidebar-${index}`,
  cwd: project,
  createdAt: now - (4 - index) * 60_000,
  updatedAt: now - (4 - index) * 60_000,
  fileSize: 128 + index,
  cliSessionId: `sidebar-fixture-${index}`,
  messages: [
    { id: index * 10 + 1, role: 'user', content: `侧栏验收消息 ${index}` },
    { id: index * 10 + 2, role: 'assistant', content: '用于验证侧栏，不会发起模型请求。' },
  ],
  _messagesLoaded: true,
}))
const panelState = {
  projects: [{ id: 'proj-1', name: 'sidebar-running', cwd: project, cwdLocked: true, chats }],
  activeProjectId: 'proj-1',
  activeChatId: 'chat-3',
  lastCwd: project,
}
fs.writeFileSync(path.join(temp, 'codex-panel-state.json'), JSON.stringify(panelState), 'utf8')
fs.writeFileSync(path.join(project, 'README.md'), '# isolated sidebar acceptance\n', 'utf8')

const electron = path.join(ROOT, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron')
// Vue only exposes component internals in development. The fixture writes the
// actual reactive projects[].chats source (never a parallel UI-only run store),
// so the default acceptance renderer is Vite on an isolated port. The Vite
// Electron plugin launches the app as this process tree's child with the same
// isolated environment; production `npm run build` is verified separately.
const devRenderer = process.env.MINDCRAFT_SIDEBAR_E2E_DEV !== '0'
const executable = devRenderer ? process.execPath : electron
const launchArgs = devRenderer ? [
  path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'),
  '--mode', 'dev', '--host', '127.0.0.1', '--port', '16289', '--strictPort',
] : [
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
  '--disable-background-timer-throttling',
  '--disable-features=CalculateNativeWinOcclusion',
  '.',
]
const child = spawn(executable, launchArgs, {
  cwd: ROOT,
  env: {
    ...process.env,
    MINDCRAFT_USER_DATA_DIR: temp,
    MINDCRAFT_E2E_TEST: 'sidebar-running-ui',
    MINDCRAFT_E2E_READY_FILE: readyFile,
    MINDCRAFT_E2E_NO_TRAY: '1',
    MINDCRAFT_E2E_NO_AUTO_UPDATE: '1',
    MINDCRAFT_E2E_SELECT_DIRECTORY: project,
    HOME: home,
    USERPROFILE: home,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let output = ''
child.stdout.on('data', chunk => { output += chunk.toString() })
child.stderr.on('data', chunk => { output += chunk.toString() })
const exited = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })))
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function stop() {
  try { child.kill() } catch {}
  if (process.platform === 'win32' && child.pid) {
    try { spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' }) } catch {}
  }
  await Promise.race([exited, sleep(5000)])
  fs.writeFileSync(path.join(OUT, 'electron.log'), output, 'utf8')
}

async function main() {
  await driver.waitFor(() => fs.existsSync(readyFile), { timeout: 120000, interval: 250, message: 'Electron readiness' })
  const ready = JSON.parse(fs.readFileSync(readyFile, 'utf8'))
  assert.ok(ready.driverPort, 'E2E driver port')
  const page = createWebContentsProxy(ready.driverPort, 'win')
  const evaluate = expression => driver.evalInPage(page, expression)
  const results = []

  const facts = () => evaluate(`(() => {
    const visible = el => !!el && el.getBoundingClientRect().width > 0 && getComputedStyle(el).visibility !== 'hidden'
    const side = [...document.querySelectorAll('[data-testid="agent-history-sidebar"]')].find(visible)
    const badge = side?.querySelector('[data-testid="agent-history-running-badge"]')
    const nav = document.querySelector('.sidebar-nav .sidebar-item')
    const navStyle = nav ? getComputedStyle(nav) : null
    const before = nav ? getComputedStyle(nav, '::before') : null
    const after = nav ? getComputedStyle(nav, '::after') : null
    return {
      route: location.hash,
      sidebar: side ? {
        collapsed: side.dataset.collapsed,
        width: side.getBoundingClientRect().width,
        badge: badge ? { count: Number(badge.dataset.runningCount), text: badge.textContent.trim() } : null,
        historyItems: side.querySelectorAll('.sidebar-item').length,
        activeHistoryItems: side.querySelectorAll('.sidebar-item.active').length,
      } : null,
      focusSplit: !!([...document.querySelectorAll('.cc-wrap')].find(visible)?.classList.contains('is-focus-split')),
      projectNav: nav ? {
        active: nav.classList.contains('active'),
        hasRunning: nav.classList.contains('has-running'),
        background: navStyle.backgroundColor,
        animation: navStyle.animationName,
        beforeAnimation: before.animationName,
        dotContent: after.content,
        dotAnimation: after.animationName,
        runningCount: Number(nav.dataset.runningCount || 0),
        badge: (() => {
          const el = nav.querySelector('[data-testid="sidebar-project-running-badge"]')
          if (!el) return null
          const style = getComputedStyle(el)
          return {
            text: el.textContent.trim(),
            count: Number(el.dataset.runningCount),
            title: el.getAttribute('title'),
            height: el.getBoundingClientRect().height,
            animation: style.animationName,
            transform: style.transform,
          }
        })(),
      } : null,
    }
  })()`)

  const shot = async (name, rect) => {
    await evaluate(`(() => { document.querySelectorAll('.el-message').forEach(el => el.remove()); return true })()`)
    await sleep(180)
    const current = await facts()
    await driver.capturePage(page, path.join(OUT, `${name}.png`), rect ? { rect } : {})
    results.push({ name, ...current })
    console.log(`[sidebar-ui] ${name}: ${JSON.stringify(current)}`)
    return current
  }

  const waitSide = async (collapsed, count = null) => {
    await driver.waitFor(async () => {
      const current = await facts()
      const side = current.sidebar
      if (!side || side.collapsed !== String(collapsed)) return false
      if (count === 0) return !side.badge
      if (count != null) return side.badge?.count === count
      return true
    }, { timeout: 15000, interval: 100, message: `sidebar collapsed=${collapsed} running=${count}` })
  }

  const clickMode = async mode => {
    await driver.click(page, `[data-testid="workbench-layout-mode-${mode}"]`)
    await sleep(250)
  }

  const setRunning = async count => {
    const changed = await evaluate(`(async () => {
      const side = [...document.querySelectorAll('[data-testid="agent-history-sidebar"]')]
        .find(el => el.getBoundingClientRect().width > 0)
      let component = side?.__vueParentComponent
      let shell = null
      const chain = []
      while (component) {
        const state = component.setupState || {}
        chain.push(Object.keys(state).slice(0, 12))
        const projects = Array.isArray(state.projects) ? state.projects : state.projects?.value
        if (Array.isArray(projects) && state.projectTabSummaries) {
          shell = { state, projects }
          break
        }
        component = component.parent
      }
      if (!shell) return { ok: false, chain }
      const chats = shell.projects[0]?.chats || []
      chats.forEach((chat, index) => { chat.thinking = index < ${count} })
      await new Promise(resolve => setTimeout(resolve, 50))
      const summaries = Array.isArray(shell.state.projectTabSummaries)
        ? shell.state.projectTabSummaries : shell.state.projectTabSummaries?.value
      return {
        ok: true,
        chats: chats.length,
        sourceRunning: chats.filter(chat => chat.thinking).length,
        summaryRunning: summaries?.[0]?.runningCount,
      }
    })()`)
    assert.equal(changed.ok, true, `locate shared shell: ${JSON.stringify(changed)}`)
    assert.equal(changed.chats, 3)
    assert.equal(changed.sourceRunning, count)
    assert.equal(changed.summaryRunning, count, 'badge must follow projectTabSummaries.runningCount')
    await waitSide((await facts()).sidebar.collapsed === 'true', count)
  }

  // Open the real project surface. The startup transcript scanner deliberately
  // removes file-less synthetic history, so install fixtures afterward into the
  // same reactive projects[].chats source used by the production summary.
  await driver.click(page, '.sidebar-nav .sidebar-item')
  await driver.waitFor(async () => !!(await facts()).sidebar, { timeout: 30000, message: 'visible project history sidebar' })
  const installed = await evaluate(`(async () => {
    const side = [...document.querySelectorAll('[data-testid="agent-history-sidebar"]')]
      .find(el => el.getBoundingClientRect().width > 0)
    let component = side?.__vueParentComponent
    const chain = []
    while (component) {
      const state = component.setupState || {}
      chain.push({ keys: Object.keys(state), exposed: Object.keys(component.exposed || {}) })
      const projects = Array.isArray(state.projects) ? state.projects : state.projects?.value
      if (Array.isArray(projects) && state.projectTabSummaries && projects[0]) {
        const fixtures = ${JSON.stringify(chats)}
        projects[0].chats.splice(0, projects[0].chats.length, ...fixtures)
        await new Promise(resolve => setTimeout(resolve, 50))
        return { ok: true, count: projects[0].chats.length }
      }
      component = component.parent
    }
    return { ok: false, chain }
  })()`)
  assert.deepEqual(installed, { ok: true, count: 3 })
  await evaluate(`(() => {
    document.querySelectorAll('.wb-tab:not(.is-agent-project) .wb-tab-close').forEach(button => button.click())
    return true
  })()`)
  const agentMode = await evaluate(`!!document.querySelector('[data-testid="workbench-layout-mode-agent"]')`)
  if (agentMode) await clickMode('agent')
  await waitSide(false, 0)
  await driver.waitFor(async () => (await facts()).sidebar?.historyItems === 3, { timeout: 10000, message: 'three history fixtures in unified project state' })

  const expandedZero = await shot('01-expanded-zero')
  assert.equal(expandedZero.sidebar.width, 220)
  assert.equal(expandedZero.sidebar.historyItems, 3)
  assert.equal(expandedZero.projectNav.active, true)
  assert.equal(expandedZero.projectNav.hasRunning, false)

  await clickMode('split')
  const focusZero = await shot('02-focus-split-auto-collapsed-zero')
  assert.equal(focusZero.focusSplit, true)
  assert.equal(focusZero.sidebar.collapsed, 'true')
  assert.ok(focusZero.sidebar.width <= 28.5, `compact rail width: ${focusZero.sidebar.width}`)

  await clickMode('agent')
  await waitSide(false, 0)
  await driver.click(page, '[data-testid="agent-history-sidebar-toggle"]')
  await waitSide(true, 0)
  const collapsedZero = await shot('03-collapsed-zero')
  assert.equal(collapsedZero.sidebar.badge, null)
  assert.ok(collapsedZero.sidebar.width <= 28.5)

  await setRunning(1)
  const one = await shot('04-collapsed-one-running')
  assert.equal(one.sidebar.badge.count, 1)
  assert.equal(one.projectNav.hasRunning, true)
  // Exactly one running session keeps the original breathing dot, no number badge.
  assert.equal(one.projectNav.badge, null)
  assert.match(one.projectNav.dotAnimation, /^running-dot-blink/)

  await setRunning(3)
  const multi = await shot('05-collapsed-multi-running')
  assert.equal(multi.sidebar.badge.count, 3)
  assert.equal(multi.projectNav.badge?.text, '3')

  // Logo opens Home without destroying the resident workbench; with ≥2 running
  // sessions Project swaps the dot for the numeric badge but keeps the button pulse.
  await driver.click(page, '.sidebar-logo')
  await driver.waitFor(async () => (await facts()).route.includes('/main/home'), { message: 'home route' })
  const unselected = await shot('06-project-unselected-running', { x: 0, y: 60, width: 90, height: 150 })
  assert.equal(unselected.projectNav.active, false)
  assert.equal(unselected.projectNav.hasRunning, true)
  assert.match(unselected.projectNav.animation, /^sidebar-running-blink/)
  assert.equal(unselected.projectNav.dotContent, 'none')
  assert.equal(unselected.projectNav.badge?.text, '3')
  assert.equal(unselected.projectNav.badge?.count, 3)
  assert.match(unselected.projectNav.badge?.animation || '', /^running-badge-glow/)
  assert.equal(unselected.projectNav.badge?.transform, 'none')
  assert.ok(Math.abs(unselected.projectNav.badge.height - 14) <= 1, `badge height: ${unselected.projectNav.badge.height}`)

  await driver.click(page, '.sidebar-nav .sidebar-item')
  await waitSide(true, 3)
  const selected = await shot('07-project-selected-running', { x: 0, y: 60, width: 330, height: 180 })
  assert.equal(selected.projectNav.active, true)
  assert.equal(selected.projectNav.hasRunning, true)
  assert.match(selected.projectNav.animation, /^sidebar-active-running-blink/)
  assert.equal(selected.projectNav.beforeAnimation, 'none')
  assert.equal(selected.projectNav.badge?.text, '3')
  assert.notEqual(selected.projectNav.background, 'rgba(0, 0, 0, 0)')
  assert.notEqual(selected.projectNav.background, 'transparent')

  // Expanded history keeps its existing session operations and hides the rail badge.
  await driver.click(page, '[data-testid="agent-history-sidebar-toggle"]')
  await waitSide(false)
  const expandedMulti = await shot('08-expanded-multi-running')
  assert.equal(expandedMulti.sidebar.badge, null)
  await driver.click(page, '[data-testid="agent-history-sidebar"] .sidebar-item:nth-child(2)')
  await driver.waitFor(async () => (await facts()).sidebar?.activeHistoryItems === 1, { message: 'history session switch' })

  // Manual choices remain authoritative across layout changes; auto mode was
  // already proven by scene 02. No new persistence/state path is introduced.
  await clickMode('split')
  await waitSide(false)
  await clickMode('agent')
  await waitSide(false)
  await driver.click(page, '[data-testid="agent-history-sidebar-toggle"]')
  await waitSide(true, 3)
  await clickMode('split')
  await waitSide(true, 3)
  await clickMode('agent')
  await waitSide(true, 3)

  await setRunning(0)
  const finished = await shot('09-collapsed-running-finished')
  assert.equal(finished.sidebar.badge, null)
  assert.equal(finished.projectNav.hasRunning, false)
  assert.equal(finished.projectNav.badge, null)
  assert.equal(finished.projectNav.active, true)

  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify({ ok: true, temp, results }, null, 2), 'utf8')
}

main().catch(async error => {
  fs.writeFileSync(path.join(OUT, 'error.txt'), `${error.stack || error}\n\n${output.slice(-5000)}`, 'utf8')
  console.error(error)
  process.exitCode = 1
}).finally(stop)
