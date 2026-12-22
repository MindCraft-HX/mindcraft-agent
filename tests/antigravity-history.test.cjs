'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {
  getAntigravityTranscriptPath,
  readAntigravityHistory,
  readAntigravityHistorySync,
  transcriptRowsToEvents,
  filterAcpSessionsByCwd,
  cleanUserText,
  cleanSystemText,
} = require('../packages/agent/electron/antigravity/historyReader')
const { stripSystemContextTags } = require('../packages/agent/shared/systemContextTags.cjs')

const fixture = path.join(__dirname, 'fixtures', 'antigravity', 'transcript-full.jsonl')

test('history: official transcript maps all four row types, strips wrappers and pairs tools', async () => {
  const sync = readAntigravityHistorySync(fixture)
  const asyncResult = await readAntigravityHistory(fixture)
  assert.deepEqual(asyncResult.events, sync.events)
  const { events } = sync
  assert.equal(events[0].type, 'user')
  assert.equal(events[0].message.content[0].text, '请读取文件 D:\\workspace\\note.txt 的内容，并只复述它的第一行。')
  assert.ok(!JSON.stringify(events[0]).includes('ADDITIONAL_METADATA'))
  assert.ok(events.some(event => event.item?.type === 'reasoning'))
  const tool = events.find(event => event.type === 'item.completed' && event.item.name === 'read_file')
  assert.equal(tool.item.status, 'completed')
  assert.ok(tool.item.aggregated_output.startsWith('Showing lines'))
  assert.ok(!tool.item.aggregated_output.includes('Created At:'))
  assert.ok(events.some(event => event.type === 'assistant' && event.message.content[0].text === 'first line: antigravity tool demo'))
  assert.equal(
    events.some(event => event.type === 'system' && event.subtype === 'notice'),
    false,
    'internal AGY <SYSTEM_MESSAGE> rows must be stripped instead of leaking as system warning cards',
  )
  assert.ok(events.every(event => event._historyReplay === true && event._historySource === 'transcript_full'))
})

test('history: stripSystemContextTags and historyReader suppress real AGY <SYSTEM_MESSAGE> blocks without harming user text', () => {
  const taskCompletionRaw = [
    'The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.',
    '',
    '<SYSTEM_MESSAGE>',
    '[Message] timestamp=2026-12-22T14:49:19Z sender=f406ac95-8556-429c-a8f8-5123899a2c23/task-1012 priority=MESSAGE_PRIORITY_HIGH content=Task id "f406ac95-8556-429c-a8f8-5123899a2c23/task-1012" finished with result:',
    'Duration: 1m6s',
    'Command exited with code 0.',
    'Log: file:///C:/Users/hanso/.gemini/antigravity-cli/brain/f406ac95-8556-429c-a8f8-5123899a2c23/.system_generated/tasks/task-1012.log',
    '</SYSTEM_MESSAGE>',
  ].join('\n')

  const serverRestartRaw = [
    'The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.',
    '',
    '<SYSTEM_MESSAGE>',
    '[Message] timestamp=2026-12-22T14:52:44Z sender=system priority=MESSAGE_PRIORITY_LOW content=[Notice] All your subagents and background tasks have been stopped due to server restart. If you want a subagent to continue working, it needs to be revived by sending it a new message.',
    '</SYSTEM_MESSAGE>',
  ].join('\n')

  const multiConsecutiveBlocks = [
    'The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.',
    '',
    '<SYSTEM_MESSAGE>',
    '[Message] sender=system content=[Notice] Server restart.',
    '</SYSTEM_MESSAGE>',
    '',
    '<SYSTEM_MESSAGE>',
    '[Message] sender=conv/task-298 content=Command exited with code 0.',
    '</SYSTEM_MESSAGE>',
  ].join('\n')

  // 1. Direct stripSystemContextTags checks
  assert.equal(stripSystemContextTags(taskCompletionRaw), '')
  assert.equal(stripSystemContextTags(serverRestartRaw), '')
  assert.equal(stripSystemContextTags(`${serverRestartRaw}\n\n${taskCompletionRaw}`), '')
  assert.equal(stripSystemContextTags(multiConsecutiveBlocks), '')
  assert.equal(stripSystemContextTags(`请继续检查发布结果\n\n${taskCompletionRaw}`), '请继续检查发布结果')
  assert.equal(stripSystemContextTags(`${serverRestartRaw}\n\n请继续检查发布结果`), '请继续检查发布结果')
  assert.equal(
    stripSystemContextTags('请帮我修复 <SYSTEM_MESSAGE> 警告块在重启后露出的问题'),
    '请帮我修复 <SYSTEM_MESSAGE> 警告块在重启后露出的问题',
  )
  // Selective tag mode must not touch SYSTEM_MESSAGE when not selected
  assert.equal(
    stripSystemContextTags(taskCompletionRaw, { tags: ['model_switch'] }),
    taskCompletionRaw,
  )

  // 2. cleanSystemText / cleanUserText checks
  assert.equal(cleanSystemText(taskCompletionRaw), '')
  assert.equal(cleanSystemText(serverRestartRaw), '')
  assert.equal(cleanSystemText('Plain runtime notice without XML wrapper'), 'Plain runtime notice without XML wrapper')

  assert.equal(
    cleanUserText(`<USER_REQUEST>\n帮我查一下 <SYSTEM_MESSAGE> 的日志\n</USER_REQUEST>\n\n${taskCompletionRaw}`),
    '帮我查一下 <SYSTEM_MESSAGE> 的日志',
  )
  assert.equal(cleanUserText(taskCompletionRaw), '')
  assert.equal(cleanUserText(`<USER_REQUEST>   </USER_REQUEST>\n${serverRestartRaw}`), '')
  assert.equal(cleanUserText(`${serverRestartRaw}\n真实用户输入`), '真实用户输入')

  // 3. Full transcriptRowsToEvents replay checks
  const events = transcriptRowsToEvents([
    { step_index: 1, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', status: 'DONE', content: serverRestartRaw },
    { step_index: 2, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', status: 'DONE', content: taskCompletionRaw },
    { step_index: 3, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', status: 'DONE', content: `${serverRestartRaw}\n\n${taskCompletionRaw}` },
    { step_index: 4, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', content: taskCompletionRaw },
    {
      step_index: 5,
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      status: 'DONE',
      content: `${serverRestartRaw}\n<USER_REQUEST>\n重启后帮我排查 <SYSTEM_MESSAGE> 泄漏\n</USER_REQUEST>\n${taskCompletionRaw}`,
    },
    { step_index: 6, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', content: '已定位并修复。' },
  ])

  assert.equal(events.length, 2)
  assert.equal(events[0].type, 'user')
  assert.equal(events[0].message.content[0].text, '重启后帮我排查 <SYSTEM_MESSAGE> 泄漏')
  assert.equal(events[1].type, 'assistant')
  assert.equal(events[1].message.content[0].text, '已定位并修复。')
  assert.equal(events.some(e => e.type === 'system'), false)
  assert.equal(JSON.stringify(events).includes('not actually sent by the user'), false)
})

test('history: media is restored only from the session user_uploaded directory', () => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-history-'))
  const sessionId = '11111111-1111-4111-8111-111111111111'
  const transcript = getAntigravityTranscriptPath(sessionId, { homeDir })
  const uploadDir = path.join(homeDir, '.gemini', 'antigravity-cli', 'brain', sessionId, '.user_uploaded')
  fs.mkdirSync(uploadDir, { recursive: true })
  const sourcePng = path.join(__dirname, 'fixtures', 'codebuddy', 'red16.png')
  const png = path.join(uploadDir, 'red.png')
  fs.copyFileSync(sourcePng, png)
  fs.mkdirSync(path.dirname(transcript), { recursive: true })
  const row = {
    step_index: 0, type: 'USER_INPUT', created_at: '2026-12-15T00:00:00Z',
    content: '<USER_REQUEST>图片是什么颜色？</USER_REQUEST><ADDITIONAL_METADATA>one image</ADDITIONAL_METADATA>',
    media: [{ mime_type: 'image/png', uri: png }],
  }
  fs.writeFileSync(transcript, `${JSON.stringify(row)}\n`)
  const result = readAntigravityHistorySync(transcript, { homeDir })
  const media = result.events[0].media[0]
  assert.equal(media.mimeType, 'image/png')
  assert.equal(media.readable, true)
  assert.equal(Buffer.from(media.data, 'base64').length, fs.statSync(sourcePng).size)
  assert.equal(result.events[0].message.content[1].type, 'image')
  assert.equal(result.meta.sessionId, sessionId)

  const outside = transcriptRowsToEvents([{ ...row, media: [{ mime_type: 'image/png', uri: sourcePng }] }], { sessionId, homeDir })
  assert.equal(outside[0].media[0].readable, false)
  assert.equal(outside[0].media[0].reason, 'outside_user_uploaded')
  fs.rmSync(homeDir, { recursive: true, force: true })
})

test('history: tail window is bounded and malformed lines are tolerated', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-tail-'))
  const file = path.join(dir, 'transcript_full.jsonl')
  const rows = Array.from({ length: 8 }, (_, index) => ({ type: 'PLANNER_RESPONSE', step_index: index, content: `reply-${index}` }))
  fs.writeFileSync(file, `not-json\n${rows.map(row => JSON.stringify(row)).join('\n')}\n`)
  const result = readAntigravityHistorySync(file, { maxLines: 3 })
  assert.deepEqual(result.events.map(event => event.message.content[0].text), ['reply-5', 'reply-6', 'reply-7'])
  assert.equal(result.meta.truncated, true)
  assert.equal(result.meta.lineCount, 3)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('history: session/list cwd filtering is local and tolerates agy /D:/ encoding', () => {
  const sessions = [
    { sessionId: 'a', cwd: '/D:/workspace/a%20b' },
    { sessionId: 'b', cwd: 'D:\\workspace\\other' },
    { sessionId: 'c', cwd: '' },
  ]
  if (process.platform === 'win32') {
    assert.deepEqual(filterAcpSessionsByCwd(sessions, 'D:\\workspace\\a b').map(row => row.sessionId), ['a'])
  } else {
    assert.deepEqual(filterAcpSessionsByCwd(sessions, '/D:/workspace/a%20b').map(row => row.sessionId), ['a'])
  }
  assert.equal(filterAcpSessionsByCwd(sessions).length, 3)
  assert.equal(getAntigravityTranscriptPath('../escape'), '')
})

test('history: transcript restores call_mcp_tool, run_command CommandLine, edit_file, search_web and invoke_subagent without misclassification', () => {
  const rows = [
    {
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      tool_calls: [
        {
          name: 'call_mcp_tool',
          args: {
            ServerName: 'mindcraft-orchestrator',
            ToolName: 'orchestrate_rename_session',
            Arguments: { session: '8cijqvu8', title: '调研-AGY会话名覆盖', provider: 'antigravity' },
          },
        },
        {
          name: 'run_command',
          args: {
            CommandLine: 'Get-ChildItem packages\\agent',
            WaitMsBeforeAsync: 5000,
            toolSummary: 'Inspect agent package',
          },
        },
        {
          name: 'edit_file',
          args: {
            Path: 'D:\\workspace\\demo.js',
            Target: 'const oldName = 1',
            Replacement: 'const newName = 2',
          },
        },
        {
          name: 'search_web',
          args: { query: 'antigravity mcp tool' },
        },
        {
          name: 'invoke_subagent',
          args: { TypeName: 'research', Role: 'Tool Auditor', Prompt: 'Check transcript restore' },
        },
      ],
    },
    { step_index: 2, type: 'GENERIC', status: 'DONE', content: 'Created At: 2026-12-21T00:00:00Z\nCompleted At: 2026-12-21T00:00:01Z\n{"renamed":true,"provider":"antigravity"}' },
    { step_index: 3, type: 'GENERIC', status: 'DONE', content: 'Created At: 2026-12-21T00:00:01Z\nCompleted At: 2026-12-21T00:00:02Z\nelectron\nsrc' },
    { step_index: 4, type: 'GENERIC', status: 'DONE', content: 'Created At: 2026-12-21T00:00:02Z\nCompleted At: 2026-12-21T00:00:03Z\nMade 1 replacement' },
    { step_index: 5, type: 'GENERIC', status: 'DONE', content: 'Created At: 2026-12-21T00:00:03Z\nCompleted At: 2026-12-21T00:00:04Z\nSearch results summary' },
    { step_index: 6, type: 'GENERIC', status: 'DONE', content: 'Created At: 2026-12-21T00:00:04Z\nCompleted At: 2026-12-21T00:00:05Z\nSubagent launched' },
  ]

  const completed = transcriptRowsToEvents(rows)
    .filter(event => event.type === 'item.completed')
    .map(event => event.item)

  assert.equal(completed.length, 5)
  assert.equal(completed[0].type, 'mcp_tool_call')
  assert.equal(completed[0].server, 'mindcraft-orchestrator')
  assert.equal(completed[0].tool, 'orchestrate_rename_session')
  assert.deepEqual(completed[0].arguments, { session: '8cijqvu8', title: '调研-AGY会话名覆盖', provider: 'antigravity' })
  assert.equal(completed[0].aggregated_output, '{"renamed":true,"provider":"antigravity"}')

  assert.equal(completed[1].type, 'command_execution')
  assert.equal(completed[1].command, 'Get-ChildItem packages\\agent')
  assert.equal(completed[1].aggregated_output, 'electron\nsrc')

  assert.equal(completed[2].type, 'file_change')
  assert.equal(JSON.parse(completed[2].arguments).Path, 'D:\\workspace\\demo.js')

  assert.equal(completed[3].type, 'function_call', 'search_web must not be inferred as read_file')
  assert.equal(completed[3].name, 'search_web')

  assert.equal(completed[4].type, 'function_call')
  assert.equal(completed[4].name, 'invoke_subagent')
})

test('history: readAntigravityHistory produces normalized meta.metricsSnapshot with latest single-step contextUsed and contextSize', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-metrics-snap-'))
  const file = path.join(dir, 'transcript_full.jsonl')
  const rows = [
    {
      step_index: 0,
      type: 'USER_INPUT',
      created_at: '2026-12-22T10:00:00Z',
      content: '<USER_REQUEST>Turn 1</USER_REQUEST>',
    },
    {
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      model: 'gemini-4-carbon-high',
      input_tokens: 1000,
      cache_read_tokens: 5000,
      output_tokens: 200,
      content: 'Turn 1 answer',
      created_at: '2026-12-22T10:00:04Z',
    },
    {
      step_index: 2,
      type: 'USER_INPUT',
      created_at: '2026-12-22T10:01:00Z',
      content: '<USER_REQUEST>Turn 2</USER_REQUEST>',
    },
    {
      step_index: 3,
      type: 'PLANNER_RESPONSE',
      model: 'gemini-4-neon-high',
      input_tokens: 1200,
      cache_read_tokens: 6200,
      output_tokens: 300,
      tool_calls: [{ name: 'read_file', args: { Path: 'a.txt' } }],
      created_at: '2026-12-22T10:01:05Z',
    },
    {
      step_index: 4,
      type: 'GENERIC',
      status: 'DONE',
      content: 'file body',
      created_at: '2026-12-22T10:01:06Z',
    },
    {
      step_index: 5,
      type: 'PLANNER_RESPONSE',
      model: 'gemini-4-neon-high',
      input_tokens: 1500,
      cache_read_tokens: 7700,
      output_tokens: 400,
      content: 'Turn 2 final answer',
      created_at: '2026-12-22T10:01:12Z',
    },
  ]
  fs.writeFileSync(file, `${rows.map(r => JSON.stringify(r)).join('\n')}\n`)

  const syncRes = readAntigravityHistorySync(file)
  const asyncRes = await readAntigravityHistory(file)
  assert.deepEqual(asyncRes.meta.metricsSnapshot, syncRes.meta.metricsSnapshot)
  assert.deepEqual(syncRes.meta.metricsSnapshot, {
    model: 'gemini-4-neon',
    inputTokens: 2700,
    outputTokens: 700,
    cacheReadTokens: 13900,
    cacheCreationTokens: 0,
    durationMs: 12000,
    // contextUsed 只取最后单步 PLANNER_RESPONSE（1500 + 7700 + 400 = 9600），绝不把同轮多步累加
    contextUsed: 9600,
    contextSize: 1048576,
  })
  fs.rmSync(dir, { recursive: true, force: true })
})
