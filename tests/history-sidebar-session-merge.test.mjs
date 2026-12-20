import test from 'node:test'
import assert from 'node:assert/strict'

import {
  checkStyle,
  loadLocales,
  loadSfc,
  renderComponent,
  textOf,
} from './helpers/sfc-ssr.mjs'

const locales = loadLocales()
const HISTORY = 'packages/agent/src/components/agentCommon/components/HistorySidebar.vue'
const visibleUserMessages = await import('../packages/agent/src/components/agentCommon/utils/visibleUserMessages.mjs')
const sidebar = loadSfc(HISTORY, 'a1-history-sidebar-merge', {
  'vue-i18n': { useI18n: () => ({ t: key => key }) },
  '../utils/visibleUserMessages.mjs': visibleUserMessages,
  '../../../composables/useKeyboardShortcuts.js': {
    useKeyboardShortcuts: () => ({ register: () => () => {} }),
  },
})

test('HistorySidebar compiles and merges one Claude session split across scan and runtime sources into one row', async () => {
  checkStyle(sidebar.descriptor, sidebar.filename, 'a1-history-sidebar-merge')
  const scanned = {
    id: 'chat-orch-mxvkw2caj9fl',
    sessionId: 'session-orch-mxvkw2caj9fl',
    cliSessionId: '5e00ae50-d24d-429a-999b-a22dfed4c4a0',
    filePath: 'C:/Users/demo/.claude/projects/repo/5e00ae50-d24d-429a-999b-a22dfed4c4a0.jsonl',
    name: '修复2-Claude模型校验',
    thinking: false,
    messages: [],
    updatedAt: Date.now(),
    fileSize: 94822,
  }
  const running = {
    id: 'chat-session-orch-mxvkw2caj9fl',
    sessionId: 'session-orch-mxvkw2caj9fl',
    cliSessionId: 'session-orch-mxvkw2caj9fl',
    filePath: '',
    name: '修复2-Claude模型校验',
    thinking: true,
    messages: [],
    updatedAt: null,
    fileSize: null,
  }
  const other = {
    id: 'chat-other',
    sessionId: 'session-other',
    cliSessionId: 'other-cli',
    name: '另一会话',
    thinking: false,
    messages: [],
    updatedAt: Date.now(),
    fileSize: 1200,
  }
  const html = await renderComponent(sidebar.component, {
    sessions: [scanned, running, other],
    activeId: 'chat-session-orch-mxvkw2caj9fl',
    sidebarOpen: true,
  }, { locales })

  // 同一会话只渲染一行（data-kb-sid 取活动/运行态那一项的 id），另一个无关会话保留
  assert.equal((html.match(/data-kb-sid="/g) || []).length, 2)
  assert.equal((html.match(/data-kb-sid="chat-session-orch-mxvkw2caj9fl"/g) || []).length, 1)
  assert.equal(html.includes('data-kb-sid="chat-orch-mxvkw2caj9fl"'), false)
  assert.equal(html.includes('data-kb-sid="chat-other"'), true)
  // 运行态蓝点只出现一次（挂在合并后的行上）
  assert.equal((html.match(/class="thinking-dot"/g) || []).length, 1)
  const text = textOf(html)
  assert.match(text, /修复2-Claude模型校验/)
  assert.match(text, /92\.6 KB/)
  // 无关会话不被误合并
  assert.match(text, /另一会话/)
})

test('HistorySidebar keeps the active/scan representative id and merges scan metadata either order', async () => {
  const scanned = {
    id: 'chat-orch-a',
    sessionId: 'session-orch-a',
    cliSessionId: 'cli-a',
    name: '修复3-Composer与思考强度',
    thinking: false,
    messages: [],
    updatedAt: Date.now(),
    fileSize: 7874529,
  }
  const running = {
    id: 'chat-session-orch-a',
    sessionId: 'session-orch-a',
    cliSessionId: 'session-orch-a',
    name: '修复3-Composer与思考强度',
    thinking: true,
    messages: [],
    updatedAt: null,
    fileSize: null,
  }
  const html = await renderComponent(sidebar.component, {
    sessions: [running, scanned],
    activeId: 'chat-orch-a',
    sidebarOpen: true,
  }, { locales })

  assert.equal((html.match(/data-kb-sid="/g) || []).length, 1)
  assert.equal((html.match(/data-kb-sid="chat-orch-a"/g) || []).length, 1)
  assert.equal((html.match(/class="thinking-dot"/g) || []).length, 1)
  const text = textOf(html)
  assert.match(text, /修复3-Composer与思考强度/)
  assert.match(text, /MB/)
})

test('HistorySidebar merges Codex orchestrated runtime row with provider-prefixed scan row', async () => {
  const scanned = {
    id: 'chat-session-orch-cdx-abc',
    sessionId: 'codex-session-session-orch-cdx-abc',
    cliSessionId: 'thread-cdx',
    filePath: 'C:/Users/demo/.codex/sessions/thread-cdx.jsonl',
    name: 'Codex 编排会话',
    thinking: false,
    messages: [],
    updatedAt: Date.now(),
    fileSize: 4096,
  }
  const running = {
    id: 'chat-session-orch-cdx-abc',
    sessionId: 'session-orch-cdx-abc',
    cliSessionId: 'session-orch-cdx-abc',
    name: 'Codex 编排会话',
    thinking: true,
    messages: [],
  }
  const html = await renderComponent(sidebar.component, {
    sessions: [scanned, running],
    activeId: running.id,
    sidebarOpen: true,
  }, { locales })
  assert.equal((html.match(/data-kb-sid="/g) || []).length, 1)
  assert.equal((html.match(/data-kb-sid="chat-session-orch-cdx-abc"/g) || []).length, 1)
  assert.equal((html.match(/class="thinking-dot"/g) || []).length, 1)
  assert.match(textOf(html), /4\.0 KB/)
})

test('HistorySidebar merges Antigravity orchestrated runtime row with fallback scan row by cliSessionId', async () => {
  const scanned = {
    id: 'chat-antigravity-session-cli-ag',
    sessionId: 'antigravity-session-cli-ag',
    cliSessionId: 'cli-ag',
    filePath: 'C:/Users/demo/.antigravity/cli-ag.jsonl',
    name: 'AGY 编排会话',
    thinking: false,
    messages: [],
    updatedAt: Date.now(),
    fileSize: 2048,
  }
  const running = {
    id: 'chat-session-orch-ag-abc',
    sessionId: 'session-orch-ag-abc',
    cliSessionId: 'cli-ag',
    name: 'AGY 编排会话',
    thinking: true,
    messages: [],
  }
  const html = await renderComponent(sidebar.component, {
    sessions: [scanned, running],
    activeId: running.id,
    sidebarOpen: true,
  }, { locales })
  assert.equal((html.match(/data-kb-sid="/g) || []).length, 1)
  assert.equal((html.match(/data-kb-sid="chat-session-orch-ag-abc"/g) || []).length, 1)
  assert.equal((html.match(/class="thinking-dot"/g) || []).length, 1)
  assert.match(textOf(html), /2\.0 KB/)
})

test('HistorySidebar merges WorkBuddy orchestrated runtime row with bare cliSessionId scan row', async () => {
  const scanned = {
    id: 'chat-cli-cb',
    sessionId: 'codebuddy-session-cli-cb',
    cliSessionId: 'cli-cb',
    filePath: 'C:/Users/demo/.codebuddy/projects/demo/cli-cb.jsonl',
    name: 'WB 编排会话',
    thinking: false,
    messages: [],
    updatedAt: Date.now(),
    fileSize: 8192,
  }
  const running = {
    id: 'chat-session-orch-cbb-abc',
    sessionId: 'session-orch-cbb-abc',
    cliSessionId: 'cli-cb',
    name: 'WB 编排会话',
    thinking: true,
    messages: [],
  }
  const html = await renderComponent(sidebar.component, {
    sessions: [scanned, running],
    activeId: running.id,
    sidebarOpen: true,
  }, { locales })
  assert.equal((html.match(/data-kb-sid="/g) || []).length, 1)
  assert.equal((html.match(/data-kb-sid="chat-session-orch-cbb-abc"/g) || []).length, 1)
  assert.equal((html.match(/class="thinking-dot"/g) || []).length, 1)
  assert.match(textOf(html), /8\.0 KB/)
})
