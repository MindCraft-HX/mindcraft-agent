/**
 * useTerminalDockController（T4，设计 6.3/7.2）——TerminalDockChrome 的
 * 控制面接线：ensure 轮询、可见性因子/边界提交（单调 visibilityRevision +
 * viewEpoch）、VIEW_STATE 订阅、new/select/kill/focus 动作。
 *
 * 红线：
 * - 只调 window.electronAPI 的终端控制面（terminal*），主 renderer 永不
 *   接触数据面（无 write/data/attach——phase-gate 源码断言锁定）。
 * - 可见性因子只经 computeDockVisibilityFactors 计算，不自行翻转。
 * - viewEpoch 只来自 main 的 ensure 应答；view 崩溃（VIEW_ERROR）后旧
 *   epoch 立即作废，重试走完整 re-ensure。
 */
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useClaudeThemeStore, useShortcutStore, useAppPreferencesStore } from '@mindcraft/agent'
import { getWorkbench } from '../workbenchInstance.mjs'
import {
  TERMINAL_DOCK_MODE,
  clampExpandedPref,
  computeDockVisibilityFactors,
  createDockRequestIdFactory,
  decideTerminalEntry,
  dockHeightFor,
  interpretControlResult,
  interpretEnsureResult,
  projectTerminalTabs,
  xtermThemeFor,
} from './terminalDockModel.mjs'

const ENSURE_POLL_LIMIT = 30
const ENSURE_POLL_INTERVAL_MS = 500

export function useTerminalDockController({ adapter, surfaceState, viewportRef, api = window.electronAPI } = {}) {
  if (!adapter) throw new Error('terminal dock controller requires the agent adapter')

  // ---- 状态 ----
  const phase = ref('idle') // idle | ensuring | ready | error
  const viewEpoch = ref(0)
  const visibilityRevision = ref(0)
  const viewState = shallowRef({ terminals: [], activeTerminalId: null })
  const dockError = ref(null) // { code, message }
  const expanded = ref(false)
  // T5：展开高度偏好（设计 8.1——descriptor 唯一持久化的 dock 字段；
  // 布局 store 已由 shell boot 完毕，读取是同步的；写入走 dispatch
  // 自带 300ms debounce + main 侧 schema 复核）
  const savedExpandedPx = ref(readExpandedPref())
  const adapterSnapshot = shallowRef(adapter.getSnapshot?.() || null)

  // T5e（W3）：surfaceState 可能是 Vue 模板已解包的 plain object、程序化
  // 传入的 computed/ref、或 getter 函数（TerminalDockChrome 传
  // () => props.surfaceState 以读到每次渲染的当前值）。统一读成 plain
  // object；读取发生在调用时，保证 watcher/提交拿到最新可见性。
  function readSurfaceState() {
    const raw = typeof surfaceState === 'function'
      ? surfaceState()
      : (surfaceState?.value ?? surfaceState)
    return raw && typeof raw === 'object' ? raw : {}
  }
  function surfaceVisible() {
    return readSurfaceState().visible !== false
  }

  const nextRequestId = createDockRequestIdFactory()
  let disposed = false
  let rafHandle = 0
  let ensureRun = 0

  const mode = computed(() => adapterSnapshot.value?.inputDock?.mode || TERMINAL_DOCK_MODE.CHAT)
  const terminalMode = computed(() => mode.value === TERMINAL_DOCK_MODE.TERMINAL)
  const pickerOpen = computed(() => Boolean(adapterSnapshot.value?.pickerOpen))
  const workspaceKey = computed(() => adapterSnapshot.value?.workspaceContext?.workspaceKey || '')
  // E 线：tab strip 只显示当前项目的会话（每项目独立终端）；切项目即换一组
  const terminalTabs = computed(() => projectTerminalTabs(viewState.value, workspaceKey.value))
  // E 线（最后会话退出自动重建）：终端模式下当前项目最后一个终端退出后自动
  // 重建一个（保持"进入终端模式即有 shell"的语义）。数字 count 只在数量真正
  // 变化时触发 watch——status/标题等更新不会误触发。每 workspace 只自动重建
  // 一次：重建的会话若又被显式关闭，不再打扰（防 spawn 循环）。
  const activeTabCount = computed(() => terminalTabs.value.length)
  let lastAutoRebuildWorkspace = ''
  async function autoRebuildAfterLastExit() {
    if (!terminalMode.value || !workspaceKey.value) return
    if (phase.value !== 'ready' || !viewEpoch.value) return
    if (activeTabCount.value > 0) return
    if (lastAutoRebuildWorkspace === workspaceKey.value) return
    lastAutoRebuildWorkspace = workspaceKey.value
    await newTerminal()
  }
  watch(activeTabCount, count => {
    if (count === 0) autoRebuildAfterLastExit()
  })
  const viewportHeight = computed(() => dockHeightFor(expanded.value, savedExpandedPx.value))

  function readExpandedPref() {
    try {
      // T5e（W2）：store 公共 API 是 getSnapshot + typed op，不用不存在的
      // dispatch/snapshot 别名（此前 optional-chain 到 undefined，持久化
      // 一直是 dead code）。
      return clampExpandedPref(getWorkbench()?.store?.getSnapshot?.()?.layout?.inputDock?.expandedSizePx)
    } catch {
      return clampExpandedPref(null)
    }
  }

  /** 拖拽改展开高度：运行态即时生效 + bounds 重报；persist 时写布局。 */
  function applyExpandedHeight(px, { persist = false } = {}) {
    const clamped = clampExpandedPref(px)
    savedExpandedPx.value = clamped
    if (terminalMode.value) scheduleBounds()
    if (persist) {
      try {
        getWorkbench()?.store?.setInputDockExpandedSize?.(clamped)
      } catch {
        // 布局 store 降级（memory-only）时静默——偏好不持久不阻断拖拽
      }
    }
    return clamped
  }

  // ---- 控制面提交 ----
  function nextRevision() {
    visibilityRevision.value += 1
    return visibilityRevision.value
  }

  function submitVisibility() {
    if (!viewEpoch.value || typeof api?.terminalSetVisibility !== 'function') return
    api.terminalSetVisibility({
      viewEpoch: viewEpoch.value,
      visibilityRevision: nextRevision(),
      factors: computeDockVisibilityFactors({
        surfaceVisible: surfaceVisible(),
        documentVisible: typeof document === 'undefined' || document.visibilityState !== 'hidden',
        mode: mode.value,
        pickerOpen: pickerOpen.value,
      }),
    })
  }

  function submitBounds() {
    if (!viewEpoch.value || typeof api?.terminalSetBounds !== 'function') return
    const el = viewportRef?.value
    if (!el || typeof el.getBoundingClientRect !== 'function') return
    const rect = el.getBoundingClientRect()
    if (rect.width < 2 || rect.height < 2) return
    api.terminalSetBounds({
      viewEpoch: viewEpoch.value,
      visibilityRevision: nextRevision(),
      bounds: {
        x: Math.max(0, Math.round(rect.x)),
        y: Math.max(0, Math.round(rect.y)),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      },
    })
  }

  function scheduleBounds() {
    if (rafHandle) return
    rafHandle = requestAnimationFrame(() => {
      rafHandle = 0
      submitBounds()
    })
  }

  // ---- ensure（设计：只有 ready 后才签发 grant/show/focus） ----
  async function ensureViewReady() {
    const run = ++ensureRun
    phase.value = 'ensuring'
    for (let i = 0; i < ENSURE_POLL_LIMIT; i += 1) {
      if (disposed || run !== ensureRun) return { ok: false, code: 'superseded' }
      let result = null
      try {
        result = await api.terminalEnsureView()
      } catch (err) {
        result = { status: 'error', code: 'ipc-failed', message: String(err?.message || err) }
      }
      const verdict = interpretEnsureResult(result)
      if (verdict.kind === 'ready') {
        if (disposed || run !== ensureRun) return { ok: false, code: 'superseded' }
        viewEpoch.value = verdict.viewEpoch
        phase.value = 'ready'
        return { ok: true }
      }
      if (verdict.kind === 'error') {
        phase.value = 'error'
        dockError.value = { code: verdict.code, message: verdict.message || '' }
        return { ok: false, code: verdict.code }
      }
      await new Promise(resolve => setTimeout(resolve, ENSURE_POLL_INTERVAL_MS))
    }
    phase.value = 'error'
    dockError.value = { code: 'ensure-timeout', message: '' }
    return { ok: false, code: 'ensure-timeout' }
  }

  // ---- 动作 ----
  async function newTerminal() {
    if (!workspaceKey.value) {
      dockError.value = { code: 'no-workspace', message: '' }
      return { ok: false, code: 'no-workspace' }
    }
    const result = await api.terminalNew({ requestId: nextRequestId('term'), workspaceKey: workspaceKey.value })
    const verdict = interpretControlResult(result)
    if (!verdict.ok) {
      dockError.value = { code: verdict.code, message: verdict.message }
      return verdict
    }
    dockError.value = null
    return verdict
  }

  async function enterTerminalMode() {
    dockError.value = null
    // 显式进入终端模式重新武装自动重建护栏（F-E：接下来一次最后会话退出
    // 会再次自动重建）
    lastAutoRebuildWorkspace = ''
    const entry = decideTerminalEntry({ phase: phase.value, terminalCount: terminalTabs.value.length })
    if (entry === 'ensure') {
      const ensured = await ensureViewReady()
      if (!ensured.ok) return ensured
    }
    adapter.setInputDockMode?.(TERMINAL_DOCK_MODE.TERMINAL)
    if (terminalTabs.value.length === 0) await newTerminal()
    submitVisibility()
    scheduleBounds()
    focusView()
    return { ok: true }
  }

  function exitTerminalMode() {
    adapter.setInputDockMode?.(TERMINAL_DOCK_MODE.CHAT)
    // watch(mode) 统一提交可见性（terminalMode=false → main 隐藏 view，不销毁）
  }

  function enterSideAskMode() {
    adapter.setInputDockMode?.(TERMINAL_DOCK_MODE.SIDE_ASK)
    // watch(mode) 统一提交可见性（mode='side_ask' 时 terminalMode=false，隐藏原生终端视图）
  }

  function selectTerminal(terminalId) {
    if (!terminalId) return
    api.terminalSelect({ terminalId: String(terminalId) })
    focusView()
  }

  function killActiveTerminal() {
    // E 线（每项目独立终端）：kill 只针对当前项目的 active——broker 侧按
    // workspaceKey 守卫，防止切项目后 activeTerminalId 仍指向他项目会话时
    // 误杀别人项目的终端（active seam）。
    api.terminalKillActive({ workspaceKey: workspaceKey.value })
  }

  function focusView() {
    if (!viewEpoch.value || typeof api?.terminalFocusView !== 'function') return
    api.terminalFocusView({ viewEpoch: viewEpoch.value })
  }

  function toggleExpanded() {
    expanded.value = !expanded.value
  }

  /** 崩溃/错误后的显式重试：旧 epoch 作废，完整 re-ensure（设计：不自动复活伪装）。 */
  async function retry() {
    viewEpoch.value = 0
    phase.value = 'idle'
    dockError.value = null
    return enterTerminalMode()
  }

  // ---- 订阅与监听 ----
  // E 线（项目关闭回收）：从 adapter 投影的全量 workspaceKeys 集合做 diff
  // ——workspaceKey 从集合消失 = 项目已关闭 → 回收其全部终端（释放
  // per-window 8 上限，broker 侧 reapWorkspace 幂等清空）。只用全量集合
  // （tabs 上限 20 只约束投影体积；关闭 diff 必须覆盖全部打开项目，否则第
  // 21+ 个项目的终端会因从未进投影而永不回收、或因滚出上限被误回收）。
  // 只在终端视图就绪后回收（视图未建则无终端可回收）。
  // F-G：连续缺席 ≥2 次快照才回收——启动/重排瞬间 tabs 短暂为空不误杀
  // 全部项目；计数跨快照保持（knownTabWorkspaces 被重置为空也不丢计数）。
  const REAP_ABSENT_STREAK = 2
  let knownTabWorkspaces = null
  const absentStreaks = new Map()
  function reapClosedWorkspaces(snapshot) {
    const current = new Set(Array.isArray(snapshot?.workspaceKeys) ? snapshot.workspaceKeys : [])
    if (!knownTabWorkspaces) {
      // 首快照只建基线，不裁决（避免把"尚未观测"误判为"已关闭"）
      knownTabWorkspaces = current
      absentStreaks.clear()
      return
    }
    const tracked = new Set([...knownTabWorkspaces, ...absentStreaks.keys()])
    for (const ws of tracked) {
      if (current.has(ws)) absentStreaks.delete(ws)
      else absentStreaks.set(ws, (absentStreaks.get(ws) || 0) + 1)
    }
    if (phase.value === 'ready' && viewEpoch.value && typeof api?.terminalReapWorkspace === 'function') {
      for (const [ws, streak] of absentStreaks) {
        if (streak >= REAP_ABSENT_STREAK) {
          api.terminalReapWorkspace({ workspaceKey: ws })
          absentStreaks.delete(ws)
        }
      }
    }
    knownTabWorkspaces = current
  }

  const unsubscribeAdapter = adapter.subscribe?.(snapshot => {
    adapterSnapshot.value = snapshot
    reapClosedWorkspaces(snapshot)
  })

  const unsubscribeViewState = typeof api?.onTerminalViewState === 'function'
    ? api.onTerminalViewState(payload => {
      viewState.value = {
        terminals: Array.isArray(payload?.terminals) ? payload.terminals : [],
        activeTerminalId: payload?.activeTerminalId || null,
      }
    })
    : null

  const unsubscribeViewError = typeof api?.onTerminalViewError === 'function'
    ? api.onTerminalViewError(payload => {
      viewEpoch.value = 0
      phase.value = 'error'
      dockError.value = {
        code: String(payload?.error?.code || 'view-crashed'),
        message: String(payload?.error?.reason || ''),
      }
    })
    : null

  // 因子任一变化 → 重新提交（revision 单调递增，main 只应用最新）
  watch([mode, pickerOpen, () => readSurfaceState().visible], submitVisibility)
  watch([terminalMode, expanded], () => {
    if (terminalMode.value) scheduleBounds()
  })

  // E 线（每项目独立终端）：切到某项目 → 恢复其终端会话（无则自动建首个）。
  // 只在视图就绪后触发——首次进入终端模式的首建仍由 enterTerminalMode 的
  // decideTerminalEntry 兜底，避免用户在未用过终端前被后台 spawn shell。
  watch(workspaceKey, async ws => {
    if (disposed || !ws || phase.value !== 'ready' || !viewEpoch.value) return
    if (typeof api?.terminalActivateWorkspace !== 'function') return
    try {
      // E 线：仅终端模式下才 autoCreate——chat 模式切项目只恢复已存在的
      // 会话记忆槽，绝不在后台 spawn shell（用户未用过终端前不被惊扰）。
      const result = await api.terminalActivateWorkspace({
        workspaceKey: ws,
        autoCreate: terminalMode.value,
      })
      if (disposed) return
      if (result && result.status === 'error') {
        dockError.value = { code: String(result.code || 'activate-failed'), message: String(result.message || '') }
      }
    } catch {
      // IPC 失败静默——dock 仍在，进入终端模式时再兜底
    }
  })

  function onDocumentVisibility() {
    submitVisibility()
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onDocumentVisibility)
  }

  // ---- T5：主题与代码字体字号推送（控制面，不绑 epoch——main per-window 缓存并 ----
  // 在 view ready 时重放，因此设置时机无需等 ensure）
  const claudeTheme = useClaudeThemeStore()
  const appPrefs = useAppPreferencesStore()
  function pushTheme() {
    if (disposed || typeof api?.terminalSetTheme !== 'function') return
    api.terminalSetTheme({
      theme: {
        ...xtermThemeFor(claudeTheme.theme),
        fontSize: appPrefs.resolvedCodeFontSize,
        fontFamily: appPrefs.resolvedCodeFontFamily,
      },
    })
  }
  watch(
    [() => claudeTheme.theme, () => appPrefs.resolvedCodeFontSize, () => appPrefs.resolvedCodeFontFamily],
    pushTheme,
    { immediate: true },
  )

  // ---- T5：快捷键（设计 7.1，接入全局 shortcut store 唯一监听）----
  // enabled 门控：surface 隐藏/非工作区路由时不截获（设计 336/339：
  // hidden/parked surface 不得拦截快捷键）。xterm 原生 view 聚焦时按键
  // 不进主 renderer——终端输入/Ctrl+C/复制粘贴天然优先（设计 729）。
  // toggle 类必须挡 event.repeat（长按不反复翻转）。
  const shortcutStore = useShortcutStore()
  const shortcutEnabled = () => !disposed && surfaceVisible()
  const unregisterToggle = shortcutStore.register?.('terminal.toggle', event => {
    if (event?.repeat) return
    if (terminalMode.value) exitTerminalMode()
    else enterTerminalMode()
  }, { enabled: shortcutEnabled })
  const unregisterNew = shortcutStore.register?.('terminal.new', event => {
    if (event?.repeat) return
    if (terminalMode.value) {
      newTerminal().then(verdict => { if (verdict?.ok) focusView() })
    } else {
      enterTerminalMode() // 进入语义自带首个终端创建
    }
  }, { enabled: shortcutEnabled })

  let resizeObserver = null
  watch(viewportRef, el => {
    resizeObserver?.disconnect()
    resizeObserver = null
    if (el && typeof ResizeObserver === 'function') {
      resizeObserver = new ResizeObserver(scheduleBounds)
      resizeObserver.observe(el)
    }
  }, { immediate: true })

  onBeforeUnmount(() => {
    disposed = true
    ensureRun += 1
    unsubscribeAdapter?.()
    unsubscribeViewState?.()
    unsubscribeViewError?.()
    unregisterToggle?.()
    unregisterNew?.()
    resizeObserver?.disconnect()
    if (rafHandle) cancelAnimationFrame(rafHandle)
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onDocumentVisibility)
    }
    // 兜底隐藏：surface 卸载（窗口关闭/布局重构）时 native view 不得残留遮挡。
    // T5e（AL6）：因子仍走 computeDockVisibilityFactors 统一计算，不手写。
    if (viewEpoch.value && typeof api?.terminalSetVisibility === 'function') {
      api.terminalSetVisibility({
        viewEpoch: viewEpoch.value,
        visibilityRevision: nextRevision(),
        factors: computeDockVisibilityFactors({
          surfaceVisible: false,
          documentVisible: true,
          mode: TERMINAL_DOCK_MODE.CHAT,
          pickerOpen: false,
        }),
      })
    }
  })

  return {
    phase,
    mode,
    terminalMode,
    terminalTabs,
    dockError,
    expanded,
    viewportHeight,
    workspaceKey,
    enterTerminalMode,
    exitTerminalMode,
    enterSideAskMode,
    selectTerminal,
    killActiveTerminal,
    newTerminal,
    toggleExpanded,
    applyExpandedHeight,
    focusView,
    retry,
    submitVisibility,
    scheduleBounds,
  }
}
