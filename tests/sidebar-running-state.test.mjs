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
const CODEHUB = 'packages/agent/src/components/codeHub/index.vue'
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

test('project navigation keeps active and running classes independent with GPU-composited ::before opacity pulse', () => {
  const { descriptor, source } = checkTemplate(MAIN, 'sidebar-project-running')
  checkStyle(descriptor, MAIN, 'sidebar-project-running')
  assert.match(source, /'has-running': codehubHasRunning[,}]/)
  assert.doesNotMatch(source, /'has-running': codehubHasRunning && activeIndex/)
  assert.match(source, /&\.has-running \{[\s\S]*?color: var\(--cc-warning, #e6a23c\);/)
  assert.match(source, /&\.active\.has-running \{\s*background: color-mix\(in srgb, var\(--cc-warning, #e6a23c\) 4%, var\(--cc-primary-bg, rgba\(64, 158, 255, 0\.15\)\)\);\s*\}/)
  assert.match(source, /&\.has-running::before \{[\s\S]*?background: color-mix\(in srgb, var\(--cc-warning, #e6a23c\) 11%, transparent\);[\s\S]*?animation: sidebar-running-blink 2\.4s ease-in-out infinite;/)
  assert.match(source, /&\.active\.has-running::before \{[\s\S]*?animation: sidebar-active-running-blink 2\.4s ease-in-out infinite;/)
  assert.match(source, /&\.has-running::after \{[\s\S]*?animation: running-dot-blink 2\.4s ease-in-out infinite;/)
  assert.match(source, /@keyframes sidebar-running-blink \{\s*0%, 100% \{ opacity: 0; \}\s*50% \{ opacity: 1; \}\s*\}/)
  assert.match(source, /@keyframes sidebar-active-running-blink \{\s*0%, 100% \{ opacity: 0; \}\s*50% \{ opacity: 1; \}\s*\}/)
  assert.match(source, /@keyframes running-dot-blink \{[\s\S]*?opacity: 0\.45;[\s\S]*?scale\(0\.88\)[\s\S]*?scale\(1\.06\)/)
  assert.match(source, /provide\("codehubHasRunning", codehubHasRunning\)/)
  assert.match(source, /provide\("codehubRunningCount", codehubRunningCount\)/)
})

test('project navigation shows dot for one running session and a numeric badge for two or more', () => {
  const { source } = checkTemplate(MAIN, 'sidebar-project-running-badge')
  const projectNav = source.slice(source.indexOf("activeIndex === '/main/codeHub'"), source.indexOf("activeIndex === '/main/mdViewer'"))
  // ≥2：真实 span 徽标 + 隐藏 ::after 亮点；1：保持原亮点（has-running-multi 不生效）
  assert.match(projectNav, /'has-running-multi': runningIndicator\.mode === 'badge'/)
  assert.match(projectNav, /v-if="runningIndicator\.mode === 'badge'"\s*class="sidebar-running-badge"/)
  assert.match(projectNav, /\$t\('codehub\.sessionsRunning', \{ n: runningIndicator\.count \}\)/)
  assert.match(projectNav, /\{\{ runningIndicator\.text \}\}/)
  // pending / notification 优先级逻辑不变
  assert.match(projectNav, /'has-pending': !codehubHasRunning && codehubHasPending && activeIndex !== '\/main\/codeHub'/)
  assert.match(projectNav, /'has-notification': !codehubHasRunning && !codehubHasPending && codehubHasNotification/)
  // codehubHasRunning 从同一个计数派生，不再是独立 ref
  assert.match(source, /const codehubRunningCount = ref\(0\);/)
  assert.match(source, /const codehubHasRunning = computed\(\{\s*get: \(\) => codehubRunningCount\.value > 0,/)
  assert.doesNotMatch(source, /const codehubHasRunning = ref\(/)
  assert.match(source, /const runningIndicator = computed\(\(\) => resolveRunningIndicator\(codehubRunningCount\.value\)\)/)
  // 徽标样式：琥珀底、深色等宽数字、14px 胶囊；只呼吸光晕，不缩放
  assert.match(source, /&\.has-running\.has-running-multi::after \{\s*content: none;/)
  const badgeStyle = source.match(/\.sidebar-running-badge \{[\s\S]*?\}/)?.[0] || ''
  assert.match(badgeStyle, /height: 14px;/)
  assert.match(badgeStyle, /border-radius: 7px;/)
  assert.match(badgeStyle, /background: var\(--cc-warning, #e6a23c\);/)
  assert.match(badgeStyle, /font-variant-numeric: tabular-nums;/)
  assert.match(badgeStyle, /font-weight: 700;/)
  assert.match(badgeStyle, /animation: running-badge-glow 2\.4s ease-in-out infinite;/)
  const glow = source.match(/@keyframes running-badge-glow \{[\s\S]*?\n\}/)?.[0] || ''
  assert.ok(glow, 'running-badge-glow keyframes exist')
  assert.doesNotMatch(glow, /transform|scale/)
})

test('resolveRunningIndicator maps counts to none / dot / badge with 99+ cap', async () => {
  const { resolveRunningIndicator } = await import('../packages/agent/src/components/codeHub/runningState.mjs')
  assert.deepEqual(resolveRunningIndicator(0), { mode: 'none', count: 0, text: '' })
  assert.deepEqual(resolveRunningIndicator(-3), { mode: 'none', count: 0, text: '' })
  assert.deepEqual(resolveRunningIndicator(undefined), { mode: 'none', count: 0, text: '' })
  assert.deepEqual(resolveRunningIndicator(1), { mode: 'dot', count: 1, text: '' })
  assert.deepEqual(resolveRunningIndicator(2), { mode: 'badge', count: 2, text: '2' })
  assert.deepEqual(resolveRunningIndicator(12), { mode: 'badge', count: 12, text: '12' })
  assert.deepEqual(resolveRunningIndicator(99), { mode: 'badge', count: 99, text: '99' })
  assert.deepEqual(resolveRunningIndicator(100), { mode: 'badge', count: 100, text: '99+' })
})

test('computeCodeHubRunningCount sums across providers and dedupes orchestration waking agents', async () => {
  const { computeCodeHubRunningCount, resolveRunningIndicator } = await import('../packages/agent/src/components/codeHub/runningState.mjs')
  const tabs = [
    { agentType: 'claudeCode', runningCount: 2 },
    { agentType: 'claudeCode', runningCount: 0 },
    { agentType: 'codex', runningCount: 1 },
    { agentType: 'antigravity', runningCount: 3 },
    { agentType: 'codeBuddy', runningCount: 'x' },
  ]
  assert.equal(computeCodeHubRunningCount(tabs), 6)
  // 已在 tabs 中计入的 provider 唤醒不重复计数；尚未计入的至少计 1
  assert.equal(computeCodeHubRunningCount(tabs, new Set(['codex'])), 6)
  assert.equal(computeCodeHubRunningCount(tabs, new Set(['codex', 'codeBuddy'])), 7)
  assert.equal(computeCodeHubRunningCount([], new Set(['codeBuddy'])), 1)
  assert.equal(resolveRunningIndicator(computeCodeHubRunningCount([], new Set(['codeBuddy']))).mode, 'dot')
  // Set 天然去重；数组重复 key 也只按唯一 provider 计
  assert.equal(computeCodeHubRunningCount([{ agentType: 'claudeCode', runningCount: 1 }], new Set(['codeBuddy', 'codeBuddy'])), 2)
  const many = Array.from({ length: 50 }, (_, i) => ({ agentType: i % 2 ? 'codex' : 'claudeCode', runningCount: 2 }))
  assert.equal(resolveRunningIndicator(computeCodeHubRunningCount(many)).text, '99+')
})

test('codeHub writes the running count through Main codehubRunningCount with derived boolean', async () => {
  const { ref, computed, watch, nextTick } = await import('vue')
  const { computeCodeHubRunningCount, resolveRunningIndicator } = await import('../packages/agent/src/components/codeHub/runningState.mjs')
  // 镜像 Main.vue 的 provide 形态
  const codehubRunningCount = ref(0)
  const codehubHasRunning = computed({
    get: () => codehubRunningCount.value > 0,
    set: (has) => { codehubRunningCount.value = has ? Math.max(1, codehubRunningCount.value) : 0 },
  })
  const indicator = computed(() => resolveRunningIndicator(codehubRunningCount.value))
  const tabs = ref([])
  const waking = ref(new Set())
  const stop = watch(
    () => computeCodeHubRunningCount(tabs.value, waking.value),
    (count) => { codehubRunningCount.value = count },
    { immediate: true },
  )
  try {
    assert.equal(indicator.value.mode, 'none')
    assert.equal(codehubHasRunning.value, false)
    tabs.value = [{ agentType: 'claudeCode', runningCount: 1 }]
    await nextTick()
    assert.equal(indicator.value.mode, 'dot')
    assert.equal(codehubHasRunning.value, true)
    tabs.value = [{ agentType: 'claudeCode', runningCount: 1 }, { agentType: 'codex', runningCount: 1 }]
    await nextTick()
    assert.deepEqual(indicator.value, { mode: 'badge', count: 2, text: '2' })
    waking.value = new Set(['codeBuddy'])
    await nextTick()
    assert.equal(indicator.value.text, '3')
    tabs.value = []
    waking.value = new Set()
    await nextTick()
    assert.equal(indicator.value.mode, 'none')
    assert.equal(codehubHasRunning.value, false)
    // 非嵌入面板的布尔回退写：true 至少计 1，不覆盖已有计数
    codehubHasRunning.value = true
    assert.equal(codehubRunningCount.value, 1)
    codehubRunningCount.value = 4
    codehubHasRunning.value = true
    assert.equal(codehubRunningCount.value, 4)
    codehubHasRunning.value = false
    assert.equal(codehubRunningCount.value, 0)
  } finally {
    stop()
  }
})

test('project nav badge renders correct text and title via SSR of the template fragment', async () => {
  const { resolveRunningIndicator } = await import('../packages/agent/src/components/codeHub/runningState.mjs')
  const { h } = await import('vue')
  const { translateWith } = await import('./helpers/sfc-ssr.mjs')
  const t = translateWith(locales, 'zh')
  const Badge = {
    props: { count: Number },
    setup(props) {
      return () => {
        const ind = resolveRunningIndicator(props.count)
        return ind.mode === 'badge'
          ? h('span', { class: 'sidebar-running-badge', title: t('codehub.sessionsRunning', { n: ind.count }) }, ind.text)
          : h('i', { class: `mode-${ind.mode}` })
      }
    },
  }
  assert.match(await renderComponent(Badge, { count: 0 }), /mode-none/)
  assert.match(await renderComponent(Badge, { count: 1 }), /mode-dot/)
  assert.match(await renderComponent(Badge, { count: 2 }), /title="2个会话运行中">2</)
  assert.match(await renderComponent(Badge, { count: 12 }), />12</)
  assert.match(await renderComponent(Badge, { count: 100 }), /title="100个会话运行中">99\+</)
})

test('embedded CliAgentPanelShell delegates global running/notification refs to CodeHub single source of truth', () => {
  const shellSource = read(SHELL)
  assert.match(shellSource, /if \(!embedded\) \{\s*watch\(\s*\(\) => projectTabSummaries\.value\.some\(tp => tp\.hasDoneNotification\)/)
  assert.match(shellSource, /if \(!embedded && codehubHasNotification\) codehubHasNotification\.value = true/)
  assert.match(shellSource, /const drainPendingOrchestrateEnsures = inject\('codehubDrainPendingOrchestrateEnsures', null\)/)

  const hubSource = read(CODEHUB)
  assert.match(hubSource, /computeCodeHubRunningCount\(unifiedTabs\.value, orchestrationWake\.wakingAgents\.value\)/)
  assert.match(hubSource, /if \(codehubRunningCount\) codehubRunningCount\.value = count\s*else if \(codehubHasRunning\) codehubHasRunning\.value = count > 0/)
  assert.match(hubSource, /provide\('codehubDrainPendingOrchestrateEnsures', orchestrationWake\.drainPendingEnsures\)/)
})

test('cross-provider concurrent sessions keep codehubHasRunning true when one provider finishes or an idle provider mounts', async () => {
  const { ref, watch, nextTick } = await import('vue')
  const { useSessionIndex } = await import('../packages/agent/src/components/codeHub/useSessionIndex.mjs')
  const {
    computeCodeHubRunningCount,
    hasCodeHubRunning,
    createOrchestrationWakeTracker,
  } = await import('../packages/agent/src/components/codeHub/runningState.mjs')

  const agentKeys = ref(['claudeCode', 'codex', 'antigravity', 'codeBuddy'])
  const tabOrder = ref([])
  const sessionIndex = useSessionIndex({
    agentKeys,
    getAgentMeta: () => ({ iconClass: 'ic', iconStyle: {} }),
    tabOrder,
  })
  const mountedMap = { claudeCode: true, codex: false, antigravity: true, codeBuddy: false }
  const wake = createOrchestrationWakeTracker({
    canMountAgent: () => true,
    isPanelListening: (key) => Boolean(mountedMap[key]),
    mountAgent: (key) => { mountedMap[key] = true },
  })

  const codehubHasRunning = ref(false)
  const stop = watch(
    () => hasCodeHubRunning(sessionIndex.orderedTabs.value, wake.wakingAgents.value),
    (has) => { codehubHasRunning.value = has },
    { immediate: true },
  )

  try {
    assert.equal(codehubHasRunning.value, false)

    // 1. Claude Code 与 Antigravity 并发运行
    sessionIndex.patchRuntimeProjects('claudeCode', [
      { id: 'proj-a1', name: 'proj-a1', cwd: 'D:/a1', cwdLocked: true, runningCount: 1 },
      { id: 'proj-a2', name: 'proj-a2', cwd: 'D:/a2', cwdLocked: true, runningCount: 1 },
    ])
    sessionIndex.patchRuntimeProjects('antigravity', [
      { id: 'proj-b1', name: 'proj-b1', cwd: 'D:/b1', cwdLocked: true, runningCount: 1 },
    ])
    await nextTick()
    assert.equal(computeCodeHubRunningCount(sessionIndex.orderedTabs.value), 3)
    assert.equal(codehubHasRunning.value, true)

    // 2. Antigravity 会话先结束归零 → Claude Code 仍在跑，codehubHasRunning 必须保持 true
    sessionIndex.patchRuntimeProjects('antigravity', [
      { id: 'proj-b1', name: 'proj-b1', cwd: 'D:/b1', cwdLocked: true, runningCount: 0 },
    ])
    await nextTick()
    assert.equal(computeCodeHubRunningCount(sessionIndex.orderedTabs.value), 2)
    assert.equal(codehubHasRunning.value, true)

    // 3. 用户首次点击切换/挂载空闲的 Codex 面板（runningCount: 0）→ 不得冲掉全局运行态
    mountedMap.codex = true
    sessionIndex.patchRuntimeProjects('codex', [
      { id: 'proj-c1', name: 'proj-c1', cwd: 'D:/c1', cwdLocked: true, runningCount: 0 },
    ])
    await nextTick()
    assert.equal(codehubHasRunning.value, true)

    // 4. Claude Code 其中一个项目结束，另一个项目仍在运行 → 仍保持 true
    sessionIndex.patchRuntimeProjects('claudeCode', [
      { id: 'proj-a1', name: 'proj-a1', cwd: 'D:/a1', cwdLocked: true, runningCount: 0 },
      { id: 'proj-a2', name: 'proj-a2', cwd: 'D:/a2', cwdLocked: true, runningCount: 1 },
    ])
    await nextTick()
    assert.equal(computeCodeHubRunningCount(sessionIndex.orderedTabs.value), 1)
    assert.equal(codehubHasRunning.value, true)

    // 5. 最后一个运行会话结束 → 动画停止
    sessionIndex.patchRuntimeProjects('claudeCode', [
      { id: 'proj-a1', name: 'proj-a1', cwd: 'D:/a1', cwdLocked: true, runningCount: 0 },
      { id: 'proj-a2', name: 'proj-a2', cwd: 'D:/a2', cwdLocked: true, runningCount: 0 },
    ])
    await nextTick()
    assert.equal(computeCodeHubRunningCount(sessionIndex.orderedTabs.value), 0)
    assert.equal(codehubHasRunning.value, false)
  } finally {
    stop()
  }
})

test('background orchestration silently mounts unmounted provider and holds running state without gap', async () => {
  const { ref, watch, nextTick } = await import('vue')
  const { useSessionIndex } = await import('../packages/agent/src/components/codeHub/useSessionIndex.mjs')
  const {
    hasCodeHubRunning,
    createOrchestrationWakeTracker,
  } = await import('../packages/agent/src/components/codeHub/runningState.mjs')

  const agentKeys = ref(['claudeCode', 'codeBuddy'])
  const sessionIndex = useSessionIndex({
    agentKeys,
    getAgentMeta: () => ({ iconClass: 'ic', iconStyle: {} }),
    tabOrder: ref([]),
  })
  const mountedMap = { claudeCode: true, codeBuddy: false }
  const readyMap = { claudeCode: true, codeBuddy: false }
  const wake = createOrchestrationWakeTracker({
    canMountAgent: () => true,
    isPanelListening: (key) => Boolean(readyMap[key]),
    mountAgent: (key) => { mountedMap[key] = true },
  })

  const codehubHasRunning = ref(false)
  const stop = watch(
    () => hasCodeHubRunning(sessionIndex.orderedTabs.value, wake.wakingAgents.value),
    (has) => { codehubHasRunning.value = has },
    { immediate: true },
  )

  try {
    // 未挂载的 WorkBuddy 收到后台编排派发预物化事件
    const ensurePayload = { chatKey: 'codebuddy-session-orch-1', cwd: 'D:/proj', title: '子任务' }
    const accepted = wake.onEnsureSession('codeBuddy', ensurePayload)
    await nextTick()
    assert.equal(accepted, true)
    assert.equal(mountedMap.codeBuddy, true, 'unmounted provider silently mounts')
    assert.equal(codehubHasRunning.value, true, 'running indicator lights up immediately during mount')

    // 面板挂载完成：排空暂存的 ensure 载荷并对账上报 runningCount=1
    const drained = wake.drainPendingEnsures('codeBuddy')
    assert.deepEqual(drained, [ensurePayload])
    assert.deepEqual(wake.drainPendingEnsures('codeBuddy'), [])

    readyMap.codeBuddy = true
    sessionIndex.patchRuntimeProjects('codeBuddy', [
      { id: 'proj-wb', name: 'proj', cwd: 'D:/proj', cwdLocked: true, runningCount: 1 },
    ])
    wake.markAgentRuntimeSynced('codeBuddy')
    await nextTick()
    assert.equal(codehubHasRunning.value, true, 'handoff to unifiedTabs keeps running indicator true')

    // 已就绪面板后续的 ensure 事件由面板自身监听处理，不再入暂存队列
    assert.equal(wake.onEnsureSession('codeBuddy', { chatKey: 'codebuddy-session-orch-2', cwd: 'D:/proj' }), false)

    // 后台子会话结束 → 归零熄灭
    sessionIndex.patchRuntimeProjects('codeBuddy', [
      { id: 'proj-wb', name: 'proj', cwd: 'D:/proj', cwdLocked: true, runningCount: 0 },
    ])
    await nextTick()
    assert.equal(codehubHasRunning.value, false)
  } finally {
    stop()
  }
})
