/**
 * codeHub 公共件归属守卫。
 *
 * 依据 docs/codehub/migration-plan.md 附录 G（部件归属表与公共件规则）：
 *   1. 公共组件文件名清单与 agentCommon 目录一一对应。新增公共件必须登记；公共件改名或
 *      删除后清单同步；一个文件名只对应一个公共件。
 *   2. 四家目录（claudeCode / codeX / antigravity / codeBuddy）下出现与清单同名的
 *      .vue / .js / .mjs 文件，必须在已知欠账基线里，否则失败。
 *   3. 基线里的条目必须仍然命中。欠账删除后要把基线同步缩小，否则失败——欠账只能减不能漏。
 *   4. 标为「转发壳」的条目必须仍然只是转发，防止在已登记的同名文件里直接写实现。
 *
 * 纯文件扫描：只读文件名，以及转发壳基线条目的文本；不加载任何项目模块。
 * 与 tests/provider-architecture-boundary.test.mjs（T1，管 import 关系）互补，这里只管文件同名。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const COMPONENTS = path.join(ROOT, 'packages/agent/src/components')
const COMMON_DIR = 'agentCommon'
// 目录名用 git 里的真实大小写（渲染端 key 是 codex，目录是 codeX）。
const PROVIDER_DIRS = ['claudeCode', 'codeX', 'antigravity', 'codeBuddy']
const GUARDED_EXTS = new Set(['.vue', '.js', '.mjs'])

// ── 公共组件文件名清单：agentCommon 下全部 .vue / .js / .mjs，按能力域分组 ──
// 与 migration-plan 附录 G.2 的归属表是同一份；新增公共件时两边一起改。
const PUBLIC_MANIFEST = {
  'Composer（面板壳、输入区、工具栏、`/` 与 `@` 辅助、附件）': [
    'CliAgentPanelShell.vue', 'cliAgentPanelProfile.mjs',
    'PanelTopBar.vue', 'ModelPalette.vue', 'SessionOptionsPopover.vue', 'ComposerPlusMenu.vue',
    'ComposerSlashPopup.vue', 'ComposerMentionPopup.vue', 'useComposerAssist.js', 'composerAssist.mjs',
    'useModelPalette.js', 'useComposerCommands.js', 'slashCommandSources.mjs',
    'ProjectTabs.vue', 'useAgentTabs.js', 'tabProviderAdapter.mjs', 'projectTabSummary.mjs', 'tabHelpers.mjs',
    'useTextareaAutosize.js', 'useInputHistory.js', 'useSessionDraft.js', 'useStreamingText.js',
    'useScrollBottom.js', 'useChatScrollState.js', 'ScrollToBottom.vue', 'ScrollToPrevMsg.vue',
    'useImageAttachments.js', 'ImageAttachmentBar.vue', 'ImageLightbox.vue',
    'queuedInputFlush.mjs', 'localDraft.mjs', 'codexEmptyDraft.mjs', 'runModePresentation.mjs',
  ],
  'Provider Settings（渠道列表、渠道表单、环境区、设置页骨架）': [
    'ProviderChannelsSettings.vue', 'ProviderChannelForm.vue', 'ApiBaseInput.vue',
    'SettingsPageShell.vue', 'UsageMethodSection.vue', 'AccountLoginSection.vue', 'SettingsOptionsSection.vue',
    'ChannelFieldText.vue', 'ChannelFieldSecret.vue', 'ChannelFieldUrl.vue',
    'ChannelFieldSelect.vue', 'ChannelFieldModelSlots.vue', 'ChannelFieldCode.vue',
    'channelFormModel.mjs', 'channelFormDraft.mjs', 'channelListModel.mjs', 'apiBaseCatalog.mjs',
    'CliEnvironmentSetting.vue', 'useCliEnvironmentSetting.js',
    'ConfirmDialog.vue', 'ImportConfig.vue', 'ExportConfirmDialog.vue', 'SystemSettings.vue', 'ShortcutSettings.vue',
    'GeneralAppearanceSettings.vue', 'NotificationSoundSettings.vue', 'WorkspaceSettings.vue',
  ],
  '历史侧栏': [
    'HistorySidebar.vue', 'useAgentHistory.js', 'historyProviderAdapter.mjs', 'useChunkedHistoryMount.js',
    'useScheduledSessionRefresh.js', 'useSessionRefresh.js',
    'historyHelpers.mjs', 'historyHydration.mjs', 'historyHydrationAuthority.mjs', 'chatRecency.mjs',
  ],
  'Task Surface（任务条、技能、插件、会话指令、编排）': [
    'TopDock.vue', 'TaskPanel.vue', 'taskPanelState.mjs', 'OrchestratorPanel.vue', 'AgentPicker.vue',
    'ManagePlugins.vue', 'ManageSkills.vue', 'SessionInstructionDialog.vue', 'useSessionInstruction.js',
    'GitChangesDrawer.vue', 'GitUnifiedDiffView.vue', 'useGitWorkspaceChanges.js', 'orchestrationMaterialization.mjs',
  ],
  'Metrics 展示': [
    'StatusBarMetrics.vue', 'TokenMetaRow.vue', 'useAgentMetricsController.js', 'useAnimatedNumber.js',
    'agentMetricsMerge.mjs', 'metricsDedupHelper.js', 'turnTokensAttachment.mjs', 'persistedMetrics.mjs',
    'metricsSnapshot.mjs', 'modelDisplay.mjs',
  ],
  '消息列表与工具卡': [
    'MessageList.vue', 'MessageItem.vue', 'AssistantMessageBubble.vue', 'UserMessageBubble.vue',
    'OrchestrationReportContent.vue',
    'SystemMessageCard.vue', 'ToolMessageCard.vue', 'CurrentPlanOverview.vue',
    'ToolBash.vue', 'ToolGeneric.vue', 'ToolRead.vue', 'ToolThinking.vue', 'ToolTodo.vue',
    'ToolUpdatePlan.vue', 'ToolWebSearch.vue', 'ToolWrite.vue', 'ToolAskQuestion.vue',
    'currentPlanOverviewState.mjs', 'todoList.mjs', 'updatePlan.mjs', 'askQuestion.js',
    'ToolIcon.vue', 'ToolStatusBadge.vue', 'DiffModal.vue', 'DiffSplitView.vue', 'SelectionCopyBtn.vue',
    'useSelectionCopy.js', 'toolIcons.js', 'toolMeta.js', 'render.js',
    'localPathPlugin.js', 'localPathTokenizer.js',
    'toolNameMatchers.mjs', 'functionCallToolPreview.mjs', 'bashOutputPreview.mjs', 'unifiedDiff.js', 'visibleUserMessages.mjs',
  ],
  '会话运行与调试基础': [
    'createAgentStreamComposable.mjs', 'sessionRuntimeState.mjs', 'sessionRouting.mjs', 'turnFailureModel.mjs',
    'agentClient.mjs', 'agentNotificationGate.mjs', 'agentProtocol.mjs', 'agentProtocolConstants.mjs', 'providerCapabilities.mjs',
    'activationContext.js', 'helpers.js', 'sandboxHelpers.js',
    'notificationAudio.js', 'playAskSound.js', 'playDoneSound.js', 'soundPresets.mjs', 'desktopNotification.mjs', 'taskDoneNotification.mjs',
    'rendererDebug.mjs', 'rendererPerfProbe.mjs', 'renderContentProbe.mjs',
  ],
}

// ── 已知欠账基线（只减不增）。路径相对 packages/agent/src/components ──
// copy      私有副本：与公共件同名、各自实现的文件。
// forwarder 转发壳：同名的文件只把公共件转出去，不含实现。
// adapter   Provider 自己的适配器，只是与公共件同名（不是副本）。
const KNOWN_DEBT = {
  copy: [
    // ConfirmDialog / HistorySidebar / ProjectTabs 的旧私有副本已在 Wave 3 D1 删除（E.16）；
    // ImageAttachmentBar / ImageLightbox / UserMessageBubble 的旧私有副本已在用户消息原位排版与画廊统一时删除。
    'claudeCode/components/messages/AssistantMessageBubble.vue',
    'claudeCode/components/messages/MessageItem.vue',
    'claudeCode/components/messages/MessageList.vue',
    'claudeCode/components/messages/SystemMessageCard.vue',
    'claudeCode/components/messages/ToolMessageCard.vue',
    'claudeCode/components/messages/tools/ToolBash.vue',
    'claudeCode/components/messages/tools/ToolGeneric.vue',
    'claudeCode/components/messages/tools/ToolRead.vue',
    'claudeCode/components/messages/tools/ToolThinking.vue',
    'claudeCode/components/messages/tools/ToolTodo.vue',
    'claudeCode/components/messages/tools/ToolWrite.vue',
    // 2026-12-21：公共 ToolAskQuestion.vue 登记后，两家目录下的旧同名实现按守卫记入基线（只减不增）。
    'claudeCode/components/messages/tools/ToolAskQuestion.vue',
    'codeX/components/messages/tools/ToolAskQuestion.vue',
  ],
  forwarder: [
    'claudeCode/composables/useImageAttachments.js',
    'claudeCode/composables/useScrollBottom.js',
    'codeX/components/HistorySidebar.vue',
    'codeX/components/ProjectTabs.vue',
    'codeX/components/messages/AssistantMessageBubble.vue',
    'codeX/components/messages/CurrentPlanOverview.vue',
    'codeX/components/messages/MessageItem.vue',
    'codeX/components/messages/MessageList.vue',
    'codeX/components/messages/SystemMessageCard.vue',
    'codeX/components/messages/ToolMessageCard.vue',
    'codeX/components/messages/UserMessageBubble.vue',
    'codeX/components/messages/tools/ToolBash.vue',
    'codeX/components/messages/tools/ToolGeneric.vue',
    'codeX/components/messages/tools/ToolRead.vue',
    'codeX/components/messages/tools/ToolThinking.vue',
    'codeX/components/messages/tools/ToolTodo.vue',
    'codeX/components/messages/tools/ToolUpdatePlan.vue',
    'codeX/components/messages/tools/ToolWebSearch.vue',
    'codeX/components/messages/tools/ToolWrite.vue',
    'codeX/components/messages/tools/currentPlanOverviewState.mjs',
    'codeX/components/messages/tools/todoList.mjs',
    'codeX/components/messages/tools/updatePlan.mjs',
    'codeX/utils/functionCallToolPreview.mjs',
    'codeX/utils/queuedInputFlush.mjs',
    'codeX/utils/sessionRouting.mjs',
    'codeX/utils/toolNameMatchers.mjs',
    'codeX/utils/visibleUserMessages.mjs',
  ],
  adapter: [
    // 用公共的 createHistoryHydration() 生成的 Antigravity 适配器。
    'antigravity/utils/historyHydration.mjs',
  ],
}
// 转发壳的上限：现有转发壳最长 10 行（包一层公共组件、注入本家的工具卡组件）。
const FORWARDER_MAX_LINES = 10

// ── 文件遍历 ──
function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (GUARDED_EXTS.has(path.extname(entry.name))) out.push(full)
  }
  return out
}
const rel = (file) => path.relative(COMPONENTS, file).split(path.sep).join('/')
const countLines = (source) => source.split('\n').length - (source.endsWith('\n') ? 1 : 0)

for (const dir of [COMMON_DIR, ...PROVIDER_DIRS]) {
  assert.ok(fs.existsSync(path.join(COMPONENTS, dir)), `目录不存在：packages/agent/src/components/${dir}`)
}

const manifest = Object.entries(PUBLIC_MANIFEST)
  .flatMap(([domain, names]) => names.map((name) => ({ domain, name })))
const listedNames = manifest.map((entry) => entry.name)

// 公共件：文件名 -> 相对路径（一个文件名应当只对应一个公共件）
const commonByBase = new Map()
for (const file of walk(path.join(COMPONENTS, COMMON_DIR))) {
  const base = path.basename(file)
  if (!commonByBase.has(base)) commonByBase.set(base, [])
  commonByBase.get(base).push(rel(file))
}

// 命中：四家目录下与清单同名的文件
const hits = PROVIDER_DIRS
  .flatMap((dir) => walk(path.join(COMPONENTS, dir)).map(rel))
  .filter((file) => listedNames.includes(path.basename(file)))
const hitSet = new Set(hits)

const baseline = Object.entries(KNOWN_DEBT)
  .flatMap(([kind, files]) => files.map((file) => ({ kind, file })))
const baselinePaths = baseline.map((entry) => entry.file)

test('公共组件文件名清单与 agentCommon 目录一一对应', () => {
  const lines = []
  const duplicated = listedNames.filter((name, index) => listedNames.indexOf(name) !== index)
  if (duplicated.length) lines.push('【清单里重复登记的文件名】', ...duplicated.map((name) => `  ${name}`))

  const onDisk = [...commonByBase.keys()].sort()
  const unregistered = onDisk.filter((name) => !listedNames.includes(name))
  if (unregistered.length) {
    lines.push('【agentCommon 下有未登记进清单的公共件：请在 PUBLIC_MANIFEST 里登记，并同步 migration-plan 附录 G.2】',
      ...unregistered.map((name) => `  + ${name}  (${commonByBase.get(name).join(', ')})`))
  }
  const stale = listedNames.filter((name) => !commonByBase.has(name)).sort()
  if (stale.length) {
    lines.push('【清单里的文件名在 agentCommon 下已不存在：公共件改名或删除后请同步清单】',
      ...stale.map((name) => `  - ${name}`))
  }
  const ambiguous = [...commonByBase].filter(([, files]) => files.length > 1)
  if (ambiguous.length) {
    lines.push('【agentCommon 下有重名的公共件，按文件名无法唯一确定归属】',
      ...ambiguous.map(([name, files]) => `  ${name}: ${files.join(', ')}`))
  }
  assert.ok(lines.length === 0, lines.join('\n') || '清单与目录不一致')
})

test('四家目录下与公共件同名的文件都在已知欠账基线里', () => {
  const added = hits.filter((file) => !baselinePaths.includes(file)).sort()
  const lines = []
  if (added.length) {
    lines.push('【四家目录下新增了与公共件同名的文件：公共件只在 agentCommon 有一份，请改为引用公共件】',
      ...added.map((file) => {
        const base = path.basename(file)
        const domain = manifest.find((entry) => entry.name === base)?.domain
        return `  + ${file}  →  公共件 ${commonByBase.get(base).join(', ')}（${domain}）`
      }))
  }
  assert.ok(added.length === 0, lines.join('\n'))
})

test('基线里的条目必须仍然命中（欠账只能减不能漏）', () => {
  const lines = []
  const duplicated = baselinePaths.filter((file, index) => baselinePaths.indexOf(file) !== index)
  if (duplicated.length) lines.push('【基线里重复登记的条目】', ...duplicated.map((file) => `  ${file}`))

  const outside = baselinePaths.filter((file) => !PROVIDER_DIRS.includes(file.split('/')[0]))
  if (outside.length) lines.push('【基线条目不在四家目录下】', ...outside.map((file) => `  ${file}`))

  const stale = baseline.filter((entry) => !hitSet.has(entry.file))
  if (stale.length) {
    lines.push('【以下欠账已不存在：请从 KNOWN_DEBT 里删掉对应条目，基线只减不增】',
      ...stale.map((entry) => `  - ${entry.file}  (${entry.kind})`))
  }
  assert.ok(lines.length === 0, lines.join('\n'))
})

test('标为转发壳的基线条目仍然只是转发', () => {
  const lines = []
  for (const file of KNOWN_DEBT.forwarder) {
    if (!hitSet.has(file)) continue // 已由上一条用例报出
    const source = fs.readFileSync(path.join(COMPONENTS, file), 'utf8')
    const count = countLines(source)
    if (source.includes('<style') || count > FORWARDER_MAX_LINES) {
      lines.push(`  ${file}  ${count} 行${source.includes('<style') ? '，含 <style>' : ''}`)
    }
  }
  assert.ok(lines.length === 0,
    ['【以下转发壳已不止是转发（不含 <style> 且不超过 ' + FORWARDER_MAX_LINES + ' 行才算转发）：请改为直接引用公共件，不要在同名文件里写实现】', ...lines].join('\n'))
})
