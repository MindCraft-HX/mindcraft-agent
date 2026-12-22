import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { createPanel } from './baseline/metrics/statusBarHarness.mjs'

/**
 * 页脚的四个挂载处（阶段 3，K.3.2；附录 K.3.2 表的第二行）：四个挂载处都改调公共件的终值来源判定，
 * 不再各自手写六个字段。回放台（tests/baseline/metrics/statusBarHarness.mjs）切的就是这些原文，改锚点要跟着改。
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8').replace(/\r\n/g, '\n')

const MOUNTS = [
  'packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue',
  'packages/agent/src/components/codeX/composables/useCodexAgentStream.js',
  'packages/agent/src/components/claudeCode/composables/useClaudeAgentStream.js',
]

test('四个挂载处都经 adapter 取终值（六字段的取法只在公共件一处）', () => {
  const shell = read(MOUNTS[0])
  assert.ok(shell.includes('const turnTokens = profile.metrics.adapter.pickTurnTokens(payload)'))
  assert.ok(shell.includes('const footerRank = profile.metrics.adapter.finalRank(data)'))
  assert.ok(shell.includes("replace: footerRank === 'final-override'"))
  assert.ok(shell.includes("merge: footerRank === 'final-merge'"))
  // 共用壳的页脚在终值 push 到达时就挂（那时会话还在运行，不能等 tab.thinking 变 false）。
  assert.equal(/if \(!tab\.thinking\) \{\s*syncFooterTurnTokens/.test(shell), false)

  // CodeX 面板已切到共用壳：终值取法由 profile.metrics.adapter 声明，查询结果也喂回壳的 onMetricsUpdate。
  const codexProfile = read('packages/agent/src/components/codeX/panelProfile.mjs')
  assert.match(codexProfile, /metrics:\s*\{\s*\n\s*adapter:\s*codexMetricsAdapter/)
  const codexRuntime = read('packages/agent/src/components/codeX/utils/codexPanelRuntime.mjs')
  assert.ok(codexRuntime.includes('codexAgentQueryMetrics'))
  assert.ok(codexRuntime.includes('codexRuntime.metricsCallback?.({'))

  const codexStream = read(MOUNTS[1])
  assert.ok(codexStream.includes('const turnTokens = codexMetricsAdapter.pickTurnTokens(perTurnTokens)'))

  const claudeStream = read(MOUNTS[2])
  assert.ok(claudeStream.includes('const turnTokens = claudeMetricsAdapter.pickTurnTokens(msg._turnTokens)'))

  // 反过来：各挂载处不再各自手写六个字段名（六字段的取法只有公共件一处）。
  for (const relative of MOUNTS) {
    const source = read(relative)
    const fieldWrites = source.match(/inputTokens:\s*[A-Za-z_$][\w$]*\.inputTokens/g) || []
    assert.deepEqual(fieldWrites, [], `${relative} 还在手写页脚字段的映射：${fieldWrites.join(', ')}`)
    // 页脚的六字段名不在这里另列清单：没有 `costUsd: metrics.costUsd || 0` 这类写法。
    assert.equal(/costUsd:\s*[A-Za-z_$][\w$]*\.costUsd \|\| 0/.test(source), false, relative)
  }
})

test('共用壳的终值不新建空的助手消息：助手消息还没出现时跳过，之后（prompt_result）挂到已有的助手消息上', () => {
  // 回放台切的 onMetricsUpdate / syncFooterTurnTokens 是 CliAgentPanelShell.vue 里的原文。
  const panel = createPanel('antigravity')
  const tab = panel.tab
  tab.messages = [{ id: 'u1', role: 'user', text: '' }]
  panel.bind('agy-session')
  panel.turnStart()
  const usageFinal = { sessionId: 'agy-session', model: 'gemini-4-carbon', source: 'usage_update', scope: 'turn-final', inputTokens: 11687, outputTokens: 450, cacheReadTokens: 0, cacheCreationTokens: 0 }
  panel.push(usageFinal)
  // 还没有助手消息：不挂、也不新建只有页脚的空消息（Antigravity 实测第 1 轮的空气泡就是这个）。
  assert.equal(tab.messages.length, 1)
  assert.equal(tab.messages[0]._turnTokens, undefined)
  // 流的文本到达（助手消息由 createAgentStreamComposable.ensureAssistantMessage 建出来），之后 prompt_result 到达：
  tab.messages.push({ id: 'a1', role: 'assistant', text: 'answer', _textSource: 'assistant' })
  const promptResult = { sessionId: 'agy-session', model: 'gemini-4-carbon', source: 'prompt_result', scope: 'turn-final', inputTokens: 14482, outputTokens: 1263, cacheReadTokens: 9471, cacheCreationTokens: 0 }
  panel.push(promptResult)
  assert.equal(tab.messages.length, 2)
  assert.deepEqual(tab.messages[1]._turnTokens, {
    inputTokens: 14482, outputTokens: 1263, cacheReadTokens: 9471, cacheCreationTokens: 0, durationMs: 0, costUsd: 0, completedAt: 0,
  })
  panel.done()
  assert.equal(tab.messages.length, 2)
})

test('WorkBuddy 的 turn-final 挂在已有的最后一条助手消息上（会话还在运行时）', () => {
  const panel = createPanel('workbuddy')
  const tab = panel.tab
  tab.messages = [{ id: 'u1', role: 'user', text: '' }, { id: 'a1', role: 'assistant', text: 'reply' }]
  panel.bind('wb-session')
  panel.turnStart()
  assert.equal(tab.thinking, true)
  panel.push({ sessionId: 'wb-session', model: 'deepseek-flash', source: 'usage_update', scope: 'turn-live', inputTokens: 10, outputTokens: 2, cacheReadTokens: 3, cacheCreationTokens: 0 })
  assert.equal(tab.messages[1]._turnTokens, undefined, 'turn-live 不挂页脚')
  panel.push({ sessionId: 'wb-session', model: 'deepseek-flash', source: 'usage_update', scope: 'turn-final', inputTokens: 20, outputTokens: 4, cacheReadTokens: 6, cacheCreationTokens: 0 })
  // 终值 push 先于 turn.completed 到达，tab.thinking 还是 true——页脚已经挂上。
  assert.equal(tab.thinking, true)
  assert.deepEqual(tab.messages[1]._turnTokens, {
    inputTokens: 20, outputTokens: 4, cacheReadTokens: 6, cacheCreationTokens: 0, durationMs: 0, costUsd: 0, completedAt: 0,
  })
  // 重复的终值不覆盖已经挂上的页脚。
  panel.push({ sessionId: 'wb-session', model: 'deepseek-flash', source: 'usage_update', scope: 'turn-final', inputTokens: 99, outputTokens: 99, cacheReadTokens: 99, cacheCreationTokens: 0 })
  assert.equal(tab.messages[1]._turnTokens.inputTokens, 20)
  panel.done()
  assert.equal(tab.messages.length, 2)
})
