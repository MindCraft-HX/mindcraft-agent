import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 页脚的四个挂载处（阶段 3，K.3.2；附录 K.3.2 表的第二行）：四个挂载处都改调公共件的终值来源判定，
 * 不再各自手写六个字段。回放台（tests/baseline/metrics/statusBarHarness.mjs）切的就是这些原文，改锚点要跟着改。
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8').replace(/\r\n/g, '\n')

const MOUNTS = [
  'packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue',
  'packages/agent/src/components/codeX/index.vue',
  'packages/agent/src/components/codeX/composables/useCodexAgentStream.js',
  'packages/agent/src/components/claudeCode/composables/useClaudeAgentStream.js',
]

test('四个挂载处都经 adapter 取终值（六字段的取法只在公共件一处）', () => {
  const shell = read(MOUNTS[0])
  assert.ok(shell.includes('const turnTokens = profile.metrics.adapter.pickTurnTokens(payload)'))
  assert.ok(shell.includes('const footerRank = profile.metrics.adapter.finalRank(data)'))
  assert.ok(shell.includes("syncFooterTurnTokens(tab, data, { replace: footerRank === 'final-override' })"))
  // 共用壳的页脚在终值 push 到达时就挂（那时会话还在运行，不能等 tab.thinking 变 false）。
  assert.equal(/if \(!tab\.thinking\) \{\s*syncFooterTurnTokens/.test(shell), false)

  const codexIndex = read(MOUNTS[1])
  assert.ok(codexIndex.includes('const turnTokens = codexMetricsAdapter.pickTurnTokens(result)'))
  // 一处定义加两处调用（refreshMetricsForChat 的互动路径与 await 路径）。
  assert.equal(codexIndex.split('syncCodexFooterTurnTokens(').length - 1, 3)

  const codexStream = read(MOUNTS[2])
  assert.ok(codexStream.includes('const turnTokens = codexMetricsAdapter.pickTurnTokens(perTurnTokens)'))

  const claudeStream = read(MOUNTS[3])
  assert.ok(claudeStream.includes('const turnTokens = claudeMetricsAdapter.pickTurnTokens(msg._turnTokens)'))

  // 反过来：四个挂载处不再各自手写六个字段名（六字段的取法只有公共件一处）。
  for (const relative of MOUNTS) {
    const source = read(relative)
    const fieldWrites = source.match(/inputTokens:\s*[A-Za-z_$][\w$]*\.inputTokens/g) || []
    assert.deepEqual(fieldWrites, [], `${relative} 还在手写页脚字段的映射：${fieldWrites.join(', ')}`)
    // 页脚的六字段名不在这里另列清单：没有 `costUsd: metrics.costUsd || 0` 这类写法。
    assert.equal(/costUsd:\s*[A-Za-z_$][\w$]*\.costUsd \|\| 0/.test(source), false, relative)
  }
})
