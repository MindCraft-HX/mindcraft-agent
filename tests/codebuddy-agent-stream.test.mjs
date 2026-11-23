import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

import { useCodebuddyAgentStream } from '../packages/agent/src/components/codeBuddy/composables/useCodebuddyAgentStream.js'

/**
 * CodeBuddy 渲染端流消费（useCodebuddyAgentStream）的行为测试。
 * 纯模块导入，不起 Vue 应用；覆盖上线前审查中涉及 composable 的条目。
 */

const SID = 'codebuddy-session-x'

function mkStream(tabOverrides = {}) {
  let n = 0
  const nextMsgId = () => ++n
  const tab = {
    id: 'chat-1', sessionId: SID, cwd: 'D:/w',
    messages: [], thinking: true, _awaitingDone: true, currentAssistantId: null,
    metrics: null, model: null, cliSessionId: '', filePath: '',
    ...tabOverrides,
  }
  const project = { id: 'p1', chats: [tab] }
  const saves = []
  const stream = useCodebuddyAgentStream({
    tabs: { value: [tab] }, projects: { value: [project] }, getActiveProjectId: () => 'p1',
    isPanelActive: { value: true }, onBackgroundTaskDone() {}, scrollBottom() {},
    saveHistory: (...args) => saves.push(args), nextMsgId,
    isWriteTool: () => false, isEditTool: () => false, isBashTool: () => false, isReadTool: () => false,
    inferToolFailureFromText: () => false,
    createToolMessage: (o) => ({ id: nextMsgId(), role: 'tool', status: o.status || 'done', ...o }),
    onNewMessage() {}, trimMessages() {},
  })
  const send = (msg) => stream.onAgentMessage({ sessionId: SID, msg: { _runId: 'r1', ...msg } })
  return { tab, stream, send, saves }
}

const initEvent = (sessionId) => ({ type: 'system', subtype: 'init', session_id: sessionId, model: 'm1' })

// ---------------------------------------------------------------------------
// C1：重启后续聊
// ---------------------------------------------------------------------------

test('C1: a new session learns its cliSessionId from system/init immediately (not at AGENT_DONE)', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { tab, send, saves } = mkStream()
  send(initEvent('cli-brand-new'))
  assert.equal(tab.cliSessionId, 'cli-brand-new', '首轮拿到 init 即写回，应用中途退出也能在重启后续聊')
  assert.equal(tab.messages.length, 0, 'init 不渲染')
  assert.equal(tab.thinking, true, 'init 不改运行态')
  assert.equal(saves.length, 0, '节流窗口内先不落盘')
  t.mock.timers.tick(3000)
  assert.equal(saves.length, 1, '绑定变化经节流保存落盘')
})

test('C1: an existing binding is never overwritten by system/init (resume ids are guaranteed by the main process)', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { tab, send, saves } = mkStream({ cliSessionId: 'cli-old' })
  send(initEvent('cli-old'))
  send(initEvent('cli-other'))
  assert.equal(tab.cliSessionId, 'cli-old')
  assert.equal(saves.length, 0, '绑定未变化不触发保存')
})

test('C1: resume-mismatch notice renders as its own system bubble without touching the run lock', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { tab, send } = mkStream({ thinking: true, _awaitingDone: true })
  send({ type: 'system', subtype: 'notice', message: { content: [{ type: 'text', text: 'CodeBuddy 没有按原会话续聊' }] } })
  assert.equal(tab.messages.length, 1)
  assert.equal(tab.messages[0].role, 'system')
  assert.match(tab.messages[0].text, /^⚠️ CodeBuddy 没有按原会话续聊$/)
  assert.equal(tab.thinking, true, '提示不是终态：锁保持到 AGENT_DONE')
  assert.equal(tab._awaitingDone, true)
  // 其后的回复另起气泡，不拼进上一条
  tab.currentAssistantId = 'stale'
  send({ type: 'system', subtype: 'notice', message: { content: [{ type: 'text', text: 'n2' }] } })
  assert.equal(tab.currentAssistantId, null)
  send({ type: 'assistant', message: { content: [{ type: 'text', text: 'answer' }] } })
  assert.equal(tab.messages.at(-1).role, 'assistant')
  assert.equal(tab.messages.at(-1).text, 'answer')
})

test('C1: AGENT_DONE without ids (failed before init / transcript not located) keeps the tab binding and releases the lock', () => {
  const { tab, stream } = mkStream({ cliSessionId: 'cli-old', filePath: 'D:/t/cli-old.jsonl' })
  stream.onAgentDone({ sessionId: SID, cliSessionId: '', filePath: '', reason: 'failed' })
  assert.equal(tab.cliSessionId, 'cli-old', '空值不得清掉已有绑定（否则下一轮会丢上下文新开会话）')
  assert.equal(tab.filePath, 'D:/t/cli-old.jsonl')
  assert.equal(tab.thinking, false)
  assert.equal(tab._awaitingDone, false, 'AGENT_DONE 是权威释放信号')
})

test('C1: AGENT_DONE with a relocated transcript path updates cliSessionId and filePath', () => {
  const { tab, stream } = mkStream()
  stream.onAgentDone({ sessionId: SID, cliSessionId: 'cli-new', filePath: 'D:/t/cli-new.jsonl', reason: 'completed' })
  assert.equal(tab.cliSessionId, 'cli-new')
  assert.equal(tab.filePath, 'D:/t/cli-new.jsonl')
  assert.equal(tab.thinking, false)
})

test('C1: renderer payload carries the tab binding; the stale "renderer never sends this field" comments are gone', () => {
  const panel = fs.readFileSync(
    new URL('../packages/agent/src/components/codeBuddy/index.vue', import.meta.url),
    'utf8',
  )
  const payloadStart = panel.indexOf('const rawPayload = {')
  const payloadEnd = panel.indexOf('}', payloadStart)
  const payload = panel.slice(payloadStart, payloadEnd)
  assert.ok(payloadStart >= 0 && payloadEnd > payloadStart)
  assert.match(payload, /cliSessionId: tab\.cliSessionId \|\| ''/)

  const main = fs.readFileSync(
    new URL('../packages/agent/electron/codebuddyAgent.js', import.meta.url),
    'utf8',
  )
  assert.doesNotMatch(main, /渲染端 UI 不发该字段/)
  assert.doesNotMatch(panel, /下一条消息自然开新 CLI 线程/)
})
