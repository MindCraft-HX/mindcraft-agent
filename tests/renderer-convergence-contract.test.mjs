import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'

const rootDir = process.cwd()
const componentsDir = join(rootDir, 'packages', 'agent', 'src', 'components')
const sharedStatusBarPath = join(componentsDir, 'agentCommon', 'components', 'StatusBarMetrics.vue')
const codexIndexPath = join(componentsDir, 'codeX', 'index.vue')

function collectFiles(dir, predicate, acc = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name)
    if (entry.isDirectory()) {
      collectFiles(fullPath, predicate, acc)
      continue
    }
    if (predicate(fullPath)) acc.push(fullPath)
  }
  return acc
}

test('StatusBarMetrics has a single shared implementation', () => {
  const files = collectFiles(componentsDir, (file) => file.endsWith('StatusBarMetrics.vue'))
    .map((file) => relative(rootDir, file).replace(/\\/g, '/'))

  assert.deepEqual(files, [
    'packages/agent/src/components/agentCommon/components/StatusBarMetrics.vue',
  ])
})

test('ClaudeCode and CodeX renderers import the shared StatusBarMetrics component', () => {
  const expectedImport = "import StatusBarMetrics from '../agentCommon/components/StatusBarMetrics.vue'"
  for (const file of [
    join(componentsDir, 'claudeCode', 'index.vue'),
    join(componentsDir, 'codeX', 'index.vue'),
  ]) {
    const source = readFileSync(file, 'utf8')
    assert.match(source, /<StatusBarMetrics[\s>]/)
    assert.ok(source.includes(expectedImport), `${relative(rootDir, file)} must import the shared status bar`)
  }
})

test('shared StatusBarMetrics keeps provider differences as props', () => {
  const source = readFileSync(sharedStatusBarPath, 'utf8')

  assert.match(source, /modelDisplay/)
  assert.match(source, /compactHintKey/)
  assert.match(source, /compactingKey/)
  assert.doesNotMatch(source, /codexAutoCompactDesc/)
  assert.doesNotMatch(source, /claudeCode/)
})

test('shared StatusBarMetrics exposes an optional finalizing state', () => {
  const source = readFileSync(sharedStatusBarPath, 'utf8')

  assert.match(source, /finalizing:\s*\{\s*type:\s*Boolean,\s*default:\s*false\s*\}/)
  assert.match(source, /agent\.finalizing/)
})

test('shared shell passes the unified model display, background task count and finalizing state to StatusBarMetrics', () => {
  const shell = readFileSync(join(componentsDir, 'agentCommon', 'components', 'CliAgentPanelShell.vue'), 'utf8')
  const statusBar = readFileSync(sharedStatusBarPath, 'utf8')
  assert.match(statusBar, /modelDisplay:\s*\{\s*type:\s*String,\s*default:\s*'short'\s*\}/)
  assert.match(shell, /:model-display="profile\.statusBar\.modelDisplay"/)
  assert.match(shell, /:background-task-count="statusBarBackgroundTaskCount"/)
  assert.match(shell, /:compact-disabled="!profile\.capabilities\.compact"/)
  assert.match(shell, /:finalizing="Boolean\(activeTab\?\._awaitingDone && !activeTab\?\.thinking\)"/)
  assert.match(shell, /:compact-hint-key="profile\.i18n\.autoCompactDesc"/)
  assert.match(shell, /:compacting-key="profile\.i18n\.autoCompacting"/)
})

test('CodeX shows finalizing only while awaiting authoritative done after thinking stops', () => {
  const source = readFileSync(codexIndexPath, 'utf8')

  assert.match(source, /:finalizing="Boolean\(activeTab\?\._awaitingDone && !activeTab\?\.thinking\)"/)
  assert.match(source, /isCodexTurnLocked\(activeTab\) \? \$t\('agent\.queueMsg'\)/)
})

test('CodeX acknowledges the first queued message without starting a second run', () => {
  const source = readFileSync(codexIndexPath, 'utf8')

  assert.match(source, /const hadQueuedInput = Boolean\(tab\._queuedInput\)/)
  assert.match(source, /ElMessage\.info\(\{ message: t\('agent\.codexQueued'\), duration: 1600 \}\)/)
})

console.log('renderer convergence contract test passed')
