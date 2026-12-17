'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const { getClaudeResultError } = require('../packages/agent/electron/claude/resultStatus')

test('Claude result：success 与旧版无 subtype 成功结果不误报', () => {
  assert.equal(getClaudeResultError({ type: 'result', subtype: 'success', is_error: false }), null)
  assert.equal(getClaudeResultError({ type: 'result', is_error: false }), null)
  assert.equal(getClaudeResultError({ type: 'assistant', subtype: 'error_during_execution' }), null)
})

test('Claude result：error_max_turns 保留分类与轮数', () => {
  assert.deepEqual(getClaudeResultError({
    type: 'result', subtype: 'error_max_turns', is_error: true, num_turns: 200,
    errors: ['Reached maximum number of turns'],
  }), {
    kind: 'max-turns', subtype: 'error_max_turns', numTurns: 200,
    errors: ['Reached maximum number of turns'],
  })
})

test('Claude result：执行、预算和结构化输出错误都不能视为成功', () => {
  for (const [subtype, kind] of [
    ['error_during_execution', 'execution'],
    ['error_max_budget_usd', 'max-budget'],
    ['error_max_structured_output_retries', 'structured-output-retries'],
    ['error_future_sdk_boundary', 'execution'],
  ]) {
    const result = getClaudeResultError({ type: 'result', subtype, is_error: true, errors: ['failed'] })
    assert.equal(result.kind, kind)
    assert.equal(result.subtype, subtype)
  }
  assert.equal(getClaudeResultError({ type: 'result', subtype: 'success', is_error: true }).kind, 'execution')
})

test('Claude result 接线：错误 done=failed 并携带可见原因，成功提醒不变', () => {
  const root = path.resolve(__dirname, '..')
  const main = fs.readFileSync(path.join(root, 'packages/agent/electron/claudeAgent.js'), 'utf8')
  assert.doesNotMatch(main, /maxTurns:\s*200\b/, '不得恢复应用层硬编码的 200 轮限制')
  assert.match(main, /logRunLifecycleEvent\('claude:result-error'/)
  assert.match(main, /reason: resultErrorInfo \? 'failed' : 'completed'/)
  assert.match(main, /errorInfo: resultErrorInfo/)
  assert.match(main, /let endReason = resultErrorInfo \? 'failed'/)
  assert.match(main, /TerminalKind\[String\(finalPayload\.reason/)
  assert.doesNotMatch(main, /claude:result-error'[\s\S]{0,300}errors:\s*resultError\.errors\b/, '日志不得落 SDK 错误原文')

  const renderer = fs.readFileSync(path.join(root, 'packages/agent/src/components/claudeCode/composables/useClaudeAgentStream.js'), 'utf8')
  assert.match(renderer, /reason = 'completed', errorInfo = null/)
  assert.match(renderer, /notifyUnexpectedRunEnd\(tab, reason, errorInfo\)/)
  assert.match(renderer, /errorInfo\?\.message/)
})
