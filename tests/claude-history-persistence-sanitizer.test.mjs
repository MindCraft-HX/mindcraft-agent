import test from 'node:test'
import assert from 'node:assert/strict'

import { useClaudeHistory } from '../packages/agent/src/components/claudeCode/composables/useClaudeHistory.js'
import {
  buildClaudePanelStatePayload,
  sanitizeClaudeProjectsForPersistence,
} from '../packages/agent/src/components/claudeCode/utils/historyPersistenceSanitizer.mjs'

test('claude history payload falls back to a valid active project and chat', () => {
  const payload = buildClaudePanelStatePayload({
    lastCwd: 'D:/repo',
    activeProjectId: null,
    activeChatId: null,
    projects: [{
      id: 'proj-1',
      name: 'Project',
      cwd: 'D:/repo',
      cwdLocked: true,
      chats: [{
        id: 'chat-1',
        name: 'Chat',
        sessionId: 'sid-1',
        cliSessionId: 'cli-1',
        filePath: 'C:/Users/me/.claude/projects/repo/cli-1.jsonl',
        updatedAt: '2026-06-10T04:00:00.000Z',
        messages: [],
      }],
    }],
  })

  assert.equal(payload.activeProjectId, 'proj-1')
  assert.equal(payload.activeChatId, 'chat-1')
})

test('claude history save strips runtime state from persisted chats', () => {
  let savedPayload = null
  const projects = {
    value: [{
      id: 'proj-1',
      name: 'Project',
      cwd: 'D:/repo',
      cwdLocked: true,
      chats: [{
        id: 'chat-1',
        name: 'Chat',
        sessionId: 'sid-1',
        cliSessionId: 'cli-1',
        filePath: 'C:/Users/me/.claude/projects/repo/cli-1.jsonl',
        messages: [{ id: 1, role: 'user', text: 'hello' }],
        thinking: true,
        _thinkingStart: 12345,
        currentAssistantId: 'assistant-1',
        _claudeRuntimeState: 'streaming',
        metrics: { thinking: true, model: 'claude-sonnet' },
      }],
    }],
  }

  global.window = {
    electronAPI: {
      claudeSaveCodePanelState: async (payload) => { savedPayload = payload },
    },
  }

  const history = useClaudeHistory({
    projects,
    setProjects: () => {},
    getProjectCounter: () => 0,
    setProjectCounter: () => {},
    getChatCounter: () => 0,
    setChatCounter: () => {},
    getMsgId: () => 0,
    setMsgId: () => {},
    makeRestoredChat: (chat, messages) => ({ ...chat, messages }),
    getActiveProjectId: () => 'proj-1',
    setActiveProjectId: () => {},
    getActiveChatId: () => 'chat-1',
    setActiveChatId: () => {},
  })

  history.saveHistory({ immediate: true })

  const chat = savedPayload.projects[0].chats[0]
  assert.equal(chat.thinking, undefined)
  assert.equal(chat._thinkingStart, undefined)
  assert.equal(chat.currentAssistantId, undefined)
  assert.equal(Object.hasOwn(chat, '_claudeRuntimeState'), false)
  assert.deepEqual(chat.messages, [])
})

test('claude history payload removes duplicate chats bound to the same jsonl', () => {
  const payload = buildClaudePanelStatePayload({
    lastCwd: 'D:/repo',
    activeProjectId: null,
    activeChatId: null,
    projects: [{
      id: 'proj-1',
      name: 'Project',
      cwd: 'D:/repo',
      cwdLocked: true,
      chats: [
        {
          id: 'chat-old',
          name: 'Old duplicate',
          sessionId: 'placeholder-session',
          cliSessionId: 'cli-1',
          filePath: 'C:/Users/me/.claude/projects/repo/cli-1.jsonl',
          createdAt: '2026-06-10T03:00:00.000Z',
          updatedAt: '2026-06-10T04:00:00.000Z',
          fileSize: 100,
          messages: [],
        },
        {
          id: 'chat-new',
          name: 'Real chat',
          sessionId: 'cli-1',
          cliSessionId: 'cli-1',
          filePath: 'C:\\Users\\me\\.claude\\projects\\repo\\cli-1.jsonl',
          createdAt: '2026-06-10T03:10:00.000Z',
          updatedAt: '2026-06-10T04:10:00.000Z',
          fileSize: 200,
          messages: [],
        },
      ],
    }],
  })

  assert.deepEqual(payload.projects[0].chats.map(chat => chat.id), ['chat-new'])
  assert.equal(payload.activeProjectId, 'proj-1')
  assert.equal(payload.activeChatId, 'chat-new')
})

test('claude project sanitizer remaps active chat when duplicate active entry is removed', () => {
  const result = sanitizeClaudeProjectsForPersistence({
    activeProjectId: 'proj-1',
    activeChatId: 'chat-old',
    projects: [{
      id: 'proj-1',
      chats: [
        {
          id: 'chat-old',
          sessionId: 'placeholder-session',
          cliSessionId: 'cli-1',
          filePath: 'C:/Users/me/.claude/projects/repo/cli-1.jsonl',
          updatedAt: '2026-06-10T04:00:00.000Z',
          fileSize: 100,
        },
        {
          id: 'chat-new',
          sessionId: 'cli-1',
          cliSessionId: 'cli-1',
          filePath: 'C:/Users/me/.claude/projects/repo/cli-1.jsonl',
          updatedAt: '2026-06-10T04:10:00.000Z',
          fileSize: 200,
        },
      ],
    }],
  })

  assert.deepEqual(result.projects[0].chats.map(chat => chat.id), ['chat-new'])
  assert.equal(result.activeProjectId, 'proj-1')
  assert.equal(result.activeChatId, 'chat-new')
})

test('claude history payload dedupes different transcripts that share one stable chatKey', () => {
  const result = sanitizeClaudeProjectsForPersistence({
    activeProjectId: 'proj-1',
    activeChatId: 'chat-old',
    projects: [{
      id: 'proj-1',
      chats: [
        {
          id: 'chat-old',
          sessionId: 'session-chat-stable',
          cliSessionId: 'cli-old',
          filePath: 'C:/Users/me/.claude/projects/repo/cli-old.jsonl',
          updatedAt: '2026-07-20T08:00:00.000Z',
          fileSize: 50_000_000,
        },
        {
          id: 'chat-latest',
          sessionId: 'session-chat-stable',
          cliSessionId: 'cli-latest',
          filePath: 'C:/Users/me/.claude/projects/repo/cli-latest.jsonl',
          updatedAt: '2026-07-20T09:00:00.000Z',
          fileSize: 2_000_000,
        },
      ],
    }],
  })

  assert.deepEqual(result.projects[0].chats.map(chat => chat.id), ['chat-latest'])
  assert.equal(result.activeProjectId, 'proj-1')
  assert.equal(result.activeChatId, 'chat-latest')
})

test('claude history load sanitizes persisted duplicate chats before applying projects', async () => {
  let restoredProjects = null
  let restoredActiveProjectId = null
  let restoredActiveChatId = null
  const projects = { value: [] }

  global.window = {
    electronAPI: {
      claudeLoadCodePanelState: async () => ({
        lastCwd: 'D:/repo',
        projects: [{
          id: 'proj-1',
          name: 'Project',
          cwd: 'D:/repo',
          cwdLocked: true,
          chats: [
            {
              id: 'chat-old',
              sessionId: 'placeholder-session',
              cliSessionId: 'cli-1',
              filePath: 'C:/Users/me/.claude/projects/repo/cli-1.jsonl',
              updatedAt: '2026-06-10T04:00:00.000Z',
              fileSize: 100,
              messages: [],
            },
            {
              id: 'chat-new',
              sessionId: 'cli-1',
              cliSessionId: 'cli-1',
              filePath: 'C:/Users/me/.claude/projects/repo/cli-1.jsonl',
              updatedAt: '2026-06-10T04:10:00.000Z',
              fileSize: 200,
              messages: [],
            },
          ],
        }],
      }),
    },
  }

  const history = useClaudeHistory({
    projects,
    setProjects: (next) => {
      restoredProjects = next
      projects.value = next
    },
    getProjectCounter: () => 0,
    setProjectCounter: () => {},
    getChatCounter: () => 0,
    setChatCounter: () => {},
    getMsgId: () => 0,
    setMsgId: () => {},
    makeRestoredChat: (chat, messages) => ({ ...chat, messages }),
    getActiveProjectId: () => null,
    setActiveProjectId: (next) => { restoredActiveProjectId = next },
    getActiveChatId: () => null,
    setActiveChatId: (next) => { restoredActiveChatId = next },
  })

  const loaded = await history.loadHistory()

  assert.equal(loaded, true)
  assert.deepEqual(restoredProjects[0].chats.map(chat => chat.id), ['chat-new'])
  assert.equal(restoredActiveProjectId, 'proj-1')
  assert.equal(restoredActiveChatId, 'chat-new')
})

test('claude history load preserves legacy edit_automatically natively and normalizes transient auto to edit_automatically', async () => {
  const remotePayload = {
    lastCwd: 'D:/repo',
    projects: [{
      id: 'proj-1',
      name: 'Project',
      cwd: 'D:/repo',
      cwdLocked: true,
      chats: [
        { id: 'chat-1', name: 'Existing Auto', sessionId: 'sid-1', runMode: 'edit_automatically', messages: [] },
        { id: 'chat-2', name: 'Transient Beta1 Auto', sessionId: 'sid-2', runMode: 'auto', messages: [] },
        { id: 'chat-3', name: 'Explicit Ask', sessionId: 'sid-3', runMode: 'ask_before_edits', messages: [] },
        { id: 'chat-4', name: 'Explicit Plan', sessionId: 'sid-4', runMode: 'plan_mode', messages: [] },
      ],
    }],
  }
  let savedPayload = null
  const projects = { value: [] }

  global.window = {
    electronAPI: {
      claudeLoadCodePanelState: async () => remotePayload,
      claudeSaveCodePanelState: async (payload) => { savedPayload = payload },
    },
  }

  const history = useClaudeHistory({
    projects,
    setProjects: (next) => { projects.value = next },
    getProjectCounter: () => 0,
    setProjectCounter: () => {},
    getChatCounter: () => 0,
    setChatCounter: () => {},
    getMsgId: () => 0,
    setMsgId: () => {},
    makeRestoredChat: (chat, messages) => ({ ...chat, messages }),
    getActiveProjectId: () => 'proj-1',
    setActiveProjectId: () => {},
    getActiveChatId: () => 'chat-1',
    setActiveChatId: () => {},
  })

  await history.loadHistory()
  assert.deepEqual(
    projects.value[0].chats.map(c => [c.id, c.runMode]),
    [
      ['chat-1', 'edit_automatically'],
      ['chat-2', 'edit_automatically'],
      ['chat-3', 'ask_before_edits'],
      ['chat-4', 'plan_mode'],
    ],
  )

  history.saveHistory({ immediate: true })
  assert.equal('runModeSchemaVersion' in savedPayload, false)
  assert.equal(savedPayload.projects[0].chats[0].runMode, 'edit_automatically')
  assert.equal(savedPayload.projects[0].chats[1].runMode, 'edit_automatically')
})

