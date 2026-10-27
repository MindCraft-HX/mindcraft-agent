/**
 * useWebappWorkspaceController —— webapp 工作区舞台控制器（组合根用）。
 *
 * 职责（V1，交接 §6 第2步）：
 * - 由虚拟数据集初始化单主舞台状态（真实数据 Phase 4 接 Runtime Adapter）；
 * - 暴露舞台操作（模式切换/抽屉/任务选择/输入追加/Proposal 决策/证据定位），
 *   全部委托 webappStageModel 纯函数，本层只管响应式与变更广播；
 * - subscribeChange：adapter 快照广播的唯一通知点（镜像 browserPreview 控制器）。
 *
 * 不直接触碰 IPC/DOM；作业视图的原生 WebContentsView 接线在 W5 由
 * viewport 组合根叠加，控制器保持纯舞台语义。
 */

import { computed, shallowRef } from 'vue'
import {
  buildFictionalWebappDataset,
} from './fictionalDataset.mjs'
import {
  currentTaskOf,
  initWebappStageState,
  isStageMode,
  reportOf,
  stageClearPendingFocus,
  stageDecideProposal,
  stageFocusEvidence,
  stageSelectTask,
  stageSetComposerDraft,
  stageSetMode,
  stageSubmitComposer,
  stageToggleDrawer,
  taskStatusOf,
  timelineOf,
} from './webappStageModel.mjs'
import { parseWebappItemId } from './protocol/workspaceIdentity.mjs'
import {
  migrateWebappCatalogPayload,
  resolveWebappWorkspaceEntry,
  WEBAPP_CATALOG_STORE_KEY,
} from './webappWorkspaceCatalog.mjs'

// 数据集模块级缓存：虚拟种子全局一份（纯函数产物，无共享可变状态）
let datasetCache = null
function fictionalDataset() {
  if (!datasetCache) datasetCache = buildFictionalWebappDataset()
  return datasetCache
}

// 用户目录模块级缓存（settings KV 异步读取；创建对话框写入后调
// refreshWebappCatalogCache 使缓存与存储对齐）
let catalogCache = null
let catalogLoadPromise = null

/** 当前缓存的用户 manifest 目录（拷贝；未加载返回空数组）。 */
export function webappCatalogManifests() {
  return catalogCache ? [...catalogCache] : []
}

/** 使目录缓存失效并重读 settings KV（创建/删除受管应用后调用）。 */
export function refreshWebappCatalogCache(api = (typeof window !== 'undefined' ? window.electronAPI : null)) {
  catalogCache = null
  if (!api?.getSetting) return Promise.resolve([])
  catalogLoadPromise = (async () => {
    let manifests = []
    try {
      manifests = migrateWebappCatalogPayload(await api.getSetting(WEBAPP_CATALOG_STORE_KEY))?.manifests || []
    } catch {
      manifests = []
    }
    catalogCache = manifests
    return [...manifests]
  })()
  return catalogLoadPromise
}

function ensureCatalogLoaded(api) {
  if (catalogCache) return Promise.resolve([...catalogCache])
  if (!api?.getSetting) return Promise.resolve([])
  if (!catalogLoadPromise) void refreshWebappCatalogCache(api)
  return catalogLoadPromise || Promise.resolve([])
}

export function useWebappWorkspaceController({
  itemId,
  api = (typeof window !== 'undefined' ? window.electronAPI : null),
} = {}) {
  const workspaceId = parseWebappItemId(itemId)
  const entry = workspaceId
    ? resolveWebappWorkspaceEntry({
      dataset: fictionalDataset(),
      catalogManifests: webappCatalogManifests(),
      workspaceId,
    })
    : null
  const state = shallowRef(initWebappStageState(entry))
  const ready = computed(() => Boolean(state.value))

  // 虚拟数据集未命中且目录未加载：异步水合（用户创建的工作区首挂路径）
  if (!state.value && workspaceId) {
    void ensureCatalogLoaded(api).then(manifests => {
      if (state.value) return
      const resolved = resolveWebappWorkspaceEntry({
        dataset: fictionalDataset(),
        catalogManifests: manifests,
        workspaceId,
      })
      const hydrated = initWebappStageState(resolved)
      if (hydrated) commit(hydrated)
    })
  }

  const listeners = new Set()
  function emitChange() {
    for (const listener of listeners) listener()
  }
  function commit(next) {
    if (next === state.value) return
    state.value = next
    emitChange()
  }

  // ---- 选择器（供模板直接消费） ----
  const currentTask = computed(() => currentTaskOf(state.value))
  const taskStatus = computed(() => taskStatusOf(currentTask.value))
  const report = computed(() => reportOf(state.value))
  const timeline = computed(() => timelineOf(currentTask.value))

  // ---- 操作（纯模型委托） ----
  function setMode(mode) {
    if (!isStageMode(mode)) return
    commit(stageSetMode(state.value, mode))
  }
  function toggleDrawer(open) {
    commit(stageToggleDrawer(state.value, open))
  }
  function selectTask(taskId) {
    commit(stageSelectTask(state.value, taskId))
  }
  function setDraft(text) {
    commit(stageSetComposerDraft(state.value, text))
  }
  function submitInput() {
    const current = state.value
    commit(stageSubmitComposer(current, {
      text: current.composerDraft,
      at: new Date().toISOString(),
    }))
  }
  function decideProposal(decision) {
    commit(stageDecideProposal(state.value, decision, { at: new Date().toISOString() }))
  }
  function focusEvidence(evidenceId) {
    commit(stageFocusEvidence(state.value, evidenceId))
  }
  function clearPendingFocus() {
    commit(stageClearPendingFocus(state.value))
  }

  return {
    // 身份
    itemId,
    workspaceId,
    ready,
    // 响应式舞台状态与投影
    state,
    currentTask,
    taskStatus,
    report,
    timeline,
    // 操作
    setMode,
    toggleDrawer,
    selectTask,
    setDraft,
    submitInput,
    decideProposal,
    focusEvidence,
    clearPendingFocus,
    // adapter 广播接线
    subscribeChange(listener) {
      if (typeof listener !== 'function') return () => {}
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}
