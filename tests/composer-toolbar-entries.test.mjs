import test from 'node:test'
import assert from 'node:assert/strict'

import {
  checkStyle,
  loadLocales,
  loadSfc,
  read,
  renderComponent,
  textOf,
} from './helpers/sfc-ssr.mjs'

const locales = loadLocales()
const SHELL = 'packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue'
const POPOVER = 'packages/agent/src/components/agentCommon/components/SessionOptionsPopover.vue'
const popover = loadSfc(POPOVER, 'a1-session-options')

test('SessionOptionsPopover compiles, stays provider-agnostic, and has the declared props/emits', () => {
  checkStyle(popover.descriptor, popover.filename, 'a1-session-options')
  const source = popover.source
  assert.doesNotMatch(source, /claude|codex|codebuddy|antigravity/i)
  assert.doesNotMatch(source, /window\.electronAPI|ipcRenderer/)
  assert.match(source, /visible: \{ type: Boolean, default: false \}/)
  assert.match(source, /titleKey: \{ type: String, default: 'agent\.sessionOptions' \}/)
  assert.match(source, /controls: \{ type: Array, default: \(\) => \[\] \}/)
  assert.match(source, /defineEmits\(\['update:visible', 'update:control'\]\)/)
})

test('SessionOptionsPopover renders toggle, select and readonly controls with hints and value labels', async () => {
  const controls = [
    {
      id: 'networkAccess', kind: 'toggle', labelKey: 'agent.networkAccess', value: true, disabled: false,
    },
    {
      id: 'sandboxMode', kind: 'select', labelKey: 'agent.fileAccess', value: 'read-only', disabled: false,
      options: [
        { id: 'read-only', labelKey: 'settings.sandbox.readOnlyShort' },
        { id: 'workspace-write', labelKey: 'settings.sandbox.workspaceWriteShort', visible: false },
        { id: 'danger-full-access', labelKey: 'settings.sandbox.fullAccessShort', visible: true },
      ],
    },
    {
      id: 'permissionPolicy', kind: 'readonly', labelKey: 'settings.permissionPolicy',
      hintKey: 'agent.permissionPolicyFromChannel', value: 'ask', valueLabelKey: 'settings.permAsk',
    },
  ]
  const html = await renderComponent(popover.component, { visible: true, controls }, { locales })
  assert.match(html, /data-testid="session-options-popover"/)
  assert.match(html, /role="dialog"/)
  assert.match(html, /data-control-id="networkAccess"/)
  assert.match(html, /role="switch"/)
  assert.match(html, /aria-checked="true"/)
  assert.match(html, /data-control-id="sandboxMode"/)
  // hidden option is filtered out by visibleOptions()
  assert.equal(html.includes('workspace-write'), false)
  assert.match(html, /option value="read-only"/)
  assert.match(html, /option value="danger-full-access"/)
  assert.match(html, /data-control-id="permissionPolicy"/)
  assert.match(textOf(html), /会话选项/)
  assert.match(textOf(html), /跟随当前渠道的默认权限策略/)
  assert.match(textOf(html), /默认询问/)
  assert.match(html, /aria-label="关闭"/)
  const hidden = await renderComponent(popover.component, { visible: false, controls }, { locales })
  assert.equal(hidden.trim(), '')
})

test('SessionOptionsPopover en locale uses the shared copy', async () => {
  const html = await renderComponent(popover.component, {
    visible: true,
    controls: [{ id: 'n', kind: 'toggle', labelKey: 'agent.networkAccess', value: false }],
  }, { locales, lang: 'en' })
  assert.match(textOf(html), /Session options/)
  assert.match(textOf(html), /Network/)
})

test('shell toolbar keeps the fixed left entries and moves right-side controls to non-native buttons', () => {
  const shell = read(SHELL)
  const template = shell.slice(0, shell.indexOf('<script setup>'))
  // 左侧：📎 · @ · / 常驻 · 加号菜单
  assert.match(template, /data-testid="composer-attach"/)
  assert.match(template, /data-testid="composer-mention"/)
  assert.match(template, /data-testid="composer-slash"[^>]*:disabled="!composerAssistEnabled \|\| !inputUsableForSlash"/)
  assert.doesNotMatch(template, /v-if="slashCommands\.length"[^>]*data-testid="composer-slash"/)
  assert.match(template, /<ComposerPlusMenu[\s\S]{0,300}:entries="plusMenuEntries"[\s\S]{0,200}@action="onPlusMenuAction"[\s\S]{0,100}@toggle="onPlusMenuToggle"/)
  // 右侧：模型按钮 → 运行模式 → 会话选项；旧原生下拉移除
  const modelIndex = template.indexOf('data-testid="composer-model"')
  const runModeIndex = template.indexOf('data-testid="composer-run-mode"')
  const sessionIndex = template.indexOf('data-testid="composer-session-options"')
  assert.ok(modelIndex > 0 && runModeIndex > modelIndex && sessionIndex > runModeIndex, 'right-side order: model → run mode → session options')
  assert.doesNotMatch(template, /<select[\s>]/)
  assert.match(template, /<ModelPalette[\s\S]{0,800}@confirm="onModelPaletteConfirm"/)
  assert.match(template, /<SessionOptionsPopover[\s\S]{0,400}@update:control="onSessionControlUpdate"/)
  assert.match(template, /@click="openModelPalette"/)
  assert.match(template, /@click="selectRunMode\(mode\.id\)"/)
  assert.doesNotMatch(template, /v-if="profile\.effort\.source !== 'none'"/)
})

test('shell left-side plus menu entries follow profile.entries and sessionInstruction capability', () => {
  const shell = read(SHELL)
  const start = shell.indexOf('const plusMenuEntries = computed(')
  const end = shell.indexOf('\n})', start) + 3
  assert.ok(start > 0 && end > start)
  const block = shell.slice(start, end)
  assert.match(block, /entries\.plugins\?\.apiPrefix/)
  assert.match(block, /entries\.skills\?\.apiPrefix/)
  assert.match(block, /entries\.sessionInstruction && profile\.capabilities\?\.sessionInstruction/)
  assert.match(block, /titleOnKey: 'agent\.sessionInstructionActive'/)
  assert.match(block, /titleOffKey: 'agent\.sessionInstructionInactive'/)
  // Empty entries → empty menu → component not rendered
  assert.match(shell, /<ComposerPlusMenu\s+v-if="plusMenuEntries\.length"/)
  // managers wiring
  assert.match(shell, /import ManagePlugins from '\.\/managers\/ManagePlugins\.vue'/)
  assert.match(shell, /import ManageSkills from '\.\/managers\/ManageSkills\.vue'/)
  assert.match(shell, /import SessionInstructionDialog from '\.\/managers\/SessionInstructionDialog\.vue'/)
  assert.match(shell, /<ManagePlugins[\s\S]{0,160}v-if="profile\.entries\?\.plugins\?\.apiPrefix"[\s\S]{0,200}:api-prefix="profile\.entries\.plugins\.apiPrefix"/)
  assert.match(shell, /<ManageSkills[\s\S]{0,160}v-if="profile\.entries\?\.skills\?\.apiPrefix"[\s\S]{0,200}:cwd="activeProject\?\.cwd \|\| ''"/)
  assert.match(shell, /<SessionInstructionDialog[\s\S]{0,160}v-if="profile\.capabilities\.sessionInstruction"/)
  assert.match(shell, /@plugin-toggled="onCommandsChanged"/)
  assert.match(shell, /@skills-changed="onCommandsChanged"/)
  assert.match(shell, /@saved="refreshActiveSessionInstructionState"/)
  assert.match(shell, /<slot name="dialogs" \/>/)
})
