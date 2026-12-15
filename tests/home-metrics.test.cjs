const assert = require('assert')

const {
  __test__,
  getTodayStats,
  getTokenTrend,
} = require('../packages/agent/electron/homeMetrics.js')

function line(value) {
  return JSON.stringify(value)
}

function runParseClaudeLinesNativeModelTest() {
  const lines = [
    line({
      timestamp: '2026-06-25T10:00:00.000Z',
      type: 'assistant',
      model: 'claude-sonnet-4-20250514',
      message: {
        usage: {
          input_tokens: 1200,
          cache_read_input_tokens: 800,
          cache_creation_input_tokens: 100,
          output_tokens: 50,
        },
        stop_reason: 'end_turn',
      },
    }),
  ]

  const result = __test__.parseClaudeLines(lines)
  assert.equal(result.input, 1300)
  assert.equal(result.output, 50)
  assert.equal(result.cacheRead, 800)
  assert.equal(result.cacheCreation, 100)
}

function runParseClaudeLinesThirdPartyModelTest() {
  const lines = [
    line({
      timestamp: '2026-06-25T10:00:00.000Z',
      type: 'assistant',
      model: 'deepseek-v4-pro',
      message: {
        usage: {
          input_tokens: 139,
          cache_read_input_tokens: 41344,
          cache_creation_input_tokens: 256,
          output_tokens: 812,
        },
        stop_reason: 'end_turn',
      },
    }),
  ]

  const result = __test__.parseClaudeLines(lines)
  assert.equal(result.input, 395)
  assert.equal(result.output, 812)
  assert.equal(result.cacheRead, 41344)
  assert.equal(result.cacheCreation, 256)
}

function runParseClaudeLinesSumsHistoricalCacheReadTest() {
  const lines = [
    line({
      timestamp: '2026-06-25T10:00:00.000Z',
      type: 'assistant',
      model: 'deepseek-v4-pro',
      message: {
        usage: {
          input_tokens: 1000,
          cache_read_input_tokens: 100000,
          cache_creation_input_tokens: 0,
          output_tokens: 100,
        },
        stop_reason: 'tool_use',
      },
    }),
    line({
      timestamp: '2026-06-25T10:01:00.000Z',
      type: 'assistant',
      model: 'deepseek-v4-pro',
      message: {
        usage: {
          input_tokens: 1200,
          cache_read_input_tokens: 140000,
          cache_creation_input_tokens: 0,
          output_tokens: 120,
        },
        stop_reason: 'end_turn',
      },
    }),
  ]

  const result = __test__.parseClaudeLines(lines)
  assert.equal(result.input, 2200)
  assert.equal(result.output, 220)
  assert.equal(result.cacheRead, 240000)
}

function runParseCodexLinesUsesCumulativeTotalsTest() {
  const lines = [
    line({
      timestamp: '2026-06-25T10:00:00.000Z',
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: {
          total_token_usage: {
            input_tokens: 1000,
            cached_input_tokens: 800,
            output_tokens: 100,
          },
        },
      },
    }),
    line({
      timestamp: '2026-06-25T10:01:00.000Z',
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: {
          total_token_usage: {
            input_tokens: 2500,
            cached_input_tokens: 2200,
            output_tokens: 300,
          },
        },
      },
    }),
  ]

  const result = __test__.parseCodexLines(lines)
  assert.equal(result.input, 300)
  assert.equal(result.output, 300)
  assert.equal(result.cacheRead, 2200)
}

function runParseCodexLinesDateMapUsesCumulativeDeltasTest() {
  const lines = [
    line({
      timestamp: '2026-06-24T10:00:00.000Z',
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: {
          total_token_usage: {
            input_tokens: 1000,
            cached_input_tokens: 800,
            output_tokens: 100,
          },
        },
      },
    }),
    line({
      timestamp: '2026-06-25T10:01:00.000Z',
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: {
          total_token_usage: {
            input_tokens: 2500,
            cached_input_tokens: 2200,
            output_tokens: 300,
          },
        },
      },
    }),
  ]

  const result = __test__.parseCodexLines(lines)
  const previousDay = result.dateMap.get('2026-06-24')
  const today = result.dateMap.get('2026-06-25')
  assert.equal(previousDay.input, 200)
  assert.equal(previousDay.output, 100)
  assert.equal(previousDay.cacheRead, 800)
  assert.equal(today.input, 100)
  assert.equal(today.output, 200)
  assert.equal(today.cacheRead, 1400)
}

function runParseCodexLinesSumsLastUsageWhenTotalsAreMissingTest() {
  const lines = [
    line({
      timestamp: '2026-06-25T10:00:00.000Z',
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: {
          last_token_usage: {
            input_tokens: 1000,
            cached_input_tokens: 900,
            output_tokens: 50,
          },
        },
      },
    }),
    line({
      timestamp: '2026-06-25T10:01:00.000Z',
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: {
          last_token_usage: {
            input_tokens: 1200,
            cached_input_tokens: 1100,
            output_tokens: 70,
          },
        },
      },
    }),
  ]

  const result = __test__.parseCodexLines(lines)
  assert.equal(result.input, 200)
  assert.equal(result.output, 120)
  assert.equal(result.cacheRead, 2000)
}

function runEstimateClaudeCostUsesRegularInputPlusCacheCreationTest() {
  const cost = __test__.estimateClaudeCost(395, 812, 41344, 256)
  const expected = (139 / 1e6) * 3.0 + (812 / 1e6) * 15.0 + (41344 / 1e6) * 0.3 + (256 / 1e6) * 3.75
  assert.equal(cost, expected)
}

// ==================== CodeBuddy（同级补全项 5）====================

function runParseCodebuddyLinesAggregatesAssistantUsageRowsTest() {
  // 真实 transcript 形态：type='message' + role='assistant'，usage 在
  // message.usage（与 streamTransform extractTurnUsage 同源四字段），
  // timestamp 为毫秒数
  const lines = [
    line({
      type: 'message',
      role: 'assistant',
      timestamp: 1795097456945,
      message: {
        usage: {
          input_tokens: 24843,
          output_tokens: 151,
          total_tokens: 24994,
          cache_read_input_tokens: 24576,
        },
      },
    }),
    line({
      type: 'message',
      role: 'assistant',
      timestamp: 1795097517880,
      message: {
        usage: {
          input_tokens: 1000,
          output_tokens: 200,
          cache_read_input_tokens: 800,
          cache_creation_input_tokens: 64,
        },
      },
    }),
  ]

  const result = __test__.parseCodebuddyLines(lines)
  // 逐行累加（每次 assistant 行是一次真实请求，语义同 Claude）
  assert.equal(result.input, 25843)
  assert.equal(result.output, 351)
  assert.equal(result.cacheRead, 25376)
  assert.equal(result.cacheCreation, 64)
}

function runParseCodebuddyLinesSkipsNonUsageRowsTest() {
  const lines = [
    line({ type: 'message', role: 'user', timestamp: 1795097456945, message: {} }),
    line({ type: 'reasoning', timestamp: 1795097456946 }),
    line({ type: 'file-history-snapshot', timestamp: 1795097456947 }),
    line({ type: 'session-meta' }),
    // assistant 但无 usage（错误行/中断行）
    line({ type: 'message', role: 'assistant', timestamp: 1795097456948 }),
    // 不是 JSON 的坏行
    'not-json-at-all',
  ]

  const result = __test__.parseCodebuddyLines(lines)
  assert.equal(result.input, 0)
  assert.equal(result.output, 0)
  assert.equal(result.cacheRead, 0)
  assert.equal(result.dateMap.size, 0)
}

function runParseCodebuddyLinesDateMapSplitsByDayTest() {
  const lines = [
    line({
      type: 'message',
      role: 'assistant',
      timestamp: 1795010000000, // 2026-06-23 之前某刻（本地时区）
      message: { usage: { input_tokens: 100, output_tokens: 10, cache_read_input_tokens: 50 } },
    }),
    line({
      type: 'message',
      role: 'assistant',
      timestamp: 1795097456945,
      message: { usage: { input_tokens: 200, output_tokens: 20, cache_read_input_tokens: 80 } },
    }),
  ]

  const result = __test__.parseCodebuddyLines(lines)
  assert.equal(result.dateMap.size, 2)
  // 两个不同毫秒落在两个本地日：各自聚合、互不串档
  const days = [...result.dateMap.values()]
  const dayInputs = days.map((v) => v.input).sort((a, b) => a - b)
  assert.deepEqual(dayInputs, [100, 200])
}

function runParseCodebuddyLinesAcceptsIsoTimestampTest() {
  const lines = [
    line({
      type: 'message',
      role: 'assistant',
      timestamp: '2026-06-25T10:00:00.000Z',
      message: { usage: { input_tokens: 500, output_tokens: 25, cache_read_input_tokens: 300 } },
    }),
  ]

  const result = __test__.parseCodebuddyLines(lines)
  assert.equal(result.input, 500)
  assert.equal(result.output, 25)
  assert.equal(result.cacheRead, 300)
  assert.ok(result.dateMap.size >= 1)
}

// ==================== CodeBuddy 首页统计的扫描路径 ====================
//
// 背景（合并 develop 时发现）：develop 把首页统计改成“尾部倒扫 + 新增字节”并删掉了整份读取的
// readJsonlLinesCached，CodeBuddy 的扫描块当时仍在调用它——~/.codebuddy/projects 里有当天转录的
// 机器上 getTodayStats / getTokenTrend 整体抛 ReferenceError，被 IPC 兜底成全 0，Claude / Codex
// 的首页数字一起消失。上面的纯函数用例（parseCodebuddyLines）覆盖不到扫描路径，这里在隔离的
// HOME 里走真实入口，数值全部写死、精确断言。

async function runCodebuddyHomeStatsScanPathTest() {
  const fs = require('fs')
  const os = require('os')
  const path = require('path')

  // 距午夜太近时“今天”会在用例执行中翻转，跳过（概率极低；与 home-metrics-tail-scan 同一保护）
  const dayStart = new Date()
  dayStart.setHours(0, 0, 0, 0)
  if (dayStart.getTime() + 24 * 3600000 - Date.now() < 3 * 60000) {
    console.log('home metrics: codebuddy scan path test skipped (too close to midnight)')
    return
  }

  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-home-codebuddy-'))
  const realHomedir = os.homedir
  os.homedir = () => home
  try {
    const at = (hours) => dayStart.getTime() + hours * 3600000
    const usage = (input, output, cacheRead, cacheCreation) => ({
      input_tokens: input,
      output_tokens: output,
      total_tokens: input + output + cacheRead,
      cache_read_input_tokens: cacheRead,
      cache_creation_input_tokens: cacheCreation,
    })
    const usageRow = (id, ts, u) => line({ id, type: 'message', role: 'assistant', timestamp: ts, message: { usage: u } })
    const file = path.join(home, '.codebuddy', 'projects', 'proj', 'sess.jsonl')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, [
      // 40 天前的一次请求：文件是刚写的（mtime 是今天），但用量不属于今天
      usageRow('a0', at(0) - 40 * 86400000, usage(999999, 999999, 999999, 999999)),
      line({ id: 'u1', type: 'message', role: 'user', timestamp: at(0.5), content: [{ type: 'input_text', text: 'q' }] }),
      line({ id: 'r1', type: 'reasoning', timestamp: at(1) }),
      // assistant 但不带 usage 的分块内容行：不是一次请求
      line({ id: 'c1', type: 'message', role: 'assistant', timestamp: at(1), content: [{ type: 'output_text', text: 'chunk' }] }),
      usageRow('a1', at(1), usage(1000, 100, 5000, 200)),
      // 没有可用时间戳的请求行：归不进任何一天，今日用量里不能出现它
      usageRow('a-none', undefined, usage(777, 777, 777, 777)),
      usageRow('a-bad', 'not-a-date', usage(888, 888, 888, 888)),
      usageRow('a2', at(1.25), usage(2000, 300, 7000, 0)),
      // 末尾一长段工具结果
      line({ id: 'f1', type: 'function_call_result', timestamp: at(1.5), output: 'x'.repeat(70000) }),
    ].join('\n') + '\n')

    const empty = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0, sessionCount: 0 }
    const codebuddyTotals = (input, output, cacheRead, cacheCreation) => ({
      inputTokens: input, outputTokens: output, cacheReadTokens: cacheRead, cacheCreationTokens: cacheCreation, costUsd: 0, sessionCount: 1,
    })

    __test__.resetDateScanStateForTest()
    const today = await getTodayStats()
    assert.deepStrictEqual(today.codebuddy, codebuddyTotals(3000, 400, 12000, 200))
    // 同一次调用里的 Claude / Codex 不受影响（隔离 HOME 下没有它们的转录）
    assert.deepStrictEqual(today.claude, empty)
    assert.deepStrictEqual(today.codex, empty)
    assert.deepStrictEqual(today.combined, { inputTokens: 3000, outputTokens: 400, cacheReadTokens: 12000, cacheCreationTokens: 200, costUsd: 0 })

    const trend = await getTokenTrend(7)
    assert.equal(trend.length, 7)
    const todayRow = trend[trend.length - 1]
    assert.deepStrictEqual(
      {
        codebuddyInput: todayRow.codebuddyInput,
        codebuddyOutput: todayRow.codebuddyOutput,
        codebuddyCacheRead: todayRow.codebuddyCacheRead,
        codebuddyCacheCreation: todayRow.codebuddyCacheCreation,
        totalInput: todayRow.totalInput,
        totalOutput: todayRow.totalOutput,
        totalCache: todayRow.totalCache,
      },
      { codebuddyInput: 3000, codebuddyOutput: 400, codebuddyCacheRead: 12000, codebuddyCacheCreation: 200, totalInput: 3000, totalOutput: 400, totalCache: 12000 },
    )
    // 40 天前的那次不在 7 天窗口里：其余各天都是 0
    assert.ok(trend.slice(0, -1).every((row) => row.codebuddyInput === 0 && row.totalInput === 0))

    // 今天继续聊：只追加新行（新增字节路径），今日用量只增加这一条，不重复计入旧行
    fs.appendFileSync(file, `${usageRow('a3', at(2), usage(10, 20, 30, 40))}\n`)
    const grown = await getTodayStats()
    assert.deepStrictEqual(grown.codebuddy, codebuddyTotals(3010, 420, 12030, 240))
  } finally {
    os.homedir = realHomedir
    __test__.resetDateScanStateForTest()
    fs.rmSync(home, { recursive: true, force: true })
  }
}

async function run() {
  runParseClaudeLinesNativeModelTest()
  runParseClaudeLinesThirdPartyModelTest()
  runParseClaudeLinesSumsHistoricalCacheReadTest()
  runParseCodexLinesUsesCumulativeTotalsTest()
  runParseCodexLinesDateMapUsesCumulativeDeltasTest()
  runParseCodexLinesSumsLastUsageWhenTotalsAreMissingTest()
  runEstimateClaudeCostUsesRegularInputPlusCacheCreationTest()
  runParseCodebuddyLinesAggregatesAssistantUsageRowsTest()
  runParseCodebuddyLinesSkipsNonUsageRowsTest()
  runParseCodebuddyLinesDateMapSplitsByDayTest()
  runParseCodebuddyLinesAcceptsIsoTimestampTest()
  await runCodebuddyHomeStatsScanPathTest()
  console.log('home metrics tests passed')
}

run().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
