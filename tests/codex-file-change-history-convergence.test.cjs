const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')

const { __test__ } = require('../packages/agent/electron/codexAgent.js')

function writeJsonl(filePath, rows) {
  fs.writeFileSync(filePath, rows.map(row => JSON.stringify(row)).join('\n') + '\n', 'utf8')
}

function run() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-codex-file-change-'))
  try {
    const filePath = path.join(dir, 'session.jsonl')
    writeJsonl(filePath, [
      {
        timestamp: '2026-07-14T09:41:16.968Z',
        type: 'response_item',
        payload: {
          type: 'custom_tool_call', call_id: 'call-wrapper', name: 'exec', status: 'completed',
          input: [
            '*** Begin Patch',
            '*** Update File: tests/a.mjs',
            '*** Update File: tests/b.mjs',
            '*** End Patch',
          ].join('\n'),
        },
      },
      {
        timestamp: '2026-07-14T09:41:17.007Z',
        type: 'event_msg',
        payload: {
          type: 'patch_apply_end', call_id: 'exec-patch', turn_id: 'turn-1', success: true, status: 'completed',
          changes: {
            'tests/a.mjs': { type: 'update', unified_diff: '@@ -1 +1 @@\n-old a\n+new a' },
            'tests/b.mjs': { type: 'update', unified_diff: '@@ -1 +1 @@\n-old b\n+new b' },
          },
        },
      },
      {
        timestamp: '2026-07-14T09:41:17.317Z',
        type: 'response_item',
        payload: { type: 'custom_tool_call_output', call_id: 'call-wrapper', output: 'ok' },
      },
    ])

    const history = __test__.readSessionFileRange(filePath, 0, 60)
    const fileChanges = history.messages.filter(message => message.rawType === 'file_change')
    assert.equal(fileChanges.length, 1)
    assert.equal(fileChanges[0].toolUseId, 'call-wrapper')
    const parsed = JSON.parse(fileChanges[0].text)
    assert.equal(parsed.changes.length, 2)
    assert.match(parsed.changes[0].unified_diff, /\+new a/)
    assert.match(parsed.changes[1].unified_diff, /\+new b/)

    // Regression: old-turn exec_command(apply_patch) without FileChange (failed patch or
    // PowerShell wrapper) must flush in-place inside its own turn in both page=0 and page>0,
    // never teleporting to the bottom below later turns' final assistant answer.
    const multiTurnPath = path.join(dir, 'multi-turn-patch-order.jsonl')
    writeJsonl(multiTurnPath, [
      { timestamp: '2026-12-22T08:20:00.000Z', type: 'event_msg', payload: { type: 'task_started', turn_id: 'turn-old' } },
      {
        timestamp: '2026-12-22T08:20:01.000Z',
        type: 'response_item',
        payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '第一轮：打补丁修复' }] },
      },
      {
        timestamp: '2026-12-22T08:20:02.000Z',
        type: 'response_item',
        payload: {
          type: 'function_call',
          call_id: 'exec_command_47_fail',
          name: 'exec_command',
          arguments: JSON.stringify({
            cmd: "apply_patch <<'PATCH'\n*** Begin Patch\n*** Update File: src/app.js\n@@\n-broken\n+fixed\n*** End Patch\nPATCH",
          }),
        },
      },
      {
        timestamp: '2026-12-22T08:20:03.000Z',
        type: 'response_item',
        payload: {
          type: 'function_call_output',
          call_id: 'exec_command_47_fail',
          output: 'Chunk ID: 1519ff\nWall time: 1.84 seconds\nProcess exited with code 1\nOutput:\nInvalid patch: context mismatch',
        },
      },
      { timestamp: '2026-12-22T08:20:04.000Z', type: 'response_item', payload: { type: 'reasoning', summary: [] } },
      {
        timestamp: '2026-12-22T08:20:05.000Z',
        type: 'response_item',
        payload: {
          type: 'function_call',
          call_id: 'exec_command_48_pwsh',
          name: 'exec_command',
          arguments: JSON.stringify({
            cmd: "$patch = @'\n*** Begin Patch\n*** Update File: src/app.js\n@@\n-old\n+new\n*** End Patch\n'@; apply_patch $patch",
          }),
        },
      },
      {
        timestamp: '2026-12-22T08:20:06.000Z',
        type: 'response_item',
        payload: {
          type: 'function_call_output',
          call_id: 'exec_command_48_pwsh',
          output: 'Chunk ID: b473a5\nWall time: 0.40 seconds\nProcess exited with code 0\nOutput:\nSuccess. Updated the following files:\nM src/app.js',
        },
      },
      {
        timestamp: '2026-12-22T08:20:07.000Z',
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'assistant',
          phase: 'final_answer',
          internal_chat_message_metadata_passthrough: { turn_id: 'turn-old' },
          content: [{ type: 'output_text', text: '第一轮处理完毕。' }],
        },
      },
      { timestamp: '2026-12-22T08:20:08.000Z', type: 'event_msg', payload: { type: 'task_complete', turn_id: 'turn-old' } },
      { timestamp: '2026-12-23T10:00:00.000Z', type: 'event_msg', payload: { type: 'task_started', turn_id: 'turn-new' } },
      {
        timestamp: '2026-12-23T10:00:01.000Z',
        type: 'response_item',
        payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '第二轮：验证并交付' }] },
      },
      {
        timestamp: '2026-12-23T10:00:02.000Z',
        type: 'response_item',
        payload: {
          type: 'function_call',
          call_id: 'exec_command_49_ok',
          name: 'exec_command',
          arguments: JSON.stringify({
            cmd: "apply_patch <<'PATCH'\n*** Begin Patch\n*** Update File: src/release.js\n@@\n-v1\n+v2\n*** End Patch\nPATCH",
          }),
        },
      },
      {
        timestamp: '2026-12-23T10:00:03.000Z',
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          item: {
            type: 'FileChange',
            id: 'exec_command_49_ok',
            status: 'completed',
            changes: {
              'src/release.js': { type: 'update', unified_diff: '@@ -1 +1 @@\n-v1\n+v2\n' },
            },
          },
        },
      },
      {
        timestamp: '2026-12-23T10:00:04.000Z',
        type: 'response_item',
        payload: {
          type: 'function_call_output',
          call_id: 'exec_command_49_ok',
          output: 'Exit code: 0\nSuccess. Updated the following files:\nM src/release.js',
        },
      },
      {
        timestamp: '2026-12-23T10:00:05.000Z',
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'assistant',
          phase: 'final_answer',
          internal_chat_message_metadata_passthrough: { turn_id: 'turn-new' },
          content: [{ type: 'output_text', text: '已完成并上线，可以验收。' }],
        },
      },
      { timestamp: '2026-12-23T10:00:06.000Z', type: 'event_msg', payload: { type: 'task_complete', turn_id: 'turn-new' } },
    ])

    const fullPage = __test__.readSessionFileRange(multiTurnPath, 0, 60)
    assert.deepEqual(
      fullPage.messages.map(m => (m.role === 'tool' ? `${m.rawType}:${m.toolUseId}` : `${m.role}:${m.text}`)),
      [
        'user:第一轮：打补丁修复',
        'function_call:exec_command_47_fail',
        'function_call:exec_command_48_pwsh',
        'assistant:第一轮处理完毕。',
        'user:第二轮：验证并交付',
        'file_change:exec_command_49_ok',
        'assistant:已完成并上线，可以验收。',
      ],
    )

    // With pageSize=3 on page=0, old Turn 1 commands must slide out of the recent window
    // instead of sinking below the latest assistant final reply.
    const recentWindow = __test__.readSessionFileRange(multiTurnPath, 0, 3)
    assert.deepEqual(
      recentWindow.messages.map(m => (m.role === 'tool' ? `${m.rawType}:${m.toolUseId}` : `${m.role}:${m.text}`)),
      [
        'user:第二轮：验证并交付',
        'file_change:exec_command_49_ok',
        'assistant:已完成并上线，可以验收。',
      ],
    )

    // Also verify page > 0 collectMessage branch preserves chronological tool flush before assistant reply
    const olderPage = __test__.readSessionFileRange(multiTurnPath, 1, 2)
    const olderIdxPwsh = olderPage.messages.findIndex(m => m.toolUseId === 'exec_command_48_pwsh')
    const olderIdxAssistant = olderPage.messages.findIndex(m => m.role === 'assistant' && m.text === '第一轮处理完毕。')
    if (olderIdxPwsh !== -1 && olderIdxAssistant !== -1) {
      assert.ok(olderIdxPwsh < olderIdxAssistant, 'page > 0 must flush completed patch command before following assistant message')
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

run()
console.log('codex file-change history convergence tests passed')
