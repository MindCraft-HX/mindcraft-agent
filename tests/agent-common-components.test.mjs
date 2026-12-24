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
import { renderContent, sliceMarkdownAtSafeBoundary } from '../packages/agent/src/components/agentCommon/render.js'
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

test('shared message and tool SFCs compile and wire shared ToolAgent directly without cross-provider imports', () => {
  const files = [
    'ProjectTabs.vue',
    'HistorySidebar.vue',
    ...['MessageList.vue', 'MessageItem.vue', 'CurrentPlanOverview.vue', 'UserMessageBubble.vue', 'AssistantMessageBubble.vue', 'ApiErrorCard.vue', 'ToolMessageCard.vue', 'SystemMessageCard.vue'].map(name => `messages/${name}`),
    ...['ToolWrite.vue', 'ToolBash.vue', 'ToolRead.vue', 'ToolThinking.vue', 'ToolTodo.vue', 'ToolUpdatePlan.vue', 'ToolWebSearch.vue', 'ToolAgent.vue', 'ToolAskQuestion.vue', 'ToolOrchestrator.vue', 'ToolGeneric.vue'].map(name => `messages/tools/${name}`),
  ]
  for (const name of files) {
    const filename = path.join(ROOT, 'packages/agent/src/components/agentCommon/components', name)
    const { descriptor, errors } = parse(fs.readFileSync(filename, 'utf8'), { filename })
    assert.deepEqual(errors, [], name)
    assert.ok(compileScript(descriptor, { id: `shared-${name}` }), name)
  }
  const sharedList = read('packages/agent/src/components/agentCommon/components/messages/MessageList.vue')
  assert.match(sharedList, /messageItemComponent: \{ type: \[Object, Function\], default: MessageItem \}/)
  assert.match(sharedList, /emptyTitle: \{ type: String, default: 'Codex' \}/)
  const sharedToolCard = read('packages/agent/src/components/agentCommon/components/messages/ToolMessageCard.vue')
  assert.match(sharedToolCard, /import ToolAgent from '\.\/tools\/ToolAgent\.vue'/)
  assert.match(sharedToolCard, /props\.toolAgentComponent \|\| ToolAgent/)
  assert.doesNotMatch(sharedToolCard, /from ['"][^'"]*claudeCode\//)
  const claudeToolCard = read('packages/agent/src/components/claudeCode/components/messages/ToolMessageCard.vue')
  assert.match(claudeToolCard, /import ToolAgent from '\.\.\/\.\.\/\.\.\/agentCommon\/components\/messages\/tools\/ToolAgent\.vue'/)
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
    '../../render.js': {
      renderContent: value => `<div class="agent-markdown">${String(value)}</div>`,
      sliceMarkdownAtSafeBoundary,
    },
    '../../composables/useRichMarkdownEnhancer.js': { useRichMarkdownEnhancer: () => ({}) },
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
  assert.match(collapsed, /msg-text agent-markdown is-collapsed/)
  assert.ok(collapsed.includes('完整末尾-FINAL_REPORT_END'), 'medium report keeps the same complete HTML while collapsed')
  assert.doesNotMatch(collapsed, /…/, 'medium reports are never cut at an arbitrary character boundary')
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
  assert.doesNotMatch(loaded.source, /line-clamp|webkit-line-clamp/, 'preview uses max-height and a gradient mask, not line-clamp')
  assert.match(loaded.source, /max-height: 180px/)
  assert.match(loaded.source, /mask-image: linear-gradient/)

  const bubbleSource = read('packages/agent/src/components/agentCommon/components/messages/UserMessageBubble.vue')
  assert.match(bubbleSource, /<OrchestrationReportContent v-if="msg\.orchestrationReport"/)
  assert.match(bubbleSource, /<div v-else class="msg-text agent-markdown"/, 'ordinary long user messages keep their full rendering path')
  const claudeItemSource = read('packages/agent/src/components/claudeCode/components/messages/MessageItem.vue')
  assert.match(
    claudeItemSource,
    /import UserMessageBubble from '\.\.\/\.\.\/\.\.\/agentCommon\/components\/messages\/UserMessageBubble\.vue'/,
    'Claude MessageItem reuses shared UserMessageBubble',
  )

  const message = { id: 'report-persist', role: 'user', text: longReport, orchestrationReport: true }
  for (const build of [buildPersistableClaudeChat, buildPersistableCodebuddyChat]) {
    const persisted = build({ id: 'chat-1', messages: [message] })
    const restored = JSON.parse(JSON.stringify(persisted)).messages[0]
    assert.equal(restored.text, longReport, 'IPC/panel-state JSON retains every character')
    assert.equal(restored.orchestrationReport, true)
  }
})

test('Claude ToolMessageCard and shared ToolStatusBadge localize titles and status badges reactively across zh and en', async () => {
  const locales = loadLocales()
  const { ref } = require('vue')
  const activeLang = ref('zh')
  const i18nStub = {
    useI18n: () => ({
      t: key => {
        const dict = activeLang.value === 'en' ? locales.en : locales.zh
        return key.split('.').reduce((acc, part) => acc?.[part], dict) ?? key
      },
    }),
  }
  const badgeLoaded = loadSfc(
    'packages/agent/src/components/agentCommon/components/ToolStatusBadge.vue',
    'shared-tool-status-badge',
    { 'vue-i18n': i18nStub },
  )
  checkStyle(badgeLoaded.descriptor, badgeLoaded.filename, 'shared-tool-status-badge')

  activeLang.value = 'zh'
  const badgeZh = await renderComponent(badgeLoaded.component, { status: 'running' }, { locales, lang: 'zh' })
  assert.match(badgeZh, /运行中/)
  activeLang.value = 'en'
  const badgeEn = await renderComponent(badgeLoaded.component, { status: 'running' }, { locales, lang: 'en' })
  assert.match(badgeEn, /Running/)

  const { resolveToolMeta } = await import('../packages/agent/src/components/agentCommon/tools/toolMeta.js')
  const { isInlineCollapsibleTaskTool } = await import('../packages/agent/src/components/agentCommon/utils/taskPanelState.mjs')
  const { formatTaskToolInlineSummary } = await import('../packages/agent/src/components/agentCommon/components/messages/tools/todoList.mjs')
  const orchestratorCardModule = await import('../packages/agent/src/components/agentCommon/components/messages/tools/orchestratorCard.mjs')
  const subagentCardModule = await import('../packages/agent/src/components/agentCommon/components/messages/tools/subagentCard.mjs')
  const claudeCardLoaded = loadSfc(
    'packages/agent/src/components/claudeCode/components/messages/ToolMessageCard.vue',
    'claude-tool-message-card',
    {
      '../../../agentCommon/components/DiffModal.vue': { render: () => null },
      '../../../agentCommon/components/ToolIcon.vue': { props: ['icon'], render: () => null },
      '../../../agentCommon/components/ToolStatusBadge.vue': { props: ['status'], render: () => null },
      '../../../agentCommon/tools/toolMeta.js': { resolveToolMeta },
      '../../../agentCommon/components/messages/tools/ToolAskQuestion.vue': { render: () => null },
      '../../../agentCommon/components/messages/tools/ToolOrchestrator.vue': { render: () => null },
      '../../../agentCommon/components/messages/tools/orchestratorCard.mjs': orchestratorCardModule,
      '../../../agentCommon/components/messages/tools/subagentCard.mjs': subagentCardModule,
      '../../../agentCommon/components/messages/tools/todoList.mjs': { formatTaskToolInlineSummary },
      '../../../agentCommon/utils/taskPanelState.mjs': { isInlineCollapsibleTaskTool },
      './tools/ToolWrite.vue': { render: () => null },
      './tools/ToolBash.vue': { render: () => null },
      './tools/ToolRead.vue': { render: () => null },
      './tools/ToolThinking.vue': { render: () => null },
      './tools/ToolPlan.vue': { render: () => null },
      './tools/ToolTodo.vue': { render: () => null },
      './tools/ToolPowerShell.vue': { render: () => null },
      '../../../agentCommon/components/messages/tools/ToolAgent.vue': { render: () => null },
      './tools/ToolGeneric.vue': { render: () => null },
    },
  )

  const claudeThinkMsg = { role: 'tool', toolName: 'thinking', status: 'done', expanded: false, text: 'reasoning...' }
  const claudeThinkZh = await renderComponent(claudeCardLoaded.component, { msg: claudeThinkMsg }, { locales, lang: 'zh' })
  const claudeThinkEn = await renderComponent(claudeCardLoaded.component, { msg: claudeThinkMsg }, { locales, lang: 'en' })
  assert.match(claudeThinkZh, /tool-name">思考过程</)
  assert.match(claudeThinkEn, /tool-name">Thinking Process</)
})

test('UserMessageBubble renders code blocks in-place, keeps report collapse HTML structurally identical, and formats image galleries', async () => {
  const locales = loadLocales()
  const { renderContent } = await import('../packages/agent/src/components/agentCommon/render.js')
  const reportLoaded = loadSfc(
    'packages/agent/src/components/agentCommon/components/messages/OrchestrationReportContent.vue',
    'shared-orchestration-report-real-md',
    {
      '../../render.js': { renderContent, sliceMarkdownAtSafeBoundary },
      '../../composables/useRichMarkdownEnhancer.js': { useRichMarkdownEnhancer: () => ({}) },
    },
  )
  const i18nStub = {
    useI18n: () => ({
      t: key => key.split('.').reduce((acc, part) => acc?.[part], locales.zh) ?? key,
    }),
  }
  const bubbleLoaded = loadSfc(
    'packages/agent/src/components/agentCommon/components/messages/UserMessageBubble.vue',
    'shared-user-message-bubble',
    {
      'vue-i18n': i18nStub,
      '../../render.js': { renderContent, sliceMarkdownAtSafeBoundary },
      './OrchestrationReportContent.vue': reportLoaded.component,
      '../../markdown.css': {},
    },
  )
  checkStyle(bubbleLoaded.descriptor, bubbleLoaded.filename, 'shared-user-message-bubble')

  // 1. 代码块严格保持原文段落先后位置，不再被抽离到气泡顶部
  const mixedText = [
    '第一段说明：修改侧边栏结构',
    '```html',
    '<div class="sidebar-item">Nav</div>',
    '```',
    '第二段说明：补充运行闪烁样式',
    '```scss',
    '.has-running { opacity: 0.8; }',
    '```',
    '第三段收尾确认',
  ].join('\n\n')
  const mixedHtml = await renderComponent(bubbleLoaded.component, {
    msg: { id: 'u-mixed', role: 'user', text: mixedText },
  }, { locales })

  assert.doesNotMatch(mixedHtml, /code-card/, 'code blocks are never detached into top extra cards')
  const idxP1 = mixedHtml.indexOf('第一段说明：修改侧边栏结构')
  const idxCode1 = mixedHtml.indexOf('sidebar-item')
  const idxP2 = mixedHtml.indexOf('第二段说明：补充运行闪烁样式')
  const idxCode2 = mixedHtml.indexOf('has-running')
  const idxP3 = mixedHtml.indexOf('第三段收尾确认')
  assert.ok(idxP1 >= 0 && idxP1 < idxCode1, 'first prose precedes first code block')
  assert.ok(idxCode1 < idxP2, 'first code block precedes second prose')
  assert.ok(idxP2 < idxCode2, 'second prose precedes second code block')
  assert.ok(idxCode2 < idxP3, 'second code block precedes closing prose')

  // 2. 中短编排汇报缩略/展开共享完整 HTML，代码块与末尾链接不会被字符截断劈裂
  const reportWithMidFenceCut = [
    `【编排汇报】${'前置说明段落内容 '.repeat(35)}`,
    '```html',
    Array.from({ length: 30 }, (_, i) => `<div class="report-line-${i}">Item ${i}</div>`).join('\n'),
    '```',
    '尾部汇报结论-SHOULD_HIDE_WHEN_COLLAPSED',
  ].join('\n\n')
  assert.ok(reportWithMidFenceCut.length > 900)
  const collapsedReportHtml = await renderComponent(bubbleLoaded.component, {
    msg: {
      id: 'u-report',
      role: 'user',
      orchestratedBy: 'n-report',
      orchestrationReport: true,
      text: reportWithMidFenceCut,
    },
  }, { locales })
  assert.ok(collapsedReportHtml.includes('SHOULD_HIDE_WHEN_COLLAPSED'), 'full ending remains in the shared collapsed HTML')
  assert.ok(collapsedReportHtml.includes('report-line-29'), 'complete code block remains intact under the CSS mask')
  assert.match(collapsedReportHtml, /orchestration-report-toggle/)
  assert.match(collapsedReportHtml, /msg-text agent-markdown is-collapsed/)
  assert.match(collapsedReportHtml, /<div class="code-block/, 'code fence keeps its normal block structure')

  // 3. 图片画廊：单图 / 双图 / 三宫格 / 四图 2×2 + Codex input_image 纯图片消息
  const makeImgBlock = idx => ({
    type: 'image',
    source: { type: 'base64', media_type: 'image/png', data: `IMGDATA_${idx}` },
  })
  const singleGalleryHtml = await renderComponent(bubbleLoaded.component, {
    msg: { id: 'u-img-1', role: 'user', content: [{ type: 'text', text: '单图说明' }, makeImgBlock(1)] },
  }, { locales })
  assert.match(singleGalleryHtml, /user-image-gallery is-single/)

  const tripleGalleryHtml = await renderComponent(bubbleLoaded.component, {
    msg: { id: 'u-img-3', role: 'user', content: [makeImgBlock(1), makeImgBlock(2), makeImgBlock(3)] },
  }, { locales })
  assert.match(tripleGalleryHtml, /user-image-gallery is-triple/)
  assert.match(tripleGalleryHtml, /data-media-only="1"/)

  const quadGalleryHtml = await renderComponent(bubbleLoaded.component, {
    msg: { id: 'u-img-4', role: 'user', content: [makeImgBlock(1), makeImgBlock(2), makeImgBlock(3), makeImgBlock(4)] },
  }, { locales })
  assert.match(quadGalleryHtml, /user-image-gallery is-quad/)

  // 4. Codex input_image 纯图片历史消息不被 MessageItem 或 codexHistoryMessages 漏判过滤
  const { filterCodexSystemMessages } = await import('../packages/agent/src/components/codeX/utils/codexHistoryMessages.mjs')
  const codexImgOnly = filterCodexSystemMessages([
    {
      id: 'cx-img-only',
      role: 'user',
      text: '',
      content: [{ type: 'input_image', image_url: 'data:image/png;base64,CODEX_ONLY' }],
    },
  ])
  assert.equal(codexImgOnly.length, 1, 'Codex image-only history message is preserved')
  const itemLoaded = loadSfc(
    'packages/agent/src/components/agentCommon/components/messages/MessageItem.vue',
    'shared-message-item-img-only',
    {
      './UserMessageBubble.vue': bubbleLoaded.component,
      './AssistantMessageBubble.vue': { render: () => null },
      './ToolMessageCard.vue': { render: () => null },
      './SystemMessageCard.vue': { render: () => null },
      './ApiErrorCard.vue': { render: () => null },
      '../../utils/apiErrorParser.mjs': { parseApiError: () => null },
    },
  )
  const codexImgItemHtml = await renderComponent(itemLoaded.component, {
    msg: codexImgOnly[0],
    toolIcon: () => '',
    toolLabel: () => '',
    isWriteTool: () => false,
    isEditTool: () => false,
    isBashTool: () => false,
    isReadTool: () => false,
  }, { locales })
  assert.match(codexImgItemHtml, /CODEX_ONLY/)
})

test('Composer embeds ImageAttachmentBar inside .input-box and ImageLightbox supports multi-image navigation', async () => {
  const locales = loadLocales()
  const shellSource = read('packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue')
  assert.match(
    shellSource,
    /<div class="input-box">\s*<ImageAttachmentBar[\s\S]*?<div class="input-editor-row">/,
    'ImageAttachmentBar is embedded at the top layer inside .input-box',
  )

  const barLoaded = loadSfc(
    'packages/agent/src/components/agentCommon/components/ImageAttachmentBar.vue',
    'shared-image-attachment-bar',
  )
  checkStyle(barLoaded.descriptor, barLoaded.filename, 'shared-image-attachment-bar')
  const barHtml = await renderComponent(barLoaded.component, {
    images: [
      { isImage: true, dataUrl: 'data:image/png;base64,THUMB_1', name: 'shot1.png' },
      { isImage: false, name: 'spec.md', size: 2048 },
    ],
  }, { locales })
  assert.match(barHtml, /THUMB_1/)
  assert.match(barHtml, /spec\.md/)
  assert.match(barHtml, /2\.0 KB/)

  const lightboxLoaded = loadSfc(
    'packages/agent/src/components/agentCommon/components/ImageLightbox.vue',
    'shared-image-lightbox',
  )
  checkStyle(lightboxLoaded.descriptor, lightboxLoaded.filename, 'shared-image-lightbox')

  const { useImageAttachments } = await import('../packages/agent/src/components/agentCommon/composables/useImageAttachments.js')
  const attachments = useImageAttachments()
  attachments.openImageLightbox('data:image/png;base64,SINGLE')
  assert.equal(attachments.imageLightboxSrc.value, 'data:image/png;base64,SINGLE')
  assert.deepEqual(attachments.imageLightboxList.value, ['data:image/png;base64,SINGLE'])
  assert.equal(attachments.imageLightboxIndex.value, 0)

  const gallery = ['data:image/png;base64,A', 'data:image/png;base64,B', 'data:image/png;base64,C']
  attachments.openImageLightbox({ src: gallery[1], images: gallery, index: 1 })
  assert.equal(attachments.imageLightboxSrc.value, gallery[1])
  assert.equal(attachments.imageLightboxIndex.value, 1)

  const multiLightboxHtml = await renderComponent(lightboxLoaded.component, {
    src: attachments.imageLightboxSrc.value,
    images: attachments.imageLightboxList.value,
    index: attachments.imageLightboxIndex.value,
  }, { locales })
  assert.match(multiLightboxHtml, /cc-img-lightbox-nav is-prev/)
  assert.match(multiLightboxHtml, /cc-img-lightbox-nav is-next/)
  assert.match(multiLightboxHtml, /2 \/ 3/)

  attachments.stepImageLightbox(1)
  assert.equal(attachments.imageLightboxIndex.value, 2)
  assert.equal(attachments.imageLightboxSrc.value, gallery[2])
  attachments.stepImageLightbox(1)
  assert.equal(attachments.imageLightboxIndex.value, 0, 'wraps around forward')
  attachments.stepImageLightbox(-1)
  assert.equal(attachments.imageLightboxIndex.value, 2, 'wraps around backward')
  attachments.closeImageLightbox()
  assert.equal(attachments.imageLightboxSrc.value, null)
  assert.deepEqual(attachments.imageLightboxList.value, [])
})
