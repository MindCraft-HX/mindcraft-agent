const test = require('node:test')
const assert = require('node:assert/strict')
const { createHistoryToolCallCollector } = require('./historyToolCallCollector')

function patchEnd(callId, paths) {
  return {
    type: 'patch_apply_end', call_id: callId, success: true, status: 'completed',
    changes: Object.fromEntries(paths.map(path => [path, { type: 'update', unified_diff: `@@\n-old\n+new ${path}` }])),
  }
}

test('exec wrapper and mismatched patch ID emit one canonical file-change action', () => {
  const actions = []
  const collector = createHistoryToolCallCollector({ onAction: action => actions.push(action) })
  collector.ingest({
    type: 'custom_tool_call', call_id: 'call-wrapper', name: 'exec',
    input: '*** Begin Patch\n*** Update File: src/a.js\n*** End Patch',
  })
  collector.ingest(patchEnd('exec-patch', ['src/a.js']))
  collector.ingest({ type: 'custom_tool_call_output', call_id: 'call-wrapper', output: 'ok' })

  assert.equal(actions.length, 1)
  assert.equal(actions[0].kind, 'file_change')
  assert.equal(actions[0].item.id, 'call-wrapper')
  assert.match(actions[0].item.changes[0].unified_diff, /\+new/)
})

test('orphan patch remains visible instead of being discarded', () => {
  const actions = []
  const collector = createHistoryToolCallCollector({ onAction: action => actions.push(action) })
  collector.ingest(patchEnd('exec-orphan', ['src/a.js']))

  assert.equal(actions.length, 1)
  assert.equal(actions[0].item.id, 'patch:exec-orphan')
})

test('ordinary calls retain call/output handling', () => {
  const actions = []
  const collector = createHistoryToolCallCollector({ onAction: action => actions.push(action) })
  collector.ingest({ type: 'function_call', call_id: 'call-read', name: 'read_file', arguments: '{}' })
  collector.ingest({ type: 'function_call_output', call_id: 'call-read', output: 'content' })

  assert.deepEqual(actions, [{
    kind: 'tool',
    call: { type: 'function_call', call_id: 'call-read', name: 'read_file', arguments: '{}' },
    output: 'content',
  }])
})

test('ordinary exec wrappers do not create transcript cards', () => {
  const actions = []
  const collector = createHistoryToolCallCollector({ onAction: action => actions.push(action) })
  collector.ingest({ type: 'custom_tool_call', call_id: 'call-exec', name: 'exec', input: 'npm test' })
  collector.ingest({ type: 'custom_tool_call_output', call_id: 'call-exec', output: 'ok' })
  collector.flushCompleted()

  assert.deepEqual(actions, [])
})

test('internal wait calls do not create transcript cards', () => {
  const actions = []
  const collector = createHistoryToolCallCollector({ onAction: action => actions.push(action) })
  collector.ingest({ type: 'function_call', call_id: 'call-wait', name: 'wait', arguments: '{}' })
  collector.ingest({ type: 'function_call_output', call_id: 'call-wait', output: 'done' })
  collector.flushCompleted()

  assert.deepEqual(actions, [])
})

test('ambiguous exec wrappers leave the authoritative orphan patch visible without synthetic cards', () => {
  const actions = []
  const collector = createHistoryToolCallCollector({ onAction: action => actions.push(action) })
  for (const callId of ['call-a', 'call-b']) {
    collector.ingest({
      type: 'custom_tool_call', call_id: callId, name: 'exec',
      input: '*** Begin Patch\n*** Update File: src/a.js\n*** End Patch',
    })
  }
  collector.ingest(patchEnd('exec-ambiguous', ['src/a.js']))
  collector.ingest({ type: 'custom_tool_call_output', call_id: 'call-a', output: 'a' })
  collector.flushCompleted()

  assert.deepEqual(actions.map(action => action.item.id), ['patch:exec-ambiguous'])
})

test('exec wrapper waits for patch_apply_end even when output arrives first', () => {
  const actions = []
  const collector = createHistoryToolCallCollector({ onAction: action => actions.push(action) })
  collector.ingest({
    type: 'custom_tool_call', call_id: 'call-wrapper', name: 'exec',
    input: '*** Begin Patch\n*** Update File: src/a.js\n*** End Patch',
  })
  collector.ingest({ type: 'custom_tool_call_output', call_id: 'call-wrapper', output: 'ok' })
  assert.equal(actions.length, 0)
  collector.ingest(patchEnd('exec-late', ['src/a.js']))

  assert.equal(actions.length, 1)
  assert.equal(actions[0].kind, 'file_change')
  assert.equal(actions[0].item.id, 'call-wrapper')
})

test('unresolved patch wrapper does not fabricate an Edited or exec JSON card', () => {
  const actions = []
  const collector = createHistoryToolCallCollector({ onAction: action => actions.push(action) })
  collector.ingest({
    type: 'custom_tool_call', call_id: 'call-wrapper', name: 'exec',
    input: 'const patch = "*** Begin Patch\\n*** Update File: src/a.js\\n*** End Patch"',
  })
  collector.ingest({ type: 'custom_tool_call_output', call_id: 'call-wrapper', output: 'interrupted' })
  collector.flushCompleted()

  assert.deepEqual(actions, [])
})

test('codex 0.162+ exec_command apply_patch + item_completed(FileChange) fuses into one canonical file_change (FileChange before or right after output)', () => {
  // Order A: function_call -> item_completed(FileChange) -> function_call_output
  const actionsBefore = []
  const collectorBefore = createHistoryToolCallCollector({ onAction: action => actionsBefore.push(action) })
  collectorBefore.ingest({
    type: 'function_call',
    call_id: 'exec_command_43',
    name: 'exec_command',
    arguments: JSON.stringify({
      cmd: "apply_patch <<'PATCH'\n*** Begin Patch\n*** Update File: src/a.js\n@@\n-old\n+new\n*** Add File: src/b.js\n+hello\n*** End Patch\nPATCH",
    }),
  })
  collectorBefore.ingest({
    type: 'item_completed',
    item: {
      type: 'FileChange',
      id: 'exec_command_43',
      status: 'completed',
      changes: {
        'D:\\repo\\src\\a.js': { type: 'update', unified_diff: '@@ -1 +1 @@\r\n-old\r\n+new\r\n', move_path: null },
        'D:\\repo\\src\\b.js': { type: 'add', content: 'hello\n' },
      },
    },
  })
  collectorBefore.ingest({
    type: 'function_call_output',
    call_id: 'exec_command_43',
    output: 'Exit code: 0\nSuccess. Updated the following files:\nM src/a.js\nA src/b.js\n',
  })
  collectorBefore.flushCompleted()

  assert.equal(actionsBefore.length, 1)
  assert.equal(actionsBefore[0].kind, 'file_change')
  assert.equal(actionsBefore[0].item.id, 'exec_command_43')
  assert.equal(actionsBefore[0].item.changes.length, 2)
  assert.match(actionsBefore[0].item.changes[0].unified_diff, /\+new/)
  assert.equal(actionsBefore[0].item.changes[0].unified_diff.includes('\r'), false)
  assert.equal(actionsBefore[0].item.changes[1].operation, 'add')
  assert.match(actionsBefore[0].item.changes[1].unified_diff, /\+hello/)

  // Order B: function_call -> function_call_output (exit 0) -> adjacent item_completed(FileChange)
  const actionsAfter = []
  const collectorAfter = createHistoryToolCallCollector({ onAction: action => actionsAfter.push(action) })
  collectorAfter.ingest({
    type: 'function_call',
    call_id: 'exec_command_44',
    name: 'exec_command',
    arguments: JSON.stringify({
      cmd: "apply_patch <<'PATCH'\n*** Begin Patch\n*** Update File: src/c.js\n@@\n-before\n+after\n*** End Patch\nPATCH",
    }),
  })
  collectorAfter.ingest({
    type: 'function_call_output',
    call_id: 'exec_command_44',
    output: 'Wall time: 0.01 seconds\nProcess exited with code 0\nOutput:\nSuccess. Updated the following files:\nM src/c.js\n',
  })
  assert.equal(actionsAfter.length, 0)
  collectorAfter.ingest({
    type: 'item_completed',
    item: {
      type: 'FileChange',
      id: 'exec_command_44',
      status: 'completed',
      changes: {
        'D:\\repo\\src\\c.js': { type: 'update', unified_diff: '@@ -1 +1 @@\n-before\n+after\n', move_path: null },
      },
    },
  })
  collectorAfter.ingest({ type: 'reasoning', summary: [] })
  collectorAfter.flushCompleted()

  assert.equal(actionsAfter.length, 1)
  assert.equal(actionsAfter[0].kind, 'file_change')
  assert.equal(actionsAfter[0].item.id, 'exec_command_44')
  assert.equal(actionsAfter[0].item.changes.length, 1)
  assert.match(actionsAfter[0].item.changes[0].unified_diff, /\+after/)
})

test('failed exec_command apply_patch without FileChange flushes immediately in place without duplicating', () => {
  const actions = []
  const collector = createHistoryToolCallCollector({ onAction: action => actions.push(action) })
  collector.ingest({
    type: 'function_call',
    call_id: 'exec_command_fail',
    name: 'exec_command',
    arguments: JSON.stringify({
      cmd: "apply_patch <<'PATCH'\n*** Begin Patch\n*** Update File: src/a.js\n*** End Patch\nPATCH",
    }),
  })
  collector.ingest({
    type: 'function_call_output',
    call_id: 'exec_command_fail',
    output: 'Chunk ID: 1519ff\nWall time: 1.84 seconds\nProcess exited with code 1\nOutput:\nInvalid patch: hunk failed',
  })
  assert.equal(actions.length, 1)
  assert.equal(actions[0].kind, 'tool')
  assert.equal(actions[0].call.call_id, 'exec_command_fail')

  collector.flushCompleted()
  assert.equal(actions.length, 1)
})

test('old-turn failed apply_patch and PowerShell-wrapped apply_patch stay in old turn and never sink below later assistant replies', () => {
  const timeline = []
  const collector = createHistoryToolCallCollector({
    onAction: action => timeline.push(
      action.kind === 'file_change'
        ? `file_change:${action.item.id}`
        : `tool:${action.call.call_id}`,
    ),
  })

  function pushMessage(role, text) {
    collector.flushCompleted()
    timeline.push(`${role}:${text}`)
  }

  // Old Turn 1: user asks for an edit
  pushMessage('user', '修复配置解析问题')

  // 1) Failed exec_command(apply_patch) — non-zero exit code, no FileChange
  collector.ingest({
    type: 'function_call',
    call_id: 'exec_old_fail',
    name: 'exec_command',
    arguments: JSON.stringify({
      cmd: "apply_patch <<'PATCH'\n*** Begin Patch\n*** Update File: src/config.js\n@@\n-bad\n+good\n*** End Patch\nPATCH",
    }),
  })
  collector.ingest({
    type: 'function_call_output',
    call_id: 'exec_old_fail',
    output: 'Chunk ID: 1519ff\nWall time: 0.42 seconds\nProcess exited with code 1\nOutput:\nInvalid patch: context mismatch',
  })

  collector.ingest({ type: 'reasoning', summary: [] })

  // 2) PowerShell-wrapped apply_patch — exit code 0 (or empty output), Codex records CommandExecution instead of FileChange
  collector.ingest({
    type: 'function_call',
    call_id: 'exec_old_pwsh',
    name: 'exec_command',
    arguments: JSON.stringify({
      cmd: "$patch = @'\n*** Begin Patch\n*** Update File: src/config.js\n@@\n-old\n+new\n*** End Patch\n'@; apply_patch $patch",
    }),
  })
  collector.ingest({
    type: 'function_call_output',
    call_id: 'exec_old_pwsh',
    output: 'Chunk ID: b473a5\nWall time: 0.31 seconds\nProcess exited with code 0\nOutput:\nSuccess. Updated the following files:\nM src/config.js',
  })

  // 3) Empty-output completed patch wrapper via exec_command followed by another tool call
  collector.ingest({
    type: 'function_call',
    call_id: 'exec_old_empty_out',
    name: 'exec_command',
    arguments: JSON.stringify({
      cmd: "$p = '*** Begin Patch\n*** Update File: src/ silent.js\n*** End Patch'; apply_patch $p > $null",
    }),
  })
  collector.ingest({
    type: 'function_call_output',
    call_id: 'exec_old_empty_out',
    output: '',
  })

  // Old Turn 1 assistant final answer
  pushMessage('assistant', '第一轮配置解析已修复。')

  // Subsequent Turn 2: normal conversation + final assistant reply
  pushMessage('user', '继续完成上线前检查')
  pushMessage('assistant', '已完成并上线，可以验收。')

  // Final EOF flush at end of history scan
  collector.flushCompleted()

  assert.deepEqual(timeline, [
    'user:修复配置解析问题',
    'tool:exec_old_fail',
    'tool:exec_old_pwsh',
    'tool:exec_old_empty_out',
    'assistant:第一轮配置解析已修复。',
    'user:继续完成上线前检查',
    'assistant:已完成并上线，可以验收。',
  ])
  assert.equal(timeline[timeline.length - 1], 'assistant:已完成并上线，可以验收。')
})
