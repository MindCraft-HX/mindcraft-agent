const assert = require('assert')
const {
  __test__,
} = require('../packages/agent/electron/codexAgent.js')

const {
  shouldRefreshCodexAggregate,
  shouldCacheJsonlLines,
  CODEX_METRICS_AGGREGATE_MIN_INTERVAL_MS,
  JSONL_LINE_CACHE_MAX_BYTES,
} = __test__

function testConstants() {
  assert.strictEqual(CODEX_METRICS_AGGREGATE_MIN_INTERVAL_MS, 30000)
  assert.strictEqual(JSONL_LINE_CACHE_MAX_BYTES, 8 * 1024 * 1024)
}

function testFirstAggregateAllowed() {
  const run = {}
  assert.strictEqual(shouldRefreshCodexAggregate(run, 1000), true)
}

function testAggregateThrottledWithinWindow() {
  const run = { __lastAggregateAt: 10000 }
  assert.strictEqual(shouldRefreshCodexAggregate(run, 10001), false)
  assert.strictEqual(shouldRefreshCodexAggregate(run, 39999), false)
}

function testAggregateAllowedAfterWindow() {
  const run = { __lastAggregateAt: 10000 }
  assert.strictEqual(shouldRefreshCodexAggregate(run, 40000), true)
  assert.strictEqual(shouldRefreshCodexAggregate(run, 45000), true)
}

function testAggregateRejectedWhileInFlight() {
  const run = { __lastAggregateAt: 0, __aggregateInFlight: true }
  assert.strictEqual(shouldRefreshCodexAggregate(run, 60000), false)
  run.__aggregateInFlight = false
  assert.strictEqual(shouldRefreshCodexAggregate(run, 60000), true)
}

function testAggregateRejectsMissingSession() {
  assert.strictEqual(shouldRefreshCodexAggregate(null, 1000), false)
  assert.strictEqual(shouldRefreshCodexAggregate(undefined, 1000), false)
}

function testCacheSizeBoundary() {
  assert.strictEqual(shouldCacheJsonlLines(0), false)
  assert.strictEqual(shouldCacheJsonlLines(-1), false)
  assert.strictEqual(shouldCacheJsonlLines(1), true)
  assert.strictEqual(shouldCacheJsonlLines(JSONL_LINE_CACHE_MAX_BYTES - 1), true)
  assert.strictEqual(shouldCacheJsonlLines(JSONL_LINE_CACHE_MAX_BYTES), true)
  assert.strictEqual(shouldCacheJsonlLines(JSONL_LINE_CACHE_MAX_BYTES + 1), false)
  assert.strictEqual(shouldCacheJsonlLines(64 * 1024 * 1024), false)
}

function testCacheRejectsInvalidSize() {
  assert.strictEqual(shouldCacheJsonlLines(NaN), false)
  assert.strictEqual(shouldCacheJsonlLines(Infinity), false)
  assert.strictEqual(shouldCacheJsonlLines('1024'), false)
  assert.strictEqual(shouldCacheJsonlLines(null), false)
}

function run() {
  testConstants()
  testFirstAggregateAllowed()
  testAggregateThrottledWithinWindow()
  testAggregateAllowedAfterWindow()
  testAggregateRejectedWhileInFlight()
  testAggregateRejectsMissingSession()
  testCacheSizeBoundary()
  testCacheRejectsInvalidSize()
  console.log('codex-aggregate-throttle: all passed')
}

run()
