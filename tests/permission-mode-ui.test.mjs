import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

import { claudePanelProfile } from '../packages/agent/src/components/claudeCode/panelProfile.mjs'
import { codexPanelProfile } from '../packages/agent/src/components/codeX/panelProfile.mjs'
import { antigravityPanelProfile } from '../packages/agent/src/components/antigravity/panelProfile.mjs'
import { codeBuddyPanelProfile } from '../packages/agent/src/components/codeBuddy/panelProfile.mjs'
import {
  createCliAgentPanelProfile,
  resolveRunMode,
  runModeQueryValue,
} from '../packages/agent/src/components/agentCommon/components/cliAgentPanelProfile.mjs'
import {
  autoRunMode,
  presentRunMode,
  presentRunModes,
} from '../packages/agent/src/components/agentCommon/utils/runModePresentation.mjs'
import { loadLocales, read, translateWith } from './helpers/sfc-ssr.mjs'

const require = createRequire(import.meta.url)
const {
  normalizeClaudeRunMode,
  resolveClaudePermissionMode,
} = require('../packages/agent/electron/claude/runMode')
const { toAcpModeId } = require('../packages/agent/electron/antigravity/acpTransport')
const {
  normalizeAntigravityRunMode,
} = require('../packages/agent/electron/db/providerStorage/antigravityShape')
const {
  createAntigravityRuntimeConfig,
} = require('../packages/agent/electron/antigravity/runtimeConfig')
const {
  buildCodexCliArgs,
  normalizeCodexSandboxMode,
} = require('../packages/agent/electron/codex/cliTransport')
const {
  createCodexConfigManager,
} = require('../packages/agent/electron/codex/configManager')
const {
  buildCodebuddyCliArgs,
  normalizeCodebuddyPermissionMode,
} = require('../packages/agent/electron/codebuddy/cliTransport')

const PROVIDERS = [
  ['Claude Code', claudePanelProfile, ['auto', 'ask', 'plan']],
  ['Codex', codexPanelProfile, ['auto', 'readOnly']],
  ['Antigravity', antigravityPanelProfile, ['auto', 'ask', 'plan']],
  ['WorkBuddy', codeBuddyPanelProfile, ['auto', 'readOnly']],
]
const LABELS = {
  auto: { zh: '自动模式', en: 'Auto' },
  acceptEdits: { zh: '接受编辑', en: 'Accept Edits' },
  ask: { zh: '编辑前询问', en: 'Ask Before Edits' },
  readOnly: { zh: '只读模式', en: 'Read Only' },
  plan: { zh: '计划模式', en: 'Plan' },
}

function argValue(args, flag) {
  const index = args.indexOf(flag)
  return index >= 0 ? args[index + 1] : undefined
}

test('four providers expose their real mode subsets in one semantic order with automatic default and fallback', () => {
  for (const [name, profile, semantics] of PROVIDERS) {
    assert.deepEqual(profile.runModes.map(mode => mode.semantic), semantics, `${name} semantic order`)
    assert.equal(profile.runModes[0].semantic, 'auto', `${name} auto is first`)
    assert.equal(profile.defaultRunMode, profile.runModes[0].id, `${name} default is auto`)
    assert.equal(autoRunMode(profile.runModes).id, profile.defaultRunMode)
    for (const invalid of [undefined, null, '', 'not-a-real-mode']) {
      assert.equal(resolveRunMode(profile, invalid).semantic, 'auto', `${name} invalid=${String(invalid)}`)
    }
    for (const mode of profile.runModes) {
      assert.equal(resolveRunMode(profile, mode.id).id, mode.id, `${name} keeps explicit ${mode.semantic}`)
      assert.equal(runModeQueryValue(profile, mode.id), mode.queryValue ?? mode.id)
    }
  }
  assert.equal(codexPanelProfile.runModes.some(mode => mode.id === 'workspace-write'), false,
    'Codex does not advertise an approval-dependent mode as selectable')
})

test('shared presentation sorts stub declarations, enforces automatic default and never exposes native runtime labels', () => {
  const profile = createCliAgentPanelProfile({
    provider: 'stub', agentKey: 'stub', sessionPrefix: 'stub-', runtimeField: '_stub', ipc: {},
    runModes: [
      { id: 'native-plan', semantic: 'plan' },
      { id: 'native-auto', semantic: 'auto' },
      { id: 'native-accept', semantic: 'acceptEdits' },
    ],
    defaultRunMode: 'native-plan',
  })
  assert.deepEqual(profile.runModes.map(mode => mode.id), ['native-auto', 'native-accept', 'native-plan'])
  assert.equal(profile.defaultRunMode, 'native-auto')
  assert.equal(presentRunMode({ id: 'accept-edits', name: 'accept-edits' }), null)
  assert.deepEqual(presentRunModes([
    { id: 'future-native-mode', name: 'Future native mode' },
    { id: 'readonly', semantic: 'readOnly', name: 'readonly' },
    { id: 'auto', semantic: 'auto', name: 'auto' },
  ]).map(mode => mode.id), ['auto', 'readonly'])
  const commonSource = read('packages/agent/src/components/agentCommon/utils/runModePresentation.mjs')
  assert.doesNotMatch(commonSource, /claude|codex|antigravity|codebuddy|workbuddy/i)
  const shellSource = read('packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue')
  assert.doesNotMatch(shellSource, /mode\.name\s*\|\|\s*mode\.id/)
  assert.doesNotMatch(shellSource, /\$\{currentRunModeId\.value\}/)
})

test('zh-CN and English resolve complete semantic names without native enums, i18n keys or mixed-language labels', () => {
  const locales = loadLocales()
  for (const [name, profile] of PROVIDERS) {
    for (const mode of profile.runModes) {
      for (const lang of ['zh', 'en']) {
        const t = translateWith(locales, lang)
        const label = t(mode.labelKey)
        assert.equal(label, LABELS[mode.semantic][lang], `${name} ${mode.semantic} ${lang}`)
        assert.ok(!label.startsWith('agent.'), `${name} does not leak an i18n key`)
        assert.doesNotMatch(label, /accept-edits|edit_automatically|plan_mode|danger-full-access|read-only|\bdefault\b/i)
        if (mode.descriptionKey) {
          const description = t(mode.descriptionKey)
          assert.ok(description && !description.startsWith('agent.') && description !== mode.descriptionKey)
          assert.doesNotMatch(description, /accept-edits|edit_automatically|plan_mode|danger-full-access|read-only|\bdefault\b/i)
        }
      }
    }
  }
  assert.equal(locales.zh.agent.antigravityRunModeAutoDesc, '自动批准权限请求')
  assert.equal(locales.en.agent.antigravityRunModeAutoDesc, 'Approve permission requests automatically')
})

test('Claude maps 3-mode app selections (edit_automatically as auto) to SDK permission modes with host-auto for third-party models', async () => {
  const expected = {
    edit_automatically: 'acceptEdits',
    ask_before_edits: 'default',
    plan_mode: 'plan',
  }
  for (const [appMode, nativeMode] of Object.entries(expected)) {
    assert.equal(normalizeClaudeRunMode(appMode), appMode)
    assert.equal(resolveClaudePermissionMode(appMode), nativeMode)
  }
  assert.equal(normalizeClaudeRunMode('auto'), 'edit_automatically')
  assert.equal(resolveClaudePermissionMode('auto'), 'acceptEdits')
  assert.equal(normalizeClaudeRunMode('plan'), 'plan_mode')
  assert.equal(resolveClaudePermissionMode('plan'), 'plan')
  assert.equal(resolveClaudePermissionMode('edit_automatically', { permissionPolicy: 'read_only' }), 'default')
  assert.equal(resolveClaudePermissionMode('auto', { permissionPolicy: 'read_only' }), 'default')
  for (const invalid of [undefined, '', 'accept-edits', 'default', 'invalid']) {
    assert.equal(normalizeClaudeRunMode(invalid), 'edit_automatically')
    assert.equal(resolveClaudePermissionMode(invalid), 'acceptEdits')
  }
  const agentSource = read('packages/agent/electron/claudeAgent.js')
  assert.match(agentSource, /activeRunMode === 'edit_automatically'\s*\|\|\s*permissionPolicy === 'allow_all'/,
    'Claude edit_automatically (UI auto) host-approves Bash/MCP in canUseTool so unrecognized third-party models never hang')
  const { loadClaudeModelDefaults } = await import('../packages/agent/src/components/claudeCode/utils/claudePanelRuntime.mjs')
  const defaults = await loadClaudeModelDefaults(null, {})
  assert.equal(defaults.runMode, 'edit_automatically')
})

test('Antigravity converges to 3 modes (auto / default / plan), normalizes legacy accept-edits to auto, and maps auto to ACP accept-edits', () => {
  assert.equal(toAcpModeId('auto'), 'accept-edits')
  assert.equal(toAcpModeId('invalid'), 'accept-edits')
  assert.equal(toAcpModeId(''), 'accept-edits')
  assert.equal(toAcpModeId('accept-edits'), 'accept-edits')
  assert.equal(toAcpModeId('default'), 'default')
  assert.equal(toAcpModeId('plan'), 'plan')
  for (const valid of ['auto', 'default', 'plan']) {
    assert.equal(normalizeAntigravityRunMode(valid), valid)
  }
  assert.equal(normalizeAntigravityRunMode('accept-edits'), 'auto')
  assert.equal(normalizeAntigravityRunMode('native-auto'), 'auto')
})

test('Antigravity legacy runtime reads invalid values as auto and keeps an explicit legal mode', async () => {
  const values = { antigravityRunMode: 'broken', antigravityAccountRunMode: 'plan' }
  const conf = {
    get(key, fallback) { return Object.prototype.hasOwnProperty.call(values, key) ? values[key] : fallback },
    set(key, value) { values[key] = value },
  }
  const repository = { read: async () => null, write: async () => ({ ok: true }) }
  const runtime = createAntigravityRuntimeConfig({ conf, repository, userDataDir: 'unused-injected' })
  assert.equal((await runtime.readRequestRuntime()).runMode, 'auto')
  values.antigravityAuthMode = 'account'
  assert.equal((await runtime.readRequestRuntime()).runMode, 'plan')
  values.antigravityAccountRunMode = 'invalid'
  assert.equal((await runtime.readRequestRuntime()).runMode, 'auto')
})

test('Codex emits exec --sandbox with approval never, defaults invalid/missing values to full-auto and keeps read-only', () => {
  for (const value of ['danger-full-access', 'read-only', 'workspace-write']) {
    assert.equal(normalizeCodexSandboxMode(value), value)
    const args = buildCodexCliArgs({ sandboxMode: value })
    assert.equal(argValue(args, '--sandbox'), value)
    assert.ok(args.includes('approval_policy="never"'))
  }
  for (const invalid of ['', 'invalid', undefined]) {
    const args = buildCodexCliArgs({ sandboxMode: invalid })
    assert.equal(argValue(args, '--sandbox'), 'danger-full-access')
  }
  const tab = {}
  codexPanelProfile.onRunModeChange({ tab, mode: 'read-only' })
  assert.deepEqual(tab, { runMode: 'read-only', sandboxMode: 'read-only' })
  codexPanelProfile.onRunModeChange({ tab, mode: 'invalid' })
  assert.deepEqual(tab, { runMode: 'danger-full-access', sandboxMode: 'danger-full-access' })
})

test('Codex persisted defaults are automatic when absent or unsupported and read-only survives reload', () => {
  assert.equal(createCodexConfigManager().readSandboxMode(), 'danger-full-access')
  const values = { sandboxMode: 'read-only' }
  class ConfMock {
    get(key, fallback) { return Object.prototype.hasOwnProperty.call(values, key) ? values[key] : fallback }
    set(key, value) { values[key] = value }
    delete(key) { delete values[key] }
  }
  const manager = createCodexConfigManager({ Conf: ConfMock })
  assert.equal(manager.readSandboxMode(), 'read-only')
  values.sandboxMode = 'workspace-write'
  assert.equal(manager.readSandboxMode(), 'danger-full-access')
  values.sandboxMode = 'invalid'
  assert.equal(manager.readSandboxMode(), 'danger-full-access')
  delete values.sandboxMode
  values.permissionPolicy = 'ask'
  assert.equal(manager.readSandboxMode(), 'danger-full-access')
})

test('WorkBuddy automatic mode always emits -y and explicit read-only consistently omits it', async () => {
  for (const value of ['auto', '', 'invalid', undefined]) {
    assert.equal(normalizeCodebuddyPermissionMode(value), 'auto')
    assert.ok(buildCodebuddyCliArgs({ permissionMode: value }).includes('-y'))
  }
  assert.equal(normalizeCodebuddyPermissionMode('readonly'), 'readonly')
  assert.equal(buildCodebuddyCliArgs({ permissionMode: 'readonly' }).includes('-y'), false)
  const tabsAdapter = read('packages/agent/src/components/codeBuddy/composables/useCodebuddyTabs.js')
  assert.match(tabsAdapter, /defaults:\s*\{\s*runMode:\s*'auto'\s*\}/)
  const { createClaudeTabAdapter, createCodebuddyTabAdapter } = await import('../packages/agent/src/components/agentCommon/composables/tabProviderAdapter.mjs')
  assert.equal(createClaudeTabAdapter({}).createTab('chat-1', '').runMode, 'edit_automatically')
  assert.equal(createCodebuddyTabAdapter({}).createTab('chat-1', '').runMode, 'auto')
})

test('cross-provider collateral paths align Codex runMode/sandboxMode and registry orchestration defaultRunMode', async () => {
  const { codexRuntime, createNewCodexChat } = await import('../packages/agent/src/components/codeX/utils/codexPanelRuntime.mjs')
  const { createCodexHistoryAdapter } = await import('../packages/agent/src/components/agentCommon/composables/historyProviderAdapter.mjs')
  const { getAgent } = await import('../packages/agent/src/registry/agentRegistry.js')

  const prevSandboxDefault = codexRuntime.configDefaults.defaultSandboxMode
  try {
    codexRuntime.configDefaults.defaultSandboxMode = 'read-only'
    const readOnlyChat = createNewCodexChat({ cwd: 'D:/repo' })
    assert.equal(readOnlyChat.runMode, 'read-only')
    assert.equal(readOnlyChat.sandboxMode, 'read-only')

    codexRuntime.configDefaults.defaultSandboxMode = 'workspace-write'
    const upgradedChat = createNewCodexChat({ cwd: 'D:/repo' })
    assert.equal(upgradedChat.runMode, 'danger-full-access')
    assert.equal(upgradedChat.sandboxMode, 'danger-full-access')
  } finally {
    codexRuntime.configDefaults.defaultSandboxMode = prevSandboxDefault
  }

  const codexHistory = createCodexHistoryAdapter({
    buildPersistableCodexChat: chat => chat,
    shouldPersistInlineMessages: () => false,
    shouldRestoreInlineMessages: () => false,
    isSuspiciousSlashChat: () => false,
    isMeaningfulCodexLocalDraft: () => true,
    filterMessage: () => true,
  })
  const persisted = codexHistory.buildPanelState({
    lastCwd: 'D:/repo',
    skipStreaming: false,
    projects: [{
      id: 'proj-1',
      name: 'Repo',
      cwd: 'D:/repo',
      chats: [
        { id: 'chat-1', name: 'Shell New Chat', sessionId: 'codex-session-1', runMode: 'read-only' },
        { id: 'chat-2', name: 'Retired Workspace Write', sessionId: 'codex-session-2', sandboxMode: 'workspace-write' },
      ],
    }],
  })
  assert.equal(persisted.projects[0].chats[0].sandboxMode, 'read-only')
  assert.equal(persisted.projects[0].chats[1].sandboxMode, 'danger-full-access')

  assert.equal(getAgent('claudeCode').orchestration.defaultRunMode, 'edit_automatically')
  assert.equal(getAgent('antigravity').orchestration.defaultRunMode, 'auto')
})

