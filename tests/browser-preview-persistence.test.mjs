/**
 * browserPreviewPersistence（红线③修订）契约测试：
 * 页签会话（openPreviewTabs）+ 浏览历史（previewHistory）两个 payload 的
 * 写入侧白名单/边界/上限与读取侧迁移（legacy v0 / 未来版本 / 空）。
 *
 * 关键契约（对齐 openDocTabs 先例）：
 * - tabId 永不持久化（main 每次启动重签）；
 * - URL 必须过 isAllowedPreviewUrl（http/https、无内嵌凭证、≤4096）——
 *   持久化期间策略收紧不得在恢复时复活非法 URL；
 * - 全部关闭写 {tabs:[]} → migrate 得 null → 下次空白起始（防"关完复活"）；
 * - 未来版本 payload 拒绝恢复（不猜测结构，宁可不恢复）；
 * - 历史 append 相邻同 URL 去重（吸收 openUrl + STATE 双发）、非相邻保留、
 *   上限 200 截断最旧；updateTop 无变化返回同一引用（调用方引用相等检测）。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import {
  PREVIEW_HISTORY_LIMITS,
  PREVIEW_HISTORY_PERSIST_VERSION,
  PREVIEW_TABS_PERSIST_VERSION,
  appendPreviewHistoryEntry,
  deletePreviewHistoryEntries,
  migratePreviewHistoryPayload,
  migratePreviewTabsPayload,
  serializePreviewHistory,
  serializePreviewTabs,
  updateTopPreviewHistoryTitle,
} from '../src/workbench/preview/browserPreviewPersistence.mjs'
import { PREVIEW_LIMITS } from '../src/workbench/preview/browserPreviewModel.mjs'

const A = 'https://a.example/'
const B = 'https://b.example/docs'
const C = 'http://c.example:8080/x?y=1'

test('serializePreviewTabs: 字段白名单 + 版本戳 + 无效 URL 丢弃', () => {
  const out = serializePreviewTabs({
    tabs: [
      { url: A, title: 'A', tabId: 't-main-1', loading: true, extra: 'dropped' },
      { url: 'ftp://files.example/x', title: 'ftp' }, // 非 http(s)
      { url: 'javascript:alert(1)' }, // 危险 scheme
      { url: 'https://user:pass@secret.example/', title: 'cred' }, // 内嵌凭证
      { title: '无 URL 伪 tab' }, // 无 url → 丢弃
      { url: 'not a url', title: '解析失败' },
    ],
    activeIndex: 0,
  })
  assert.equal(out.version, PREVIEW_TABS_PERSIST_VERSION)
  assert.deepEqual(out.tabs, [{ url: A, title: 'A' }])
  assert.equal(out.activeIndex, 0)
})

test('serializePreviewTabs: 8 上限截断 + activeIndex 钳最右', () => {
  const tabs = []
  for (let i = 0; i < 12; i += 1) tabs.push({ url: `https://x${i}.example/`, title: `T${i}` })
  const out = serializePreviewTabs({ tabs, activeIndex: 11 })
  assert.equal(out.tabs.length, PREVIEW_LIMITS.MAX_TABS_PER_WINDOW)
  assert.deepEqual(out.tabs.map(t => t.url), tabs.slice(0, 8).map(t => t.url))
  // 越界 activeIndex → 钳到最右（对齐 pickFallbackActiveTab 语义）
  assert.equal(out.activeIndex, 7)
  // 缺失/非整数/负数 activeIndex → 最右
  assert.equal(serializePreviewTabs({ tabs: tabs.slice(0, 3) }).activeIndex, 2)
  assert.equal(serializePreviewTabs({ tabs: tabs.slice(0, 3), activeIndex: 1.5 }).activeIndex, 2)
  assert.equal(serializePreviewTabs({ tabs: tabs.slice(0, 3), activeIndex: -1 }).activeIndex, 2)
  // 合法 activeIndex 原样保留
  assert.equal(serializePreviewTabs({ tabs: tabs.slice(0, 3), activeIndex: 1 }).activeIndex, 1)
  // 空列表 → activeIndex -1（全关语义）
  assert.deepEqual(serializePreviewTabs({ tabs: [], activeIndex: 0 }), { version: 1, tabs: [], activeIndex: -1 })
})

test('serializePreviewTabs: 标题边界（空串保条目、超长整条降空标题）', () => {
  // 空标题条目保留（tab 只要有合法 URL）
  assert.deepEqual(serializePreviewTabs({ tabs: [{ url: A }] }).tabs, [{ url: A, title: '' }])
  // 超长标题（>1024）→ boundedString 归空（条目保留）
  const longTitle = 'x'.repeat(PREVIEW_HISTORY_LIMITS.MAX_TITLE_CHARS + 1)
  assert.deepEqual(
    serializePreviewTabs({ tabs: [{ url: A, title: longTitle }] }).tabs,
    [{ url: A, title: '' }],
  )
  // 超长 URL（>4096）→ 整条丢弃
  const longUrl = 'https://x.example/' + 'a'.repeat(PREVIEW_HISTORY_LIMITS.MAX_URL_CHARS)
  assert.deepEqual(serializePreviewTabs({ tabs: [{ url: longUrl, title: 'x' }] }).tabs, [])
})

test('migratePreviewTabsPayload: legacy v0 同构清洗；未来版本拒绝；空/全非法 → null', () => {
  // legacy v0（无 version 字段）→ 清洗为 v1
  const legacy = migratePreviewTabsPayload({ tabs: [{ url: A, title: 'A', tabId: 'stale' }, { url: 'ftp://x/' }], activeIndex: 9 })
  assert.deepEqual(legacy, { version: 1, tabs: [{ url: A, title: 'A' }], activeIndex: 0 })
  // v1 原样再清洗（幂等）
  assert.deepEqual(migratePreviewTabsPayload(legacy), legacy)
  // 未来版本 → null（不猜测结构）
  assert.equal(migratePreviewTabsPayload({ version: PREVIEW_TABS_PERSIST_VERSION + 1, tabs: [{ url: A }] }), null)
  // 空 tabs / 全非法 / 非对象 → null
  assert.equal(migratePreviewTabsPayload({ version: 1, tabs: [], activeIndex: -1 }), null)
  assert.equal(migratePreviewTabsPayload({ tabs: [{ url: 'javascript:x' }] }), null)
  assert.equal(migratePreviewTabsPayload(null), null)
  assert.equal(migratePreviewTabsPayload(undefined), null)
  assert.equal(migratePreviewTabsPayload('junk'), null)
  assert.equal(migratePreviewTabsPayload([{ url: A }]), null)
})

test('serializePreviewHistory: 白名单 {url,title,visitedAt} + 200 上限', () => {
  const entries = []
  for (let i = 0; i < 260; i += 1) entries.push({ url: `https://h${i}.example/`, title: `T${i}`, visitedAt: 1000 + i, junk: 'dropped' })
  const out = serializePreviewHistory({ entries })
  assert.equal(out.version, PREVIEW_HISTORY_PERSIST_VERSION)
  assert.equal(out.entries.length, PREVIEW_HISTORY_LIMITS.MAX_ENTRIES)
  assert.deepEqual(out.entries[0], { url: 'https://h0.example/', title: 'T0', visitedAt: 1000 })
  // 非法 URL 条目丢弃；visitedAt 非法 → 0
  const mixed = serializePreviewHistory({
    entries: [
      { url: B, title: 'B', visitedAt: 42, extra: 1 },
      { url: 'data:text/html,x' },
      { url: C, visitedAt: -5 },
      { url: A, visitedAt: 'not-a-number' },
    ],
  })
  assert.deepEqual(mixed.entries, [
    { url: B, title: 'B', visitedAt: 42 },
    { url: C, title: '', visitedAt: 0 },
    { url: A, title: '', visitedAt: 0 },
  ])
})

test('migratePreviewHistoryPayload: v0 → v1；未来版本/非对象 → null', () => {
  const legacy = migratePreviewHistoryPayload({ entries: [{ url: A, title: 'A', visitedAt: 5 }, { url: 'ftp://x/' }] })
  assert.deepEqual(legacy, { version: 1, entries: [{ url: A, title: 'A', visitedAt: 5 }] })
  assert.deepEqual(migratePreviewHistoryPayload(legacy), legacy) // 幂等
  assert.equal(migratePreviewHistoryPayload({ version: PREVIEW_HISTORY_PERSIST_VERSION + 1, entries: [] }), null)
  assert.equal(migratePreviewHistoryPayload(null), null)
  assert.equal(migratePreviewHistoryPayload('junk'), null)
  assert.deepEqual(migratePreviewHistoryPayload({}).entries, []) // 空 payload → 空历史（非 null）
})

test('appendPreviewHistoryEntry: 新条目前插；入参不被修改', () => {
  const base = [{ url: B, title: 'B', visitedAt: 10 }, { url: C, title: 'C', visitedAt: 5 }]
  const next = appendPreviewHistoryEntry(base, { url: A, title: 'A', visitedAt: 20 })
  assert.deepEqual(next, [{ url: A, title: 'A', visitedAt: 20 }, ...base])
  assert.equal(next.length, 3)
  assert.deepEqual(base, [{ url: B, title: 'B', visitedAt: 10 }, { url: C, title: 'C', visitedAt: 5 }], '入参数组不可变')
})

test('appendPreviewHistoryEntry: 相邻同 URL 去重——刷新栈顶不重复入栈', () => {
  const base = [{ url: A, title: 'A 页', visitedAt: 10 }, { url: B, title: 'B', visitedAt: 5 }]
  // openUrl 钩子先记空标题 → 栈顶已有标题不被空标题冲掉
  const openHook = appendPreviewHistoryEntry(base, { url: A, title: '', visitedAt: 30 })
  assert.deepEqual(openHook, [{ url: A, title: 'A 页', visitedAt: 30 }, { url: B, title: 'B', visitedAt: 5 }])
  // STATE 钩子带真标题 → 补齐栈顶标题
  const stateHook = appendPreviewHistoryEntry(base, { url: A, title: '新标题', visitedAt: 31 })
  assert.deepEqual(stateHook, [{ url: A, title: '新标题', visitedAt: 31 }, { url: B, title: 'B', visitedAt: 5 }])
})

test('appendPreviewHistoryEntry: 非相邻同 URL 保留两条（真实"再次访问"语义）', () => {
  // 栈顶是 B（与追加的 A 不相邻）→ A 重复访问保留两条，新条目在顶
  const base = [{ url: B, title: 'B', visitedAt: 10 }, { url: A, title: 'A 旧', visitedAt: 5 }]
  const next = appendPreviewHistoryEntry(base, { url: A, title: 'A 新', visitedAt: 20 })
  assert.deepEqual(next.map(e => [e.url, e.visitedAt]), [[A, 20], [B, 10], [A, 5]])
  assert.equal(next[0].title, 'A 新')
  assert.equal(next[2].title, 'A 旧')
})

test('appendPreviewHistoryEntry: 上限 200 截断最旧；相邻合并维持 200', () => {
  const full = []
  for (let i = 0; i < PREVIEW_HISTORY_LIMITS.MAX_ENTRIES; i += 1) {
    full.push({ url: `https://h${i}.example/`, title: `T${i}`, visitedAt: i })
  }
  // 新 URL 前插 → 200 条，最旧（h199）被挤出
  const grown = appendPreviewHistoryEntry(full, { url: A, title: 'new', visitedAt: 999 })
  assert.equal(grown.length, PREVIEW_HISTORY_LIMITS.MAX_ENTRIES)
  assert.equal(grown[0].url, A)
  assert.equal(grown[199].url, 'https://h198.example/')
  // 栈顶同 URL 合并 → 不缩容
  const merged = appendPreviewHistoryEntry(full, { url: full[0].url, title: 'refreshed', visitedAt: 999 })
  assert.equal(merged.length, PREVIEW_HISTORY_LIMITS.MAX_ENTRIES)
  assert.equal(merged[0].title, 'refreshed')
})

test('appendPreviewHistoryEntry: 非法 URL → 返回同内容副本不入栈', () => {
  const base = [{ url: A, title: 'A', visitedAt: 1 }]
  const rejected = appendPreviewHistoryEntry(base, { url: 'javascript:alert(1)', title: 'x', visitedAt: 2 })
  assert.deepEqual(rejected, base)
  assert.equal(rejected.length, 1)
  // 无 visitedAt → Date.now() 兜底（有限数）
  const noTime = appendPreviewHistoryEntry(base, { url: B, title: 'B' })
  assert.ok(Number.isFinite(noTime[0].visitedAt) && noTime[0].visitedAt > 0)
})

test('updateTopPreviewHistoryTitle: 仅栈顶同 URL 且标题确变时改写', () => {
  const base = [{ url: A, title: 'old', visitedAt: 10 }, { url: B, title: 'B', visitedAt: 5 }]
  // 命中：改写栈顶，其余原对象不动
  const updated = updateTopPreviewHistoryTitle(base, A, 'new')
  assert.notEqual(updated, base)
  assert.deepEqual(updated, [{ url: A, title: 'new', visitedAt: 10 }, { url: B, title: 'B', visitedAt: 5 }])
  // URL 不匹配（晚到标题防污染）→ 同引用
  assert.equal(updateTopPreviewHistoryTitle(base, B, 'new'), base)
  // 标题未变 → 同引用（调用方引用相等检测，避免无谓防抖写）
  assert.equal(updateTopPreviewHistoryTitle(base, A, 'old'), base)
  // 空标题 / 空列表 → 同引用
  assert.equal(updateTopPreviewHistoryTitle(base, A, ''), base)
  assert.equal(updateTopPreviewHistoryTitle([], A, 'x').length, 0)
})

test('deletePreviewHistoryEntries: 删除某 URL 的全部条目（含非相邻重复）', () => {
  const base = [
    { url: A, title: 'A1', visitedAt: 30 },
    { url: B, title: 'B', visitedAt: 20 },
    { url: A, title: 'A2', visitedAt: 10 },
    { url: C, title: 'C', visitedAt: 5 },
  ]
  assert.deepEqual(deletePreviewHistoryEntries(base, A), [
    { url: B, title: 'B', visitedAt: 20 },
    { url: C, title: 'C', visitedAt: 5 },
  ])
  assert.equal(deletePreviewHistoryEntries(base, 'https://missing.example/').length, 4)
  // 非法 target → 原样副本
  assert.equal(deletePreviewHistoryEntries(base, '').length, 4)
  assert.equal(deletePreviewHistoryEntries(base, null).length, 4)
  // 入参不被修改
  assert.equal(base.length, 4)
})
