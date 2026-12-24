import test, { beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { createRenderer, h, nextTick, reactive } from 'vue'

import { renderContent } from '../packages/agent/src/components/agentCommon/render.js'
import {
  checkStyle,
  loadLocales,
  loadSfc,
  renderComponent,
  textOf,
  translateWith,
} from './helpers/sfc-ssr.mjs'

const require = createRequire(import.meta.url)
const orchestrator = require('../packages/agent/electron/shared/orchestrator')
const core = orchestrator._internal
const BUBBLE = 'packages/agent/src/components/agentCommon/components/messages/UserMessageBubble.vue'
const locales = loadLocales()

beforeEach(() => {
  core.clearOrchestratedTargetsForTest()
  core.clearPendingReportsForTest()
  core.clearDispatchQueuesForTest()
})

function registerClaude({ sessions = [], sent = [], running = () => null } = {}) {
  orchestrator.registerOrchestratorProvider('claude', {
    listProjectSessions: async () => sessions,
    runProgrammaticQuery: async payload => { sent.push(payload); return 0 },
    getRuntimeState: running,
    claimSession: async () => ({ ok: true }),
    abortSession: () => true,
    log: () => {},
  })
}

function makeBubble(renderCalls = []) {
  const reportStub = {
    props: { msg: Object, text: String, source: String },
    setup(props) {
      return () => h('div', { class: 'orchestration-report-body stub-report' }, props.text)
    },
  }
  return loadSfc(BUBBLE, `orch-source-bubble-${renderCalls.length}-${Math.random()}`, {
    'vue-i18n': { useI18n: () => ({ t: translateWith(locales, 'zh') }) },
    '../../render.js': {
      renderContent(text, source) {
        renderCalls.push({ text, source })
        return renderContent(text, source)
      },
    },
    '../../markdown.css': {},
    './OrchestrationReportContent.vue': reportStub,
  })
}

async function renderBubble(msg, lang = 'zh', extraProps = {}) {
  const renderCalls = []
  const { component, descriptor, filename } = makeBubble(renderCalls)
  checkStyle(descriptor, filename, 'orch-source-bubble-style')
  const html = await renderComponent(component, { msg, ...extraProps }, { lang, locales })
  return { html, text: textOf(html), renderCalls, descriptor }
}

function findNode(node, predicate) {
  if (predicate(node)) return node
  for (const child of node?.children || []) {
    const found = findNode(child, predicate)
    if (found) return found
  }
  return null
}

function mountSfc(component, props, { contextCwd = '' } = {}) {
  const renderer = createRenderer({
    createElement: tag => ({ tag, children: [], props: {}, text: '', innerHTML: '', scrollHeight: 360 }),
    createText: text => ({ text, children: [], props: {} }),
    createComment: text => ({ comment: text, children: [], props: {} }),
    setText: (node, text) => { node.text = text },
    setElementText: (node, text) => { node.text = text },
    insert: (child, parent, anchor) => {
      if (!parent?.children) return
      child.parent = parent
      child.closest = selector => {
        let current = child
        while (current) {
          if (selector === '[data-path-context-cwd]' && current.props && 'data-path-context-cwd' in current.props) return current
          current = current.parent
        }
        return null
      }
      child.getAttribute = key => child.props?.[key]
      const anchorIndex = anchor ? parent.children.indexOf(anchor) : -1
      if (anchorIndex >= 0) parent.children.splice(anchorIndex, 0, child)
      else parent.children.push(child)
    },
    remove: child => {
      const siblings = child?.parent?.children
      const index = siblings ? siblings.indexOf(child) : -1
      if (index >= 0) siblings.splice(index, 1)
    },
    patchProp: (el, key, _prev, next) => {
      if (key === 'innerHTML') el.innerHTML = next
      else el.props[key] = next
    },
    parentNode: node => node?.parent || null,
    nextSibling: node => {
      const siblings = node?.parent?.children
      const index = siblings ? siblings.indexOf(node) : -1
      return index >= 0 ? siblings[index + 1] || null : null
    },
  })
  const Host = { render: () => h(component, props) }
  const root = { tag: 'root', children: [], props: contextCwd ? { 'data-path-context-cwd': contextCwd } : {} }
  root.getAttribute = key => root.props?.[key]
  const app = renderer.createApp(Host)
  app.config.globalProperties.$t = translateWith(locales, 'zh')
  app.mount(root)
  return { app, root }
}

test('flushOrchReports 注入完整 report 元数据，主进程显示字段永不退化为 n-report', async () => {
  const sent = []
  const commander = 'session-chat-commander-report-12345678'
  const worker = 'session-chat-worker-report-abcdefgh'
  registerClaude({ sent })
  core.recordOrchestratedTarget({
    provider: 'claude', chatKey: worker, title: '统一渲染-四家子代理卡片', cwd: 'D:/proj',
    by: commander, byCwd: 'D:/proj', notifyDone: true,
  })
  core.queueOrchDoneReport({ sessionId: worker, reason: 'completed' })
  await core.flushOrchReports(commander)

  assert.equal(sent.length, 1)
  const source = sent[0]._orchestration
  assert.equal(source.by, 'orchestration-report')
  assert.equal(source.kind, 'report')
  assert.equal(source.report, true)
  assert.deepEqual(source.targets, [{
    title: '统一渲染-四家子代理卡片',
    chatKey: worker,
    chatKeyTail: 'abcdefgh',
    provider: 'claude',
    reason: 'completed',
    cwd: 'D:/proj',
    projectName: 'proj',
    isCrossProject: false,
  }])

  const fields = orchestrator.buildOrchestrationUserMessageFields(sent[0])
  assert.equal(fields.orchestratedBy, 'report')
  assert.equal(fields.orchestrationReport, true)
  assert.equal(fields.orchestrationMeta.kind, 'report')
  assert.deepEqual(fields.orchestrationMeta.targets, source.targets)
  assert.equal(JSON.stringify(fields).includes('n-report'), false)

  const legacy = orchestrator.buildOrchestrationUserMessageFields({
    _orchestration: { by: 'orchestration-report' },
  })
  assert.equal(legacy.orchestratedBy, 'report')
  assert.equal(legacy.orchestrationMeta.kind, 'report')
})

test('toolSend 与队列出队保留指挥 Agent、当前标题、cwd 和 chatKey 来源快照', async () => {
  const sent = []
  const commander = 'session-chat-commander-dispatch-56407796'
  const target = 'session-chat-worker-dispatch-99887766'
  const sessions = [
    { chatKey: commander, title: '项目优化指挥', cwd: 'D:/proj', resumeAllowed: true },
    { chatKey: target, title: '修复-文档全屏留白', cwd: 'D:/proj', resumeAllowed: true },
  ]
  let busy = false
  registerClaude({ sessions, sent, running: key => (busy && key === target ? { running: true, resultReceived: false } : null) })
  const ctx = {
    cwd: 'D:/proj', provider: 'claude',
    commander: { provider: 'claude', chatKey: commander, cwd: 'D:/proj' },
  }

  const immediate = await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
    session: target, prompt: '立即修复', provider: 'claude',
  }, ctx)
  assert.equal(immediate.isError, false, immediate.content[0].text)
  const dispatch = sent[0]._orchestration
  assert.equal(dispatch.kind, 'dispatch')
  assert.deepEqual(dispatch.sender, {
    provider: 'claude', title: '项目优化指挥', chatKey: commander,
    chatKeyTail: '56407796', cwd: 'D:/proj', projectName: 'proj', isCrossProject: false,
  })

  busy = true
  const queued = await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
    session: target, prompt: '排队复审', provider: 'claude', when_busy: 'queue',
  }, ctx)
  assert.equal(queued.isError, false, queued.content[0].text)
  const item = core.getDispatchQueuesForTest().get(target)[0]
  assert.equal(item.byProvider, 'claude')
  assert.equal(item.byTitle, '项目优化指挥')
  assert.equal(item.byCwd, 'D:/proj')

  busy = false
  await core.drainDispatchQueue(target)
  assert.equal(sent.length, 2)
  assert.equal(sent[1]._orchestration.queuedDispatch, true)
  assert.deepEqual(sent[1]._orchestration.sender, dispatch.sender)
  const fields = orchestrator.buildOrchestrationUserMessageFields(sent[1])
  assert.equal(fields.orchestrationMeta.kind, 'dispatch')
  assert.equal(fields.orchestrationMeta.sender.title, '项目优化指挥')
})

test('console 面板派发有独立 kind，不伪装成指挥会话', async () => {
  const sent = []
  const target = 'claude::console-target-12345678'
  registerClaude({
    sent,
    sessions: [{ chatKey: target, title: '控制台目标', cwd: 'D:/proj', resumeAllowed: true }],
  })
  const result = await orchestrator.dispatchOrchestratorPanelSend({
    cwd: 'D:/proj', originCwd: 'D:/proj', session: target, prompt: '面板任务', provider: 'claude',
  })
  assert.equal(result.isError, false, result.content[0].text)
  assert.equal(sent[0]._orchestration.by, 'console')
  assert.equal(sent[0]._orchestration.kind, 'console')
  assert.equal(sent[0]._orchestration.sender, undefined)
  const fields = orchestrator.buildOrchestrationUserMessageFields(sent[0])
  assert.equal(fields.orchestratedBy, 'console')
  assert.equal(fields.orchestrationMeta.kind, 'console')
})

test('report / dispatch / console 使用各自清晰的 14px 线性图标，不再残留旧 ⊂ 路径', async () => {
  const cases = [
    ['report', { text: '【编排汇报】结果' }, 'M8 2.25v5'],
    ['dispatch', { text: '派发任务', orchestratedBy: '12345678' }, 'm2.25 7.25 11.5-5'],
    ['console', { text: '控制台任务', orchestratedBy: 'console' }, 'M2.5 4h11M2.5 8h11M2.5 12h11'],
  ]
  for (const [kind, msg, path] of cases) {
    const { html, descriptor } = await renderBubble(msg)
    assert.match(html, new RegExp(`data-orch-icon="${kind}"`))
    assert.match(html, new RegExp(path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    assert.match(descriptor.template.content, /viewBox="0 0 16 16"/)
    assert.match(descriptor.template.content, /stroke-width="1.45"/)
  }
  const { descriptor } = await renderBubble({ text: '【编排汇报】结果' })
  assert.doesNotMatch(descriptor.template.content, /M13 3H7a4 4 0 0 0-4 4v1/)
  assert.doesNotMatch(descriptor.template.content, /M3 12 12 3m0 0H7/)
})

test('同项目汇报与派发不显示文件夹徽章，跨项目实时元数据稳定显示文件夹名和完整路径', async () => {
  const sameReport = await renderBubble({
    text: '【编排汇报】同项目结果',
    orchestrationMeta: {
      kind: 'report',
      targets: [{ provider: 'claude', title: '同项目工人', cwd: 'D:/work/mindcraft-agent', projectName: 'mindcraft-agent', isCrossProject: false }],
    },
  }, 'zh', { currentProjectCwd: 'd:\\work\\mindcraft-agent\\' })
  assert.doesNotMatch(sameReport.html, /orch-folder-tag/)
  assert.match(sameReport.text, /Claude Code · 同项目工人/)

  const crossReport = await renderBubble({
    text: '【编排汇报】跨项目结果',
    orchestrationMeta: {
      kind: 'report',
      targets: [{ provider: 'codex', title: '内部KEY模块', cwd: 'D:/work/mindcraft-web', isCrossProject: true }],
    },
  })
  assert.match(crossReport.html, /orch-folder-tag/)
  assert.match(crossReport.html, /orch-folder-icon/)
  assert.match(crossReport.text, /mindcraft-web/)
  assert.match(crossReport.text, /Codex · 内部KEY模块/)
  assert.match(crossReport.html, /title="[^"]*D:\/work\/mindcraft-web/)

  const sameDispatch = await renderBubble({
    text: '同项目派发',
    orchestrationMeta: {
      kind: 'dispatch',
      sender: { provider: 'claude', title: '指挥官', cwd: 'D:/work/mindcraft-agent', isCrossProject: false },
    },
  }, 'zh', { currentProjectCwd: 'D:/work/mindcraft-agent' })
  assert.doesNotMatch(sameDispatch.html, /orch-folder-tag/)

  const crossDispatch = await renderBubble({
    text: '跨项目派发',
    orchestrationMeta: {
      kind: 'dispatch',
      sender: { provider: 'antigravity', title: '打包Agent', cwd: 'D:/work/mindcraft-web', isCrossProject: true },
    },
  })
  assert.match(crossDispatch.html, /orch-folder-tag/)
  assert.match(crossDispatch.text, /mindcraft-web/)
  assert.match(crossDispatch.text, /Antigravity · 打包Agent/)
  assert.match(crossDispatch.html, /title="[^"]*D:\/work\/mindcraft-web/)
})

test('芯片 cwd 与当前面板 cwd 二次比对可兜底识别跨项目，真实 DOM 上下文同样生效', async () => {
  const msg = {
    text: '【编排汇报】跨项目结果',
    orchestrationMeta: {
      kind: 'report',
      targets: [{ provider: 'codex', title: '比对兜底', cwd: 'D:/work/mindcraft-web' }],
    },
  }
  const ssr = await renderBubble(msg, 'zh', { currentProjectCwd: 'D:/work/mindcraft-agent' })
  assert.match(ssr.html, /orch-folder-tag/)
  assert.match(ssr.text, /mindcraft-web/)

  const { component } = makeBubble()
  const { app, root } = mountSfc(component, { msg }, { contextCwd: 'D:/work/mindcraft-agent' })
  try {
    await nextTick()
    await nextTick()
    const folder = findNode(root, node => String(node.props?.class || '').includes('orch-folder-name'))
    const chip = findNode(root, node => String(node.props?.class || '').includes('orch-source-chip'))
    assert.ok(folder, 'mounted 后应从 data-path-context-cwd 补出跨项目徽章')
    assert.equal(folder.text, 'mindcraft-web')
    assert.match(chip.props.title, /D:\/work\/mindcraft-web/)
  } finally {
    app.unmount()
  }
})

test('冷加载【编排汇报】纯文本中的 [provider · 文件夹名] 恢复为独立文件夹徽章', async () => {
  const cold = await renderBubble({
    text: [
      '【编排汇报】以下 1 个子会话本轮已结束：',
      '1. [codex · mindcraft-web] 内部KEY模块（尾号 abcdef12）已完成，结果：通过',
    ].join('\n'),
  })
  assert.match(cold.html, /orch-folder-tag/)
  assert.match(cold.html, /orch-folder-icon/)
  assert.match(cold.text, /mindcraft-web/)
  assert.match(cold.text, /Codex · 内部KEY模块/)
})

test('report 气泡展示 Agent 品牌、会话标题与 +N，且四类 provider 均有规范名称', async () => {
  const providers = [
    ['claude', 'Claude Code'],
    ['codex', 'Codex'],
    ['antigravity', 'Antigravity'],
    ['codebuddy', 'WorkBuddy'],
  ]
  for (const [provider, label] of providers) {
    const { html, text } = await renderBubble({
      text: '【编排汇报】结果',
      orchestratedBy: 'report',
      orchestrationReport: true,
      orchestrationMeta: {
        kind: 'report',
        targets: [{ provider, title: `子会话-${provider}`, chatKey: `${provider}-session-12345678` }],
      },
    })
    assert.match(text, /编排汇报/)
    assert.match(text, new RegExp(label))
    assert.match(text, new RegExp(`子会话-${provider}`))
    assert.match(html, /orch-source-chip/)
    assert.doesNotMatch(text, /n-report/)
  }

  const { text } = await renderBubble({
    text: '【编排汇报】三项结果',
    orchestrationMeta: {
      kind: 'report',
      targets: [
        { provider: 'claude', title: '第一项', chatKeyTail: 'aaaaaaa1' },
        { provider: 'codex', title: '第二项', chatKeyTail: 'bbbbbbb2' },
        { provider: 'antigravity', title: '第三项', chatKeyTail: 'ccccccc3' },
      ],
    },
  })
  assert.match(text, /第一项/)
  assert.match(text, /第二项/)
  assert.doesNotMatch(text, /第三项/)
  assert.match(text, /\+1/)
})

test('dispatch、console 与普通人类输入具有明确且互不混淆的来源语义', async () => {
  const dispatch = await renderBubble({
    text: '请完成并行开发任务',
    orchestratedBy: '56407796',
    orchestrationMeta: {
      kind: 'dispatch',
      sender: {
        provider: 'antigravity', title: '项目优化指挥',
        chatKey: 'antigravity-session-commander-56407796', chatKeyTail: '56407796',
      },
    },
  })
  assert.match(dispatch.text, /指挥派发/)
  assert.match(dispatch.text, /Antigravity · 项目优化指挥/)
  assert.match(dispatch.html, /orch-kind-dispatch/)
  assert.doesNotMatch(dispatch.text, /来自指挥会话 · 56407796/)

  const consoleResult = await renderBubble({
    text: '控制台任务', orchestratedBy: 'console', orchestrationMeta: { kind: 'console' },
  })
  assert.match(consoleResult.text, /会话控制台派发/)
  assert.match(consoleResult.html, /orch-kind-console/)

  const human = await renderBubble({ text: '这是人类手打消息' })
  assert.doesNotMatch(human.html, /orch-source-bar|is-orchestrated|orchReportBadge/)
  assert.match(human.text, /这是人类手打消息/)
})

test('历史冷加载纯文本与旧 n-report 残留都能恢复为汇报信封', async () => {
  const coldText = [
    '【编排汇报】以下 2 个子会话本轮已结束：',
    '1. [claude] 统一渲染-四家子代理卡片（尾号 paondh5v）已完成，结果：通过',
    '2. [codebuddy] WorkBuddy-联调（尾号 abcdef12）执行失败，结果：需复查',
  ].join('\n')
  const cold = await renderBubble({ text: coldText })
  assert.match(cold.text, /编排汇报/)
  assert.match(cold.text, /Claude Code · 统一渲染-四家子代理卡片/)
  assert.match(cold.text, /WorkBuddy · WorkBuddy-联调/)
  assert.match(cold.html, /stub-report/)
  assert.match(cold.html, /is-orchestrated/)
  assert.doesNotMatch(cold.text, /n-report/)

  for (const legacyBy of ['n-report', 'orchestration-report']) {
    const legacy = await renderBubble({ text: '历史汇报正文', orchestratedBy: legacyBy })
    assert.match(legacy.text, /编排汇报/)
    assert.match(legacy.html, /stub-report/)
    assert.doesNotMatch(legacy.text, /n-report/)
  }
})

test('来源胶囊复用 mindcraft-jump-to-session 并携带 provider/chatKey/title', async () => {
  const events = []
  const originalWindow = globalThis.window
  globalThis.window = { dispatchEvent: event => { events.push(event); return true } }
  const { component } = makeBubble()
  const { app, root } = mountSfc(component, {
    msg: {
      text: '【编排汇报】结果',
      orchestrationMeta: {
        kind: 'report',
        targets: [{ provider: 'claude', title: '可跳转子会话', chatKey: 'session-worker-12345678' }],
      },
    },
  })
  try {
    await nextTick()
    const chip = findNode(root, node => String(node.props?.class || '').includes('orch-source-chip'))
    assert.ok(chip)
    chip.props.onClick({ stopPropagation() {} })
    assert.equal(events.length, 1)
    assert.equal(events[0].type, 'mindcraft-jump-to-session')
    assert.deepEqual(events[0].detail, {
      agentKey: 'claudeCode', provider: 'claude', chatKey: 'session-worker-12345678',
      chatKeyTail: '12345678', title: '可跳转子会话',
    })
  } finally {
    app.unmount()
    if (originalWindow === undefined) delete globalThis.window
    else globalThis.window = originalWindow
  }
})

test('长 dispatch 指令超过 220px 后仅切换 CSS，展开与收起零二次 Markdown 解析', async () => {
  const renderCalls = []
  const { component, descriptor, filename } = makeBubble(renderCalls)
  checkStyle(descriptor, filename, 'orch-dispatch-collapse-style')
  const text = `# 完整派发指令\n\n${'请实现并验证这一长段开发要求。\n\n'.repeat(30)}FINAL_PROMPT_END`
  const msg = reactive({
    text,
    orchestratedBy: '56407796',
    orchestrationMeta: {
      kind: 'dispatch',
      sender: { provider: 'codex', title: '主会话', chatKeyTail: '56407796' },
    },
  })
  const { app, root } = mountSfc(component, { msg })
  try {
    await nextTick()
    await nextTick()
    const content = findNode(root, node => String(node.props?.class || '').includes('orch-dispatch-content'))
    const toggle = findNode(root, node => String(node.props?.class || '').includes('orch-dispatch-toggle'))
    assert.ok(content && toggle)
    assert.match(content.props.class, /is-collapsed/)
    const originalHtml = content.innerHTML
    assert.match(originalHtml, /FINAL_PROMPT_END/)
    assert.equal(renderCalls.length, 1)

    toggle.props.onClick({})
    await nextTick()
    assert.equal(msg.orchestrationPromptExpanded, true)
    assert.doesNotMatch(content.props.class, /is-collapsed/)
    assert.equal(content.innerHTML, originalHtml)
    assert.equal(renderCalls.length, 1)

    toggle.props.onClick({})
    await nextTick()
    assert.match(content.props.class, /is-collapsed/)
    assert.equal(content.innerHTML, originalHtml)
    assert.equal(renderCalls.length, 1)
    assert.match(descriptor.styles.map(style => style.content).join('\n'), /max-height:\s*220px/)
  } finally {
    app.unmount()
  }
})

test('zh-CN 与 en 词条递归 key 100% 对齐，并包含本批编排与兄弟会话预留文案', () => {
  function keysOf(value, prefix = '', out = []) {
    for (const [key, child] of Object.entries(value || {})) {
      const path = prefix ? `${prefix}.${key}` : key
      if (child && typeof child === 'object' && !Array.isArray(child)) keysOf(child, path, out)
      else out.push(path)
    }
    return out.sort()
  }
  assert.deepEqual(keysOf(locales.zh), keysOf(locales.en))
  const expected = {
    'agent.quotaWindowDaily': ['每日额度', 'Daily Quota'],
    'agent.quotaWindowHourly': ['每小时额度', 'Hourly Quota'],
    'agent.inlinePendingQuestion': ['Claude 正在等待你的回答', 'Claude is waiting for your answer'],
    'agent.inlinePendingPlan': ['Claude 已提交实施方案，等待你审查确认', 'Claude submitted a plan for your review'],
    'agent.inlineJumpToCard': ['定位到卡片', 'Jump to card'],
    'agent.planApproveExecute': ['批准并执行', 'Approve & Run'],
    'agent.planRequestChanges': ['提出修改意见', 'Request Changes'],
    'agent.planZoomRead': ['放大阅读', 'Expand View'],
    'agent.workbenchThink': ['思考 {n}', 'Think {n}'],
    'agent.workbenchCategoryThink': ['思考', 'Thinking'],
    'agent.workbenchDoneWithThink': ['已完成 {actions} 项操作 · {thoughts} 段思考', 'Completed {actions} actions · {thoughts} thoughts'],
    'agent.workbenchThinkingLive': ['正在思考 · 已执行 {actions} 项操作', 'Thinking · {actions} actions run'],
    'chat.groupAssignTitle': ['会话归属', 'Session Grouping'],
    'chat.groupMoveToParent': ['归入母会话', 'Move under parent'],
    'chat.groupDetachStandalone': ['移出为独立会话', 'Make standalone'],
    'chat.groupUngroupAll': ['解散子会话分组', 'Ungroup child sessions'],
    'chat.groupChildrenCount': ['{n} 个子会话', '{n} child sessions'],
    'chat.groupExpandChildren': ['展开子会话', 'Expand child sessions'],
    'chat.groupCollapseChildren': ['收起子会话', 'Collapse child sessions'],
    'chat.groupNoParentCandidates': ['暂无可归入的其他顶层会话', 'No other top-level sessions available'],
    'chat.groupDropHint': ['松手归为该会话的子会话', 'Drop to group under this session'],
  }
  for (const [key, [zh, en]] of Object.entries(expected)) {
    assert.equal(key.split('.').reduce((node, part) => node?.[part], locales.zh), zh)
    assert.equal(key.split('.').reduce((node, part) => node?.[part], locales.en), en)
  }
})

test('四家主进程与三处 stream composable 均接入结构化 orchestrationMeta', async () => {
  const fs = await import('node:fs')
  for (const name of ['claudeAgent.js', 'codexAgent.js', 'antigravityAgent.js', 'codebuddyAgent.js']) {
    const source = fs.readFileSync(new URL(`../packages/agent/electron/${name}`, import.meta.url), 'utf8')
    assert.match(source, /buildOrchestrationUserMessageFields\(payload\)/, name)
    assert.match(source, /\.\.\.orchestrationFields/, name)
    assert.match(source, /meta:\s*orchestrationFields\.orchestrationMeta/, name)
  }
  for (const name of [
    'claudeCode/composables/useClaudeAgentStream.js',
    'codex/composables/useCodexAgentStream.js',
    'agentCommon/composables/createAgentStreamComposable.mjs',
  ]) {
    const source = fs.readFileSync(new URL(`../packages/agent/src/components/${name}`, import.meta.url), 'utf8')
    assert.match(source, /orchestrationMeta,/, name)
    assert.match(source, /isOrchestrationReport \? 'report'/, name)
  }
})
