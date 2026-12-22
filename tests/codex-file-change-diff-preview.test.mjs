import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { ref } from 'vue'

globalThis.requestIdleCallback = globalThis.requestIdleCallback || ((cb) => setTimeout(() => cb({ didTimeout: false, timeRemaining: () => 0 }), 0))
globalThis.window = globalThis.window || { electronAPI: {} }

const require = createRequire(import.meta.url)

const {
  createRolloutFileChangeReader,
  createRunFileSnapshotStore,
  findRolloutFileFast,
} = require('../packages/agent/electron/codex/rolloutFileChangeReader.js')
const { __test__: codexAgentTest } = require('../packages/agent/electron/codexAgent.js')

import {
  buildFileChangeDiffLines,
  formatFileChangeLabel,
  getFileChangeOpenPath,
  isDegradedDiffReason,
  normalizeFileChangeOperation,
  parseUnifiedDiffToSplitLines,
} from '../packages/agent/src/components/agentCommon/utils/fileChangeDiff.mjs'
import { useCodexAgentStream } from '../packages/agent/src/components/codeX/composables/useCodexAgentStream.js'
import { normalizeCodexFileChangeMessages } from '../packages/agent/src/components/codeX/utils/codexHistoryMessages.mjs'

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-diff-preview-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

// ---------------------------------------------------------------------------
// 1. Shared renderer utility: fileChangeDiff.mjs
// ---------------------------------------------------------------------------

test('parseUnifiedDiffToSplitLines normalizes CRLF, handles bare Codex hunks, and preserves --- / +++ lines inside hunks', () => {
  const raw = [
    '@@ -1,4 +1,4 @@',
    ' title\r',
    '----\r',
    '++++\r',
    '-oldLine\r',
    '+newLine\r',
    ' tail\r',
  ].join('\n')

  const { diffLines, reason } = parseUnifiedDiffToSplitLines(raw)
  assert.equal(reason, '')
  const hunk = diffLines.find(e => e.type === 'hunk')
  assert.ok(hunk, 'should produce a hunk entry')
  // Inside a hunk, "----" is a deleted "---" line and "++++" is an added "+++" line.
  assert.deepEqual(hunk.del, ['---', 'oldLine'])
  assert.deepEqual(hunk.add, ['+++', 'newLine'])
  assert.ok(diffLines.every(e => e.type !== 'ctx' || !e.text.includes('\r')))
})

test('buildFileChangeDiffLines routes _oldStr/_newStr through shared buildDiffLinesEnhanced with CRLF normalization', () => {
  const { diffLines, reason } = buildFileChangeDiffLines({
    path: 'src/demo.js',
    _oldStr: 'line1\r\nline2\r\nline3\r\n',
    _newStr: 'line1\nLINE2\nline3\n',
  })
  assert.equal(reason, '')
  const hunks = diffLines.filter(e => e.type === 'hunk')
  assert.equal(hunks.length, 1)
  assert.deepEqual(hunks[0].del, ['line2'])
  assert.deepEqual(hunks[0].add, ['LINE2'])
})

test('buildFileChangeDiffLines degrades oversized and binary patches cleanly', () => {
  const big = parseUnifiedDiffToSplitLines(`@@ -1 +1 @@\n+${'a'.repeat(1024)}`, { maxBytes: 256 })
  assert.deepEqual(big.diffLines, [])
  assert.equal(big.reason, 'file_too_large')
  assert.equal(isDegradedDiffReason(big.reason), true)

  const binMarker = parseUnifiedDiffToSplitLines('Binary files a/img.png and b/img.png differ')
  assert.deepEqual(binMarker.diffLines, [])
  assert.equal(binMarker.reason, 'binary_file')
  assert.equal(isDegradedDiffReason(binMarker.reason), true)

  const binNul = buildFileChangeDiffLines({ path: 'a.bin', _oldStr: 'a\u0000b', _newStr: 'c' })
  assert.deepEqual(binNul.diffLines, [])
  assert.equal(binNul.reason, 'binary_file')
})

test('rename label, operation normalization, and open path helpers behave consistently', () => {
  const renamed = { path: 'src/old.js', move_path: 'src/new.js', operation: 'update' }
  assert.equal(normalizeFileChangeOperation(renamed), 'rename')
  assert.equal(formatFileChangeLabel(renamed), 'src/old.js → src/new.js')
  assert.equal(getFileChangeOpenPath(renamed), 'src/new.js')

  const deleted = { path: 'src/gone.js', operation: 'delete' }
  assert.equal(normalizeFileChangeOperation(deleted), 'delete')
  assert.equal(getFileChangeOpenPath(deleted), '')
})

// ---------------------------------------------------------------------------
// 2. Live enrichment priority chain: rollout -> snapshot -> git fallback
// ---------------------------------------------------------------------------

test('live Priority 1: rolloutFileChangeReader enriches add/update/delete/rename, handles FIFO repeat edits and resumed offset', async (t) => {
  const dir = makeTempDir(t)
  const ws = path.join(dir, 'ws')
  fs.mkdirSync(ws, { recursive: true })
  const rolloutPath = path.join(dir, 'rollout-01a29-thread.jsonl')

  const fileA = path.join(ws, 'a.txt')
  const fileB = path.join(ws, 'b.txt')
  const fileGone = path.join(ws, 'gone.txt')
  const fileOld = path.join(ws, 'old.txt')
  const fileNew = path.join(ws, 'new.txt')

  // Turn 1 wrote an edit to b.txt BEFORE resumed Turn 2 starts.
  const turn1Row = JSON.stringify({
    timestamp: '2026-12-22T12:00:00.000Z',
    ordinal: 5,
    type: 'event_msg',
    payload: {
      type: 'item_completed',
      item: {
        type: 'FileChange',
        id: 'call_turn1',
        status: 'completed',
        changes: {
          [fileB]: { type: 'update', unified_diff: '@@ -1 +1 @@\n-turn0\n+turn1\n', move_path: null },
        },
      },
    },
  }) + '\n'
  fs.writeFileSync(rolloutPath, turn1Row, 'utf8')
  const preTurn2Size = fs.statSync(rolloutPath).size

  const reader = createRolloutFileChangeReader({
    cwd: ws,
    getFilePath: async () => rolloutPath,
  })
  reader.setInitialOffset(preTurn2Size)

  // Turn 2 appends a multi-file patch (add + update + delete + rename) and then a 2nd update to b.txt.
  const turn2Multi = JSON.stringify({
    timestamp: '2026-12-22T12:01:00.000Z',
    ordinal: 12,
    type: 'event_msg',
    payload: {
      type: 'item_completed',
      item: {
        type: 'FileChange',
        id: 'call_turn2_multi',
        status: 'completed',
        changes: {
          [fileGone]: { type: 'delete', content: 'bye\n' },
          [fileA]: { type: 'add', content: 'hello\n' },
          [fileOld]: { type: 'update', unified_diff: '@@ -1 +1 @@\n-keep\n+kept\n', move_path: fileNew },
          [fileB]: { type: 'update', unified_diff: '@@ -1,3 +1,3 @@\r\n line1\r\n-line2\r\n+LINE-TWO\r\n line3\r\n', move_path: null },
        },
      },
    },
  }) + '\n'
  const turn2SecondEdit = JSON.stringify({
    timestamp: '2026-12-22T12:01:05.000Z',
    ordinal: 18,
    type: 'event_msg',
    payload: {
      type: 'item_completed',
      item: {
        type: 'FileChange',
        id: 'call_turn2_b2',
        status: 'completed',
        changes: {
          [fileB]: { type: 'update', unified_diff: '@@ -1 +1 @@\n-LINE-TWO\n+LINE-THREE\n', move_path: null },
        },
      },
    },
  }) + '\n'
  fs.appendFileSync(rolloutPath, turn2Multi + turn2SecondEdit, 'utf8')

  let gitFallbackCalled = 0
  const enrichedMulti = await codexAgentTest.enrichLiveFileChangeChanges(
    [
      { path: fileA, kind: 'add' },
      { path: fileB, kind: 'update' },
      { path: fileGone, kind: 'delete' },
      { path: fileOld, kind: 'update' },
    ],
    {
      rolloutFileChangeReader: reader,
      cwd: ws,
      fallbackPreviewGenerator: async (c) => { gitFallbackCalled += 1; return c },
    }
  )

  assert.equal(gitFallbackCalled, 0, 'rollout hit must not invoke git fallback')
  assert.equal(enrichedMulti.length, 4)
  assert.equal(enrichedMulti[0].operation, 'add')
  assert.equal(enrichedMulti[0]._diffSource, 'rollout')
  assert.match(enrichedMulti[0].unified_diff, /\+hello/)

  assert.equal(enrichedMulti[1].operation, 'modify')
  assert.equal(enrichedMulti[1].unified_diff.includes('\r'), false)
  assert.match(enrichedMulti[1].unified_diff, /\+LINE-TWO/)

  assert.equal(enrichedMulti[2].operation, 'delete')
  assert.match(enrichedMulti[2].unified_diff, /-bye/)

  assert.equal(enrichedMulti[3].operation, 'rename')
  assert.equal(enrichedMulti[3].move_path, fileNew)
  assert.match(enrichedMulti[3].unified_diff, /\+kept/)

  // Second edit to b.txt must match Turn 2's 2nd patch (NOT Turn 1's pre-offset patch!)
  const enrichedSecond = await codexAgentTest.enrichLiveFileChangeChanges(
    [{ path: fileB, kind: 'update' }],
    { rolloutFileChangeReader: reader, cwd: ws }
  )
  assert.match(enrichedSecond[0].unified_diff, /\+LINE-THREE/)
  assert.doesNotMatch(enrichedSecond[0].unified_diff, /\+turn1/)
})

test('live Priority 2: pre-edit in-memory snapshot produces incremental diff and degrades large/binary files without git', async (t) => {
  const dir = makeTempDir(t)
  const fileEdit = path.join(dir, 'edit.js')
  const fileDel = path.join(dir, 'del.js')
  const fileAdd = path.join(dir, 'add.js')
  const fileBig = path.join(dir, 'big.txt')
  const fileBin = path.join(dir, 'bin.dat')

  fs.writeFileSync(fileEdit, 'const a = 1\r\nconst b = 2\r\n', 'utf8')
  fs.writeFileSync(fileDel, 'goodbye\n', 'utf8')
  fs.writeFileSync(fileBig, 'z'.repeat(1024), 'utf8')
  fs.writeFileSync(fileBin, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]))

  const store = createRunFileSnapshotStore({ cwd: dir, maxFileBytes: 256 })

  // Capture pre-edit snapshots on item.started
  await store.capturePreEdit([
    { path: fileEdit, kind: 'update' },
    { path: fileDel, kind: 'delete' },
    { path: fileAdd, kind: 'add' },
    { path: fileBig, kind: 'update' },
    { path: fileBin, kind: 'update' },
  ])

  // Apply edits on disk (simulating codex patch execution)
  fs.writeFileSync(fileEdit, 'const a = 1\r\nconst b = 42\r\n', 'utf8')
  fs.unlinkSync(fileDel)
  fs.writeFileSync(fileAdd, 'export const fresh = true\n', 'utf8')
  fs.writeFileSync(fileBig, 'w'.repeat(1024), 'utf8')

  let gitFallbackCalled = 0
  const enriched = await codexAgentTest.enrichLiveFileChangeChanges(
    [
      { path: fileEdit, kind: 'update' },
      { path: fileDel, kind: 'delete' },
      { path: fileAdd, kind: 'add' },
      { path: fileBig, kind: 'update' },
      { path: fileBin, kind: 'update' },
    ],
    {
      rolloutFileChangeReader: null, // simulate rollout unavailable (e.g. --ephemeral)
      runSnapshotStore: store,
      cwd: dir,
      fallbackPreviewGenerator: async (c) => { gitFallbackCalled += 1; return c },
    }
  )

  assert.equal(gitFallbackCalled, 0, 'all entries resolved or degraded via snapshot — no git needed')
  assert.equal(enriched[0]._diffSource, 'snapshot')
  assert.match(enriched[0].unified_diff, /-const b = 2\n\+const b = 42/)
  assert.equal(enriched[1]._diffSource, 'snapshot')
  assert.match(enriched[1].unified_diff, /-goodbye/)
  assert.equal(enriched[2]._diffSource, 'snapshot')
  assert.match(enriched[2].unified_diff, /\+export const fresh = true/)
  assert.equal(enriched[3].unified_diff || '', '')
  assert.equal(enriched[3]._noDiffReason, 'file_too_large')
  assert.equal(enriched[4].unified_diff || '', '')
  assert.equal(enriched[4]._noDiffReason, 'binary_file')

  store.clear()
})

test('findRolloutFileFast locates today rollout file without scanning other dates', async (t) => {
  const root = makeTempDir(t)
  const now = new Date()
  const dir = path.join(
    root,
    String(now.getFullYear()),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0')
  )
  fs.mkdirSync(dir, { recursive: true })
  const target = path.join(dir, 'rollout-2026-12-22T20-00-00-01a29-fast-id.jsonl')
  fs.writeFileSync(target, '{}\n', 'utf8')

  const found = await findRolloutFileFast({ sessionsDir: root, threadId: '01a29-fast-id' })
  assert.equal(found, target)
})

// ---------------------------------------------------------------------------
// 3. Rollout history restore (Codex >= 0.162.0 item_completed/FileChange)
// ---------------------------------------------------------------------------

test('history restore preserves >= 2KB item_completed(FileChange), suppresses exec_command duplicate, and still skips non-FileChange noise', (t) => {
  const dir = makeTempDir(t)
  const filePath = path.join(dir, 'rollout-codex-0162.jsonl')

  const largeDiffBody = Array.from({ length: 150 }, (_, i) => `+const line${i} = ${i}`).join('\n')
  const fileChangeRow = JSON.stringify({
    timestamp: '2026-12-22T06:32:38.023Z',
    ordinal: 290,
    type: 'event_msg',
    payload: {
      type: 'item_completed',
      thread_id: 'thr-162',
      turn_id: 'turn-1',
      item: {
        type: 'FileChange',
        id: 'exec_command_43',
        status: 'completed',
        changes: {
          'D:\\repo\\src\\internalKeyAdmin.js': {
            type: 'update',
            unified_diff: `@@ -1,2 +1,152 @@\n const keep = 1\r\n${largeDiffBody}\r\n`,
            move_path: null,
          },
          'D:\\repo\\src\\NodePanel.vue': {
            type: 'add',
            content: '<template>\n<div>Nodes</div>\n</template>\n',
          },
        },
      },
    },
  })
  assert.ok(fileChangeRow.length > 2048, 'FileChange row must exceed 2KB skip threshold')
  assert.equal(codexAgentTest.shouldSkipCodexHistoryLine(fileChangeRow), false, 'bounded FileChange row must NOT be skipped')
  assert.equal(
    codexAgentTest.shouldSkipCodexHistoryBuffer(Buffer.from(fileChangeRow.slice(0, 512), 'utf8'), 5 * 1024 * 1024),
    true,
    'pathological > 4MB FileChange row must still be skipped to protect V8 heap'
  )

  const noiseRow = JSON.stringify({
    timestamp: '2026-12-22T06:32:39.000Z',
    ordinal: 291,
    type: 'event_msg',
    payload: {
      type: 'item_completed',
      item: { type: 'CommandExecution', id: 'cmd-1', aggregated_output: 'X'.repeat(8192) },
    },
  })
  assert.equal(codexAgentTest.shouldSkipCodexHistoryLine(noiseRow), true, 'large non-FileChange item_completed must remain skipped')

  const rows = [
    JSON.stringify({ timestamp: '2026-12-22T06:32:37.000Z', ordinal: 288, type: 'response_item', payload: {
      type: 'function_call',
      call_id: 'exec_command_43',
      name: 'exec_command',
      arguments: JSON.stringify({ cmd: "apply_patch <<'PATCH'\n*** Begin Patch\n*** Update File: src/internalKeyAdmin.js\n*** Add File: src/NodePanel.vue\n*** End Patch\nPATCH" }),
    } }),
    fileChangeRow,
    noiseRow,
    JSON.stringify({ timestamp: '2026-12-22T06:32:38.500Z', ordinal: 292, type: 'response_item', payload: {
      type: 'function_call_output',
      call_id: 'exec_command_43',
      output: 'Exit code: 0\nSuccess. Updated the following files:\nM src/internalKeyAdmin.js\nA src/NodePanel.vue\n',
    } }),
  ]
  fs.writeFileSync(filePath, `${rows.join('\n')}\n`, 'utf8')

  const history = codexAgentTest.readSessionFileRange(filePath, 0, 60)
  const toolMsgs = history.messages.filter(m => m.role === 'tool')
  assert.equal(toolMsgs.length, 1, 'must fuse exec_command + FileChange into exactly one tool card')
  assert.equal(toolMsgs[0].rawType, 'file_change')
  assert.equal(toolMsgs[0].toolUseId, 'exec_command_43')

  // Verify renderer normalization restores _fileChanges with real unified_diff
  normalizeCodexFileChangeMessages(toolMsgs)
  assert.equal(toolMsgs[0]._fileChanges.length, 2)
  assert.match(toolMsgs[0]._fileChanges[0].unified_diff, /\+const line79 = 79/)
  assert.equal(toolMsgs[0]._fileChanges[1].operation, 'add')
  assert.match(toolMsgs[0]._fileChanges[1].unified_diff, /\+<div>Nodes<\/div>/)

  const parsed0 = buildFileChangeDiffLines(toolMsgs[0]._fileChanges[0])
  assert.ok(parsed0.diffLines.some(l => l.type === 'hunk' && l.add.includes('const line79 = 79')))
  const parsed1 = buildFileChangeDiffLines(toolMsgs[0]._fileChanges[1])
  assert.ok(parsed1.diffLines.some(l => l.type === 'hunk' && l.add.includes('<div>Nodes</div>')))
})

// ---------------------------------------------------------------------------
// 4. Live renderer stream merge preserves move_path and clears stale _noDiffReason
// ---------------------------------------------------------------------------

test('useCodexAgentStream preserves move_path, clears stale _noDiffReason, and invalidates stale diffLines on update', () => {
  let msgId = 0
  const tab = {
    id: 'chat-1',
    sessionId: 'sess-1',
    cwd: 'D:/repo',
    messages: [],
    thinking: false,
    currentAssistantId: null,
  }
  const projects = ref([{ id: 'proj-1', chats: [tab] }])
  const tabs = ref([tab])
  const nextMsgId = () => `msg-${++msgId}`

  const stream = useCodexAgentStream({
    tabs,
    projects,
    getActiveProjectId: () => 'proj-1',
    isPanelActive: ref(true),
    onBackgroundTaskDone: () => {},
    scrollBottom: () => {},
    saveHistory: () => {},
    nextMsgId,
    isWriteTool: () => false,
    isEditTool: () => false,
    isBashTool: () => false,
    isReadTool: () => false,
    inferToolFailureFromText: () => false,
    createToolMessage: (opts) => ({ id: nextMsgId(), role: 'tool', ...opts }),
    onNewMessage: () => {},
    trimMessages: () => {},
    onCompactBoundary: () => {},
  })

  // 1) Initial weak item.completed arrives from codex exec --json (no diff yet)
  stream.onAgentMessage({
    sessionId: 'sess-1',
    msg: {
      type: 'item.completed',
      _runId: 'run-1',
      item: {
        id: 'item_4',
        type: 'file_change',
        status: 'completed',
        changes: [{ path: 'D:/repo/old.txt', kind: 'update', _noDiffReason: 'tracked_without_diff' }],
      },
    },
  })

  // Simulate stale cached diffLines before enrichment arrives
  const card = tab.messages.find(m => m.role === 'tool')
  assert.ok(card)
  assert.equal(card.status, 'done')
  card._fileChanges[0].diffLines = [{ type: 'ctx', text: 'stale' }]

  // 2) Async enrichment item.updated arrives with rollout diff + move_path
  stream.onAgentMessage({
    sessionId: 'sess-1',
    msg: {
      type: 'item.updated',
      _runId: 'run-1',
      item: {
        id: 'item_4',
        type: 'file_change',
        status: 'completed',
        changes: [{
          path: 'D:/repo/old.txt',
          operation: 'rename',
          move_path: 'D:/repo/new.txt',
          unified_diff: '@@ -1 +1 @@\n-keep\n+kept\n',
          _diffSource: 'rollout',
        }],
      },
    },
  })

  assert.equal(tab.messages.length, 1)
  assert.equal(card.status, 'done')
  assert.equal(card._fileChanges[0].operation, 'rename')
  assert.equal(card._fileChanges[0].move_path, 'D:/repo/new.txt')
  assert.equal(card._fileChanges[0]._noDiffReason, '')
  assert.deepEqual(card._fileChanges[0].diffLines, [], 'stale diffLines must be cleared when unified_diff updates')
  assert.match(card._fileChanges[0].unified_diff, /\+kept/)
})
