import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { ref } from 'vue'
import { createRequire } from 'node:module'

import {
  AGENT_SIDEBAR_MODES,
  FOCUS_SPLIT_MAX_PRIMARY,
  FOCUS_SPLIT_MIN_PRIMARY,
  FOCUS_SPLIT_PRIMARY_SIZE,
  PRIMARY_GROUP_ID,
  SECONDARY_GROUP_ID,
  STANDARD_SPLIT_PRIMARY_SIZE,
  WORKBENCH_LAYOUT_VERSION,
  createDefaultLayout,
  effectiveSplitMode,
  isFocusSplitActive,
  moveItem,
  normalizeLayout,
  openItem,
  resizeGroups,
  setAgentSidebarMode,
  setSplitMode,
} from '../src/workbench/layoutModel.mjs'
import { createWorkbenchStore } from '../src/workbench/workbenchStore.mjs'
import {
  cycleSplitModeCommand,
  setSplitModeCommand,
  splitterSizesAfterDrag,
} from '../src/workbench/workbenchShellModel.mjs'
import { createWorkbenchNavigationAdapter } from '../src/workbench/workbenchNavigationAdapter.mjs'
import { setWorkbenchNotifier } from '../src/workbench/workbenchNotices.mjs'
import {
  DOCUMENT_HOME_ITEM_ID,
  WEB_PREVIEW_ITEM_ID,
} from '../src/workbench/workbenchRegistry.mjs'
import { normalizeSurfaceState } from '../packages/agent/src/workbench/surfaceState.mjs'
import { useBrowserPreviewController } from '../src/workbench/preview/useBrowserPreviewController.js'
import {
  checkStyle,
  checkTemplate,
  loadLocales,
  loadSfc,
  read,
  renderComponent,
  textOf,
} from './helpers/sfc-ssr.mjs'

const ROOT = path.resolve(import.meta.dirname, '..')
const require = createRequire(import.meta.url)
const { parse, compileScript, compileTemplate } = require('vue/compiler-sfc')
const locales = loadLocales()

const DOC = { type: 'document-home', singleton: true }
const PREVIEW = { type: 'web-preview', singleton: true }
const CHAT = { type: 'chat', singleton: true }

let intentSeq = 0
function intent(partial) {
  return { requestId: `focus-${Date.now()}-${++intentSeq}`, source: 'test', ...partial }
}

test('v4 default layout is single-screen agent with explicit persisted single mode', () => {
  const layout = createDefaultLayout()
  assert.equal(layout.version, WORKBENCH_LAYOUT_VERSION)
  assert.equal(WORKBENCH_LAYOUT_VERSION, 4)
  assert.equal(layout.groups.length, 1)
  assert.deepEqual(layout.groups[0].itemIds, ['agent:codehub'])
  assert.equal(layout.activeGroupId, PRIMARY_GROUP_ID)
  assert.deepEqual(layout.ui, {
    splitMode: 'single',
    agentSidebar: AGENT_SIDEBAR_MODES.AUTO,
    manualRatio: false,
  })
  assert.equal(effectiveSplitMode(layout), 'single')
  assert.equal(isFocusSplitActive(layout), false)
})

test('opening document or browser beside from single enters focus 30/70; chat keeps standard 50/50', () => {
  const docLayout = openItem(createDefaultLayout(), DOCUMENT_HOME_ITEM_ID, DOC, { target: 'beside' })
  assert.equal(docLayout.groups.length, 2)
  assert.equal(docLayout.ui.splitMode, 'focus')
  assert.equal(docLayout.groups[0].size, FOCUS_SPLIT_PRIMARY_SIZE)
  assert.ok(Math.abs(docLayout.groups[1].size - 0.7) < 1e-9)
  assert.equal(effectiveSplitMode(docLayout), 'focus')
  assert.equal(isFocusSplitActive(docLayout), true)

  const previewLayout = openItem(createDefaultLayout(), WEB_PREVIEW_ITEM_ID, PREVIEW, { target: 'beside' })
  assert.equal(previewLayout.ui.splitMode, 'focus')
  assert.equal(previewLayout.groups[0].size, 0.3)
  assert.equal(previewLayout.groups[1].size, 0.7)
  assert.equal(effectiveSplitMode(previewLayout), 'focus')

  const chatLayout = openItem(createDefaultLayout(), 'chat:simple', CHAT, { target: 'beside' })
  assert.equal(chatLayout.ui.splitMode, 'standard')
  assert.equal(chatLayout.groups[0].size, STANDARD_SPLIT_PRIMARY_SIZE)
  assert.equal(chatLayout.groups[1].size, 0.5)
  assert.equal(effectiveSplitMode(chatLayout), 'standard')
})

test('explicit mode governs ratios (no item-type inference); manual ratio is remembered across mode switches', () => {
  let layout = openItem(createDefaultLayout(), WEB_PREVIEW_ITEM_ID, PREVIEW, { target: 'beside' })
  assert.equal(layout.ui.splitMode, 'focus')
  assert.equal(layout.groups[0].size, 0.3)

  // 标准分屏下打开/激活文档不会自动跳回专注分栏
  layout = setSplitMode(layout, 'standard')
  assert.equal(layout.ui.splitMode, 'standard')
  assert.equal(layout.groups[0].size, 0.5)
  layout = openItem(layout, DOCUMENT_HOME_ITEM_ID, DOC, { target: 'beside' })
  assert.equal(layout.ui.splitMode, 'standard')
  assert.equal(layout.groups[0].size, 0.5)
  layout = openItem(layout, WEB_PREVIEW_ITEM_ID, PREVIEW, { target: 'active' })
  assert.equal(layout.ui.splitMode, 'standard')
  assert.equal(layout.groups[0].size, 0.5)

  // 显式专注分栏后切 tab 不再自动切回标准分屏
  layout = setSplitMode(layout, 'focus')
  assert.equal(layout.groups[0].size, 0.3)
  layout = openItem(layout, 'chat:simple', CHAT, { target: 'beside' })
  assert.equal(layout.ui.splitMode, 'focus')
  assert.equal(layout.groups[0].size, 0.3)

  // 手动拖拽：专注分栏范围 15%–75%
  const draggedLow = resizeGroups(layout, 0.02)
  assert.equal(draggedLow.groups[0].size, FOCUS_SPLIT_MIN_PRIMARY)
  assert.equal(draggedLow.ui.manualRatio, true)
  const draggedHigh = resizeGroups(layout, 0.99)
  assert.equal(draggedHigh.groups[0].size, FOCUS_SPLIT_MAX_PRIMARY)

  const manual = resizeGroups(layout, 0.42)
  assert.equal(manual.groups[0].size, 0.42)
  assert.equal(manual.ui.manualRatio, true)
  // 手动值之后切 tab / 重新规范化 / 切单屏再切回分屏都保留（模式与比例分开记忆）
  const toChat = openItem(manual, 'chat:simple', CHAT, { target: 'active' })
  assert.equal(toChat.groups[0].size, 0.42)
  const roundtrip = normalizeLayout(JSON.parse(JSON.stringify(manual)))
  assert.equal(roundtrip.groups[0].size, 0.42)
  assert.equal(roundtrip.ui.manualRatio, true)
  const single = setSplitMode(manual, 'single')
  assert.equal(single.ui.splitMode, 'single')
  assert.equal(single.groups[0].size, 0.42)
  assert.equal(single.ui.manualRatio, true)
  const backFocus = setSplitMode(single, 'focus')
  assert.equal(backFocus.groups[0].size, 0.42)
  const backStandard = setSplitMode(single, 'standard')
  assert.equal(backStandard.groups[0].size, 0.42)
  const reopened = openItem(backStandard, DOCUMENT_HOME_ITEM_ID, DOC, { target: 'active' })
  assert.equal(reopened.groups[0].size, 0.42)
})

test('standard split keeps the legacy 20%–80% drag band and single pane is unaffected', () => {
  let layout = openItem(createDefaultLayout(), 'chat:simple', CHAT, { target: 'beside' })
  const low = resizeGroups(layout, 0.01)
  assert.equal(low.groups[0].size, 0.2)
  const high = resizeGroups(layout, 0.99)
  assert.equal(high.groups[0].size, 0.8)

  const single = createDefaultLayout()
  assert.equal(single.groups[0].size, 1)
  assert.equal(effectiveSplitMode(single), 'single')
  assert.equal(isFocusSplitActive(single), false)
  assert.equal(effectiveSplitMode(layout, { maximizedGroupId: SECONDARY_GROUP_ID }), 'single')
  assert.equal(isFocusSplitActive(layout, { maximizedGroupId: SECONDARY_GROUP_ID }), false)
})

test('v1/v2/v3 payloads migrate to v4: legacy secondary never auto-enters focus; explicit choices restore', () => {
  const v2Payload = (primarySize, secondarySize, itemId = DOCUMENT_HOME_ITEM_ID, item = DOC) => ({
    version: 2,
    revision: 4,
    activeGroupId: SECONDARY_GROUP_ID,
    groups: [
      { id: PRIMARY_GROUP_ID, size: primarySize, activeItemId: 'agent:codehub', itemIds: ['agent:codehub'] },
      { id: SECONDARY_GROUP_ID, size: secondarySize, activeItemId: itemId, itemIds: [itemId] },
    ],
    items: {
      'agent:codehub': { type: 'agent', singleton: true },
      [itemId]: item,
    },
    inputDock: { expandedSizePx: 420 },
  })

  // v1 旧默认 0.62/0.38 + 文档：迁移 50/50 标准分屏（绝不因文档自动专注/收起侧栏）
  const v1Payload = { ...v2Payload(0.62, 0.38), version: 1 }
  const legacy = normalizeLayout(v1Payload)
  assert.equal(legacy.version, 4)
  assert.equal(legacy.ui.splitMode, 'standard')
  assert.equal(legacy.ui.manualRatio, false)
  assert.equal(legacy.groups[0].size, 0.5)
  assert.equal(legacy.groups[1].size, 0.5)
  assert.equal(effectiveSplitMode(legacy), 'standard')
  assert.equal(isFocusSplitActive(legacy), false)

  // v2 旧默认 50/50 + 文档：标准分屏 50/50，不再自动 30/70
  const oldDefaultDoc = normalizeLayout(v2Payload(0.5, 0.5))
  assert.equal(oldDefaultDoc.version, 4)
  assert.equal(oldDefaultDoc.ui.splitMode, 'standard')
  assert.equal(oldDefaultDoc.groups[0].size, 0.5)
  assert.equal(oldDefaultDoc.groups[1].size, 0.5)
  assert.equal(isFocusSplitActive(oldDefaultDoc), false)

  // 旧版本里手动拖过的非 50/50 比例：保留值并标记 manualRatio，但不推断专注模式
  const oldManualDoc = normalizeLayout(v2Payload(0.62, 0.38))
  assert.equal(oldManualDoc.version, 4)
  assert.equal(oldManualDoc.ui.splitMode, 'standard')
  assert.equal(oldManualDoc.groups[0].size, 0.62)
  assert.equal(oldManualDoc.groups[1].size, 0.38)
  assert.equal(oldManualDoc.ui.manualRatio, true)
  assert.equal(isFocusSplitActive(oldManualDoc), false)

  // v3 auto（上一版按 secondary 内容自动推断）迁移为显式标准分屏，不自动进入专注分栏
  const v3AutoDoc = normalizeLayout({
    ...v2Payload(0.3, 0.7),
    version: 3,
    ui: { splitMode: 'auto', agentSidebar: 'auto', manualRatio: false },
  })
  assert.equal(v3AutoDoc.version, 4)
  assert.equal(v3AutoDoc.ui.splitMode, 'standard')
  assert.equal(v3AutoDoc.groups[0].size, 0.5)
  assert.equal(v3AutoDoc.groups[1].size, 0.5)
  assert.equal(isFocusSplitActive(v3AutoDoc), false)

  // v3/v4 显式专注分栏（用户选择）恢复完整 ui 与比例/侧栏记忆
  const persisted = {
    ...v2Payload(0.4, 0.6),
    version: 4,
    ui: { splitMode: 'focus', agentSidebar: 'collapsed', manualRatio: true },
  }
  const restored = normalizeLayout(persisted)
  assert.deepEqual(restored.ui, { splitMode: 'focus', agentSidebar: 'collapsed', manualRatio: true })
  assert.equal(restored.groups[0].size, 0.4)
  assert.equal(effectiveSplitMode(restored), 'focus')

  // 显式单屏模式（双 group）恢复时保留比例与会话侧栏偏好
  const singleRestored = normalizeLayout({
    ...v2Payload(0.4, 0.6),
    version: 4,
    ui: { splitMode: 'single', agentSidebar: 'expanded', manualRatio: true },
  })
  assert.equal(singleRestored.ui.splitMode, 'single')
  assert.equal(singleRestored.ui.agentSidebar, 'expanded')
  assert.equal(singleRestored.groups[0].size, 0.4)
  assert.equal(effectiveSplitMode(singleRestored), 'single')
  assert.equal(isFocusSplitActive(singleRestored), false)

  // 单组旧布局默认单屏
  const singleGroup = normalizeLayout({
    version: 1,
    revision: 1,
    activeGroupId: PRIMARY_GROUP_ID,
    groups: [{ id: PRIMARY_GROUP_ID, size: 1, activeItemId: 'agent:codehub', itemIds: ['agent:codehub'] }],
    items: { 'agent:codehub': { type: 'agent', singleton: true } },
  })
  assert.equal(singleGroup.ui.splitMode, 'single')
  assert.equal(isFocusSplitActive(singleGroup), false)

  // 非法 ui 字段回落：有 secondary 时标准分屏，不推断专注
  const invalidUi = normalizeLayout({ ...v2Payload(0.5, 0.5), version: 3, ui: { splitMode: 'bogus', agentSidebar: 'x' } })
  assert.deepEqual(invalidUi.ui, { splitMode: 'standard', agentSidebar: 'auto', manualRatio: false })
})

test('setSplitMode / setAgentSidebarMode are pure, typed and persisted through the store', async () => {
  let layout = openItem(createDefaultLayout(), DOCUMENT_HOME_ITEM_ID, DOC, { target: 'beside' })
  assert.equal(layout.ui.splitMode, 'focus')

  const standard = setSplitMode(layout, 'standard')
  assert.equal(standard.ui.splitMode, 'standard')
  assert.equal(standard.groups[0].size, 0.5)
  assert.equal(effectiveSplitMode(standard), 'standard')
  // 显式 standard 后即使文档仍激活也保持标准分屏
  const docEcho = openItem(standard, DOCUMENT_HOME_ITEM_ID, DOC, { target: 'active' })
  assert.equal(docEcho.groups[0].size, 0.5)
  assert.equal(docEcho.ui.splitMode, 'standard')

  const focus = setSplitMode(standard, 'focus')
  assert.equal(focus.ui.splitMode, 'focus')
  assert.equal(focus.groups[0].size, 0.3)
  // 已经是同样的焦点比例 → no-op（不 bump revision）
  const focusEcho = setSplitMode(focus, 'focus')
  assert.deepEqual(focusEcho, focus)
  assert.equal(focusEcho.revision, focus.revision)

  // 单屏只切模式、不改比例；单组布局不能切到 focus/standard
  const single = setSplitMode(focus, 'single')
  assert.equal(single.ui.splitMode, 'single')
  assert.equal(single.groups[0].size, 0.3)
  assert.equal(single.ui.manualRatio, false)
  assert.equal(effectiveSplitMode(single), 'single')
  assert.deepEqual(setSplitMode(createDefaultLayout(), 'focus'), createDefaultLayout())

  const collapsed = setAgentSidebarMode(layout, 'collapsed')
  assert.equal(collapsed.ui.agentSidebar, 'collapsed')
  const collapsedEcho = setAgentSidebarMode(collapsed, 'collapsed')
  assert.deepEqual(collapsedEcho, collapsed)
  assert.equal(collapsedEcho.revision, collapsed.revision)
  assert.deepEqual(setAgentSidebarMode(layout, 'bad'), normalizeLayout(layout))

  // store 持久化：debounce 后 payload 含 ui，no-op 不写盘
  const saves = []
  const persistence = {
    async load() { return { ok: true, windowInstanceId: 'win-focus', layout: null } },
    async save(payload) { saves.push(payload); return { saved: true, layout: payload.layout } },
  }
  const store = createWorkbenchStore({ persistence, debounceMs: 0 })
  await store.boot()
  store.open(DOCUMENT_HOME_ITEM_ID, DOC, { target: 'beside' })
  store.setSplitMode('standard')
  store.setAgentSidebarMode('expanded')
  store.flush()
  await new Promise(resolve => setTimeout(resolve, 0))
  await Promise.resolve()
  assert.equal(saves.length, 1)
  assert.equal(saves[0].layout.ui.splitMode, 'standard')
  assert.equal(saves[0].layout.ui.agentSidebar, 'expanded')
  assert.equal(saves[0].layout.version, 4)
  assert.equal(store.getSnapshot().dirty, false)

  const before = saves.length
  store.setAgentSidebarMode('expanded') // no-op
  store.flush()
  await Promise.resolve()
  assert.equal(saves.length, before)
})

test('single-screen mode persists mode, group ratios and sidebar state separately across restarts', async () => {
  const saves = []
  const persistence = {
    async load() { return { ok: true, windowInstanceId: 'win-single', layout: null } },
    async save(payload) { saves.push(payload); return { saved: true, layout: payload.layout } },
  }
  const store = createWorkbenchStore({ persistence, debounceMs: 0 })
  const fresh = await store.boot()
  assert.equal(fresh.layout.groups.length, 1)
  assert.equal(fresh.layout.ui.splitMode, 'single')
  assert.equal(fresh.maximizedGroupId, null)

  store.open(DOCUMENT_HOME_ITEM_ID, DOC, { target: 'beside' })
  store.resize(0.4) // manual ratio in focus mode
  store.setAgentSidebarMode('collapsed')
  store.setSplitMode('single')
  let snap = store.getSnapshot()
  assert.equal(snap.layout.ui.splitMode, 'single')
  assert.equal(snap.layout.ui.agentSidebar, 'collapsed')
  assert.equal(snap.layout.groups[0].size, 0.4)
  assert.equal(snap.layout.ui.manualRatio, true)
  assert.equal(snap.maximizedGroupId, SECONDARY_GROUP_ID)
  assert.equal(effectiveSplitMode(snap.layout, { maximizedGroupId: snap.maximizedGroupId }), 'single')
  store.flush()
  await new Promise(resolve => setTimeout(resolve, 0))
  await Promise.resolve()
  assert.equal(saves.length, 1)
  assert.equal(saves[0].layout.ui.splitMode, 'single')

  const persisted = JSON.parse(JSON.stringify(saves[0].layout))
  const store2 = createWorkbenchStore({
    persistence: {
      async load() { return { ok: true, windowInstanceId: 'win-single-2', layout: persisted } },
      async save() { return { saved: true } },
    },
    debounceMs: 0,
  })
  const restored = await store2.boot()
  assert.equal(restored.layout.ui.splitMode, 'single')
  assert.equal(restored.layout.ui.agentSidebar, 'collapsed')
  assert.equal(restored.layout.groups[0].size, 0.4)
  assert.equal(restored.maximizedGroupId, SECONDARY_GROUP_ID)
  assert.equal(effectiveSplitMode(restored.layout, { maximizedGroupId: restored.maximizedGroupId }), 'single')
  assert.equal(isFocusSplitActive(restored.layout, { maximizedGroupId: restored.maximizedGroupId }), false)

  // 切回专注分栏：退出单屏最大化，保留手动比例与侧栏偏好
  store2.setSplitMode('focus')
  snap = store2.getSnapshot()
  assert.equal(snap.layout.ui.splitMode, 'focus')
  assert.equal(snap.layout.groups[0].size, 0.4)
  assert.equal(snap.layout.ui.manualRatio, true)
  assert.equal(snap.layout.ui.agentSidebar, 'collapsed')
  assert.equal(snap.maximizedGroupId, null)
  assert.equal(effectiveSplitMode(snap.layout), 'focus')
})

test('splitter drag math supports focus 15%–75% band while keeping default standard band', () => {
  // 默认标准分屏（既有断言保持）
  assert.ok(Math.abs(splitterSizesAfterDrag(0.5, -500, 1000) - 0.32) < 1e-9)
  assert.ok(Math.abs(splitterSizesAfterDrag(0.5, 500, 1000) - 0.68) < 1e-9)
  // 专注分栏：minPx=0 让 15%–75% 在任意容器宽度生效
  const focusBand = { minPx: 0, minRatio: FOCUS_SPLIT_MIN_PRIMARY, maxRatio: FOCUS_SPLIT_MAX_PRIMARY }
  assert.equal(splitterSizesAfterDrag(0.3, -10000, 1000, focusBand), 0.15)
  assert.equal(splitterSizesAfterDrag(0.3, 10000, 1000, focusBand), 0.75)
  assert.ok(Math.abs(splitterSizesAfterDrag(0.3, 100, 1000, focusBand) - 0.4) < 1e-9)
})

test('setSplitModeCommand selects three modes directly and cycleSplitModeCommand keeps cycling', async () => {
  const store = createWorkbenchStore({ persistence: null })
  await store.boot()
  store.open(DOCUMENT_HOME_ITEM_ID, DOC, { target: 'beside' })
  let layout = store.getSnapshot().layout
  assert.equal(effectiveSplitMode(layout), 'focus')

  // 分段控件直选：standard（退出任何临时最大化）
  let result = setSplitModeCommand({ store, layout, mode: 'standard' })
  assert.deepEqual(result, { status: 'selected', mode: 'standard' })
  layout = store.getSnapshot().layout
  assert.equal(layout.ui.splitMode, 'standard')
  assert.equal(layout.groups[0].size, 0.5)
  assert.equal(setSplitModeCommand({ store, layout, mode: 'nope' }).status, 'rejected')
  assert.equal(setSplitModeCommand({ store, layout: createDefaultLayout(), mode: 'focus' }).reason, 'no-secondary')

  // standard → single（显式持久化单屏；双 group 整窗展示 active group）
  result = cycleSplitModeCommand({ store, layout, maximizedGroupId: store.getSnapshot().maximizedGroupId })
  assert.deepEqual(result, { status: 'toggled', mode: 'single' })
  assert.equal(store.getSnapshot().maximizedGroupId, SECONDARY_GROUP_ID)
  layout = store.getSnapshot().layout
  assert.equal(layout.ui.splitMode, 'single')
  assert.equal(layout.groups.length, 2)
  assert.equal(effectiveSplitMode(layout, { maximizedGroupId: store.getSnapshot().maximizedGroupId }), 'single')

  // single → focus（退出最大化 + 显式 focus 30/70）
  result = cycleSplitModeCommand({ store, layout, maximizedGroupId: store.getSnapshot().maximizedGroupId })
  assert.deepEqual(result, { status: 'toggled', mode: 'focus' })
  layout = store.getSnapshot().layout
  assert.equal(store.getSnapshot().maximizedGroupId, null)
  assert.equal(layout.ui.splitMode, 'focus')
  assert.equal(layout.groups[0].size, 0.3)

  // 单组布局无语义可切
  assert.deepEqual(
    cycleSplitModeCommand({ store, layout: createDefaultLayout(), maximizedGroupId: null }),
    { status: 'noop', mode: 'single' },
  )
})

test('navigation opens document/browser on the right with 30/70 and moves existing primary module to secondary', async () => {
  setWorkbenchNotifier(() => {})
  try {
    const store = createWorkbenchStore({ persistence: null })
    const adapter = createWorkbenchNavigationAdapter({ router: { async push() {} }, store })

    // 导航打开文档（legacy 占位 entry，beside）：落 secondary + 30/70
    await adapter.dispatch(intent({
      type: 'open-document',
      resourceId: 'legacy://document-viewer',
      target: 'beside',
    }))
    let layout = store.getSnapshot().layout
    assert.equal(layout.ui.splitMode, 'focus')
    assert.deepEqual(layout.groups[1].itemIds, [DOCUMENT_HOME_ITEM_ID])
    assert.equal(layout.groups[0].size, 0.3)
    assert.equal(layout.groups[1].size, 0.7)

    // 浏览器带 URL：右侧 + 专注比例
    await adapter.dispatch(intent({
      type: 'open-preview',
      target: 'beside',
      url: 'https://example.com/focus',
    }))
    layout = store.getSnapshot().layout
    assert.ok(layout.groups[1].itemIds.includes(WEB_PREVIEW_ITEM_ID))
    assert.equal(layout.groups[0].size, 0.3)

    // 文档在 primary（整屏）时真实文件打开：默认移到右侧并套用 30/70
    const store2 = createWorkbenchStore({ persistence: null })
    const adapter2 = createWorkbenchNavigationAdapter({ router: { async push() {} }, store: store2 })
    await store2.boot()
    store2.open(DOCUMENT_HOME_ITEM_ID, DOC, { target: 'active' })
    let primaryLayout = store2.getSnapshot().layout
    assert.equal(primaryLayout.groups.length, 1)
    assert.ok(primaryLayout.groups[0].itemIds.includes(DOCUMENT_HOME_ITEM_ID))
    await adapter2.dispatch(intent({
      type: 'open-document',
      resourceId: 'D:/repo/README.md',
      target: 'active',
    }))
    primaryLayout = store2.getSnapshot().layout
    assert.equal(primaryLayout.groups.length, 2)
    assert.equal(primaryLayout.ui.splitMode, 'focus')
    assert.deepEqual(primaryLayout.groups[1].itemIds, [DOCUMENT_HOME_ITEM_ID])
    assert.equal(primaryLayout.groups[0].size, 0.3)
    assert.equal(primaryLayout.groups[1].size, 0.7)

    // 默认单屏打开普通对话（beside）进入标准分屏 50/50
    const store3 = createWorkbenchStore({ persistence: null })
    const adapter3 = createWorkbenchNavigationAdapter({ router: { async push() {} }, store: store3 })
    await store3.boot()
    await adapter3.dispatch(intent({ type: 'focus-chat', target: 'beside' }))
    const chatLayout = store3.getSnapshot().layout
    assert.equal(chatLayout.ui.splitMode, 'standard')
    assert.equal(chatLayout.groups[0].size, 0.5)
  } finally {
    setWorkbenchNotifier(null)
  }
})

test('surfaceState carries optional focusSplit/sidebarMode/singlePane hints without changing legacy shape', () => {
  assert.deepEqual(normalizeSurfaceState(), { visible: true, active: true, groupId: 'route' })
  assert.deepEqual(normalizeSurfaceState({ visible: false, active: true, groupId: 'secondary' }), {
    visible: false,
    active: false,
    groupId: 'secondary',
  })
  assert.deepEqual(normalizeSurfaceState({
    visible: true, active: true, groupId: 'group-primary', focusSplit: true, sidebarMode: 'collapsed',
  }), {
    visible: true,
    active: true,
    groupId: 'group-primary',
    focusSplit: true,
    sidebarMode: 'collapsed',
  })
  assert.deepEqual(normalizeSurfaceState({
    visible: true, active: true, groupId: 'group-primary', singlePane: true,
  }), {
    visible: true,
    active: true,
    groupId: 'group-primary',
    singlePane: true,
  })
  const sanitized = normalizeSurfaceState({ focusSplit: 'yes', singlePane: 'yes', sidebarMode: 'bogus' })
  assert.equal(sanitized.focusSplit, undefined)
  assert.equal(sanitized.singlePane, undefined)
  assert.equal(sanitized.sidebarMode, undefined)
})

test('WorkbenchShell/Tabs/AgentSurface/CodeHub wire three-mode UI + single-pane width without host leaks', () => {
  const shell = read('src/components/workbench/WorkbenchShell.vue')
  const tabs = read('src/components/workbench/WorkbenchTabs.vue')
  const group = read('src/components/workbench/WorkbenchGroup.vue')
  const agentSurface = read('src/components/workbench/AgentSurface.vue')
  const codeHub = read('packages/agent/src/components/codeHub/index.vue')
  const agentAdapter = read('packages/agent/src/workbench/agentAdapter.mjs')

  // shell：三段模式直选/专注范围/UI provide；沿用既有 workbench 契约
  assert.match(shell, /effectiveSplitMode\(snapshot\.value\.layout/)
  assert.match(shell, /setSplitModeCommand\(\{ store, layout: snapshot\.value\.layout, mode \}\)/)
  assert.match(shell, /provide\(WORKBENCH_UI_INJECT_KEY, computed\(\(\) => \{/)
  assert.match(shell, /focusSplit: isFocusSplitActive\(layout, \{ maximizedGroupId: maximizedGroupId\.value \}\) && !narrowParked\.value/)
  assert.match(shell, /singlePane: splitMode\.value === SPLIT_MODES\.SINGLE \|\| narrowParked\.value/)
  assert.match(shell, /minPx: 0, minRatio: FOCUS_SPLIT_MIN_PRIMARY, maxRatio: FOCUS_SPLIT_MAX_PRIMARY/)
  assert.match(shell, /:split-mode="modeControlFor\(PRIMARY_GROUP_ID\)"/)
  assert.match(shell, /:split-mode="modeControlFor\(SECONDARY_GROUP_ID\)"/)
  assert.match(shell, /@select-split-mode="onSelectSplitMode"/)
  assert.match(shell, /data-testid="workbench-splitter"/)
  assert.doesNotMatch(shell, /data-testid="workbench-split-mode-toggle"/) // testid lives in Tabs
  assert.match(tabs, /class="wb-split-mode-switch"/)
  assert.match(tabs, /data-testid="workbench-split-mode-toggle"/)
  assert.match(tabs, /:data-testid="`workbench-split-mode-\$\{option\.id\}`"/)
  assert.match(tabs, /@click\.stop="onSelectSplitMode\(option\.id\)"/)
  assert.match(tabs, /role="group"/)
  assert.doesNotMatch(tabs, /wb-tab-split-mode/)
  assert.match(group, /:split-mode="splitMode"[\s\S]*@select-split-mode="mode => emit\('select-split-mode', mode\)"/)
  assert.doesNotMatch(shell, /from\s+['"][^'"]*(?:packages\/agent|@mindcraft\/agent)/)

  // AgentSurface: host store UI → CodeHub surfaceState；侧栏偏好回写 store
  assert.match(agentSurface, /inject\(WORKBENCH_UI_INJECT_KEY, null\)/)
  assert.match(agentSurface, /focusSplit: Boolean\(workbenchUi\?\.value\?\.focusSplit\)/)
  assert.match(agentSurface, /sidebarMode: workbenchUi\?\.value\?\.agentSidebar \|\| 'auto'/)
  assert.match(agentSurface, /singlePane: Boolean\(workbenchUi\?\.value\?\.singlePane\)/)
  assert.match(agentSurface, /store\.setAgentSidebarMode\(mode\)/)
  assert.match(agentSurface, /@update-agent-sidebar-mode="onAgentSidebarModeChange"/)

  // CodeHub/agent 公共件不碰 host store；只经 provide/prop 契约
  assert.doesNotMatch(codeHub, /src\/workbench|useWorkbenchStore/)
  assert.match(codeHub, /defineEmits\(\['update-agent-sidebar-mode'\]\)/)
  assert.match(codeHub, /provide\('codehubSetAgentSidebarMode'/)
  assert.doesNotMatch(agentAdapter, /localStorage|src\/workbench/)
})

test('persisted single mode derives full-window visibility across narrow-park/restart (single-screen regression)', () => {
  const shell = read('src/components/workbench/WorkbenchShell.vue')
  const store = read('src/workbench/workbenchStore.mjs')
  // 单屏模式即使窄屏 parked 清除了运行时最大化，仍由 layout.ui 推导整窗 group；
  // 窄屏时让位给 primary，窗口恢复后回到持久化的 active group 单屏。
  assert.match(shell, /if \(narrowParked\.value\) return null/)
  assert.match(shell, /if \(layout\.groups\.length > 1 && layout\.ui\?\.splitMode === SPLIT_MODES\.SINGLE\) \{/)
  assert.match(shell, /return layout\.activeGroupId === SECONDARY_GROUP_ID \? SECONDARY_GROUP_ID : PRIMARY_GROUP_ID/)
  assert.match(store, /if \(nextLayout\.groups\.length > 1 && nextLayout\.ui\?\.splitMode === SPLIT_MODES\.SINGLE\) \{/)
  assert.match(store, /maximizedGroupId = deriveMaximizedFromLayout\(layout\)/)
})

test('CliAgentPanelShell auto-collapses HistorySidebar in focus split and compacts narrow toolbar', async () => {
  const shellPath = 'packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue'
  const { descriptor, source } = checkTemplate(shellPath, 'focus-split-shell')
  checkStyle(descriptor, shellPath, 'focus-split-shell')
  const historyPath = 'packages/agent/src/components/agentCommon/components/HistorySidebar.vue'
  const historyTemplate = checkTemplate(historyPath, 'focus-split-history')
  checkStyle(historyTemplate.descriptor, historyPath, 'focus-split-history')

  // computed sidebarOpen：auto + focusSplit → 收起；手动切换回传 host 持久化
  assert.match(source, /const hostSidebarMode = computed\(\(\) => \{/)
  assert.match(source, /const focusSplitNarrow = computed\(\(\) => codehubSurfaceState\?\.value\?\.focusSplit === true\)/)
  assert.match(source, /const sidebarOpen = computed\(\{/)
  assert.match(source, /return !focusSplitNarrow\.value/)
  assert.match(source, /codehubSetAgentSidebarMode\(nextMode\)/)
  assert.match(source, /'is-focus-split': focusSplitNarrow/)
  // 收起态窄条 + 浮层展开（窄列不挤压聊天区）
  assert.match(read(historyPath), /\.cc-sidebar\.collapsed \{\s*width: 36px;/)
  assert.match(source, /\.cc-wrap\.is-focus-split \.cc-content \.cc-sidebar:not\(\.collapsed\) \{[\s\S]*position: absolute;/)
  // 单屏模式：主内容/输入区铺满宽度，消除 900px 居中列在单屏整窗下的大块左右空白
  assert.match(source, /'is-single-pane': singlePaneWide/)
  assert.match(source, /const singlePaneWide = computed\(\(\) => codehubSurfaceState\?\.value\?\.singlePane === true\)/)
  assert.match(source, /\.cc-wrap\.is-single-pane \{\s*--cc-content-max-width: 100%;/)
  assert.match(source, /\.cc-wrap \{\s*--cc-content-max-width: 900px/)
  assert.doesNotMatch(source, /codebuddy-session-|agent\.codebuddy|CodeBuddy|WorkBuddy/)
  // 窄列工具栏：容器查询 + 右侧折行 + 模型/运行模式/会话选项允许收缩
  assert.match(source, /\.cc-main \{[^}]*container-type: inline-size/s)
  assert.match(source, /@container \(max-width: 460px\) \{[\s\S]*\.cli-toolbar \{[\s\S]*flex-wrap: wrap;/)
  assert.match(source, /@container \(max-width: 460px\) \{[\s\S]*\.cli-toolbar \.toolbar-right \{[\s\S]*flex: 1 1 100%;[\s\S]*flex-wrap: wrap;/)
  assert.match(source, /\.cli-toolbar \.cli-model-btn,\s*\.cli-toolbar \.run-mode-btn,\s*\.cli-toolbar \.session-options-btn \{[\s\S]*min-width: 0;/)
  assert.doesNotMatch(source, /codebuddy-session-|agent\.codebuddy|CodeBuddy|WorkBuddy/)

  // 四家 provider 均复用同一公共壳（样式与折叠行为一致）
  for (const provider of ['claudeCode', 'codeX', 'codeBuddy', 'antigravity']) {
    const wrapper = read(`packages/agent/src/components/${provider}/index.vue`)
    assert.match(wrapper, /<CliAgentPanelShell\b/, `${provider} must use the shared shell`)
  }

  // HistorySidebar 收起态可访问的展开按钮（SSR 验证）
  const visibleUserMessages = await import('../packages/agent/src/components/agentCommon/utils/visibleUserMessages.mjs')
  const sidebar = loadSfc(historyPath, 'focus-split-history-ssr', {
    'vue-i18n': { useI18n: () => ({ t: key => key }) },
    '../utils/visibleUserMessages.mjs': visibleUserMessages,
    '../../../composables/useKeyboardShortcuts.js': {
      useKeyboardShortcuts: () => ({ register: () => () => {} }),
    },
  })
  const collapsedHtml = await renderComponent(sidebar.component, {
    sessions: [],
    activeId: null,
    sidebarOpen: false,
  }, { locales })
  assert.match(collapsedHtml, /class="cc-sidebar collapsed"/)
  assert.match(collapsedHtml, /data-collapsed="true"/)
  assert.match(collapsedHtml, /data-testid="agent-history-sidebar-toggle"/)
  assert.match(collapsedHtml, /aria-expanded="false"/)
  assert.match(collapsedHtml, /title="(展开|Expand)"/)
  const expandedHtml = await renderComponent(sidebar.component, {
    sessions: [],
    activeId: null,
    sidebarOpen: true,
  }, { locales })
  assert.match(expandedHtml, /data-collapsed="false"/)
  assert.doesNotMatch(expandedHtml, /class="cc-sidebar collapsed"/)
})

test('browser preview bounds re-sync on ResizeObserver, layout ratio changes and visibility', async () => {
  const originalRO = globalThis.ResizeObserver
  const roCallbacks = []
  globalThis.ResizeObserver = class FakeResizeObserver {
    constructor(callback) { this.callback = callback; roCallbacks.push(callback) }
    observe() {}
    disconnect() {}
  }
  const originalRaf = globalThis.requestAnimationFrame
  const rafQueue = []
  globalThis.requestAnimationFrame = cb => {
    rafQueue.push(cb)
    return rafQueue.length
  }
  const originalCancel = globalThis.cancelAnimationFrame
  globalThis.cancelAnimationFrame = () => {}
  const flushRaf = () => {
    while (rafQueue.length) {
      const cb = rafQueue.shift()
      cb()
    }
  }
  try {
    const calls = []
    let tabSeq = 0
    let rect = { x: 320, y: 60, width: 600, height: 480 }
    const api = {
      previewOpen: async ({ url }) => {
        tabSeq += 1
        calls.push({ method: 'previewOpen', url })
        return { status: 'created', tabId: `t-${tabSeq}`, viewEpoch: tabSeq }
      },
      previewSetVisibility: payload => { calls.push({ method: 'previewSetVisibility', payload }); return { applied: true } },
      previewSetBounds: payload => { calls.push({ method: 'previewSetBounds', payload }); return { applied: true } },
      previewFocus: () => ({ applied: true }),
    }
    const surfaceState = ref({ visible: true, active: true, groupId: 'group-secondary', focusSplit: true })
    const viewportRef = ref({ getBoundingClientRect: () => rect })
    const controller = useBrowserPreviewController({ surfaceState, viewportRef, api })
    await controller.openUrl('https://example.com/bounds')
    flushRaf()
    const firstBounds = calls.filter(c => c.method === 'previewSetBounds').at(-1)
    assert.deepEqual(firstBounds.payload.bounds, { x: 320, y: 60, width: 600, height: 480 })

    // 分隔条拖动 / 专注分栏 30/70 → viewport 尺寸变化（ResizeObserver 回调 + rAF）
    rect = { x: 420, y: 60, width: 720, height: 480 }
    assert.ok(roCallbacks.length > 0, 'viewport ResizeObserver must be registered')
    for (const cb of roCallbacks) cb([{ target: { getBoundingClientRect: () => rect } }])
    flushRaf()
    const resized = calls.filter(c => c.method === 'previewSetBounds').at(-1)
    assert.deepEqual(resized.payload.bounds, { x: 420, y: 60, width: 720, height: 480 })
    assert.ok(resized.payload.visibilityRevision > firstBounds.payload.visibilityRevision)

    // 布局比例提交（store 通知）走 scheduleBounds，同样刷新 bounds
    rect = { x: 380, y: 60, width: 660, height: 480 }
    controller.scheduleBounds()
    flushRaf()
    const ratioBounds = calls.filter(c => c.method === 'previewSetBounds').at(-1)
    assert.deepEqual(ratioBounds.payload.bounds, { x: 380, y: 60, width: 660, height: 480 })

    // 侧栏折叠/宿主隐藏 → 可见性因子 false；恢复可见后重新提交 bounds
    surfaceState.value = { visible: false, active: false, groupId: 'group-secondary' }
    await Promise.resolve()
    const hiddenVis = calls.filter(c => c.method === 'previewSetVisibility').at(-1)
    assert.equal(hiddenVis.payload.factors.moduleVisible, false)
    rect = { x: 360, y: 60, width: 640, height: 480 }
    surfaceState.value = { visible: true, active: true, groupId: 'group-secondary' }
    await Promise.resolve()
    flushRaf()
    const shownVis = calls.filter(c => c.method === 'previewSetVisibility').at(-1)
    assert.equal(shownVis.payload.factors.moduleVisible, true)
    const afterShowBounds = calls.filter(c => c.method === 'previewSetBounds').at(-1)
    assert.deepEqual(afterShowBounds.payload.bounds, { x: 360, y: 60, width: 640, height: 480 })
  } finally {
    globalThis.ResizeObserver = originalRO
    globalThis.requestAnimationFrame = originalRaf
    globalThis.cancelAnimationFrame = originalCancel
  }
})

test('main layout schema validates v4 ui allowlist (three modes) and focus split ratio band', () => {
  const schemaPath = path.join(ROOT, 'electron', 'workbench', 'layoutSchema.js')
  const { validateWorkbenchLayout } = require(schemaPath)
  const base = {
    version: 4,
    revision: 2,
    orientation: 'horizontal',
    activeGroupId: SECONDARY_GROUP_ID,
    groups: [
      { id: PRIMARY_GROUP_ID, size: 0.15, activeItemId: 'agent:codehub', itemIds: ['agent:codehub'] },
      { id: SECONDARY_GROUP_ID, size: 0.85, activeItemId: DOCUMENT_HOME_ITEM_ID, itemIds: [DOCUMENT_HOME_ITEM_ID] },
    ],
    items: {
      'agent:codehub': { type: 'agent', singleton: true },
      [DOCUMENT_HOME_ITEM_ID]: { type: 'document-home', singleton: true },
    },
    inputDock: { expandedSizePx: 420 },
    ui: { splitMode: 'focus', agentSidebar: 'collapsed', manualRatio: true },
  }
  assert.deepEqual(validateWorkbenchLayout(base), base)
  assert.deepEqual(validateWorkbenchLayout({ ...base, ui: { splitMode: 'single', agentSidebar: 'auto', manualRatio: false } }).ui, {
    splitMode: 'single', agentSidebar: 'auto', manualRatio: false,
  })
  assert.equal(validateWorkbenchLayout({ ...base, ui: { splitMode: 'nope' } }), null)
  assert.equal(validateWorkbenchLayout({ ...base, ui: { splitMode: 'auto', agentSidebar: 'auto', manualRatio: false } }), null)
  assert.equal(validateWorkbenchLayout({ ...base, ui: { splitMode: 'focus', agentSidebar: 'nope', manualRatio: false } }), null)
  assert.equal(validateWorkbenchLayout({ ...base, ui: { splitMode: 'focus', agentSidebar: 'auto', manualRatio: 'yes' } }), null)
  // 15% 以下 / secondary 85% 以上拒绝
  const tooSmall = JSON.parse(JSON.stringify(base))
  tooSmall.groups[0].size = 0.14
  assert.equal(validateWorkbenchLayout(tooSmall), null)
  const tooLarge = JSON.parse(JSON.stringify(base))
  tooLarge.groups[1].size = 0.86
  assert.equal(validateWorkbenchLayout(tooLarge), null)
  // v2 载荷仍兼容（可无 ui）；v3 旧 auto 载荷兼容
  const v3Auto = { ...base, version: 3, ui: { splitMode: 'auto', agentSidebar: 'auto', manualRatio: false } }
  assert.deepEqual(validateWorkbenchLayout(v3Auto), v3Auto)
  const legacy = {
    ...base,
    version: 2,
    groups: [
      { ...base.groups[0], size: 0.5 },
      { ...base.groups[1], size: 0.5 },
    ],
  }
  delete legacy.ui
  assert.deepEqual(validateWorkbenchLayout(legacy), legacy)
})

test('document/preview keep working across all four shared-shell providers (static compile check)', () => {
  const shell = read('packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue')
  const filename = path.join(ROOT, 'packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue')
  const { descriptor, errors } = parse(shell, { filename })
  assert.deepEqual(errors, [])
  const script = compileScript(descriptor, { id: 'focus-split-final' })
  const template = compileTemplate({
    source: descriptor.template.content,
    filename,
    id: 'focus-split-final',
    compilerOptions: { bindingMetadata: script.bindings },
  })
  assert.deepEqual(template.errors, [])
})
