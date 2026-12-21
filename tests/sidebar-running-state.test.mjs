import test from 'node:test'
import assert from 'node:assert/strict'

import {
  checkStyle,
  checkTemplate,
  loadLocales,
  loadSfc,
  read,
  renderComponent,
} from './helpers/sfc-ssr.mjs'

const HISTORY = 'packages/agent/src/components/agentCommon/components/HistorySidebar.vue'
const SHELL = 'packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue'
const MAIN = 'src/Main.vue'
const locales = loadLocales()

async function renderHistory(props) {
  const visibleUserMessages = await import('../packages/agent/src/components/agentCommon/utils/visibleUserMessages.mjs')
  const sidebar = loadSfc(HISTORY, 'sidebar-running-state', {
    'vue-i18n': { useI18n: () => ({ t: key => key }) },
    '../utils/visibleUserMessages.mjs': visibleUserMessages,
    '../../../composables/useKeyboardShortcuts.js': {
      useKeyboardShortcuts: () => ({ register: () => () => {} }),
    },
  })
  return renderComponent(sidebar.component, {
    sessions: [],
    activeId: null,
    ...props,
  }, { locales })
}

test('collapsed history rail shows the real running count only while running', async () => {
  const zero = await renderHistory({ sidebarOpen: false, runningCount: 0 })
  assert.match(zero, /class="cc-sidebar collapsed"/)
  assert.match(zero, /data-testid="agent-history-sidebar-toggle"/)
  assert.doesNotMatch(zero, /data-testid="agent-history-running-badge"/)

  for (const count of [1, 3]) {
    const html = await renderHistory({ sidebarOpen: false, runningCount: count })
    assert.match(html, new RegExp(`data-testid="agent-history-running-badge"[^>]*data-running-count="${count}"`))
    assert.match(html, new RegExp(`aria-label="${count}个会话运行中"`))
    assert.match(html, new RegExp(`<span class="sidebar-running-dot" aria-hidden="true"></span><span>${count}</span>`))
  }

  const expanded = await renderHistory({ sidebarOpen: true, runningCount: 3 })
  assert.match(expanded, /data-collapsed="false"/)
  assert.doesNotMatch(expanded, /data-testid="agent-history-running-badge"/)
})

test('history rail is compact and reuses the existing running pulse', () => {
  const { descriptor } = checkTemplate(HISTORY, 'sidebar-running-style')
  checkStyle(descriptor, HISTORY, 'sidebar-running-style')
  const source = read(HISTORY)
  assert.match(source, /\.cc-sidebar\.collapsed \{\s*width: 28px;/)
  assert.match(source, /\.sidebar-running-dot \{[\s\S]*?animation: thinking-pulse 1\.2s ease-in-out infinite;/)
  assert.match(source, /runningCount: \{\s*type: Number,\s*default: 0\s*\}/)
})

test('history badge consumes the unified active-project summary without a second running store', () => {
  const source = read(SHELL)
  assert.match(source, /:running-count="activeProjectRunningCount"/)
  assert.match(source, /const activeProjectRunningCount = computed\(\(\) => \{\s*return projectTabSummaries\.value\.find\(project => project\.id === activeProjectId\.value\)\?\.runningCount \|\| 0\s*\}\)/)
  assert.match(source, /const projectTabSummaries = computed\(\(\) => \{[\s\S]*?buildProjectTabSummary\(p,/)
  assert.doesNotMatch(source, /const activeProjectRunningCount = computed\(\(\) =>[^\n]*sessions\.value/)
})

test('project navigation keeps active and running classes independent with the existing animation', () => {
  const { descriptor, source } = checkTemplate(MAIN, 'sidebar-project-running')
  checkStyle(descriptor, MAIN, 'sidebar-project-running')
  assert.match(source, /'has-running': codehubHasRunning[,}]/)
  assert.doesNotMatch(source, /'has-running': codehubHasRunning && activeIndex/)
  assert.match(source, /&\.active\.has-running \{\s*animation: none;\s*\}/)
  assert.match(source, /&\.active\.has-running::before \{[\s\S]*?animation: sidebar-running-blink 0\.7s ease-in-out infinite;/)
  assert.match(source, /&\.has-running::after \{\s*animation: running-dot-blink 0\.7s ease-in-out infinite;/)
  assert.match(source, /@keyframes sidebar-running-blink/)
  assert.match(source, /@keyframes running-dot-blink/)
  assert.match(source, /provide\("codehubHasRunning", codehubHasRunning\)/)
  // 全局“项目”只保留圆点，不新增数量徽标。
  const projectNav = source.slice(source.indexOf("activeIndex === '/main/codeHub'"), source.indexOf("activeIndex === '/main/mdViewer'"))
  assert.doesNotMatch(projectNav, /runningCount|running-badge|sessionsRunning/)
})
