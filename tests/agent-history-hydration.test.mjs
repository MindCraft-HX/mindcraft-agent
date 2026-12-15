import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { createHistoryHydration } from '../packages/agent/src/components/agentCommon/utils/historyHydration.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('history hydration parameterizes rejected-message and cropped-notice markers', () => {
  const hydration = createHistoryHydration({
    notAcceptedField: '_stubRejected',
    croppedNoticeField: '_stubCropped',
  })
  const disk = [{ id: 1, role: 'user', text: 'older' }]
  const merged = hydration.mergeOlderDiskHistory(
    [{ id: 2, role: 'user', text: 'not accepted', _stubRejected: true }],
    disk,
  )
  assert.deepEqual(merged, { status: 'prepended', prepend: disk })

  const tail = hydration.composeHistoryTail({
    disk: [{ id: 3, role: 'assistant', text: 'answer' }],
    notice: { id: 'notice', role: 'system', text: 'earlier hidden' },
    limit: 1,
  })
  assert.equal(tail.length, 1)
  assert.equal(tail[0]._stubCropped, true)
  assert.equal(hydration.isHistoryCroppedNotice(tail[0]), true)
})

test('WorkBuddy hydration module is a configured compatibility adapter', () => {
  const source = fs.readFileSync(path.join(ROOT, 'packages/agent/src/components/codeBuddy/utils/codebuddyHistoryHydration.mjs'), 'utf8')
  assert.match(source, /createHistoryHydration\(\{/)
  assert.match(source, /notAcceptedField: '_codebuddyNotAccepted'/)
  assert.match(source, /croppedNoticeField: '_codebuddyHistoryCroppedNotice'/)
  assert.match(source, /mergeOlderDiskHistory = hydration\.mergeOlderDiskHistory/)
})
