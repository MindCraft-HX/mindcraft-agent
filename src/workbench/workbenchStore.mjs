/**
 * workbenchStore — Workbench 布局的 renderer 侧唯一 owner（设计
 * docs/workbench-split-and-terminal.md 4.2 / 8.1）。
 *
 * 职责：
 * - 持有当前 layout descriptor（只含 group/item 引用与轻量 UI 状态，不存
 *   messages、文档正文、terminal 输出或 provider session）。
 * - 一切 mutation 经 layoutModel 纯函数完成（单调 revision）。
 * - 持久化走注入的 persistence adapter（生产 = window.electronAPI 的
 *   loadWorkbenchLayout/saveWorkbenchLayout typed 桥）：mutation 后 300ms
 *   debounce 写入；save 携带 { windowInstanceId, revision, layout }，main
 *   侧做 owner/revision 校验。
 * - 降级：无 persistence（浏览器调试）或 load 被拒 → memory-only 'degraded'
 *   状态，布局功能保持可用。
 * - 迟到/失效：stale-revision（main 已有更新 revision，例如 renderer reload
 *   后的旧实例）→ 重新 load 并 rebase，丢弃未落盘的本地改动；stale-window
 *   → 本会话禁用保存，布局继续内存可用。
 *
 * 本模块不依赖 Vue/DOM，可在 node 下纯逻辑测试。UI 层（WorkbenchShell）
 * 在后续边界接线。
 */

import {
  createDefaultLayout,
  normalizeLayout,
  openItem,
  moveItem,
  closeItem,
  hideItem,
  mergeSecondaryGroup,
  resizeGroups,
  setInputDockExpandedSize,
  setSplitMode,
  setAgentSidebarMode,
  SPLIT_MODES,
  PRIMARY_GROUP_ID,
  SECONDARY_GROUP_ID,
} from './layoutModel.mjs'

const DEFAULT_DEBOUNCE_MS = 300

const OPS = {
  open: (layout, [itemId, item, opts]) => openItem(layout, itemId, item, opts),
  move: (layout, [itemId, targetGroupId]) => moveItem(layout, itemId, targetGroupId),
  close: (layout, [itemId]) => closeItem(layout, itemId),
  hide: (layout, [itemId]) => hideItem(layout, itemId),
  mergeSecondary: layout => mergeSecondaryGroup(layout),
  resize: (layout, [primarySize]) => resizeGroups(layout, primarySize),
  setInputDockExpandedSize: (layout, [px]) => setInputDockExpandedSize(layout, px),
  setSplitMode: (layout, [mode]) => setSplitMode(layout, mode),
  setAgentSidebarMode: (layout, [mode]) => setAgentSidebarMode(layout, mode),
}

function sameLayout(a, b) {
  return JSON.stringify(a) === JSON.stringify(b)
}

export function createWorkbenchStore({
  persistence = null,
  debounceMs = DEFAULT_DEBOUNCE_MS,
  scheduler = null,
} = {}) {
  const timers = scheduler || {
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: handle => clearTimeout(handle),
  }

  let status = 'booting' // booting | ready | degraded
  let layout = createDefaultLayout()
  let windowInstanceId = ''
  let dirty = false
  let saveDisabled = false
  let lastSaveError = null
  let saveTimer = null
  let saveInFlight = false
  let bootPromise = null
  // 模块全屏 = 所在 group 临时最大化（整窗接管）；单屏模式（ui.splitMode=single）
  // 持久化在 layout，运行时从 layout+activeGroupId 推导；临时最大化不落盘。
  let maximizedGroupId = null
  const listeners = new Set()

  function snapshot() {
    return {
      status,
      layout,
      windowInstanceId,
      dirty,
      lastSaveError,
      maximizedGroupId,
    }
  }

  function notify() {
    const snap = snapshot()
    for (const listener of [...listeners]) {
      try { listener(snap) } catch (_) { /* listener 故障不影响 store */ }
    }
  }

  function canPersist() {
    return Boolean(persistence) && Boolean(windowInstanceId) && !saveDisabled
  }

  // 持久化单屏模式（双 group）恢复时，整窗展示持久化的 active group；
  // 其余模式/单组布局清空运行时最大化。
  function deriveMaximizedFromLayout(nextLayout) {
    if (nextLayout.groups.length > 1 && nextLayout.ui?.splitMode === SPLIT_MODES.SINGLE) {
      const groupId = nextLayout.activeGroupId
      return nextLayout.groups.some(group => group.id === groupId) ? groupId : PRIMARY_GROUP_ID
    }
    return null
  }

  async function flush() {
    if (saveTimer) {
      timers.clearTimeout(saveTimer)
      saveTimer = null
    }
    if (!dirty || saveInFlight || !canPersist()) return
    saveInFlight = true
    // 捕获发起时的 revision：await 期间若有新 mutation，dirty 保持 true，
    // 完成后会再触发一轮 flush，旧 revision 的晚到响应不会误清 dirty。
    const payload = { windowInstanceId, revision: layout.revision, layout }
    let attemptedRebase = false
    try {
      const result = await persistence.save(payload)
      if (result?.saved) {
        if (layout.revision === payload.revision) dirty = false
        lastSaveError = null
      } else if (result?.reason === 'stale-window') {
        // main 不再承认本窗口实例（不应发生；防御）：禁用保存，布局继续内存可用。
        saveDisabled = true
        lastSaveError = 'stale-window'
      } else if (result?.reason === 'stale-revision' || result?.reason === 'duplicate-revision') {
        // main 已有不落后于我们的 revision（renderer reload 后的旧实例晚到）：
        // 以 main 持久化状态为准 rebase，丢弃未落盘本地改动，禁止旧状态覆盖新布局。
        attemptedRebase = true
        await rebaseFromMain()
      } else {
        // write-failed / invalid-layout / invalid-payload / unauthorized：保留 dirty 待下轮重试。
        lastSaveError = result?.reason || 'unknown'
      }
    } catch (_) {
      lastSaveError = 'save-error'
    } finally {
      saveInFlight = false
    }
    // rebase 失败不自动重试（会 stale-revision 死循环），等下一次 mutation 再救；
    // 仅瞬时写入失败（write-failed/save-error）且仍有脏数据时安排重试。
    if (dirty && canPersist() && !attemptedRebase) scheduleSave()
    notify()
  }

  async function rebaseFromMain() {
    try {
      const result = await persistence.load()
      if (result?.ok) {
        windowInstanceId = typeof result.windowInstanceId === 'string' ? result.windowInstanceId : windowInstanceId
        layout = normalizeLayout(result.layout)
        maximizedGroupId = deriveMaximizedFromLayout(layout)
        dirty = false
        lastSaveError = null
      } else {
        lastSaveError = 'rebase-failed'
      }
    } catch (_) {
      lastSaveError = 'rebase-failed'
    }
  }

  function scheduleSave() {
    if (!canPersist()) return
    if (saveTimer) timers.clearTimeout(saveTimer)
    saveTimer = timers.setTimeout(() => {
      saveTimer = null
      flush()
    }, debounceMs)
  }

  function dispatch(op, args) {
    if (status === 'booting') return snapshot()
    const apply = OPS[op]
    if (!apply) return snapshot()
    const next = apply(layout, args)
    if (sameLayout(next, layout)) {
      // 显式切到 focus/standard（同模式回声）仍需退出临时最大化全屏态。
      if (op === 'setSplitMode' && (args[0] === SPLIT_MODES.FOCUS || args[0] === SPLIT_MODES.STANDARD) && maximizedGroupId) {
        maximizedGroupId = null
        notify()
      }
      return snapshot()
    }
    layout = next
    if (op === 'setSplitMode' && (layout.ui?.splitMode === SPLIT_MODES.FOCUS || layout.ui?.splitMode === SPLIT_MODES.STANDARD)) {
      maximizedGroupId = null
    } else if (maximizedGroupId && (layout.groups.length < 2 || layout.activeGroupId !== maximizedGroupId)) {
      // 最大化自动解除：任何 mutation 把激活归属迁出最大化 group（跨组激活、
      // 最大化组腾空被 merge 等）→ 解除最大化，保证被激活的内容必然可见
      maximizedGroupId = null
    }
    dirty = true
    scheduleSave()
    notify()
    return snapshot()
  }

  return {
    /**
     * 启动：从 main 读取持久化布局；无桥/被拒时降级为 memory-only。
     * 并发调用共享同一次 load（booting 期间 dispatch 静默丢弃——调用方
     * 必须先 await boot() 再 mutation，否则写入会被无声吃掉）。
     */
    async boot() {
      if (status !== 'booting') return snapshot()
      if (!bootPromise) {
        bootPromise = (async () => {
          if (!persistence || typeof persistence.load !== 'function') {
            status = 'degraded'
            return
          }
          try {
            const result = await persistence.load()
            if (result?.ok) {
              windowInstanceId = typeof result.windowInstanceId === 'string' ? result.windowInstanceId : ''
              layout = result.layout ? normalizeLayout(result.layout) : createDefaultLayout()
              maximizedGroupId = deriveMaximizedFromLayout(layout)
              status = 'ready'
            } else {
              status = 'degraded'
            }
          } catch (_) {
            status = 'degraded'
          }
        })()
      }
      await bootPromise
      notify()
      return snapshot()
    },

    open(itemId, item, opts) { return dispatch('open', [itemId, item, opts]) },
    move(itemId, targetGroupId) { return dispatch('move', [itemId, targetGroupId]) },
    close(itemId) { return dispatch('close', [itemId]) },
    hide(itemId) { return dispatch('hide', [itemId]) },
    mergeSecondary() { return dispatch('mergeSecondary', []) },
    resize(primarySize) { return dispatch('resize', [primarySize]) },
    /** T5e：input dock 展开高度偏好持久化（设计 8.1）——typed op 公共入口。 */
    setInputDockExpandedSize(px) { return dispatch('setInputDockExpandedSize', [px]) },
    /**
     * 分屏模式偏好（single/focus/standard）：持久化模式选择。
     * single 时双 group 布局整窗展示 active group（运行时最大化由模式推导），
     * focus/standard 退出单屏最大化；比例记忆见 layoutModel.setSplitMode。
     */
    setSplitMode(mode) {
      if (status === 'booting') return snapshot()
      const apply = OPS.setSplitMode
      if (!apply) return snapshot()
      const next = apply(layout, [mode])
      let changed = false
      if (!sameLayout(next, layout)) {
        layout = next
        dirty = true
        scheduleSave()
        changed = true
      }
      if (layout.groups.length > 1 && layout.ui?.splitMode === SPLIT_MODES.SINGLE) {
        const target = deriveMaximizedFromLayout(layout)
        if (maximizedGroupId !== target) {
          maximizedGroupId = target
          changed = true
        }
      } else if ((layout.ui?.splitMode === SPLIT_MODES.FOCUS || layout.ui?.splitMode === SPLIT_MODES.STANDARD) && maximizedGroupId) {
        maximizedGroupId = null
        changed = true
      } else if (layout.groups.length < 2 && maximizedGroupId) {
        maximizedGroupId = null
        changed = true
      }
      if (changed) notify()
      return snapshot()
    },
    /** Agent 会话侧栏折叠偏好（auto/collapsed/expanded），持久化在 layout.ui。 */
    setAgentSidebarMode(mode) { return dispatch('setAgentSidebarMode', [mode]) },

    /**
     * 模块全屏（临时最大化）：groupId 为 PRIMARY/SECONDARY 时该 group 整窗
     * 接管（另一 group 与 splitter 隐藏，布局不变）；null 退出最大化。
     * 纯运行时状态——不 dirty、不落盘；跨组激活由 dispatch 自动解除。
     */
    setMaximizedGroup(groupId) {
      const next = groupId === PRIMARY_GROUP_ID || groupId === SECONDARY_GROUP_ID ? groupId : null
      if (next === maximizedGroupId) return snapshot()
      maximizedGroupId = next
      notify()
      return snapshot()
    },

    /** 立即写盘（应用退出/窗口关闭前调用）；无脏数据或不可持久化时直接返回。 */
    flush,

    getSnapshot: snapshot,

    subscribe(listener) {
      if (typeof listener !== 'function') return () => {}
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}
