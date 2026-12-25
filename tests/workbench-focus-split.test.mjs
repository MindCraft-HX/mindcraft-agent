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
  LAYOUT_MODES,
  PRIMARY_GROUP_ID,
  SECONDARY_GROUP_ID,
  WORKBENCH_LAYOUT_VERSION,
  createDefaultLayout,
  effectiveLayoutMode,
  isFocusSplitActive,
  normalizeLayout,
  openItem,
  resizeGroups,
  setAgentSidebarMode,
  setLayoutMode,
} from '../src/workbench/layoutModel.mjs'
import { createWorkbenchStore } from '../src/workbench/workbenchStore.mjs'
import {
  resolveParkedPromotion,
  setLayoutModeCommand,
  splitterSizesAfterDrag,
} from '../src/workbench/workbenchShellModel.mjs'
import { createWorkbenchNavigationAdapter } from '../src/workbench/workbenchNavigationAdapter.mjs'
import { setWorkbenchNotifier } from '../src/workbench/workbenchNotices.mjs'
import {
  AGENT_ITEM_ID,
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

test('v5 default layout is single-screen agent with persisted layoutMode', () => {
  const layout = createDefaultLayout()
  assert.equal(layout.version, WORKBENCH_LAYOUT_VERSION)
  assert.equal(WORKBENCH_LAYOUT_VERSION, 5)
  assert.equal(layout.groups.length, 1)
  assert.deepEqual(layout.groups[0].itemIds, ['agent:codehub'])
  assert.equal(layout.activeGroupId, PRIMARY_GROUP_ID)
  assert.deepEqual(layout.ui, {
    layoutMode: 'agent',
    agentSidebar: AGENT_SIDEBAR_MODES.AUTO,
    manualRatio: false,
  })
  assert.equal(effectiveLayoutMode(layout), 'agent')
  assert.equal(isFocusSplitActive(layout), false)
  assert.deepEqual(LAYOUT_MODES, { AGENT: 'agent', SPLIT: 'split', CONTENT: 'content' })
  // 不再存在运行时 maximizedGroupId / 旧 splitMode
  assert.equal('maximizedGroupId' in layout, false)
  assert.equal('splitMode' in layout.ui, false)
})

test('opening document, browser or chat from agent enters split 30/70; content stays in secondary', () => {
  for (const [itemId, item] of [
    [DOCUMENT_HOME_ITEM_ID, DOC],
    [WEB_PREVIEW_ITEM_ID, PREVIEW],
    ['chat:simple', CHAT],
  ]) {
    const layout = openItem(createDefaultLayout(), itemId, item, { target: 'beside' })
    assert.equal(layout.groups.length, 2)
    assert.equal(layout.ui.layoutMode, 'split')
    assert.equal(layout.groups[0].size, FOCUS_SPLIT_PRIMARY_SIZE)
    assert.ok(Math.abs(layout.groups[1].size - 0.7) < 1e-9)
    assert.equal(effectiveLayoutMode(layout), 'split')
    assert.equal(isFocusSplitActive(layout), true)
    // 强不变式：左侧 primary 只有 Agent，内容模块统一落 secondary
    assert.deepEqual(layout.groups[0].itemIds, ['agent:codehub'])
    assert.equal(layout.groups[0].activeItemId, 'agent:codehub')
    assert.deepEqual(layout.groups[1].itemIds, [itemId])
    assert.equal(layout.groups[1].activeItemId, itemId)
    assert.equal(layout.activeGroupId, SECONDARY_GROUP_ID)
  }
})

test('three-state layoutMode is mutually exclusive, pure and preserves ratio memory', () => {
  let layout = openItem(createDefaultLayout(), WEB_PREVIEW_ITEM_ID, PREVIEW, { target: 'beside' })
  assert.equal(layout.ui.layoutMode, 'split')
  assert.equal(layout.groups[0].size, 0.3)

  // 未知/旧模式不改变布局（standard 已移除）
  const removed = setLayoutMode(layout, 'standard')
  assert.equal(removed.ui.layoutMode, 'split')
  assert.equal(removed.groups[0].size, 0.3)
  assert.equal(setLayoutMode(layout, 'nope').ui.layoutMode, 'split')

  // 已是 split 且预设一致 → no-op（不 bump revision）
  const splitEcho = setLayoutMode(layout, 'split')
  assert.deepEqual(splitEcho, layout)
  assert.equal(splitEcho.revision, layout.revision)

  // 专注分栏下打开/激活文档、浏览器、对话都保持 split 30/70
  layout = openItem(layout, DOCUMENT_HOME_ITEM_ID, DOC, { target: 'beside' })
  assert.equal(layout.ui.layoutMode, 'split')
  assert.equal(layout.groups[0].size, 0.3)
  layout = openItem(layout, 'chat:simple', CHAT, { target: 'beside' })
  assert.equal(layout.ui.layoutMode, 'split')
  assert.equal(layout.groups[0].size, 0.3)

  // split → agent（左侧全屏）：仅改展示模式/activeGroup，不改比例与双组结构
  const agent = setLayoutMode(layout, 'agent')
  assert.equal(agent.ui.layoutMode, 'agent')
  assert.equal(agent.activeGroupId, PRIMARY_GROUP_ID)
  assert.equal(agent.groups[0].activeItemId, 'agent:codehub')
  assert.equal(agent.groups.length, 2)
  assert.equal(agent.groups[0].size, 0.3)
  assert.equal(agent.groups[1].size, 0.7)
  assert.equal(effectiveLayoutMode(agent), 'agent')
  assert.equal(isFocusSplitActive(agent), false)

  // agent → content（右侧全屏）：activeGroup 切到 secondary 并保留内容 active
  const content = setLayoutMode(agent, 'content')
  assert.equal(content.ui.layoutMode, 'content')
  assert.equal(content.activeGroupId, SECONDARY_GROUP_ID)
  assert.equal(content.groups[0].activeItemId, 'agent:codehub')
  assert.equal(content.groups[1].activeItemId, 'chat:simple')
  assert.equal(content.groups[0].size, 0.3)
  assert.equal(effectiveLayoutMode(content), 'content')
  // 内容全屏允许窄屏整窗显示内容（不被 parked 改写）
  assert.equal(effectiveLayoutMode(content, { narrowParked: true }), 'content')
  // split + narrowParked 仅展示退化为 agent，持久化 layoutMode 仍为 split
  assert.equal(effectiveLayoutMode(layout, { narrowParked: true }), 'agent')
  assert.equal(isFocusSplitActive(layout, { narrowParked: true }), false)
  assert.equal(layout.ui.layoutMode, 'split')
  assert.equal(effectiveLayoutMode(layout, { narrowParked: false }), 'split')

  // 三态互斥：同一布局 ui.layoutMode 只能有一个值，切回 split 恢复三栏
  const backToSplit = setLayoutMode(content, 'split')
  assert.equal(backToSplit.ui.layoutMode, 'split')
  // 从 content 回 split 时保留原 activeGroup（secondary）的合法焦点归属
  assert.equal(backToSplit.activeGroupId, SECONDARY_GROUP_ID)
  assert.equal(backToSplit.groups.length, 2)

  // 无 secondary 时请求 split/content 会自动打开文档主页进入对应模式（不再是 no-op）
  const single = createDefaultLayout()
  const singleSplit = setLayoutMode(single, 'split')
  assert.equal(singleSplit.ui.layoutMode, 'split')
  assert.equal(singleSplit.groups.length, 2)
  assert.deepEqual(singleSplit.groups[1].itemIds, [DOCUMENT_HOME_ITEM_ID])
  assert.equal(singleSplit.groups[0].size, 0.3)
  assert.equal(singleSplit.groups[1].size, 0.7)
  const singleContent = setLayoutMode(single, 'content')
  assert.equal(singleContent.ui.layoutMode, 'content')
  assert.equal(singleContent.activeGroupId, SECONDARY_GROUP_ID)
  assert.deepEqual(singleContent.groups[1].itemIds, [DOCUMENT_HOME_ITEM_ID])
})

test('无右侧内容时 split/content 自动打开 document:home 到 secondary（不重复、不丢 item、重启记忆）', async () => {
  // 默认 agent（无 secondary）：分栏 → 自动打开文档主页 30/70
  const forSplit = setLayoutMode(createDefaultLayout(), 'split')
  assert.equal(forSplit.ui.layoutMode, 'split')
  assert.deepEqual(forSplit.groups[0].itemIds, ['agent:codehub'])
  assert.deepEqual(forSplit.groups[1].itemIds, [DOCUMENT_HOME_ITEM_ID])
  assert.equal(forSplit.groups[1].activeItemId, DOCUMENT_HOME_ITEM_ID)
  assert.deepEqual(Object.keys(forSplit.items).sort(), ['agent:codehub', DOCUMENT_HOME_ITEM_ID].sort())
  assert.equal(forSplit.groups[0].size, 0.3)
  assert.equal(forSplit.groups[1].size, 0.7)

  // 默认 agent → 右侧全屏：自动打开文档主页并整窗显示
  const forContent = setLayoutMode(createDefaultLayout(), 'content')
  assert.equal(forContent.ui.layoutMode, 'content')
  assert.equal(forContent.activeGroupId, SECONDARY_GROUP_ID)
  assert.deepEqual(forContent.groups[1].itemIds, [DOCUMENT_HOME_ITEM_ID])
  assert.equal(forContent.groups[1].activeItemId, DOCUMENT_HOME_ITEM_ID)
  assert.equal(forContent.groups[0].size, 0.3)
  assert.equal(forContent.groups[1].size, 0.7)

  // 旧布局 document:home 在 primary：normalize 先按强不变式迁入 secondary，
  // 再进入 mode，不重复创建且 primary 仍只有 Agent
  const rawPrimaryDoc = {
    version: 5,
    revision: 2,
    orientation: 'horizontal',
    activeGroupId: PRIMARY_GROUP_ID,
    groups: [{ id: PRIMARY_GROUP_ID, size: 1, activeItemId: DOCUMENT_HOME_ITEM_ID, itemIds: ['agent:codehub', DOCUMENT_HOME_ITEM_ID] }],
    items: {
      'agent:codehub': { type: 'agent', singleton: true },
      [DOCUMENT_HOME_ITEM_ID]: DOC,
    },
    inputDock: { expandedSizePx: 420 },
    ui: { layoutMode: 'agent', agentSidebar: 'auto', manualRatio: false },
  }
  const migratedContent = setLayoutMode(rawPrimaryDoc, 'content')
  assert.equal(migratedContent.ui.layoutMode, 'content')
  assert.deepEqual(migratedContent.groups[0].itemIds, ['agent:codehub'])
  assert.deepEqual(migratedContent.groups[1].itemIds, [DOCUMENT_HOME_ITEM_ID])
  assert.equal(migratedContent.groups[1].activeItemId, DOCUMENT_HOME_ITEM_ID)
  assert.deepEqual(
    migratedContent.groups.flatMap(group => group.itemIds).filter(id => id === DOCUMENT_HOME_ITEM_ID).length,
    1,
  )
  assert.deepEqual(Object.keys(migratedContent.items).sort(), ['agent:codehub', DOCUMENT_HOME_ITEM_ID].sort())

  // 已有 secondary 内容（即使不是文档）：不自动插入 document:home，不丢任何 item
  const existing = openItem(createDefaultLayout(), 'chat:simple', CHAT)
  const existingContent = setLayoutMode(existing, 'content')
  assert.deepEqual(existingContent.groups[1].itemIds, ['chat:simple'])
  assert.equal(existingContent.groups[1].itemIds.includes(DOCUMENT_HOME_ITEM_ID), false)
  assert.deepEqual(Object.keys(existingContent.items).sort(), ['agent:codehub', 'chat:simple'].sort())

  // 多内容 item 场景：切换模式保留全部 items/tab
  let multi = openItem(createDefaultLayout(), 'chat:simple', CHAT)
  multi = openItem(multi, WEB_PREVIEW_ITEM_ID, PREVIEW)
  multi = openItem(multi, DOCUMENT_HOME_ITEM_ID, DOC)
  const multiContent = setLayoutMode(multi, 'content')
  assert.deepEqual(multiContent.groups[1].itemIds, ['chat:simple', WEB_PREVIEW_ITEM_ID, DOCUMENT_HOME_ITEM_ID])
  const multiSplit = setLayoutMode(multiContent, 'split')
  assert.deepEqual(multiSplit.groups[1].itemIds, ['chat:simple', WEB_PREVIEW_ITEM_ID, DOCUMENT_HOME_ITEM_ID])
  assert.deepEqual(Object.keys(multiSplit.items).sort(), ['agent:codehub', 'chat:simple', WEB_PREVIEW_ITEM_ID, DOCUMENT_HOME_ITEM_ID].sort())

  // manualRatio=true 时已有 secondary 的 split/content 切换保留记忆比例
  let manual = openItem(createDefaultLayout(), 'chat:simple', CHAT)
  manual = resizeGroups(manual, 0.45)
  const manualContent = setLayoutMode(manual, 'content')
  assert.equal(manualContent.groups[0].size, 0.45)
  const manualSplit = setLayoutMode(manualContent, 'split')
  assert.equal(manualSplit.groups[0].size, 0.45)
  assert.equal(manualSplit.groups[1].size, 0.55)
  assert.equal(manualSplit.ui.manualRatio, true)

  // store 持久化 + 重启记忆：从默认 agent 直接点右侧全屏，落盘 document:home + content
  const saves = []
  const persistence = {
    async load() { return { ok: true, windowInstanceId: 'win-autodoc', layout: null } },
    async save(payload) { saves.push(payload); return { saved: true, layout: payload.layout } },
  }
  const store = createWorkbenchStore({ persistence, debounceMs: 0 })
  const booted = await store.boot()
  assert.equal(booted.layout.groups.length, 1)
  store.setLayoutMode('content')
  let snap = store.getSnapshot()
  assert.equal(snap.layout.ui.layoutMode, 'content')
  assert.equal(snap.layout.activeGroupId, SECONDARY_GROUP_ID)
  assert.deepEqual(snap.layout.groups[1].itemIds, [DOCUMENT_HOME_ITEM_ID])
  assert.equal(snap.layout.groups[1].activeItemId, DOCUMENT_HOME_ITEM_ID)
  assert.deepEqual(Object.keys(snap.layout.items).sort(), ['agent:codehub', DOCUMENT_HOME_ITEM_ID].sort())
  store.flush()
  await new Promise(resolve => setTimeout(resolve, 0))
  await Promise.resolve()
  assert.equal(saves.length, 1)
  assert.equal(saves[0].layout.ui.layoutMode, 'content')
  assert.deepEqual(saves[0].layout.groups[1].itemIds, [DOCUMENT_HOME_ITEM_ID])
  assert.equal(saves[0].layout.version, 5)

  const persisted = JSON.parse(JSON.stringify(saves[0].layout))
  const store2 = createWorkbenchStore({
    persistence: {
      async load() { return { ok: true, windowInstanceId: 'win-autodoc-2', layout: persisted } },
      async save() { return { saved: true } },
    },
    debounceMs: 0,
  })
  const restored = await store2.boot()
  assert.equal(restored.layout.ui.layoutMode, 'content')
  assert.equal(restored.layout.activeGroupId, SECONDARY_GROUP_ID)
  assert.deepEqual(restored.layout.groups[1].itemIds, [DOCUMENT_HOME_ITEM_ID])
  assert.equal(restored.layout.groups[1].activeItemId, DOCUMENT_HOME_ITEM_ID)
  assert.equal(effectiveLayoutMode(restored.layout), 'content')

  // 重启后切回分栏：复用同一 document:home（不重复）
  store2.setLayoutMode('split')
  snap = store2.getSnapshot()
  assert.equal(snap.layout.ui.layoutMode, 'split')
  assert.deepEqual(snap.layout.groups[1].itemIds, [DOCUMENT_HOME_ITEM_ID])
  assert.equal(snap.layout.groups[0].size, 0.3)
  assert.equal(snap.layout.groups[1].size, 0.7)
})

test('manual split ratio is remembered across three-state switches and clamps to 15%–75%', () => {
  let layout = openItem(createDefaultLayout(), 'chat:simple', CHAT, { target: 'beside' })
  const low = resizeGroups(layout, 0.01)
  assert.equal(low.groups[0].size, FOCUS_SPLIT_MIN_PRIMARY)
  const high = resizeGroups(layout, 0.99)
  assert.equal(high.groups[0].size, FOCUS_SPLIT_MAX_PRIMARY)

  const manual = resizeGroups(layout, 0.42)
  assert.equal(manual.groups[0].size, 0.42)
  assert.equal(manual.ui.manualRatio, true)
  const toChat = openItem(manual, 'chat:simple', CHAT, { target: 'active' })
  assert.equal(toChat.groups[0].size, 0.42)
  const roundtrip = normalizeLayout(JSON.parse(JSON.stringify(manual)))
  assert.equal(roundtrip.groups[0].size, 0.42)
  assert.equal(roundtrip.ui.manualRatio, true)

  // 手动比例在 agent/content 往返后保持不变，切回 split 不被 30/70 覆盖
  const agent = setLayoutMode(manual, 'agent')
  assert.equal(agent.groups[0].size, 0.42)
  assert.equal(agent.ui.manualRatio, true)
  const content = setLayoutMode(agent, 'content')
  assert.equal(content.groups[0].size, 0.42)
  const back = setLayoutMode(content, 'split')
  assert.equal(back.groups[0].size, 0.42)
  assert.equal(back.ui.manualRatio, true)
  const reopened = openItem(back, DOCUMENT_HOME_ITEM_ID, DOC, { target: 'active' })
  assert.equal(reopened.groups[0].size, 0.42)

  // 单组布局无 splitter，比例恒 1
  const single = createDefaultLayout()
  assert.equal(single.groups[0].size, 1)
  assert.equal(effectiveLayoutMode(single), 'agent')
})

test('v1/v2/v3/v4 legacy payloads migrate deterministically to v5 three-state', () => {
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
  const withUi = (payload, version, ui) => ({ ...payload, version, ui })

  // v1 旧默认 0.62/0.38 + 文档：先按旧默认迁移 50/50，再进入 split 30/70
  const v1Doc = normalizeLayout({ ...v2Payload(0.62, 0.38), version: 1 })
  assert.equal(v1Doc.version, 5)
  assert.equal(v1Doc.ui.layoutMode, 'split')
  assert.equal(v1Doc.ui.manualRatio, false)
  assert.equal(v1Doc.groups[0].size, 0.3)
  assert.equal(v1Doc.groups[1].size, 0.7)
  assert.equal(isFocusSplitActive(v1Doc), true)

  // v2 旧默认 50/50 + 文档（右侧 active）→ split 30/70
  const v2DefaultDoc = normalizeLayout(v2Payload(0.5, 0.5))
  assert.equal(v2DefaultDoc.ui.layoutMode, 'split')
  assert.equal(v2DefaultDoc.groups[0].size, 0.3)
  assert.equal(v2DefaultDoc.groups[1].size, 0.7)

  // 旧版本手动拖过的非 50/50 比例 + 文档：split 并保留手动比例
  const v2ManualDoc = normalizeLayout(v2Payload(0.62, 0.38))
  assert.equal(v2ManualDoc.ui.layoutMode, 'split')
  assert.equal(v2ManualDoc.groups[0].size, 0.62)
  assert.equal(v2ManualDoc.groups[1].size, 0.38)
  assert.equal(v2ManualDoc.ui.manualRatio, true)

  // v3 auto + 文档 → split 30/70
  const v3AutoDoc = normalizeLayout(withUi(v2Payload(0.3, 0.7), 3, {
    splitMode: 'auto', agentSidebar: 'auto', manualRatio: false,
  }))
  assert.equal(v3AutoDoc.version, 5)
  assert.equal(v3AutoDoc.ui.layoutMode, 'split')
  assert.equal(v3AutoDoc.groups[0].size, 0.3)
  assert.equal(v3AutoDoc.groups[1].size, 0.7)

  // v3 auto + 普通对话（secondary active）：旧 single 整窗显示活动内容 → content
  const v3AutoChat = normalizeLayout(withUi(v2Payload(0.5, 0.5, 'chat:simple', CHAT), 3, {
    splitMode: 'auto', agentSidebar: 'auto', manualRatio: false,
  }))
  assert.equal(v3AutoChat.ui.layoutMode, 'content')
  assert.equal(v3AutoChat.groups.length, 2)
  assert.deepEqual(v3AutoChat.groups[1].itemIds, ['chat:simple'])
  assert.equal(v3AutoChat.groups[0].size, 0.5)
  assert.equal(v3AutoChat.groups[1].size, 0.5)
  assert.equal(v3AutoChat.activeGroupId, SECONDARY_GROUP_ID)

  // 历史 v4 standard（phase2 写盘形态）右侧文档 → split 30/70
  const v4StandardDoc = normalizeLayout(withUi(v2Payload(0.5, 0.5), 4, {
    splitMode: 'standard', agentSidebar: 'auto', manualRatio: false,
  }))
  assert.equal(v4StandardDoc.ui.layoutMode, 'split')
  assert.equal(v4StandardDoc.groups[0].size, 0.3)
  assert.equal(v4StandardDoc.groups[1].size, 0.7)
  assert.equal(v4StandardDoc.activeGroupId, SECONDARY_GROUP_ID)

  // 历史 v4 standard 右侧对话 → content，保留 secondary 与历史比例/侧栏
  const v4StandardChat = normalizeLayout(withUi(v2Payload(0.45, 0.55, 'chat:simple', CHAT), 4, {
    splitMode: 'standard', agentSidebar: 'expanded', manualRatio: true,
  }))
  assert.equal(v4StandardChat.ui.layoutMode, 'content')
  assert.equal(v4StandardChat.ui.agentSidebar, 'expanded')
  assert.equal(v4StandardChat.ui.manualRatio, true)
  assert.equal(v4StandardChat.groups[0].size, 0.45)
  assert.equal(v4StandardChat.groups[1].size, 0.55)
  assert.equal(v4StandardChat.activeGroupId, SECONDARY_GROUP_ID)

  // 历史 v4 standard + 文档但手动比例：split 保留手动比例（不被 30/70 覆盖）
  const v4StandardManualDoc = normalizeLayout(withUi(v2Payload(0.45, 0.55), 4, {
    splitMode: 'standard', agentSidebar: 'auto', manualRatio: true,
  }))
  assert.equal(v4StandardManualDoc.ui.layoutMode, 'split')
  assert.equal(v4StandardManualDoc.groups[0].size, 0.45)
  assert.equal(v4StandardManualDoc.groups[1].size, 0.55)
  assert.equal(v4StandardManualDoc.ui.manualRatio, true)

  // v4 显式 focus（手动比例/侧栏记忆）→ split，保留完整 ui 与比例
  const v4Focus = normalizeLayout(withUi(v2Payload(0.4, 0.6), 4, {
    splitMode: 'focus', agentSidebar: 'collapsed', manualRatio: true,
  }))
  assert.deepEqual(v4Focus.ui, { layoutMode: 'split', agentSidebar: 'collapsed', manualRatio: true })
  assert.equal(v4Focus.groups[0].size, 0.4)
  assert.equal(v4Focus.groups[1].size, 0.6)

  // 当前 dev 盘形态：v4 single + activeGroup=secondary + 文档（含 0.5/0.5）
  // → content（右侧全屏），升级后可一键点“左侧全屏”回 agent 全屏
  const devDisk = normalizeLayout(withUi(v2Payload(0.5, 0.5), 4, {
    splitMode: 'single', agentSidebar: 'auto', manualRatio: false,
  }))
  assert.equal(devDisk.version, 5)
  assert.equal(devDisk.ui.layoutMode, 'content')
  assert.equal(devDisk.activeGroupId, SECONDARY_GROUP_ID)
  assert.equal(devDisk.groups[1].activeItemId, DOCUMENT_HOME_ITEM_ID)
  assert.equal(devDisk.groups[0].size, 0.5)
  assert.equal(devDisk.groups[1].size, 0.5)
  const oneClickAgent = setLayoutMode(devDisk, 'agent')
  assert.equal(oneClickAgent.ui.layoutMode, 'agent')
  assert.equal(oneClickAgent.activeGroupId, PRIMARY_GROUP_ID)
  assert.equal(oneClickAgent.groups.length, 2)
  assert.equal(oneClickAgent.groups[0].activeItemId, 'agent:codehub')
  assert.deepEqual(oneClickAgent.groups[1].itemIds, [DOCUMENT_HOME_ITEM_ID])

  // v4 single + activeGroup=primary（可见 Agent）即使 secondary 有文档也是 agent
  const v4SinglePrimary = normalizeLayout({
    ...withUi(v2Payload(0.5, 0.5), 4, { splitMode: 'single', agentSidebar: 'auto', manualRatio: false }),
    activeGroupId: PRIMARY_GROUP_ID,
  })
  assert.equal(v4SinglePrimary.ui.layoutMode, 'agent')
  assert.equal(v4SinglePrimary.activeGroupId, PRIMARY_GROUP_ID)
  assert.deepEqual(v4SinglePrimary.groups[1].itemIds, [DOCUMENT_HOME_ITEM_ID])

  // 单组旧布局默认 agent
  const singleGroup = normalizeLayout({
    version: 1,
    revision: 1,
    activeGroupId: PRIMARY_GROUP_ID,
    groups: [{ id: PRIMARY_GROUP_ID, size: 1, activeItemId: 'agent:codehub', itemIds: ['agent:codehub'] }],
    items: { 'agent:codehub': { type: 'agent', singleton: true } },
  })
  assert.equal(singleGroup.ui.layoutMode, 'agent')
  assert.equal(singleGroup.version, 5)

  // 非法 ui 字段回落：仍按右侧内容决定（文档 → split；对话 → content）
  const invalidUi = normalizeLayout({
    ...v2Payload(0.5, 0.5),
    version: 3,
    ui: { splitMode: 'bogus', agentSidebar: 'x' },
  })
  assert.deepEqual(invalidUi.ui, { layoutMode: 'split', agentSidebar: 'auto', manualRatio: false })
  const invalidUiChat = normalizeLayout({
    ...v2Payload(0.5, 0.5, 'chat:simple', CHAT),
    version: 3,
    ui: { splitMode: 'bogus', agentSidebar: 'x' },
  })
  assert.deepEqual(invalidUiChat.ui, { layoutMode: 'content', agentSidebar: 'auto', manualRatio: false })
})

test('migration regression: old primary content moves to secondary without losing tabs/active ids/ratios', () => {
  // 旧布局 primary 同时含 agent 与内容 tab（chat），secondary 有文档/浏览器。
  const raw = {
    version: 3,
    revision: 9,
    activeGroupId: SECONDARY_GROUP_ID,
    groups: [
      { id: PRIMARY_GROUP_ID, size: 0.4, activeItemId: 'chat:simple', itemIds: ['agent:codehub', 'chat:simple'] },
      { id: SECONDARY_GROUP_ID, size: 0.6, activeItemId: WEB_PREVIEW_ITEM_ID, itemIds: [DOCUMENT_HOME_ITEM_ID, WEB_PREVIEW_ITEM_ID] },
    ],
    items: {
      'agent:codehub': { type: 'agent', singleton: true },
      'chat:simple': { type: 'chat', singleton: true },
      [DOCUMENT_HOME_ITEM_ID]: { type: 'document-home', singleton: true },
      [WEB_PREVIEW_ITEM_ID]: { type: 'web-preview', singleton: true },
    },
    inputDock: { expandedSizePx: 512 },
    ui: { splitMode: 'auto', agentSidebar: 'collapsed', manualRatio: true },
  }
  const migrated = normalizeLayout(raw)
  assert.equal(migrated.version, 5)
  assert.equal(migrated.revision, 9)
  assert.equal(migrated.ui.layoutMode, 'split')
  assert.equal(migrated.ui.agentSidebar, 'collapsed')
  assert.equal(migrated.ui.manualRatio, true)
  assert.equal(migrated.activeGroupId, SECONDARY_GROUP_ID)
  assert.equal(migrated.inputDock.expandedSizePx, 512)
  // 不丢 items / tab，primary 内容迁入 secondary 且保持相对顺序
  assert.deepEqual(Object.keys(migrated.items).sort(), ['agent:codehub', 'chat:simple', DOCUMENT_HOME_ITEM_ID, WEB_PREVIEW_ITEM_ID].sort())
  assert.deepEqual(migrated.groups.map(group => group.itemIds), [
    ['agent:codehub'],
    ['chat:simple', DOCUMENT_HOME_ITEM_ID, WEB_PREVIEW_ITEM_ID],
  ])
  assert.deepEqual(migrated.groups.map(group => group.activeItemId), ['agent:codehub', WEB_PREVIEW_ITEM_ID])
  assert.equal(migrated.groups[0].size, 0.4)
  assert.equal(migrated.groups[1].size, 0.6)
  // 幂等：再次 normalize 不丢字段/条目
  assert.deepEqual(normalizeLayout(JSON.parse(JSON.stringify(migrated))), migrated)

  // 旧 primary 内容（active=chat、没有 secondary）→ 新建 secondary，旧 active 内容保持激活
  const primaryOnly = normalizeLayout({
    version: 4,
    revision: 3,
    activeGroupId: PRIMARY_GROUP_ID,
    groups: [{ id: PRIMARY_GROUP_ID, size: 0.62, activeItemId: 'chat:simple', itemIds: ['agent:codehub', 'chat:simple'] }],
    items: {
      'agent:codehub': { type: 'agent', singleton: true },
      'chat:simple': { type: 'chat', singleton: true },
    },
    ui: { splitMode: 'single', agentSidebar: 'auto', manualRatio: false },
  })
  assert.equal(primaryOnly.groups.length, 2)
  assert.deepEqual(primaryOnly.groups[0].itemIds, ['agent:codehub'])
  assert.deepEqual(primaryOnly.groups[1].itemIds, ['chat:simple'])
  assert.equal(primaryOnly.groups[1].activeItemId, 'chat:simple')
  assert.equal(primaryOnly.groups[0].size, 0.3)
  assert.equal(primaryOnly.groups[1].size, 0.7)
  assert.equal(primaryOnly.ui.layoutMode, 'content')
  assert.equal(primaryOnly.activeGroupId, SECONDARY_GROUP_ID)

  // 历史 v4 standard + 非文档右侧（active chat）→ agent，items/groups/active 原样保留
  const validV4 = normalizeLayout({
    ...raw,
    version: 4,
    activeGroupId: PRIMARY_GROUP_ID,
    groups: [
      { id: PRIMARY_GROUP_ID, size: 0.5, activeItemId: 'agent:codehub', itemIds: ['agent:codehub'] },
      { id: SECONDARY_GROUP_ID, size: 0.5, activeItemId: 'chat:simple', itemIds: ['chat:simple', DOCUMENT_HOME_ITEM_ID] },
    ],
    items: {
      'agent:codehub': { type: 'agent', singleton: true },
      'chat:simple': { type: 'chat', singleton: true },
      [DOCUMENT_HOME_ITEM_ID]: { type: 'document-home', singleton: true },
    },
    ui: { splitMode: 'standard', agentSidebar: 'auto', manualRatio: false },
  })
  assert.equal(validV4.ui.layoutMode, 'agent')
  assert.deepEqual(validV4.groups[1].itemIds, ['chat:simple', DOCUMENT_HOME_ITEM_ID])
  assert.equal(validV4.groups[1].activeItemId, 'chat:simple')
  assert.equal(validV4.activeGroupId, PRIMARY_GROUP_ID)
  assert.ok(['agent', 'split', 'content'].includes(validV4.ui.layoutMode))
})

test('setLayoutMode / setAgentSidebarMode are pure, typed and persisted through the store', async () => {
  const layout = openItem(createDefaultLayout(), DOCUMENT_HOME_ITEM_ID, DOC, { target: 'beside' })
  assert.equal(layout.ui.layoutMode, 'split')

  // pure API：invalid mode 不改变布局；无 secondary 的 content 会自动打开文档主页
  assert.equal(setLayoutMode(layout, 'standard').ui.layoutMode, 'split')
  const autoContent = setLayoutMode(createDefaultLayout(), 'content')
  assert.equal(autoContent.ui.layoutMode, 'content')
  assert.deepEqual(autoContent.groups[1].itemIds, [DOCUMENT_HOME_ITEM_ID])

  const collapsed = setAgentSidebarMode(layout, 'collapsed')
  assert.equal(collapsed.ui.agentSidebar, 'collapsed')
  const collapsedEcho = setAgentSidebarMode(collapsed, 'collapsed')
  assert.deepEqual(collapsedEcho, collapsed)
  assert.equal(collapsedEcho.revision, collapsed.revision)
  assert.deepEqual(setAgentSidebarMode(layout, 'bad'), normalizeLayout(layout))

  // store 持久化：debounce 后 payload 含 ui；no-op 不写盘
  const saves = []
  const persistence = {
    async load() { return { ok: true, windowInstanceId: 'win-focus', layout: null } },
    async save(payload) { saves.push(payload); return { saved: true, layout: payload.layout } },
  }
  const store = createWorkbenchStore({ persistence, debounceMs: 0 })
  await store.boot()
  store.open(DOCUMENT_HOME_ITEM_ID, DOC, { target: 'beside' })
  store.resize(0.4)
  store.setLayoutMode('content')
  store.setAgentSidebarMode('expanded')
  store.flush()
  await new Promise(resolve => setTimeout(resolve, 0))
  await Promise.resolve()
  assert.equal(saves.length, 1)
  assert.equal(saves[0].layout.ui.layoutMode, 'content')
  assert.equal(saves[0].layout.ui.agentSidebar, 'expanded')
  assert.equal(saves[0].layout.ui.manualRatio, true)
  assert.equal(saves[0].layout.groups[0].size, 0.4)
  assert.equal(saves[0].layout.version, 5)
  assert.equal('maximizedGroupId' in store.getSnapshot(), false)
  assert.equal(store.getSnapshot().dirty, false)

  store.setLayoutMode('split')
  store.flush()
  await new Promise(resolve => setTimeout(resolve, 0))
  await Promise.resolve()
  assert.equal(saves.length, 2)
  assert.equal(saves[1].layout.ui.layoutMode, 'split')
  assert.equal(saves[1].layout.ui.agentSidebar, 'expanded')
  assert.equal(saves[1].layout.groups[0].size, 0.4)

  const before = saves.length
  store.setAgentSidebarMode('expanded') // no-op
  store.setLayoutMode('split') // no-op
  store.flush()
  await Promise.resolve()
  assert.equal(saves.length, before)
})

test('three-state layout persists mode, group ratios and sidebar state separately across restarts', async () => {
  const saves = []
  const persistence = {
    async load() { return { ok: true, windowInstanceId: 'win-single', layout: null } },
    async save(payload) { saves.push(payload); return { saved: true, layout: payload.layout } },
  }
  const store = createWorkbenchStore({ persistence, debounceMs: 0 })
  const fresh = await store.boot()
  assert.equal(fresh.layout.groups.length, 1)
  assert.equal(fresh.layout.ui.layoutMode, 'agent')
  assert.equal('maximizedGroupId' in fresh, false)

  store.open(DOCUMENT_HOME_ITEM_ID, DOC, { target: 'beside' })
  store.resize(0.4) // manual ratio
  store.setAgentSidebarMode('collapsed')
  store.setLayoutMode('content')
  store.flush()
  await new Promise(resolve => setTimeout(resolve, 0))
  await Promise.resolve()
  assert.equal(saves.length, 1)
  assert.equal(saves[0].layout.ui.layoutMode, 'content')
  const persisted = JSON.parse(JSON.stringify(saves[0].layout))

  const store2 = createWorkbenchStore({
    persistence: {
      async load() { return { ok: true, windowInstanceId: 'win-single-2', layout: persisted } },
      async save() { return { saved: true } },
    },
    debounceMs: 0,
  })
  const restored = await store2.boot()
  assert.equal(restored.layout.ui.layoutMode, 'content')
  assert.equal(restored.layout.ui.agentSidebar, 'collapsed')
  assert.equal(restored.layout.ui.manualRatio, true)
  assert.equal(restored.layout.groups[0].size, 0.4)
  assert.equal(restored.layout.groups[1].size, 0.6)
  assert.equal(restored.layout.activeGroupId, SECONDARY_GROUP_ID)
  assert.equal(effectiveLayoutMode(restored.layout), 'content')
  assert.equal(isFocusSplitActive(restored.layout), false)

  // 重启后一键点“左侧全屏”回 agent 全屏，比例与侧栏偏好保留
  store2.setLayoutMode('agent')
  let snap = store2.getSnapshot()
  assert.equal(snap.layout.ui.layoutMode, 'agent')
  assert.equal(snap.layout.activeGroupId, PRIMARY_GROUP_ID)
  assert.equal(snap.layout.groups[0].size, 0.4)
  assert.equal(snap.layout.ui.manualRatio, true)
  assert.equal(snap.layout.ui.agentSidebar, 'collapsed')
  assert.equal(effectiveLayoutMode(snap.layout), 'agent')

  // 切回分栏：保留手动比例与侧栏偏好
  store2.setLayoutMode('split')
  snap = store2.getSnapshot()
  assert.equal(snap.layout.ui.layoutMode, 'split')
  assert.equal(snap.layout.groups[0].size, 0.4)
  assert.equal(snap.layout.ui.manualRatio, true)
  assert.equal(snap.layout.ui.agentSidebar, 'collapsed')
  assert.equal(effectiveLayoutMode(snap.layout), 'split')
})

test('splitter drag math supports focus 15%–75% band while keeping generic default band', () => {
  assert.ok(Math.abs(splitterSizesAfterDrag(0.5, -500, 1000) - 0.32) < 1e-9)
  assert.ok(Math.abs(splitterSizesAfterDrag(0.5, 500, 1000) - 0.68) < 1e-9)
  const focusBand = { minPx: 0, minRatio: FOCUS_SPLIT_MIN_PRIMARY, maxRatio: FOCUS_SPLIT_MAX_PRIMARY }
  assert.equal(splitterSizesAfterDrag(0.3, -10000, 1000, focusBand), 0.15)
  assert.equal(splitterSizesAfterDrag(0.3, 10000, 1000, focusBand), 0.75)
  assert.ok(Math.abs(splitterSizesAfterDrag(0.3, 100, 1000, focusBand) - 0.4) < 1e-9)
})

test('setLayoutModeCommand: three-key switch mutual exclusion, disabled reasons, one-click Agent fullscreen', async () => {
  const store = createWorkbenchStore({ persistence: null })
  await store.boot()
  let layout = store.getSnapshot().layout

  // 无 secondary：窄屏 parked 下 split 仍禁用（too-narrow）；agent 始终可用
  assert.deepEqual(
    setLayoutModeCommand({ store, layout, mode: 'split', narrowParked: true }),
    { status: 'rejected', reason: 'too-narrow' },
  )
  assert.deepEqual(
    setLayoutModeCommand({ store, layout, mode: 'agent' }),
    { status: 'selected', mode: 'agent' },
  )
  // 无 secondary 点击分栏：自动打开文档主页到右侧并进入 split 30/70
  let result = setLayoutModeCommand({ store, layout, mode: 'split' })
  assert.deepEqual(result, { status: 'selected', mode: 'split' })
  layout = store.getSnapshot().layout
  assert.equal(layout.ui.layoutMode, 'split')
  assert.deepEqual(layout.groups[0].itemIds, ['agent:codehub'])
  assert.deepEqual(layout.groups[1].itemIds, [DOCUMENT_HOME_ITEM_ID])
  assert.equal(layout.groups[1].activeItemId, DOCUMENT_HOME_ITEM_ID)
  assert.deepEqual(Object.keys(layout.items).sort(), ['agent:codehub', DOCUMENT_HOME_ITEM_ID].sort())
  assert.equal(layout.groups[0].size, 0.3)
  assert.equal(layout.groups[1].size, 0.7)

  // 无 secondary 直接点击右侧全屏：自动打开文档主页并 content 整窗（独立 store 验证）
  const contentStore = createWorkbenchStore({ persistence: null })
  await contentStore.boot()
  const defaultLayout = contentStore.getSnapshot().layout
  assert.deepEqual(
    setLayoutModeCommand({ store: contentStore, layout: defaultLayout, mode: 'content' }),
    { status: 'selected', mode: 'content' },
  )
  const autoContentLayout = contentStore.getSnapshot().layout
  assert.equal(autoContentLayout.ui.layoutMode, 'content')
  assert.equal(autoContentLayout.activeGroupId, SECONDARY_GROUP_ID)
  assert.deepEqual(autoContentLayout.groups[1].itemIds, [DOCUMENT_HOME_ITEM_ID])
  assert.equal(autoContentLayout.groups[1].activeItemId, DOCUMENT_HOME_ITEM_ID)
  assert.deepEqual(Object.keys(autoContentLayout.items).sort(), ['agent:codehub', DOCUMENT_HOME_ITEM_ID].sort())

  // 未知/旧模式拒绝
  assert.deepEqual(setLayoutModeCommand({ store, layout, mode: 'standard' }), { status: 'rejected', reason: 'invalid-mode' })
  assert.deepEqual(setLayoutModeCommand({ store, layout, mode: 'nope' }), { status: 'rejected', reason: 'invalid-mode' })

  // split → content（右侧全屏）：activeGroup=secondary
  result = setLayoutModeCommand({ store, layout, mode: 'content' })
  assert.deepEqual(result, { status: 'selected', mode: 'content' })
  layout = store.getSnapshot().layout
  assert.equal(layout.ui.layoutMode, 'content')
  assert.equal(layout.activeGroupId, SECONDARY_GROUP_ID)
  assert.equal(layout.groups.length, 2)
  assert.equal('maximizedGroupId' in store.getSnapshot(), false)

  // 一键“左侧全屏”：content → agent，Agent 独占整窗（布局不变）
  result = setLayoutModeCommand({ store, layout, mode: 'agent' })
  assert.deepEqual(result, { status: 'selected', mode: 'agent' })
  layout = store.getSnapshot().layout
  assert.equal(layout.ui.layoutMode, 'agent')
  assert.equal(layout.activeGroupId, PRIMARY_GROUP_ID)
  assert.equal(layout.groups[0].activeItemId, 'agent:codehub')
  assert.deepEqual(layout.groups[0].itemIds, ['agent:codehub'])
  assert.deepEqual(layout.groups[1].itemIds, [DOCUMENT_HOME_ITEM_ID])

  // agent → split 直选（30/70）
  result = setLayoutModeCommand({ store, layout, mode: 'split' })
  assert.deepEqual(result, { status: 'selected', mode: 'split' })
  layout = store.getSnapshot().layout
  assert.equal(layout.ui.layoutMode, 'split')
  assert.equal(layout.groups[0].size, 0.3)
  assert.equal(layout.groups[1].size, 0.7)

  // 窄屏 parked：split 禁用（too-narrow），content 仍可用
  assert.deepEqual(
    setLayoutModeCommand({ store, layout, mode: 'split', narrowParked: true }),
    { status: 'rejected', reason: 'too-narrow' },
  )
  assert.deepEqual(
    setLayoutModeCommand({ store, layout, mode: 'content', narrowParked: true }),
    { status: 'selected', mode: 'content' },
  )

  // 缺少 store.setLayoutMode 明确拒绝
  assert.deepEqual(
    setLayoutModeCommand({ store: {}, layout, mode: 'content' }),
    { status: 'rejected', reason: 'layout-mode-unsupported' },
  )
  // 非法参数
  assert.equal(setLayoutModeCommand({}).status, 'rejected')
  assert.deepEqual(resolveParkedPromotion(layout), null)
})

test('navigation opens document/browser/chat on the right with 30/70; content-mode Agent entry returns to split', async () => {
  setWorkbenchNotifier(() => {})
  try {
    const store = createWorkbenchStore({ persistence: null })
    const adapter = createWorkbenchNavigationAdapter({ router: { async push() {} }, store })
    await store.boot()

    // 导航打开文档（legacy 占位 entry，beside）：落 secondary + split 30/70
    await adapter.dispatch(intent({
      type: 'open-document',
      resourceId: 'legacy://document-viewer',
      target: 'beside',
    }))
    let layout = store.getSnapshot().layout
    assert.equal(layout.ui.layoutMode, 'split')
    assert.deepEqual(layout.groups[0].itemIds, ['agent:codehub'])
    assert.deepEqual(layout.groups[1].itemIds, [DOCUMENT_HOME_ITEM_ID])
    assert.equal(layout.groups[0].size, 0.3)
    assert.equal(layout.groups[1].size, 0.7)

    // 浏览器带 URL：右侧 + split 比例保持
    await adapter.dispatch(intent({
      type: 'open-preview',
      target: 'beside',
      url: 'https://example.com/focus',
    }))
    layout = store.getSnapshot().layout
    assert.ok(layout.groups[1].itemIds.includes(WEB_PREVIEW_ITEM_ID))
    assert.equal(layout.ui.layoutMode, 'split')
    assert.equal(layout.groups[0].size, 0.3)

    // 对话入口（beside）同样落 secondary 并保持 split
    await adapter.dispatch(intent({ type: 'focus-chat', target: 'beside' }))
    layout = store.getSnapshot().layout
    assert.ok(layout.groups[1].itemIds.includes('chat:simple'))
    assert.equal(layout.groups[1].activeItemId, 'chat:simple')
    assert.equal(layout.ui.layoutMode, 'split')

    // 对话已是 secondary active 时再点 = 右侧全屏（content）
    await adapter.dispatch(intent({ type: 'focus-chat', target: 'beside' }))
    layout = store.getSnapshot().layout
    assert.equal(layout.ui.layoutMode, 'content')
    assert.equal(layout.activeGroupId, SECONDARY_GROUP_ID)

    // content 下点击 Agent 入口 → 进入 split 分栏并激活 Agent（不直接跳 agent 全屏）
    await adapter.dispatch(intent({ type: 'focus-agent' }))
    layout = store.getSnapshot().layout
    assert.equal(layout.ui.layoutMode, 'split')
    assert.equal(layout.activeGroupId, PRIMARY_GROUP_ID)
    assert.equal(layout.groups[0].activeItemId, 'agent:codehub')
    assert.equal(layout.groups[1].activeItemId, 'chat:simple')

    // content 下带 URL 打开浏览器 → D3 回 split 分栏（左右联动）
    await adapter.dispatch(intent({ type: 'focus-chat', target: 'beside' })) // split → content
    assert.equal(store.getSnapshot().layout.ui.layoutMode, 'content')
    await adapter.dispatch(intent({
      type: 'open-preview',
      target: 'beside',
      url: 'https://example.com/d3',
    }))
    layout = store.getSnapshot().layout
    assert.equal(layout.ui.layoutMode, 'split')
    assert.equal(layout.groups[1].activeItemId, WEB_PREVIEW_ITEM_ID)

    // 真实文件路径 intent 永不 toggle：文档已聚焦时仍保持 reveal 语义
    await adapter.dispatch(intent({
      type: 'open-document',
      resourceId: 'D:/repo/a.md',
      target: 'beside',
    }))
    layout = store.getSnapshot().layout
    assert.equal(layout.ui.layoutMode, 'split')
    assert.equal(layout.groups[1].activeItemId, DOCUMENT_HOME_ITEM_ID)

    // 默认 agent 下直接打开真实文件：落 secondary + split 30/70（不再有 primary 内容）
    const store2 = createWorkbenchStore({ persistence: null })
    const adapter2 = createWorkbenchNavigationAdapter({ router: { async push() {} }, store: store2 })
    await store2.boot()
    await adapter2.dispatch(intent({
      type: 'open-document',
      resourceId: 'D:/repo/README.md',
      target: 'active',
    }))
    const docLayout = store2.getSnapshot().layout
    assert.equal(docLayout.groups.length, 2)
    assert.equal(docLayout.ui.layoutMode, 'split')
    assert.deepEqual(docLayout.groups[0].itemIds, ['agent:codehub'])
    assert.deepEqual(docLayout.groups[1].itemIds, [DOCUMENT_HOME_ITEM_ID])
    assert.equal(docLayout.groups[0].size, 0.3)
    assert.equal(docLayout.groups[1].size, 0.7)

    // 默认 agent 打开对话（beside）也进入 split 30/70
    const store3 = createWorkbenchStore({ persistence: null })
    const adapter3 = createWorkbenchNavigationAdapter({ router: { async push() {} }, store: store3 })
    await store3.boot()
    await adapter3.dispatch(intent({ type: 'focus-chat', target: 'beside' }))
    const chatLayout = store3.getSnapshot().layout
    assert.equal(chatLayout.ui.layoutMode, 'split')
    assert.equal(chatLayout.groups[0].size, 0.3)
    assert.equal(chatLayout.groups[1].size, 0.7)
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

test('WorkbenchShell/Tabs/Group compile cleanly and wire three-state UI + single-pane width without host leaks', () => {
  for (const [relative, id] of [
    ['src/components/workbench/WorkbenchShell.vue', 'focus-split-shell'],
    ['src/components/workbench/WorkbenchGroup.vue', 'focus-split-group'],
    ['src/components/workbench/WorkbenchTabs.vue', 'focus-split-tabs'],
  ]) {
    const { descriptor } = checkTemplate(relative, id)
    checkStyle(descriptor, path.join(ROOT, relative), id)
  }

  const shell = read('src/components/workbench/WorkbenchShell.vue')
  const tabs = read('src/components/workbench/WorkbenchTabs.vue')
  const group = read('src/components/workbench/WorkbenchGroup.vue')
  const agentSurface = read('src/components/workbench/AgentSurface.vue')
  const codeHub = read('packages/agent/src/components/codeHub/index.vue')
  const agentAdapter = read('packages/agent/src/workbench/agentAdapter.mjs')

  // shell：三态直选（agent/split/content）/三键固定最右可见 group/UI provide
  assert.match(shell, /const LAYOUT_MODE_ORDER = Object\.freeze\(\['agent', 'split', 'content'\]\)/)
  assert.doesNotMatch(shell, /SPLIT_MODES|setSplitMode|splitModeOptions|maximizedGroupId|pagedToggle|toggleDocumentHomePagedCommand/)
  assert.doesNotMatch(tabs, /workbench\.splitModeStandard|标准分屏|SPLIT_MODES/)
  assert.match(shell, /effectiveLayoutMode\(snapshot\.value\.layout/)
  assert.match(shell, /setLayoutModeCommand\(\{\s*store,\s*layout: snapshot\.value\.layout,\s*mode,\s*narrowParked: narrowParked\.value,\s*\}\)/)
  assert.match(shell, /provide\(WORKBENCH_UI_INJECT_KEY, computed\(\(\) => \{/)
  assert.match(shell, /focusSplit: isFocusSplitActive\(layout, \{ narrowParked: narrowParked\.value \}\)/)
  assert.match(shell, /singlePane: presentationMode\.value === LAYOUT_MODES\.AGENT/)
  assert.match(shell, /minPx: 0, minRatio: FOCUS_SPLIT_MIN_PRIMARY, maxRatio: FOCUS_SPLIT_MAX_PRIMARY/)
  assert.match(shell, /:layout-mode="modeControlFor\(PRIMARY_GROUP_ID\)"/)
  assert.match(shell, /:layout-mode="modeControlFor\(SECONDARY_GROUP_ID\)"/)
  assert.match(shell, /@select-layout-mode="onSelectLayoutMode"/)
  assert.match(shell, /data-testid="workbench-splitter"/)
  assert.doesNotMatch(shell, /data-testid="workbench-split-mode-toggle"/)
  // 三键分段控件在 Tabs；无旧分页/分屏模式管线
  assert.match(tabs, /class="wb-layout-mode-switch"/)
  assert.match(tabs, /data-testid="workbench-layout-mode-switch"/)
  assert.match(tabs, /:data-testid="`workbench-layout-mode-\$\{option\.id\}`"/)
  assert.match(tabs, /@click\.stop="onSelectLayoutMode\(option\.id\)"/)
  assert.match(tabs, /role="group"/)
  assert.doesNotMatch(tabs, /wb-tab-split-mode|wb-tab-paged-toggle|pagedToggle|SPLIT_MODES/)
  assert.match(group, /:layout-mode="layoutMode"[\s\S]*@select-layout-mode="mode => emit\('select-layout-mode', mode\)"/)
  assert.doesNotMatch(group, /pagedToggle|toggle-paged|splitMode/)
  assert.doesNotMatch(shell, /from\s+['"][^'"]*(?:packages\/agent|@mindcraft\/agent)/)
  // 三键禁用/提示原因 i18n key 全部接入
  assert.match(shell, /workbench\.layoutModeAgent/)
  assert.match(shell, /workbench\.layoutModeSplit/)
  assert.match(shell, /workbench\.layoutModeContent/)
  assert.match(shell, /workbench\.layoutModeOpensDocsHome/)
  assert.doesNotMatch(shell, /workbench\.layoutModeNeedsContent/)
  assert.match(shell, /workbench\.layoutModeTooNarrow/)
  // 无 secondary 不再 disabled；仅窄屏 parked 下禁用分栏
  assert.match(shell, /if \(id === LAYOUT_MODES\.SPLIT && narrowParked\.value\) \{[\s\S]*?disabled = true/)
  assert.doesNotMatch(shell, /id !== LAYOUT_MODES\.AGENT && !hasSecondary\.value\) \{\s*disabled = true/)
  assert.match(shell, /const modeControlGroupId = computed\(\(\) => \{/)
  assert.match(shell, /if \(!twoGroups\.value \|\| presentationMode\.value === LAYOUT_MODES\.AGENT\) return PRIMARY_GROUP_ID/)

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

test('persisted layoutMode drives visibility across narrow-park/restart (no runtime maximize state)', () => {
  const shell = read('src/components/workbench/WorkbenchShell.vue')
  const store = read('src/workbench/workbenchStore.mjs')
  assert.match(shell, /const currentLayoutMode = computed\(\(\) => snapshot\.value\.layout\.ui\?\.layoutMode \|\| LAYOUT_MODES\.AGENT\)/)
  assert.match(shell, /const presentationMode = computed\(\(\) => effectiveLayoutMode\(snapshot\.value\.layout, \{\s*narrowParked: narrowParked\.value,?\s*\}\)\)/)
  assert.match(shell, /watch\(narrowParked, parked => \{/)
  assert.match(shell, /watch\(presentationMode, \(\) => \{/)
  assert.doesNotMatch(shell, /maximizedGroupId|deriveMaximizedFromLayout/)
  assert.doesNotMatch(store, /maximizedGroupId|deriveMaximizedFromLayout|setMaximizedGroup|setSplitMode/)
  assert.match(store, /setLayoutMode\(mode\) \{/)
  assert.match(store, /const OPS = \{[\s\S]*setLayoutMode: \(layout, \[mode\]\) => setLayoutMode\(layout, mode\)/)

  // 持久化 layoutMode 在三态与窄屏 parked 下的展示派生
  const split = openItem(createDefaultLayout(), DOCUMENT_HOME_ITEM_ID, DOC, { target: 'beside' })
  assert.equal(effectiveLayoutMode(split, { narrowParked: false }), 'split')
  assert.equal(effectiveLayoutMode(split, { narrowParked: true }), 'agent')
  assert.equal(split.ui.layoutMode, 'split') // 窄屏不改写持久化
  const content = setLayoutMode(split, 'content')
  assert.equal(effectiveLayoutMode(content, { narrowParked: true }), 'content')
  assert.equal(content.ui.layoutMode, 'content')
})

test('CliAgentPanelShell auto-collapses HistorySidebar in focus split and compacts narrow toolbar', async () => {
  const shellPath = 'packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue'
  const { descriptor, source } = checkTemplate(shellPath, 'focus-split-shell')
  checkStyle(descriptor, shellPath, 'focus-split-shell')
  const historyPath = 'packages/agent/src/components/agentCommon/components/HistorySidebar.vue'
  const historyTemplate = checkTemplate(historyPath, 'focus-split-history')
  checkStyle(historyTemplate.descriptor, historyPath, 'focus-split-history')

  // computed sidebarOpen：分屏只由临时抽屉状态决定，不受历史 expanded 锁死；单屏展开自愈为 auto
  assert.match(source, /const hostSidebarMode = computed\(\(\) => \{/)
  assert.match(source, /const effectiveSidebarMode = computed\(\(\) => sidebarPreferenceOverride\.value \?\? hostSidebarMode\.value\)/)
  assert.match(source, /const focusSplitNarrow = computed\(\(\) => codehubSurfaceState\?\.value\?\.focusSplit === true\)/)
  assert.match(source, /const splitSidebarDrawerOpen = ref\(false\)/)
  assert.match(source, /watch\(focusSplitNarrow, \(\) => \{\s*splitSidebarDrawerOpen\.value = false\s*sidebarPreferenceOverride\.value = null\s*\}\)/)
  assert.match(source, /const sidebarOpen = computed\(\{/)
  assert.match(source, /if \(!codehubSurfaceState\) return tabsSidebarOpen\.value\s*if \(focusSplitNarrow\.value\) return splitSidebarDrawerOpen\.value/)
  assert.match(source, /return !focusSplitNarrow\.value/)
  assert.match(source, /tabsSidebarOpen\.value = open\s*if \(focusSplitNarrow\.value\) \{\s*splitSidebarDrawerOpen\.value = Boolean\(open\)\s*return\s*\}/)
  assert.match(source, /const nextMode = open \? 'auto' : 'collapsed'/)
  assert.doesNotMatch(source, /const nextMode = open \? 'expanded' : 'collapsed'/)
  assert.match(source, /codehubSetAgentSidebarMode\(nextMode\)/)
  assert.match(source, /function closeSplitSidebarDrawer\(\) \{\s*if \(focusSplitNarrow\.value && splitSidebarDrawerOpen\.value\) splitSidebarDrawerOpen\.value = false\s*\}/)
  assert.match(source, /function switchChat\(id\) \{\s*closeSplitSidebarDrawer\(\)/)
  assert.match(source, /function newChat\(\) \{\s*closeSplitSidebarDrawer\(\)/)
  assert.match(source, /class="cc-main" @pointerdown="closeSplitSidebarDrawer"/)
  assert.match(source, /'is-focus-split': focusSplitNarrow/)
  assert.match(source, /'is-split-drawer-open': focusSplitNarrow && splitSidebarDrawerOpen/)
  // 收起态窄条 + 浮层展开（窄列不挤压聊天区）；28px 占位避免主区横向跳动
  assert.match(read(historyPath), /\.cc-sidebar\.collapsed \{\s*width: 28px;/)
  assert.match(source, /\.cc-wrap\.is-focus-split \.cc-content \.cc-sidebar:not\(\.collapsed\) \{[\s\S]*position: absolute;/)
  assert.match(source, /\.cc-wrap\.is-focus-split\.is-split-drawer-open \.cc-content \{\s*padding-left: 28px;\s*\}/)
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
  assert.match(source, /\.cli-toolbar \.toolbar-right \.cli-model-btn,\s*\.cli-toolbar \.toolbar-right \.run-mode-btn,\s*\.cli-toolbar \.toolbar-right \.session-options-btn(?:,\s*\.cli-toolbar \.toolbar-right \.quota-btn)? \{[\s\S]*?min-width: 0;/)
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

test('simple chat forwards focusSplit, auto-collapses in split and exposes compact sidebar actions', async () => {
  const chatSurfacePath = 'src/components/workbench/ChatSurface.vue'
  const chatViewPath = 'packages/agent/src/views/ChatView.vue'
  const sessionListPath = 'packages/agent/src/components/chat/SessionList.vue'
  const chatSurface = checkTemplate(chatSurfacePath, 'focus-split-chat-surface')
  checkStyle(chatSurface.descriptor, chatSurfacePath, 'focus-split-chat-surface')
  const chatView = checkTemplate(chatViewPath, 'focus-split-chat-view')
  checkStyle(chatView.descriptor, chatViewPath, 'focus-split-chat-view')
  const sessionListTemplate = checkTemplate(sessionListPath, 'focus-split-session-list')
  checkStyle(sessionListTemplate.descriptor, sessionListPath, 'focus-split-session-list')

  // Host 只经 surfaceState 下发轻量布局标记；agent 包不反向依赖宿主 workbench/store。
  assert.match(chatSurface.source, /ADAPTER_RUNTIME_INJECT_KEY, WORKBENCH_UI_INJECT_KEY/)
  assert.match(chatSurface.source, /const workbenchUi = inject\(WORKBENCH_UI_INJECT_KEY, null\)/)
  assert.match(chatSurface.source, /focusSplit: Boolean\(workbenchUi\?\.value\?\.focusSplit\)/)
  assert.doesNotMatch(chatView.source, /src\/workbench|@\/workbench|useWorkbenchStore/)

  // 分屏默认收起；单屏使用独立手动状态；切换布局时临时抽屉复位。
  assert.match(chatView.source, /const isFocusSplit = computed\(\(\) => normalizedSurfaceState\.value\.focusSplit === true\)/)
  assert.match(chatView.source, /const singlePaneSidebarCollapsed = ref\(false\)/)
  assert.match(chatView.source, /const splitSidebarDrawerOpen = ref\(false\)/)
  assert.match(chatView.source, /watch\(isFocusSplit, \(\) => \{ splitSidebarDrawerOpen\.value = false \}\)/)
  assert.match(chatView.source, /const sidebarCollapsed = computed\(\(\) => isFocusSplit\.value \? !splitSidebarDrawerOpen\.value : singlePaneSidebarCollapsed\.value\)/)
  assert.match(chatView.source, /function toggleSidebarCollapse\(\) \{[\s\S]*?if \(isFocusSplit\.value\) splitSidebarDrawerOpen\.value = !splitSidebarDrawerOpen\.value[\s\S]*?else singlePaneSidebarCollapsed\.value = !singlePaneSidebarCollapsed\.value/)
  assert.match(chatView.source, /@toggle-collapse="toggleSidebarCollapse"/)
  assert.match(chatView.source, /function closeSplitSidebarDrawer\(\) \{\s*if \(isFocusSplit\.value && splitSidebarDrawerOpen\.value\) splitSidebarDrawerOpen\.value = false\s*\}/)
  assert.match(chatView.source, /async function onSwitchSession\(id\) \{\s*closeSplitSidebarDrawer\(\)/)
  assert.match(chatView.source, /async function onNewSession\(\) \{\s*closeSplitSidebarDrawer\(\)/)
  assert.match(chatView.source, /async function handleIncomingSideAsk\(req\) \{\s*if \(!req \|\| !req\.requestId\) return\s*closeSplitSidebarDrawer\(\)/)
  assert.match(chatView.source, /class="chat-main" @pointerdown="closeSplitSidebarDrawer"/)
  assert.match(chatView.source, /'is-focus-split': isFocusSplit/)
  assert.match(chatView.source, /'is-split-drawer-open': isFocusSplit && splitSidebarDrawerOpen/)
  assert.match(chatView.source, /\.chat-view\.is-focus-split \{\s*position: relative;\s*\}/)
  assert.match(chatView.source, /\.chat-view\.is-focus-split\.is-split-drawer-open \{\s*padding-left: 40px;\s*\}/)
  assert.match(chatView.source, /\.chat-view\.is-focus-split :deep\(\.chat-sidebar:not\(\.collapsed\)\) \{[\s\S]*?position: absolute;[\s\S]*?z-index: 25;[\s\S]*?width: min\(244px, 84%\);/)

  // 收起态保留展开与快捷新建入口；展开态保留宽新建按钮，并输出准确 aria 状态。
  const emptyGroups = () => ({ pinned: [], today: [], last7Days: [], earlier: [] })
  const sessionList = loadSfc(sessionListPath, 'focus-split-session-list-ssr', {
    './chatPresets.mjs': { groupSessionsByDate: emptyGroups },
  })
  const collapsedHtml = await renderComponent(sessionList.component, {
    sessions: [], currentId: null, streamingIds: [], collapsed: true,
  }, { locales })
  assert.match(collapsedHtml, /data-collapsed="true"/)
  assert.match(collapsedHtml, /data-testid="chat-sidebar-toggle"[^>]*aria-expanded="false"/)
  assert.match(collapsedHtml, /data-testid="chat-sidebar-collapsed-new"/)
  assert.match(collapsedHtml, /aria-label="(新对话|New Chat)"/)
  const expandedHtml = await renderComponent(sessionList.component, {
    sessions: [], currentId: null, streamingIds: [], collapsed: false,
  }, { locales })
  assert.match(expandedHtml, /data-collapsed="false"/)
  assert.match(expandedHtml, /data-testid="chat-sidebar-toggle"[^>]*aria-expanded="true"/)
  assert.doesNotMatch(expandedHtml, /data-testid="chat-sidebar-collapsed-new"/)
  assert.match(expandedHtml, /class="new-chat-btn"/)
  assert.doesNotMatch(sessionListTemplate.source, /@keyframes session-dot-breathe|animation:\s*session-dot-breathe|will-change:\s*opacity/)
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

test('main layout schema validates v5 three-state + strong invariant and accepts legacy v1–v4 payloads', () => {
  const schemaPath = path.join(ROOT, 'electron', 'workbench', 'layoutSchema.js')
  const { validateWorkbenchLayout } = require(schemaPath)
  const base = {
    version: 5,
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
    ui: { layoutMode: 'split', agentSidebar: 'collapsed', manualRatio: true },
  }
  assert.deepEqual(validateWorkbenchLayout(base), base)
  // v5 三态与三键互斥：content activeGroup=secondary；split 可 primary/secondary
  const content = { ...base, ui: { layoutMode: 'content', agentSidebar: 'auto', manualRatio: false } }
  assert.deepEqual(validateWorkbenchLayout(content), content)
  const splitPrimaryActive = { ...base, activeGroupId: PRIMARY_GROUP_ID }
  assert.deepEqual(validateWorkbenchLayout(splitPrimaryActive), splitPrimaryActive)
  const agentOnly = {
    ...base,
    activeGroupId: PRIMARY_GROUP_ID,
    groups: [base.groups[0]],
    items: { 'agent:codehub': { type: 'agent', singleton: true } },
    ui: { layoutMode: 'agent', agentSidebar: 'auto', manualRatio: false },
  }
  assert.deepEqual(validateWorkbenchLayout(agentOnly), agentOnly)

  // v5 强不变式：primary 只允许 agent:codehub 且 active=agent
  const v5PrimaryContent = JSON.parse(JSON.stringify(base))
  v5PrimaryContent.groups[0].itemIds = ['agent:codehub', DOCUMENT_HOME_ITEM_ID]
  v5PrimaryContent.groups[0].activeItemId = DOCUMENT_HOME_ITEM_ID
  v5PrimaryContent.groups[1].itemIds = [DOCUMENT_HOME_ITEM_ID]
  assert.equal(validateWorkbenchLayout(v5PrimaryContent), null)
  const v5PrimaryWrongActive = JSON.parse(JSON.stringify(base))
  v5PrimaryWrongActive.groups[0].activeItemId = 'agent:codehub'
  v5PrimaryWrongActive.groups[0].itemIds = ['agent:codehub', 'chat:simple']
  v5PrimaryWrongActive.items['chat:simple'] = { type: 'chat', singleton: true }
  assert.equal(validateWorkbenchLayout(v5PrimaryWrongActive), null)
  // v5 模式与 activeGroup/secondary 一致性
  assert.equal(validateWorkbenchLayout({ ...base, activeGroupId: PRIMARY_GROUP_ID, ui: { ...base.ui, layoutMode: 'content' } }), null)
  assert.equal(validateWorkbenchLayout({ ...agentOnly, activeGroupId: SECONDARY_GROUP_ID }), null)
  assert.equal(validateWorkbenchLayout({ ...base, groups: [base.groups[0]], items: base.items, ui: { ...base.ui, layoutMode: 'split' } }), null)
  assert.equal(validateWorkbenchLayout({ ...base, groups: [base.groups[0]], items: base.items, ui: { ...base.ui, layoutMode: 'content' } }), null)

  // v5 ui 严格：缺少 layoutMode / 旧 splitMode / 非法枚举/字段类型均拒绝
  assert.equal(validateWorkbenchLayout({ ...base, ui: undefined }), null)
  assert.equal(validateWorkbenchLayout({ ...base, ui: { splitMode: 'focus', agentSidebar: 'auto', manualRatio: false } }), null)
  assert.equal(validateWorkbenchLayout({ ...base, ui: { layoutMode: 'single', agentSidebar: 'auto', manualRatio: false } }), null)
  assert.equal(validateWorkbenchLayout({ ...base, ui: { layoutMode: 'focus', agentSidebar: 'auto', manualRatio: false } }), null)
  assert.equal(validateWorkbenchLayout({ ...base, ui: { layoutMode: 'split', agentSidebar: 'nope', manualRatio: false } }), null)
  assert.equal(validateWorkbenchLayout({ ...base, ui: { layoutMode: 'split', agentSidebar: 'auto', manualRatio: 'yes' } }), null)

  // 15% 以下 / secondary 85% 以上拒绝
  const tooSmall = JSON.parse(JSON.stringify(base))
  tooSmall.groups[0].size = 0.14
  assert.equal(validateWorkbenchLayout(tooSmall), null)
  const tooLarge = JSON.parse(JSON.stringify(base))
  tooLarge.groups[1].size = 0.86
  assert.equal(validateWorkbenchLayout(tooLarge), null)

  // 主进程必须接受旧版本载荷（renderer normalizeLayout 负责迁移）
  // v4（含 standard 历史写盘）、v3 auto、v2 无 ui、v1 旧默认；v4 拒绝 auto
  const legacyV4Base = {
    ...base,
    version: 4,
    ui: { splitMode: 'focus', agentSidebar: 'collapsed', manualRatio: true },
  }
  assert.deepEqual(validateWorkbenchLayout(legacyV4Base), legacyV4Base)
  const v4Standard = { ...legacyV4Base, ui: { splitMode: 'standard', agentSidebar: 'auto', manualRatio: false } }
  assert.deepEqual(validateWorkbenchLayout(v4Standard), v4Standard)
  const v4Single = { ...legacyV4Base, ui: { splitMode: 'single', agentSidebar: 'auto', manualRatio: false } }
  assert.deepEqual(validateWorkbenchLayout(v4Single), v4Single)
  assert.equal(validateWorkbenchLayout({ ...legacyV4Base, ui: { splitMode: 'auto', agentSidebar: 'auto', manualRatio: false } }), null)
  // 旧 v4 primary 含内容 tab 必须可通过（由 renderer 迁入 secondary）
  const v4PrimaryContent = JSON.parse(JSON.stringify(legacyV4Base))
  v4PrimaryContent.groups[0].itemIds = ['agent:codehub', DOCUMENT_HOME_ITEM_ID]
  v4PrimaryContent.groups[0].activeItemId = DOCUMENT_HOME_ITEM_ID
  v4PrimaryContent.groups[1].itemIds = ['chat:simple']
  v4PrimaryContent.groups[1].activeItemId = 'chat:simple'
  v4PrimaryContent.items['chat:simple'] = { type: 'chat', singleton: true }
  assert.deepEqual(validateWorkbenchLayout(v4PrimaryContent), v4PrimaryContent)
  const v3Auto = { ...base, version: 3, ui: { splitMode: 'auto', agentSidebar: 'auto', manualRatio: false } }
  assert.deepEqual(validateWorkbenchLayout(v3Auto), v3Auto)
  const legacyV2 = { ...base, version: 2 }
  delete legacyV2.ui
  assert.deepEqual(validateWorkbenchLayout(legacyV2), legacyV2)
  assert.equal(validateWorkbenchLayout({ ...base, version: 6 }), null)
  assert.equal(validateWorkbenchLayout({ ...base, version: 0 }), null)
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

test('sidebar auto-collapse/restore fixes: WorkbenchShell visible refresh, v1.5.8 agent heal & chat fullscreen persistence', () => {
  const wbShell = read('src/components/workbench/WorkbenchShell.vue')
  const agentShell = read('packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue')
  const chatView = read('packages/agent/src/views/ChatView.vue')
  const chatListPath = 'packages/agent/src/components/chat/MessageList.vue'
  const chatListCompiled = checkTemplate(chatListPath, 'focus-split-chat-msg-list')
  checkStyle(chatListCompiled.descriptor, chatListPath, 'focus-split-chat-msg-list')

  // WorkbenchShell：从首页返回工作区（props.visible 变为 true）时 nextTick 刷新窄屏宽度判定
  assert.match(wbShell, /import \{[^}]*\bnextTick\b[^}]*\} from 'vue'/)
  assert.match(wbShell, /watch\(\(\) => props\.visible, \(visible\) => \{\s*advanceHostPlan\(\)\s*if \(visible\) nextTick\(\(\) => updateNarrowParked\(\)\)\s*\}\)/)

  // CliAgentPanelShell：一次性自愈旧版遗留 collapsed；切项目/面板隐藏时自动关闭分栏临时浮层
  assert.match(agentShell, /mc_agent_fullscreen_sidebar_healed_v158/)
  assert.match(agentShell, /if \(hostSidebarMode\.value === 'collapsed'\) \{[\s\S]*?codehubSetAgentSidebarMode\('auto'\)/)
  assert.match(agentShell, /function switchProject\(id, preferredChat = null\) \{[\s\S]{0,120}closeSplitSidebarDrawer\(\)/)
  assert.match(agentShell, /watch\(isPanelActive, \(active, prevActive\) => \{[\s\S]*?\} else \{[\s\S]*?closeSplitSidebarDrawer\(\)/)

  // ChatView：保留 singlePaneSidebarCollapsed = ref(false) 并持久化至 localStorage；隐藏时关闭浮层并透传 visible 给 MessageList
  assert.match(chatView, /mc_chat_fullscreen_sidebar_collapsed/)
  assert.match(chatView, /watch\(singlePaneSidebarCollapsed, \(collapsed\) => \{/)
  assert.match(chatView, /watch\(\(\) => normalizedSurfaceState\.value\.visible, \(visible\) => \{\s*if \(!visible\) splitSidebarDrawerOpen\.value = false\s*\}\)/)
  assert.match(chatView, /:visible="normalizedSurfaceState\.visible"/)
})
