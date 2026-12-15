import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

import * as queued from '../packages/agent/src/components/agentCommon/utils/queuedInputFlush.mjs'
import * as legacyQueued from '../packages/agent/src/components/codeX/utils/queuedInputFlush.mjs'
import * as routing from '../packages/agent/src/components/agentCommon/utils/sessionRouting.mjs'
import * as legacyRouting from '../packages/agent/src/components/codeX/utils/sessionRouting.mjs'
import * as matchers from '../packages/agent/src/components/agentCommon/utils/toolNameMatchers.mjs'
import * as legacyMatchers from '../packages/agent/src/components/codeX/utils/toolNameMatchers.mjs'
import * as metrics from '../packages/agent/src/components/agentCommon/utils/agentMetricsMerge.mjs'
import * as legacyMetrics from '../packages/agent/src/components/codeX/utils/codexMetricsMerge.mjs'
import * as visible from '../packages/agent/src/components/agentCommon/utils/visibleUserMessages.mjs'
import * as legacyVisible from '../packages/agent/src/components/codeX/utils/visibleUserMessages.mjs'
import * as preview from '../packages/agent/src/components/agentCommon/utils/functionCallToolPreview.mjs'
import * as legacyPreview from '../packages/agent/src/components/codeX/utils/functionCallToolPreview.mjs'
import * as drafts from '../packages/agent/src/components/agentCommon/utils/localDraft.mjs'
import * as legacyDrafts from '../packages/agent/src/components/agentCommon/utils/codexEmptyDraft.mjs'

const require = createRequire(import.meta.url)
const draftsCjs = require('../packages/agent/src/components/agentCommon/utils/localDraft.cjs')
const legacyDraftsCjs = require('../packages/agent/src/components/agentCommon/utils/codexEmptyDraft.cjs')

test('queued input and session routing legacy exports forward to shared utils', () => {
  assert.equal(legacyQueued.resolveQueuedInputFlushTarget, queued.resolveQueuedInputFlushTarget)
  assert.equal(legacyQueued.canFlushQueuedInputTarget, queued.canFlushQueuedInputTarget)
  assert.equal(legacyQueued.shouldQueueRejectedCodexInput, queued.shouldQueueRejectedInput)
  assert.equal(legacyRouting.findChatBySessionId, routing.findChatBySessionId)
  assert.equal(queued.shouldQueueRejectedInput({ reason: 'session_already_running' }), true)
  assert.equal(queued.shouldQueueRejectedInput({ reason: 'invalid_request' }), false)
})

test('tool matchers and function-call previews use provider-neutral shared rules', () => {
  assert.equal(legacyMatchers.isCodeXWriteToolName, matchers.isWriteToolName)
  assert.equal(legacyMatchers.isCodeXEditToolName, matchers.isEditToolName)
  assert.equal(legacyMatchers.isCodeXReadToolName, matchers.isReadToolName)
  assert.equal(legacyMatchers.isCodeXFileMutationToolName, matchers.isFileMutationToolName)
  assert.equal(legacyPreview.buildFunctionCallToolState, preview.buildFunctionCallToolState)
  assert.equal(matchers.isFileMutationToolName('apply_patch'), true)
  assert.deepEqual(
    preview.buildFunctionCallToolState({ toolName: 'write', args: { path: 'a.txt', content: 'new' } })._diffInput,
    { oldStr: '', newStr: 'new' },
  )
})

test('metrics merge legacy exports forward without changing merge semantics', () => {
  assert.equal(legacyMetrics.mergeCodexMetrics, metrics.mergeAgentMetrics)
  assert.equal(legacyMetrics.areCodexMetricsEquivalent, metrics.areAgentMetricsEquivalent)
  assert.deepEqual(
    metrics.mergeAgentMetrics({ gitBranch: 'old', gitChanges: 1 }, {}, { inputTokens: 2 }),
    { gitBranch: 'old', gitChanges: 1, inputTokens: 2 },
  )
})

test('visible-user-message legacy exports forward to shared helpers', () => {
  assert.equal(legacyVisible.isVisibleCodexUserMessage, visible.isVisibleUserMessage)
  assert.equal(legacyVisible.countVisibleCodexUserMessages, visible.countVisibleUserMessages)
  assert.equal(legacyVisible.findFirstVisibleCodexUserMessage, visible.findFirstVisibleUserMessage)
  assert.equal(visible.countVisibleUserMessages([
    { role: 'user', text: 'hello' },
    { role: 'assistant', text: 'answer' },
  ]), 1)
})

test('local draft ESM/CJS exports preserve draft classification and legacy aliases', () => {
  for (const name of ['hasInstructionContent', 'hasVisibleUserMessage', 'isDefaultDraftTitle', 'isMeaningfulLocalDraft', 'isEmptyLocalDraft']) {
    assert.equal(typeof draftsCjs[name], 'function', `${name}: CJS export exists`)
    assert.equal(typeof drafts[name], 'function', `${name}: ESM export exists`)
  }
  assert.equal(legacyDrafts.isDefaultCodexDraftTitle, drafts.isDefaultDraftTitle)
  assert.equal(legacyDrafts.isMeaningfulCodexLocalDraft, drafts.isMeaningfulLocalDraft)
  assert.equal(legacyDrafts.isEmptyCodexLocalDraft, drafts.isEmptyLocalDraft)
  assert.equal(legacyDraftsCjs.isDefaultCodexDraftTitle, draftsCjs.isDefaultDraftTitle)
  assert.equal(legacyDraftsCjs.isMeaningfulCodexLocalDraft, draftsCjs.isMeaningfulLocalDraft)
  assert.equal(legacyDraftsCjs.isEmptyCodexLocalDraft, draftsCjs.isEmptyLocalDraft)

  const empty = { name: '新对话', instruction: { enabled: false } }
  const withBinding = { ...empty, cliSessionId: 'cli-1' }
  for (const implementation of [drafts, draftsCjs]) {
    assert.equal(implementation.isEmptyLocalDraft(empty, []), true)
    assert.equal(implementation.isMeaningfulLocalDraft(withBinding, []), true)
  }
})
