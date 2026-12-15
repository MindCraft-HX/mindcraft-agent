'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { registerProvider } = require('../packages/agent/electron/providers')
const homeMetrics = require('../packages/agent/electron/homeMetrics')
const jsonlScan = require('../packages/agent/electron/shared/jsonlScan')

test('registered homeMetrics hook contributes usage, trend, cost and incremental cache state', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-home-provider-stub-'))
  const realHomedir = os.homedir
  os.homedir = () => home
  t.after(() => {
    os.homedir = realHomedir
    homeMetrics.__test__.resetDateScanStateForTest()
    fs.rmSync(home, { recursive: true, force: true })
  })

  let parsedRows = 0
  registerProvider({
    id: 'stubmetrics',
    displayName: 'Stub Metrics',
    homeMetrics: {
      transcript: {
        root: () => path.join(home, 'stub-transcripts'),
        depth: 2,
        scanMode: 'tail',
        readUsageRow(row) {
          if (row.kind !== 'usage') return null
          parsedRows += 1
          return {
            ts: row.timestamp,
            input: row.usage.in,
            output: row.usage.out,
            cacheRead: row.usage.read,
            cacheCreation: row.usage.create,
          }
        },
      },
      trend: { includeCacheCreation: true },
      estimateCost: () => 0.25,
    },
  })

  const file = path.join(home, 'stub-transcripts', 'project', 'session.jsonl')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const row = (in_, out, read, create) => JSON.stringify({
    kind: 'usage', timestamp: Date.now(), usage: { in: in_, out, read, create },
  })
  fs.writeFileSync(file, `${JSON.stringify({ kind: 'ignored' })}\n${row(11, 7, 5, 3)}\nnot-json\n`)

  const expected = {
    inputTokens: 11,
    outputTokens: 7,
    cacheReadTokens: 5,
    cacheCreationTokens: 3,
    costUsd: 0.25,
    sessionCount: 1,
  }
  const today = await homeMetrics.getTodayStats()
  assert.deepEqual(today.stubmetrics, expected)
  assert.deepEqual(today.combined, {
    inputTokens: 11, outputTokens: 7, cacheReadTokens: 5, cacheCreationTokens: 3, costUsd: 0.25,
  })
  assert.deepEqual(today.claude, {
    inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0, sessionCount: 0,
  })

  const [trend] = await homeMetrics.getTokenTrend(1)
  assert.equal(trend.stubmetricsInput, 11)
  assert.equal(trend.stubmetricsOutput, 7)
  assert.equal(trend.stubmetricsCacheRead, 5)
  assert.equal(trend.stubmetricsCacheCreation, 3)
  assert.equal(trend.totalInput, 11)
  assert.equal(trend.totalOutput, 7)
  assert.equal(trend.totalCache, 5)

  const parsedBeforeHit = parsedRows
  jsonlScan.takeReadBytesForTest()
  assert.deepEqual(await homeMetrics.getTodayStats(), today)
  assert.equal(jsonlScan.takeReadBytesForTest(), 0, 'unchanged transcript cache hit must not read bytes')
  assert.equal(parsedRows, parsedBeforeHit, 'cache hit must not invoke the transcript parser again')

  fs.appendFileSync(file, `${row(1, 2, 3, 4)}\n`)
  const grown = await homeMetrics.getTodayStats()
  assert.deepEqual(grown.stubmetrics, {
    inputTokens: 12,
    outputTokens: 9,
    cacheReadTokens: 8,
    cacheCreationTokens: 7,
    costUsd: 0.25,
    sessionCount: 1,
  })
})
