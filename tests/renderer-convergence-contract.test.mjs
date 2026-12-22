import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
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
  // Claude Code 面板经共用壳渲染状态栏：wrapper 经 profile 声明，壳持共享 StatusBarMetrics。
  const claudeWrapper = readFileSync(join(componentsDir, 'claudeCode', 'index.vue'), 'utf8')
  assert.match(claudeWrapper, /<CliAgentPanelShell/)
  assert.match(claudeWrapper, /panelProfile\.mjs/)
  const claudeProfile = readFileSync(join(componentsDir, 'claudeCode', 'panelProfile.mjs'), 'utf8')
  assert.match(claudeProfile, /statusBar:\s*\{/)
  assert.match(claudeProfile, /modelDisplay:\s*'short'/)
  assert.doesNotMatch(claudeWrapper, /<StatusBarMetrics[\s>]/)
  const codexWrapper = readFileSync(codexIndexPath, 'utf8')
  assert.match(codexWrapper, /<CliAgentPanelShell/)
  assert.match(codexWrapper, /panelProfile\.mjs/)
  const shell = readFileSync(join(componentsDir, 'agentCommon', 'components', 'CliAgentPanelShell.vue'), 'utf8')
  assert.match(shell, /<StatusBarMetrics[\s>]/)
  assert.ok(shell.includes("import StatusBarMetrics from '../components/StatusBarMetrics.vue'"))
  const profile = readFileSync(join(componentsDir, 'codeX', 'panelProfile.mjs'), 'utf8')
  assert.match(profile, /statusBar:\s*\{/)
  assert.match(profile, /modelDisplay:\s*'short'/)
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
  assert.match(shell, /:show-model="profile\.statusBar\.showModel !== false"/)
  assert.match(shell, /:background-task-count="statusBarBackgroundTaskCount"/)
  assert.match(shell, /:compact-disabled="!profile\.capabilities\.compact"/)
  assert.match(shell, /:finalizing="Boolean\(activeTab\?\._awaitingDone && !activeTab\?\.thinking\)"/)
  assert.match(shell, /:compact-hint-key="profile\.i18n\.autoCompactDesc"/)
  assert.match(shell, /:compacting-key="profile\.i18n\.autoCompacting"/)
})

test('CodeX shows finalizing only while awaiting authoritative done after thinking stops', () => {
  const wrapper = readFileSync(codexIndexPath, 'utf8')
  const shell = readFileSync(join(componentsDir, 'agentCommon', 'components', 'CliAgentPanelShell.vue'), 'utf8')
  const profile = readFileSync(join(componentsDir, 'codeX', 'panelProfile.mjs'), 'utf8')

  assert.match(shell, /:finalizing="Boolean\(activeTab\?\._awaitingDone && !activeTab\?\.thinking\)"/)
  assert.match(shell, /runtime\.isTurnLocked\(activeTab\) \? \$t\('agent\.queueMsg'\)/)
  assert.match(wrapper, /<CliAgentPanelShell/)
  assert.match(profile, /isTurnLocked:\s*isCodexTurnLocked/)
})

test('CodeX acknowledges the first queued message without starting a second run', () => {
  const shell = readFileSync(join(componentsDir, 'agentCommon', 'components', 'CliAgentPanelShell.vue'), 'utf8')
  const profile = readFileSync(join(componentsDir, 'codeX', 'panelProfile.mjs'), 'utf8')

  assert.match(shell, /const hadQueuedInput = Boolean\(tab\._queuedInput\)/)
  assert.match(shell, /ElMessage\.info\(\{ message: t\(profile\.i18n\.queued\), duration: 1600 \}\)/)
  assert.match(profile, /queued:\s*'agent\.codexQueued'/)
})

test('all four panels converge on the shared shell and shared settings components', () => {
  const panels = ['claudeCode', 'codeX', 'antigravity', 'codeBuddy']
  for (const panel of panels) {
    const wrapper = readFileSync(join(componentsDir, panel, 'index.vue'), 'utf8')
    const profile = readFileSync(join(componentsDir, panel, 'panelProfile.mjs'), 'utf8')
    const settings = readFileSync(join(componentsDir, panel, 'components', 'APISetting.vue'), 'utf8')
    assert.match(wrapper, /<CliAgentPanelShell/, panel)
    assert.match(wrapper, /panelProfile\.mjs/, panel)
    assert.match(profile, /createCliAgentPanelProfile\(/, panel)
    assert.doesNotMatch(wrapper, /switchToCodex|switchToClaude|switchAgent/, panel)
    assert.match(settings, /<SettingsPageShell/, panel)
    assert.match(settings, /<ProviderChannelsSettings/, panel)
    assert.match(settings, /<CliEnvironmentSetting/, panel)
  }
})

test('Legacy private toolbar and popup files removed in Wave 3 D1 stay gone', () => {
  const removed = [
    'claudeCode/components/InputToolbar.vue',
    'claudeCode/components/MentionPopup.vue',
    'claudeCode/components/ClaudeToolbar.vue',
    'claudeCode/components/HistorySidebar.vue',
    'claudeCode/components/ProjectTabs.vue',
    'claudeCode/components/ConfirmDialog.vue',
    'claudeCode/components/ImageAttachmentBar.vue',
    'claudeCode/components/ImageLightbox.vue',
    'claudeCode/components/BusyBanner.vue',
    'claudeCode/components/ClaudeSidebar.vue',
    'claudeCode/components/ProviderForm.vue',
    'claudeCode/components/SelectModel.vue',
    'claudeCode/components/SlashPopup.vue',
    'claudeCode/components/taskBar/ClaudeTaskBar.vue',
    'claudeCode/components/messages/MessageList.vue',
    'claudeCode/components/messages/SpecialContentCard.vue',
    'claudeCode/components/messages/UserMessageBubble.vue',
    'claudeCode/components/messages/tools/ToolAskQuestion.vue',
    'claudeCode/components/messages/tools/ToolAgent.vue',
    'claudeCode/composables/useSlashCommands.js',
    'codeX/components/InputToolbar.vue',
    'codeX/components/MentionPopup.vue',
    'codeX/components/CodexToolbar.vue',
    'codeX/components/HistorySidebar.vue',
    'codeX/components/ProjectTabs.vue',
    'codeX/components/ProviderForm.vue',
    'codeX/components/SelectModel.vue',
    'codeX/components/SlashPopup.vue',
    'codeX/components/messages/MessageList.vue',
    'codeX/components/messages/MessageItem.vue',
    'codeX/components/messages/ToolMessageCard.vue',
    'codeX/components/messages/tools/ToolAskQuestion.vue',
  ]
  for (const file of removed) {
    assert.equal(existsSync(join(componentsDir, file)), false, `${file} should be deleted`)
  }
})

console.log('renderer convergence contract test passed')
