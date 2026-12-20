'use strict'

/**
 * Codex 面板状态启动恢复编排（SQLite 优先，session-registry JSON 兜底）。
 *
 * 关键契约：回填后的完整状态必须既写回磁盘、也作为 readPanelState 的返回值
 * 交给渲染端。此前 readPanelState 写入 backfill.panelState 后仍返回旧的
 * normalized，渲染端随后保存面板状态时会把刚从 SQLite 恢复出来的项目/会话
 * 覆盖回旧集合，表现为重启后 Codex 项目标签丢失。
 *
 * 依赖注入便于 node 侧用真实 restorePanelState + 临时 DB 做回归测试，不依赖
 * Electron app。
 */
async function restoreCodexPanelStateFromSources({
  state,
  db,
  backfillUserTitlesFromPanelState,
  restorePanelState,
  restorePanelStateFromSessionRegistry,
  persistDb,
  writePanelState,
  registryOptions,
} = {}) {
  let current = state
  let changed = false

  if (db) {
    const titleBackfill = backfillUserTitlesFromPanelState(db, 'codex', current)
    if (titleBackfill?.changed) await persistDb()
    const backfill = restorePanelState(db, 'codex', current)
    if (backfill?.changed) {
      current = backfill.panelState || current
      changed = true
    }
  }

  const jsonBackfill = restorePanelStateFromSessionRegistry('codex', current, registryOptions)
  if (jsonBackfill?.changed) {
    current = jsonBackfill.panelState || current
    changed = true
  }

  if (changed) writePanelState(current)
  return { state: current, changed }
}

module.exports = { restoreCodexPanelStateFromSources }
