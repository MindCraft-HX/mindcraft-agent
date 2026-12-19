import test from 'node:test'
import assert from 'node:assert/strict'

import {
  checkStyle,
  checkTemplate,
  loadLocales,
  loadSfc,
  read,
  renderComponent,
  textOf,
  translateWith,
} from './helpers/sfc-ssr.mjs'

const locales = loadLocales()
const SHELL = 'packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue'
const STATUS_BAR = 'packages/agent/src/components/agentCommon/components/StatusBarMetrics.vue'
const HISTORY = 'packages/agent/src/components/agentCommon/components/HistorySidebar.vue'

const modelDisplayModule = await import('../packages/agent/src/components/agentCommon/utils/modelDisplay.mjs')
const animatedModule = await import('../packages/agent/src/components/agentCommon/composables/useAnimatedNumber.js')

test('shared shell compiles with the new declarative slots and keeps the inspected anchors', () => {
  const { descriptor, source } = checkTemplate(SHELL, 'a1-shell-extensions')
  checkStyle(descriptor, SHELL, 'a1-shell-extensions')
  for (const anchor of [
    'const panelCapabilities = ref(null)',
    'async function sendMessage(',
    'function modelForTab(',
    'function setModel(',
    'function setRunMode(',
    'function setEffort(',
    'if (!profile.getRunModeRuntime) return profile.runModes',
    'profile.getModelRuntime?.',
    'profile.composables',
    'resolveEffortOptions',
    'profile.runModes',
    'if (data.model && !profile.getModelRuntime && !tab._modelExplicit) tab.model = data.model',
  ]) {
    assert.ok(source.includes(anchor), `anchor kept: ${anchor}`)
  }
})

test('shell mounts PanelTopBar after ProjectTabs and opens folders through the shell', () => {
  const source = read(SHELL)
  const template = source.slice(0, source.indexOf('<script setup>'))
  const tabsIndex = template.indexOf('<ProjectTabs')
  const topBarIndex = template.indexOf('<PanelTopBar')
  const contentIndex = template.indexOf('<div class="cc-content">')
  assert.ok(tabsIndex >= 0 && topBarIndex > tabsIndex && contentIndex > topBarIndex)
  assert.match(template, /<PanelTopBar\s+v-if="profile\.capabilities\.topBar"[\s\S]{0,240}@select-dir="selectDir\(activeProject\)"[\s\S]{0,80}@open-dir="openCwd"/)
  const openCwd = source.slice(source.indexOf('function openCwd(cwd) {'), source.indexOf('\n}', source.indexOf('function openCwd(cwd) {')) + 2)
  assert.match(openCwd, /window\.electronAPI\?\.openFolder\?\.\(target\)/)
})

test('shell input placeholder, / button, plus menu and composer loading follow the contract', () => {
  const source = read(SHELL)
  const template = source.slice(0, source.indexOf('<script setup>'))
  assert.match(template, /:placeholder="[^"]*!activeProject\?\.cwdLocked \? \$t\('agent\.selectFolderFirst'\) : \(!activeTab \? \$t\('agent\.selectOrNewChat'\) : \(runtime\.isTurnLocked\(activeTab\) \? \$t\('agent\.queueMsg'\) : \$t\('agent\.sendPlaceholderWithEnter', \{ name: profile\.placeholderName \|\| profile\.title \}\)\)\)"/)
  assert.match(template, /:disabled="!activeProject\?\.cwdLocked \|\| !activeTab \|\| isActiveTabHistoryDeferred"/)
  assert.match(template, /data-testid="composer-slash"[^>]*:title="\$t\('agent\.command'\)"/)
  assert.match(template, /:loading="slashLoading"/)
  assert.match(source, /commands: mergedCommands,/)
  assert.match(source, /const slashLoading = ref\(false\)/)
})

test('shell right toolbar renders model, run mode and session options from profile declarations', () => {
  const source = read(SHELL)
  const template = source.slice(0, source.indexOf('<script setup>'))
  assert.match(template, /data-testid="composer-model"[\s\S]{0,260}@click="openModelPalette"/)
  assert.match(template, /data-testid="composer-run-mode"[\s\S]{0,260}@click\.stop="runModeMenuOpen = !runModeMenuOpen"/)
  assert.match(template, /role="menuitem"[\s\S]{0,200}@click="selectRunMode\(mode\.id\)"/)
  assert.match(template, /<SessionOptionsPopover[\s\S]{0,400}:controls="availableSessionControls"/)
  const script = source.slice(source.indexOf('<script setup>'))
  assert.match(script, /const showRunModeControl = computed\(\(\) => \{/)
  assert.match(script, /profile\.toolbar\.runMode/)
  assert.doesNotMatch(script, /profile\.toolbar\?\.model/)
  assert.doesNotMatch(template, /<option[\s\S]{0,120}availableRunModes/)
  assert.doesNotMatch(template, /<option[\s\S]{0,120}availableEffortOptions/)
  // ModelPalette confirm applies setModel/setEffort through the existing shell setters.
  assert.match(script, /if \(selection\.model !== undefined && selection\.model !== null\) setModel\(selection\.model\)/)
  assert.match(script, /if \(selection\.effort\) setEffort\(selection\.effort\)/)
  assert.match(script, /profile\.thinking\?\.get|profile\.thinking\.get\(buildProfileCtx\(\)\)/)
  assert.match(script, /profile\.thinking\.set\(buildProfileCtx\(\), value\)/)
  assert.match(script, /const modelPaletteVersionHintKey = computed/)
})

test('shell session options resolve profile controls, honour set({ok:false}) and save history', () => {
  const source = read(SHELL)
  const start = source.indexOf('function refreshSessionControls()')
  const end = source.indexOf('\nconst availableSessionControls', start)
  const block = source.slice(start, end)
  assert.match(block, /spec\.get \? spec\.get\(ctx\) : null/)
  assert.match(block, /option\.visible\(ctx, value\)/)
  assert.match(block, /spec\.valueLabelKeys/)
  assert.match(block, /disabled: !activeTab\.value \|\| !composerAssistEnabled\.value/)
  const update = source.slice(source.indexOf('async function onSessionControlUpdate('), source.indexOf('\n// 计划总览', source.indexOf('async function onSessionControlUpdate(')))
  assert.match(update, /spec\.set\(buildProfileCtx\(\), value\)/)
  assert.match(update, /if \(result === false \|\| result\?\.ok === false\) return/)
  assert.match(update, /refreshSessionControls\(\)\s*\r?\n\s*saveHistory\(\)/)
})

test('shell wires task surface, plan overview, deferred history and status bar through profile hooks', () => {
  const source = read(SHELL)
  const template = source.slice(0, source.indexOf('<script setup>'))
  assert.match(template, /<TopDock[\s\S]{0,220}:tabs="dockTabs"[\s\S]{0,120}v-model:active-key="dockActiveKey"/)
  assert.match(template, /<slot name="task-surface" :tab="activeTab" :view="taskSurfaceView"><\/slot>/)
  assert.match(template, /v-if="taskTabActive"[\s\S]{0,160}@click="dismissTaskSurface"/)
  assert.match(template, /:currentPlanOverview="currentPlanOverview"/)
  assert.match(template, /@dismissPlanOverview="dismissPlanOverview"/)
  assert.match(template, /v-if="activeTab && isActiveTabHistoryDeferred"[\s\S]{0,700}\$t\('agent\.safeMode'\)[\s\S]{0,400}\$t\('agent\.safeModeHint'\)[\s\S]{0,400}@click="loadDeferredHistory\(activeTab\)"/)
  assert.match(template, /:model-display="profile\.statusBar\.modelDisplay"/)
  assert.match(template, /:background-task-count="statusBarBackgroundTaskCount"/)
  assert.match(template, /:compact-disabled="!profile\.capabilities\.compact"/)
  assert.match(template, /:finalizing="Boolean\(activeTab\?\._awaitingDone && !activeTab\?\.thinking\)"/)

  assert.match(source, /const taskSurfaceView = computed\(\(\) => \{/)
  assert.match(source, /taskSurface\.getView\(tab, buildProfileCtx\(\)\)/)
  assert.match(source, /profile\.taskSurface\?\.dismiss\?\.\(activeTab\.value, buildProfileCtx\(\)\)/)
  assert.match(source, /profile\.taskSurface\?\.toggleCollapsed\?\.\(activeTab\.value, collapsed\)/)
  assert.match(source, /profile\.planOverview\.derive\(activeTab\.value, buildProfileCtx\(\)\)/)
  assert.match(source, /profile\.planOverview\.dismiss\(activeTab\.value, buildProfileCtx\(\{ messageId: payload \}\)\)/)
  assert.match(source, /deferred\.isDeferred\(tab, \{/)
  assert.match(source, /await deferred\?\.load\?\.\(tab, \{/)
  assert.match(source, /profile\.statusBar\?\.backgroundTaskCount/)
})

test('shell wires history sidebar project settings, formatTitle, dialogs slot, managers and first-use check', () => {
  const source = read(SHELL)
  const template = source.slice(0, source.indexOf('<script setup>'))
  assert.match(template, /<HistorySidebar[\s\S]{0,500}:show-project-settings="Boolean\(profile\.projectSettings\)"[\s\S]{0,300}:project-additional-dirs="activeProject\?\.additionalDirectories \|\| \[\]"[\s\S]{0,200}:format-title="profile\.history\?\.formatTitle \|\| null"/)
  assert.match(template, /@addDirectory="addProjectDirectory"[\s\S]{0,80}@removeDirectory="removeProjectDirectory"/)
  assert.match(source, /hooks\.add\(buildProfileCtx\(\)\)/)
  assert.match(source, /hooks\.remove\(buildProfileCtx\(\), index\)/)
  assert.match(template, /<slot name="dialogs" \/>/)
  assert.match(source, /profile\.firstUseCheck\?\.run|profile\.firstUseCheck\.run\(/)
  const mountedStart = source.lastIndexOf('onMounted(async () => {')
  const mounted = source.slice(mountedStart, mountedStart + 900)
  assert.match(mounted, /await loadModelDefaults\(\)\s*\r?\n\s*void loadAccountLoginState\(\)\s*\r?\n\s*void runFirstUseCheck\(\)/)
  const activated = source.slice(source.indexOf('async function handleProviderActivated()'), source.indexOf('function onMindCraftProviderActivated('))
  assert.match(activated, /refreshSessionControls\(\)/)
  assert.match(activated, /refreshActiveSessionInstructionState\(\)/)
  assert.match(activated, /refreshThinkingState\(\)/)
  assert.match(activated, /refreshPanelCapabilities\(\)/)
  assert.match(activated, /loadPanelSlashCommands\(\)/)
  assert.match(activated, /runFirstUseCheck\(\)/)
})

test('shell send path runs local commands before the turn lock and returns a status', () => {
  const source = read(SHELL)
  const start = source.indexOf('async function sendMessage(')
  const end = source.indexOf('\nfunction sendFromStatusBar(', start)
  const send = source.slice(start, end)
  const dispatchIndex = send.indexOf('executeComposerCommand(text, buildProfileCtx())')
  const lockIndex = send.indexOf('if (runtime.isTurnLocked(tab))')
  assert.ok(dispatchIndex > 0 && lockIndex > dispatchIndex, 'local command dispatch happens before the turn-lock queue branch')
  assert.match(send, /return \{ status: 'local-done' \}/)
  assert.match(send, /return \{ status: 'queued' \}/)
  assert.match(send, /return \{ status: 'sent' \}/)
  assert.match(send, /return \{ status: 'rejected'/)
  assert.match(send, /result\?\.outcome === 'done'/)
  assert.match(send, /result\?\.outcome === 'inject'/)
  assert.match(send, /result\?\.outcome === 'inject_async'/)
  assert.match(send, /result\?\.outcome === 'passthrough'/)
  assert.match(send, /if \(result\.toastKey\)/)
  assert.match(send, /pushTabMessage\(tab, \{ id: nextMsgId\(\), role: 'system', text: systemText \}\)/)
  assert.match(send, /profile\.capabilities\?\.sessionInstruction && typeof loadSessionInstructionForTab === 'function'/)
  assert.match(send, /\.\.\.\(sessionInstruction \? \{ sessionInstruction \} : \{\}\)/)
  const applySlash = source.slice(source.indexOf('function applySlash(item) {'), source.indexOf('\nfunction onComposerInput('))
  assert.match(applySlash, /if \(bare === 'model'\)/)
  assert.match(applySlash, /void openModelPalette\(\)/)
})

test('HistorySidebar accepts formatTitle, prefers it and falls back on errors or empty results', () => {
  const source = read(HISTORY)
  assert.match(source, /formatTitle: \{\s*\r?\n\s*type: Function,\s*\r?\n\s*default: null\s*\r?\n\s*\}/)
  const format = source.slice(source.indexOf('function formatSessionTitle(session) {'), source.indexOf('// 格式化文件大小'))
  assert.match(format, /if \(typeof props\.formatTitle === 'function'\)/)
  assert.match(format, /const formatted = props\.formatTitle\(session, \{ t, agentKey: props\.agentKey \}\)/)
  assert.match(format, /if \(typeof formatted === 'string' && formatted\.trim\(\)\) return formatted/)
  assert.match(format, /\} catch \(_\) \{ \/\* fall back to the shared implementation \*\/ \}/)
  assert.match(format, /findFirstVisibleUserMessage/)
  assert.match(source, /\$t\('chat\.refreshList'\)/)
})

test('StatusBarMetrics defaults to the unified short model name and keeps rings/durations declarative', async () => {
  const source = read(STATUS_BAR)
  assert.match(source, /modelDisplay: \{ type: String, default: 'short' \}/)
  assert.match(source, /import \{ shortModelName \} from '\.\.\/utils\/modelDisplay\.mjs'/)
  assert.match(source, /if \(props\.modelDisplay === 'full'\) return model\s*\r?\n\s*return shortModelName\(model\)/)
  assert.doesNotMatch(source, /'claude-short'|claude-/)

  const { component, descriptor, filename } = loadSfc(STATUS_BAR, 'a1-status-bar', {
    'vue-i18n': { useI18n: () => ({ t: translateWith(locales, 'zh') }) },
    '../composables/useAnimatedNumber.js': animatedModule,
    '../utils/modelDisplay.mjs': modelDisplayModule,
  })
  checkStyle(descriptor, filename, 'a1-status-bar')
  const metrics = {
    model: 'claude-opus-4-1-20250805',
    inputTokens: 1200,
    outputTokens: 300,
    cacheReadTokens: 0,
    contextWindow: 100000,
    contextUsage: 5000,
    durationMs: 9000,
  }
  const shortHtml = await renderComponent(component, { metrics }, { locales })
  assert.match(textOf(shortHtml), /opus-4-1/)
  assert.equal(shortHtml.includes('20250805'), false)
  assert.match(textOf(shortHtml), /5%/)
  assert.match(textOf(shortHtml), /9s/)

  const fullHtml = await renderComponent(component, { metrics, modelDisplay: 'full' }, { locales })
  assert.match(textOf(fullHtml), /claude-opus-4-1-20250805/)

  const legacyShort = await renderComponent(component, { metrics, modelDisplay: 'claude-short' }, { locales })
  assert.match(textOf(legacyShort), /opus-4-1/)

  // No data → no context ring / duration is shown (no disabled placeholder).
  const bare = await renderComponent(component, { metrics: { model: '' } }, { locales })
  assert.equal(bare.includes('sb-ring'), false)
  assert.equal(bare.includes('sb-finalizing'), false)
  assert.equal(textOf(bare), '')
})
