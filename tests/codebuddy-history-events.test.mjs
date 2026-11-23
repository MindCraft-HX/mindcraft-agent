import test from 'node:test'
import assert from 'node:assert/strict'

import { codebuddyEventsToMessages } from '../packages/agent/src/components/codeBuddy/utils/codebuddyHistoryEvents.mjs'

function makeMsgId() {
  let n = 0
  return () => ++n
}

test('user and assistant text blocks map to plain messages', () => {
  const msgs = codebuddyEventsToMessages([
    { type: 'user', message: { content: [{ type: 'text', text: '帮我看看 ' }, { type: 'text', text: '构建错误' }] } },
    { type: 'assistant', message: { content: [{ type: 'text', text: '这是 TypeScript 报错' }] } },
  ], { nextMsgId: makeMsgId() })

  assert.equal(msgs.length, 2)
  assert.equal(msgs[0].role, 'user')
  assert.equal(msgs[0].text, '帮我看看 构建错误')
  assert.equal(msgs[0].content[0].text, '帮我看看 构建错误')
  assert.equal(msgs[1].role, 'assistant')
  assert.equal(msgs[1].text, '这是 TypeScript 报错')
  assert.equal(msgs[1]._textSource, 'assistant')
})

test('blank user events are skipped', () => {
  const msgs = codebuddyEventsToMessages([
    { type: 'user', message: { content: [{ type: 'text', text: '   ' }] } },
    { type: 'user', message: { content: [] } },
  ], { nextMsgId: makeMsgId() })

  assert.equal(msgs.length, 0)
})

test('command_execution started → completed merges by call_id into one shell card', () => {
  const msgs = codebuddyEventsToMessages([
    {
      type: 'item.started',
      item: { type: 'command_execution', call_id: 'cmd-1', command: 'npm test', status: 'in_progress' },
    },
    {
      type: 'item.completed',
      item: { type: 'command_execution', call_id: 'cmd-1', command: 'npm test', status: 'completed', exit_code: 0, aggregated_output: 'all green' },
    },
  ], { nextMsgId: makeMsgId(), cwd: 'D:/work/demo' })

  assert.equal(msgs.length, 1)
  const shell = msgs[0]
  assert.equal(shell.role, 'tool')
  assert.equal(shell.toolName, 'shell')
  assert.equal(shell.toolUseId, 'cmd-1')
  assert.equal(shell.bashCmd, 'npm test')
  assert.equal(shell.bashCwd, 'D:/work/demo')
  assert.equal(shell.bashOutput, 'all green')
  assert.equal(shell.bashExitCode, 0)
  assert.equal(shell.status, 'done')
})

test('command_execution without a prior started event still renders, failed exit marks error', () => {
  const msgs = codebuddyEventsToMessages([
    {
      type: 'item.completed',
      item: { type: 'command_execution', call_id: 'cmd-2', command: 'false', status: 'failed', exit_code: 1, aggregated_output: 'boom' },
    },
  ], { nextMsgId: makeMsgId() })

  assert.equal(msgs.length, 1)
  assert.equal(msgs[0].status, 'error')
  assert.equal(msgs[0].bashExitCode, 1)
  assert.equal(msgs[0].bashOutput, 'boom')
})

test('reasoning items render as done thinking cards', () => {
  const msgs = codebuddyEventsToMessages([
    { type: 'item.started', item: { type: 'reasoning', id: 'r-1', text: '先找入口文件' } },
    { type: 'item.completed', item: { type: 'reasoning', id: 'r-1', text: '先找入口文件，再读配置' } },
  ], { nextMsgId: makeMsgId() })

  // started 与 completed 各渲染一张卡（reasoning 无 pending 合并——与实时流增量卡一致）
  assert.equal(msgs.length, 2)
  assert.equal(msgs[0].toolName, 'thinking')
  assert.equal(msgs[0].status, 'done')
  assert.equal(msgs[0].text, '先找入口文件')
  assert.equal(msgs[1].text, '先找入口文件，再读配置')
})

test('function_call renders a generic tool card and failed status marks error', () => {
  const msgs = codebuddyEventsToMessages([
    {
      type: 'item.started',
      item: {
        type: 'function_call',
        call_id: 'fn-1',
        name: 'write_file',
        arguments: JSON.stringify({ path: 'D:/work/demo/a.js', content: 'console.log(1)' }),
        status: 'in_progress',
      },
    },
    {
      type: 'item.completed',
      item: { type: 'function_call', call_id: 'fn-1', name: 'write_file', status: 'completed', aggregated_output: 'written' },
    },
  ], { nextMsgId: makeMsgId() })

  assert.equal(msgs.length, 1)
  const tool = msgs[0]
  assert.equal(tool.role, 'tool')
  assert.equal(tool.toolName, 'write_file')
  assert.equal(tool.toolUseId, 'fn-1')
  assert.equal(tool.filePath, 'D:/work/demo/a.js')
  assert.equal(tool.newContent, 'console.log(1)')
  assert.equal(tool.toolResultContent, 'written')
  assert.equal(tool.status, 'done')
})

test('function_call with malformed arguments JSON degrades to empty args', () => {
  const msgs = codebuddyEventsToMessages([
    {
      type: 'item.completed',
      item: { type: 'function_call', call_id: 'fn-2', name: 'read_file', arguments: 'not-json{', status: 'completed' },
    },
  ], { nextMsgId: makeMsgId() })

  assert.equal(msgs.length, 1)
  assert.equal(msgs[0].toolName, 'read_file')
  assert.equal(msgs[0].status, 'done')
})

test('error items render as error cards', () => {
  const msgs = codebuddyEventsToMessages([
    { type: 'item.completed', item: { type: 'error', text: 'quota exceeded' } },
  ], { nextMsgId: makeMsgId() })

  assert.equal(msgs.length, 1)
  assert.equal(msgs[0].toolName, 'error')
  assert.equal(msgs[0].status, 'error')
  assert.equal(msgs[0].text, 'quota exceeded')
})

test('unknown item types fall back to a generic tool card', () => {
  const msgs = codebuddyEventsToMessages([
    { type: 'item.started', item: { type: 'mcp_call', id: 'mcp-1', name: 'jira_lookup' } },
    { type: 'item.completed', item: { type: 'mcp_call', id: 'mcp-1', name: 'jira_lookup' } },
  ], { nextMsgId: makeMsgId() })

  assert.equal(msgs.length, 1)
  const fallback = msgs[0]
  assert.equal(fallback.role, 'tool')
  assert.equal(fallback.toolName, 'jira_lookup')
  assert.equal(fallback.rawType, 'mcp_call')
  assert.equal(fallback.status, 'done')
})

test('non-array input yields empty message list', () => {
  assert.deepEqual(codebuddyEventsToMessages(null, { nextMsgId: makeMsgId() }), [])
  assert.deepEqual(codebuddyEventsToMessages(undefined, { nextMsgId: makeMsgId() }), [])
})

console.log('codebuddy history events test passed')
