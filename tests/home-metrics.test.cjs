const assert = require('assert')

const {
  __test__,
  getTodayStats,
  getTokenTrend,
  getRecentProject,
  invalidateRecentProjectCache,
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

async function runRecentProjectFourProvidersAndEmptyFilterTest() {
  const fs = require('fs')
  const os = require('os')
  const path = require('path')

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-home-recent-'))
  const home = path.join(tmpRoot, 'home')
  const userData = path.join(tmpRoot, 'userData')
  fs.mkdirSync(home, { recursive: true })
  fs.mkdirSync(userData, { recursive: true })

  const realHomedir = os.homedir
  const electronId = require.resolve('electron')
  const prevElectronCache = require.cache[electronId]
  os.homedir = () => home
  require.cache[electronId] = {
    id: electronId,
    filename: electronId,
    loaded: true,
    exports: { app: { getPath: (name) => (name === 'userData' ? userData : tmpRoot) } },
  }

  try {
    invalidateRecentProjectCache()
    const baseTs = Date.parse('2026-12-23T08:00:00.000Z')

    // 1. Claude Code
    fs.writeFileSync(path.join(userData, 'claude-panel-state.json'), JSON.stringify({
      projects: [{
        id: 'proj-1',
        name: '新项目',
        cwd: 'D:\\workspace\\claude-service',
        chats: [
          {
            id: 'chat-cc-1',
            name: '重构鉴权中间件',
            cliSessionId: 'cc-uuid-1',
            updatedAt: baseTs + 1000,
            messages: [],
          },
          // 空占位新建会话（时间戳最新，但既无 cliSessionId / filePath，也无消息）：必须被过滤
          {
            id: 'chat-cc-empty',
            name: '新对话',
            sessionId: 'session-chat-cc-empty-999',
            createdAt: baseTs + 999000,
            messages: [],
          },
        ],
      }],
    }))

    // 2. GPT Codex
    const { getCodexPanelStatePaths } = require('../packages/agent/electron/codexPanelStatePaths')
    const codexStatePath = getCodexPanelStatePaths({ userDataDir: userData }).primary
    fs.mkdirSync(path.dirname(codexStatePath), { recursive: true })
    fs.writeFileSync(codexStatePath, JSON.stringify({
      projects: [{
        id: 'proj-1',
        name: '新项目',
        cwd: 'D:\\workspace\\codex-engine',
        chats: [{
          id: 'chat-cdx-1',
          name: '优化流式差分',
          cliSessionId: 'cdx-uuid-1',
          updatedAt: baseTs + 2000,
          messages: [],
        }],
      }],
    }))

    // 3. WorkBuddy
    const wbStatePath = path.join(userData, 'codebuddy', 'panel-state.json')
    fs.mkdirSync(path.dirname(wbStatePath), { recursive: true })
    fs.writeFileSync(wbStatePath, JSON.stringify({
      projects: [{
        id: 'proj-1',
        name: '新项目',
        cwd: 'D:\\workspace\\workbuddy-app',
        chats: [
          {
            id: 'chat-wb-1',
            name: '接入额度查询',
            cliSessionId: 'wb-uuid-1',
            updatedAt: baseTs + 3000,
            messages: [],
          },
          {
            id: 'chat-wb-empty',
            name: 'New Chat',
            sessionId: 'codebuddy-session-empty',
            createdAt: baseTs + 888000,
            messages: [],
          },
        ],
      }],
    }))

    // 4. Antigravity
    const agyStatePath = path.join(userData, 'antigravity', 'panel-state.json')
    fs.mkdirSync(path.dirname(agyStatePath), { recursive: true })
    fs.writeFileSync(agyStatePath, JSON.stringify({
      projects: [{
        id: 'proj-1',
        name: '新项目',
        cwd: 'D:\\workspace\\antigravity-core\\',
        chats: [
          {
            id: 'chat-agy-1',
            name: '修复左侧栏会话容量显示',
            cliSessionId: 'agy-uuid-1',
            updatedAt: baseTs + 4000,
            messages: [],
          },
          {
            id: 'chat-agy-empty',
            name: '新对话',
            sessionId: 'antigravity-session-chat-1',
            createdAt: baseTs + 777000,
            messages: [],
            inputHistory: [],
          },
        ],
      }],
    }))

    const recent = getRecentProject()
    assert.equal(recent.hasRecent, true)
    assert.equal(recent.projects.length, 4, '4 家真实会话均应聚合且 3 个空壳新对话全部被过滤')
    assert.deepStrictEqual(
      recent.projects.map(item => ({
        agentType: item.agentType,
        agentName: item.agentName,
        projectName: item.projectName,
        chatName: item.chatName,
        projectId: item.projectId,
        chatId: item.chatId,
        sessionId: item.sessionId,
      })),
      [
        {
          agentType: 'antigravity',
          agentName: 'Antigravity',
          projectName: 'antigravity-core',
          chatName: '修复左侧栏会话容量显示',
          projectId: 'proj-1',
          chatId: 'chat-agy-1',
          sessionId: 'agy-uuid-1',
        },
        {
          agentType: 'codeBuddy',
          agentName: 'WorkBuddy',
          projectName: 'workbuddy-app',
          chatName: '接入额度查询',
          projectId: 'proj-1',
          chatId: 'chat-wb-1',
          sessionId: 'wb-uuid-1',
        },
        {
          agentType: 'codex',
          agentName: 'GPT Codex',
          projectName: 'codex-engine',
          chatName: '优化流式差分',
          projectId: 'proj-1',
          chatId: 'chat-cdx-1',
          sessionId: 'cdx-uuid-1',
        },
        {
          agentType: 'claudeCode',
          agentName: 'Claude Code',
          projectName: 'claude-service',
          chatName: '重构鉴权中间件',
          projectId: 'proj-1',
          chatId: 'chat-cc-1',
          sessionId: 'cc-uuid-1',
        },
      ],
    )
    // 四家配色必须彼此区分
    const colors = new Set(recent.projects.map(item => item.agentColor))
    assert.equal(colors.size, 4, '四家智能体徽标配色应清晰区分')
  } finally {
    os.homedir = realHomedir
    if (prevElectronCache) require.cache[electronId] = prevElectronCache
    else delete require.cache[electronId]
    invalidateRecentProjectCache()
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
}

async function runSimpleChatAndSideAskHomeStatsTest() {
  const fs = require('fs')
  const os = require('os')
  const path = require('path')
  const jsonlScan = require('../packages/agent/electron/shared/jsonlScan')
  const { writeMessages } = require('../packages/agent/electron/chat/chatMessageFiles')

  const dayStart = new Date()
  dayStart.setHours(0, 0, 0, 0)
  if (dayStart.getTime() + 24 * 3600000 - Date.now() < 3 * 60000) {
    console.log('home metrics: simple-chat stats test skipped (too close to midnight)')
    return
  }

  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-home-simple-chat-'))
  const realHomedir = os.homedir
  os.homedir = () => home
  const userData = path.join(home, '.mindcraft-agent', 'userData')

  try {
    const todayTs = dayStart.getTime() + 2 * 3600000
    const yesterdayTs = dayStart.getTime() - 12 * 3600000

    // 线程 1：跨昨天与今天的多轮轻量对话（_turnTokens.inputTokens 已含 cacheCreationTokens，严禁二次叠加）
    writeMessages(userData, 'thread-direct-1', [
      { role: 'user', content: [{ type: 'text', text: '昨天的提问' }] },
      {
        role: 'assistant',
        content: [{ type: 'text', text: '昨天的回答' }],
        _turnTokens: {
          inputTokens: 500,
          outputTokens: 120,
          cacheReadTokens: 200,
          cacheCreationTokens: 80,
          durationMs: 1200,
          completedAt: yesterdayTs,
        },
      },
      { role: 'user', content: [{ type: 'text', text: '今天的追问' }] },
      {
        role: 'assistant',
        content: [{ type: 'text', text: '今天的回答' }],
        _turnTokens: {
          inputTokens: 1500,
          outputTokens: 300,
          cacheReadTokens: 900,
          cacheCreationTokens: 250,
          durationMs: 1800,
          completedAt: todayTs,
        },
      },
    ])

    // 线程 2：项目「单独问」(Side Ask) 会话，同样落在 simple-chat/threads/<id>/messages.jsonl
    writeMessages(userData, 'thread-sideask-1', [
      { role: 'user', content: [{ type: 'text', text: '单独问一下这段正则' }] },
      {
        role: 'assistant',
        content: [{ type: 'text', text: '解释如下' }],
        _turnTokens: {
          inputTokens: 400,
          outputTokens: 90,
          cacheReadTokens: 100,
          cacheCreationTokens: 0,
          durationMs: 900,
          completedAt: todayTs + 60000,
        },
      },
    ])

    __test__.resetDateScanStateForTest()
    const today = await getTodayStats()
    // 4 家 CLI provider 独立字段保持全 0 不受污染
    assert.equal(today.claude.inputTokens, 0)
    assert.equal(today.codex.inputTokens, 0)
    assert.equal(today.antigravity.inputTokens, 0)
    assert.equal(today.codebuddy.inputTokens, 0)
    // combined 精确计入今天的两条直连回复（1500 + 400 = 1900，不重复加 250 cacheCreation；昨天的 500 不串入今天）
    assert.deepStrictEqual(today.combined, {
      inputTokens: 1900,
      outputTokens: 390,
      cacheReadTokens: 1000,
      cacheCreationTokens: 250,
      costUsd: 0,
    })

    const trend = await getTokenTrend(7)
    assert.equal(trend.length, 7)
    const yesterdayRow = trend[trend.length - 2]
    const todayRow = trend[trend.length - 1]
    assert.deepStrictEqual(
      { totalInput: yesterdayRow.totalInput, totalOutput: yesterdayRow.totalOutput, totalCache: yesterdayRow.totalCache },
      { totalInput: 500, totalOutput: 120, totalCache: 200 },
    )
    assert.deepStrictEqual(
      { totalInput: todayRow.totalInput, totalOutput: todayRow.totalOutput, totalCache: todayRow.totalCache },
      { totalInput: 1900, totalOutput: 390, totalCache: 1000 },
    )
    // 趋势行不注入未登记的私有字段，确保既有 deepEqual 契约稳定
    assert.equal('_simpleChatInput' in todayRow, false)

    // 缓存命中校验：(size, mtimeMs) 未变化时零磁盘字节读取
    jsonlScan.takeReadBytesForTest()
    const cachedToday = await getTodayStats()
    assert.deepStrictEqual(cachedToday.combined, today.combined)
    assert.equal(jsonlScan.takeReadBytesForTest(), 0, '未变更的 simple-chat JSONL 命中缓存时不得重读磁盘')

    // 模拟「重新生成」(writeMessages 整文件原子覆盖写)：旧的 90 output 被替换为 210 output，不重复累加旧轮次
    const sideAskFile = path.join(userData, 'simple-chat', 'threads', 'thread-sideask-1', 'messages.jsonl')
    writeMessages(userData, 'thread-sideask-1', [
      { role: 'user', content: [{ type: 'text', text: '单独问一下这段正则' }] },
      {
        role: 'assistant',
        content: [{ type: 'text', text: '重新生成后的更详细解释……' }],
        _turnTokens: {
          inputTokens: 420,
          outputTokens: 210,
          cacheReadTokens: 110,
          cacheCreationTokens: 0,
          durationMs: 1100,
          completedAt: todayTs + 120000,
        },
      },
    ])
    const futureSec = (Date.now() + 2000) / 1000
    fs.utimesSync(sideAskFile, futureSec, futureSec)

    const updatedToday = await getTodayStats()
    assert.deepStrictEqual(updatedToday.combined, {
      inputTokens: 1920,
      outputTokens: 510,
      cacheReadTokens: 1010,
      cacheCreationTokens: 250,
      costUsd: 0,
    })
    // getTodayStats 发现当日 combined 变化后自动失效 _trendCache，紧随的 getTokenTrend 立即拿到最新趋势
    const updatedTrend = await getTokenTrend(7)
    assert.equal(updatedTrend[updatedTrend.length - 1].totalOutput, 510)
  } finally {
    os.homedir = realHomedir
    __test__.resetDateScanStateForTest()
    fs.rmSync(home, { recursive: true, force: true })
  }
}

function runAntigravityUsageCandidateRangeBoundedTest() {
  const { getProvider } = require('../packages/agent/electron/providers')
  const agy = getProvider('antigravity')
  const isCandidate = agy.homeMetrics.transcript.isUsageCandidate
  const line1 = JSON.stringify({ type: 'USER_INPUT', content: 'hello' })
  const line2 = JSON.stringify({ type: 'PLANNER_RESPONSE', usage: { input_tokens: 10, output_tokens: 5 } })
  const buf = Buffer.from(`${line1}\n${line2}\n`, 'utf8')
  const line1End = Buffer.byteLength(line1, 'utf8')
  assert.equal(isCandidate(buf, 0, line1End), false, 'isUsageCandidate 不得越过行尾 e 误匹配后续行的 token 关键字')
  assert.equal(isCandidate(buf, line1End + 1, buf.length - 1), true)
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
  await runRecentProjectFourProvidersAndEmptyFilterTest()
  await runSimpleChatAndSideAskHomeStatsTest()
  runAntigravityUsageCandidateRangeBoundedTest()
  console.log('home metrics tests passed')
}

run().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
