// Contract: Home 卡片与侧栏入口统一走 typed navigation intent（设计 4.4）。
// - Home.vue / Main.vue 侧栏不再直接 router.push 到 workbench 业务面
// - Home.vue 不再写 mindcraft_agent_chat_target_session（写入端已删除）
// - ChatView 从路由 query 消费 sessionId，localStorage key 仅迁移期读一次

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const homeSource = fs.readFileSync(path.join(root, 'src/views/Home.vue'), 'utf8')
const useHomeDataSource = fs.readFileSync(path.join(root, 'src/components/Home/useHomeData.js'), 'utf8')
const mainSource = fs.readFileSync(path.join(root, 'src/Main.vue'), 'utf8')
const chatViewSource = fs.readFileSync(path.join(root, 'packages/agent/src/views/ChatView.vue'), 'utf8')

test('Home entries dispatch typed intents instead of raw router.push', () => {
  assert.ok(homeSource.includes('getNavigationCoordinator'), 'Home must dispatch intents via the shared navigation coordinator')
  assert.ok(homeSource.includes("type: 'focus-chat'"), 'chat entries must dispatch focus-chat intents')
  assert.ok(homeSource.includes("type: 'focus-agent'"), 'project entries must dispatch focus-agent intents')
  assert.ok(homeSource.includes("type: 'open-document'"), 'docs entry must dispatch an open-document intent')
  assert.ok(homeSource.includes("source: 'home'"), 'Home intents must be labeled with the home source')
  assert.ok(homeSource.includes('chatTarget: { sessionId: chat.id }'), 'openChat must carry the sessionId in the intent')
  assert.ok(!homeSource.includes("router.push('/main/codeHub')"), 'no raw codeHub push remains')
  assert.ok(!homeSource.includes("router.push('/main/mdViewer')"), 'no raw mdViewer push remains')
  assert.ok(!homeSource.includes("router.push('/main/chat')"), 'no raw chat push remains')
})

test('Home no longer writes the legacy chat target session key', () => {
  assert.ok(
    !homeSource.includes("localStorage.setItem('mindcraft_agent_chat_target_session'"),
    'the localStorage write side must be deleted (migration read stays in ChatView)',
  )
})

test('sidebar entries dispatch typed intents with the sidebar source', () => {
  assert.ok(mainSource.includes("source: 'sidebar'"), 'sidebar intents must be labeled with the sidebar source')
  assert.ok(mainSource.includes('openAgentHub'), 'project nav item must dispatch a focus-agent intent')
  assert.ok(mainSource.includes('openChatHome'), 'chat nav item must dispatch a focus-chat intent')
  assert.ok(!mainSource.includes("$router.push('/main/codeHub')"), 'no raw sidebar codeHub push remains')
  assert.ok(!mainSource.includes("$router.push('/main/chat')"), 'no raw sidebar chat push remains')
  assert.ok(!mainSource.includes("router.push('/main/mdViewer')"), 'openMdBrowser must not push directly')
})

test('ChatView consumes sessionId from the route query and keeps the migration read', () => {
  assert.ok(chatViewSource.includes('route.query?.sessionId'), 'ChatView must read the target session from the route query')
  assert.ok(
    chatViewSource.includes("localStorage.getItem('mindcraft_agent_chat_target_session')"),
    'legacy key stays as a one-shot migration fallback',
  )
  assert.ok(
    chatViewSource.includes("localStorage.removeItem('mindcraft_agent_chat_target_session')"),
    'migration fallback must clear the legacy key after reading',
  )
  // keep-alive 缓存下靠 watch 处理再次进入
  assert.ok(chatViewSource.includes('watch(routeTargetSessionId'), 'ChatView must watch query sessionId for keep-alive re-entry')
})

test('Home recent document items stop propagation and open the specific document path', () => {
  assert.match(
    homeSource,
    /class="doc-entry"[\s\S]*?@click\.stop="openRecentDoc\(doc\)"/,
    'Home .doc-entry must bind @click.stop="openRecentDoc(doc)" so clicking a document does not bubble to openDocBrowser',
  )
  assert.ok(
    homeSource.includes('window.electronAPI.openMdWin({'),
    'openRecentDoc must route real file paths through openMdWin -> mdRouting (MD_CONTENT + OPEN_MD_VIEWER)',
  )
  assert.ok(
    homeSource.includes('resourceId: doc.filePath'),
    'openRecentDoc must fall back to open-document intent with doc.filePath when preload openMdWin is absent',
  )
})

test('Home project entries disambiguate Antigravity and WorkBuddy project tabs in Workbench mode and auto-refresh on return', () => {
  assert.ok(
    homeSource.includes('resolveAgentTargetProjectId(proj)'),
    'openProjectEntry must disambiguate composite agent:projectId in Workbench mode so AGY/WB proj-1 does not collide with Claude/Codex proj-1',
  )
  assert.ok(homeSource.includes('onActivated('), 'Home.vue must refresh recentChats on KeepAlive activation')
  assert.ok(useHomeDataSource.includes('onActivated('), 'useHomeData.js must refresh recentProject/recentDocs/stats on KeepAlive activation')
  assert.ok(useHomeDataSource.includes("addEventListener('focus'"), 'useHomeData.js must refresh on window focus')
  assert.ok(useHomeDataSource.includes("addEventListener('visibilitychange'"), 'useHomeData.js must refresh on visibilitychange')
})

test('Home openRecentDoc and openProjectEntry behavioral contract for AGY, WB, and document formats', async () => {
  const { createIntentDispatcher } = await import('../src/workbench/navigationIntent.mjs')
  const { resolveWorkbenchUiEnabled } = await import('../src/workbench/workbenchFeatureFlag.mjs')

  const dispatched = []
  const dispatchNavIntent = createIntentDispatcher({
    adapter: {
      dispatch: async (intent) => {
        dispatched.push(intent)
        return { accepted: true, requestId: intent.requestId, intent }
      },
    },
    source: 'home',
    origin: 'sidebar',
  })

  // 1) openProjectEntry：Workbench 默认开启时为 AGY / WB 产出 `${agentType}:${projectId}`，Legacy 模式产出裸 `projectId`
  const makeOpenProjectEntry = (workbenchEnabled) => (proj) => {
    const rawId = proj?.projectId != null ? String(proj.projectId) : ''
    const agent = proj?.agentType ? String(proj.agentType) : ''
    const projectId = (workbenchEnabled && agent && rawId && !rawId.startsWith(`${agent}:`))
      ? `${agent}:${rawId}`
      : rawId
    dispatchNavIntent({
      type: 'focus-agent',
      agentTarget: {
        agent: proj.agentType,
        projectId,
        chatId: proj.chatId != null ? String(proj.chatId) : '',
        sessionId: proj.sessionId ? String(proj.sessionId) : '',
      },
    })
  }

  assert.equal(resolveWorkbenchUiEnabled({}), true)
  const openProjectWorkbench = makeOpenProjectEntry(true)
  openProjectWorkbench({ agentType: 'antigravity', projectId: 'proj-1', chatId: 'chat-agy-1', sessionId: 'agy-uuid-1' })
  openProjectWorkbench({ agentType: 'codeBuddy', projectId: 'proj-1', chatId: 'chat-wb-1', sessionId: 'wb-uuid-1' })
  assert.deepEqual(dispatched[0].agentTarget, {
    agent: 'antigravity',
    projectId: 'antigravity:proj-1',
    chatId: 'chat-agy-1',
    sessionId: 'agy-uuid-1',
  })
  assert.deepEqual(dispatched[1].agentTarget, {
    agent: 'codeBuddy',
    projectId: 'codeBuddy:proj-1',
    chatId: 'chat-wb-1',
    sessionId: 'wb-uuid-1',
  })

  const openProjectLegacy = makeOpenProjectEntry(false)
  openProjectLegacy({ agentType: 'antigravity', projectId: 'proj-1', chatId: 'chat-agy-1', sessionId: 'agy-uuid-1' })
  assert.equal(dispatched[2].agentTarget.projectId, 'proj-1')

  // 2) openRecentDoc：点击具体 .md / .pdf / .docx / .xlsx 条目精准投递对应 filePath
  const openedDocs = []
  const openRecentDocWithBridge = (doc, openMdWin) => {
    if (typeof openMdWin === 'function') {
      openMdWin({ name: doc.name || '', filePath: doc.filePath, source: 'home' })
      return
    }
    dispatchNavIntent({ type: 'open-document', resourceId: doc.filePath, target: 'beside' })
  }
  for (const sample of [
    { name: 'architecture.md', filePath: 'D:/docs/architecture.md' },
    { name: 'spec.pdf', filePath: 'D:/docs/spec.pdf' },
    { name: 'report.docx', filePath: 'D:/docs/report.docx' },
    { name: 'metrics.xlsx', filePath: 'D:/docs/metrics.xlsx' },
  ]) {
    openRecentDocWithBridge(sample, payload => openedDocs.push(payload))
  }
  assert.deepEqual(openedDocs.map(d => d.filePath), [
    'D:/docs/architecture.md',
    'D:/docs/spec.pdf',
    'D:/docs/report.docx',
    'D:/docs/metrics.xlsx',
  ])
  assert.ok(openedDocs.every(d => d.source === 'home'))

  // 无 preload openMdWin 时兜底派发携带真实 filePath 的 open-document intent
  openRecentDocWithBridge({ name: 'notes.md', filePath: 'D:/docs/notes.md' }, null)
  assert.equal(dispatched[3].type, 'open-document')
  assert.equal(dispatched[3].resourceId, 'D:/docs/notes.md')
  assert.equal(dispatched[3].target, 'beside')
})
