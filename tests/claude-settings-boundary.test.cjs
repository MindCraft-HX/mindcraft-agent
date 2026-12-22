const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const repoRoot = path.resolve(__dirname, '..')
const claudeAgentPath = path.join(repoRoot, 'packages/agent/electron/claudeAgent.js')
const claudeChannelAdapterPath = path.join(repoRoot, 'packages/agent/src/components/claudeCode/utils/channelAdapter.mjs')
const claudeChannelFieldsPath = path.join(repoRoot, 'packages/agent/src/components/claudeCode/components/ClaudeChannelFields.vue')
const claudeApiSettingPath = path.join(repoRoot, 'packages/agent/src/components/claudeCode/components/APISetting.vue')
const claudeIndexPath = path.join(repoRoot, 'packages/agent/src/components/claudeCode/index.vue')

test('claude settings writes strip MindCraft-owned fields before writing official settings.json', () => {
  const source = fs.readFileSync(claudeAgentPath, 'utf8')

  assert.match(source, /function sanitizeClaudeSettingsForWrite\(/)

  for (const field of [
    'key',
    'url',
    'apiKey',
    'primaryApiKey',
    'baseURL',
    'apiBaseUrl',
    'permissionPolicy',
    'pathToClaudeCodeExecutable',
    'gitMirrorUrl',
    'memoryInjectMode',
    'theme',
  ]) {
    assert.match(
      source,
      new RegExp(`delete\\s+next\\.${field}\\b`),
      `expected sanitizeClaudeSettingsForWrite to strip ${field}`,
    )
  }

  assert.match(
    source,
    /function writeGlobalSettings\(obj\)[\s\S]*sanitizeClaudeSettingsForWrite\(obj/,
    'expected writeGlobalSettings to sanitize official settings writes',
  )
  assert.match(
    source,
    /const merged = sanitizeClaudeSettingsForWrite\(\{ \.\.\.existing, \.\.\.patch \}, \{\s*preserveExistingInternal: true,/,
    'expected claude-patch-settings-json to sanitize merged settings',
  )
  assert.match(
    source,
    /next = sanitizeClaudeSettingsForWrite\(next, \{\s*preserveExistingInternal: true,/,
    'expected claude-repair-settings-json to sanitize repaired settings',
  )
})

test('claude memory inject mode is MindCraft-owned and persisted outside official settings.json', () => {
  const source = fs.readFileSync(claudeAgentPath, 'utf8')

  assert.match(source, /function readMemoryInjectMode\(/)
  assert.match(source, /internalConf\.get\('claudeMemoryInjectMode'/)
  assert.match(source, /internalConf\.set\('claudeMemoryInjectMode', mode\)/)
  assert.doesNotMatch(
    source,
    /sj\.memoryInjectMode\s*=\s*mode[\s\S]{0,240}fs\.writeFileSync\(settingsPath/,
    'memoryInjectMode must not be directly written to ~/.claude/settings.json',
  )
})

test('claude provider activation syncs official runtime settings without legacy projection', () => {
  const source = fs.readFileSync(claudeAgentPath, 'utf8')
  const activationStart = source.indexOf('ipcMain.handle(CLAUDE_CHANNELS.ACTIVATE_PROVIDER')
  const activationEnd = source.indexOf('ipcMain.handle(CLAUDE_CHANNELS.GET_SELECTED_TIER', activationStart)
  const activationBody = source.slice(activationStart, activationEnd)

  assert.match(
    source,
    /async function handleClaudeAgentQuery[\s\S]*const runtime = resolveEffectiveRuntimeConfig\(\)/,
    'expected claude-agent-query to use effective active provider runtime config',
  )
  assert.match(
    source,
    /function buildClaudeRuntimeSettingsPatch\(/,
    'expected helper to build runtime settings patch from active provider config',
  )
  const resolverStart = source.indexOf('function resolveEffectiveRuntimeConfig()')
  const resolverEnd = source.indexOf('function buildClaudeRuntimeSettingsPatch(', resolverStart)
  assert.doesNotMatch(
    source.slice(resolverStart, resolverEnd),
    /confSet\(/,
    'runtime resolution must stay read-only; projection belongs to explicit activation/setter paths',
  )
  assert.match(
    source,
    /function patchClaudeRuntimeSettings\(/,
    'expected shared official settings patch helper for provider activation/runtime sync',
  )
  // T195 Phase 1: legacy confSet('claudeProviders', ...) write projection removed.
  // Provider writes go through SQLite only; confGet('claudeProviders') remains as read fallback.
  assert.doesNotMatch(
    source,
    /confSet\('claudeProviders', \{ providers, activeIdx \}\)/,
    'T195: confSet claudeProviders legacy write projection must be removed',
  )
  const saveStart = source.indexOf('ipcMain.handle(CLAUDE_CHANNELS.SET_PROVIDERS')
  const saveEnd = source.indexOf('ipcMain.handle(CLAUDE_CHANNELS.ACTIVATE_PROVIDER', saveStart)
  assert.doesNotMatch(
    source.slice(saveStart, saveEnd),
    /confSet|patchClaudeRuntimeSettings/,
    'saving provider rows must not activate or project runtime configuration',
  )
  assert.match(source.slice(saveStart, saveEnd), /previousActive\?\.id[\s\S]*Active provider changes require activation/)
  assert.match(
    source,
    /ipcMain\.handle\(CLAUDE_CHANNELS\.ACTIVATE_PROVIDER[\s\S]*const runtimeConfig = resolveEffectiveRuntimeConfig\(\)[\s\S]*patchClaudeRuntimeSettings\(buildClaudeRuntimeSettingsPatch\(\{[\s\S]*\.\.\.runtimeConfig,[\s\S]*effortLevel/,
    'expected provider activation to sync official runtime settings from active provider in main process',
  )
  assert.match(
    source,
    /const patch = \{ model: actualModel, effortLevel \}/,
    'official runtime projection must include provider effort together with the model',
  )
  assert.doesNotMatch(
    activationBody,
    /setClaudePrefs|confSet\('(tierModels|claudeSelectedTier|claudeModel|claudeEffortLevel)'/,
    'provider activation must not persist a second copy of provider defaults outside SQLite',
  )
  assert.match(activationBody, /active\.tierModels = tierModels[\s\S]*active\.selectedTier = selectedTier[\s\S]*active\.effortLevel = effortLevel/)
  assert.match(activationBody, /catch \(e\) \{[\s\S]*writeClaudeProviders\(previousState\)[\s\S]*rolledBack/)
  assert.match(source, /function readActiveClaudeProviderDefaults\(\)/)
  assert.match(source, /normalizeClaudeTierData\(active\.config \|\| \{\}, \{[\s\S]*tierModels: active\.tierModels,[\s\S]*selectedTier: active\.selectedTier/)
  assert.match(source, /GET_EFFORT_LEVEL, async \(\) => \{[\s\S]*readClaudeProviders\(\)[\s\S]*return readEffortLevel\(\)/)
  assert.match(source, /GET_SELECTED_TIER, async \(\) => \{[\s\S]*readClaudeProviders\(\)[\s\S]*readActiveClaudeProviderDefaults\(\)\.selectedTier/)
  assert.match(source, /setClaudeProvidersStateShadow\(getProviders\(db, 'claude'\)\)/)
  assert.match(source, /activeIdx: activeIdx >= 0 && activeIdx < providers\.length \? activeIdx : -1/)
})

test('claude reused query failures finalize the run instead of leaving session stuck in running state', () => {
  const source = fs.readFileSync(claudeAgentPath, 'utf8')

  assert.match(
    source,
    /async function finalizeReusedQueryFailure\(existingSession, err\)/,
    'expected reused-query failure finalizer helper',
  )
  assert.match(
    source,
    /finalizeReusedQueryFailure\(existing, err\)/,
    'expected reused-query streamInput catch to delegate to failure finalizer',
  )
  assert.match(
    source,
    /routing\.action === 'replace'[\s\S]*existing\.abortController\?\.abort[\s\S]*releaseClaudeRun\(chatKey, existing\.runId\)/,
    'expected a Query trailing after result to be replaced instead of receiving streamInput',
  )
  assert.match(
    source,
    /isClaudeBackgroundCleanupResult\(msg\)\) \{[\s\S]*sawAnySdkResult = true[\s\S]*continue/,
    'expected background task cleanup results to remain distinct from user turn results',
  )
  assert.match(
    source,
    /async function finalizeReusedQueryFailure\(existingSession, err\)[\s\S]*safeSend\(sender, CLAUDE_CHANNELS\.AGENT_DONE, donePayload\)/,
    'expected reused-query failure finalizer to emit claude-agent-done',
  )
  assert.match(
    source,
    /async function finalizeReusedQueryFailure\(existingSession, err\)[\s\S]*clearCurrentTurn\(chatKey\)[\s\S]*releaseClaudeRun\(chatKey, existingSession\.runId\)[\s\S]*pendingSessionMetaByChatKey\.delete\(chatKey\)/,
    'expected reused-query failure finalizer to clear runtime state after terminal failure',
  )
})

test('claude provider config editor keeps MindCraft app fields out of official config JSON', async () => {
  const adapterSource = fs.readFileSync(claudeChannelAdapterPath, 'utf8')
  const fieldsSource = fs.readFileSync(claudeChannelFieldsPath, 'utf8')
  const {
    sanitizeClaudeSettingsConfig,
    writeClaudeChannelProvider,
  } = await import('../packages/agent/src/components/claudeCode/utils/channelAdapter.mjs')

  assert.match(adapterSource, /export function sanitizeClaudeSettingsConfig\(/)
  assert.match(fieldsSource, /function writeConfig\(config\) \{\s*const parsed = sanitizeClaudeSettingsConfig\(config\)/)
  assert.match(fieldsSource, /function handleToggle\(key, checked\) \{\s*const config = readConfig\(\)/)

  const sanitized = sanitizeClaudeSettingsConfig({
    key: 'sk-secret',
    url: 'https://api.example.invalid',
    apiKey: 'sk-secret',
    primaryApiKey: 'sk-secret',
    baseURL: 'https://api.example.invalid',
    apiBaseUrl: 'https://api.example.invalid',
    permissionPolicy: 'allow_all',
    theme: 'dark',
    website: 'https://example.invalid',
    note: 'internal',
    language: 'zh-CN',
    ANTHROPIC_AUTH_TOKEN: 'sk-secret',
    ANTHROPIC_BASE_URL: 'https://api.example.invalid',
    alwaysThinkingEnabled: true,
    env: {
      ANTHROPIC_AUTH_TOKEN: 'sk-secret',
      ANTHROPIC_BASE_URL: 'https://api.example.invalid',
      CUSTOM_ENV: '1',
    },
  })

  for (const field of [
    'key',
    'url',
    'apiKey',
    'primaryApiKey',
    'baseURL',
    'apiBaseUrl',
    'permissionPolicy',
    'theme',
    'website',
    'note',
    'language',
    'ANTHROPIC_AUTH_TOKEN',
    'ANTHROPIC_BASE_URL',
  ]) {
    assert.equal(field in sanitized, false, `expected sanitizeClaudeSettingsConfig to strip top-level ${field}`)
  }
  assert.equal(sanitized.alwaysThinkingEnabled, true)
  assert.deepEqual(sanitized.env, { CUSTOM_ENV: '1' })

  const written = writeClaudeChannelProvider({
    name: 'Test',
    key: 'sk-ant-test',
    url: 'https://api.example.invalid',
    language: 'zh-CN',
    permissionPolicy: 'allow_all',
    selectedTier: 'sonnet',
    tierModels: { sonnet: 'claude-sonnet-4-5' },
    effortLevel: 'high',
    config: { permissionPolicy: 'allow_all', language: 'zh-CN', customFlag: true },
  })
  assert.equal('permissionPolicy' in written.config, false, 'channel config JSON must not embed MindCraft permissionPolicy')
  assert.equal('language' in written.config, false, 'channel config JSON must not embed MindCraft app language')
  assert.equal(written.config.customFlag, true)
})

test('claude autoCompactWindow survives external settings.json rewrites via shadow restore', () => {
  const source = fs.readFileSync(claudeAgentPath, 'utf8')

  const setStart = source.indexOf('ipcMain.handle(CLAUDE_CHANNELS.SET_AUTO_COMPACT_WINDOW')
  const setEnd = source.indexOf('function readLanguage()', setStart)
  const setBody = source.slice(setStart, setEnd)
  assert.match(
    setBody,
    /internalConf\.set\('claudeAutoCompactWindowShadow', s\.autoCompactWindow\)/,
    'saving a compact window must refresh the shadow copy',
  )
  assert.match(
    setBody,
    /internalConf\.set\('claudeAutoCompactWindowShadow', 0\)/,
    'clearing the compact window must clear the shadow so refills fall back to the default',
  )

  assert.match(
    source,
    /const shadow = Number\(internalConf\.get\('claudeAutoCompactWindowShadow', 0\)\)/,
    'run-start refill must consult the shadow copy before writing the default',
  )
  assert.match(
    source,
    /s\.autoCompactWindow = restored \? Math\.round\(shadow\) : 200000/,
    'run-start refill must restore the shadow value instead of always writing the default',
  )
  assert.match(
    source,
    /logRunLifecycleEvent\('claude:settings-autocompact-refill', \{\s*chatKey, runId, value: s\.autoCompactWindow,\s*source: restored \? 'shadow' : 'default',/,
    'every refill must be logged so external deletions stay attributable',
  )
  assert.match(
    source,
    /internalConf\.set\('claudeAutoCompactWindowShadow', Math\.round\(Number\(s\.autoCompactWindow\)\)\)/,
    'observing a healthy value must refresh the shadow copy',
  )
})

test('claude provider UI persists and restores provider-specific model defaults', () => {
  const adapterSource = fs.readFileSync(claudeChannelAdapterPath, 'utf8')
  const settingSource = fs.readFileSync(claudeApiSettingPath, 'utf8')

  assert.match(adapterSource, /row\.selectedTier\s*=\s*selectedTier/)
  assert.match(adapterSource, /row\.effortLevel\s*=\s*normalizeEffort\(draft\.effortLevel\)\s*\|\|\s*'medium'/)
  assert.match(settingSource, /<ProviderChannelsSettings/)
  assert.match(settingSource, /claudeChannelAdapter/)
  assert.match(settingSource, /resolveClaudeProviderDefaults\(provider/)
  assert.doesNotMatch(
    settingSource,
    /claudePatchSettingsJson/,
    'provider activation must leave official runtime settings writes to main process',
  )
})

test('claude runtime auth status accepts active-provider credentials without exposing secrets', () => {
  const { resolveClaudeRuntimeAuthStatus } = require('../packages/agent/electron/claude/runtimeAuthStatus')
  const status = resolveClaudeRuntimeAuthStatus({
    runtimeConfig: { activeProvider: { id: 'provider-a' }, apiKey: 'runtime-secret' },
    settingsJson: null,
    env: {},
  })
  assert.deepEqual(status, { hasApiKey: true, source: 'active-provider' })
  assert.equal(JSON.stringify(status).includes('runtime-secret'), false)
})

test('claude runtime auth status recognizes official settings and inherited environment auth', () => {
  const { resolveClaudeRuntimeAuthStatus } = require('../packages/agent/electron/claude/runtimeAuthStatus')
  assert.deepEqual(resolveClaudeRuntimeAuthStatus({
    runtimeConfig: { activeProvider: null, apiKey: '' },
    settingsJson: { env: { ANTHROPIC_API_KEY: 'settings-secret' } },
    env: {},
  }), { hasApiKey: true, source: 'settings' })
  assert.deepEqual(resolveClaudeRuntimeAuthStatus({
    runtimeConfig: { activeProvider: null, apiKey: '' },
    settingsJson: null,
    env: { ANTHROPIC_AUTH_TOKEN: 'environment-secret' },
  }), { hasApiKey: true, source: 'environment' })
})

test('claude runtime auth status still warns when credentials are genuinely missing', () => {
  const { resolveClaudeRuntimeAuthStatus } = require('../packages/agent/electron/claude/runtimeAuthStatus')
  assert.deepEqual(resolveClaudeRuntimeAuthStatus({
    runtimeConfig: { activeProvider: null, apiKey: '  ' },
    settingsJson: { env: {} },
    env: {},
  }), { hasApiKey: false, source: 'none' })
  assert.deepEqual(resolveClaudeRuntimeAuthStatus({
    runtimeConfig: { activeProvider: { id: 'incomplete' }, apiKey: '' },
    settingsJson: { env: { ANTHROPIC_AUTH_TOKEN: 'stale-settings-secret' } },
    env: { ANTHROPIC_API_KEY: 'stale-environment-secret' },
  }), { hasApiKey: false, source: 'none' },
  '不完整的 active provider 不得借用旧 settings 或环境里的其他渠道凭据')
})

test('claude first-time setup consumes public runtime auth state instead of legacy key reads', () => {
  const agentSource = fs.readFileSync(claudeAgentPath, 'utf8')
  const indexSource = fs.readFileSync(claudeIndexPath, 'utf8')
  assert.match(agentSource, /ipcMain\.handle\(CLAUDE_CHANNELS\.GET_API_CONFIG, async \(\) => \{/)
  assert.match(agentSource, /resolveClaudeRuntimeAuthStatus\(\{/)
  const { createAgentBridge } = require('../packages/agent/preload')
  const invocations = []
  const bridge = createAgentBridge({
    invoke: (...args) => { invocations.push(args); return Promise.resolve({}) },
  })
  bridge.claudeGetApiConfig()
  assert.deepEqual(invocations, [['claude-get-api-config']])
  const profileSource = fs.readFileSync(
    path.join(repoRoot, 'packages/agent/src/components/claudeCode/panelProfile.mjs'),
    'utf8',
  )
  const setupStart = profileSource.indexOf('async function runClaudeFirstUseCheck(')
  const setupEnd = profileSource.indexOf('\n}', setupStart)
  const setupBody = profileSource.slice(setupStart, setupEnd)
  assert.match(setupBody, /invoke\?\.\('getApiConfig'\)/)
  assert.match(setupBody, /if \(!apiConfig\?\.hasApiKey\) missing\.push/)
  assert.match(indexSource, /<CliAgentPanelShell/)
  assert.doesNotMatch(setupBody, /claudeGetKey|claudeReadSettingsJson|messages|onAgentDone/,
    '告警不得回退 legacy 检查，也不得以历史对话成功为由全局隐藏')
})
