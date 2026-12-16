import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

import { resolveCodeHubSyncedTabId } from '../packages/agent/src/components/codeHub/activeTabSync.mjs'

const tabs = [
  { id: 'claudeCode:proj-drf', agentType: 'claudeCode' },
  { id: 'claudeCode:proj-api', agentType: 'claudeCode' },
  { id: 'codex:proj-1', agentType: 'codex' },
]

test('syncs stale unified tab highlight to active claude project', () => {
  const nextId = resolveCodeHubSyncedTabId({
    tabs,
    agentType: 'claudeCode',
    activeProjectId: 'proj-api',
    currentActiveTabId: 'claudeCode:proj-drf',
  })

  assert.equal(nextId, 'claudeCode:proj-api')
})

test('keeps current tab when active project is missing', () => {
  const nextId = resolveCodeHubSyncedTabId({
    tabs,
    agentType: 'claudeCode',
    activeProjectId: null,
    currentActiveTabId: 'claudeCode:proj-drf',
  })

  assert.equal(nextId, 'claudeCode:proj-drf')
})

test('keeps current tab when target project does not exist in unified tabs', () => {
  const nextId = resolveCodeHubSyncedTabId({
    tabs,
    agentType: 'claudeCode',
    activeProjectId: 'proj-missing',
    currentActiveTabId: 'claudeCode:proj-drf',
  })

  assert.equal(nextId, 'claudeCode:proj-drf')
})

test('new orchestrated Antigravity project syncs from ref or unwrapped expose value', async () => {
  const { readCodeHubPanelActiveProjectId } = await import(
    '../packages/agent/src/components/codeHub/activeTabSync.mjs'
  )
  assert.equal(typeof readCodeHubPanelActiveProjectId, 'function')
  const currentActiveTabId = 'antigravity:proj-old'
  const runtimeTabs = [
    { id: currentActiveTabId, agentType: 'antigravity' },
    { id: 'antigravity:proj-new', agentType: 'antigravity' },
  ]
  for (const panel of [
    { activeProjectId: { value: 'proj-new' } },
    { activeProjectId: 'proj-new' },
  ]) {
    const activeProjectId = readCodeHubPanelActiveProjectId(panel)
    assert.equal(activeProjectId, 'proj-new')
    assert.equal(resolveCodeHubSyncedTabId({
      tabs: runtimeTabs,
      agentType: 'antigravity',
      activeProjectId,
      currentActiveTabId,
    }), 'antigravity:proj-new')
  }

  const source = fs.readFileSync(
    new URL('../packages/agent/src/components/codeHub/index.vue', import.meta.url),
    'utf8',
  )
  assert.ok((source.match(/readCodeHubPanelActiveProjectId\(panel\)/g) || []).length >= 2,
    'debug snapshots and live tab sync must use the same expose-compatible reader')
  assert.doesNotMatch(source, /panel\?\.activeProjectId\?\.value/,
    'public component instances unwrap refs; reading only .value loses the active project')
})
