import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { createApp, createRenderer, h, isReactive, nextTick, provide, reactive } from 'vue'

import { createElasticHistoryWindow, resolveBoundarySafeCutIndex } from '../packages/agent/src/components/agentCommon/utils/elasticHistoryWindow.mjs'
import { clearStalePendingToolMessage } from '../packages/agent/src/components/agentCommon/utils/historyHelpers.mjs'
import { codexShellIpc } from '../packages/agent/src/components/codeX/shellAdapters.mjs'
import { codexEventsToMessages } from '../packages/agent/src/components/codeX/utils/codexHistoryMessages.mjs'
import { claudeShellIpc } from '../packages/agent/src/components/claudeCode/shellAdapters.mjs'
import { claudeEventsToMessages } from '../packages/agent/src/components/claudeCode/utils/claudeHistoryMessages.mjs'
import { antigravityEventsToMessages } from '../packages/agent/src/components/antigravity/utils/historyEvents.mjs'
import { codebuddyEventsToMessages } from '../packages/agent/src/components/codeBuddy/utils/codebuddyHistoryEvents.mjs'
import {
  checkStyle,
  checkTemplate,
  loadLocales,
  loadSfc,
  read,
  renderComponent,
  translateWith,
} from './helpers/sfc-ssr.mjs'

const require = createRequire(import.meta.url)
const { __test__: codexTest } = require('../packages/agent/electron/codexAgent')

function makeMsg(index, extra = {}) {
  return {
    id: `m-${index}`,
    role: index % 2 === 1 ? 'user' : 'assistant',
    text: `message-${index}`,
    ...extra,
  }
}

function makeRange(count, start = 1) {
  return Array.from({ length: count }, (_, i) => makeMsg(start + i))
}

function mountStubRenderer(renderRoot) {
  function createNode(type) {
    return { type, props: {}, children: [], text: '', parent: null }
  }
  const renderer = createRenderer({
    createElement: type => createNode(type),
    createText: text => ({ type: '#text', text, parent: null }),
    createComment: text => ({ type: '#comment', text, parent: null }),
    setText: (node, text) => { node.text = text },
    setElementText: (node, text) => { node.children = []; node.text = text },
    insert: (child, parent, anchor) => {
      if (child.parent) {
        const prevIdx = child.parent.children.indexOf(child)
        if (prevIdx >= 0) child.parent.children.splice(prevIdx, 1)
      }
      child.parent = parent
      const idx = anchor ? parent.children.indexOf(anchor) : -1
      if (idx >= 0) parent.children.splice(idx, 0, child)
      else parent.children.push(child)
    },
    remove: child => {
      if (!child.parent) return
      const idx = child.parent.children.indexOf(child)
      if (idx >= 0) child.parent.children.splice(idx, 1)
      child.parent = null
    },
    patchProp: (el, key, _prev, next) => {
      el.props[key] = next
    },
    parentNode: node => node.parent,
    nextSibling: node => {
      if (!node.parent) return null
      const idx = node.parent.children.indexOf(node)
      return idx >= 0 ? (node.parent.children[idx + 1] || null) : null
    },
  })
  const root = createNode('root')
  const app = renderer.createApp({ render: renderRoot })
  return { app, root }
}

function findNodes(node, predicate, out = []) {
  if (!node) return out
  if (predicate(node)) out.push(node)
  for (const child of node.children || []) findNodes(child, predicate, out)
  return out
}

function nodeText(node) {
  if (!node) return ''
  if (node.type === '#text') return node.text || ''
  return `${node.text || ''}${(node.children || []).map(nodeText).join('')}`
}

// ── 1. elasticHistoryWindow.mjs ─────────────────────────────────────────────

test('elasticHistoryWindow: 首屏 >60 条分流缓冲、上拉按页 60 条弹出、脱离 Vue 响应式', () => {
  const win = createElasticHistoryWindow({
    maxSessions: 8,
    maxBufferedPerSession: 1200,
    baseLimit: 60,
    expandedLimit: 1200,
  })
  const all = reactive(makeRange(185))
  const stashed = win.stashInitialTail('chat-1', all, {
    diskHasMore: false,
    diskTruncated: false,
    diskPageLoaded: 0,
  })

  assert.equal(stashed.tail.length, 60)
  assert.equal(stashed.tail[0].id, 'm-126')
  assert.equal(stashed.tail[59].id, 'm-185')
  assert.equal(stashed.stashedCount, 125)
  assert.equal(stashed.hasMore, true)
  assert.equal(stashed.truncated, false)

  // 逐页弹出（每页 60 条，时间序旧 -> 新，严密衔接）
  const page1 = win.popOlderPage('chat-1', 60)
  assert.equal(page1.length, 60)
  assert.equal(page1[0].id, 'm-66')
  assert.equal(page1[59].id, 'm-125')
  assert.equal(isReactive(page1[0]), false, '缓冲池内对象必须脱离 Vue 响应式')
  assert.equal(win.hasMore('chat-1'), true)

  const page2 = win.popOlderPage('chat-1', 60)
  assert.equal(page2.length, 60)
  assert.equal(page2[0].id, 'm-6')
  assert.equal(page2[59].id, 'm-65')
  assert.equal(win.hasMore('chat-1'), true)

  const page3 = win.popOlderPage('chat-1', 60)
  assert.equal(page3.length, 5)
  assert.equal(page3[0].id, 'm-1')
  assert.equal(page3[4].id, 'm-5')
  assert.equal(win.hasMore('chat-1'), false)
  assert.deepEqual(win.popOlderPage('chat-1', 60), [])

  // 全量拼回必须严格等于原始 1..185
  const rebuilt = [...page3, ...page2, ...page1, ...stashed.tail]
  assert.deepEqual(rebuilt.map(m => m.id), makeRange(185).map(m => m.id))
})

test('elasticHistoryWindow: 运行期裁剪消息入池去重、排除系统提示条且可秒级恢复', () => {
  const win = createElasticHistoryWindow({ baseLimit: 60, maxBufferedPerSession: 1200 })
  const notice = { id: 'notice-1', role: 'system', _historyCroppedNotice: true, text: '↑ load' }

  const added1 = win.stashTrimmedHead('chat-run', [notice, ...makeRange(30, 1)])
  assert.equal(added1, 30, '必须过滤掉 _historyCroppedNotice 系统提示条')

  // 重复 id 去重，新增 id 按时间序追加在尾部
  const added2 = win.stashTrimmedHead('chat-run', [...makeRange(10, 21), ...makeRange(25, 31)])
  assert.equal(added2, 25)
  assert.equal(win.getState('chat-run').bufferedCount, 55)

  const popped = win.popOlderPage('chat-run', 60)
  assert.equal(popped.length, 55)
  assert.equal(popped[0].id, 'm-1')
  assert.equal(popped[54].id, 'm-55')
})

test('elasticHistoryWindow: 回底 / 切会话自动回收到 60 条且二次上拉零丢失，支持保护挂起消息', () => {
  const win = createElasticHistoryWindow({ baseLimit: 60, maxBufferedPerSession: 1200 })
  const all = makeRange(150)
  const init = win.stashInitialTail('chat-c', all)
  const p1 = win.popOlderPage('chat-c', 60)
  // 模拟当前处于 120 条展开态（带一条顶部提示条 + 120 条真实消息）
  const expanded = [
    { id: 'n-old', role: 'system', _historyCroppedNotice: true, _loadOlderAction: true, text: '↑' },
    ...p1,
    ...init.tail,
  ]
  assert.equal(expanded.length, 121)

  const compacted = win.compactToBase('chat-c', expanded, {
    buildNotice: ({ hasMore }) => ({ id: 'n-new', role: 'system', _historyCroppedNotice: true, _loadOlderAction: hasMore, text: '↑' }),
  })
  assert.equal(compacted.compacted, true)
  assert.equal(compacted.movedCount, 60)
  assert.equal(compacted.hasMore, true)
  assert.equal(compacted.messages.length, 61)
  assert.equal(compacted.messages[0].id, 'n-new')
  assert.equal(compacted.messages[1].id, 'm-91')
  assert.equal(compacted.messages[60].id, 'm-150')

  // 二次上拉：零丢失恢复 m-31..m-90，再上拉恢复 m-1..m-30
  const secondPop1 = win.popOlderPage('chat-c', 60)
  assert.equal(secondPop1.length, 60)
  assert.equal(secondPop1[0].id, 'm-31')
  assert.equal(secondPop1[59].id, 'm-90')

  const secondPop2 = win.popOlderPage('chat-c', 60)
  assert.equal(secondPop2.length, 30)
  assert.equal(secondPop2[0].id, 'm-1')
  assert.equal(secondPop2[29].id, 'm-30')
  assert.equal(win.hasMore('chat-c'), false)

  // 保护挂起审批卡（isProtected）不被回收进 olderBuffer
  const pendingMsg = { id: 'm-pending', role: 'tool', status: 'pending', requestId: 'req-1' }
  const withPending = [pendingMsg, ...makeRange(80, 1)]
  const compactedProtected = win.compactToBase('chat-p', withPending, {
    isProtected: m => m.status === 'pending',
    buildNotice: () => ({ id: 'n-p', role: 'system', _historyCroppedNotice: true, _loadOlderAction: true, text: '↑' }),
  })
  assert.equal(compactedProtected.compacted, true)
  assert.ok(compactedProtected.messages.some(m => m.id === 'm-pending'), '挂起审批卡必须留在可见消息中')
})

test('elasticHistoryWindow: LRU 容量上限（maxSessions）淘汰与单会话缓冲上限截断标记', () => {
  const win = createElasticHistoryWindow({ maxSessions: 3, maxBufferedPerSession: 5, baseLimit: 4 })
  // 单会话缓冲池截断：共 14 条 → 尾 4 条可见，头 10 条仅留最近 5 条，bufferTruncated = true
  const s1 = win.stashInitialTail('c1', makeRange(14))
  assert.equal(s1.tail.length, 4)
  assert.equal(s1.stashedCount, 5)
  assert.equal(win.getState('c1').bufferTruncated, true)
  assert.deepEqual(win.popOlderPage('c1', 10).map(m => m.id), ['m-6', 'm-7', 'm-8', 'm-9', 'm-10'])

  win.stashInitialTail('c2', makeRange(8))
  win.stashInitialTail('c3', makeRange(8))
  // 访问 c1（popOlderPage / stashTrimmedHead）刷新其 LRU 热度，使 c2 成为最旧
  win.stashTrimmedHead('c1', [makeMsg(99)])
  win.stashInitialTail('c4', makeRange(8))

  assert.equal(win.size(), 3)
  assert.equal(win.hasEntry('c2'), false, '最久未访问的 c2 应被 LRU 淘汰')
  assert.equal(win.hasEntry('c1'), true)
  assert.equal(win.hasEntry('c3'), true)
  assert.equal(win.hasEntry('c4'), true)

  win.clear('c3')
  assert.equal(win.hasEntry('c3'), false)
  win.clearAll()
  assert.equal(win.size(), 0)
})

// ── 2. Codex readSessionFileRange 多页真实 JSONL 切片 ────────────────────────

function buildCodexMultiTurnJsonl(turnCount) {
  const lines = []
  let cumulativeIn = 0
  let cumulativeOut = 0
  const baseTs = Date.parse('2026-12-24T10:00:00.000Z')
  lines.push(JSON.stringify({
    timestamp: new Date(baseTs).toISOString(),
    type: 'session_meta',
    payload: { id: 'codex-thread-pagination', model: 'gpt-5.4' },
  }))
  for (let t = 1; t <= turnCount; t += 1) {
    const turnId = `turn-${t}`
    const t0 = baseTs + t * 10_000
    const callId = `call_${t}`
    lines.push(JSON.stringify({
      timestamp: new Date(t0).toISOString(),
      type: 'event_msg',
      payload: { type: 'task_started', turn_id: turnId },
    }))
    lines.push(JSON.stringify({
      timestamp: new Date(t0 + 100).toISOString(),
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'user',
        content: [{
          type: 'input_text',
          text: t === 1
            ? `<mindcraft_session_name>分页会话</mindcraft_session_name>\n第 ${t} 轮提问`
            : `第 ${t} 轮提问`,
        }],
      },
    }))
    lines.push(JSON.stringify({
      timestamp: new Date(t0 + 500).toISOString(),
      type: 'response_item',
      payload: {
        type: 'function_call',
        name: 'read_file',
        call_id: callId,
        arguments: JSON.stringify({ path: `src/turn_${t}.js` }),
      },
    }))
    lines.push(JSON.stringify({
      timestamp: new Date(t0 + 900).toISOString(),
      type: 'response_item',
      payload: {
        type: 'function_call_output',
        call_id: callId,
        output: `content-of-turn-${t}`,
      },
    }))
    cumulativeIn += 1000
    cumulativeOut += 200
    lines.push(JSON.stringify({
      timestamp: new Date(t0 + 1500).toISOString(),
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: {
          total_token_usage: {
            input_tokens: cumulativeIn,
            cached_input_tokens: 100 * t,
            output_tokens: cumulativeOut,
          },
          last_token_usage: {
            input_tokens: 1000,
            cached_input_tokens: 100,
            output_tokens: 200,
          },
        },
      },
    }))
    lines.push(JSON.stringify({
      timestamp: new Date(t0 + 2000).toISOString(),
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'assistant',
        phase: 'final_answer',
        internal_chat_message_metadata_passthrough: { turn_id: turnId },
        content: [{ type: 'output_text', text: `第 ${t} 轮回答` }],
      },
    }))
    lines.push(JSON.stringify({
      timestamp: new Date(t0 + 2200).toISOString(),
      type: 'event_msg',
      payload: { type: 'task_complete', turn_id: turnId, duration_ms: 2200 },
    }))
  }
  return `${lines.join('\n')}\n`
}

test('Codex readSessionFileRange: page=0/1/2 按折叠后 UI 消息边界无重叠、无断层、工具完整配对、token 保留且 ID 唯一', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-elastic-page-'))
  try {
    // 10 轮 × 3 条 UI 消息（user + tool + assistant）= 30 条 UI 消息；pageSize=9 → 4 页（9 + 9 + 9 + 3）
    const filePath = path.join(dir, 'rollout-pagination.jsonl')
    fs.writeFileSync(filePath, buildCodexMultiTurnJsonl(10), 'utf8')

    const p0 = codexTest.readSessionFileRange(filePath, 0, 9)
    const p1 = codexTest.readSessionFileRange(filePath, 1, 9)
    const p2 = codexTest.readSessionFileRange(filePath, 2, 9)
    const p3 = codexTest.readSessionFileRange(filePath, 3, 9)
    const p4 = codexTest.readSessionFileRange(filePath, 4, 9)

    assert.equal(p0.messages.length, 9)
    assert.equal(p0.hasMore, true)
    assert.equal(p1.messages.length, 9)
    assert.equal(p1.hasMore, true)
    assert.equal(p2.messages.length, 9)
    assert.equal(p2.hasMore, true)
    assert.equal(p3.messages.length, 3)
    assert.equal(p3.hasMore, false)
    assert.equal(p4.messages.length, 0)
    assert.equal(p4.hasMore, false)

    const combined = [...p3.messages, ...p2.messages, ...p1.messages, ...p0.messages]
    assert.equal(combined.length, 30)

    // 验证所有页拼起来 ID 全局唯一（page=0 用正数，page>0 用页偏移负数）
    const ids = combined.map(m => m.id)
    assert.equal(new Set(ids).size, 30, '多页合并后的消息 id 必须全局唯一')

    // 验证首条消息已剥除 <mindcraft_session_name> 标签
    assert.equal(combined[0].role, 'user')
    assert.equal(combined[0].text, '第 1 轮提问')

    // 每一轮的 user → tool(done 且有输出) → assistant(带 _turnTokens) 完整无断层
    for (let t = 1; t <= 10; t += 1) {
      const base = (t - 1) * 3
      const userMsg = combined[base]
      const toolMsg = combined[base + 1]
      const asstMsg = combined[base + 2]
      assert.equal(userMsg.role, 'user')
      assert.equal(userMsg.text, `第 ${t} 轮提问`)
      assert.equal(toolMsg.role, 'tool')
      assert.equal(toolMsg.toolUseId, `call_${t}`)
      assert.equal(toolMsg.status, 'done')
      assert.match(String(toolMsg.toolResultContent || toolMsg.readContent || toolMsg.newContent || ''), new RegExp(`content-of-turn-${t}`))
      assert.equal(asstMsg.role, 'assistant')
      assert.equal(asstMsg.text, `第 ${t} 轮回答`)
      assert.ok(asstMsg._turnTokens && asstMsg._turnTokens.outputTokens > 0, `第 ${t} 轮 assistant 必须附带 _turnTokens`)
    }

    // 渲染端 codexEventsToMessages 传入 nextMsgId 后同样全局唯一
    let seq = 100
    const nextMsgId = () => ++seq
    const uiP0 = codexEventsToMessages(p0.messages, { nextMsgId })
    const uiP1 = codexEventsToMessages(p1.messages, { nextMsgId })
    const uiIds = [...uiP1, ...uiP0].map(m => m.id)
    assert.equal(new Set(uiIds).size, uiIds.length)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// ── 3. Claude & Codex shellAdapters.getSession 透传 page / pageSize ─────────

test('Codex shellAdapters.getSession 透传 page / pageSize，page>0 空页返回 exists:true 且不重刷 metrics', async () => {
  const prevWindow = globalThis.window
  const calls = []
  globalThis.window = {
    electronAPI: {
      codexReadSessionFileRange: async (params) => {
        calls.push(params)
        if (params.page === 0) {
          return {
            messages: [{ id: 1, role: 'user', text: 'latest' }],
            hasMore: true,
            totalPages: 3,
            truncated: false,
          }
        }
        if (params.page === 1) {
          return {
            messages: [{ id: -200000, role: 'user', text: 'older' }],
            hasMore: true,
            totalPages: 3,
            truncated: false,
          }
        }
        return { messages: [], hasMore: false, totalPages: 3, truncated: false }
      },
    },
  }
  try {
    const r0 = await codexShellIpc.getSession({ filePath: 'D:/cx.jsonl', page: 0, pageSize: 40 })
    assert.equal(r0.exists, true)
    assert.equal(r0.events.length, 1)
    assert.deepEqual(r0.meta, { hasMore: true, totalPages: 3, page: 0, truncated: false, paged: true })

    const r1 = await codexShellIpc.getSession({ filePath: 'D:/cx.jsonl', page: 1, pageSize: 40 })
    assert.equal(r1.exists, true)
    assert.equal(r1.events[0].text, 'older')
    assert.equal(r1.meta.page, 1)
    assert.equal(r1.meta.hasMore, true)

    const r2 = await codexShellIpc.getSession({ filePath: 'D:/cx.jsonl', page: 2, pageSize: 40 })
    assert.equal(r2.exists, true, 'page > 0 空消息页必须返回 exists: true')
    assert.deepEqual(r2.events, [])
    assert.equal(r2.meta.hasMore, false)

    assert.deepEqual(calls, [
      { filePath: 'D:/cx.jsonl', page: 0, pageSize: 40 },
      { filePath: 'D:/cx.jsonl', page: 1, pageSize: 40 },
      { filePath: 'D:/cx.jsonl', page: 2, pageSize: 40 },
    ])
  } finally {
    globalThis.window = prevWindow
  }
})

test('Claude shellAdapters.getSession 透传 page / pageSize，支持空元数据页与分页关闭悬空恢复 + 工具防残留', async () => {
  const prevWindow = globalThis.window
  const calls = []
  globalThis.window = {
    electronAPI: {
      claudeReadSessionFileRange: async (params) => {
        calls.push(params)
        if (params.page === 0) {
          return {
            messages: [{ type: 'user', message: { role: 'user', content: 'page-0' } }],
            hasMore: true,
            totalPages: 4,
          }
        }
        if (params.page === 1) {
          // 模拟一整页只有不可见 progress / snapshot 元数据行
          return { messages: [], hasMore: true, totalPages: 4 }
        }
        return {
          messages: [
            {
              type: 'assistant',
              message: {
                role: 'assistant',
                content: [
                  { type: 'tool_use', id: 'tu-split', name: 'Read', input: { file_path: 'a.js' } },
                ],
              },
            },
          ],
          hasMore: false,
          totalPages: 4,
        }
      },
    },
  }
  try {
    const r0 = await claudeShellIpc.getSession({ filePath: 'D:/cc.jsonl', page: 0, pageSize: 50 })
    assert.equal(r0.exists, true)
    assert.equal(r0.meta.hasMore, true)
    assert.equal(r0.meta.page, 0)

    const r1 = await claudeShellIpc.getSession({ filePath: 'D:/cc.jsonl', page: 1, pageSize: 50 })
    assert.equal(r1.exists, true)
    assert.deepEqual(r1.events, [])
    assert.equal(r1.meta.hasMore, true)

    const r2 = await claudeShellIpc.getSession({ filePath: 'D:/cc.jsonl', page: 2, pageSize: 50 })
    assert.equal(r2.exists, true)
    assert.equal(r2.meta.hasMore, false)

    // 分页转换（paged: true）关闭 dangling 恢复，随后由外壳清理残留 pending/running
    let idSeq = 500
    const converted = claudeEventsToMessages(r2.events, { nextMsgId: () => ++idSeq, paged: true })
    assert.equal(converted.length, 1)
    assert.equal(converted[0].role, 'tool')
    assert.equal(converted[0].status, 'running')
    // 模拟外壳 sanitizePagedHistoryMessages
    const pendingTool = { id: 999, role: 'tool', status: 'pending', requestId: 'req-old', permissionOptions: ['allow'] }
    for (const m of [...converted, pendingTool]) {
      clearStalePendingToolMessage(m)
      if (m.role === 'tool' && m.status === 'running') m.status = 'done'
    }
    assert.equal(converted[0].status, 'done')
    assert.equal(pendingTool.status, 'error')
    assert.equal(pendingTool.requestId, '')
    assert.deepEqual(pendingTool.permissionOptions, [])

    assert.deepEqual(calls, [
      { filePath: 'D:/cc.jsonl', page: 0, pageSize: 50 },
      { filePath: 'D:/cc.jsonl', page: 1, pageSize: 50 },
      { filePath: 'D:/cc.jsonl', page: 2, pageSize: 50 },
    ])
  } finally {
    globalThis.window = prevWindow
  }
})

// ── 4. Antigravity & WorkBuddy 大历史尾窗分流与按页前插 ──────────────────────

test('Antigravity & WorkBuddy 大历史（180 条）经 elasticHistoryWindow 尾窗分流与按页前插零丢失', () => {
  const makePairEvents = (count) => {
    const out = []
    for (let i = 1; i <= count; i += 1) {
      out.push({ type: 'user', message: { content: [{ type: 'text', text: `Q-${i}` }] } })
      out.push({ type: 'assistant', message: { content: [{ type: 'text', text: `A-${i}` }] } })
    }
    return out
  }

  for (const [label, converter] of [
    ['antigravity', antigravityEventsToMessages],
    ['codebuddy', codebuddyEventsToMessages],
  ]) {
    let seq = 0
    const allMsgs = converter(makePairEvents(90), { nextMsgId: () => ++seq })
    assert.equal(allMsgs.length, 180, `${label} 应生成 180 条 UI 消息`)

    const win = createElasticHistoryWindow({ baseLimit: 60, maxBufferedPerSession: 1200 })
    const init = win.stashInitialTail(`${label}-chat`, allMsgs, { diskHasMore: false, diskTruncated: false })
    assert.equal(init.tail.length, 60)
    assert.equal(init.tail[0].text, 'Q-61')
    assert.equal(init.tail[59].text, 'A-90')
    assert.equal(init.hasMore, true)

    const p1 = win.popOlderPage(`${label}-chat`, 60)
    assert.equal(p1.length, 60)
    assert.equal(p1[0].text, 'Q-31')
    assert.equal(p1[59].text, 'A-60')

    const p2 = win.popOlderPage(`${label}-chat`, 60)
    assert.equal(p2.length, 60)
    assert.equal(p2[0].text, 'Q-1')
    assert.equal(p2[59].text, 'A-30')
    assert.equal(win.hasMore(`${label}-chat`), false)

    // ID 全局唯一
    const combined = [...p2, ...p1, ...init.tail]
    assert.equal(new Set(combined.map(m => m.id)).size, 180)
  }
})

// ── 5. SystemMessageCard.vue 中英文 SSR 渲染与点击触发 ───────────────────────

test('SystemMessageCard.vue（agentCommon 与 claudeCode）可点击加载更早对话胶囊中英文 SSR 渲染与点击触发', async () => {
  const locales = loadLocales()
  assert.equal(locales.zh.agent.loadOlderHistory, '↑ 上拉或点击加载更早对话')
  assert.equal(locales.en.agent.loadOlderHistory, '↑ Scroll up or click to load earlier messages')
  assert.equal(locales.zh.agent.loadingOlderHistory, '正在加载更早对话…')
  assert.equal(locales.en.agent.loadingOlderHistory, 'Loading earlier messages…')
  assert.equal(locales.zh.agent.historyStartReached, '已到达可加载的历史起点')
  assert.equal(locales.en.agent.historyStartReached, 'Reached the earliest loadable history')

  const cards = [
    {
      rel: 'packages/agent/src/components/agentCommon/components/messages/SystemMessageCard.vue',
      id: 'elastic-common-sys-card',
      modules: {
        '../../render.js': { renderContent: s => s },
        '../../utils/apiErrorParser.mjs': { parseApiError: () => null },
        './ApiErrorCard.vue': { render: () => null },
      },
    },
    {
      rel: 'packages/agent/src/components/claudeCode/components/messages/SystemMessageCard.vue',
      id: 'elastic-claude-sys-card',
      modules: {
        '../../../agentCommon/render.js': { renderContent: s => s },
        '../../../agentCommon/utils/apiErrorParser.mjs': { parseApiError: () => null },
        '../../../agentCommon/components/messages/ApiErrorCard.vue': { render: () => null },
      },
    },
  ]

  for (const card of cards) {
    const { descriptor } = checkTemplate(card.rel, card.id)
    checkStyle(descriptor, card.rel, card.id)
    const { component: SystemMessageCard } = loadSfc(card.rel, card.id, card.modules)

    // 中文 idle 态 SSR
    const zhHtml = await renderComponent(SystemMessageCard, {
      msg: { id: 1, role: 'system', _historyCroppedNotice: true, _loadOlderAction: true, _loadingOlder: false, text: '' },
    }, { lang: 'zh', locales })
    assert.match(zhHtml, /data-testid="load-older-history-btn"/)
    assert.match(zhHtml, /↑ 上拉或点击加载更早对话/)

    // 英文 idle 态 SSR
    const enHtml = await renderComponent(SystemMessageCard, {
      msg: { id: 2, role: 'system', _historyCroppedNotice: true, _loadOlderAction: true, _loadingOlder: false, text: '' },
    }, { lang: 'en', locales })
    assert.match(enHtml, /↑ Scroll up or click to load earlier messages/)

    // loading 态禁用按钮并切换文案
    const zhLoadingHtml = await renderComponent(SystemMessageCard, {
      msg: { id: 3, role: 'system', _historyCroppedNotice: true, _loadOlderAction: true, _loadingOlder: true, text: locales.zh.agent.loadOlderHistory },
    }, { lang: 'zh', locales })
    assert.match(zhLoadingHtml, /disabled/)
    assert.match(zhLoadingHtml, /正在加载更早对话…/)

    const enLoadingHtml = await renderComponent(SystemMessageCard, {
      msg: { id: 4, role: 'system', _historyCroppedNotice: true, _loadOlderAction: true, _loadingOlder: true, text: locales.en.agent.loadOlderHistory },
    }, { lang: 'en', locales })
    assert.match(enLoadingHtml, /disabled/)
    assert.match(enLoadingHtml, /Loading earlier messages…/)

    // 交互点击：通过 provide('agentLoadOlderHistory', ...) 触发加载
    let clicks = 0
    const msgState = reactive({
      id: 5,
      role: 'system',
      _historyCroppedNotice: true,
      _loadOlderAction: true,
      _loadingOlder: false,
      text: locales.zh.agent.loadOlderHistory,
    })
    const Wrapper = {
      setup() {
        provide('agentLoadOlderHistory', () => { clicks += 1 })
        return () => h(SystemMessageCard, { msg: msgState })
      },
    }
    const { app, root } = mountStubRenderer(() => h(Wrapper))
    app.config.globalProperties.$t = translateWith(locales, 'zh')
    try {
      app.mount(root)
      await nextTick()
      const btn = findNodes(root, n => n.type === 'button' && n.props?.['data-testid'] === 'load-older-history-btn')[0]
      assert.ok(btn, `${card.rel} 必须渲染 load-older-history-btn 按钮`)
      assert.equal(btn.props.disabled, false)
      assert.equal(nodeText(btn).trim(), '↑ 上拉或点击加载更早对话')
      btn.props.onClick()
      assert.equal(clicks, 1, '点击胶囊必须调用 injected agentLoadOlderHistory')

      // 切换至 loading 态后按钮禁用且文案切为加载中
      msgState._loadingOlder = true
      await nextTick()
      assert.equal(btn.props.disabled, true)
      assert.equal(nodeText(btn).trim(), '正在加载更早对话…')
    } finally {
      app.unmount()
    }
  }
})

// ── 6. 公共壳与 MessageList 接线契约守卫 ────────────────────────────────────

test('CliAgentPanelShell 与 MessageList 接线契约：滚轮监听、v-memo、阅读期免裁与三处自动回收', () => {
  const shellSource = read('packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue')
  const listSource = read('packages/agent/src/components/agentCommon/components/messages/MessageList.vue')

  assert.match(shellSource, /@wheel\.passive="onMessagesWheel"/)
  assert.match(shellSource, /provide\('agentLoadOlderHistory'/)
  assert.match(shellSource, /createElasticHistoryWindow\(\{/)
  assert.match(shellSource, /MAX_EXPANDED_MESSAGES\s*=\s*1200/)
  assert.match(shellSource, /function isReadingExpandedHistory\(tab\)/)
  assert.match(shellSource, /function handleScrollBottom\(\)[\s\S]{0,200}compactTabHistoryToBase\(tab\)/)
  assert.match(shellSource, /if \(tab\._historyExpanded\) compactTabHistoryToBase\(tab\)/)
  assert.match(shellSource, /if \(prevChat\._historyExpanded\) compactTabHistoryToBase\(prevChat\)/)
  assert.match(shellSource, /clearStalePendingToolMessage/)
  assert.match(shellSource, /function isContiguousWorkbenchStep\(msg\)/)
  assert.match(shellSource, /elasticHistory\.resolveCutIndex\(effective\)/)
  assert.match(listSource, /block\.msg\._loadingOlder/)
  assert.match(listSource, /block\.msg\._loadOlderAction/)
})

test('elasticHistoryWindow: 60 条裁剪边界防腰斩保护（连续工具步骤完整保留、上限 +100、错误/子代理不跨组）', () => {
  const makeTool = (idx, extra = {}) => ({
    id: `t-${idx}`,
    role: 'tool',
    toolName: 'read_file',
    status: 'done',
    text: `tool-${idx}`,
    ...extra,
  })

  // 1. 默认切点落在 50 步连续工具中间：20 条普通消息 + 50 步工具 + 40 条普通消息 = 110 条
  // 默认 cutIdx = 110 - 60 = 50（位于第 31 步工具），向前滑动到 20，整组 50 步工具不被腰斩
  const msgs = [
    ...makeRange(20, 1),
    ...Array.from({ length: 50 }, (_, i) => makeTool(i + 1)),
    ...makeRange(40, 21),
  ]
  const win = createElasticHistoryWindow({ baseLimit: 60, maxBufferedPerSession: 1200 })
  const stashed = win.stashInitialTail('chat-wb', msgs)
  assert.equal(stashed.stashedCount, 20, '仅应裁剪该组工具前的 20 条普通消息')
  assert.equal(stashed.tail.length, 90, '尾部应保留完整 50 步工具 + 40 条后续消息')
  assert.equal(stashed.tail[0].id, 't-1')
  assert.equal(stashed.tail[49].id, 't-50')

  // 弹回早期 20 条应严密衔接且无重复
  const popped = win.popOlderPage('chat-wb', 60)
  assert.equal(popped.length, 20)
  assert.deepEqual([...popped, ...stashed.tail].map(m => m.id), msgs.map(m => m.id))

  // compactToBase 同样不腰斩该组连续工具
  const compacted = win.compactToBase('chat-wb', [...popped, ...stashed.tail], {
    buildNotice: ({ hasMore }) => ({ id: 'n-wb', role: 'system', _historyCroppedNotice: true, _loadOlderAction: hasMore, text: '↑' }),
  })
  assert.equal(compacted.compacted, true)
  assert.equal(compacted.movedCount, 20)
  assert.equal(compacted.messages[1].id, 't-1')
  assert.equal(compacted.messages.length, 91)

  // 2. 极端超长工具链（150 步）：最多向前额外多留 maxWorkbenchSpan = 100 条，总上限 60 + 100 = 160
  const hugeToolRun = [
    ...makeRange(20, 1),
    ...Array.from({ length: 150 }, (_, i) => makeTool(i + 1)),
    ...makeRange(20, 21),
  ]
  const cutHuge = resolveBoundarySafeCutIndex(hugeToolRun, 60, { maxWorkbenchSpan: 100 })
  assert.equal(hugeToolRun.length - cutHuge, 160, '超长工具链尾部总上限必须封顶为 baseLimit + 100 = 160')
  assert.equal(hugeToolRun[cutHuge].id, 't-11')

  // 3. status='error' / _isSubagent / _isOrchestrator 视为独立消息边界，不跨过它们继续前滑
  const withStandalone = [
    ...makeRange(20, 1),
    ...Array.from({ length: 20 }, (_, i) => makeTool(i + 1)),
    makeTool(21, { status: 'error' }),
    ...Array.from({ length: 20 }, (_, i) => makeTool(i + 22)),
    ...makeRange(45, 21),
  ]
  // total = 106, default cutIdx = 46 (tool #26, after error tool at index 40)
  const cutStandalone = resolveBoundarySafeCutIndex(withStandalone, 60)
  assert.equal(withStandalone[cutStandalone].id, 't-22', '前滑必须在 error 独立卡之后停住')

  // 4. 切点恰好落在组间边界（无工具被切断）时保持精确 baseLimit = 60
  const aligned = [
    ...makeRange(20, 1),
    ...Array.from({ length: 20 }, (_, i) => makeTool(i + 1)),
    ...makeRange(60, 21),
  ]
  assert.equal(resolveBoundarySafeCutIndex(aligned, 60), 40)
})
