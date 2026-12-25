/**
 * 左侧历史会话栏「离散边界置顶 + 流式途中零重排 + 悬停防跳保护」与 Windows .md 文件关联 ProgId。
 *
 * 覆盖：
 *   1. CliAgentPanelShell：pushTabMessage 途中零时间戳刷新 / 零重排；createNewChat / sendMessage /
 *      onOrchestrateEnsureSession（新建 + 唤醒已有）在离散边界设置有效 updatedAt 并置顶；
 *   2. useClaudeAgentStream 与 createAgentStreamComposable：onAgentDone 重排前刷新 tab.updatedAt；
 *   3. HistorySidebar：编译 + SSR 通过、未发消息的新建会话仍显示草稿、悬停冻结只冻顺序不冻内容、
 *      各解除边界（移出鼠标 / 增删会话 / 搜索 / 归属变化 / 折叠展开 / 刷新 / 收起侧栏）正确释放、
 *      身份等价的 sessionHierarchy 换引用不会误解除、@keyframes 仍为 3、无新增 import；
 *   4. builder.prod.json / builder.beta.json：JSON 合法，fileAssociations 覆盖 md / markdown / mdx，
 *      ProgId 全部是纯 ASCII 无空格；
 *   5. 语言包 home.openLocalFolder 文案更新且中英文 key 对称。
 *
 * 壳函数按仓库既有做法从 SFC 源码抠出、用 new Function 在最小替身上真实执行。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

import {
  ROOT,
  checkStyle,
  checkTemplate,
  loadLocales,
  loadSfc,
  renderComponent,
  translateWith,
} from './helpers/sfc-ssr.mjs'
import { createAgentStreamComposable } from '../packages/agent/src/components/agentCommon/composables/createAgentStreamComposable.mjs'

// 与 sfc-ssr.mjs 的 loadSfc 同一个 Vue 实例（它走 require('vue')）
const require = createRequire(import.meta.url)
const { createRenderer, h, nextTick, reactive, ref, normalizeClass } = require('vue')
const visibleUserMessages = await import('../packages/agent/src/components/agentCommon/utils/visibleUserMessages.mjs')
const hierarchy = await import('../packages/agent/src/components/agentCommon/utils/sessionHierarchyModel.mjs')
const { useClaudeAgentStream } = await import('../packages/agent/src/components/claudeCode/composables/useClaudeAgentStream.js')

const SHELL = 'packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue'
const HISTORY = 'packages/agent/src/components/agentCommon/components/HistorySidebar.vue'
const CLAUDE_STREAM = 'packages/agent/src/components/claudeCode/composables/useClaudeAgentStream.js'
const GENERIC_STREAM = 'packages/agent/src/components/agentCommon/composables/createAgentStreamComposable.mjs'

// 工作区在 autocrlf=true 下可能是 CRLF：源码断言统一按 LF 匹配
const src = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8').replace(/\r\n/g, '\n')
const SHELL_SRC = src(SHELL)
const locales = loadLocales()
const MINUTE = 60 * 1000

// 流 composable 内部的完工提醒 / 注册调用会摸 window.electronAPI
globalThis.window = {
  electronAPI: {},
  addEventListener() {},
  removeEventListener() {},
  dispatchEvent() {},
}

// ---------------------------------------------------------------------------
// 壳函数抠取（与 cli-agent-runtime-selectors 同一约定：顶层函数以行首 "}" 结束）
// ---------------------------------------------------------------------------
function extractFunction(source, name) {
  const asyncStart = source.indexOf(`async function ${name}(`)
  const start = asyncStart >= 0 ? asyncStart : source.indexOf(`function ${name}(`)
  const end = source.indexOf('\n}', start)
  assert.ok(start >= 0 && end > start, `${name} must exist`)
  return source.slice(start, end + 2)
}

function shellFunctions(names, injected = {}) {
  const body = names.map(name => extractFunction(SHELL_SRC, name)).join('\n')
  // eslint-disable-next-line no-new-func
  return new Function(...Object.keys(injected), `${body}\nreturn { ${names.join(', ')} }`)(...Object.values(injected))
}

function chat(id, updatedAt, extra = {}) {
  return {
    id: `chat-${id}`,
    sessionId: `session-${id}`,
    name: id,
    createdAt: updatedAt,
    updatedAt,
    messages: [],
    fileSize: 0,
    ...extra,
  }
}

// ---------------------------------------------------------------------------
// 1. CliAgentPanelShell：离散边界
// ---------------------------------------------------------------------------

test('shell: pushTabMessage only appends the message and bumps scroll — streaming/background tools never touch updatedAt or reorder', () => {
  const tab = chat('streaming', 1)
  const newer = chat('other', 5)
  // 故意给一个未按时间排好的列表：只要途中调了 touch/sort，updatedAt 与顺序都会变
  const chats = [newer, tab]
  let scrollBumps = 0
  const { pushTabMessage } = shellFunctions(
    ['touchChatUpdatedAt', 'getChatSortTime', 'sortChatsByRecency', 'pushTabMessage'],
    {
      projects: { value: [{ id: 'proj-1', chats }] },
      bumpScrollCount: () => { scrollBumps += 1 },
    },
  )

  for (let i = 0; i < 200; i += 1) {
    pushTabMessage(tab, { id: i + 1, role: i % 3 === 0 ? 'tool' : i % 3 === 1 ? 'thinking' : 'assistant', text: 'x' })
  }

  assert.equal(tab.messages.length, 200)
  assert.equal(scrollBumps, 200)
  assert.equal(tab.updatedAt, 1, 'updatedAt must not be refreshed mid-stream')
  assert.deepEqual(chats.map(c => c.id), ['chat-other', 'chat-streaming'], 'list order must not change mid-stream')
  assert.doesNotMatch(extractFunction(SHELL_SRC, 'pushTabMessage'), /touchChatUpdatedAt|sortChatsByRecency/)
  pushTabMessage(null, { id: 999 })
})

test('shell: createNewChat initialises createdAt and updatedAt from the same instant and sorts the draft to the very top', () => {
  const started = Date.now()
  const { createNewChat, getChatSortTime, sortChatsByRecency } = shellFunctions(
    ['createNewChat', 'getChatSortTime', 'sortChatsByRecency'],
    {
      nextChatId: () => 'chat-9',
      t: key => key,
      profile: { sessionPrefix: 'codex-session-', defaultRunMode: 'read-only', effort: {} },
      activeProject: { value: { cwd: 'D:/repo' } },
      defaultModel: { value: '' },
      providerDefaults: { value: {} },
      history: { pageSize: 50 },
    },
  )

  const draft = createNewChat()
  assert.equal(typeof draft.updatedAt, 'number')
  assert.equal(draft.createdAt, draft.updatedAt, 'same clock reading for both timestamps')
  assert.ok(draft.updatedAt >= started)
  assert.equal(draft.sessionId, `codex-session-chat-9-${draft.updatedAt}`)
  assert.equal(getChatSortTime(draft), draft.updatedAt)

  const justBefore = chat('just-before', draft.updatedAt - 1)
  const older = chat('older', draft.updatedAt - MINUTE)
  assert.deepEqual(sortChatsByRecency([older, draft, justBefore]).map(c => c.id), ['chat-9', 'chat-just-before', 'chat-older'])
})

test('shell: the send boundary keeps touch + sort, and no other call site touches updatedAt', () => {
  const sendMessage = extractFunction(SHELL_SRC, 'sendMessage')
  assert.match(
    sendMessage,
    /touchChatUpdatedAt\(tab\)\n\s*if \(ownerProject\?\.chats\) sortChatsByRecency\(ownerProject\.chats\)/,
  )
  // 定义 + sendMessage + onOrchestrateEnsureSession（唤醒已有会话）——再多一处就意味着多了一个途中刷新点
  const callSites = SHELL_SRC.match(/touchChatUpdatedAt\(/g) || []
  assert.equal(callSites.length, 3, `unexpected touchChatUpdatedAt call sites: ${callSites.length}`)
})

function sliceEnsureSession() {
  const start = SHELL_SRC.indexOf('async function onOrchestrateEnsureSession(data) {')
  const end = SHELL_SRC.indexOf('\n// 运行态对账', start)
  assert.ok(start >= 0 && end > start)
  return SHELL_SRC.slice(start, end)
}

function ensureHarness({ withRecencyHelpers = true, chats = [], onBuild } = {}) {
  const saved = []
  const summaries = []
  const project = { id: 'proj-1', cwd: 'D:/work/demo', chats }
  const injected = {
    ensureCliAgentProjectForOrchestration: () => ({ project, created: false }),
    findProjectByCwd: () => project,
    createOrchestratedProject: () => project,
    saveHistory: options => saved.push(options),
    ensureSessionMessagesLoaded: () => Promise.resolve(),
    reconcileActiveRuns: () => Promise.resolve(),
    buildChatFromSessionSummary: (summary) => {
      summaries.push(summary)
      // 与真实 buildChatFromSessionSummary 一致：summary.updatedAt 原样落到 chat 上
      return chat(summary.chatKey, summary.updatedAt ?? null, { name: summary.title || 'New Chat' })
    },
    switchChat: () => {},
    debugLog: () => {},
    scheduleOrchActivityProbe: () => {},
  }
  if (withRecencyHelpers) {
    // withRecencyHelpers=false 复刻 orchestrator-model-control 那份不带这两个壳内辅助函数的注入清单
    Object.assign(injected, shellFunctions(['touchChatUpdatedAt', 'getChatSortTime', 'sortChatsByRecency']))
  }
  // eslint-disable-next-line no-new-func
  const ensure = new Function(...Object.keys(injected), `${sliceEnsureSession()}\nreturn onOrchestrateEnsureSession;`)(...Object.values(injected))
  return { ensure, project, saved, summaries }
}

test('shell: onOrchestrateEnsureSession refreshing an existing session is an activity boundary — updatedAt refreshed, moved to top, persisted', async () => {
  const started = Date.now()
  const idleA = chat('idle-a', started - 2 * MINUTE)
  const idleB = chat('idle-b', started - 3 * MINUTE)
  const target = chat('target', started - 15 * MINUTE, { metrics: { inputTokens: 7, costUsd: 0.01 } })
  const { ensure, project, saved } = ensureHarness({ chats: [idleA, idleB, target] })

  await ensure({ cwd: 'D:/work/demo', chatKey: 'session-target', cliSessionId: 'cli-target' })

  assert.ok(target.updatedAt >= started, 'waking a session must stamp updatedAt with now')
  assert.deepEqual(project.chats.map(c => c.id), ['chat-target', 'chat-idle-a', 'chat-idle-b'])
  assert.equal(saved.length, 1)
  assert.equal(saved[0].immediate, true)
  assert.deepEqual(target.metrics, { inputTokens: 7, costUsd: 0.01 }, 'recency never touches metrics')

  // 再次唤醒且没有新字段可同步：时间戳照样前移（此前 touched 保持 false，位置不动）
  const firstStamp = target.updatedAt
  const clock = Date.now
  Date.now = () => firstStamp + 5000
  try {
    await ensure({ cwd: 'D:/work/demo', chatKey: 'session-target', cliSessionId: 'cli-target' })
  } finally {
    Date.now = clock
  }
  assert.equal(target.updatedAt, firstStamp + 5000)
  assert.equal(saved.length, 2)
})

test('shell: onOrchestrateEnsureSession materialising a new session passes a real timestamp and keeps index order consistent with recency', async () => {
  const started = Date.now()
  const idleA = chat('idle-a', started - 2 * MINUTE)
  const idleB = chat('idle-b', started - 5 * MINUTE)
  // 故意让现有列表不是按时间排好的
  const { ensure, project, summaries } = ensureHarness({ chats: [idleB, idleA] })

  await ensure({ cwd: 'D:/work/demo', chatKey: 'session-new', title: 'PackagerBot' })

  assert.equal(summaries.length, 1)
  assert.equal(typeof summaries[0].updatedAt, 'number', 'updatedAt must be Date.now(), not null')
  assert.ok(summaries[0].updatedAt >= started)
  const created = project.chats.find(c => c.sessionId === 'session-new')
  assert.ok(created)
  assert.deepEqual(project.chats.map(c => c.id), ['chat-session-new', 'chat-idle-a', 'chat-idle-b'])
})

test('shell: onOrchestrateEnsureSession still runs when extracted without the two shell-internal recency helpers', async () => {
  // orchestrator-model-control 把这个函数单独抠出执行，注入清单里没有 touchChatUpdatedAt / sortChatsByRecency
  const { ensure, project } = ensureHarness({ withRecencyHelpers: false, chats: [chat('idle', 10)] })

  await ensure({ cwd: 'D:/work/demo', chatKey: 'session-idle', model: 'm-1' })
  await ensure({ cwd: 'D:/work/demo', chatKey: 'session-fresh', title: 'Bot' })

  assert.deepEqual(project.chats.map(c => c.id), ['chat-session-fresh', 'chat-idle'])
  assert.equal(project.chats[0].model, undefined)
  assert.equal(project.chats[1].model, 'm-1')
})

// ---------------------------------------------------------------------------
// 2. 流 composable：onAgentDone 收尾边界
// ---------------------------------------------------------------------------

test('generic stream kernel: onAgentDone stamps updatedAt before re-sorting so a long-running session tops the list once it finishes', () => {
  const started = Date.now()
  const tab = chat('long-run', started - 15 * MINUTE, { thinking: true })
  tab.messages.push({ id: 1, role: 'user', text: 'go' }, { id: 2, role: 'assistant', text: 'working' })
  const unrelated = chat('unrelated', started - 5 * MINUTE)
  const chats = [unrelated, tab]
  const donePayloads = []
  let msgId = 10
  const stream = createAgentStreamComposable({
    tabs: { value: [tab] },
    projects: { value: [{ id: 'proj-1', chats }] },
    getActiveProjectId: () => 'proj-1',
    isPanelActive: { value: true },
    scrollBottom() {},
    saveHistory() {},
    nextMsgId: () => ++msgId,
    isWriteTool: () => false,
    isEditTool: () => false,
    isBashTool: () => false,
    isReadTool: () => false,
    inferToolFailureFromText: () => false,
    createToolMessage: value => ({ role: 'tool', ...value }),
    trimMessages() {},
    // markDone 故意不碰 updatedAt：验证刷新来自 onAgentDone 自己，而不是 runtime 的副作用
    runtime: {
      markStreamActivity() {},
      markTerminalSeen() {},
      markAbortRequested() {},
      markTerminalErrorSeen() {},
      markDone(_tab, payload) { donePayloads.push(payload) },
    },
    itemHandlers: {},
    getActivityLabel: () => 'Tool',
    saveDelay: 60000,
  })

  assert.deepEqual(chats.map(c => c.id), ['chat-unrelated', 'chat-long-run'], 'still running: order untouched')
  stream.onAgentDone({ sessionId: 'session-long-run', cliSessionId: 'cli-1', filePath: 'D:/t.jsonl', reason: 'completed' })
  stream.dispose()

  assert.equal(tab.updatedAt >= started, true, 'completion stamps updatedAt with now')
  assert.deepEqual(chats.map(c => c.id), ['chat-long-run', 'chat-unrelated'], 'exactly one re-order, at the completion boundary')
  assert.equal(donePayloads.length, 1)
  assert.equal(donePayloads[0].reason, 'completed')
})

test('generic stream kernel: init_error with no messages is not activity — no explicit stamp, still no throw', () => {
  const tab = chat('never-started', 42)
  const stream = createAgentStreamComposable({
    tabs: { value: [tab] },
    projects: { value: [{ id: 'proj-1', chats: [tab] }] },
    scrollBottom() {},
    saveHistory() {},
    nextMsgId: () => 1,
    isWriteTool: () => false,
    isEditTool: () => false,
    isBashTool: () => false,
    isReadTool: () => false,
    inferToolFailureFromText: () => false,
    createToolMessage: value => ({ role: 'tool', ...value }),
    runtime: { markStreamActivity() {}, markTerminalSeen() {}, markAbortRequested() {}, markTerminalErrorSeen() {}, markDone() {} },
    itemHandlers: {},
    getActivityLabel: () => 'Tool',
  })

  stream.onAgentDone({ sessionId: 'session-never-started', reason: 'init_error' })
  stream.dispose()

  assert.equal(tab.updatedAt, 42)
})

function claudeStreamHarness(tab, chats) {
  let msgId = 0
  const nextMsgId = () => `msg-${++msgId}`
  return useClaudeAgentStream({
    tabs: ref([tab]),
    projects: ref([{ id: 'proj-1', chats }]),
    getActiveProjectId: () => 'proj-1',
    isPanelActive: ref(true),
    scrollBottom() {},
    saveHistory() {},
    nextMsgId,
    isWriteTool: () => false,
    isEditTool: () => false,
    isBashTool: () => false,
    isReadTool: () => false,
    inferToolFailureFromText: () => false,
    createToolMessage: opts => ({ id: nextMsgId(), role: 'tool', ...opts }),
    onCompactBoundary: () => {},
    onNewMessage: () => {},
    trimMessages: () => {},
  })
}

test('claude stream: a 15-minute session jumps to the top exactly at onAgentDone', () => {
  const started = Date.now()
  const tab = chat('long-run', started - 15 * MINUTE, { thinking: true })
  tab.messages.push({ id: 'm1', role: 'user', text: 'go' }, { id: 'm2', role: 'assistant', text: 'working' })
  const unrelated = chat('unrelated', started - 5 * MINUTE)
  const chats = [unrelated, tab]
  const stream = claudeStreamHarness(tab, chats)

  stream.onAgentDone({ sessionId: 'session-long-run', reason: 'completed' })

  assert.equal(tab.updatedAt >= started, true)
  assert.deepEqual(chats.map(c => c.id), ['chat-long-run', 'chat-unrelated'])
  assert.equal(tab.thinking, false)
})

test('both stream kernels stamp updatedAt right before the in-place sort inside onAgentDone', () => {
  for (const file of [CLAUDE_STREAM, GENERIC_STREAM]) {
    const source = src(file)
    const start = source.indexOf('function onAgentDone(')
    const end = source.indexOf('\n  }', start)
    assert.ok(start >= 0 && end > start, file)
    const body = source.slice(start, end)
    const stamp = body.indexOf('tab.updatedAt = Date.now()')
    const sort = body.indexOf('sortChatsByRecencyInPlace(ownerProject.chats)')
    assert.ok(stamp >= 0, `${file}: explicit stamp missing`)
    assert.ok(sort > stamp, `${file}: stamp must precede the sort`)
    assert.match(body, /reason !== 'init_error'/)
    assert.match(body, /tab\.messages\.length > 0/)
  }
})

// ---------------------------------------------------------------------------
// 3. HistorySidebar：编译 / 草稿 / 悬停防跳
// ---------------------------------------------------------------------------

const sidebar = loadSfc(HISTORY, 'sidebar-recency-and-file-assoc', {
  'vue-i18n': { useI18n: () => ({ t: translateWith(locales, 'zh'), locale: ref('zh-CN') }) },
  '../utils/visibleUserMessages.mjs': visibleUserMessages,
  '../../../composables/useKeyboardShortcuts.js': {
    useKeyboardShortcuts: () => ({ register: () => () => {} }),
  },
})

test('HistorySidebar compiles, adds no import and no keyframes, and still labels an unsent new chat as a draft at the very top', async () => {
  checkTemplate(HISTORY, 'sidebar-recency-and-file-assoc-template')
  checkStyle(sidebar.descriptor, sidebar.filename, 'sidebar-recency-and-file-assoc')
  const style = sidebar.descriptor.styles.map(block => block.content).join('\n')
  assert.equal((style.match(/@keyframes/g) || []).length, 3, 'only the three pre-existing animations remain')

  const imports = [...sidebar.descriptor.scriptSetup.content.matchAll(/^import .* from '([^']+)'/gm)].map(m => m[1])
  assert.deepEqual(imports, [
    '../utils/visibleUserMessages.mjs',
    'vue',
    'vue-i18n',
    '../../../composables/useKeyboardShortcuts.js',
  ], 'no new module import in HistorySidebar')
  assert.equal(sidebar.descriptor.scriptSetup.content.includes('@keyframes'), false)

  // 真实 createNewChat 的产物：带 updatedAt（= createdAt），但没有任何已发送的用户消息
  const { createNewChat } = shellFunctions(['createNewChat'], {
    nextChatId: () => 'chat-draft',
    t: key => key,
    profile: { sessionPrefix: 'codex-session-', defaultRunMode: 'read-only', effort: {} },
    activeProject: { value: { cwd: 'D:/repo' } },
    defaultModel: { value: '' },
    providerDefaults: { value: {} },
    history: { pageSize: 50 },
  })
  const draft = createNewChat()
  const now = Date.now()
  const html = await renderComponent(sidebar.component, {
    sessions: [chat('sent-earlier', now - MINUTE, { messages: [{ id: 1, role: 'user', content: 'hi' }] }), draft],
    sidebarOpen: true,
    hierarchyModel: hierarchy,
  }, { locales })

  const draftAt = html.indexOf(`data-kb-sid="chat-draft"`)
  const sentAt = html.indexOf(`data-kb-sid="chat-sent-earlier"`)
  assert.ok(draftAt >= 0 && sentAt > draftAt, 'unsent draft renders first')
  const draftRow = html.slice(draftAt, html.indexOf('data-kb-sid="chat-sent-earlier"'))
  assert.match(draftRow, /sidebar-item-meta"[^>]*>\s*草稿/, 'unsent new chat still shows the draft label')
  const sentRow = html.slice(sentAt)
  assert.doesNotMatch(sentRow.slice(0, sentRow.indexOf('sidebar-item-actions')), /草稿/)
})

// ---- 悬停防跳：零依赖自定义 Vue 渲染器真实挂载（setup / watch / 事件全部走真实逻辑） ----

function createNode(tag) {
  return {
    __v_skip: true,
    nodeType: 1,
    tag,
    props: {},
    listeners: {},
    style: { display: '' },
    value: '',
    children: [],
    parentNode: null,
    addEventListener(type, fn) {
      if (!this.listeners[type]) this.listeners[type] = new Set()
      this.listeners[type].add(fn)
    },
    removeEventListener(type, fn) {
      this.listeners[type]?.delete(fn)
    },
    contains(target) {
      for (let cur = target; cur; cur = cur.parentNode) if (cur === this) return true
      return false
    },
    getBoundingClientRect() {
      return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 }
    },
    closest() { return null },
  }
}

function createTestRenderer(body) {
  return createRenderer({
    createElement: tag => createNode(tag),
    createText: text => ({ nodeType: 3, text: String(text ?? ''), parentNode: null }),
    createComment: text => ({ nodeType: 8, text: String(text ?? ''), parentNode: null }),
    setText(node, text) { node.text = String(text ?? '') },
    setElementText(el, text) {
      el.children = text ? [{ nodeType: 3, text: String(text), parentNode: el }] : []
    },
    insert(child, parent, anchor = null) {
      if (!child || !parent) return
      if (child.parentNode) {
        const oldIdx = child.parentNode.children.indexOf(child)
        if (oldIdx >= 0) child.parentNode.children.splice(oldIdx, 1)
      }
      child.parentNode = parent
      if (anchor) {
        const idx = parent.children.indexOf(anchor)
        if (idx >= 0) {
          parent.children.splice(idx, 0, child)
          return
        }
      }
      parent.children.push(child)
    },
    remove(child) {
      if (!child || !child.parentNode) return
      const idx = child.parentNode.children.indexOf(child)
      if (idx >= 0) child.parentNode.children.splice(idx, 1)
      child.parentNode = null
    },
    parentNode: node => node?.parentNode || null,
    nextSibling(node) {
      const parent = node?.parentNode
      if (!parent) return null
      const idx = parent.children.indexOf(node)
      return idx >= 0 && idx + 1 < parent.children.length ? parent.children[idx + 1] : null
    },
    querySelector: selector => (selector === 'body' ? body : null),
    setScopeId(el, id) { el.props[id] = '' },
    insertStaticContent(content, parent, anchor) {
      const staticEl = createNode('static')
      const text = String(content || '').replace(/<[^>]+>/g, ' ').trim()
      if (text) staticEl.children.push({ nodeType: 3, text, parentNode: staticEl })
      staticEl.parentNode = parent
      if (parent) {
        const idx = anchor ? parent.children.indexOf(anchor) : -1
        if (idx >= 0) parent.children.splice(idx, 0, staticEl)
        else parent.children.push(staticEl)
      }
      return [staticEl, staticEl]
    },
    patchProp(el, key, _prev, next) {
      if (key.startsWith('on') && key.length > 2) {
        // 事件监听器统一按小写事件名存放，dispatch(node, 'pointerenter') 直接按名取
        el.props[key.toLowerCase()] = next
      } else if (key === 'value') {
        el.value = next == null ? '' : String(next)
      } else if (key === 'class') {
        el.props.class = normalizeClass(next)
      } else {
        el.props[key] = next
      }
    },
  })
}

function findAll(node, predicate, out = []) {
  if (!node || node.nodeType !== 1) return out
  if (predicate(node)) out.push(node)
  for (const child of node.children || []) findAll(child, predicate, out)
  return out
}

const hasClass = (node, cls) => String(node?.props?.class || '').split(/\s+/).includes(cls)
const textOf = node => (node?.children || [])
  .map(child => (child.nodeType === 3 ? child.text : child.nodeType === 1 ? textOf(child) : ''))
  .join('')

function dispatch(node, type, event = {}) {
  const payload = {
    type,
    target: node,
    currentTarget: node,
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true },
    stopPropagation() {},
    ...event,
  }
  for (const fn of node.listeners?.[type] || []) fn(payload)
  const handlers = node.props?.[`on${type}`]
  for (const fn of Array.isArray(handlers) ? handlers : handlers ? [handlers] : []) fn(payload)
  return payload
}

async function withSidebar(sessions, fn) {
  const prevDocument = globalThis.document
  const body = createNode('body')
  globalThis.document = { activeElement: null, body, addEventListener() {}, removeEventListener() {} }
  const root = createNode('root')
  const renderer = createTestRenderer(body)
  const events = []
  const state = reactive({ activeId: null, hierarchy: hierarchy.normalizeSessionHierarchy(), sidebarOpen: true })
  const Root = {
    setup: () => () => h(sidebar.component, {
      sessions,
      sidebarOpen: state.sidebarOpen,
      hierarchyModel: hierarchy,
      activeId: state.activeId,
      sessionHierarchy: state.hierarchy,
      onSwitchTab: id => events.push(['switch', id]),
      onRefresh: () => events.push(['refresh']),
      'onUpdate:sessionHierarchy': (next) => { state.hierarchy = next },
    }),
  }
  const app = renderer.createApp(Root)
  app.config.globalProperties.$t = translateWith(locales, 'zh')

  const ui = {
    events,
    state,
    render: (overrides = {}) => { Object.assign(state, overrides) },
    rows: () => findAll(root, node => hasClass(node, 'sidebar-item')).map(node => node.props['data-kb-sid']),
    list: () => findAll(root, node => hasClass(node, 'sidebar-list'))[0],
    row: id => findAll(root, node => node.props['data-kb-sid'] === id)[0],
    searchInput: () => findAll(root, node => hasClass(node, 'search-input'))[0],
    refreshButton: () => findAll(root, node => hasClass(node, 'sidebar-refresh-btn'))[0],
  }
  try {
    app.mount(root)
    await nextTick()
    await fn(ui)
  } finally {
    app.unmount()
    if (prevDocument === undefined) delete globalThis.document
    else globalThis.document = prevDocument
  }
}

const enter = async (ui) => { dispatch(ui.list(), 'pointerenter'); await nextTick() }
const leave = async (ui) => { dispatch(ui.list(), 'pointerleave'); await nextTick() }

test('HistorySidebar hover guard freezes row order only — titles, running dot, time and active highlight stay live', async () => {
  const now = Date.now()
  const sessions = reactive([
    chat('A', now - MINUTE, { name: 'task-A' }),
    // B 发过消息：副标题显示更新时间（未发消息的会话无论时间戳如何都显示草稿）
    chat('B', now - 2 * MINUTE, { name: 'task-B', messages: [{ id: 1, role: 'user', content: 'hi' }] }),
    chat('C', now - 3 * MINUTE, { name: 'task-C' }),
  ])

  await withSidebar(sessions, async (ui) => {
    assert.deepEqual(ui.rows(), ['chat-A', 'chat-B', 'chat-C'])
    assert.match(textOf(findAll(ui.row('chat-B'), node => hasClass(node, 'sidebar-item-meta'))[0]), /^\d\d:\d\d$/)
    await enter(ui)

    // 悬停期间后台会话 C 完工置顶 + 改名；A 开始运行；用户把 C 切为当前会话；
    // B 的更新时间被扫描刷新成另一个时刻（当天 00:07）——时间文字必须跟着变
    sessions[2].updatedAt = now + MINUTE
    sessions[2].name = 'C-done'
    sessions[0].thinking = true
    const earlierToday = new Date()
    earlierToday.setHours(0, 7, 0, 0)
    sessions[1].updatedAt = earlierToday.getTime()
    ui.state.activeId = 'chat-C'
    ui.render()
    await nextTick()

    assert.deepEqual(ui.rows(), ['chat-A', 'chat-B', 'chat-C'], 'row positions must not move under the pointer')
    assert.match(textOf(findAll(ui.row('chat-C'), node => hasClass(node, 'sidebar-item-title'))[0]), /C-done/, 'title is live')
    assert.equal(findAll(ui.row('chat-A'), node => hasClass(node, 'thinking-dot')).length, 1, 'running dot is live')
    assert.equal(textOf(findAll(ui.row('chat-B'), node => hasClass(node, 'sidebar-item-meta'))[0]), '00:07', 'time text is live')
    assert.equal(hasClass(ui.row('chat-C'), 'active'), true, 'active highlight is live')

    // 鼠标移开：立刻回到最新真实排序
    await leave(ui)
    assert.deepEqual(ui.rows(), ['chat-C', 'chat-A', 'chat-B'])
  })
})

test('HistorySidebar hover guard releases on session add/remove, on search, and on the refresh button', async () => {
  const now = Date.now()
  const sessions = reactive([
    chat('A', now - MINUTE, { name: 'task-A' }),
    chat('B', now - 2 * MINUTE, { name: 'task-B' }),
    chat('C', now - 3 * MINUTE, { name: 'task-C' }),
  ])
  const finishC = async () => { sessions[2].updatedAt = Date.now() + MINUTE; await nextTick() }

  await withSidebar(sessions, async (ui) => {
    // 1) 会话总数增加
    await enter(ui)
    await finishC()
    assert.deepEqual(ui.rows(), ['chat-A', 'chat-B', 'chat-C'], 'sanity: frozen while hovering')
    sessions.push(chat('D', Date.now() + 2 * MINUTE, { name: 'task-D' }))
    await nextTick()
    assert.deepEqual(ui.rows(), ['chat-D', 'chat-C', 'chat-A', 'chat-B'], 'adding a session releases to the real order')

    // 新结构下继续冻结：再有一次后台完工不动行位
    sessions[3].name = 'D-done'
    sessions[1].updatedAt = Date.now() + 3 * MINUTE
    await nextTick()
    assert.deepEqual(ui.rows(), ['chat-D', 'chat-C', 'chat-A', 'chat-B'], 're-frozen on the new structure')
    assert.match(textOf(ui.row('chat-D')), /D-done/)

    // 2) 会话总数减少
    sessions.splice(3, 1)
    await nextTick()
    assert.deepEqual(ui.rows(), ['chat-B', 'chat-C', 'chat-A'], 'deleting a session releases to the real order')

    // 3) 搜索词变化（悬停期间先制造一次后台完工）
    sessions[2].updatedAt = Date.now() + 4 * MINUTE
    await nextTick()
    assert.deepEqual(ui.rows(), ['chat-B', 'chat-C', 'chat-A'], 'still frozen before the search changes')
    const input = ui.searchInput()
    input.value = 'task'
    dispatch(input, 'input', { target: input })
    await nextTick()
    assert.deepEqual(ui.rows(), ['chat-C', 'chat-B', 'chat-A'], 'typing a search releases to the real order')

    // 4) 顶栏刷新
    sessions[1].updatedAt = Date.now() + 5 * MINUTE
    await nextTick()
    assert.deepEqual(ui.rows(), ['chat-C', 'chat-B', 'chat-A'], 'still frozen before refresh')
    dispatch(ui.refreshButton(), 'click')
    await nextTick()
    assert.deepEqual(ui.events.filter(e => e[0] === 'refresh').length, 1, 'refresh event still emitted')
    assert.deepEqual(ui.rows(), ['chat-B', 'chat-C', 'chat-A'], 'refresh click releases to the real order')
  })
})

test('HistorySidebar hover guard re-syncs on hierarchy reassignment and on collapse/expand toggled from inside the list', async () => {
  const now = Date.now()
  const sessions = reactive([
    chat('P', now - MINUTE, { name: 'task-P' }),
    chat('K', now - 2 * MINUTE, { name: 'task-K' }),
    chat('Q', now - 3 * MINUTE, { name: 'task-Q' }),
  ])

  await withSidebar(sessions, async (ui) => {
    await enter(ui)
    assert.deepEqual(ui.rows(), ['chat-P', 'chat-K', 'chat-Q'])

    // 归属变化（如后台编排自动把 K 归到 P 下）：结构变了 → 立即同步到最新结构
    const reassigned = hierarchy.setSessionParent(ui.state.hierarchy, sessions[1], sessions[0], sessions)
    ui.state.hierarchy = reassigned
    await nextTick()
    assert.deepEqual(ui.rows(), ['chat-P', 'chat-K', 'chat-Q'])
    assert.equal(hasClass(ui.row('chat-K'), 'is-child-session'), true)
    assert.equal(ui.row('chat-K').props['data-parent-id'], 'chat-P')

    // 冻结期间后台会话 Q 完工：不动行位
    sessions[2].updatedAt = Date.now() + MINUTE
    await nextTick()
    assert.deepEqual(ui.rows(), ['chat-P', 'chat-K', 'chat-Q'])

    // 点击 P 行上的折叠按钮：手仍在列表内。结构变化 → 立即同步到最新真实结构：
    // 子会话 K 隐藏，Q（刚完工，比 P 新）按真实顺序排到前面
    const toggle = findAll(ui.row('chat-P'), node => node.props['data-testid'] === 'sidebar-children-toggle')[0]
    assert.ok(toggle)
    dispatch(toggle, 'click')
    await nextTick()
    assert.deepEqual(ui.rows(), ['chat-Q', 'chat-P'], 'collapse takes effect immediately even while hovering')
    assert.equal(toggle.props['aria-expanded'], 'false')

    // 折叠后的新结构继续受保护：子会话 K（折叠中）完工让整组最新，行位仍不动
    sessions[1].updatedAt = Date.now() + 2 * MINUTE
    await nextTick()
    assert.deepEqual(ui.rows(), ['chat-Q', 'chat-P'])

    // 展开回去：子行出现，并按最新真实排序（P 组整组最新）
    dispatch(toggle, 'click')
    await nextTick()
    assert.deepEqual(ui.rows(), ['chat-P', 'chat-K', 'chat-Q'])
    assert.equal(toggle.props['aria-expanded'], 'true')
  })
})

test('HistorySidebar hover guard is not fooled by an identity-equivalent sessionHierarchy replacement', async () => {
  const now = Date.now()
  const sessions = reactive([
    chat('A', now - MINUTE, { name: 'task-A' }),
    chat('B', now - 2 * MINUTE, { name: 'task-B' }),
    chat('C', now - 3 * MINUTE, { name: 'task-C' }),
  ])

  await withSidebar(sessions, async (ui) => {
    await enter(ui)
    // 后台会话 C 完工：面板壳的 activeSessionHierarchy 会因身份字段变化重新求值，
    // 产出内容等价的新对象（同时 C 绑定了 cliSessionId）
    sessions[2].updatedAt = Date.now() + MINUTE
    sessions[2].cliSessionId = 'cli-C'
    ui.state.hierarchy = hierarchy.normalizeSessionHierarchy(ui.state.hierarchy)
    ui.render()
    await nextTick()

    assert.deepEqual(ui.rows(), ['chat-A', 'chat-B', 'chat-C'], 'a same-content hierarchy object must not release the freeze')
    await leave(ui)
    assert.deepEqual(ui.rows(), ['chat-C', 'chat-A', 'chat-B'])
  })
})

test('HistorySidebar hover guard is cleared when the sidebar collapses so reopening never shows a stale order', async () => {
  const now = Date.now()
  const sessions = reactive([
    chat('A', now - MINUTE, { name: 'task-A' }),
    chat('B', now - 2 * MINUTE, { name: 'task-B' }),
    chat('C', now - 3 * MINUTE, { name: 'task-C' }),
  ])

  await withSidebar(sessions, async (ui) => {
    await enter(ui)
    sessions[2].updatedAt = Date.now() + MINUTE
    await nextTick()
    assert.deepEqual(ui.rows(), ['chat-A', 'chat-B', 'chat-C'])

    ui.render({ sidebarOpen: false })
    await nextTick()
    assert.equal(ui.list(), undefined, 'list unmounted with the collapsed sidebar')

    sessions[1].updatedAt = Date.now() + 2 * MINUTE
    ui.render({ sidebarOpen: true })
    await nextTick()
    assert.deepEqual(ui.rows(), ['chat-B', 'chat-C', 'chat-A'], 'reopened sidebar shows the real order')
  })
})

// ---------------------------------------------------------------------------
// 4. Windows 文件关联 ProgId
// ---------------------------------------------------------------------------

test('builder.prod.json and builder.beta.json register md / markdown / mdx under an ASCII dotted ProgId', () => {
  for (const file of ['build/builder.prod.json', 'build/builder.beta.json']) {
    const config = JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'))
    const associations = config.win.fileAssociations
    assert.ok(Array.isArray(associations), `${file} needs win.fileAssociations`)
    assert.deepEqual(associations.map(item => item.ext), ['md', 'markdown', 'mdx'])
    for (const item of associations) {
      assert.match(item.name, /^[A-Za-z][A-Za-z0-9.]*$/, `${file}: ProgId "${item.name}" must be ASCII without spaces`)
      assert.equal(item.name, 'MindCraft.Markdown')
      assert.equal(item.description, 'Markdown 文件')
      assert.equal(item.role, 'Editor')
    }
  }
})

// ---------------------------------------------------------------------------
// 5. 语言包
// ---------------------------------------------------------------------------

test('home.openLocalFolder copy matches the MD / CODE / PNG·SVG / PDF badges and zh/en keys stay symmetric', () => {
  assert.equal(locales.zh.home.openLocalFolder, '打开本地文件，集中预览与编辑 Markdown、代码、图片及 PDF')
  assert.equal(locales.en.home.openLocalFolder, 'Open local files to preview and edit Markdown, code, images, and PDFs')

  function collectKeys(value, prefix = '', result = []) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return result
    for (const [key, child] of Object.entries(value)) {
      const path = prefix ? `${prefix}.${key}` : key
      if (child && typeof child === 'object' && !Array.isArray(child)) collectKeys(child, path, result)
      else result.push(path)
    }
    return result.sort()
  }
  assert.deepEqual(collectKeys(locales.zh), collectKeys(locales.en))
})
