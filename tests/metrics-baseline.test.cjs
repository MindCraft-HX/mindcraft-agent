'use strict'

/**
 * Metrics 不可变基线（迁移阶段 0，见 docs/codehub/migration-plan.md“将稳定 Metrics fixture
 * 和预期快照列为不可变基线”）。
 *
 * 两件事：
 *   1. tests/baseline/metrics/fixtures-lock.json 锁定四家全部 Metrics 样本文件的 sha256；
 *   2. tests/baseline/metrics/expected/*.json 是各家翻译层对这些样本的预期输出快照。
 *
 * 阶段 3 收敛 Metrics 表示层时，任何一家翻译结果与快照不一致，这里就会失败。
 * 快照记录的是“现在的行为”，包括看起来奇怪的地方；它不是对契约的认可。
 *
 * 样本来源分四类，都写在 fixtures-lock.json 的 kind 字段里：
 *   - real-recording：真实 CLI 输出的录制（只有 Antigravity 与 WorkBuddy 有）；
 *   - shared-inline-sample：原本内联在契约测试里的数值样本（Claude Code、Codex）；
 *   - synthetic：合成的 transcript / rollout，结构仿照真实 CLI 输出；
 *   - real-payload-recording：主进程推给渲染端的真实 AGENT_METRICS 载荷序列（阶段 3，K.3.1；
 *     tests/baseline/metrics/payloads/，由 tests/metrics-status-bar-golden.test.mjs 回放）。
 *
 * 阶段 3 第 5 步（K.3.3）起还有第五类快照：expected/home/<provider>.json——每家一份官方样本
 * 装进隔离 HOME、把“今天”固定在样本覆盖的那一天（Asia/Shanghai），走真实的
 * homeMetrics.getTodayStats() / getTokenTrend(7) 入口得到的整份输出（WorkBuddy 用的是阶段 3
 * 补录的真实 transcript：tests/fixtures/codebuddy/transcript-workbuddy-home.jsonl）。
 * 这四份快照也在 fixtures-lock.json 里（kind: home-snapshot）；快照用例写在内容锁用例之前，
 * UPDATE 时先写快照再写锁。
 *
 * 有意更新基线：UPDATE_METRICS_BASELINE=1 node --test tests/metrics-baseline.test.cjs
 */

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')

// 隔离：Claude 的翻译层会用 os.homedir() 读取真实的 ~/.claude/settings.json
// （autoCompactWindow 会成为上下文窗口的分母）。基线不能依赖开发机的个人设置，
// 所以在加载任何翻译层之前，把主目录指向一个空目录。
const SANDBOX_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-metrics-baseline-'))
process.env.HOME = SANDBOX_HOME
process.env.USERPROFILE = SANDBOX_HOME
process.on('exit', () => {
  try { fs.rmSync(SANDBOX_HOME, { recursive: true, force: true }) } catch { /* best-effort */ }
})

const {
  buildClaudeTranscriptLines,
  buildCodexRolloutLines,
} = require('./e2e/capture-ui-baseline.cjs')

const ROOT = path.resolve(__dirname, '..')
const FIXTURES = path.join(ROOT, 'tests', 'fixtures')
const BASELINE = path.join(ROOT, 'tests', 'baseline', 'metrics')
// 阶段 3（K.3.1）新增加的一类样本：主进程推给渲染端的真实载荷序列，每行一条事件。
const PAYLOAD_DIR = path.join(BASELINE, 'payloads')
const UPDATE = process.env.UPDATE_METRICS_BASELINE === '1'

const FIXTURE_DIRS = {
  antigravity: 'real-recording',
  codebuddy: 'real-recording',
  claude: 'shared-inline-sample',
  codex: 'shared-inline-sample',
}

// 合成样本的固定参数：路径只是占位，时间固定在 2026-12-17，保证文件内容与机器、时区无关。
const FIXTURE_CWD = String.raw`C:\mindcraft-baseline\project`
const CLAUDE_T0 = Date.UTC(2026, 11, 17, 0, 5, 0)
const CODEX_T0 = Date.UTC(2026, 11, 17, 0, 10, 0)
const SDK_TIMESTAMP = '2026-12-17T00:05:02.000Z'

// 翻译结果里与本次运行时刻或机器相关的字段，不进入快照。
const VOLATILE_KEYS = new Set([
  'ts', 'contextSampleAt', 'liveDurationMs', 'sampledAt', 'collectedAt', 'emittedAt',
])

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

function readJson(relative) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, relative), 'utf8'))
}

/** 逐行读取 JSONL：去掉行尾的 CR 与空行（部分录制是 CRLF，或以空行结尾）。 */
function readJsonl(file) {
  return fs.readFileSync(file, 'utf8').split('\n').map(line => line.trim()).filter(Boolean)
}

function listFiles(dir) {
  const out = []
  if (!fs.existsSync(dir)) return out
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...listFiles(full))
    else out.push(full)
  }
  return out
}

function scrub(value, key = '') {
  if (Array.isArray(value)) return value.map(item => scrub(item))
  if (value && typeof value === 'object') {
    const out = {}
    for (const [name, item] of Object.entries(value)) {
      if (VOLATILE_KEYS.has(name)) continue
      out[name] = scrub(item, name)
    }
    return out
  }
  if (typeof value === 'string') return value.split(FIXTURE_CWD).join('<CWD>').split(FIXTURE_CWD.replace(/\\/g, '/')).join('<CWD>')
  if (typeof value === 'number' && !Number.isFinite(value)) return String(value)
  return value
}

// ---------------------------------------------------------------------------
// 四家翻译层
// ---------------------------------------------------------------------------

function translateClaude() {
  const claudeMetrics = require(path.join(ROOT, 'packages/agent/electron/claudeMetrics.js'))
  const claudeAgent = require(path.join(ROOT, 'packages/agent/electron/claudeAgent.js')).__test__
  const claudeHistory = require(path.join(ROOT, 'packages/agent/electron/claude/historyReader.js'))
  const homeMetrics = require(path.join(ROOT, 'packages/agent/electron/homeMetrics.js')).__test__
  const m = claudeMetrics.__test__
  // 与 tests/claude-context-usage.test.cjs 的收尾用例一致：不采用用户配置的自动压缩窗口，
  // 上下文窗口只来自模型窗口表。
  m.setConfiguredAutoCompactWindowForTest(null)
  const { samples, compactBoundary } = readJson('tests/fixtures/claude/usage-samples.json')

  const out = {
    samples: samples.map(sample => {
      const normalized = m.normalizeClaudeUsageForUi(sample.usage, sample.model)
      return {
        id: sample.id,
        normalized,
        systemContext: m.getClaudeSystemContextUsageFromData(sample.usage),
        contextEstimate: m.getClaudeContextEstimateFromNormalizedUsage(normalized),
        contextWindow: m.getContextWindowForModel(sample.model),
        sdkLive: claudeAgent.extractClaudeLiveUsageMetricsFromSdkMessage({ timestamp: SDK_TIMESTAMP, message: { model: sample.model, usage: sample.usage } }),
        finalResult: claudeAgent.buildClaudeFinalTurnMetricsFromResultUsage(sample.usage, sample.model),
      }
    }),
    compactBoundary: claudeAgent.extractClaudeCompactBoundaryMetricsFromSdkMessage(compactBoundary.sdkMessage, compactBoundary.model),
  }

  const lines = readJsonl(path.join(FIXTURES, 'claude', 'transcript-baseline.jsonl'))
  const entries = lines.map(line => JSON.parse(line))
  const messages = entries.map(entry => ({ role: entry.type === 'assistant' ? 'assistant' : entry.type, _source_type: entry.type }))
  claudeHistory.annotateClaudeHistoryMessagesWithTurnTokens(messages, entries)
  out.transcript = {
    home: homeMetrics.parseClaudeLines(lines),
    homeCost: homeMetrics.estimateClaudeCost ? homeMetrics.estimateClaudeCost(homeMetrics.parseClaudeLines(lines)) : null,
    session: m.collectClaudeTokenMetricsFromLines(lines),
    turnTokensPerMessage: messages.map(message => message._turnTokens === undefined ? null : message._turnTokens),
    resultTurnTokens: claudeHistory.buildClaudeHistoryTurnTokensFromEntry(entries[entries.length - 1]),
  }
  return out
}

function translateCodex() {
  const codexAgent = require(path.join(ROOT, 'packages/agent/electron/codexAgent.js')).__test__
  const homeMetrics = require(path.join(ROOT, 'packages/agent/electron/homeMetrics.js')).__test__
  const { samples } = readJson('tests/fixtures/codex/token-count-samples.json')
  const out = {
    samples: samples.map(sample => ({
      id: sample.id,
      normalized: sample.usage ? codexAgent.normalizeCodexUsage(sample.usage) : null,
      live: sample.payload ? codexAgent.buildCodexMetricsFromTokenCountPayload(sample.payload, sample.options) : null,
      perTurn: sample.liveSnapshot !== undefined ? codexAgent.buildCodexPerTurnTokens(sample.liveSnapshot, sample.usage) : null,
      final: sample.terminal ? codexAgent.buildCodexFinalTurnMetricsFromTerminalUsage(sample.terminal, sample.options) : null,
    })),
  }
  const lines = readJsonl(path.join(FIXTURES, 'codex', 'rollout-baseline.jsonl'))
  const home = homeMetrics.parseCodexLines(lines)
  out.rollout = {
    home,
    homeCost: homeMetrics.estimateCodexCost ? homeMetrics.estimateCodexCost(home) : null,
  }
  return out
}

function translateWorkbuddy() {
  const { createCodebuddyStreamTransformer } = require(path.join(ROOT, 'packages/agent/electron/codebuddy/streamTransform.js'))
  const out = {}
  for (const file of listFiles(path.join(FIXTURES, 'codebuddy')).filter(name => name.endsWith('.jsonl'))) {
    const metrics = []
    const transformer = createCodebuddyStreamTransformer({ onEvent: () => {}, onMetrics: sample => metrics.push(sample) })
    for (const line of readJsonl(file)) transformer.write(JSON.parse(line))
    out[path.basename(file)] = { samples: metrics.length, metrics }
  }
  return out
}

function translateAntigravity() {
  const { createAcpSessionTransformer } = require(path.join(ROOT, 'packages/agent/electron/antigravity/acpSessionTransform.js'))
  const load = name => readJson(`tests/fixtures/antigravity/${name}`)
  const collector = () => {
    const metrics = []
    const transformer = createAcpSessionTransformer({ onEvent: () => {}, onMetrics: (sample, meta) => metrics.push({ sample, ...meta }) })
    return { metrics, transformer }
  }
  const out = {}

  const multiturn = load('multiturn.json')
  {
    const { metrics, transformer } = collector()
    for (const turn of multiturn.turns) {
      for (const update of turn.updates) transformer.write({ sessionId: multiturn.sessionId, update, phase: 'live' })
      transformer.complete(turn.response.result, { sessionId: multiturn.sessionId })
    }
    out.multiturn = metrics
  }

  const tools = load('tools-permissions.json')
  {
    const { metrics, transformer } = collector()
    for (const result of Object.values(tools.results)) for (const update of result.updates) transformer.write(update)
    out['tools-permissions'] = metrics
  }

  const modes = load('modes-models.json')
  {
    const { metrics, transformer } = collector()
    for (const call of modes.calls) for (const update of call.updatesAfter || []) transformer.write({ sessionId: call.params.sessionId, update, phase: 'live' })
    out['modes-models'] = metrics
  }

  const replay = load('load-list.json')
  {
    const loadCall = replay.calls.find(call => call.method === 'session/load' && call.updatesAfter.length)
    const { metrics, transformer } = collector()
    transformer.beginReplay()
    for (const update of loadCall.updatesAfter) transformer.write({ sessionId: replay.a1SessionId, update, replay: true, phase: 'replay' })
    out['load-list'] = metrics
  }
  return out
}

const TRANSLATORS = {
  claude: translateClaude,
  codex: translateCodex,
  workbuddy: translateWorkbuddy,
  antigravity: translateAntigravity,
}

// ---------------------------------------------------------------------------
// 阶段 3 第 5 步（K.3.3）：Home 首页口径的基线快照
// ---------------------------------------------------------------------------
// 每家把官方样本装进隔离 HOME 的官方目录布局，把“今天”固定在样本覆盖的那一天（Asia/Shanghai），
// 走真实的 homeMetrics.getTodayStats() / getTokenTrend(7) 入口，结果整份落进
// expected/home/<provider>.json。样本文件的 mtime 也设成该日中午：getTodayStats 按文件 mtime 的
// 本地日期筛“今天”，这样结果与机器时区、运行时刻无关。
const HOME_SNAPSHOTS = [
  {
    provider: 'claude',
    fixture: 'tests/fixtures/claude/transcript-baseline.jsonl',
    installedAs: '.claude/projects/C--mindcraft-baseline-project/transcript-baseline.jsonl',
    today: '2026-12-17',
    nowIso: '2026-12-17T12:00:00+08:00',
    nowMs: Date.UTC(2026, 11, 17, 4, 0, 0),
  },
  {
    provider: 'codex',
    fixture: 'tests/fixtures/codex/rollout-baseline.jsonl',
    installedAs: '.codex/sessions/2026/12/17/rollout-baseline.jsonl',
    today: '2026-12-17',
    nowIso: '2026-12-17T12:00:00+08:00',
    nowMs: Date.UTC(2026, 11, 17, 4, 0, 0),
  },
  {
    provider: 'workbuddy',
    fixture: 'tests/fixtures/codebuddy/transcript-workbuddy-home.jsonl',
    installedAs: '.codebuddy/projects/C--mindcraft-baseline-project/transcript-workbuddy-home.jsonl',
    today: '2026-12-19',
    nowIso: '2026-12-19T12:00:00+08:00',
    nowMs: Date.UTC(2026, 11, 19, 4, 0, 0),
  },
  {
    provider: 'antigravity',
    fixture: 'tests/fixtures/antigravity/transcript-full.jsonl',
    installedAs: '.gemini/antigravity-cli/brain/baseline-session-0001/.system_generated/logs/transcript_full.jsonl',
    today: '2026-12-15',
    nowIso: '2026-12-15T12:00:00+08:00',
    nowMs: Date.UTC(2026, 11, 15, 4, 0, 0),
  },
]

async function buildHomeSnapshot(spec) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), `mindcraft-home-snapshot-${spec.provider}-`))
  const realHomedir = os.homedir
  const RealDate = global.Date
  const envBefore = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, TZ: process.env.TZ }
  const homeMetricsPath = require.resolve(path.join(ROOT, 'packages/agent/electron/homeMetrics.js'))
  try {
    process.env.HOME = home
    process.env.USERPROFILE = home
    process.env.TZ = 'Asia/Shanghai'
    os.homedir = () => home
    const target = path.join(home, spec.installedAs)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.copyFileSync(path.join(ROOT, spec.fixture), target)
    const seconds = spec.nowMs / 1000
    fs.utimesSync(target, seconds, seconds)
    const fixedNow = spec.nowMs
    class FixedDate extends RealDate {
      constructor(...args) { super(...(args.length ? args : [fixedNow])) }
      static now() { return fixedNow }
    }
    global.Date = FixedDate
    delete require.cache[homeMetricsPath]
    const homeMetrics = require(homeMetricsPath)
    homeMetrics.__test__.resetDateScanStateForTest()
    const todayStats = await homeMetrics.getTodayStats()
    const trend = await homeMetrics.getTokenTrend(7)
    return {
      provider: spec.provider,
      fixture: spec.fixture,
      installedAs: spec.installedAs,
      today: spec.today,
      now: spec.nowIso,
      todayStats,
      trend,
    }
  } finally {
    global.Date = RealDate
    os.homedir = realHomedir
    for (const key of ['HOME', 'USERPROFILE', 'TZ']) {
      if (envBefore[key] === undefined) delete process.env[key]
      else process.env[key] = envBefore[key]
    }
    delete require.cache[homeMetricsPath]
    fs.rmSync(home, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------------------
// 基线文件的读写
// ---------------------------------------------------------------------------

function classify(provider, relative) {
  if (provider === 'claude' || provider === 'codex') {
    return /baseline\.jsonl$/.test(relative) ? 'synthetic' : 'shared-inline-sample'
  }
  return FIXTURE_DIRS[provider]
}

function buildLock() {
  const files = {}
  for (const provider of Object.keys(FIXTURE_DIRS)) {
    for (const file of listFiles(path.join(FIXTURES, provider))) {
      const relative = path.relative(ROOT, file).split(path.sep).join('/')
      files[relative] = { provider, kind: classify(provider, relative), bytes: fs.statSync(file).size, sha256: sha256(file) }
    }
  }
  // 阶段 3（K.3.1）：主进程推给渲染端的真实 AGENT_METRICS 载荷序列（tests/baseline/metrics/payloads/），
  // 与翻译层的样本一样进内容锁。provider 取文件名。
  for (const file of listFiles(PAYLOAD_DIR).filter(name => name.endsWith('.jsonl'))) {
    const relative = path.relative(ROOT, file).split(path.sep).join('/')
    files[relative] = { provider: path.basename(file, '.jsonl'), kind: 'real-payload-recording', bytes: fs.statSync(file).size, sha256: sha256(file) }
  }
  // 阶段 3 第 5 步（K.3.3）：四家 Home 首页快照（expected/home/<provider>.json）也进内容锁。
  for (const file of listFiles(path.join(BASELINE, 'expected', 'home')).filter(name => name.endsWith('.json'))) {
    const relative = path.relative(ROOT, file).split(path.sep).join('/')
    files[relative] = { provider: path.basename(file, '.json'), kind: 'home-snapshot', bytes: fs.statSync(file).size, sha256: sha256(file) }
  }
  return { schema: 1, note: 'Metrics 样本文件的内容锁。任何改动都意味着样本变了：需要同步更新 expected/*.json 并说明原因。', files }
}

function writeBaseline(relative, value) {
  const file = path.join(BASELINE, relative)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
}

function sameText(actualText, expectedText, label) {
  if (actualText === expectedText) return true
  const actualLines = actualText.split('\n')
  const expectedLines = expectedText.split('\n')
  let index = 0
  while (index < actualLines.length && index < expectedLines.length && actualLines[index] === expectedLines[index]) index += 1
  assert.fail(`${label} 与基线不一致，第一处差异在第 ${index + 1} 行：
  期望: ${expectedLines[index] ?? '<文件结束>'}
  实际: ${actualLines[index] ?? '<文件结束>'}
若有意更新：UPDATE_METRICS_BASELINE=1 node --test tests/metrics-baseline.test.cjs`)
}

// ---------------------------------------------------------------------------
// 用例
// ---------------------------------------------------------------------------

for (const [provider, translate] of Object.entries(TRANSLATORS)) {
  test(`${provider}：翻译层对全部样本的输出与预期快照一致`, () => {
    const actual = scrub(translate())
    const text = JSON.stringify(actual, null, 2)
    if (UPDATE) {
      writeBaseline(`expected/${provider}.json`, actual)
      return
    }
    const expectedFile = path.join(BASELINE, 'expected', `${provider}.json`)
    assert.ok(fs.existsSync(expectedFile), `缺少 ${provider} 的预期快照；先用 UPDATE_METRICS_BASELINE=1 生成`)
    sameText(`${text}\n`, fs.readFileSync(expectedFile, 'utf8'), `${provider} 预期快照`)
  })
}

for (const spec of HOME_SNAPSHOTS) {
  test(`Home 首页快照（${spec.provider}）：隔离 HOME 下 getTodayStats / getTokenTrend(7) 与预期一致`, async () => {
    const actual = await buildHomeSnapshot(spec)
    assert.equal(actual.trend[actual.trend.length - 1].dateFull, spec.today, '固定“今天”或 Asia/Shanghai 时区没有生效')
    const text = JSON.stringify(actual, null, 2)
    if (UPDATE) {
      writeBaseline(`expected/home/${spec.provider}.json`, actual)
      return
    }
    const expectedFile = path.join(BASELINE, 'expected', 'home', `${spec.provider}.json`)
    assert.ok(fs.existsSync(expectedFile), `缺少 ${spec.provider} 的 Home 快照；先用 UPDATE_METRICS_BASELINE=1 生成`)
    sameText(`${text}\n`, fs.readFileSync(expectedFile, 'utf8'), `${spec.provider} Home 快照`)
  })
}

test('Metrics 样本文件的内容锁与磁盘一致', () => {
  const lockFile = path.join(BASELINE, 'fixtures-lock.json')
  const actual = buildLock()
  if (UPDATE) {
    writeBaseline('fixtures-lock.json', actual)
    return
  }
  assert.ok(fs.existsSync(lockFile), '缺少 tests/baseline/metrics/fixtures-lock.json；先用 UPDATE_METRICS_BASELINE=1 生成')
  const locked = JSON.parse(fs.readFileSync(lockFile, 'utf8'))
  assert.deepEqual(Object.keys(actual.files).sort(), Object.keys(locked.files).sort(), '样本文件集合变了（新增或删除了文件）')
  for (const [relative, entry] of Object.entries(locked.files)) {
    assert.equal(actual.files[relative].sha256, entry.sha256, `${relative} 的内容变了`)
    assert.equal(actual.files[relative].kind, entry.kind, `${relative} 的来源分类变了`)
  }
})

test('Claude / Codex 的基线 transcript 与 UI 基线种子出自同一构造函数', () => {
  const claude = buildClaudeTranscriptLines({ cwd: FIXTURE_CWD, t0: CLAUDE_T0 }).map(line => JSON.stringify(line)).join('\n') + '\n'
  const codex = buildCodexRolloutLines({ cwd: FIXTURE_CWD, t0: CODEX_T0 }).map(line => JSON.stringify(line)).join('\n') + '\n'
  assert.equal(fs.readFileSync(path.join(FIXTURES, 'claude', 'transcript-baseline.jsonl'), 'utf8'), claude)
  assert.equal(fs.readFileSync(path.join(FIXTURES, 'codex', 'rollout-baseline.jsonl'), 'utf8'), codex)
})

test('Home 汇总基线：两条合成会话之和为 输入 2172 / 输出 274 / 缓存 3524', () => {
  // 与真实 Electron 首页“当日汇总”显示的 2.2K / 274 / 3.5K 对账（见 tests/e2e/capture-ui-baseline.cjs 的 home 截图事实）。
  const homeMetrics = require(path.join(ROOT, 'packages/agent/electron/homeMetrics.js')).__test__
  const claude = homeMetrics.parseClaudeLines(readJsonl(path.join(FIXTURES, 'claude', 'transcript-baseline.jsonl')))
  const codex = homeMetrics.parseCodexLines(readJsonl(path.join(FIXTURES, 'codex', 'rollout-baseline.jsonl')))
  const pick = (value, keys) => Object.fromEntries(keys.map(key => [key, value[key]]))
  const keys = ['input', 'output', 'cacheRead', 'cacheCreation']
  assert.deepEqual({ claude: pick(claude, keys), codex: pick(codex, keys) }, {
    claude: { input: 1772, output: 124, cacheRead: 2724, cacheCreation: 1500 },
    codex: { input: 400, output: 150, cacheRead: 800, cacheCreation: 0 },
  })
  assert.deepEqual(
    { input: claude.input + codex.input, output: claude.output + codex.output, cacheRead: claude.cacheRead + codex.cacheRead },
    { input: 2172, output: 274, cacheRead: 3524 },
  )
})
