import test from 'node:test'
import assert from 'node:assert/strict'

import {
  attachTurnTokensToLastRenderableMessage,
  hasMeaningfulTurnTokens,
} from '../packages/agent/src/components/agentCommon/utils/turnTokensAttachment.mjs'
import { FINAL_SOURCE_GIVEN, TURN_TOKEN_KEYS } from '../packages/agent/src/components/agentCommon/utils/metricsSnapshot.mjs'
import { claudeMetricsAdapter } from '../packages/agent/src/components/claudeCode/utils/claudeMetricsAdapter.mjs'
import { codexMetricsAdapter } from '../packages/agent/src/components/codeX/utils/codexMetricsAdapter.mjs'
import { codebuddyMetricsAdapter } from '../packages/agent/src/components/codeBuddy/utils/codebuddyMetricsAdapter.mjs'
import { antigravityMetricsAdapter } from '../packages/agent/src/components/antigravity/utils/antigravityMetricsAdapter.mjs'

test('attachTurnTokensToLastRenderableMessage creates footer host after latest user when assistant is missing', () => {
  let msgId = 0
  const messages = [
    { id: 'u1', role: 'user', text: 'hello' },
    { id: 'tool1', role: 'tool', text: 'running' },
  ]

  const changed = attachTurnTokensToLastRenderableMessage(messages, {
    inputTokens: 100,
    outputTokens: 5,
    cacheReadTokens: 20,
    cacheCreationTokens: 0,
    durationMs: 1234,
  }, {
    nextMsgId: () => `msg-${++msgId}`,
  })

  assert.equal(changed, true)
  assert.equal(messages.at(-1).role, 'assistant')
  assert.deepEqual(messages.at(-1)._turnTokens, {
    inputTokens: 100,
    outputTokens: 5,
    cacheReadTokens: 20,
    cacheCreationTokens: 0,
    durationMs: 1234,
    costUsd: 0,
    completedAt: 0,
  })
})

test('attachTurnTokensToLastRenderableMessage can replace incomplete footer tokens with final snapshot', () => {
  const messages = [
    { id: 'u1', role: 'user', text: 'hello' },
    {
      id: 'a1',
      role: 'assistant',
      text: 'done',
      _turnTokens: {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheCreationTokens: 0,
        durationMs: 153000,
        costUsd: 0,
      },
    },
  ]

  const changed = attachTurnTokensToLastRenderableMessage(messages, {
    inputTokens: 923,
    outputTokens: 396,
    cacheReadTokens: 147800,
    cacheCreationTokens: 0,
    durationMs: 153000,
  }, {
    replace: true,
  })

  assert.equal(changed, true)
  assert.deepEqual(messages[1]._turnTokens, {
    inputTokens: 923,
    outputTokens: 396,
    cacheReadTokens: 147800,
    cacheCreationTokens: 0,
    durationMs: 153000,
    costUsd: 0,
    completedAt: 0,
  })
})

test('hasMeaningfulTurnTokens accepts duration-only snapshot but still allows later replacement', () => {
  assert.equal(hasMeaningfulTurnTokens({
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    durationMs: 10,
  }), true)
})

test('四家的终值来源判定（adapter.finalSource，K.3.2）：来源判定只在 adapter 一处，挂载函数只取六个字段', () => {
  assert.deepEqual([...TURN_TOKEN_KEYS], ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheCreationTokens', 'durationMs', 'costUsd', 'completedAt'])
  // Claude：终值由主进程定（sdk-result 定稿快照写进 msg._turnTokens）。
  assert.equal(claudeMetricsAdapter.finalSource, FINAL_SOURCE_GIVEN)
  assert.deepEqual(claudeMetricsAdapter.pickTurnTokens({ inputTokens: 100, outputTokens: 5, cacheReadTokens: 20, cacheCreationTokens: 0, durationMs: 1234 }), {
    inputTokens: 100, outputTokens: 5, cacheReadTokens: 20, cacheCreationTokens: 0, durationMs: 1234,
  })
  assert.equal(claudeMetricsAdapter.pickTurnTokens(undefined), null)
  // Codex：终值由主进程定（查询结果、扫描历史挂的每回合用量）。
  assert.equal(codexMetricsAdapter.finalSource, FINAL_SOURCE_GIVEN)
  assert.deepEqual(codexMetricsAdapter.pickTurnTokens({ inputTokens: 600, outputTokens: 80, cacheReadTokens: 300, cacheCreationTokens: 0, durationMs: 7000, costUsd: 0.1 }), {
    inputTokens: 600, outputTokens: 80, cacheReadTokens: 300, cacheCreationTokens: 0, durationMs: 7000, costUsd: 0.1,
  })
  // Codex 的终态用量诊断（只有 authority）：不挂页脚。
  assert.equal(codexMetricsAdapter.pickTurnTokens({ authority: 'live-snapshot' }), null)
  // WorkBuddy：只有 scope 为 turn-final 的载荷；turn-live 不挂。
  const wbLive = { sessionId: 's', source: 'usage_update', scope: 'turn-live', inputTokens: 10, outputTokens: 2, cacheReadTokens: 3, cacheCreationTokens: 0, _runId: 'r' }
  const wbFinal = { ...wbLive, scope: 'turn-final', inputTokens: 20, outputTokens: 4, cacheReadTokens: 6 }
  assert.equal(codebuddyMetricsAdapter.finalRank(wbLive), null)
  assert.equal(codebuddyMetricsAdapter.pickTurnTokens(wbLive), null)
  assert.equal(codebuddyMetricsAdapter.finalRank(wbFinal), 'final')
  assert.deepEqual(codebuddyMetricsAdapter.pickTurnTokens(wbFinal), { inputTokens: 20, outputTokens: 4, cacheReadTokens: 6, cacheCreationTokens: 0 })
  // Antigravity（K.7 第 4 条）：prompt_result 为准；没有才用 usage_update 的 turn-final。
  const agLive = { source: 'usage_update', scope: 'turn-live', contextUsed: 1, contextSize: 100 }
  const agUpdate = { source: 'usage_update', scope: 'turn-final', inputTokens: 11676, outputTokens: 404, cacheReadTokens: 0, cacheCreationTokens: 0 }
  const agPrompt = { source: 'prompt_result', scope: 'turn-final', inputTokens: 14425, outputTokens: 1002, cacheReadTokens: 9460, cacheCreationTokens: 0 }
  assert.equal(antigravityMetricsAdapter.finalRank(agLive), null)
  assert.equal(antigravityMetricsAdapter.finalRank(agUpdate), 'final-override')
  assert.equal(antigravityMetricsAdapter.finalRank(agPrompt), 'final-override')
  assert.deepEqual(antigravityMetricsAdapter.pickTurnTokens(agPrompt), { inputTokens: 14425, outputTokens: 1002, cacheReadTokens: 9460, cacheCreationTokens: 0 })
  // 两条不一致时以 prompt_result 为准：挂载处的 replace 由 final-override 决定，顶替已经挂上的页脚。
  const messages = [
    { id: 'u1', role: 'user', text: '' },
    { id: 'a1', role: 'assistant', text: '', _turnTokens: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheCreationTokens: 0, durationMs: 0, costUsd: 0 } },
  ]
  const replaced = attachTurnTokensToLastRenderableMessage(messages, antigravityMetricsAdapter.pickTurnTokens(agPrompt), {
    replace: antigravityMetricsAdapter.finalRank(agPrompt) === 'final-override',
  })
  assert.equal(replaced, true)
  assert.equal(messages[1]._turnTokens.inputTokens, 14425)
  assert.equal(messages[1]._turnTokens.cacheReadTokens, 9460)
})

console.log('turn tokens attachment tests passed')
