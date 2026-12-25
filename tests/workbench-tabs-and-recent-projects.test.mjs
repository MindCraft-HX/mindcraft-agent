/**
 * 顶栏项目导航栏浏览器式弹性压缩 / 溢出收纳 / 右键减负菜单 + 「历史与常用项目」速开启动器。
 *
 * 覆盖：
 *   1. recentWorkspaces.mjs 纯函数（路径归一去重、置顶优先排序、关闭置顶、从页签 / 首页历史合并、
 *      打开状态投影、搜索过滤、40 条上限裁剪、无变化返回同一引用）；
 *   2. partitionOverflowAgentTabs（零溢出、压缩阈值、激活页签强制保留、收纳区状态聚合、极窄 cramped）
 *      与 agentProjectContextMenuState；
 *   3. agentAdapter 快照轻量字段与可选端口、projectAgentCluster 透传；
 *   4. 五个 SFC 的 template + script + style 编译零报错；
 *   5. 接线契约（源码断言）：面板 openProjectByCwd、CodeHub 最近项目持久化与速开、
 *      Group → Shell → adapter 的事件委托、i18n 兜底、跨包边界、无新增循环动画；
 *   6. WorkbenchTabs 交互（零依赖自定义 Vue 渲染器真实挂载：ResizeObserver 分区、
 *      "▾ +N" 收纳浮层、右键菜单、事件上抛、点击外部 / Esc 关闭、卸载清理）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRenderer, h, nextTick, reactive, ref } from 'vue'

import {
  checkStyle,
  checkTemplate,
  loadLocales,
  loadSfc,
  read,
  translateWith,
} from './helpers/sfc-ssr.mjs'
import { createAgentWorkbenchAdapter } from '../packages/agent/src/workbench/agentAdapter.mjs'
import * as recent from '../packages/agent/src/components/codeHub/recentWorkspaces.mjs'
import { createDefaultLayout, PRIMARY_GROUP_ID } from '../src/workbench/layoutModel.mjs'
import {
  AGENT_TAB_PARTITION_PX,
  agentProjectContextMenuState,
  partitionOverflowAgentTabs,
  projectGroupTabs,
} from '../src/workbench/workbenchShellModel.mjs'
import * as workbenchRegistry from '../src/workbench/workbenchRegistry.mjs'

const TABS_SFC = 'src/components/workbench/WorkbenchTabs.vue'
const GROUP_SFC = 'src/components/workbench/WorkbenchGroup.vue'
const SHELL_SFC = 'src/components/workbench/WorkbenchShell.vue'
const CODEHUB_SFC = 'packages/agent/src/components/codeHub/index.vue'
const PANEL_SFC = 'packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue'
const MODEL_MJS = 'src/workbench/workbenchShellModel.mjs'
const ADAPTER_MJS = 'packages/agent/src/workbench/agentAdapter.mjs'
const RECENT_MJS = 'packages/agent/src/components/codeHub/recentWorkspaces.mjs'

// 工作区在 autocrlf=true 下是 CRLF：源码断言统一按 LF 匹配， checkout 形态无关
const src = relative => read(relative).replace(/\r\n/g, '\n')

// ---------------------------------------------------------------------------
// 1. recentWorkspaces 纯函数
// ---------------------------------------------------------------------------

const rec = (cwd, extra = {}) => ({
  key: recent.normalizeWorkspaceCwdKey(cwd),
  cwd,
  name: recent.workspaceNameFromCwd(cwd),
  lastAgentType: '',
  pinned: false,
  lastUsedAt: 0,
  ...extra,
})

test('normalizeWorkspaceCwdKey: trims, unifies slashes, drops trailing slash, lowercases Windows paths only', () => {
  assert.equal(recent.normalizeWorkspaceCwdKey('  D:\\Work\\Repo\\  '), 'd:/work/repo')
  assert.equal(recent.normalizeWorkspaceCwdKey('D:/Work/Repo/'), 'd:/work/repo')
  assert.equal(recent.normalizeWorkspaceCwdKey('D:\\'), 'd:')
  assert.equal(recent.normalizeWorkspaceCwdKey('\\\\Server\\Share\\Proj\\'), '//server/share/proj')
  // POSIX 路径大小写敏感：保留原大小写
  assert.equal(recent.normalizeWorkspaceCwdKey('/Users/me/Repo/'), '/Users/me/Repo')
  assert.notEqual(recent.normalizeWorkspaceCwdKey('/Users/me/Repo'), recent.normalizeWorkspaceCwdKey('/Users/me/repo'))
  // 空串 / 占位 → ''
  for (const value of ['', '   ', null, undefined, '-', '--', '.', './', 'null', 'undefined', '/', '//']) {
    assert.equal(recent.normalizeWorkspaceCwdKey(value), '', `placeholder ${JSON.stringify(value)}`)
  }
  assert.equal(recent.workspaceNameFromCwd('D:\\a\\b\\'), 'b')
  assert.equal(recent.workspaceNameFromCwd(''), '')
  assert.equal(recent.MAX_RECENT_WORKSPACES, 40)
})

test('normalizeRecentWorkspaces: tolerates garbage, dedupes by normalized key, sorts pinned-first then recency', () => {
  const raw = JSON.stringify([
    { cwd: 'D:\\Work\\Alpha', name: 'Alpha', lastAgentType: 'codex', lastUsedAt: 100, pinned: true },
    { cwd: 'D:\\Work\\Beta', name: 'Beta', lastAgentType: 'claudeCode', lastUsedAt: 300 },
    { cwd: 'D:\\Work\\Tie', name: 'Tie', lastUsedAt: 300 },
    // 与 Alpha 同 key（大小写 / 斜杠不敏感）：合并后取较新者的展示字段，置顶取并集
    { cwd: 'd:/work/alpha/', name: 'alpha-newer', lastAgentType: 'claudeCode', lastUsedAt: 500 },
    { cwd: 'D:\\Work\\Gamma', name: 'Gamma', lastUsedAt: 400 },
    { cwd: '', name: '未选择文件夹' },
    { cwd: '   ' },
    { cwd: '-' },
    'garbage', null, 42,
  ])
  const list = recent.normalizeRecentWorkspaces(raw)
  assert.deepEqual(list.map(item => item.key), ['d:/work/alpha', 'd:/work/gamma', 'd:/work/beta', 'd:/work/tie'])
  assert.deepEqual(list[0], {
    key: 'd:/work/alpha', cwd: 'd:/work/alpha/', name: 'alpha-newer', lastAgentType: 'claudeCode', pinned: true, lastUsedAt: 500,
  })
  assert.deepEqual(list[1], rec('D:\\Work\\Gamma', { lastUsedAt: 400 }))
  // 同 lastUsedAt 保持插入顺序（Beta 先于 Tie）；目录缺名时用文件夹名兜底
  assert.deepEqual(list.slice(2).map(item => item.name), ['Beta', 'Tie'])
  // 损坏输入不抛
  assert.deepEqual(recent.normalizeRecentWorkspaces('{not json'), [])
  assert.deepEqual(recent.normalizeRecentWorkspaces(null), [])
  assert.deepEqual(recent.normalizeRecentWorkspaces(7), [])
})

test('recent workspace lists return the input reference when nothing changes (skip persistence)', () => {
  const list = recent.normalizeRecentWorkspaces([{ cwd: 'D:/a', lastUsedAt: 1 }, { cwd: 'D:/b', lastUsedAt: 2 }])
  assert.equal(recent.normalizeRecentWorkspaces(list), list)
  assert.equal(recent.normalizeRecentWorkspaces(JSON.stringify(list)).length, 2)
  assert.equal(recent.mergeRecentWorkspacesFromTabs(list, []), list)
  assert.equal(recent.mergeRecentWorkspacesFromTabs(list, [{ cwd: '', agentType: 'codex' }]), list)
  assert.equal(recent.mergeRecentWorkspacesFromHomeProjects(list, { projects: [] }), list)
  assert.equal(recent.mergeRecentWorkspaceLists(list, '[]'), list)
  assert.equal(recent.togglePinRecentWorkspace(list, 'D:/missing'), list)
  assert.equal(recent.removeRecentWorkspace(list, 'D:/missing'), list)
  assert.equal(recent.filterRecentWorkspaces(list, '   '), list)
  assert.equal(recent.upsertRecentWorkspace(list, { cwd: '  ' }), list)
})

test('upsertRecentWorkspace: closing a project always lands it on top (below pinned), older records never reorder', () => {
  let list = recent.normalizeRecentWorkspaces([
    { cwd: 'D:/a', lastUsedAt: 100 },
    { cwd: 'D:/b', lastUsedAt: 300 },
    { cwd: 'D:/pin', lastUsedAt: 10, pinned: true },
  ])
  assert.deepEqual(list.map(item => item.name), ['pin', 'b', 'a'])
  // 关闭 a：lastUsedAt 抬到 now → 非置顶组内第一（名称以本次记录为准）
  list = recent.upsertRecentWorkspace(list, { cwd: 'D:\\a\\', name: 'A', agentType: 'codex', usedAt: 1000 })
  assert.deepEqual(list.map(item => item.name), ['pin', 'A', 'b'])
  assert.deepEqual(list[1], { key: 'd:/a', cwd: 'D:\\a\\', name: 'A', lastAgentType: 'codex', pinned: false, lastUsedAt: 1000 })
  // 更旧的使用记录：不抬时间、不改顺序
  const before = list
  list = recent.upsertRecentWorkspace(list, { cwd: 'D:/b', agentType: 'claudeCode', usedAt: 50 })
  assert.equal(list[2].lastUsedAt, 300)
  assert.deepEqual(list.map(item => item.name), ['pin', 'A', 'b'])
  // 全部字段未变 → 同一引用
  assert.equal(recent.upsertRecentWorkspace(list, { cwd: 'D:\\a\\', name: 'A', agentType: 'codex', usedAt: 1000 }), list)
  // 新记录：名称缺省取文件夹名，插入后仍按置顶优先 + 时间降序
  list = recent.upsertRecentWorkspace(list, { cwd: '/Users/me/New', agentType: 'codex', usedAt: 2000 })
  assert.deepEqual(list.map(item => item.name), ['pin', 'New', 'A', 'b'])
  assert.equal(list[1].cwd, '/Users/me/New')
  assert.ok(before !== list)
})

test('mergeRecentWorkspacesFromTabs: seeds open projects in tab order and refreshes metadata without bumping recency', () => {
  const base = recent.normalizeRecentWorkspaces([{ cwd: 'D:/old', lastUsedAt: 5000, name: 'old' }])
  const tabs = [
    { agentType: 'claudeCode', cwd: '', name: '未选择文件夹' }, // 无目录：跳过
    { agentType: 'claudeCode', cwd: 'D:\\Work\\A', name: 'A' },
    { agentType: 'codex', cwd: 'D:/Work/B', name: 'B' },
    { agentType: 'codex', cwd: 'D:/Work/A', name: 'A' }, // 同目录另一家：不重复
    { agentType: 'claudeCode', cwd: '-', name: '-' }, // 占位：跳过
    { agentType: 'codex', cwd: 'D:/old', name: 'old' }, // 已有：不抬 recency
  ]
  const merged = recent.mergeRecentWorkspacesFromTabs(base, tabs, 9000)
  assert.deepEqual(merged.map(item => item.key), ['d:/work/a', 'd:/work/b', 'd:/old'])
  assert.equal(merged[0].lastAgentType, 'claudeCode')
  assert.equal(merged[0].lastUsedAt, 9000)
  assert.equal(merged[1].lastUsedAt, 8999)
  assert.equal(merged[1].lastAgentType, 'codex')
  // 已有记录：时间不变；lastAgentType 为空时补成当前打开它的智能体
  assert.equal(merged[2].lastUsedAt, 5000)
  assert.equal(merged[2].lastAgentType, 'codex')
  // 再同步一次：无变化 → 同一引用
  assert.equal(recent.mergeRecentWorkspacesFromTabs(merged, tabs, 9500), merged)
  // 记录里的 lastAgentType 若当前并未打开该项目，改为当前打开方（行点击直达已打开页签）
  const stale = recent.normalizeRecentWorkspaces([{ cwd: 'D:/x', lastUsedAt: 7000, lastAgentType: 'codex', pinned: true }])
  const refreshed = recent.mergeRecentWorkspacesFromTabs(stale, [{ agentType: 'claudeCode', cwd: 'D:/x', name: 'x' }], 0)
  assert.equal(refreshed[0].lastAgentType, 'claudeCode')
  assert.equal(refreshed[0].pinned, true)
  assert.equal(refreshed[0].lastUsedAt, 7000)
  // now 缺省：新增记录按页签顺序稳定排列
  const seeded = recent.mergeRecentWorkspacesFromTabs([], tabs.slice(1, 4))
  assert.deepEqual(seeded.map(item => item.key), ['d:/work/a', 'd:/work/b'])
  assert.ok(seeded.every(item => item.lastUsedAt === 0))
})

test('mergeRecentWorkspacesFromHomeProjects: disk session history lifts recency only when newer than the local record', () => {
  const base = recent.normalizeRecentWorkspaces([{ cwd: 'D:/r1', lastUsedAt: 1000 }, { cwd: 'D:/r2', lastUsedAt: 1000 }])
  const iso = Date.parse('2026-12-20T08:00:00.000Z')
  const payload = {
    hasRecent: true,
    projects: [
      { agentType: 'codex', projectName: 'r1', cwd: 'D:\\r1', updatedAt: 5000, chatName: '新对话' },
      { agentType: 'claudeCode', projectName: 'r2', cwd: 'D:/r2', updatedAt: 100 },
      { agentType: 'claudeCode', projectName: 'r3', cwd: 'D:/r3', updatedAt: '2026-12-20T08:00:00.000Z' },
      { agentType: 'claudeCode', projectName: '', cwd: '' },
      null,
    ],
  }
  const merged = recent.mergeRecentWorkspacesFromHomeProjects(base, payload)
  const byName = Object.fromEntries(merged.map(item => [item.name, item]))
  assert.equal(byName.r1.lastUsedAt, 5000)
  assert.equal(byName.r1.lastAgentType, 'codex')
  assert.equal(byName.r2.lastUsedAt, 1000)
  assert.equal(byName.r2.lastAgentType, 'claudeCode', 'older record only fills a blank lastAgentType')
  assert.equal(byName.r3.lastUsedAt, iso)
  assert.equal(byName.r3.lastAgentType, 'claudeCode')
  assert.deepEqual(merged.map(item => item.name), ['r3', 'r1', 'r2'])
  // 同样接受纯数组
  const fromArray = recent.mergeRecentWorkspacesFromHomeProjects([], [{ cwd: 'D:/solo', projectName: 'solo', agentType: 'codex', updatedAt: 9 }])
  assert.deepEqual(fromArray.map(item => item.name), ['solo'])
  // 无时间戳的条目：新增但不抬升已有记录
  const noTs = recent.mergeRecentWorkspacesFromHomeProjects(base, { projects: [{ cwd: 'D:/r1', projectName: 'r1', agentType: 'codex' }] })
  assert.equal(noTs[0].lastUsedAt, 1000)
})

test('togglePinRecentWorkspace / removeRecentWorkspace / filterRecentWorkspaces', () => {
  let list = recent.normalizeRecentWorkspaces([{ cwd: 'D:/a', lastUsedAt: 100 }, { cwd: 'D:/b', lastUsedAt: 300 }])
  assert.deepEqual(list.map(item => item.name), ['b', 'a'])
  const pinned = recent.togglePinRecentWorkspace(list, 'D:/a')
  assert.deepEqual(pinned.map(item => [item.name, item.pinned]), [['a', true], ['b', false]])
  assert.equal(list[1].pinned, false, 'input list is not mutated')
  const unpinned = recent.togglePinRecentWorkspace(pinned, 'd:\\A\\')
  assert.deepEqual(unpinned.map(item => item.name), ['b', 'a'])
  const removed = recent.removeRecentWorkspace(pinned, 'D:\\b\\')
  assert.deepEqual(removed.map(item => item.name), ['a'])
  // 过滤：大小写不敏感、路径斜杠不敏感、匹配名称或路径
  const pool = recent.normalizeRecentWorkspaces([
    { cwd: 'D:\\Work\\Alpha', lastUsedAt: 3 },
    { cwd: 'D:/work/beta', lastUsedAt: 2 },
    { cwd: '/Users/me/Alpha', lastUsedAt: 1 },
  ])
  assert.equal(recent.filterRecentWorkspaces(pool, ''), pool)
  assert.deepEqual(recent.filterRecentWorkspaces(pool, ' ALPHA ').map(item => item.cwd), ['D:\\Work\\Alpha', '/Users/me/Alpha'])
  assert.deepEqual(recent.filterRecentWorkspaces(pool, 'work\\alp').map(item => item.cwd), ['D:\\Work\\Alpha'])
  assert.deepEqual(recent.filterRecentWorkspaces(pool, '/users'), [pool[2]], 'POSIX path search is also case-insensitive')
  assert.deepEqual(recent.filterRecentWorkspaces(pool, 'zzz'), [])
})

test('projectRecentWorkspacesWithOpenState marks per-agent open tabs for one-tap switching', () => {
  const list = recent.normalizeRecentWorkspaces([
    { cwd: 'D:/x', lastUsedAt: 3, lastAgentType: 'codex' },
    { cwd: 'D:/y', lastUsedAt: 2, lastAgentType: 'claudeCode' },
    { cwd: 'D:/z', lastUsedAt: 1 },
  ])
  const openTabs = [
    { id: 'c:x', agentType: 'claudeCode', cwd: 'D:\\x' },
    { id: 'k:x', agentType: 'codex', cwd: 'D:/x' },
    { id: 'k:none', agentType: 'codex', cwd: '' },
  ]
  const [x, y, z] = recent.projectRecentWorkspacesWithOpenState(list, openTabs)
  assert.equal(x.open, true)
  assert.deepEqual(x.openByAgent, { claudeCode: true, codex: true })
  assert.equal(x.openTab.id, 'k:x', 'prefers the tab of lastAgentType')
  assert.equal(x.openTabsByAgent.claudeCode.id, 'c:x')
  assert.equal(y.open, false)
  assert.equal(y.openTab, null)
  assert.deepEqual(y.openByAgent, {})
  assert.equal(z.open, false)
  assert.equal(list[0].open, undefined, 'projection does not mutate the stored record')
})

test('mergeRecentWorkspaceLists (setting hydration) keeps local pins and takes the newer display fields', () => {
  const local = recent.normalizeRecentWorkspaces([{ cwd: 'D:/a', lastUsedAt: 100, pinned: true, name: 'local-a' }])
  const remote = JSON.stringify([
    { cwd: 'D:/a', lastUsedAt: 900, name: 'remote-a', lastAgentType: 'codex' },
    { cwd: 'D:/b', lastUsedAt: 50, name: 'b' },
    { cwd: '', name: 'junk' },
  ])
  const merged = recent.mergeRecentWorkspaceLists(local, remote)
  assert.deepEqual(merged.map(item => item.key), ['d:/a', 'd:/b'])
  assert.deepEqual(merged[0], { key: 'd:/a', cwd: 'D:/a', name: 'remote-a', lastAgentType: 'codex', pinned: true, lastUsedAt: 900 })
  assert.equal(local[0].pinned, true)
  assert.equal(recent.mergeRecentWorkspaceLists(merged, remote), merged)
})

test('recent workspace cap is 40 and pinning protects a record from being trimmed', () => {
  assert.equal(recent.MAX_RECENT_WORKSPACES, 40)
  const raw = [
    ...Array.from({ length: 41 }, (_, i) => ({ cwd: `D:/p${String(i).padStart(2, '0')}`, lastUsedAt: 1000 + i })),
    { cwd: 'D:/pinned-old', lastUsedAt: 1, pinned: true },
    { cwd: 'D:/pinned-older', lastUsedAt: 2, pinned: true },
  ]
  const list = recent.normalizeRecentWorkspaces(raw)
  assert.equal(list.length, 40)
  assert.deepEqual(list.slice(0, 2).map(item => item.name), ['pinned-older', 'pinned-old'])
  // 最旧的置顶项仍在；最新的 38 条非置顶记录（p40…p03）保留，p00–p02 被裁掉
  assert.equal(list.at(-1).name, 'p03')
  assert.ok(!list.some(item => ['p00', 'p01', 'p02'].includes(item.name)))
})

// ---------------------------------------------------------------------------
// 2. partitionOverflowAgentTabs / 右键菜单可用态
// ---------------------------------------------------------------------------

// 与 projectGroupTabs 的 cluster 投影同形（type: 'agent' 让 strip 把页签归入 agent 区）
const projectTab = (i, extra = {}) => ({
  key: `agent-project:p${i}`,
  kind: 'agent-project',
  itemId: 'agent:codehub',
  type: 'agent',
  projectId: `p${i}`,
  clusterIndex: i - 1,
  title: `项目${i}`,
  active: false,
  running: false,
  pending: false,
  notification: false,
  cwd: `D:/repo/p${i}`,
  agentType: 'claudeCode',
  iconClass: '',
  iconStyle: null,
  closable: true,
  ...extra,
})
const ADD_TAB = Object.freeze({ key: 'agent:codehub:add', kind: 'agent-add', itemId: 'agent:codehub', type: 'agent', title: '', closable: false })
const cluster = (count, { activeIndex = 0, extra = {} } = {}) => [
  ...Array.from({ length: count }, (_, i) => projectTab(i + 1, { active: i === activeIndex, ...extra })),
  ADD_TAB,
]
const titles = tabs => tabs.map(tab => tab.title)

test('partition: unknown width or a single project tab keeps everything visible', () => {
  for (const width of [0, -1, NaN, undefined, Infinity, 'wide']) {
    const tabs = cluster(6, { activeIndex: 5 })
    const result = partitionOverflowAgentTabs(tabs, width)
    assert.equal(result.visibleProjectTabs.length, 6, `width ${width}`)
    assert.deepEqual(result.overflowProjectTabs, [])
    assert.equal(result.addTab, ADD_TAB)
    assert.equal(result.overflowHasRunning || result.overflowHasPending || result.overflowHasNotification, false)
    assert.equal(result.cramped, false)
  }
  // 单项目页签：永不收纳；窄到放不下才进入 cramped
  const single = partitionOverflowAgentTabs(cluster(1), 1000)
  assert.equal(single.visibleProjectTabs.length, 1)
  assert.equal(single.cramped, false)
  assert.equal(partitionOverflowAgentTabs(cluster(1), 152).cramped, false)
  assert.equal(partitionOverflowAgentTabs(cluster(1), 140).cramped, true)
  const placeholder = partitionOverflowAgentTabs([{ key: 'agent:codehub:placeholder', kind: 'agent-placeholder', active: false }, ADD_TAB], 100)
  assert.equal(placeholder.visibleProjectTabs.length, 1)
  assert.equal(placeholder.cramped, true)
  assert.equal(partitionOverflowAgentTabs([], 500).addTab, null)
})

test('partition: zero overflow when everything fits at minimum widths, otherwise compress to capacity', () => {
  // 3 页签（激活 122 + 其余 74×2 + "+" 30 = 300）：恰好放下 → 不收纳
  const fits = partitionOverflowAgentTabs(cluster(3), 300)
  assert.equal(fits.visibleProjectTabs.length, 3)
  assert.deepEqual(fits.overflowProjectTabs, [])
  assert.equal(fits.cramped, false)
  // 少 1px：容量 = 1 + floor((299-30-46-122)/74) = 2
  const squeezed = partitionOverflowAgentTabs(cluster(3), 299)
  assert.deepEqual(titles(squeezed.visibleProjectTabs), ['项目1', '项目2'])
  assert.deepEqual(titles(squeezed.overflowProjectTabs), ['项目3'])
  assert.equal(squeezed.addTab, ADD_TAB)
  assert.equal(squeezed.cramped, false)
  // 6 页签 / 400px：容量 = 1 + floor((400-30-46-122)/74) = 3
  const six = partitionOverflowAgentTabs(cluster(6), 400)
  assert.deepEqual(titles(six.visibleProjectTabs), ['项目1', '项目2', '项目3'])
  assert.deepEqual(titles(six.overflowProjectTabs), ['项目4', '项目5', '项目6'])
  // 自定义尺寸参数生效
  const custom = partitionOverflowAgentTabs(cluster(6), 400, { minTabPx: 40, activeMinTabPx: 60, addBtnPx: 10, overflowBtnPx: 20 })
  assert.deepEqual(titles(custom.visibleProjectTabs), ['项目1', '项目2', '项目3', '项目4', '项目5', '项目6'])
  assert.deepEqual(custom.overflowProjectTabs, [])
})

test('partition: the active tab is always swapped into the visible strip, the displaced tab goes to overflow in cluster order', () => {
  // 激活页签在末位（容量 3）：与可见区末位（项目3）置换
  const last = partitionOverflowAgentTabs(cluster(6, { activeIndex: 5 }), 400)
  assert.deepEqual(titles(last.visibleProjectTabs), ['项目1', '项目2', '项目6'])
  assert.deepEqual(titles(last.overflowProjectTabs), ['项目3', '项目4', '项目5'])
  assert.equal(last.visibleProjectTabs.at(-1).active, true)
  assert.ok(last.overflowProjectTabs.every(tab => !tab.active))
  // 激活在倒数第二：被换出的项目3 排在收纳区首位
  const middle = partitionOverflowAgentTabs(cluster(6, { activeIndex: 4 }), 400)
  assert.deepEqual(titles(middle.visibleProjectTabs), ['项目1', '项目2', '项目5'])
  assert.deepEqual(titles(middle.overflowProjectTabs), ['项目3', '项目4', '项目6'])
  // 容量 1 且极窄：只剩激活页签 + "+" + "▾"，进入 cramped
  const tight = partitionOverflowAgentTabs(cluster(2, { activeIndex: 1 }), 170)
  assert.deepEqual(titles(tight.visibleProjectTabs), ['项目2'])
  assert.deepEqual(titles(tight.overflowProjectTabs), ['项目1'])
  assert.equal(tight.cramped, true)
  // 无激活页签（焦点在另一栏）：不置换
  const noneActive = partitionOverflowAgentTabs(cluster(5, { activeIndex: -1 }), 300)
  assert.deepEqual(titles(noneActive.visibleProjectTabs), ['项目1', '项目2'])
  assert.deepEqual(titles(noneActive.overflowProjectTabs), ['项目3', '项目4', '项目5'])
  assert.equal(noneActive.cramped, false)
})

test('partition: overflow flags aggregate hidden-tab state only and inputs are never mutated', () => {
  const tabs = cluster(6, {
    extra: {},
  })
  Object.assign(tabs[0], { running: true, notification: true }) // 可见区：不计入
  Object.assign(tabs[3], { running: true })
  Object.assign(tabs[4], { pending: true })
  Object.assign(tabs[5], { notification: true })
  const snapshot = JSON.stringify(tabs)
  const result = partitionOverflowAgentTabs(tabs, 400)
  assert.deepEqual(
    [result.overflowHasRunning, result.overflowHasPending, result.overflowHasNotification],
    [true, true, true],
  )
  assert.equal(JSON.stringify(tabs), snapshot)
  // 返回的是同一批页签对象（strip 直接复用，不拷贝）
  assert.equal(result.visibleProjectTabs[0], tabs[0])
  assert.equal(result.addTab, ADD_TAB)
  // 只有可见区有状态 → 收纳标志为 false
  const visibleOnly = cluster(6)
  Object.assign(visibleOnly[0], { running: true, pending: true, notification: true })
  const quiet = partitionOverflowAgentTabs(visibleOnly, 400)
  assert.deepEqual(
    [quiet.overflowHasRunning, quiet.overflowHasPending, quiet.overflowHasNotification],
    [false, false, false],
  )
})

// 以下阈值均在无头 Chrome 中用 WorkbenchTabs 的真实 CSS 逐像素验证过（区宽 63–1400px 零溢出）。
test('partition layout hints: cramped / loneActive / iconless match the CSS fallback states', () => {
  const flags = result => [result.cramped, result.loneActive, result.iconless]
  // 宽度未知 / 全部放得下：不做任何压缩提示；单激活页签仍需 loneActive（它是唯一弹性项）
  assert.deepEqual(flags(partitionOverflowAgentTabs(cluster(6), 0)), [false, false, false])
  assert.deepEqual(flags(partitionOverflowAgentTabs(cluster(6, { activeIndex: 5 }), 900)), [false, false, false])
  assert.deepEqual(flags(partitionOverflowAgentTabs(cluster(1), 1000)), [false, true, false])
  assert.deepEqual(flags(partitionOverflowAgentTabs(cluster(1, { activeIndex: -1 }), 1000)), [false, false, false])
  // 单激活页签 152–219px：放得下所以不紧凑，但 flex-shrink 之和 0.6 < 1 → loneActive
  assert.deepEqual(flags(partitionOverflowAgentTabs(cluster(1), 152)), [false, true, false])
  assert.deepEqual(flags(partitionOverflowAgentTabs(cluster(1), 219)), [false, true, false])
  // 低于 122 + 30：紧凑；页签均宽（140 - 26 = 114）仍容得下图标 → 不 iconless
  assert.deepEqual(flags(partitionOverflowAgentTabs(cluster(1), 151)), [true, true, false])
  assert.deepEqual(flags(partitionOverflowAgentTabs(cluster(1), 140)), [true, true, false])
  // 应用最小窗口下 agent 区约 69px：单项目（69 - 26 = 43px）仍容得下图标；再窄 8px 即纯色块
  assert.deepEqual(flags(partitionOverflowAgentTabs(cluster(1), 69)), [true, true, false])
  // 容量 1 + "▾"：页签只剩 69 - 26 - 34 = 9px → 纯色块
  assert.deepEqual(flags(partitionOverflowAgentTabs(cluster(2, { activeIndex: 1 }), 69)), [true, true, true])
  assert.deepEqual(flags(partitionOverflowAgentTabs(cluster(2, { activeIndex: 1 }), 96)), [true, true, false])
  assert.deepEqual(flags(partitionOverflowAgentTabs(cluster(1), 61)), [true, true, true])
  assert.deepEqual(flags(partitionOverflowAgentTabs(cluster(2, { activeIndex: 1 }), 69)), [true, true, true])
  assert.deepEqual(flags(partitionOverflowAgentTabs(cluster(6, { activeIndex: 5 }), 69)), [true, true, true])
  // 容量 1：可见区只剩激活页签 + "▾"（122 + 46 + 30 = 198）——197px 仍紧凑，198px 起不紧凑，
  // 但激活页签是唯一弹性项 → loneActive 持续到容量升为 2（272px）为止
  assert.deepEqual(flags(partitionOverflowAgentTabs(cluster(6, { activeIndex: 5 }), 197)), [true, true, false])
  assert.deepEqual(flags(partitionOverflowAgentTabs(cluster(6, { activeIndex: 5 }), 198)), [false, true, false])
  assert.deepEqual(flags(partitionOverflowAgentTabs(cluster(6, { activeIndex: 5 }), 262)), [false, true, false])
  assert.deepEqual(flags(partitionOverflowAgentTabs(cluster(6, { activeIndex: 5 }), 272)), [false, false, false])
  // 多个可见页签共同收缩：flex-shrink 之和 ≥ 1，无需 loneActive
  assert.deepEqual(flags(partitionOverflowAgentTabs(cluster(6), 400)), [false, false, false])
  // 自定义紧凑态尺寸参数参与 iconless 判定
  assert.equal(partitionOverflowAgentTabs(cluster(1), 140, { iconlessBelowPx: 120 }).iconless, true)
  assert.equal(partitionOverflowAgentTabs(cluster(1), 140, { crampedAddBtnPx: 120 }).iconless, true)
})

test('agentProjectContextMenuState: idle-tab availability and "open in other agent" targets', () => {
  const tabs = cluster(3)
  Object.assign(tabs[0], { running: true })
  Object.assign(tabs[2], { pending: true })
  const agents = [
    { key: 'claudeCode', name: 'Claude Code' },
    { key: 'codex', name: 'GPT Codex' },
    { key: 'codeBuddy', name: 'WorkBuddy' },
  ]
  // 右键运行中的项目1：其他两页签一待确认一闲置
  const onRunning = agentProjectContextMenuState(tabs[0], { tabs, agents })
  assert.deepEqual(onRunning, { canCloseOthers: true, canCloseAll: true, otherAgents: agents.slice(1) })
  // 右键闲置的项目2：其他页签都在忙 → "收起其他"禁用，"收起全部"因自身闲置仍可用
  const onIdle = agentProjectContextMenuState(tabs[1], { tabs, agents })
  assert.deepEqual(onIdle, { canCloseOthers: false, canCloseAll: true, otherAgents: agents.slice(1) })
  // 全部忙碌 → 两项都禁用
  const allBusy = cluster(2, { extra: { running: true } })
  assert.deepEqual(agentProjectContextMenuState(allBusy[0], { tabs: allBusy }), { canCloseOthers: false, canCloseAll: false, otherAgents: [] })
  // 未锁定目录：不展示其他智能体
  const noCwd = agentProjectContextMenuState({ ...tabs[1], cwd: '' }, { tabs, agents })
  assert.deepEqual(noCwd.otherAgents, [])
  // 非项目页签 / 空入参安全
  assert.deepEqual(agentProjectContextMenuState({ kind: 'item' }, { tabs }), { canCloseOthers: false, canCloseAll: false, otherAgents: [] })
  assert.deepEqual(agentProjectContextMenuState(null), { canCloseOthers: false, canCloseAll: false, otherAgents: [] })
})

// ---------------------------------------------------------------------------
// 3. agentAdapter 轻量字段 / 可选端口 + projectAgentCluster 透传
// ---------------------------------------------------------------------------

test('agent adapter projects cwd / agentName strings and delegates the optional project-launcher ports', () => {
  const calls = []
  const adapter = createAgentWorkbenchAdapter({
    getTabs: () => [
      {
        id: 'claudeCode:proj-1', projectId: 'proj-1', agentType: 'claudeCode', name: 'Alpha',
        cwd: 'D:\\Work\\Alpha', agentName: 'Claude Code', runningCount: 1, hasPendingTool: false, hasDoneNotification: false,
        iconClass: 'ic', iconStyle: { color: 'red' }, messages: ['secret'], chats: ['secret'],
      },
      { id: 'codex:proj-9', projectId: 'proj-9', agentType: 'codex', name: 'Beta', runningCount: 0, hasPendingTool: true, hasDoneNotification: true },
    ],
    getActiveProject: () => 'codex:proj-9',
    activateProject: () => {},
    openProjectInAgent: (agentType, cwd) => { calls.push(['open', agentType, cwd]); return true },
    closeIdleProjects: options => { calls.push(['closeIdle', options]); return 2 },
    getRegisteredAgents: () => [{ key: 'codex', name: 'GPT Codex', iconClass: 'icon-codex', iconStyle: { fontSize: '18px' } }],
  })
  const snapshot = adapter.getSnapshot()
  assert.deepEqual(Object.keys(snapshot.tabs[0]).sort(), [
    'agentName', 'agentType', 'cwd', 'iconClass', 'iconStyle', 'id', 'notification', 'pending', 'projectId', 'running', 'title', 'workspaceKey',
  ])
  assert.equal(snapshot.tabs[0].cwd, 'D:\\Work\\Alpha')
  assert.equal(snapshot.tabs[0].agentName, 'Claude Code')
  // 缺省安全：只给轻量字符串，绝不透传会话 / 消息
  assert.equal(snapshot.tabs[1].cwd, '')
  assert.equal(snapshot.tabs[1].agentName, '')

  assert.equal(adapter.openProjectInAgent('codex', 'D:/x'), true)
  assert.equal(adapter.closeIdleProjects({ exceptProjectId: '' }), 2)
  assert.deepEqual(adapter.getRegisteredAgents(), [{ key: 'codex', name: 'GPT Codex', iconClass: 'icon-codex', iconStyle: { fontSize: '18px' } }])
  assert.deepEqual(calls, [['open', 'codex', 'D:/x'], ['closeIdle', { exceptProjectId: '' }]])

  // port 未提供 → 明确的安全缺省，不抛
  const minimal = createAgentWorkbenchAdapter({ getTabs: () => [], activateProject: () => {} })
  assert.equal(minimal.openProjectInAgent('codex', 'D:/x'), false)
  assert.equal(minimal.closeIdleProjects({}), 0)
  assert.deepEqual(minimal.getRegisteredAgents(), [])
})

test('projectAgentCluster passes agentType / cwd through to the strip and feeds the context menu state', () => {
  const adapter = createAgentWorkbenchAdapter({
    getTabs: () => [
      { id: 'claudeCode:proj-1', projectId: 'proj-1', agentType: 'claudeCode', name: 'Alpha', cwd: 'D:\\Work\\Alpha', runningCount: 1 },
      { id: 'codex:proj-9', projectId: 'proj-9', agentType: 'codex', name: 'Beta', cwd: '', hasPendingTool: true },
    ],
    getActiveProject: () => 'codex:proj-9',
    activateProject: () => {},
    getRegisteredAgents: () => [
      { key: 'claudeCode', name: 'Claude Code', iconClass: 'ic-claude', iconStyle: {} },
      { key: 'codex', name: 'GPT Codex', iconClass: 'ic-codex', iconStyle: { fontSize: '18px' } },
    ],
  })
  const snapshot = adapter.getSnapshot()
  const tabs = projectGroupTabs(createDefaultLayout(), PRIMARY_GROUP_ID, { adapterSnapshots: { [workbenchRegistry.AGENT_ITEM_ID]: snapshot } })
  const [alpha, beta, add] = tabs
  assert.equal(add.kind, 'agent-add')
  assert.equal(alpha.agentType, 'claudeCode')
  assert.equal(alpha.cwd, 'D:\\Work\\Alpha')
  assert.equal(alpha.running, true)
  assert.equal(alpha.active, false)
  assert.equal(beta.agentType, 'codex')
  assert.equal(beta.cwd, '')
  assert.equal(beta.pending, true)
  assert.equal(beta.active, true)
  // 右键 Alpha：Codex 可接手同目录；Beta 等待确认不算闲置、Alpha 自身运行中
  const state = agentProjectContextMenuState(alpha, { tabs, agents: adapter.getRegisteredAgents() })
  assert.deepEqual(state.otherAgents.map(agent => agent.key), ['codex'])
  assert.equal(state.canCloseOthers, false)
  assert.equal(state.canCloseAll, false)
  assert.deepEqual(agentProjectContextMenuState(beta, { tabs, agents: adapter.getRegisteredAgents() }).otherAgents, [])
})

// ---------------------------------------------------------------------------
// 4. SFC 编译（template + script + style 全部零报错）
// ---------------------------------------------------------------------------

test('WorkbenchTabs / Group / Shell / codeHub / CliAgentPanelShell compile (template + script + style)', () => {
  for (const [relative, id] of [
    [TABS_SFC, 'wb-tabs-recent-compile'],
    [GROUP_SFC, 'wb-group-recent-compile'],
    [SHELL_SFC, 'wb-shell-recent-compile'],
    [CODEHUB_SFC, 'codehub-recent-compile'],
    [PANEL_SFC, 'cli-panel-recent-compile'],
  ]) {
    const { descriptor } = checkTemplate(relative, id)
    checkStyle(descriptor, relative, id)
    assert.ok(descriptor.styles.length >= 1, `${relative} keeps its style block`)
  }
})

// ---------------------------------------------------------------------------
// 5. 接线契约（源码断言）
// ---------------------------------------------------------------------------

test('CliAgentPanelShell exposes openProjectByCwd: reuse or create a locked project, scan history, auto-select', () => {
  const source = src(PANEL_SFC)
  assert.match(source, /defineExpose\(\{[\s\S]*?openProjectByCwd,[\s\S]*?\}\)/)
  const start = source.indexOf('function openProjectByCwd(cwd) {')
  assert.ok(start >= 0)
  const body = source.slice(start, source.indexOf('\nasync function fetchScanSummaries', start))
  // 已有同目录项目 → 直接切换并返回 id
  assert.match(body, /const existing = findProjectByCwd\(target\)[\s\S]*switchProject\(existing\.id\)[\s\S]*return existing\.id/)
  // 没有空占位才新建；目录锁定 + 记为最近目录 + 保存 + 返回 proj.id
  assert.match(body, /const proj = reusableEmptyActiveProject\(\) \|\| \{[\s\S]*id: nextProjectId\(\)/)
  assert.match(body, /proj\.cwd = target\n\s*proj\.cwdLocked = true/)
  // 新建的原始对象入列后不被 Vue 追踪：异步读写必须经响应式代理
  assert.match(body, /if \(!projects\.value\.includes\(proj\)\) projects\.value\.push\(proj\)\n\s*(?:\/\/[^\n]*\n\s*)?const live = projects\.value\.find\(p => p\.id === proj\.id\) \|\| proj\n\s*setLastProjectCwd\(target\)\n\s*switchProject\(proj\.id\)\n\s*saveHistory\(\)/)
  assert.match(body, /sidebarLoading\.value = true[\s\S]*await loadProjectChatsFromScan\(live, target\)[\s\S]*finally \{\s*sidebarLoading\.value = false/)
  // 扫描后兜底选中第一条最新历史对话（仅当仍停在本项目且没有选中会话）
  assert.match(body, /activeProjectId\.value === proj\.id && !activeChatId\.value && \(live\.chats \|\| \[\]\)\.length[\s\S]*switchChat\(getLatestChatId\(live\.chats\)/)
  assert.match(body, /const chat = createNewChat\(\)\n\s*chat\.cwd = target\n\s*live\.chats = \[chat\]/)
  assert.ok(/\n\s+return proj\.id\n\}/.test(body), 'returns the project id synchronously')
  assert.match(body, /if \(!target\) return null/)
})

const RESERVED_I18N = {
  [CODEHUB_SFC]: [
    ['codehub.recentProjectsTitle', '最近与常用项目', 'Recent & Pinned Projects'],
    ['codehub.searchRecentProjects', '搜索项目名称或路径...', 'Search project name or path...'],
    ['codehub.noMatchingProjects', '未找到匹配的历史项目', 'No matching recent projects'],
    ['codehub.newFolderSection', '打开新文件夹 / 新建项目', 'Open New Folder / New Project'],
    ['codehub.openWithAgent', '用 {name} 打开', 'Open with {name}'],
    ['codehub.alreadyOpenWithAgent', '已在 {name} 中打开（点击切换）', 'Already open in {name} (click to switch)'],
    ['codehub.pinProject', '置顶常用项目', 'Pin project'],
    ['codehub.unpinProject', '取消置顶', 'Unpin project'],
    ['codehub.removeRecentProject', '从最近列表移除', 'Remove from recent list'],
  ],
  [TABS_SFC]: [
    ['codehub.closeIdleOtherTabs', '收起其他闲置项目', 'Close Other Idle Projects'],
    ['codehub.closeIdleAllTabs', '收起全部闲置项目', 'Close All Idle Projects'],
    ['codehub.openInOtherAgent', '用其他智能体打开此目录', 'Open Folder in Another Agent'],
    ['codehub.closeKeepHistoryHint', '收起页签（历史项目保留）', 'Close Tab (kept in recent projects)'],
    ['codehub.openWithAgent', '用 {name} 打开', 'Open with {name}'],
    ['workbench.overflowTabsTitle', '更多已打开项目 ({n})', 'More Open Projects ({n})'],
    ['workbench.searchOpenTabs', '筛选已打开项目...', 'Filter open projects...'],
  ],
}

test('every reserved i18n key is rendered through tWithFallback with zh/en fallbacks (zero bare keys)', () => {
  for (const [relative, keys] of Object.entries(RESERVED_I18N)) {
    const source = src(relative)
    assert.match(source, /function tWithFallback\(key, zhFallback, enFallback = zhFallback, params = undefined\)/, relative)
    for (const [key, zh, en] of keys) {
      const escaped = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const pattern = new RegExp(`tWithFallback\\(\\s*'${escaped(key)}',\\s*'${escaped(zh)}',\\s*'${escaped(en)}'`)
      assert.match(source, pattern, `${relative} should use tWithFallback('${key}', zh, en)`)
    }
  }
})

test('codeHub persists recent workspaces only to localStorage + userData setting and wires the quick-open launcher', () => {
  const source = src(CODEHUB_SFC)
  // 数据边界：只写 localStorage 与 codehubRecentWorkspaces setting，绝不碰 provider 目录
  assert.match(source, /const RECENT_WORKSPACES_STORAGE_KEY = 'codehub_recent_workspaces_v1'/)
  assert.match(source, /localStorage\.getItem\(RECENT_WORKSPACES_STORAGE_KEY\)/)
  assert.match(source, /localStorage\.setItem\(RECENT_WORKSPACES_STORAGE_KEY, JSON\.stringify\(recentWorkspaces\.value\)\)/)
  assert.match(source, /getSetting\(RECENT_WORKSPACES_SETTING_KEY\)/)
  assert.match(source, /setSetting\(RECENT_WORKSPACES_SETTING_KEY, recentWorkspaces\.value\)/)
  assert.match(source, /const RECENT_WORKSPACES_SETTING_KEY = 'codehubRecentWorkspaces'/)
  assert.doesNotMatch(source, /\.claude['"/]|\.codex['"/]|writeFileSync\(/)
  // 关闭即留痕：先记录再删除
  const closeTabStart = source.indexOf('function closeTab(tab) {')
  const closeTabBody = source.slice(closeTabStart, source.indexOf('\nfunction reorderUnifiedTab', closeTabStart))
  assert.ok(closeTabBody.indexOf('rememberClosedWorkspace(tab)') < closeTabBody.indexOf('sessionIndex.deleteProjectTab('))
  assert.match(source, /function rememberClosedWorkspace\(tab\) \{[\s\S]*?upsertRecentWorkspace\(recentWorkspaces\.value, \{[\s\S]*?usedAt: Date\.now\(\)/)
  // 打开启动器：清空搜索 + 合并首页磁盘历史
  assert.match(source, /function openAgentPicker\(reason = 'user'\) \{[\s\S]*?recentQuery\.value = ''[\s\S]*?showAgentPicker\.value = true[\s\S]*?mergeRecentWorkspacesFromDiskHistory\(\)/)
  assert.match(source, /api\.loadRecentProject\(\)[\s\S]*mergeRecentWorkspacesFromHomeProjects\(recentWorkspaces\.value, result\.projects\)/)
  // 首页快捷按钮直达（卸载时移除）
  assert.match(source, /window\.addEventListener\('mindcraft-open-project-picker', onOpenProjectPickerEvent\)/)
  assert.match(source, /window\.removeEventListener\('mindcraft-open-project-picker', onOpenProjectPickerEvent\)/)
  // 有真实目录的项目变化时静默同步入库
  assert.match(source, /function recentWorkspaceSignature\(tabs\)[\s\S]*?\n\}/)
  assert.match(source, /watch\(\s*\[\(\) => indexRestored\.value, \(\) => recentWorkspaceSignature\(unifiedTabs\.value\)\]/)
  // 按目录秒开：已打开直接切；未就绪挂起，就绪瞬间自动执行
  assert.match(source, /let pendingOpenWorkspace = null/)
  assert.match(source, /const pendingOpen = pendingOpenWorkspace\n\s*if \(pendingOpen && pendingOpen\.agentKey === key\) \{\s*pendingOpenWorkspace = null\s*nextTick\(\(\) => openWorkspaceInAgent\(pendingOpen\.agentKey, pendingOpen\.cwd\)\)/)
  const openStart = source.indexOf('function openWorkspaceInAgent(agentKey, cwd) {')
  const openBody = source.slice(openStart, source.indexOf('\n// 新项目经 projectTabData', openStart))
  assert.match(openBody, /tab\.agentType === agentKey && normalizeWorkspaceCwdKey\(tab\.cwd\) === key[\s\S]*activateTab\(existing\)/)
  assert.match(openBody, /panel\.openProjectByCwd\?\.\(target\)/)
  // 收起闲置项目：运行中 / 待确认保留，激活页签被收起后切到首个剩余页签
  const idleStart = source.indexOf('function closeIdleTabs(')
  const idleBody = source.slice(idleStart, source.indexOf('\nonMounted(', idleStart))
  assert.match(idleBody, /Number\(tab\.runningCount \|\| 0\) > 0 \|\| tab\.hasPendingTool\)\s*continue/)
  assert.match(idleBody, /remaining\.length && !remaining\.some\(tab => tab\.id === activeTabId\.value\)\) activateTab\(remaining\[0\]\)/)
  // adapter 可选端口
  assert.match(source, /openProjectInAgent: openWorkspaceInAgent,/)
  assert.match(source, /closeIdleProjects: closeIdleTabs,/)
  assert.match(source, /getRegisteredAgents: \(\) => agents\.value\.map\(\(\{ key, name, iconClass, iconStyle \}\)/)
  // 启动器 UI：上半区最近项目 + 下半区 2×2 新建网格（沿用原新建项目链路）
  assert.match(source, /data-testid="codehub-recent-search"/)
  assert.match(source, /data-testid="recent-project-agent-btn"/)
  assert.match(source, /@keydown\.esc\.stop="onRecentSearchEsc"/)
  assert.match(source, /@click="onAgentSelected\(agent\.key\)"/)
  assert.match(source, /class="codehub-picker-recent-list"[\s\S]*?codehub-recent-empty/)
  assert.match(source, /\.codehub-picker-card \{[\s\S]*?width: min\(580px, 92%\);[\s\S]*?max-height: min\(560px, 86%\);/)
  assert.match(source, /\.codehub-picker-recent-list \{[\s\S]*?max-height: 240px;/)
  assert.doesNotMatch(source, /grid-template-columns:/)
  // 兄弟会话尚未写入词条：兜底文案必须齐全
  assert.match(source, /if \(recentQuery\.value\) recentQuery\.value = ''\n\s*else closeAgentPicker\(\)/)
})

test('WorkbenchTabs elastic CSS + Teleport menus; Group → Shell → adapter delegation; no new looping keyframes', () => {
  const tabs = src(TABS_SFC)
  // agent 区不再横向滚动；双区共存时模块区 ≤ 42%，agent 区占满剩余空间
  assert.match(tabs, /\.wb-zone-agent \{\s*flex: 1 1 0;\s*min-width: 0;\s*max-width: none;\s*overflow: hidden;\s*\}/)
  assert.match(tabs, /\.wb-tabs\.has-dual-zones \.wb-zone-module \{\s*max-width: 42%;\s*\}/)
  assert.match(tabs, /\.wb-tabs\.has-dual-zones \.wb-zone-agent \{\s*flex: 1 1 0;\s*max-width: none;\s*\}/)
  // 项目页签弹性宽度；激活页签优先保宽；非激活未悬停隐藏 "×"
  assert.match(tabs, /\.wb-tab\.is-agent-project \{\s*flex: 1 1 176px;\s*min-width: 68px;\s*max-width: 192px;\s*padding: 0 7px 0 10px;\s*\}/)
  assert.match(tabs, /\.wb-tab\.is-agent-project\.active \{\s*flex: 1\.35 0\.6 192px;\s*min-width: 116px;\s*\}/)
  assert.match(tabs, /\.wb-tab\.is-agent-project:not\(\.active\):not\(:hover\) \.wb-tab-close \{\s*display: none;\s*\}/)
  // 布局提示三态：唯一弹性项的激活页签改为可完全收缩；紧凑态页签 min-width 归零；极窄退化为纯色块
  assert.match(tabs, /\.wb-tabs-zone\.is-lone-active:not\(\.is-cramped\) \.wb-tab\.is-agent-project\.active \{\s*flex: 1 1 192px;\s*\}/)
  assert.match(tabs, /\.wb-tabs-zone\.is-cramped \.wb-tab\.is-agent-project,\s*\.wb-tabs-zone\.is-cramped \.wb-tab\.is-agent-project\.active \{\s*flex: 1 1 0;\s*min-width: 0;\s*max-width: none;/)
  assert.match(tabs, /\.wb-tabs-zone\.is-iconless \.wb-tab\.is-agent-project,\s*\.wb-tabs-zone\.is-iconless \.wb-tab\.is-agent-project\.active \{\s*flex: 1 1 0;\s*min-width: 0;\s*max-width: none;\s*gap: 0;\s*padding: 0;\s*\}/)
  assert.match(
    tabs,
    /\.wb-tabs-zone\.is-iconless \.wb-tab-agent-icon,\s*\.wb-tabs-zone\.is-iconless \.wb-tab-title,\s*\.wb-tabs-zone\.is-iconless \.wb-tab-close \{\s*display: none;\s*\}/,
  )
  // 收纳按钮定宽 46px 且内容不外溢（状态点 + 两位数计数不撑宽）；紧凑态 "+" 26px、"▾" 34px
  assert.match(tabs, /\.wb-tab-overflow \{[^}]*width: 46px;\s*min-width: 46px;[^}]*overflow: hidden;/)
  assert.match(tabs, /\.wb-tabs-zone\.is-cramped \.wb-tab-overflow \{\s*width: auto;\s*min-width: 34px;/)
  assert.match(tabs, /\.wb-tabs-zone\.is-cramped \.wb-tab-add \{\s*width: 26px;\s*\}/)
  assert.match(tabs, /\{ 'is-cramped': Boolean\(zone\.cramped\), 'is-lone-active': Boolean\(zone\.loneActive\), 'is-iconless': Boolean\(zone\.iconless\) \}/)
  // 紧凑态尺寸参数与 CSS 保持同步
  assert.deepEqual(
    { ...AGENT_TAB_PARTITION_PX },
    { minTabPx: 74, activeMinTabPx: 122, addBtnPx: 30, overflowBtnPx: 46, crampedAddBtnPx: 26, crampedOverflowBtnPx: 34, iconlessBelowPx: 36 },
  )
  // ResizeObserver 驱动纯函数分区
  assert.match(tabs, /new ResizeObserver\(\(\) => measureAgentZone\(\)\)/)
  assert.match(tabs, /partitionOverflowAgentTabs\(agentTabs\.value, agentZoneWidth\.value\)/)
  // 收纳按钮 / 浮层 / 右键菜单
  assert.match(tabs, /data-testid="workbench-tab-overflow-btn"/)
  assert.match(tabs, /data-testid="workbench-tab-overflow-menu"/)
  assert.match(tabs, /data-testid="workbench-project-context-menu"/)
  assert.equal((tabs.match(/<Teleport to="body">/g) || []).length, 1, 'both menus live in one body Teleport')
  // 右键只接管项目页签（preventDefault 在处理函数内按 kind 判定），模块页签保持默认行为
  assert.match(tabs, /@contextmenu="onTabContextMenu\(\$event, tab\)"/)
  assert.match(tabs, /function onTabContextMenu\(event, tab\) \{[\s\S]*?if \(tab\?\.kind !== 'agent-project'\) return\s*event\.preventDefault\(\)/)
  assert.match(tabs, /return tab\.cwd \? `\$\{label\}\\n\$\{tab\.cwd\}` : label/)
  assert.match(tabs, /emit\('close-idle-projects', \{ exceptProjectId: tab\?\.projectId \|\| '' \}\)/)
  assert.match(tabs, /emit\('close-idle-projects', \{ exceptProjectId: '' \}\)/)
  assert.match(tabs, /emit\('open-project-in-agent', \{ agentType: agent\.key, cwd: tab\.cwd \}\)/)
  assert.match(tabs, /agentPartition\.overflowProjectTabs\.length > 4/)
  assert.match(tabs, /\.wb-tab-overflow-dot\.is-pending \{\s*background: var\(--cc-warning/)
  assert.match(tabs, /\.wb-tab-overflow-dot\.is-running \{\s*background: var\(--cc-success/)
  assert.doesNotMatch(tabs, /\.wb-tab-overflow[^{]*\{[^}]*animation/)
  // 无新增循环动画：仍只有既有的 wb-pulse
  assert.deepEqual([...tabs.matchAll(/@keyframes\s+([\w-]+)/g)].map(match => match[1]), ['wb-pulse'])
  assert.equal((tabs.match(/\binfinite\b/g) || []).length, 1)
  const codeHub = src(CODEHUB_SFC)
  assert.deepEqual([...codeHub.matchAll(/@keyframes\s+([\w-]+)/g)].map(match => match[1]).sort(), ['codehub-init-spin', 'pending-pulse', 'running-pulse'])
  assert.doesNotMatch(src(PANEL_SFC), /openProjectByCwd[\s\S]{0,2000}@keyframes/)

  // Group 透传；shell 以 AGENT adapter 分发
  const group = src(GROUP_SFC)
  assert.match(group, /:registered-agents="registeredAgents"/)
  assert.match(group, /@close-idle-projects="payload => emit\('close-idle-projects', payload\)"/)
  assert.match(group, /@open-project-in-agent="payload => emit\('open-project-in-agent', payload\)"/)
  const shell = src(SHELL_SFC)
  assert.equal((shell.match(/:registered-agents="registeredAgents"/g) || []).length, 2)
  assert.equal((shell.match(/@close-idle-projects="onCloseIdleProjects"/g) || []).length, 2)
  assert.equal((shell.match(/@open-project-in-agent="onOpenProjectInAgent"/g) || []).length, 2)
  assert.match(shell, /function onCloseIdleProjects\(payload = \{\}\) \{[\s\S]*?adapter\.closeIdleProjects\(\{ exceptProjectId: payload\?\.exceptProjectId \|\| '' \}\)/)
  assert.match(shell, /function onOpenProjectInAgent\(payload = \{\}\) \{[\s\S]*?adapter\.openProjectInAgent\(agentType, cwd\)/)
  assert.match(shell, /typeof adapter\?\.getRegisteredAgents === 'function' \? adapter\.getRegisteredAgents\(\) : \[\]/)
})

test('cross-package boundary: agent package never imports host workbench and host never imports agent internals', () => {
  for (const relative of [CODEHUB_SFC, PANEL_SFC, ADAPTER_MJS, RECENT_MJS]) {
    assert.equal(src(relative).includes('src/workbench'), false, `${relative} must not depend on host workbench`)
    assert.doesNotMatch(src(relative), /from\s+['"][^'"]*src\/workbench/, relative)
  }
  for (const relative of [TABS_SFC, GROUP_SFC, SHELL_SFC, MODEL_MJS]) {
    assert.equal(src(relative).includes('packages/agent/src/'), false, `${relative} must not import agent private modules`)
    assert.doesNotMatch(src(relative), /from\s+['"][^'"]*(?:packages\/agent|@mindcraft\/agent)/, relative)
  }
  assert.doesNotMatch(src(ADAPTER_MJS), /localStorage/)
  // recentWorkspaces 是纯函数模块：去掉注释后不得有任何 window / localStorage / electronAPI 访问
  const recentSource = src(RECENT_MJS).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  assert.doesNotMatch(recentSource, /localStorage|electronAPI|\bwindow\b|\bdocument\b/)
})

// ---------------------------------------------------------------------------
// 6. WorkbenchTabs 交互（零依赖自定义 Vue 渲染器：真实 setup / onMounted / watch / Teleport）
// ---------------------------------------------------------------------------

// 假节点带 __v_skip（markRaw 语义）：真实 DOM 元素不会被 Vue 包成 reactive Proxy，
// 这样模板 ref / observe 拿到的就是节点本身，身份比较与真实浏览器一致。
function createTestNode(tag) {
  return {
    __v_skip: true,
    nodeType: 1,
    tag,
    props: {},
    propListeners: {},
    domListeners: {},
    style: {},
    value: '',
    clientWidth: 0,
    scrollWidth: 0,
    children: [],
    parentNode: null,
    focus() {},
    contains(target) {
      for (let cur = target; cur; cur = cur.parentNode) if (cur === this) return true
      return false
    },
    closest(selector) {
      for (let cur = this; cur; cur = cur.parentNode) if (hasClass(cur, selector.slice(1))) return cur
      return null
    },
    getBoundingClientRect() {
      return { top: 100, bottom: 136, left: 40, right: 80, width: 40, height: 36 }
    },
    addEventListener(type, fn) {
      if (!this.domListeners[type]) this.domListeners[type] = new Set()
      this.domListeners[type].add(fn)
    },
    removeEventListener(type, fn) {
      this.domListeners[type]?.delete(fn)
    },
  }
}

function createTestRenderer(body) {
  return createRenderer({
    createElement: tag => createTestNode(tag),
    createText: text => ({ nodeType: 3, text: String(text ?? ''), parentNode: null }),
    createComment: text => ({ nodeType: 8, text: String(text ?? ''), parentNode: null }),
    setText(node, text) {
      node.text = String(text ?? '')
    },
    setElementText(el, text) {
      el.children = text ? [{ nodeType: 3, text: String(text), parentNode: el }] : []
    },
    insert(child, parent, anchor = null) {
      if (!child || !parent) return
      if (child.parentNode) {
        const oldIdx = child.parentNode.children.indexOf(child)
        if (oldIdx >= 0) child.parentNode.children.splice(oldIdx, 1)
      }
      child.parentNode = parent
      if (anchor) {
        const idx = parent.children.indexOf(anchor)
        if (idx >= 0) {
          parent.children.splice(idx, 0, child)
          return
        }
      }
      parent.children.push(child)
    },
    remove(child) {
      if (!child || !child.parentNode) return
      const idx = child.parentNode.children.indexOf(child)
      if (idx >= 0) child.parentNode.children.splice(idx, 1)
      child.parentNode = null
    },
    parentNode: node => node?.parentNode || null,
    nextSibling(node) {
      const parent = node?.parentNode
      if (!parent) return null
      const idx = parent.children.indexOf(node)
      return idx >= 0 && idx + 1 < parent.children.length ? parent.children[idx + 1] : null
    },
    querySelector: selector => (selector === 'body' ? body : null),
    setScopeId(el, id) {
      el.props[id] = ''
    },
    cloneNode(el) {
      const copy = createTestNode(el.tag || 'div')
      copy.props = { ...el.props }
      copy.style = { ...el.style }
      copy.value = el.value
      for (const child of el.children || []) {
        const childCopy = child.nodeType === 1 ? this.cloneNode(child) : { ...child }
        childCopy.parentNode = copy
        copy.children.push(childCopy)
      }
      return copy
    },
    insertStaticContent(content, parent, anchor) {
      const staticEl = createTestNode('static')
      const cleanText = String(content || '').replace(/<[^>]+>/g, ' ').trim()
      if (cleanText) staticEl.children.push({ nodeType: 3, text: cleanText, parentNode: staticEl })
      staticEl.parentNode = parent
      if (parent) {
        const idx = anchor ? parent.children.indexOf(anchor) : -1
        if (idx >= 0) parent.children.splice(idx, 0, staticEl)
        else parent.children.push(staticEl)
      }
      return [staticEl, staticEl]
    },
    patchProp(el, key, _prevValue, nextValue) {
      if (key.startsWith('on') && key.length > 2) {
        el.propListeners[key.slice(2).toLowerCase()] = new Set(Array.isArray(nextValue) ? nextValue : nextValue ? [nextValue] : [])
        el.props[key] = nextValue
      } else if (key === 'value') {
        el.value = nextValue == null ? '' : String(nextValue)
        el.props.value = nextValue
      } else if (key === 'class') {
        el.props.class = String(nextValue || '')
      } else if (key === 'style' && nextValue && typeof nextValue === 'object') {
        el.style = { ...nextValue }
      } else {
        el.props[key] = nextValue
      }
    },
  })
}

function hasClass(node, cls) {
  return String(node?.props?.class || '').split(/\s+/).includes(cls)
}

function findAll(node, predicate, out = []) {
  if (!node || node.nodeType !== 1) return out
  if (predicate(node)) out.push(node)
  for (const child of node.children || []) findAll(child, predicate, out)
  return out
}

const textOf = node => (node?.children || []).map(child => (child.nodeType === 3 ? child.text : child.nodeType === 1 ? textOf(child) : '')).join('')

function dispatch(node, type, extra = {}) {
  const event = {
    type,
    target: node,
    currentTarget: node,
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true },
    stopPropagation() {},
    ...extra,
  }
  for (const fn of node.domListeners?.[type] || []) fn(event)
  for (const fn of node.propListeners?.[type] || []) fn(event)
  return event
}

async function withFakeBrowser(fn) {
  const docListeners = new Map()
  const winListeners = new Map()
  const observers = []
  class FakeResizeObserver {
    constructor(callback) {
      this.callback = callback
      this.targets = new Set()
      this.disconnectCalls = 0
      observers.push(this)
    }
    observe(el) { this.targets.add(el) }
    disconnect() { this.disconnectCalls += 1; this.targets.clear() }
  }
  const body = createTestNode('body')
  const track = (bucket, add) => (type, callback) => {
    if (!bucket.has(type)) bucket.set(type, new Set())
    if (add) bucket.get(type).add(callback)
    else bucket.get(type).delete(callback)
  }
  const env = {
    body,
    observers,
    docListenerCount: () => [...docListeners.values()].reduce((sum, set) => sum + set.size, 0),
    winListenerCount: () => [...winListeners.values()].reduce((sum, set) => sum + set.size, 0),
    fireDocument: (type, event) => { for (const callback of docListeners.get(type) || []) callback(event) },
    fireWindow: type => { for (const callback of winListeners.get(type) || []) callback({ type }) },
  }
  const fakes = {
    document: {
      body,
      activeElement: null,
      addEventListener: track(docListeners, true),
      removeEventListener: track(docListeners, false),
    },
    window: {
      innerWidth: 1280,
      innerHeight: 800,
      addEventListener: track(winListeners, true),
      removeEventListener: track(winListeners, false),
    },
    ResizeObserver: FakeResizeObserver,
  }
  const saved = {}
  for (const [key, value] of Object.entries(fakes)) {
    saved[key] = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
  }
  try {
    return await fn(env)
  } finally {
    for (const [key, descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  }
}

const locales = loadLocales()
// WorkbenchTabs 用到的预约词条（兄弟会话负责写入语言包；交互测试不依赖语言包的落盘进度）
const RESERVED_TAB_KEYS = [
  'workbench.overflowTabsTitle',
  'workbench.searchOpenTabs',
  'codehub.closeIdleOtherTabs',
  'codehub.closeIdleAllTabs',
  'codehub.openInOtherAgent',
  'codehub.closeKeepHistoryHint',
  'codehub.openWithAgent',
]
const SEEDED_TAB_KEYS = {
  zh: {
    'workbench.overflowTabsTitle': '溢出：{n}',
    'workbench.searchOpenTabs': '筛选…',
    'codehub.closeIdleOtherTabs': '【其他】',
    'codehub.closeIdleAllTabs': '【全部】',
    'codehub.openInOtherAgent': '【换智能体】',
    'codehub.closeKeepHistoryHint': '【收起】',
    'codehub.openWithAgent': '{name} · 打开',
  },
  en: {
    'workbench.overflowTabsTitle': 'Overflow: {n}',
    'workbench.searchOpenTabs': 'Filter…',
    'codehub.closeIdleOtherTabs': '[others]',
    'codehub.closeIdleAllTabs': '[all]',
    'codehub.openInOtherAgent': '[other agent]',
    'codehub.closeKeepHistoryHint': '[close]',
    'codehub.openWithAgent': 'Open via {name}',
  },
}
// 字典副本：既有词条照常可用；预约 key 默认移除（稳定覆盖"语言包尚未写入"时的兜底路径），
// seeded = true 时注入已知译文（验证已有词条优先于兜底、{n} / {name} 参数正确插值）
function tabsDictionary(lang, { seeded = false } = {}) {
  const base = locales[lang]
  const dict = { ...base, codehub: { ...base.codehub }, workbench: { ...base.workbench } }
  for (const key of RESERVED_TAB_KEYS) {
    const [section, name] = key.split('.')
    delete dict[section][name]
  }
  if (seeded) {
    for (const [key, text] of Object.entries(SEEDED_TAB_KEYS[lang])) {
      const [section, name] = key.split('.')
      dict[section][name] = text
    }
  }
  return dict
}

const loadedVariants = new Map()

async function loadTabsComponent(lang, { seeded = false } = {}) {
  const cacheKey = `${lang}:${seeded ? 'seeded' : 'fallback'}`
  if (!loadedVariants.has(cacheKey)) {
    const [model, registry] = await Promise.all([
      import('../src/workbench/workbenchShellModel.mjs'),
      import('../src/workbench/workbenchRegistry.mjs'),
    ])
    const dictionary = tabsDictionary(lang, { seeded })
    loadedVariants.set(cacheKey, {
      dictionary,
      ...loadSfc(TABS_SFC, `wb-tabs-interactive-${cacheKey}`, {
        '@/i18n': {
          i18n: { global: { t: translateWith({ [lang]: dictionary }, lang), locale: ref(lang === 'en' ? 'en-US' : 'zh-CN') } },
        },
        '@/workbench/workbenchRegistry.mjs': registry,
        '@/workbench/workbenchShellModel.mjs': model,
      }),
    })
  }
  return loadedVariants.get(cacheKey)
}

// 真实挂载 WorkbenchTabs：返回根节点、可变的 tabs / registeredAgents 状态与上抛的命令
async function mountTabs(env, { tabs, registeredAgents = [], lang = 'zh', seeded = false }) {
  const { component, descriptor, filename, dictionary } = await loadTabsComponent(lang, { seeded })
  checkStyle(descriptor, filename, `wb-tabs-interactive-${lang}-style`)
  const state = reactive({ tabs, registeredAgents })
  const calls = []
  const root = createTestNode('div')
  const app = createTestRenderer(env.body).createApp({
    render: () => h(component, {
      tabs: state.tabs,
      registeredAgents: state.registeredAgents,
      onActivate: tab => calls.push(['activate', tab]),
      onClose: tab => calls.push(['close', tab]),
      onCloseIdleProjects: payload => calls.push(['close-idle-projects', payload]),
      onOpenProjectInAgent: payload => calls.push(['open-project-in-agent', payload]),
    }),
  })
  app.config.globalProperties.$t = translateWith({ [lang]: dictionary }, lang)
  app.mount(root)
  return { root, state, calls, app }
}

const byClass = (node, cls) => findAll(node, el => hasClass(el, cls))
const byTestId = (node, id) => findAll(node, el => el.props['data-testid'] === id)
const projectTabsIn = root => byClass(root, 'wb-tab').filter(el => hasClass(el, 'is-agent-project'))
// 页签标题只取 .wb-tab-title 文本（状态点 / 关闭按钮 / 模板空白不计入）
const titlesIn = root => projectTabsIn(root).map(tab => textOf(byClass(tab, 'wb-tab-title')[0]).trim())
// 收纳浮层每行：智能体图标 + 项目名 + 紧凑目录名（× 关闭按钮不计入标签）
const overflowLabels = menu => byClass(menu, 'wb-overflow-item')
  .map(item => textOf(byClass(item, 'wb-overflow-item-text')[0]))
const statusDotOf = item => byClass(item, 'wb-overflow-status')[0]
const contextMenu = env => byTestId(env.body, 'workbench-project-context-menu')[0]
const overflowMenu = env => byTestId(env.body, 'workbench-tab-overflow-menu')[0]
const AGENTS = [
  { key: 'claudeCode', name: 'Claude Code', iconClass: 'ic-claude', iconStyle: { color: '#D97757' } },
  { key: 'codex', name: 'GPT Codex', iconClass: 'ic-codex', iconStyle: { fontSize: '18px' } },
  { key: 'codeBuddy', name: 'WorkBuddy', iconClass: 'ic-workbuddy', iconStyle: { fontSize: '18px' } },
]

test('WorkbenchTabs renders the elastic strip: titles carry the project path, the "+" stays, no overflow button before measuring', async () => {
  await withFakeBrowser(async env => {
    const { root, app } = await mountTabs(env, { tabs: cluster(3, { activeIndex: 1 }), registeredAgents: AGENTS })
    await nextTick()
    assert.ok(byClass(root, 'wb-tabs')[0])
    const [zone] = byClass(root, 'wb-zone-agent')
    assert.ok(zone, 'agent zone exists')
    assert.equal(env.observers.length, 1, 'one ResizeObserver per strip')
    assert.ok(env.observers[0].targets.has(zone), 'observing the agent zone')
    assert.deepEqual(titlesIn(root), ['项目1', '项目2', '项目3'])
    const [first, second] = projectTabsIn(root)
    assert.equal(first.props.title, `项目1\nD:/repo/p1`, 'title = project name + newline + cwd')
    assert.equal(second.props.title, `项目2\nD:/repo/p2`)
    assert.equal(second.props['aria-selected'], 'true')
    assert.ok(byClass(root, 'wb-tab-add')[0], '"+" entry always present')
    assert.equal(byTestId(root, 'workbench-tab-overflow-btn').length, 0, 'width unknown → everything visible')
    assert.equal(byTestId(env.body, 'workbench-tab-overflow-menu').length, 0)
    assert.equal(byTestId(env.body, 'workbench-project-context-menu').length, 0)
    // 挂载即注册浮层关闭监听；卸载全部清理
    assert.equal(env.docListenerCount(), 2)
    assert.equal(env.winListenerCount(), 2)
    app.unmount()
    assert.ok(env.observers[0].disconnectCalls >= 1)
    assert.equal(env.docListenerCount(), 0)
    assert.equal(env.winListenerCount(), 0)
  })
})

test('ResizeObserver drives the "▾ +N" overflow: active tab stays visible, hidden tabs open in a teleported menu', async () => {
  await withFakeBrowser(async env => {
    const { root, calls } = await mountTabs(env, { tabs: cluster(6, { activeIndex: 5 }), registeredAgents: AGENTS })
    await nextTick()
    const zone = byClass(root, 'wb-zone-agent')[0]
    zone.clientWidth = 400
    env.observers[0].callback()
    await nextTick()
    // 容量 3：激活的项目6 置换进可见区末位
    assert.deepEqual(titlesIn(root), ['项目1', '项目2', '项目6'])
    const [button] = byTestId(root, 'workbench-tab-overflow-btn')
    assert.ok(button, 'overflow entry rendered left of "+"')
    assert.equal(textOf(button), '▾+3')
    assert.equal(button.props.title, '更多已打开项目 (3)', 'zh fallback while the locale key is not written yet')
    assert.equal(button.props['aria-expanded'], 'false')
    const zoneChildren = byClass(root, 'wb-zone-agent')[0].children.filter(el => el.nodeType === 1)
    const [beforeAdd, add] = zoneChildren.slice(-2)
    assert.ok(hasClass(beforeAdd, 'wb-tab-overflow') && hasClass(add, 'wb-tab-add'), 'overflow entry sits right before "+"')
    assert.equal(byClass(root, 'wb-tab-add')[0].props.title, '新建 Tab（项目）')

    // 打开收纳浮层（Teleport 到 body）
    dispatch(button, 'click')
    await nextTick()
    await nextTick()
    const menu = overflowMenu(env)
    assert.ok(menu, 'menu teleported to body')
    assert.equal(button.props['aria-expanded'], 'true')
    assert.equal(byClass(menu, 'wb-overflow-menu-search').length, 0, 'filter only for more than 4 items')
    const items = byClass(menu, 'wb-overflow-item')
    assert.deepEqual(overflowLabels(menu), ['项目3D:/repo', '项目4D:/repo', '项目5D:/repo'], 'compact parent directory under the project name')
    // 浮层内部按下不关闭（真实菜单的按钮点击先经过 pointerdown）
    env.fireDocument('pointerdown', { target: items[0] })
    await nextTick()
    assert.ok(overflowMenu(env))
    assert.equal(items[0].props.title, `项目3\nD:/repo/p3`)
    // 点击一键激活：上抛 activate 并关闭浮层
    dispatch(items[1], 'click')
    await nextTick()
    assert.equal(calls.length, 1)
    assert.equal(calls[0][0], 'activate')
    assert.equal(calls[0][1].projectId, 'p4')
    assert.equal(overflowMenu(env), undefined)

    // 再开 → 点击 "▾" 自身切换关闭；点击外部关闭；Esc 关闭
    dispatch(button, 'click')
    await nextTick()
    assert.ok(overflowMenu(env))
    dispatch(button, 'click')
    await nextTick()
    assert.equal(overflowMenu(env), undefined)
    dispatch(button, 'click')
    await nextTick()
    assert.ok(overflowMenu(env))
    env.fireDocument('pointerdown', { target: byClass(root, 'wb-tab-add')[0] })
    await nextTick()
    assert.equal(overflowMenu(env), undefined)
    dispatch(button, 'click')
    await nextTick()
    assert.ok(overflowMenu(env))
    env.fireDocument('keydown', { key: 'Escape' })
    await nextTick()
    assert.equal(overflowMenu(env), undefined)
    // 窗口尺寸变化后测得新宽度：变宽 → 溢出消失，按钮移除
    zone.clientWidth = 900
    env.observers[0].callback()
    await nextTick()
    assert.equal(byTestId(root, 'workbench-tab-overflow-btn').length, 0)
    assert.equal(projectTabsIn(root).length, 6)
  })
})

test('zone mirrors cramped / lone-active / iconless hints as the measured width shrinks; "▾" and "+" always stay rendered', async () => {
  await withFakeBrowser(async env => {
    const { root } = await mountTabs(env, { tabs: cluster(6, { activeIndex: 5 }), registeredAgents: AGENTS })
    await nextTick()
    const zone = byClass(root, 'wb-zone-agent')[0]
    const hints = () => ['is-cramped', 'is-lone-active', 'is-iconless'].map(cls => hasClass(zone, cls))
    const resize = async width => {
      zone.clientWidth = width
      env.observers[0].callback()
      await nextTick()
    }
    assert.deepEqual(hints(), [false, false, false], 'width unknown → no compression hints')

    // 容量 3：三个可见页签共同收缩，无需任何提示
    await resize(400)
    assert.deepEqual(hints(), [false, false, false])

    // 容量 1（激活页签置换进可见区）：放得下，但它是唯一弹性项 → lone-active
    await resize(262)
    assert.deepEqual(titlesIn(root), ['项目6'])
    assert.equal(textOf(byTestId(root, 'workbench-tab-overflow-btn')[0]), '▾+5')
    assert.deepEqual(hints(), [false, true, false])

    // 紧凑：按最小宽度放不下 → 页签 min-width 归零、"+" 收窄
    await resize(150)
    assert.deepEqual(hints(), [true, true, false])
    assert.ok(byClass(root, 'wb-tab-add')[0] && byTestId(root, 'workbench-tab-overflow-btn')[0])

    // 极窄（应用最小窗口下 agent 区约 69px）：页签退化为纯色块；完整名称仍在 title
    await resize(69)
    assert.deepEqual(hints(), [true, true, true])
    const [tab] = projectTabsIn(root)
    assert.equal(tab.props.title, '项目6\nD:/repo/p6')
    assert.equal(tab.props['aria-selected'], 'true')
    assert.ok(byClass(root, 'wb-tab-add')[0] && byTestId(root, 'workbench-tab-overflow-btn')[0])
    assert.equal(textOf(byTestId(root, 'workbench-tab-overflow-btn')[0]), '▾+5')

    // 变宽：提示逐级解除，溢出最终消失
    await resize(262)
    assert.deepEqual(hints(), [false, true, false])
    await resize(900)
    assert.deepEqual(hints(), [false, false, false])
    assert.equal(projectTabsIn(root).length, 6)
    assert.equal(byTestId(root, 'workbench-tab-overflow-btn').length, 0)
  })
})

test('overflow menu: filter box above 4 items, direct close, status dots, and the entry dot reflects hidden running / pending state', async () => {
  await withFakeBrowser(async env => {
    const tabs = cluster(8, { activeIndex: 0 })
    Object.assign(tabs[3], { running: true })
    Object.assign(tabs[5], { pending: true })
    const { root, calls, state } = await mountTabs(env, { tabs, registeredAgents: AGENTS, lang: 'en' })
    await nextTick()
    const zone = byClass(root, 'wb-zone-agent')[0]
    zone.clientWidth = 300
    env.observers[0].callback()
    await nextTick()
    assert.deepEqual(titlesIn(root), ['项目1', '项目2'])
    const [button] = byTestId(root, 'workbench-tab-overflow-btn')
    assert.equal(textOf(button), '▾+6')
    assert.equal(button.props.title, 'More Open Projects (6)', 'en fallback')
    assert.ok(byClass(button, 'wb-tab-overflow-dot')[0])
    assert.ok(byClass(button, 'is-pending')[0], 'pending wins (amber dot)')
    dispatch(button, 'click')
    await nextTick()
    await nextTick()
    const menu = overflowMenu(env)
    assert.ok(menu)
    const [search] = byClass(menu, 'wb-overflow-menu-search')
    assert.ok(search, 'filter box shown for more than 4 items')
    assert.equal(search.props.placeholder, 'Filter open projects...')
    assert.deepEqual(overflowLabels(menu), ['项目3D:/repo', '项目4D:/repo', '项目5D:/repo', '项目6D:/repo', '项目7D:/repo', '项目8D:/repo'])
    const items = byClass(menu, 'wb-overflow-item')
    assert.ok(statusDotOf(items[1]) && hasClass(statusDotOf(items[1]), 'is-running'), 'hidden running tab → static green dot')
    assert.ok(statusDotOf(items[3]) && hasClass(statusDotOf(items[3]), 'is-pending'), 'hidden pending tab → amber dot')
    assert.equal(statusDotOf(items[0]), undefined, 'idle hidden tab has no dot')
    // 筛选
    search.value = '项目8'
    dispatch(search, 'input')
    await nextTick()
    assert.deepEqual(overflowLabels(overflowMenu(env)), ['项目8D:/repo'])
    // 直接关闭该页签：上抛 close，浮层保持打开
    const [only] = byClass(overflowMenu(env), 'wb-overflow-item')
    dispatch(byClass(only, 'wb-tab-close')[0], 'click')
    await nextTick()
    assert.equal(calls.length, 1)
    assert.equal(calls[0][0], 'close')
    assert.equal(calls[0][1].projectId, 'p8')
    assert.ok(overflowMenu(env))
    // 收纳区清空 → 浮层自动收起
    state.tabs = cluster(2, { activeIndex: 0 })
    await nextTick()
    assert.equal(overflowMenu(env), undefined)
    assert.equal(byTestId(root, 'workbench-tab-overflow-btn').length, 0)
    // 3 页签在 280px 下收纳 1 个：只有运行中被收纳 → 翠绿静态点（无琥珀点）
    zone.clientWidth = 280
    env.observers[0].callback()
    await nextTick()
    const running = cluster(3, { activeIndex: 0 })
    Object.assign(running[2], { running: true })
    state.tabs = running
    await nextTick()
    const [runningButton] = byTestId(root, 'workbench-tab-overflow-btn')
    assert.ok(runningButton)
    assert.equal(textOf(runningButton), '▾+1')
    assert.equal(byClass(runningButton, 'is-pending').length, 0)
    assert.ok(byClass(runningButton, 'is-running')[0])
  })
})

test('project tab context menu: close / close idle / open in another agent, clamped to the viewport, dismissed from outside', async () => {
  await withFakeBrowser(async env => {
    const tabs = cluster(3, { activeIndex: 1 })
    Object.assign(tabs[0], { running: true })
    Object.assign(tabs[2], { pending: true })
    const { root, calls, state } = await mountTabs(env, { tabs, registeredAgents: AGENTS })
    await nextTick()
    const [tab1, tab2] = projectTabsIn(root)
    // 非 agent-project 元素不弹菜单，也不拦截默认右键行为
    const addButtonEvent = dispatch(byClass(root, 'wb-tab-add')[0], 'contextmenu', { clientX: 10, clientY: 10 })
    assert.equal(addButtonEvent.defaultPrevented, false)
    await nextTick()
    assert.equal(contextMenu(env), undefined)

    // 右键运行中的项目1（落在视口右下角外）→ 菜单夹进视口
    const event = dispatch(tab1, 'contextmenu', { clientX: 1270, clientY: 790 })
    assert.equal(event.defaultPrevented, true)
    await nextTick()
    await nextTick()
    const menu = contextMenu(env)
    assert.ok(menu, 'context menu teleported to body')
    assert.equal(menu.style.left, '1234px')
    assert.equal(menu.style.top, '758px')
    const items = byClass(menu, 'wb-project-menu-item')
    assert.deepEqual(items.map(textOf), ['✕收起页签（历史项目保留）', '收起其他闲置项目', '收起全部闲置项目'])
    assert.equal(Boolean(items[0].props.disabled), false)
    assert.equal(Boolean(items[1].props.disabled), false, '项目2 闲置 → 可收起其他')
    assert.equal(Boolean(items[2].props.disabled), false)
    // 其他智能体：排除当前页签自己的智能体
    const agents = byClass(menu, 'wb-project-menu-agent')
    assert.deepEqual(agents.map(textOf), ['GPT Codex', 'WorkBuddy'])
    assert.equal(agents[0].props.title, '用 GPT Codex 打开')
    const codexIcon = byClass(agents[0], 'wb-tab-agent-icon')[0]
    assert.equal(codexIcon.props.class, 'wb-tab-agent-icon ic-codex')
    assert.equal(codexIcon.style.fontSize, '18px', 'iconStyle travels with iconClass')
    // 菜单内部按下不关闭
    env.fireDocument('pointerdown', { target: items[0] })
    await nextTick()
    assert.ok(contextMenu(env))
    // 点击外部关闭，不产生命令
    env.fireDocument('pointerdown', { target: byClass(root, 'wb-tab-add')[0] })
    await nextTick()
    assert.equal(contextMenu(env), undefined)
    assert.deepEqual(calls, [])

    // 收起此项目页签 → 既有 close
    dispatch(tab2, 'contextmenu', { clientX: 20, clientY: 20 })
    await nextTick()
    dispatch(byClass(contextMenu(env), 'wb-project-menu-item')[0], 'click')
    await nextTick()
    assert.equal(calls.length, 1)
    assert.equal(calls[0][0], 'close')
    assert.equal(calls[0][1].projectId, 'p2')
    assert.equal(contextMenu(env), undefined)

    // 收起其他 / 全部闲置项目
    dispatch(tab2, 'contextmenu', { clientX: 20, clientY: 20 })
    await nextTick()
    dispatch(byClass(contextMenu(env), 'wb-project-menu-item')[1], 'click')
    await nextTick()
    assert.deepEqual(calls[1], ['close-idle-projects', { exceptProjectId: 'p2' }])
    dispatch(tab2, 'contextmenu', { clientX: 20, clientY: 20 })
    await nextTick()
    dispatch(byClass(contextMenu(env), 'wb-project-menu-item')[2], 'click')
    await nextTick()
    assert.deepEqual(calls[2], ['close-idle-projects', { exceptProjectId: '' }])

    // 用其他智能体打开此目录
    dispatch(tab1, 'contextmenu', { clientX: 20, clientY: 20 })
    await nextTick()
    dispatch(byClass(contextMenu(env), 'wb-project-menu-agent')[0], 'click')
    await nextTick()
    assert.deepEqual(calls[3], ['open-project-in-agent', { agentType: 'codex', cwd: 'D:/repo/p1' }])
    assert.equal(contextMenu(env), undefined)

    // Esc 关闭；窗口缩放关闭
    dispatch(tab1, 'contextmenu', { clientX: 20, clientY: 20 })
    await nextTick()
    assert.ok(contextMenu(env))
    env.fireDocument('keydown', { key: 'Escape' })
    await nextTick()
    assert.equal(contextMenu(env), undefined)
    dispatch(tab1, 'contextmenu', { clientX: 20, clientY: 20 })
    await nextTick()
    assert.ok(contextMenu(env))
    env.fireWindow('resize')
    await nextTick()
    assert.equal(contextMenu(env), undefined)
    // 被右键的页签已被关闭（页签集合里不再有它）→ 菜单随之收起
    dispatch(tab1, 'contextmenu', { clientX: 20, clientY: 20 })
    await nextTick()
    assert.ok(contextMenu(env))
    state.tabs = [projectTab(9, { active: true }), ADD_TAB]
    await nextTick()
    assert.equal(contextMenu(env), undefined)
    assert.equal(calls.length, 4, 'closing on disappearance never emits a command')
  })
})

test('project context menu disables idle actions when nothing is idle and hides other agents without a folder', async () => {
  await withFakeBrowser(async env => {
    const busy = cluster(2, { activeIndex: 0, extra: { running: true } })
    const { root, state, calls } = await mountTabs(env, { tabs: busy, registeredAgents: AGENTS })
    await nextTick()
    dispatch(projectTabsIn(root)[0], 'contextmenu', { clientX: 20, clientY: 20 })
    await nextTick()
    let menu = contextMenu(env)
    assert.ok(menu)
    let items = byClass(menu, 'wb-project-menu-item')
    assert.equal(Boolean(items[0].props.disabled), false, 'closing the tab itself is always offered')
    assert.equal(Boolean(items[1].props.disabled), true, 'the other tab is running')
    assert.equal(Boolean(items[2].props.disabled), true, 'the right-clicked tab itself is running too')
    assert.equal(byClass(menu, 'wb-project-menu-agent').length, 2, 'locked folder → every other registered agent (codex + codeBuddy)')

    // 未锁定目录：没有「用其他智能体打开此目录」；title 只剩项目名
    const noFolder = cluster(2, { activeIndex: 0 })
    noFolder[0].cwd = ''
    state.tabs = noFolder
    await nextTick()
    assert.equal(projectTabsIn(root)[0].props.title, '项目1')
    dispatch(projectTabsIn(root)[0], 'contextmenu', { clientX: 20, clientY: 20 })
    await nextTick()
    menu = contextMenu(env)
    items = byClass(menu, 'wb-project-menu-item')
    assert.equal(Boolean(items[1].props.disabled), false, '项目2 闲置')
    assert.equal(byClass(menu, 'wb-project-menu-agent').length, 0)
    assert.equal(byClass(menu, 'wb-project-menu-label').length, 0)

    // 没有已注册智能体清单（adapter 未就绪）：即使有目录也不渲染智能体行
    const folder = cluster(2, { activeIndex: 0 })
    state.tabs = folder
    state.registeredAgents = []
    await nextTick()
    dispatch(projectTabsIn(root)[0], 'contextmenu', { clientX: 20, clientY: 20 })
    await nextTick()
    assert.equal(byClass(contextMenu(env), 'wb-project-menu-agent').length, 0)
    assert.deepEqual(calls, [])
  })
})

test('once the locale keys land they win over the built-in fallbacks and interpolate {n} / {name}', async () => {
  await withFakeBrowser(async env => {
    const { root } = await mountTabs(env, { tabs: cluster(6, { activeIndex: 5 }), registeredAgents: AGENTS, seeded: true })
    await nextTick()
    // 语言包里的既有译文（非兜底文案）
    assert.equal(byClass(root, 'wb-tab-add')[0].props.title, '新建 Tab（项目）')
    const zone = byClass(root, 'wb-zone-agent')[0]
    zone.clientWidth = 400
    env.observers[0].callback()
    await nextTick()
    const [button] = byTestId(root, 'workbench-tab-overflow-btn')
    assert.equal(button.props.title, '溢出：3', 'seeded workbench.overflowTabsTitle with {n}')
    dispatch(button, 'click')
    await nextTick()
    assert.equal(byClass(overflowMenu(env), 'wb-overflow-menu-search')[0], undefined, '3 items → no filter box')
    env.fireDocument('keydown', { key: 'Escape' })
    await nextTick()
    dispatch(projectTabsIn(root)[0], 'contextmenu', { clientX: 20, clientY: 20 })
    await nextTick()
    const menu = contextMenu(env)
    assert.deepEqual(byClass(menu, 'wb-project-menu-item').map(textOf), ['✕【收起】', '【其他】', '【全部】'])
    assert.equal(textOf(byClass(menu, 'wb-project-menu-label')[0]), '【换智能体】')
    assert.equal(byClass(menu, 'wb-project-menu-agent')[0].props.title, 'GPT Codex · 打开', 'seeded codehub.openWithAgent with {name}')
    // 英文：同样走语言包译文
    const en = await mountTabs(env, { tabs: cluster(8, { activeIndex: 0 }), registeredAgents: AGENTS, lang: 'en', seeded: true })
    await nextTick()
    const enZone = byClass(en.root, 'wb-zone-agent')[0]
    enZone.clientWidth = 300
    env.observers.at(-1).callback()
    await nextTick()
    const [enButton] = byTestId(en.root, 'workbench-tab-overflow-btn')
    assert.equal(enButton.props.title, 'Overflow: 6')
    dispatch(enButton, 'click')
    await nextTick()
    assert.equal(byClass(overflowMenu(env), 'wb-overflow-menu-search')[0].props.placeholder, 'Filter…')
  })
})
