import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

import { useCodebuddyAgentStream } from '../packages/agent/src/components/codeBuddy/composables/useCodebuddyAgentStream.js'

/**
 * CodeBuddy 渲染端流消费（useCodebuddyAgentStream）的行为测试。
 * 纯模块导入，不起 Vue 应用；覆盖上线前审查中涉及 composable 的条目。
 */

const SID = 'codebuddy-session-x'

function mkStream(tabOverrides = {}, streamOverrides = {}) {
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
    ...streamOverrides,
  })
  const send = (msg) => stream.onAgentMessage({ sessionId: tab.sessionId, msg: { _runId: 'r1', ...msg } })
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
  send({ type: 'system', subtype: 'notice', message: { content: [{ type: 'text', text: 'WorkBuddy 没有按原会话续聊' }] } })
  assert.equal(tab.messages.length, 1)
  assert.equal(tab.messages[0].role, 'system')
  assert.match(tab.messages[0].text, /^⚠️ WorkBuddy 没有按原会话续聊$/)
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

// ---------------------------------------------------------------------------
// 独立验收 R6：CLI 没按原会话续聊（回了另一个 id）时，旧会话的路径作废
// ---------------------------------------------------------------------------

test('R6: AGENT_DONE with a different cliSessionId but no filePath drops the stale path of the previous CLI session', () => {
  // 续聊时 CLI 另起了一个会话；本轮结束又没定位到新 transcript（载荷里没有 filePath）。
  // 修复前：cliSessionId 换成了新的，filePath 还是旧会话的文件——之后删除会话、
  // 读取历史作用的都是旧会话的记录，新会话的记录删不掉，下次扫描又回来
  const { tab, stream } = mkStream({ cliSessionId: 'cli-old', filePath: 'D:/t/cli-old.jsonl' })
  stream.onAgentDone({ sessionId: SID, cliSessionId: 'cli-new', reason: 'completed' })
  assert.equal(tab.cliSessionId, 'cli-new')
  assert.equal(tab.filePath, '', '旧路径跟着旧 id 一起作废（之后由主进程按 id 找）')
  assert.equal(tab.thinking, false)
})

test('R6 control: the same cliSessionId without a filePath keeps the known path (the transcript was merely not re-located)', () => {
  const { tab, stream } = mkStream({ cliSessionId: 'cli-1', filePath: 'D:/t/cli-1.jsonl' })
  stream.onAgentDone({ sessionId: SID, cliSessionId: 'cli-1', reason: 'failed' })
  assert.equal(tab.cliSessionId, 'cli-1')
  assert.equal(tab.filePath, 'D:/t/cli-1.jsonl', '会话没换：已知路径不能丢')
})

test('C1: renderer payload carries the tab binding; the stale "renderer never sends this field" comments are gone', () => {
  const panel = fs.readFileSync(
    new URL('../packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue', import.meta.url),
    'utf8',
  )
  const payloadStart = panel.indexOf('const rawPayload = {')
  const payloadEnd = panel.indexOf('const payload = safeIpcPayload', payloadStart)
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

// ---------------------------------------------------------------------------
// C4：实时工具卡完成即变空白
// ---------------------------------------------------------------------------

test('C4: function_call completed without arguments keeps the preview parsed at item.started', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { tab, send } = mkStream({}, {
    isWriteTool: (name) => String(name || '').toLowerCase() === 'write',
  })
  const started = {
    type: 'item.started',
    item: {
      type: 'function_call', call_id: 'call_1', id: 'call_1', name: 'Write',
      arguments: JSON.stringify({ file_path: 'D:/w/a.js', content: 'hello world' }), aggregated_output: '',
    },
  }
  // streamTransform.handleToolResult 的真实形态：arguments 为空串，只带结果与状态
  const completed = {
    type: 'item.completed',
    item: {
      type: 'function_call', call_id: 'call_1', id: 'call_1', name: 'Write',
      arguments: '', aggregated_output: 'File written successfully', status: 'completed',
    },
  }
  send(started)
  const card = tab.messages.find(m => m.role === 'tool')
  assert.equal(card.status, 'running')
  assert.equal(card.filePath, 'D:/w/a.js')
  assert.equal(card.newContent, 'hello world')
  assert.equal(card.diffLines.length, 0, '前置：started 阶段 diff 输入尚未展开')

  send(completed)
  assert.equal(tab.messages.filter(m => m.role === 'tool').length, 1, '同一张卡，不新建')
  assert.equal(card.status, 'done')
  assert.equal(card.filePath, 'D:/w/a.js', '完成时不得被空 arguments 清空')
  assert.equal(card.newContent, 'hello world')
  assert.equal(card._diffInput?.newStr, 'hello world', 'diff 输入保留')
  assert.equal(card.text, JSON.stringify({ file_path: 'D:/w/a.js', content: 'hello world' }, null, 2), 'text 保留 started 时的参数')

  // 带 arguments 的更新事件仍然重建预览（参数流式补全的场景）
  send({ type: 'item.updated', item: { ...started.item, arguments: JSON.stringify({ file_path: 'D:/w/b.js', content: 'v2' }) } })
  assert.equal(card.filePath, 'D:/w/b.js')
  assert.equal(card.newContent, 'v2')

  // 没有 started、直接到的 completed（丢事件兜底）：仍建卡，状态落 done
  send({ type: 'item.completed', item: { ...completed.item, call_id: 'call_2', id: 'call_2' } })
  assert.equal(tab.messages.filter(m => m.role === 'tool').length, 2)
  assert.equal(tab.messages.at(-1).status, 'done')
})

test('D12: a shell command that exits non-zero is marked as an error in the live view (same rule as history mapping)', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { tab, send } = mkStream({}, { isBashTool: (name) => name === 'shell' })
  const started = {
    type: 'item.started',
    item: { type: 'command_execution', call_id: '1', id: '1', command: 'npm test', aggregated_output: '' },
  }
  // streamTransform.handleToolResult 的真实形态：不带 status，只带 exit_code
  const completed = (callId, exitCode, output) => ({
    type: 'item.completed',
    item: { type: 'command_execution', call_id: callId, id: callId, command: '', aggregated_output: output, exit_code: exitCode },
  })

  send(started)
  assert.equal(tab.messages.at(-1).status, 'running')
  send(completed('1', 1, 'npm ERR! Test failed.  See above for more details.'))
  const failed = tab.messages[tab.messages.length - 1]
  assert.equal(failed.toolUseId, 'r1:1', '前置：卡片 id 带 runId 前缀')
  assert.equal(failed.status, 'error')
  assert.equal(failed.toolError, 'npm ERR! Test failed.  See above for more details.')
  assert.equal(failed.bashOutput, 'npm ERR! Test failed.  See above for more details.', '结果按作用域 id 回填到本卡')
  assert.equal(failed.expanded, true)

  // 退出码 0：正常完成，不因输出里出现 error 字样而标红
  send({ type: 'item.started', item: { type: 'command_execution', call_id: '2', id: '2', command: 'grep -c error a.js', aggregated_output: '' } })
  send(completed('2', 0, '0'))
  assert.equal(tab.messages.at(-1).status, 'done')
  assert.equal(tab.messages.at(-1).toolError, '')

  // 下一轮 runId 不同、call_id 复用：新卡不被上一轮的卡顶掉
  send({ type: 'item.started', _runId: 'r2', item: { type: 'command_execution', call_id: '1', id: '1', command: 'ls', aggregated_output: '' } })
  assert.equal(tab.messages.filter(m => m.role === 'tool').length, 3)
  assert.equal(tab.messages.at(-1).toolUseId, 'r2:1')
})

// ---------------------------------------------------------------------------
// E7：设置里改默认模型，已有会话跟着走。
// 输入框里选过型号的会话例外：它保留自己选的型号，只要当前配置仍提供（规则与用例见
// cli-agent-runtime-selectors.test.mjs）；这里只钉“批量对齐照常对每个空闲会话做”。
// ---------------------------------------------------------------------------

test('E7: a default-model change applies to every idle chat, not only to the active one / only when empty', () => {
  const panel = fs.readFileSync(
    new URL('../packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue', import.meta.url),
    'utf8',
  )
  const start = panel.indexOf('async function handleProviderActivated()')
  const end = panel.indexOf('\nfunction onMindCraftProviderActivated', start)
  assert.ok(start >= 0 && end > start)
  const body = panel.slice(start, end)
  // 遍历所有项目的所有会话（与 codeX 的 handleProviderActivated 同形）
  assert.match(body, /for \(const project of projects\.value\)/)
  assert.match(body, /for \(const chat of project\?\.chats \|\| \[\]\)/)
  // 共享 helper 对每个空闲会话直接应用新默认值；具体字段语义由行为测试覆盖。
  assert.match(body, /applyCliAgentDefaultSelections\(chat, \{[\s\S]*?model: nextModel/)
  assert.match(body, /clearModelWhenEmpty: true/)
  assert.doesNotMatch(body, /tab\.model = tab\.model \|\|/)

  // 发送前与当前默认模型对齐（错过批量更新的运行中会话在这里补上）
  const sendStart = panel.indexOf('async function sendMessage(')
  const sendEnd = panel.indexOf('const rawPayload = {', sendStart)
  assert.ok(sendStart >= 0 && sendEnd > sendStart)
  const beforeSend = panel.slice(sendStart, sendEnd)
  assert.match(beforeSend, /applyCliAgentDefaultSelections\(tab, providerDefaults\.value/)
  assert.ok(beforeSend.indexOf('if (runtime.isTurnLocked(tab))') < beforeSend.indexOf('applyCliAgentDefaultSelections(tab, providerDefaults.value'), '运行中先排队，实际发送前才对齐默认值')
  assert.doesNotMatch(beforeSend, /if \(!tab\.model\) tab\.model = defaultModel\.value \|\| null/)
})

// ---------------------------------------------------------------------------
// D11：system/error 没带可读文本时的兜底文案跟随界面语言
// ---------------------------------------------------------------------------

test('D11: an error event without text uses the localized fallback supplied by the panel', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const mk = (errorText) => mkStream({}, { errorText })
  const errorEvent = { type: 'system', subtype: 'error', message: { content: [] } }

  // 面板传了兜底文案：用面板的（跟随界面语言）
  let env = mk(() => 'Something went wrong')
  env.send(errorEvent)
  assert.equal(env.tab.messages.at(-1).text, '⚠️ Something went wrong')
  // 面板没传 / 返回空：中性英文兜底，不再写死中文
  env = mk(undefined)
  env.send(errorEvent)
  assert.equal(env.tab.messages.at(-1).text, '⚠️ Error')
  env = mk(() => '')
  env.send(errorEvent)
  assert.equal(env.tab.messages.at(-1).text, '⚠️ Error')
  // 主进程带了可读文本：原样显示，兜底不参与
  env = mk(() => 'fallback')
  env.send({ type: 'system', subtype: 'error', message: { content: [{ type: 'text', text: 'CLI exited with code 1' }] } })
  assert.equal(env.tab.messages.at(-1).text, '⚠️ CLI exited with code 1')
})

// ---------------------------------------------------------------------------
// 收尾：卸载时清掉还没到点的节流落盘；turn 结束时未完成的工具卡一律收尾
// ---------------------------------------------------------------------------

test('dispose(): a throttled save that has not fired yet is dropped on unmount', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const text = { type: 'assistant', message: { content: [{ type: 'text', text: 'hi' }] } }
  // 对照：不 dispose 时 3s 后照常落盘
  const control = mkStream()
  control.send(text)
  assert.equal(control.saves.length, 0, '节流窗口内先不落盘')
  t.mock.timers.tick(3000)
  assert.equal(control.saves.length, 1)

  // 修复前：historyTimer 卸载时不清，面板都没了还会再存一次
  const { stream, send, saves } = mkStream()
  send(text)
  assert.equal(saves.length, 0)
  stream.dispose()
  t.mock.timers.tick(6000)
  assert.equal(saves.length, 0, '面板卸载后不再落盘')
})

test('turn.completed closes tool cards that never received item.completed, whether the turn failed or not (same as codex)', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const success of [undefined, true, false]) {
    const { tab, send } = mkStream()
    send({ type: 'item.started', item: { type: 'command_execution', call_id: '1', id: '1', command: 'npm test', aggregated_output: '' } })
    send({ type: 'item.started', item: { type: 'reasoning', call_id: '2', id: '2', text: 'thinking…' } })
    const statuses = () => tab.messages.filter(m => m.role === 'tool').map(m => m.status)
    assert.deepEqual(statuses(), ['running', 'running'], '前置：两张卡都还在进行中')
    send({ type: 'turn.completed', success })
    // 失败 / 中止不代表这些工具本身失败：只收尾，不标红（各自的状态由自己的 item.completed 表达）
    assert.deepEqual(statuses(), ['done', 'done'], `success=${success}`)
  }
})

test('编排物化会话的占位 cliSessionId（等于 session-orch chatKey）会被 system/init 换成真实 CLI id', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { tab, send, saves } = mkStream({
    sessionId: 'session-orch-cbb-abc',
    cliSessionId: 'session-orch-cbb-abc',
  })
  send(initEvent('cli-real-cb'))
  assert.equal(tab.cliSessionId, 'cli-real-cb', '占位 chatKey 不能阻止首轮学习真实 CLI id')
  t.mock.timers.tick(3000)
  assert.equal(saves.length, 1)
})
