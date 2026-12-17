const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')

const {
  __test__,
} = require('../packages/agent/electron/claudeAgent.js')

function runDonePayloadDefaultReasonTest() {
  const payload = __test__.buildClaudeAgentDonePayload({
    sessionId: 'sess-1',
    cliSessionId: 'cli-1',
    filePath: 'D:/sessions/cli-1.jsonl',
  })

  assert.deepEqual(payload, {
    sessionId: 'sess-1',
    cliSessionId: 'cli-1',
    filePath: 'D:/sessions/cli-1.jsonl',
    reason: 'completed',
  })
}

function runSdkSessionIdentityUsesOnlySessionIdTest() {
  assert.equal(__test__.getClaudeSdkSessionId({
    uuid: 'message-uuid',
    session_id: 'session-uuid',
  }), 'session-uuid')
  assert.equal(__test__.getClaudeSdkSessionId({ uuid: 'message-uuid' }), '')
}

function runSdkSessionIdentityRejectsResumeRolloverTest() {
  assert.deepEqual(__test__.validateClaudeSessionIdentity({
    expectedSessionId: 'session-original',
    currentSessionId: 'session-original',
    incomingSessionId: 'session-original',
  }), { ok: true, sessionId: 'session-original' })

  const mismatch = __test__.validateClaudeSessionIdentity({
    expectedSessionId: 'session-original',
    currentSessionId: 'session-original',
    incomingSessionId: 'session-branch',
  })
  assert.equal(mismatch.ok, false)
  assert.match(mismatch.error, /different Claude session/)
}

function runScanSummaryKeepsOnlyActiveClaudeHeadTest() {
  const record = {
    chatKey: 'session-chat-stable',
    provider: {
      cliSessionId: 'session-active',
      filePath: 'D:/sessions/session-active.jsonl',
      source: 'runtime',
      resumeAllowed: true,
    },
  }
  assert.equal(__test__.mergeActiveClaudeScanSummary({
    cliSessionId: 'session-superseded',
    filePath: 'D:/sessions/session-superseded.jsonl',
  }, record), null)

  const active = __test__.mergeActiveClaudeScanSummary({
    cliSessionId: 'session-active',
    filePath: 'D:/sessions/session-active.jsonl',
  }, record)
  assert.equal(active.chatKey, 'session-chat-stable')
  assert.equal(active.cliSessionId, 'session-active')
}

function runDonePayloadFallbackPathTest() {
  const payload = __test__.buildClaudeAgentDonePayload({
    sessionId: 'sess-2',
    cliSessionId: '11111111-1111-1111-1111-111111111111',
    cwd: 'D:/repo/demo',
  })

  assert.equal(payload.sessionId, 'sess-2')
  assert.equal(payload.cliSessionId, '11111111-1111-1111-1111-111111111111')
  // 回退路径 = 当前用户目录下的官方 projects 目录，不依赖某一台机器的用户名。
  const fileName = '11111111-1111-1111-1111-111111111111.jsonl'
  assert.equal(payload.filePath, path.join(__test__.getClaudeProjectsRootDir('D:/repo/demo'), fileName))
  assert.equal(path.dirname(payload.filePath), path.join(os.homedir(), '.claude', 'projects', path.basename(path.dirname(payload.filePath))))
  if (process.platform === 'win32') {
    assert.equal(payload.filePath, path.join(os.homedir(), '.claude', 'projects', 'D--repo-demo', fileName))
  }
  assert.equal(payload.reason, 'completed')
}

function runDonePayloadExplicitReasonTest() {
  const payload = __test__.buildClaudeAgentDonePayload({
    sessionId: 'sess-3',
    reason: 'aborted',
  })

  assert.deepEqual(payload, {
    sessionId: 'sess-3',
    cliSessionId: '',
    filePath: '',
    reason: 'aborted',
  })
}

function runDonePayloadErrorInfoTest() {
  const errorInfo = {
    kind: 'max-turns',
    subtype: 'error_max_turns',
    numTurns: 200,
    message: '达到单轮执行上限',
  }
  const payload = __test__.buildClaudeAgentDonePayload({
    sessionId: 'sess-error', reason: 'failed', errorInfo,
  })
  assert.deepEqual(payload, {
    sessionId: 'sess-error', cliSessionId: '', filePath: '', reason: 'failed', errorInfo,
  })
}

function runDoneReasonResolutionTest() {
  const abortErr = new Error('The operation was aborted')
  abortErr.name = 'AbortError'
  assert.equal(__test__.resolveClaudeDoneReasonFromError(abortErr), 'aborted')
  assert.equal(__test__.resolveClaudeDoneReasonFromError(new Error('unexpected failure')), 'failed')
}

function runDoneReasonFinalizationTest() {
  assert.equal(__test__.finalizeClaudeDoneReason({
    resultReceived: true,
    exitCode: 0,
    fallbackReason: 'interrupted',
  }), 'completed')

  assert.equal(__test__.finalizeClaudeDoneReason({
    resultReceived: false,
    exitCode: 0,
    sessionFileIntegrity: { hasDanglingToolUse: true },
  }), 'interrupted')

  assert.equal(__test__.finalizeClaudeDoneReason({
    resultReceived: false,
    exitCode: 0,
  }), 'interrupted')

  assert.equal(__test__.finalizeClaudeDoneReason({
    resultReceived: false,
    exitCode: -1,
  }), 'failed')

  assert.equal(__test__.finalizeClaudeDoneReason({
    resultReceived: false,
    exitCode: -1,
    fallbackReason: 'aborted',
  }), 'aborted')

  assert.equal(__test__.finalizeClaudeDoneReason({
    resultReceived: false,
    exitCode: 0,
    sessionFileIntegrity: { hasDanglingToolUse: true },
    fallbackReason: 'completed',
  }), 'interrupted')
}

function runJsonlIntegrityFileTest() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-jsonl-integrity-'))
  const filePath = path.join(dir, 'session.jsonl')
  fs.writeFileSync(filePath, [
    JSON.stringify({
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'pwd' } }],
      },
    }),
    '',
  ].join('\n'), 'utf8')

  const integrity = __test__.analyzeClaudeJsonlFileIntegrity(filePath)

  assert.deepEqual(integrity, {
    hasResult: false,
    hasDanglingToolUse: true,
  })

  fs.rmSync(dir, { recursive: true, force: true })
}

function runJsonlIntegrityMultipleToolUseTest() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-jsonl-integrity-multi-'))
  const filePath = path.join(dir, 'session.jsonl')
  fs.writeFileSync(filePath, [
    JSON.stringify({
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [
          { type: 'tool_use', id: 'toolu_done', name: 'Read', input: { file_path: 'a.txt' } },
          { type: 'tool_use', id: 'toolu_open', name: 'Bash', input: { command: 'pytest' } },
        ],
      },
    }),
    JSON.stringify({
      type: 'user',
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'toolu_done', content: 'ok' }],
      },
    }),
    '',
  ].join('\n'), 'utf8')

  const integrity = __test__.analyzeClaudeJsonlFileIntegrity(filePath)

  assert.deepEqual(integrity, {
    hasResult: false,
    hasDanglingToolUse: true,
  })

  fs.rmSync(dir, { recursive: true, force: true })
}

// 完整性检查只看转录尾部（长会话的转录有几百 MB，不能整份读入内存）：
// 从末尾往前配对 tool_use / tool_result，遇到 result 行即停。这里用小分块覆盖跨块配对，
// 并与改动前“整份顺序解析”的结论逐项对比。
function runJsonlIntegrityTailScanTest() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-jsonl-integrity-tail-'))
  const filePath = path.join(dir, 'session.jsonl')
  const toolUse = (id) => JSON.stringify({
    type: 'assistant',
    message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'pwd' } }] },
  })
  const toolResult = (id, size = 2) => JSON.stringify({
    type: 'user',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'x'.repeat(size) }] },
  })
  const resultRow = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'done' })

  // 改动前的整份顺序解析（git HEAD 的 analyzeClaudeJsonlFileIntegrity）
  function wholeFileIntegrity(lines) {
    const openToolUses = new Set()
    let hasResultRow = false
    for (const line of lines) {
      const entry = JSON.parse(line)
      const type = entry?.type || entry?._source_type || ''
      if (type === 'result') {
        hasResultRow = true
        openToolUses.clear()
        continue
      }
      const isAssistantEntry = type === 'assistant' || (type === 'message' && entry?.message?.role === 'assistant')
      const isUserEntry = type === 'user' || (type === 'message' && entry?.message?.role === 'user')
      if (isAssistantEntry && Array.isArray(entry?.message?.content)) {
        for (const block of entry.message.content) {
          if (block?.type === 'tool_use') openToolUses.add(String(block?.id || '').trim())
          if (block?.type === 'tool_result') openToolUses.delete(String(block?.tool_use_id || block?.toolUseId || '').trim())
        }
      }
      if (isUserEntry && Array.isArray(entry?.message?.content)) {
        for (const block of entry.message.content) {
          if (block?.type === 'tool_result') openToolUses.delete(String(block?.tool_use_id || block?.toolUseId || '').trim())
        }
      }
    }
    return { hasResult: hasResultRow, hasDanglingToolUse: openToolUses.size > 0 }
  }

  const cases = {
    // result 行把之前的全部清零；之后有配对、有未配对
    mixed: [
      toolUse('cleared_by_result'),
      toolResult('orphan_result'),
      toolUse('big_1'), toolResult('big_1', 5000),
      resultRow,
      toolUse('done_1'), toolResult('done_1'),
      toolUse('dangling_1'),
      toolUse('done_2'), toolResult('done_2'), toolResult('done_2', 3000),
    ],
    // result 行之后全部配对
    allPairedAfterResult: [
      toolUse('before_result_1'), toolUse('before_result_2'),
      resultRow,
      toolUse('done_1'), toolResult('done_1'), toolUse('done_2'), toolResult('done_2', 2000),
    ],
    // 没有 result 行
    noResult: [toolUse('a'), toolResult('a'), toolUse('b')],
    // 结果先于调用（跨块时处理顺序相反）：整份解析认为是悬挂，尾部配对必须给出相同结论
    reversedOrder: [toolResult('x', 1500), toolUse('x')],
    // 同一条 assistant 行里发起了多个调用，只等到一个结果（已有的多调用用例的尾部版本）
    multipleInOneRow: [
      JSON.stringify({
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [
            { type: 'tool_use', id: 'toolu_done', name: 'Read', input: { file_path: 'a.txt' } },
            { type: 'tool_use', id: 'toolu_open', name: 'Bash', input: { command: 'pytest' } },
          ],
        },
      }),
      toolResult('toolu_done', 800),
    ],
  }

  for (const [name, lines] of Object.entries(cases)) {
    fs.writeFileSync(filePath, `${lines.join('\n')}\n`, 'utf8')
    const expected = wholeFileIntegrity(lines)
    for (const chunkBytes of [undefined, 64, 17]) {
      assert.deepEqual(
        __test__.analyzeClaudeJsonlFileIntegrity(filePath, { chunkBytes }),
        expected,
        `${name} chunk=${chunkBytes}`
      )
    }
  }
  assert.deepEqual(wholeFileIntegrity(cases.mixed), { hasResult: true, hasDanglingToolUse: true })
  assert.deepEqual(wholeFileIntegrity(cases.allPairedAfterResult), { hasResult: true, hasDanglingToolUse: false })
  assert.deepEqual(wholeFileIntegrity(cases.noResult), { hasResult: false, hasDanglingToolUse: true })
  assert.deepEqual(wholeFileIntegrity(cases.reversedOrder), { hasResult: false, hasDanglingToolUse: true })
  assert.deepEqual(wholeFileIntegrity(cases.multipleInOneRow), { hasResult: false, hasDanglingToolUse: true })

  // 更早的、从没等到结果的工具调用在回看范围之外时不再影响判断（与整份解析的唯一差别）
  const staleLines = [
    toolUse('stale_dangling'),
    toolResult('filler_1', 4000), toolResult('filler_2', 4000), toolResult('filler_3', 4000),
    toolUse('done_1'), toolResult('done_1'),
  ]
  fs.writeFileSync(filePath, `${staleLines.join('\n')}\n`, 'utf8')
  assert.deepEqual(wholeFileIntegrity(staleLines), { hasResult: false, hasDanglingToolUse: true })
  assert.deepEqual(
    __test__.analyzeClaudeJsonlFileIntegrity(filePath, { maxBytes: 2000, chunkBytes: 500 }),
    { hasResult: false, hasDanglingToolUse: false },
    '回看范围之外的陈旧未配对调用被忽略'
  )
  assert.deepEqual(
    __test__.analyzeClaudeJsonlFileIntegrity(filePath, { maxBytes: 64 * 1024 * 1024 }),
    { hasResult: false, hasDanglingToolUse: true },
    '回看范围覆盖整份文件时与整份解析相同'
  )

  // 空文件 / 文件不存在
  fs.writeFileSync(filePath, '', 'utf8')
  assert.deepEqual(__test__.analyzeClaudeJsonlFileIntegrity(filePath), { hasResult: false, hasDanglingToolUse: false })
  fs.rmSync(filePath)
  assert.equal(__test__.analyzeClaudeJsonlFileIntegrity(filePath), null)

  fs.rmSync(dir, { recursive: true, force: true })
}

async function runDeleteSessionArtifactsDeletesMetaSidecarTest() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-session-artifacts-'))
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-claude-delete-userdata-'))
  const filePath = path.join(dir, '11111111-1111-1111-1111-111111111111.jsonl')
  const metaPath = path.join(dir, '11111111-1111-1111-1111-111111111111.meta.json')
  fs.writeFileSync(filePath, '{}\n', 'utf8')
  fs.writeFileSync(metaPath, '{"model":"claude-sonnet"}\n', 'utf8')

  __test__.setSessionRegistryOptionsForTest({ userDataDir })
  assert.equal(await __test__.deleteClaudeSessionArtifacts(filePath), true)
  assert.equal(fs.existsSync(filePath), false)
  assert.equal(fs.existsSync(metaPath), false)

  __test__.setSessionRegistryOptionsForTest(null)
  fs.rmSync(userDataDir, { recursive: true, force: true })
  fs.rmSync(dir, { recursive: true, force: true })
}

async function runSessionMetaReadWriteTest() {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-claude-meta-cwd-'))
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-claude-meta-userdata-'))
  const cliSessionId = '22222222-2222-2222-2222-222222222222'
  __test__.setSessionRegistryOptionsForTest({ userDataDir })

  assert.deepEqual(await __test__.writeClaudeSessionMeta(cwd, cliSessionId, {
    model: 'claude-sonnet-4-20250514',
    effort: 'max',
  }, { chatKey: 'chat-key-222' }), { ok: true })

  assert.deepEqual(await __test__.readClaudeSessionMeta(cwd, cliSessionId), {
    model: 'claude-sonnet-4-20250514',
    effort: 'max',
  })

  const metaPath = __test__.buildClaudeAgentDonePayload({ cwd, cliSessionId }).filePath.replace(/\.jsonl$/i, '.meta.json')
  assert.equal(fs.existsSync(metaPath), false)

  __test__.setSessionRegistryOptionsForTest(null)
  fs.rmSync(userDataDir, { recursive: true, force: true })
  fs.rmSync(cwd, { recursive: true, force: true })
}

async function runSessionMetaLegacySidecarFallbackTest() {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-claude-meta-legacy-cwd-'))
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-claude-meta-legacy-userdata-'))
  const cliSessionId = '44444444-4444-4444-4444-444444444444'
  const payload = __test__.buildClaudeAgentDonePayload({ cwd, cliSessionId })
  const metaPath = payload.filePath.replace(/\.jsonl$/i, '.meta.json')
  fs.mkdirSync(path.dirname(metaPath), { recursive: true })
  fs.writeFileSync(metaPath, JSON.stringify({ model: 'legacy-model', effort: 'max' }), 'utf8')
  __test__.setSessionRegistryOptionsForTest({ userDataDir })

  assert.deepEqual(await __test__.readClaudeSessionMeta(cwd, cliSessionId), {
    model: 'legacy-model',
    effort: 'max',
  })

  __test__.setSessionRegistryOptionsForTest(null)
  fs.rmSync(path.dirname(payload.filePath), { recursive: true, force: true })
  fs.rmSync(userDataDir, { recursive: true, force: true })
  fs.rmSync(cwd, { recursive: true, force: true })
}

async function runScanSessionsIncludesMetaTest() {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-claude-scan-cwd-'))
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-claude-scan-userdata-'))
  const cliSessionId = '33333333-3333-3333-3333-333333333333'
  const payload = __test__.buildClaudeAgentDonePayload({ cwd, cliSessionId })
  const projectDir = path.dirname(payload.filePath)
  fs.mkdirSync(projectDir, { recursive: true })
  fs.writeFileSync(payload.filePath, JSON.stringify({
    type: 'user',
    message: { role: 'user', content: 'hello' },
  }) + '\n', 'utf8')
  __test__.setSessionRegistryOptionsForTest({ userDataDir })
  assert.deepEqual(await __test__.writeClaudeSessionMeta(cwd, cliSessionId, {
    model: 'claude-opus-4-20250514',
    effort: 'high',
  }, { chatKey: 'chat-key-333', filePath: payload.filePath }), { ok: true })

  const sessions = await __test__.scanCliSessionsForProject(cwd)
  const session = sessions.find(s => s.cliSessionId === cliSessionId)

  assert.equal(session.model, 'claude-opus-4-20250514')
  assert.equal(session.effort, 'high')

  __test__.setSessionRegistryOptionsForTest(null)
  fs.rmSync(projectDir, { recursive: true, force: true })
  fs.rmSync(userDataDir, { recursive: true, force: true })
  fs.rmSync(cwd, { recursive: true, force: true })
}

async function run() {
  runDonePayloadDefaultReasonTest()
  runSdkSessionIdentityUsesOnlySessionIdTest()
  runSdkSessionIdentityRejectsResumeRolloverTest()
  runScanSummaryKeepsOnlyActiveClaudeHeadTest()
  runDonePayloadFallbackPathTest()
  runDonePayloadExplicitReasonTest()
  runDonePayloadErrorInfoTest()
  runDoneReasonResolutionTest()
  runDoneReasonFinalizationTest()
  runJsonlIntegrityFileTest()
  runJsonlIntegrityMultipleToolUseTest()
  runJsonlIntegrityTailScanTest()
  await runDeleteSessionArtifactsDeletesMetaSidecarTest()
  await runSessionMetaReadWriteTest()
  await runSessionMetaLegacySidecarFallbackTest()
  await runScanSessionsIncludesMetaTest()
  console.log('claude agent done payload tests passed')
}

run()
