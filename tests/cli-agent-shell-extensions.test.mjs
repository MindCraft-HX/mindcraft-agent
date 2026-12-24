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
  assert.match(template, /:placeholder="[^"]*!activeProject\?\.cwdLocked \? \$t\('agent\.selectFolderFirst'\) : \(!activeTab \? \$t\('agent\.selectOrNewChat'\) : \(runtime\.isTurnLocked\(activeTab\) \? \$t\('agent\.queueMsg'\) : \$t\(appPrefs\.sendShortcut === 'ctrlEnter' \? 'agent\.sendPlaceholderWithCtrlEnter' : 'agent\.sendPlaceholderWithEnter', \{ name: profile\.placeholderName \|\| profile\.title \}\)\)\)"/)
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
  // ModelPalette confirm applies setModel/setEffort serially through the existing shell setters.
  assert.match(script, /if \(selection\.model !== undefined && selection\.model !== null\)\s*\{\s*await setModel\(selection\.model\)/)
  assert.match(script, /if \(selection\.effort\)\s*\{\s*await setEffort\(selection\.effort\)/)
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
  assert.match(template, /<slot name="task-surface" :tab="activeTab" :view="taskSurfaceView">[\s\S]{0,220}<TaskPanel[\s\S]{0,160}<\/slot>/)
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
  assert.match(source, /deriveTabBackgroundTasks\(activeTab\.value\)/)
  assert.match(source, /const statusBarBackgroundTaskCount = computed\(\(\) => backgroundTasks\.value\.length\)/)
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
  assert.match(source, /showModel: \{ type: Boolean, default: true \}/)
  assert.match(source, /v-if="showModel && shortModel"/)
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

  const noModelHtml = await renderComponent(component, { metrics, showModel: false }, { locales })
  const noModelText = textOf(noModelHtml)
  assert.doesNotMatch(noModelText, /opus-4-1|claude-opus/, 'composer already shows the model; status bar hides the duplicate model pill')
  assert.match(noModelText, /in 1\.2k/)
  assert.match(noModelText, /out 300/)
  assert.match(noModelText, /5%/)
  assert.match(noModelText, /9s/)

  const explicitModelHtml = await renderComponent(component, { metrics, showModel: true }, { locales })
  assert.match(textOf(explicitModelHtml), /opus-4-1/, 'other StatusBarMetrics consumers keep the opt-in model display')

  // No data → no context ring / duration is shown (no disabled placeholder).
  const bare = await renderComponent(component, { metrics: { model: '' } }, { locales })
  assert.equal(bare.includes('sb-ring'), false)
  assert.equal(bare.includes('sb-finalizing'), false)
  assert.equal(textOf(bare), '')
})

test('all provider compact tooltips resolve real zh/en copy in normal and compacting states', async () => {
  const providers = [
    ['Claude Code', (await import('../packages/agent/src/components/claudeCode/panelProfile.mjs')).claudePanelProfile],
    ['Codex', (await import('../packages/agent/src/components/codeX/panelProfile.mjs')).codexPanelProfile],
    ['WorkBuddy', (await import('../packages/agent/src/components/codeBuddy/panelProfile.mjs')).codeBuddyPanelProfile],
    ['Antigravity', (await import('../packages/agent/src/components/antigravity/panelProfile.mjs')).antigravityPanelProfile],
  ]
  const expectedHints = {
    'Claude Code': {
      zh: 'Claude Code 根据自动压缩阈值自动管理上下文。',
      en: 'Claude Code manages context based on the auto-compact threshold.',
    },
    Codex: {
      zh: 'CodeX 根据自动压缩阈值自动管理上下文。',
      en: 'CodeX manages context based on auto-compact threshold.',
    },
    WorkBuddy: {
      zh: 'WorkBuddy 根据自动压缩阈值自动管理上下文。',
      en: 'WorkBuddy manages context based on auto-compact threshold.',
    },
    Antigravity: {
      zh: 'Antigravity 当前由 CLI 管理上下文压缩。',
      en: 'Antigravity context compaction is currently managed by the CLI.',
    },
  }
  const metrics = { contextWindow: 100000, contextUsage: 5000 }
  for (const lang of ['zh', 'en']) {
    const { component } = loadSfc(STATUS_BAR, `compact-tooltip-${lang}`, {
      'vue-i18n': { useI18n: () => ({ t: translateWith(locales, lang) }) },
      '../composables/useAnimatedNumber.js': animatedModule,
      '../utils/modelDisplay.mjs': modelDisplayModule,
    })
    for (const [name, profile] of providers) {
      const hintKey = profile.i18n.autoCompactDesc
      const compactingKey = profile.i18n.autoCompacting
      const expectedCompacting = compactingKey.split('.').reduce((value, part) => value?.[part], locales[lang])
      assert.equal(typeof expectedCompacting, 'string', `${name} ${lang} compacting copy exists`)
      assert.ok(expectedCompacting && !expectedCompacting.startsWith('agent.'))

      const normal = textOf(await renderComponent(component, {
        metrics, compactHintKey: hintKey, compactingKey,
      }, { lang, locales }))
      assert.ok(normal.includes(expectedHints[name][lang]), `${name} ${lang} hint is natural localized copy`)
      assert.doesNotMatch(normal, /agent\.[A-Za-z0-9_.]+|=>|function\s*\(/, `${name} ${lang} normal tooltip leaks internals`)

      const compacting = textOf(await renderComponent(component, {
        metrics, compacting: true, compactHintKey: hintKey, compactingKey,
      }, { lang, locales }))
      assert.ok(compacting.includes(expectedCompacting), `${name} ${lang} compacting state is localized`)
      assert.doesNotMatch(compacting, /agent\.[A-Za-z0-9_.]+|=>|function\s*\(/, `${name} ${lang} compacting tooltip leaks internals`)
    }
  }
})

test('shell effort changes apply immediately, show feedback with existing i18n keys and the model button shows the current effort', () => {
  const source = read(SHELL)
  const template = source.slice(0, source.indexOf('<script setup>'))
  assert.match(template, /<ModelPalette[\s\S]{0,900}@effort-change="onModelPaletteEffortChange"/)
  assert.match(source, /function onModelPaletteEffortChange\(effortId\) \{[\s\S]{0,500}setEffort\(effortId\)/)
  assert.match(source, /t\('agent\.thinkingEffort'\)/)
  assert.match(source, /t\('agent\.switchedModel', \{ label: profile\.title, model: modelLabel \}\)/)
  assert.match(source, /t\('agent\.switchedModelEffort', \{ effort: effortText \}\)/)
  assert.match(source, /const modelButtonLabel = computed\(\(\) => \{[\s\S]{0,900}effortDisplayLabel\(activeTab\.value\?\.effort \|\| ''\)/)
  assert.match(source, /effortText \? `\$\{base\} · \$\{effortText\}` : base/)
  assert.match(source, /function effortDisplayLabel\(effortId[\s\S]{0,400}effortLabelKey\(id, option\?\.labelKey \|\| ''\)/)

  // 版本提示只在 gated 档位（max/ultra）不可选时显示：CLI 达标后不再常驻。
  const start = source.indexOf('function resolveModelPaletteVersionHintKey(')
  const end = source.indexOf('\n}', start) + 2
  assert.ok(start >= 0 && end > start)
  const resolveHint = new Function(`${source.slice(start, end)}\nreturn resolveModelPaletteVersionHintKey`)()
  const profile = {
    effort: {
      versionHintKey: 'agent.maxUltraVersionHint',
      gatedOptions: [{ id: 'max' }, { id: 'ultra' }],
    },
  }
  assert.equal(resolveHint(profile, [{ id: 'minimal' }, { id: 'xhigh' }]), 'agent.maxUltraVersionHint')
  assert.equal(resolveHint(profile, [{ id: 'low' }, { id: 'max' }, { id: 'ultra' }]), '')
  assert.equal(resolveHint({ modelPalette: { versionHintKey: 'custom.hint' }, effort: {} }, []), 'custom.hint')
  assert.match(source, /const modelPaletteVersionHintKey = computed\(\(\) => \{[\s\S]{0,260}resolveModelPaletteVersionHintKey\(profile, availableEffortOptions\.value/)
})

test('shell right toolbar separates hover from selected, marks selected run mode with ✓ and adds icons/expanded feedback', () => {
  const source = read(SHELL)
  const template = source.slice(0, source.indexOf('<script setup>'))
  assert.match(template, /run-mode-menu-check[^>]*aria-hidden="true">\{\{ mode\.id === currentRunModeId \? '✓' : '' \}\}/)
  assert.match(template, /:aria-checked="mode\.id === currentRunModeId \? 'true' : 'false'"/)
  assert.match(template, /data-testid="composer-model"[\s\S]{0,700}aria-haspopup="dialog"[\s\S]{0,180}:aria-expanded="modelPaletteVisible \? 'true' : 'false'"/)
  assert.match(template, /data-testid="composer-run-mode"[\s\S]{0,700}:class="\{ open: runModeMenuOpen \}"/)
  assert.match(template, /data-testid="composer-session-options"[\s\S]{0,700}:class="\{ open: sessionOptionsVisible \}"/)
  assert.match(template, /toolbar-pill-icon/)
  assert.match(template, /toolbar-pill-caret/)
  // 图标语义准确：模型=芯片、运行模式=带勾盾牌、会话选项=滑杆；统一 14px 线性 currentColor。
  const modelStart = template.indexOf('data-testid="composer-model"')
  const runStart = template.indexOf('data-testid="composer-run-mode"')
  const sessionStartMarkup = template.indexOf('data-testid="composer-session-options"')
  assert.ok(modelStart >= 0 && runStart > modelStart && sessionStartMarkup > runStart)
  const modelMarkup = template.slice(modelStart, runStart)
  const runMarkup = template.slice(runStart, sessionStartMarkup)
  const sessionMarkup = template.slice(sessionStartMarkup, template.indexOf('</button>', sessionStartMarkup))
  for (const markup of [modelMarkup, runMarkup, sessionMarkup]) {
    assert.match(markup, /<svg class="toolbar-pill-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"/)
    assert.match(markup, /aria-hidden="true"/)
  }
  assert.match(modelMarkup, /<rect x="7" y="7" width="10" height="10" rx="2"/)
  assert.match(modelMarkup, /M9\.5 3\.5V7/)
  assert.doesNotMatch(modelMarkup, /M8 1\.5l1\.7 4\.1/, 'model button is no longer a star')
  assert.match(runMarkup, /M12 3\.5l7 2\.5/, 'run mode uses a shield')
  assert.match(runMarkup, /M9 12l2\.2 2\.2L15\.2 10/)
  assert.doesNotMatch(runMarkup, /M4 3\.5l7 4\.5/, 'run mode is no longer a play/skip glyph')
  assert.match(sessionMarkup, /M4 7h9M17 7h3/, 'session options use sliders')
  assert.match(sessionMarkup, /<circle cx="15" cy="7" r="2"/)
  assert.doesNotMatch(sessionMarkup, /cy="8" r="2\.2"/, 'session options are no longer a gear')
  assert.match(source, /\.cli-toolbar \.toolbar-pill-icon \{ width: 14px; height: 14px; flex-shrink: 0; opacity: 0\.8; \}/)
  // 展开/按下/聚焦反馈
  assert.match(source, /\.cli-toolbar \.mode-select\.open,\s*\r?\n\.cli-toolbar \.mode-select\[aria-expanded="true"\]/)
  assert.match(source, /\.cli-toolbar \.mode-select:focus-visible/)
  assert.match(source, /\.cli-toolbar \.toolbar-btn:focus-visible/)
  assert.match(source, /\.cli-toolbar \.toolbar-btn:active:not\(:disabled\)/)
  // 悬停与选中分开写：选中项有主色底与主色文字，悬停只作用于非选中项
  assert.match(source, /\.cli-toolbar \.run-mode-menu-item:hover:not\(\.active\)/)
  const activeBlock = source.slice(source.indexOf('.cli-toolbar .run-mode-menu-item.active {'), source.indexOf('}', source.indexOf('.cli-toolbar .run-mode-menu-item.active {')))
  assert.match(activeBlock, /color-mix\(in srgb, var\(--cc-primary\)/)
  assert.match(activeBlock, /color: var\(--cc-primary\)/)
  // 会话选项弱化为次级按钮
  const sessionStart = source.lastIndexOf('.cli-toolbar .session-options-btn {')
  const sessionBlock = source.slice(sessionStart, source.indexOf('}', sessionStart))
  assert.match(sessionBlock, /background-color: transparent/)
  assert.match(sessionBlock, /color: var\(--cc-text-muted\)/)
})

test('shell constrains composer and message content to a centered column without touching DOM contract hooks', () => {
  const source = read(SHELL)
  const template = source.slice(0, source.indexOf('<script setup>'))
  assert.match(source, /--cc-content-max-width:\s*900px/)
  assert.match(source, /\.cc-composer-inner \{[\s\S]{0,200}max-width: var\(--cc-content-max-width\)[\s\S]{0,80}margin: 0 auto/)
  assert.match(template, /<div class="cc-input-area"[\s\S]{0,120}<div class="cc-composer-inner">/)
  assert.match(source, /\.cc-messages\.cc-messages-body \{[\s\S]{0,260}var\(--cc-content-max-width\)/)
  for (const hook of [
    'data-testid="composer-model"',
    'data-testid="composer-run-mode"',
    'data-testid="composer-session-options"',
    'data-testid="composer-slash"',
    'data-testid="composer-mention"',
  ]) {
    assert.ok(template.includes(hook), hook)
  }
  assert.match(read('packages/agent/src/components/agentCommon/components/ComposerPlusMenu.vue'), /data-testid="composer-plus"/)
  assert.match(read('packages/agent/src/components/agentCommon/components/ModelPalette.vue'), /class="model-palette-overlay"/)
})

test('shell effort-change handler applies the effort immediately and toasts only on change; confirm dialog announces with existing keys', () => {
  const source = read(SHELL)
  const start = source.indexOf('function onModelPaletteEffortChange(effortId) {')
  const end = source.indexOf('\n}', start) + 2
  const applyEffort = new Function(
    'activeTab', 'paletteHoveredModelId', 'runtimeModelValue', 'setEffort', 'effortDisplayLabel', 'ElMessage', 't',
    `${source.slice(start, end)}\nreturn onModelPaletteEffortChange`,
  )
  const tab = { model: 'claude-opus-4-1-20250805', effort: 'high' }
  const hoveredModelId = { value: '' }
  const currentModelValue = { value: 'claude-opus-4-1-20250805' }
  const toasts = []
  const calls = []
  const handler = applyEffort(
    { value: tab },
    hoveredModelId,
    currentModelValue,
    effort => { calls.push(effort); if (effort === 'max') tab.effort = effort },
    id => (id === 'max' ? '最大' : id),
    { info: payload => toasts.push(payload) },
    key => key,
  )
  hoveredModelId.value = 'claude-sonnet-4-5-20250929'
  handler('max')
  assert.deepEqual(calls, [], 'adjusting slider while previewing an unconfirmed hovered model defers setEffort until confirm')
  hoveredModelId.value = ''
  handler('max')
  assert.deepEqual(calls, ['max'])
  assert.equal(tab.effort, 'max')
  assert.equal(toasts.length, 1)
  assert.equal(toasts[0].message, 'agent.thinkingEffort · 最大')
  handler('max')
  assert.equal(toasts.length, 1, 're-selecting the same effort does not spam the toast')

  const announceStart = source.indexOf('function announceModelSelection(tab,')
  const announceEnd = source.indexOf('\n}', announceStart) + 2
  const announce = new Function(
    'runtimeModelValue', 'profile', 't', 'shortModelName', 'effortDisplayLabel',
    'pushTabMessage', 'smartScrollToBottom', 'saveHistory', 'nextMsgId',
    `${source.slice(announceStart, announceEnd)}\nreturn announceModelSelection`,
  )
  const pushed = []
  const callsLog = []
  const targetTab = { id: 'chat-1', effort: 'max', model: 'claude-opus-4-1-20250805', messages: [] }
  const announceFn = announce(
    { value: 'claude-opus-4-1-20250805' },
    { title: 'Provider' },
    (key, params) => `${key}(${JSON.stringify(params || {})})`,
    value => String(value || '').replace(/^claude-/, '').split('-20')[0],
    id => (id === 'max' ? '最大' : id),
    (tab, msg) => { pushed.push(msg); tab.messages.push(msg) },
    () => callsLog.push('scroll'),
    () => callsLog.push('save'),
    () => `sys-${pushed.length + 1}`,
  )
  announceFn(targetTab, {
    beforeModel: 'claude-sonnet-4-5-20250929',
    beforeEffort: 'high',
    selection: { model: 'claude-opus-4-1-20250805', effort: 'max' },
  })
  assert.equal(pushed.length, 1)
  assert.equal(pushed[0].role, 'system')
  assert.match(pushed[0].text, /agent\.switchedModel/)
  assert.match(pushed[0].text, /agent\.switchedModelEffort/)
  assert.doesNotMatch(pushed[0].text, /agent\.switchedModelNextTurn/, 'idle session does not append next-turn suffix')
  assert.deepEqual(callsLog, ['scroll', 'save'])

  // 运行中（thinking 或 _awaitingDone）切换模型时，末尾追加下一轮生效提示。
  announceFn({ ...targetTab, thinking: true, messages: [] }, {
    beforeModel: 'claude-sonnet-4-5-20250929',
    beforeEffort: 'high',
    selection: { model: 'claude-opus-4-1-20250805', effort: 'max' },
  })
  assert.equal(pushed.length, 2)
  assert.match(pushed[1].text, /agent\.switchedModelNextTurn/)

  announceFn({ ...targetTab, thinking: false, _awaitingDone: true, messages: [] }, {
    beforeModel: 'claude-sonnet-4-5-20250929',
    beforeEffort: 'max',
    selection: { model: 'claude-opus-4-1-20250805', effort: 'max' },
  })
  assert.equal(pushed.length, 3)
  assert.match(pushed[2].text, /agent\.switchedModelNextTurn/)

  assert.equal(locales.zh.agent.switchedModelNextTurn, '（当前回复结束后生效）')
  assert.equal(locales.en.agent.switchedModelNextTurn, ' (takes effect after current reply)')

  // 没有实际变化时不插系统消息。
  announceFn(targetTab, {
    beforeModel: 'claude-opus-4-1-20250805',
    beforeEffort: 'max',
    selection: { model: 'claude-opus-4-1-20250805', effort: 'max' },
  })
  assert.equal(pushed.length, 3)
})
