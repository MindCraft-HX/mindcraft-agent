import test from 'node:test'
import assert from 'node:assert/strict'
import { ref } from 'vue'

// 断流可见化：意外结束（interrupted/failed）必须有渲染端痕迹。
// window stub 需要 dispatchEvent 捕获 toast（CustomEvent 是 node 22 全局）。
const toastEvents = []
globalThis.window = {
  electronAPI: { flashTaskbar: () => {} },
  dispatchEvent: (e) => { toastEvents.push(e?.detail || {}) },
  addEventListener: () => {},
}

const { useClaudeAgentStream } = await import('../packages/agent/src/components/claudeCode/composables/useClaudeAgentStream.js')

function createHarness() {
  let msgId = 0
  const tab = {
    id: 'chat-1',
    sessionId: 'sess-1',
    cwd: 'D:/repo',
    messages: [],
    thinking: false,
    currentAssistantId: null,
    taskState: undefined,
  }
  const tabs = ref([tab])
  const projects = ref([{ id: 'proj-1', chats: [tab] }])
  const nextMsgId = () => `msg-${++msgId}`

  const stream = useClaudeAgentStream({
    tabs,
    projects,
    getActiveProjectId: () => 'proj-1',
    isPanelActive: ref(true),
    scrollBottom: () => {},
    saveHistory: () => {},
    nextMsgId,
    isWriteTool: () => false,
    isEditTool: () => false,
    isBashTool: () => false,
    isReadTool: () => false,
    inferToolFailureFromText: () => false,
    createToolMessage: (opts) => ({ id: nextMsgId(), role: 'tool', ...opts }),
    onCompactBoundary: () => {},
    onNewMessage: () => {},
    trimMessages: () => {},
  })
  return { tab, stream }
}

test('onAgentDone reason=interrupted pushes visible notice message + toast', () => {
  toastEvents.length = 0
  const { tab, stream } = createHarness()

  stream.onAgentDone({ sessionId: 'sess-1', reason: 'interrupted' })

  const notice = tab.messages.find(m => m._interruptedNotice)
  assert.ok(notice, 'notice message pushed')
  assert.equal(notice.role, 'assistant')
  assert.ok(notice.text.includes('意外中断'), `text should explain interruption: ${notice.text}`)
  assert.ok(notice.text.includes('恢复'), 'text should tell the user how to recover')

  assert.equal(toastEvents.length, 1, 'exactly one toast dispatched')
  assert.equal(toastEvents[0].type, 'warning')
  assert.ok(toastEvents[0].message.includes('意外中断'))

  assert.equal(tab._hasDanglingToolRecovery, true)
  assert.equal(tab._sessionIntegrity?.hasDanglingToolUse, true)
})

test('onAgentDone reason=failed pushes failure notice + toast', () => {
  toastEvents.length = 0
  const { tab, stream } = createHarness()

  stream.onAgentDone({ sessionId: 'sess-1', reason: 'failed' })

  const notice = tab.messages.find(m => m._interruptedNotice)
  assert.ok(notice, 'notice message pushed')
  assert.ok(notice.text.includes('执行失败'), `text should mention failure: ${notice.text}`)
  assert.equal(toastEvents.length, 1)
})

test('onAgentDone reason=failed 使用 SDK result 的具体错误并提示保留上下文', () => {
  toastEvents.length = 0
  const { tab, stream } = createHarness()

  stream.onAgentDone({
    sessionId: 'sess-1', reason: 'failed',
    errorInfo: { kind: 'max-turns', subtype: 'error_max_turns', numTurns: 200, message: '达到单轮执行上限（200 轮），上下文将自动延续。' },
  })

  const notice = tab.messages.find(m => m._interruptedNotice)
  assert.ok(notice)
  assert.ok(notice.text.includes('达到单轮执行上限（200 轮）'))
  assert.ok(notice.text.includes('上下文将自动延续'))
  assert.equal(toastEvents.length, 1)
  assert.ok(toastEvents[0].message.includes('达到单轮执行上限'))
})

test('onAgentDone reason=aborted (user-initiated) stays silent — no notice, no toast', () => {
  toastEvents.length = 0
  const { tab, stream } = createHarness()

  stream.onAgentDone({ sessionId: 'sess-1', reason: 'aborted' })

  assert.equal(tab.messages.find(m => m._interruptedNotice), undefined, 'no notice for user abort')
  assert.equal(toastEvents.length, 0, 'no toast for user abort')
  // 中止仍走工具中断标记（既有行为保持）
  assert.equal(tab._hasDanglingToolRecovery, true)
})

test('onAgentDone reason=completed stays fully silent', () => {
  toastEvents.length = 0
  const { tab, stream } = createHarness()

  stream.onAgentDone({ sessionId: 'sess-1', reason: 'completed' })

  assert.equal(tab.messages.find(m => m._interruptedNotice), undefined)
  assert.equal(toastEvents.length, 0)
  assert.equal(tab._hasDanglingToolRecovery, undefined)
})

test('onAgentDone for unknown session is a no-op', () => {
  toastEvents.length = 0
  const { stream } = createHarness()
  stream.onAgentDone({ sessionId: 'nope', reason: 'interrupted' })
  assert.equal(toastEvents.length, 0)
})
