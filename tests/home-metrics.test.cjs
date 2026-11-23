const assert = require('assert')

const {
  __test__,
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

function run() {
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
  console.log('home metrics tests passed')
}

run()
