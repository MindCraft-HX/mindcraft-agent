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
  findFictionalWorkspace,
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

// 数据集模块级缓存：虚拟种子全局一份（纯函数产物，无共享可变状态）
let datasetCache = null
function fictionalDataset() {
  if (!datasetCache) datasetCache = buildFictionalWebappDataset()
  return datasetCache
}

export function useWebappWorkspaceController({ itemId } = {}) {
  const workspaceId = parseWebappItemId(itemId)
  const entry = workspaceId ? findFictionalWorkspace(fictionalDataset(), workspaceId) : null
  const state = shallowRef(initWebappStageState(entry))
  const ready = computed(() => Boolean(state.value))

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
