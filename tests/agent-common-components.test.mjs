import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

import { buildBashOutputPreview } from '../packages/agent/src/components/agentCommon/utils/bashOutputPreview.mjs'
import { buildBashOutputPreview as buildLegacyPreview } from '../packages/agent/src/components/codeX/utils/codexUiEventMapper.mjs'
import { buildPersistableClaudeChat } from '../packages/agent/src/components/claudeCode/utils/claudeRuntimeState.mjs'
import { buildPersistableCodebuddyChat } from '../packages/agent/src/components/codeBuddy/utils/codebuddyRuntimeState.mjs'
import { checkStyle, loadLocales, loadSfc, renderComponent } from './helpers/sfc-ssr.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const { parse, compileScript } = require('vue/compiler-sfc')
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8')

test('WorkBuddy consumes the shared shell and all three shared panel components without codeX imports', () => {
  const wrapper = read('packages/agent/src/components/codeBuddy/index.vue')
  assert.match(wrapper, /CliAgentPanelShell/)
  assert.match(wrapper, /panelProfile\.mjs/)
  const source = read('packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue')
  for (const specifier of [
    "../components/ProjectTabs.vue",
    "../components/HistorySidebar.vue",
    "../components/messages/MessageList.vue",
  ]) assert.ok(source.includes(specifier), specifier)
  assert.doesNotMatch(wrapper + source, /from ['"][^'"]*codeX\//)
})

test('codeX compatibility SFCs compile and preserve the ToolAgent injection chain', () => {
  const files = [
    'ProjectTabs.vue',
    'HistorySidebar.vue',
    ...['MessageList.vue', 'MessageItem.vue', 'CurrentPlanOverview.vue', 'UserMessageBubble.vue', 'AssistantMessageBubble.vue', 'ToolMessageCard.vue', 'SystemMessageCard.vue'].map(name => `messages/${name}`),
    ...['ToolWrite.vue', 'ToolBash.vue', 'ToolRead.vue', 'ToolThinking.vue', 'ToolTodo.vue', 'ToolUpdatePlan.vue', 'ToolWebSearch.vue', 'ToolGeneric.vue'].map(name => `messages/tools/${name}`),
  ]
  for (const name of files) {
    const filename = path.join(ROOT, 'packages/agent/src/components/codeX/components', name)
    const { descriptor, errors } = parse(fs.readFileSync(filename, 'utf8'), { filename })
    assert.deepEqual(errors, [], name)
    assert.ok(compileScript(descriptor, { id: `compat-${name}` }), name)
  }
  const toolCard = read('packages/agent/src/components/codeX/components/messages/ToolMessageCard.vue')
  assert.match(toolCard, /:tool-agent-component="ToolAgent"/)
  assert.match(toolCard, /claudeCode\/components\/messages\/tools\/ToolAgent\.vue/)
  const sharedList = read('packages/agent/src/components/agentCommon/components/messages/MessageList.vue')
  assert.match(sharedList, /messageItemComponent: \{ type: \[Object, Function\], default: MessageItem \}/)
  assert.match(sharedList, /emptyTitle: \{ type: String, default: 'Codex' \}/)
  const sharedToolCard = read('packages/agent/src/components/agentCommon/components/messages/ToolMessageCard.vue')
  assert.match(sharedToolCard, /props\.toolAgentComponent \|\| ToolGeneric/)
  assert.doesNotMatch(sharedToolCard, /from ['"][^'"]*claudeCode\//)
})

test('shared question cards render details and never reuse ordinary permission buttons', () => {
  const card = read('packages/agent/src/components/agentCommon/components/messages/ToolMessageCard.vue')
  const question = read('packages/agent/src/components/agentCommon/components/messages/tools/ToolAskQuestion.vue')
  assert.match(card, /kind === 'question'\) return ToolAskQuestion/)
  assert.match(card, /msg\.status === 'pending' && toolMeta\.detailKind !== 'question'/)
  assert.match(question, /question\.prompt/)
  assert.match(question, /option\.label/)
  assert.match(question, /question\.multiSelect/)
  assert.doesNotMatch(question, /respondPermission/)
  const filename = path.join(ROOT, 'packages/agent/src/components/agentCommon/components/messages/tools/ToolAskQuestion.vue')
  const { descriptor, errors } = parse(question, { filename })
  assert.deepEqual(errors, [])
  assert.ok(compileScript(descriptor, { id: 'shared-tool-ask-question' }))
})

test('shared bash preview remains bounded and legacy mapper re-exports it', () => {
  assert.equal(buildLegacyPreview, buildBashOutputPreview)
  const output = Array.from({ length: 20 }, (_, index) => `line-${index}`).join('\n')
  const result = buildBashOutputPreview(output, { maxLines: 3, maxChars: 12 })
  assert.equal(result.totalLines, 20)
  assert.equal(result.totalChars, output.length)
  assert.ok(result.preview.length <= 12)
})

test('long orchestration reports have an explicit expand control and retain full text through persistence', async () => {
  const relative = 'packages/agent/src/components/agentCommon/components/messages/OrchestrationReportContent.vue'
  const loaded = loadSfc(relative, 'orchestration-report-content', {
    '../../render.js': { renderContent: value => String(value) },
  })
  checkStyle(loaded.descriptor, loaded.filename, 'orchestration-report-content')
  const longReport = `【编排汇报】\n${'WB permissionMode '.repeat(60)}完整末尾-FINAL_REPORT_END`
  assert.ok(longReport.length > 900)
  const locales = loadLocales()
  const render = msg => renderComponent(loaded.component, {
    msg: { id: 'report-1', role: 'user', orchestrationReport: true, ...msg },
    text: longReport,
    source: 'test:report',
  }, { locales })

  const collapsed = await render({ text: longReport })
  assert.match(collapsed, /展开查看完整汇报/)
  assert.match(collapsed, /aria-expanded="false"/)
  assert.match(collapsed, /…/)
  assert.equal(collapsed.includes('完整末尾-FINAL_REPORT_END'), false, 'default view is an explicit preview')
  assert.match(loaded.source, /@click="msg\.expanded = !msg\.expanded"/)

  const expanded = await render({ text: longReport, expanded: true })
  assert.match(expanded, /收起完整汇报/)
  assert.match(expanded, /aria-expanded="true"/)
  assert.ok(expanded.includes('完整末尾-FINAL_REPORT_END'), 'expanded view renders the complete original text')

  const shortReport = '【编排汇报】短结果完整末尾'
  const shortHtml = await renderComponent(loaded.component, {
    msg: { id: 'report-short', role: 'user', orchestrationReport: true },
    text: shortReport, source: 'test:report',
  }, { locales })
  assert.ok(shortHtml.includes(shortReport))
  assert.equal(shortHtml.includes('orchestration-report-toggle'), false, 'short reports need no expand control')
  assert.doesNotMatch(loaded.source, /line-clamp|webkit-line-clamp/, 'preview is explicit text, not hidden CSS truncation')

  for (const bubble of [
    'packages/agent/src/components/agentCommon/components/messages/UserMessageBubble.vue',
    'packages/agent/src/components/claudeCode/components/messages/UserMessageBubble.vue',
  ]) {
    const source = read(bubble)
    assert.match(source, /<OrchestrationReportContent v-if="msg\.orchestrationReport"/)
    assert.match(source, /<div v-else class="msg-text"/, 'ordinary long user messages keep their full rendering path')
  }

  const message = { id: 'report-persist', role: 'user', text: longReport, orchestrationReport: true }
  for (const build of [buildPersistableClaudeChat, buildPersistableCodebuddyChat]) {
    const persisted = build({ id: 'chat-1', messages: [message] })
    const restored = JSON.parse(JSON.stringify(persisted)).messages[0]
    assert.equal(restored.text, longReport, 'IPC/panel-state JSON retains every character')
    assert.equal(restored.orchestrationReport, true)
  }
})
