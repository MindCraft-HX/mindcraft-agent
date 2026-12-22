import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import { BASELINE, PAYLOAD_FILES, PROVIDERS, ROOT, readPayloads, replayStatusBar } from './baseline/metrics/statusBarHarness.mjs'
import { attachTurnTokensToLastRenderableMessage, normalizeTurnTokens } from '../packages/agent/src/components/agentCommon/utils/turnTokensAttachment.mjs'
import { FINAL_SOURCE_GIVEN, TURN_TOKEN_KEYS } from '../packages/agent/src/components/agentCommon/utils/metricsSnapshot.mjs'

/**
 * 页脚（TokenMetaRow 的 `_turnTokens`）golden（阶段 3，K.3.2；附录 K.2.2、K.3.2 表）。
 *
 * tests/baseline/metrics/expected/turn-tokens/<provider>.json：每家“终值样本 → `_turnTokens` 的六个字段”。
 *   - Claude、Codex：终值来源是主进程定稿（adapter.finalSource = 'given'），样本取 E.3 快照里已有的
 *     `samples[].finalResult`（Claude）与 `samples[].final`、`samples[].perTurn`（Codex）；`final` 是终态用量的
 *     诊断（字段全是 undefined，没有六字段快照时不用它做页脚）→ 不挂页脚。
 *   - WorkBuddy：`scope === 'turn-final'` 的载荷（E.3 快照里每份录制的样本序列，取 kind 为 final 的那条）。
 *   - Antigravity：以 `source === 'prompt_result'` 的 turn-final 为准，没有时才用 `usage_update` 的 turn-final
 *     （K.7 第 4 条；E.3 的 tools-permissions 里一条 prompt_result 都没有，且同轮有多条 usage_update 终值）。
 *   - replay：四家真实载荷录制（payloads/<provider>.jsonl）逐份走回放台（带页脚的挂载原文），每个回合的页脚。
 *     WorkBuddy、Antigravity 的页脚在 K.3.2 之前是空的（终值 push 先于 turn.completed 到达、会话还在运行），
 *     这一步修的就是它——这是有意的变化，提交说明里写明。
 *
 * 有意重录：UPDATE_TURN_TOKENS_GOLDEN=1 node --test tests/metrics-turn-tokens-golden.test.mjs
 * 只在提交说明里写明原因时才重录。
 */
const UPDATE = process.env.UPDATE_TURN_TOKENS_GOLDEN === '1'
// 重录时这份 golden 的回放部分按哪个提交的面板源码生成（只影响 UPDATE；比对一律用工作区）。
const PANEL_REV = process.env.TURN_TOKENS_PANEL_REV || ''
const GOLDEN_DIR = path.join(BASELINE, 'expected', 'turn-tokens')
const PROVIDER_IDS = Object.keys(PROVIDERS)

const readJson = relative => JSON.parse(fs.readFileSync(path.join(BASELINE, relative), 'utf8'))

/** 六字段（规范化之后）或 null。 */
const turnTokensOf = (payload, adapter) => normalizeTurnTokens(adapter.pickTurnTokens(payload))

/** WorkBuddy：transformer 的样本（kind）→ 主进程推送的载荷（source 固定 usage_update，final 映射成 turn-final）。 */
const codebuddyPayload = (sample) => ({
  ...sample,
  source: 'usage_update',
  scope: sample.kind === 'final' ? 'turn-final' : 'turn-live',
})

const RULES = {
  claude: "终值由主进程定（adapter.finalSource = 'given'）：sdk-result 定稿的快照由主进程写进流里 result 消息的 msg._turnTokens（五个字段，不含 costUsd），挂载函数规范化成六个字段。",
  codex: "终值由主进程定（adapter.finalSource = 'given'）：查询结果里的回合用量、扫描历史时挂的每回合用量（perTurn）。终态用量的 final 只有 authority、没有六字段快照时不挂页脚。",
  workbuddy: "scope === 'turn-final' 的载荷（source 固定 usage_update）。终值口径见第 2 步提交 3c8a065：本轮已有 live 用量样本时取本轮最后一条 live，不再采用 result.usage 的会话累计。重复的终值不覆盖已挂上的页脚。",
  antigravity: "以 source === 'prompt_result' 的 turn-final 为准（顶替已挂上的）；没有时才用 usage_update 的 turn-final，一轮多条时最后一条为准。两条不一致时以 prompt_result 为准（K.7 第 4 条）。",
}

function fixturesOf(provider, adapter) {
  if (provider === 'claude') {
    const source = readJson('expected/claude.json')
    return {
      source: 'tests/baseline/metrics/expected/claude.json samples[].finalResult',
      entries: source.samples.map(sample => ({
        id: sample.id,
        sample: sample.finalResult,
        turnTokens: turnTokensOf(sample.finalResult, adapter),
      })),
    }
  }
  if (provider === 'codex') {
    const source = readJson('expected/codex.json')
    return {
      source: 'tests/baseline/metrics/expected/codex.json samples[] 的 perTurn 与 final',
      perTurn: source.samples.filter(sample => sample.perTurn).map(sample => ({
        id: sample.id,
        sample: sample.perTurn,
        turnTokens: turnTokensOf(sample.perTurn, adapter),
      })),
      final: source.samples.filter(sample => sample.final).map(sample => ({
        id: sample.id,
        sample: sample.final,
        turnTokens: turnTokensOf(sample.final, adapter),
      })),
    }
  }
  if (provider === 'workbuddy') {
    const source = readJson('expected/workbuddy.json')
    return {
      source: "tests/baseline/metrics/expected/workbuddy.json 每份录制的样本序列（transformer 输出；推送时 kind 为 final 的映射成 scope: 'turn-final'，其余 turn-live，source 为 usage_update）",
      entries: Object.entries(source)
        .filter(([file]) => file.endsWith('.jsonl'))
        .map(([file, fixture]) => {
          // 终值来源判定的只有 final 样本；一轮里重复的终值不覆盖（取第一条 final）。
          const finals = fixture.metrics.filter(sample => adapter.finalRank(codebuddyPayload(sample)) === 'final')
          const finalSample = finals[0] || null
          return {
            id: file,
            sampleCount: fixture.samples,
            finalCount: finals.length,
            finalSample,
            turnTokens: finalSample ? turnTokensOf(codebuddyPayload(finalSample), adapter) : null,
          }
        }),
    }
  }
  // Antigravity：按 E.3 快照里的样本序列逐条走“终值载荷到达 → 挂页脚”的规则（与共用壳一致：final 只在还没有页脚时挂，
  // final-override 顶替已挂上的）。
  const source = readJson('expected/antigravity.json')
  return {
    source: 'tests/baseline/metrics/expected/antigravity.json 每份 fixture 的样本序列（{sample, source, scope}）',
    entries: Object.entries(source).map(([id, entries]) => {
      let footer = null
      const finals = []
      entries.forEach((entry, index) => {
        const payload = { ...entry.sample, source: entry.source, scope: entry.scope }
        const rank = adapter.finalRank(payload)
        if (!rank) return
        const turnTokens = turnTokensOf(payload, adapter)
        if (rank === 'final' && footer) return
        footer = turnTokens
        finals.push({ index, source: entry.source, scope: entry.scope, rank, turnTokens })
      })
      return { id, sampleCount: entries.length, finals, footer }
    }),
  }
}

/** 回放台（带页脚挂载原文）里每个回合的页脚：该回合最后一步的状态，与第一次挂上的序号。 */
function replayTurns(provider, rev = '') {
  const { steps } = replayStatusBar(provider, readPayloads(provider), { footer: true, rev })
  const phases = []
  for (const step of steps) {
    if (!step.phase || step.phase === 'reopen') continue
    if (!phases.includes(step.phase)) phases.push(step.phase)
  }
  return phases.map((phase) => {
    const inPhase = steps.filter(step => step.phase === phase)
    const last = inPhase.at(-1)
    const firstAttached = inPhase.find(step => step.footer)
    return {
      phase,
      lastSeq: last.seq,
      lastEvent: last.event,
      firstAttachedSeq: firstAttached ? firstAttached.seq : null,
      firstAttachedEvent: firstAttached ? firstAttached.event : null,
      footer: last.footer,
    }
  })
}

function buildGolden(provider, rev = '') {
  const adapter = PROVIDERS[provider].adapter
  return {
    provider,
    payloads: PAYLOAD_FILES[provider],
    rule: RULES[provider],
    finalSource: adapter.finalSource === FINAL_SOURCE_GIVEN ? 'given' : 'declared',
    fixtures: fixturesOf(provider, adapter),
    replay: {
      source: PAYLOAD_FILES[provider],
      turns: replayTurns(provider, rev),
    },
  }
}

function comparable(golden) {
  return JSON.stringify(golden, null, 2) + '\n'
}

function sameText(actualText, expectedText, label) {
  if (actualText === expectedText) return
  const actualLines = actualText.split('\n')
  const expectedLines = expectedText.split('\n')
  let index = 0
  while (index < actualLines.length && index < expectedLines.length && actualLines[index] === expectedLines[index]) index += 1
  assert.fail(`${label} 与 golden 不一致，第一处差异在第 ${index + 1} 行：
  期望: ${expectedLines[index] ?? '<文件结束>'}
  实际: ${actualLines[index] ?? '<文件结束>'}
  确属有意的变化才重录，并在提交说明里写明原因。`)
}

for (const provider of PROVIDER_IDS) {
  test(`${provider}：终值样本到 _turnTokens 的六个字段与真实载荷回放的页脚与 golden 一致`, () => {
    const actual = buildGolden(provider, UPDATE ? PANEL_REV : '')
    const file = path.join(GOLDEN_DIR, `${provider}.json`)
    if (UPDATE) {
      fs.mkdirSync(GOLDEN_DIR, { recursive: true })
      fs.writeFileSync(file, comparable(actual), 'utf8')
      return
    }
    assert.ok(fs.existsSync(file), `缺少 ${path.relative(ROOT, file).split(path.sep).join('/')}；先按本文件头部说明生成`)
    sameText(comparable(actual), fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n'), `${provider} 页脚 golden`)
  })
}

// ── 配套的不变量 ────────────────────────────────────────────────────────────

test('七字段就是 TokenMetaRow 的七个 props；规范化的结果总是这七个', () => {
  assert.deepEqual([...TURN_TOKEN_KEYS], ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheCreationTokens', 'durationMs', 'costUsd', 'completedAt'])
  assert.deepEqual(Object.keys(normalizeTurnTokens({ inputTokens: 1 })), [...TURN_TOKEN_KEYS])
  assert.equal(normalizeTurnTokens(null), null)
})

test('WorkBuddy 的终值只在 scope 为 turn-final 时挂；一轮里的 live 样本都不挂', () => {
  const adapter = PROVIDERS.workbuddy.adapter
  const live = { sessionId: 's', source: 'usage_update', scope: 'turn-live', inputTokens: 10, outputTokens: 2, cacheReadTokens: 3, cacheCreationTokens: 0, _runId: 'r' }
  const final = { ...live, scope: 'turn-final', inputTokens: 20, outputTokens: 4, cacheReadTokens: 6 }
  assert.equal(adapter.finalRank(live), null)
  assert.equal(adapter.pickTurnTokens(live), null)
  assert.equal(adapter.finalRank(final), 'final')
  assert.deepEqual(adapter.pickTurnTokens(final), {
    inputTokens: 20, outputTokens: 4, cacheReadTokens: 6, cacheCreationTokens: 0,
  })
  // 没有 thinking 的载荷：thinking 不进页脚，也不影响来源判定。
  assert.equal(adapter.finalRank({ ...final, thinking: true }), 'final')
  assert.equal(Object.prototype.hasOwnProperty.call(adapter.pickTurnTokens(final), 'thinking'), false)
})

test('Antigravity 的终值来源（K.7 第 4 条）：prompt_result 优先；没有它时用最后一条 usage_update 终值；turn-live 不挂', () => {
  const adapter = PROVIDERS.antigravity.adapter
  const live = { source: 'usage_update', scope: 'turn-live', inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheCreationTokens: 0 }
  const usageFinal = { source: 'usage_update', scope: 'turn-final', inputTokens: 11676, outputTokens: 404, cacheReadTokens: 0, cacheCreationTokens: 0, contextUsed: 12080, contextSize: 1048576 }
  const usageFinal2 = { ...usageFinal, inputTokens: 14425, outputTokens: 1002, cacheReadTokens: 9460, contextUsed: 12807 }
  const promptResult = { source: 'prompt_result', scope: 'turn-final', inputTokens: 14425, outputTokens: 1002, cacheReadTokens: 9460, cacheCreationTokens: 0 }
  const differingPrompt = { ...promptResult, inputTokens: 99999, outputTokens: 777 }
  assert.equal(adapter.finalRank(live), null)
  assert.equal(adapter.finalRank(usageFinal), 'final-override')
  assert.equal(adapter.finalRank(promptResult), 'final-override')
  // 真实录制的一轮：usage_update 终值先到（中间值），后一条 usage_update 更新，最后 prompt_result 到达并为准。
  const seen = []
  for (const payload of [live, usageFinal, usageFinal2, promptResult]) {
    const rank = adapter.finalRank(payload)
    if (rank === 'final-override') seen.push({ source: payload.source, tokens: adapter.pickTurnTokens(payload) })
  }
  assert.deepEqual(seen.map(item => item.source), ['usage_update', 'usage_update', 'prompt_result'])
  assert.deepEqual(seen.at(-1).tokens, { inputTokens: 14425, outputTokens: 1002, cacheReadTokens: 9460, cacheCreationTokens: 0 })
  // 两条不一致时以 prompt_result 为准：挂载处用 final-override 顶替已经挂上的页脚。
  const messages = [{ id: 'u', role: 'user', text: '' }, { id: 'a', role: 'assistant', text: '', _turnTokens: normalizeTurnTokens(adapter.pickTurnTokens(usageFinal2)) }]
  const replace = adapter.finalRank(differingPrompt) === 'final-override'
  attachTurnTokensToLastRenderableMessage(messages, adapter.pickTurnTokens(differingPrompt), { replace })
  assert.equal(messages[1]._turnTokens.inputTokens, 99999)
  // 没有 prompt_result 的 fixture（tools-permissions）：最后一条 usage_update 终值为准。
  const toolsPerm = readJson('expected/antigravity.json')['tools-permissions']
  const finals = toolsPerm.filter(entry => adapter.finalRank({ ...entry.sample, source: entry.source, scope: entry.scope }))
  assert.ok(finals.length >= 2)
  assert.equal(finals.every(entry => entry.source === 'usage_update'), true)
  assert.deepEqual(adapter.pickTurnTokens({ ...finals.at(-1).sample, source: 'usage_update', scope: 'turn-final' }), {
    inputTokens: 11350, outputTokens: 366, cacheReadTokens: 0, cacheCreationTokens: 0,
  })
})

test('Claude、Codex：终值由主进程定（given）；没有六字段快照时不挂页脚', () => {
  const claude = PROVIDERS.claude.adapter
  const codex = PROVIDERS.codex.adapter
  assert.equal(claude.finalSource, FINAL_SOURCE_GIVEN)
  assert.equal(codex.finalSource, FINAL_SOURCE_GIVEN)
  assert.equal(claude.finalRank({}), 'final')
  assert.equal(codex.finalRank(null), 'final')
  // Claude 的 sdk-result 定稿快照：缺 costUsd / completedAt 时规范化为 0。
  assert.deepEqual(turnTokensOf({
    inputTokens: 1300, outputTokens: 50, cacheReadTokens: 800, cacheCreationTokens: 100,
  }, claude), {
    inputTokens: 1300, outputTokens: 50, cacheReadTokens: 800, cacheCreationTokens: 100, durationMs: 0, costUsd: 0, completedAt: 0,
  })
  // 没有 _turnTokens（undefined）或空的终值样本：不挂。
  assert.equal(turnTokensOf(undefined, claude), null)
  assert.equal(turnTokensOf({}, claude), null)
  // Codex 的终态用量 final 只有 authority：字段都是 undefined，不挂页脚。
  assert.equal(turnTokensOf({ authority: 'live-snapshot' }, codex), null)
  assert.equal(turnTokensOf({ authority: 'ambiguous-session-total' }, codex), null)
  // Codex 的查询结果 / 扫描历史挂的每回合用量：七字段（缺 costUsd / completedAt 时补 0）。
  assert.deepEqual(turnTokensOf({ inputTokens: 600, outputTokens: 80, cacheReadTokens: 300, cacheCreationTokens: 0, durationMs: 7000 }, codex), {
    inputTokens: 600, outputTokens: 80, cacheReadTokens: 300, cacheCreationTokens: 0, durationMs: 7000, costUsd: 0, completedAt: 0,
  })
})
