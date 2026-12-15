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
} = require('../packages/agent/electron/antigravity/historyReader')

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
  assert.ok(events.some(event => event.type === 'system' && event.subtype === 'notice'))
  assert.ok(events.every(event => event._historyReplay === true && event._historySource === 'transcript_full'))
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
