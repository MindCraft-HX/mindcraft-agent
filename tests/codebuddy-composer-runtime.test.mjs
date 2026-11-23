import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

import { canFlushQueuedInputTarget, resolveQueuedInputFlushTarget } from '../packages/agent/src/components/codeX/utils/queuedInputFlush.mjs'
import {
  isCodebuddyTurnLocked,
  markCodebuddyAbortRequested,
  markCodebuddyIdle,
} from '../packages/agent/src/components/codeBuddy/utils/codebuddyRuntimeState.mjs'

/**
 * CodeBuddy 面板里「排队发送 / 输入法组字 / 停止」的行为测试。
 *
 * .vue 在 node 下跑不起来，这里把这几个函数从面板源码里原样抠出来执行（做法同
 * codebuddy-panel-wiring 里对 _normCwd 的处理），自由变量用桩注入；排队消息的查找和
 * 运行态的标记用的是真实模块。
 */

const readPanel = () => fs.readFileSync(
  new URL('../packages/agent/src/components/codeBuddy/index.vue', import.meta.url),
  'utf8',
).replace(/\r\n/g, '\n')

const FUNCTION_END = '\n}\n'
const SID = 'codebuddy-session-x'

/** 取 startMarker 起到 endMarker 之前的源码片段；任一标记找不到即失败 */
function slice(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker)
  assert.ok(start >= 0, `未找到 ${startMarker}`)
  const end = source.indexOf(endMarker, start + startMarker.length)
  assert.ok(end > start, `未找到 ${endMarker}`)
  return source.slice(start, end)
}

/** 把面板里的函数原样抠出来执行（片段不含结尾的 }，这里补上）；deps = 自由变量的桩 */
function loadPanelFunctions(decls, deps) {
  const panel = readPanel()
  const source = decls.map(({ decl }) => `${slice(panel, decl, FUNCTION_END)}\n}`).join('\n')
  const keys = Object.keys(deps)
  const names = decls.map(({ name }) => name)
  const factory = new Function(...keys, `${source}\nreturn { ${names.join(', ')} }`)
  return factory(...keys.map(key => deps[key]))
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0))

function mkTab(id, sessionId) {
  return { id, sessionId, messages: [], _queuedInput: '', _queuedInputMessageId: null }
}

/** 排队发送相关的三个函数 + 一个项目（默认一个会话） */
function createFlushEnv({ composing = false, extraTabs = [] } = {}) {
  const tab = mkTab('chat-1', SID)
  const project = { id: 'p1', chats: [tab, ...extraTabs] }
  const sent = []
  const isComposing = { value: composing }
  const compositionFlushWaiting = new Set()
  const fns = loadPanelFunctions(
    [
      { decl: 'async function flushCodebuddyQueuedInput(payload) {', name: 'flushCodebuddyQueuedInput' },
      { decl: 'function flushCompositionWaitingQueuedInput() {', name: 'flushCompositionWaitingQueuedInput' },
      { decl: 'function onCompositionEnd() {', name: 'onCompositionEnd' },
    ],
    {
      resolveQueuedInputFlushTarget,
      canFlushQueuedInputTarget,
      projects: { value: [project] },
      activeProject: { value: project },
      isComposing,
      compositionFlushWaiting,
      nextTick: () => Promise.resolve(),
      sendMessage: async (text, target) => { sent.push({ text, tabId: target.id }) },
    },
  )
  return { tab, project, sent, isComposing, compositionFlushWaiting, ...fns }
}

/** 停止按钮：abort = 主进程 AGENT_ABORT 的返回（或抛错） */
function createAbortEnv({ abort = async () => ({ ok: true }) } = {}) {
  const tab = { id: 'chat-1', sessionId: SID, messages: [], thinking: true, _awaitingDone: true }
  const saves = []
  const { abortSession } = loadPanelFunctions(
    [{ decl: 'async function abortSession() {', name: 'abortSession' }],
    {
      activeTab: { value: tab },
      markCodebuddyAbortRequested,
      stopMetricsTimer: () => {},
      window: { electronAPI: { codebuddyAgentAbort: abort } },
      markCodebuddyIdle,
      saveHistory: () => saves.push(1),
    },
  )
  return { tab, abort: abortSession, saves }
}

// ---------------------------------------------------------------------------
// 本轮结束后自动发送排队消息
// ---------------------------------------------------------------------------

test('本轮结束时排队消息自动发送：发给排队的那个会话，清掉排队标记', async () => {
  const env = createFlushEnv()
  env.tab._queuedInput = '下一条'
  env.tab._queuedInputMessageId = 77
  await env.flushCodebuddyQueuedInput({ sessionId: SID })
  assert.deepEqual(env.sent, [{ text: '下一条', tabId: 'chat-1' }])
  assert.equal(env.tab._queuedInput, '')
  assert.equal(env.tab._queuedInputMessageId, null, '发送之后排队的气泡标记清掉')
  assert.equal(env.compositionFlushWaiting.size, 0)
})

test('没有排队消息 / 找不到会话：什么都不做', async () => {
  const env = createFlushEnv()
  await env.flushCodebuddyQueuedInput({ sessionId: SID })
  env.tab._queuedInput = '   '
  await env.flushCodebuddyQueuedInput({ sessionId: SID })
  env.tab._queuedInput = 'x'
  await env.flushCodebuddyQueuedInput({ sessionId: 'no-such-session' })
  await env.flushCodebuddyQueuedInput(undefined)
  assert.deepEqual(env.sent, [])
  assert.equal(env.tab._queuedInput, 'x')
})

// ---------------------------------------------------------------------------
// 输入法组字期间到期的排队消息（上线前审查 P3-11）
// ---------------------------------------------------------------------------

test('输入法正在组字时到期的排队消息不丢：先不取走，compositionend 之后才发', async () => {
  // 修复前：本轮结束时先把 _queuedInput 清掉再调 sendMessage，而 sendMessage 在组字期间直接
  // return（回车是「上屏」不是「发送」）——这条排队消息就没了
  const env = createFlushEnv({ composing: true })
  env.tab._queuedInput = '下一条'
  env.tab._queuedInputMessageId = 77

  await env.flushCodebuddyQueuedInput({ sessionId: SID })
  assert.deepEqual(env.sent, [])
  assert.equal(env.tab._queuedInput, '下一条', '组字期间排队内容原样留着')
  assert.equal(env.tab._queuedInputMessageId, 77)
  assert.equal(env.compositionFlushWaiting.size, 1)

  env.isComposing.value = false
  env.onCompositionEnd()
  await settle()
  assert.deepEqual(env.sent, [{ text: '下一条', tabId: 'chat-1' }])
  assert.equal(env.tab._queuedInput, '')
  assert.equal(env.tab._queuedInputMessageId, null)
  assert.equal(env.compositionFlushWaiting.size, 0)
  // 组字结束事件再来一次也不会重发
  env.onCompositionEnd()
  await settle()
  assert.equal(env.sent.length, 1)
})

test('等待组字结束期间点了「停止」：排队已清空，组字结束后不再发', async () => {
  const env = createFlushEnv({ composing: true })
  env.tab._queuedInput = '下一条'
  await env.flushCodebuddyQueuedInput({ sessionId: SID })
  env.tab._queuedInput = '' // abortSession 里做的
  env.isComposing.value = false
  env.onCompositionEnd()
  await settle()
  assert.deepEqual(env.sent, [])
})

test('等待组字结束期间会话被删除：组字结束后找不到会话，不发也不抛错', async () => {
  const env = createFlushEnv({ composing: true })
  env.tab._queuedInput = '下一条'
  await env.flushCodebuddyQueuedInput({ sessionId: SID })
  env.project.chats.splice(0, 1) // requestDeleteChat
  env.isComposing.value = false
  await assert.doesNotReject(async () => env.onCompositionEnd())
  await settle()
  assert.deepEqual(env.sent, [])
})

test('几个会话同时在等：组字结束后各自发各自的', async () => {
  const other = mkTab('chat-2', 'codebuddy-session-y')
  const env = createFlushEnv({ composing: true, extraTabs: [other] })
  env.tab._queuedInput = '给甲'
  other._queuedInput = '给乙'
  await env.flushCodebuddyQueuedInput({ sessionId: SID })
  await env.flushCodebuddyQueuedInput({ sessionId: other.sessionId })
  assert.equal(env.compositionFlushWaiting.size, 2)

  env.isComposing.value = false
  env.onCompositionEnd()
  await settle()
  assert.deepEqual(env.sent.map(s => `${s.tabId}:${s.text}`).sort(), ['chat-1:给甲', 'chat-2:给乙'])
})

test('没在组字时 compositionend 什么都不做', async () => {
  const env = createFlushEnv()
  env.tab._queuedInput = '还没轮到发的'
  env.onCompositionEnd()
  await settle()
  assert.deepEqual(env.sent, [], '组字结束本身不触发发送')
  assert.equal(env.tab._queuedInput, '还没轮到发的')
})

// ---------------------------------------------------------------------------
// 停止按钮：主进程说这个 run 已经不在了
// ---------------------------------------------------------------------------

test('停止：主进程回 not_running（run 已经不在了）→ 直接回到空闲，不等永远不会来的 AGENT_DONE', async () => {
  // 场景：窗口重载后界面被对账成「运行中」，但 run 的 AGENT_DONE 发不到这个窗口。
  // 修复前：abortSession 不看返回值，标签页一直锁在收尾中，发送 / 删除都点不动
  const env = createAbortEnv({ abort: async () => ({ ok: false, reason: 'not_running' }) })
  await env.abort()
  assert.equal(isCodebuddyTurnLocked(env.tab), false, '会话可以继续发消息')
  assert.equal(env.tab.thinking, false)
  assert.equal(env.saves.length, 1)
})

test('停止：run 还在 / 已经在中止 / IPC 抛错 → 维持原状，锁留到 AGENT_DONE 释放', async () => {
  const cases = [
    ['ok', async () => ({ ok: true })],
    ['already_aborting', async () => ({ ok: false, reason: 'already_aborting' })],
    ['ipc broken', async () => { throw new Error('ipc broken') }],
    ['no preload bridge', undefined],
  ]
  for (const [label, abort] of cases) {
    const env = createAbortEnv({ abort })
    await env.abort()
    assert.equal(env.tab._awaitingDone, true, `${label}：仍锁着，直到 AGENT_DONE`)
    assert.equal(env.tab.thinking, false, `${label}：停止按钮已隐藏`)
    assert.equal(env.saves.length, 1, label)
  }
})

test('停止：排队中的消息一并清掉', async () => {
  const env = createAbortEnv()
  env.tab._queuedInput = 'x'
  env.tab._queuedInputMessageId = 9
  await env.abort()
  assert.equal(env.tab._queuedInput, '')
  assert.equal(env.tab._queuedInputMessageId, null)
})

// ---------------------------------------------------------------------------
// 接线核对（这几个函数里 remaining 的分支没有可独立执行的部分）
// ---------------------------------------------------------------------------

test('运行中发送带图片 / 文件的消息：不排队、不清输入框，提示等本轮结束再发', () => {
  const panel = readPanel()
  const send = slice(panel, 'async function sendMessage(textOverride = null, targetTab = null) {', FUNCTION_END)
  const locked = slice(send, 'if (isCodebuddyTurnLocked(tab)) {', '\n  }')
  const guardAt = locked.indexOf('if (composerAttachments.length) {')
  assert.ok(guardAt >= 0, '运行中的分支里先判断有没有附件')
  assert.ok(guardAt < locked.indexOf('tab._queuedInput = text'), '在排队之前判断')
  assert.ok(guardAt < locked.indexOf("inputText.value = ''"), '在清空输入框之前判断')
  const guard = slice(locked, 'if (composerAttachments.length) {', '\n    }')
  assert.match(guard, /ElMessage\.info\(\{ message: t\('agent\.codebuddyQueuedWithAttachments'\)/)
  assert.match(guard, /return/)
  // 修复前：只把文字排进队列、清空输入框，图片留在输入框——本轮结束发出去的是一条没有附件的消息
  assert.doesNotMatch(guard, /_queuedInput|inputText/)
})

test('接线：本轮结束走 flushCodebuddyQueuedInput；compositionend 触发补发；卸载时清掉节流落盘', () => {
  const panel = readPanel()
  const done = slice(panel, 'function onCodebuddyAgentDone(payload) {', FUNCTION_END)
  assert.match(done, /void flushCodebuddyQueuedInput\(payload\)/)
  // 修复前：取排队消息、清标记、nextTick 里发送这一整段直接写在 done 里
  assert.doesNotMatch(done, /_queuedInput = ''/)

  const composeEnd = slice(panel, 'function onCompositionEnd() {', FUNCTION_END)
  assert.match(composeEnd, /isComposing\.value = false\n {2}flushCompositionWaitingQueuedInput\(\)/)

  assert.match(panel, /dispose: disposeAgentStream \} = useCodebuddyAgentStream\(/)
  const unmount = slice(panel, 'onUnmounted(() => {', '\n})')
  assert.match(unmount, /disposeAgentStream\(\)/)
})

test('组字期间点状态栏快捷发送：输入框内容已被整段替换，不再被「组字中」挡回', () => {
  // 修复前：sendFromStatusBar 不动 isComposing，紧接着的 sendMessage 被第一行挡回，点了没反应
  const quick = slice(readPanel(), 'function sendFromStatusBar(text) {', FUNCTION_END)
  assert.match(quick, /isComposing\.value = false\n {2}sendMessage\(inputText\.value\)/)
})
