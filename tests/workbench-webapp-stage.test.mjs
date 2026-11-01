import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildFictionalWebappDataset,
  ERP_WORK_VIEW_STATS,
  findFictionalWorkspace,
} from '../src/workbench/webapp/fictionalDataset.mjs'
import {
  currentTaskOf,
  hasPendingProposal,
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
  taskStatusChip,
  taskStatusOf,
  timelineOf,
} from '../src/workbench/webapp/webappStageModel.mjs'
import { validateReportEvidenceRefs } from '../src/workbench/webapp/protocol/reportDocument.mjs'

// ---------------------------------------------------------------------------
// 虚拟数据集自洽
// ---------------------------------------------------------------------------

test('fictional dataset：全部记录过协议归一化且证据引用完整', () => {
  const dataset = buildFictionalWebappDataset()
  assert.equal(dataset.workspaces.length, 2)

  const erp = findFictionalWorkspace(dataset, 'zhijiang-erp')
  assert.ok(erp)
  assert.equal(erp.manifest.displayName, '智匠 ERP')
  assert.match(erp.manifest.startUrl, /^https:\/\/erp-test\.mindcraft\.example\//)
  assert.equal(erp.stage.tasks.length, 3)

  const ops = findFictionalWorkspace(dataset, 'customer-ops')
  assert.ok(ops)
  assert.equal(findFictionalWorkspace(dataset, 'nope'), null)

  for (const entry of dataset.workspaces) {
    for (const [taskId, report] of Object.entries(entry.stage.reports)) {
      assert.equal(report.taskId, taskId)
      assert.deepEqual(validateReportEvidenceRefs(report), [], `${entry.manifest.workspaceId}/${taskId} 证据引用悬空`)
    }
    for (const task of entry.stage.tasks) {
      assert.ok(task.events.length > 0)
      assert.ok(timelineOf(task).events.length === task.events.length)
    }
  }

  // 演示状态：task-001 待确认、task-002 执行中、task-003 / task-101 完成
  assert.equal(taskStatusOf(erp.stage.tasks[0]), 'awaiting')
  assert.equal(taskStatusOf(erp.stage.tasks[1]), 'running')
  assert.equal(taskStatusOf(erp.stage.tasks[2]), 'done')
  assert.equal(taskStatusOf(ops.stage.tasks[0]), 'done')

  assert.equal(ERP_WORK_VIEW_STATS.length, 4)
})

test('fictional dataset：域名全部落在 *.mindcraft.example，不指向真实环境', () => {
  const dataset = buildFictionalWebappDataset()
  for (const entry of dataset.workspaces) {
    assert.match(entry.manifest.startUrl, /mindcraft\.example\//)
    for (const origin of [...entry.manifest.allowedOrigins, ...entry.manifest.ssoOrigins]) {
      assert.match(origin, /^https:\/\/[a-z0-9-]+\.mindcraft\.example$/)
    }
  }
})

// ---------------------------------------------------------------------------
// 舞台模型
// ---------------------------------------------------------------------------

function erpState() {
  return initWebappStageState(findFictionalWorkspace(buildFictionalWebappDataset(), 'zhijiang-erp'))
}

test('initWebappStageState：默认作业模式、抽屉收起、首个任务为当前任务', () => {
  const state = erpState()
  assert.ok(state)
  assert.equal(state.mode, 'work')
  assert.equal(state.drawerOpen, false)
  assert.equal(state.activeTaskId, 'task-001')
  assert.equal(currentTaskOf(state).id, 'task-001')
  assert.equal(initWebappStageState(null), null)

  assert.equal(isStageMode('report'), true)
  assert.equal(isStageMode('chat'), false)
})

test('stageSetMode / stageToggleDrawer / stageSelectTask：互斥模式与抽屉行为', () => {
  const state = erpState()
  const report = stageSetMode(state, 'report')
  assert.equal(report.mode, 'report')
  assert.equal(state.mode, 'work', '原 state 不被变异')
  assert.equal(stageSetMode(state, 'nope').mode, 'work')

  const opened = stageToggleDrawer(state)
  assert.equal(opened.drawerOpen, true)
  assert.equal(stageToggleDrawer(opened, false).drawerOpen, false)
  assert.equal(stageToggleDrawer(state, true).drawerOpen, true)

  // 抽屉选择任务后立即收起
  const picked = stageSelectTask({ ...state, drawerOpen: true }, 'task-002')
  assert.equal(picked.activeTaskId, 'task-002')
  assert.equal(picked.drawerOpen, false)
  // 未知任务 no-op
  assert.equal(stageSelectTask(state, 'task-999'), state)
})

test('stageSubmitComposer：追加用户输入事件、清空草稿、边界 no-op', () => {
  const state = erpState()
  const drafted = stageSetComposerDraft(state, '核对 C-026 的回款计划')
  const submitted = stageSubmitComposer(drafted, {
    text: drafted.composerDraft,
    at: '2026-10-26T10:40:00.000Z',
  })
  assert.equal(submitted.composerDraft, '')
  const task = currentTaskOf(submitted)
  const last = task.events[task.events.length - 1]
  assert.equal(last.kind, 'user-input')
  assert.equal(last.text, '核对 C-026 的回款计划')
  assert.equal(task.events.length, currentTaskOf(state).events.length + 1)

  // 空文本 / 非字符串 no-op
  assert.equal(stageSubmitComposer(state, { text: '   ', at: '2026-10-26T10:40:00.000Z' }), state)
  assert.equal(stageSubmitComposer(state, {}), state)
  // 草稿超长截断
  const long = stageSetComposerDraft(state, 'x'.repeat(3000))
  assert.equal(long.composerDraft.length, 2000)
})

test('stageDecideProposal：确认→报告定稿+任务完成；拒绝同理；无待确认 no-op', () => {
  const state = erpState()
  assert.equal(hasPendingProposal(state), true)

  const confirmed = stageDecideProposal(state, 'confirmed', { at: '2026-10-26T10:41:00.000Z' })
  const report = reportOf(confirmed)
  assert.equal(report.status, 'final')
  assert.equal(report.proposal.status, 'confirmed')
  assert.equal(taskStatusOf(currentTaskOf(confirmed)), 'done')
  const kinds = currentTaskOf(confirmed).events.map(event => event.kind).slice(-2)
  assert.deepEqual(kinds, ['confirmation-decision', 'task-done'])
  assert.equal(hasPendingProposal(confirmed), false)

  const rejected = stageDecideProposal(state, 'rejected', { at: '2026-10-26T10:41:00.000Z' })
  assert.equal(reportOf(rejected).proposal.status, 'rejected')
  assert.equal(taskStatusOf(currentTaskOf(rejected)), 'done')

  // 已决策后再次决策 no-op；非法决策 no-op
  assert.equal(stageDecideProposal(confirmed, 'rejected', { at: '2026-10-26T10:42:00.000Z' }), confirmed)
  assert.equal(stageDecideProposal(state, 'maybe', { at: '2026-10-26T10:42:00.000Z' }), state)
})

test('stageFocusEvidence：切回作业模式并挂起定位引用', () => {
  const state = stageSetMode(erpState(), 'report')
  const focused = stageFocusEvidence(state, 'ev-customers')
  assert.equal(focused.mode, 'work')
  assert.equal(focused.pendingFocus.evidenceId, 'ev-customers')
  assert.equal(focused.pendingFocus.targetRef.anchor, 'customer-list-table')
  // 未知证据 no-op；消费后清空幂等
  assert.equal(stageFocusEvidence(state, 'ev-missing'), state)
  const cleared = stageClearPendingFocus(focused)
  assert.equal(cleared.pendingFocus, null)
  assert.equal(stageClearPendingFocus(cleared), cleared)
})

test('taskStatusChip：结构投影', () => {
  const state = erpState()
  const chip = taskStatusChip(currentTaskOf(state))
  assert.equal(chip.status, 'awaiting')
  assert.equal(chip.subtitle, '任务完成 · 2 个异常 · 3 条草稿待确认')
})
