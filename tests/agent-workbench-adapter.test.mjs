import assert from 'node:assert/strict'
import test from 'node:test'
import { createAgentWorkbenchAdapter } from '../packages/agent/src/workbench/agentAdapter.mjs'
import { createChatWorkbenchAdapter } from '../packages/agent/src/workbench/chatAdapter.mjs'

test('agent adapter projects lightweight project tabs without exposing panel data', () => {
  const calls = []
  const adapter = createAgentWorkbenchAdapter({
    getTabs: () => [{
      id: 'claude:1', projectId: '1', agentType: 'claudeCode', name: 'Project', cwd: 'D:/repo',
      runningCount: 1, hasPendingTool: false, hasDoneNotification: true,
      iconClass: 'claude-icon', iconStyle: { color: 'orange' }, messages: ['secret'],
    }],
    getActiveProject: () => 'claude:1',
    getSurfaceState: () => ({ visible: true, active: true, groupId: 'route' }),
    activateProject: (id, target) => calls.push({ id, target }),
  })
  assert.deepEqual(adapter.getSnapshot(), {
    itemId: 'agent:codehub', kind: 'agent', activeProjectId: 'claude:1',
    surfaceState: { visible: true, active: true, groupId: 'route' },
    workspaceContext: {
      workspaceKey: 'cwd:d:/repo', cwd: 'D:/repo',
      label: 'Project', agentType: 'claudeCode', source: 'agent-codehub',
    },
    tabs: [{
      id: 'claude:1', projectId: '1', agentType: 'claudeCode', title: 'Project',
      running: true, pending: false, notification: true,
      iconClass: 'claude-icon', iconStyle: { color: 'orange' },
      // E 线：每 tab 的 workspaceKey（归一化 cwd，完整路径无截断）——供终端项目关闭 diff-reap
      workspaceKey: 'cwd:d:/repo',
      // 顶栏页签的轻量附加字段：cwd 供 title 路径提示与「用其他智能体打开此目录」，agentName 供收纳浮层提示
      cwd: 'D:/repo', agentName: '',
    }],
    // E 线：全量 workspaceKey 集合（不截断，覆盖 tabs 上限之外的项目）
    workspaceKeys: ['cwd:d:/repo'],
    // T4：dock 投影缺省安全（ports 未提供 → 轻量 null/false，绝不抛）
    inputDock: null,
    pickerOpen: false,
  })
  adapter.activate({ agentTarget: { projectId: 'claude:1' } })
  assert.deepEqual(calls, [{ id: 'claude:1', target: { projectId: 'claude:1' } }])
  assert.deepEqual(adapter.getWorkspaceContext(), {
    workspaceKey: 'cwd:d:/repo', cwd: 'D:/repo',
    label: 'Project', agentType: 'claudeCode', source: 'agent-codehub',
  })
})

test('agent adapter delegates external tab commands and releases subscriptions', () => {
  const calls = []
  const adapter = createAgentWorkbenchAdapter({
    getTabs: () => [{ id: 'codex:1', projectId: '1', agentType: 'codex', name: 'Repo' }],
    getActiveProject: () => 'codex:1',
    activateProject: () => {},
    closeProject: id => { calls.push(['close', id]); return true },
    reorderProjects: (from, to) => { calls.push(['reorder', from, to]); return true },
    createProject: agentType => { calls.push(['create', agentType]); return true },
    showAgentPicker: () => calls.push(['picker']),
  })
  let published = 0
  adapter.subscribe(() => { published += 1 })
  assert.equal(adapter.closeProject('codex:1'), true)
  assert.equal(adapter.reorderProjects(0, 1), true)
  assert.equal(adapter.createProject('codex'), true)
  adapter.showAgentPicker()
  adapter.publish()
  assert.equal(published, 1)
  adapter.dispose()
  adapter.publish()
  assert.equal(published, 1)
  assert.deepEqual(calls, [['close', 'codex:1'], ['reorder', 0, 1], ['create', 'codex'], ['picker']])
  // showAgentPicker 缺省安全（可选 port）
  const minimal = createAgentWorkbenchAdapter({ getTabs: () => [], activateProject: () => {} })
  minimal.showAgentPicker()
})

test('T4: input dock projection + setInputDockMode delegation stay lightweight', () => {
  const calls = []
  const adapter = createAgentWorkbenchAdapter({
    getTabs: () => [],
    getActiveProject: () => null,
    activateProject: () => {},
    getInputDock: () => ({ mode: 'terminal', activeAnchorId: 'codehub-dock-anchor-claudeCode' }),
    setInputDockMode: mode => { calls.push(mode); return { ok: true } },
    getPickerOpen: () => true,
  })
  const snapshot = adapter.getSnapshot()
  assert.deepEqual(snapshot.inputDock, { mode: 'terminal', activeAnchorId: 'codehub-dock-anchor-claudeCode' })
  assert.equal(snapshot.pickerOpen, true)
  // 投影是纯数据拷贝：不暴露 composer 内容/草稿/附件任何字段
  assert.deepEqual(Object.keys(snapshot.inputDock).sort(), ['activeAnchorId', 'mode'])

  assert.deepEqual(adapter.setInputDockMode('chat'), { ok: true })
  assert.deepEqual(calls, ['chat'])

  // port 缺失 → 明确失败原因，不抛
  const minimal = createAgentWorkbenchAdapter({ getTabs: () => [], activateProject: () => {} })
  assert.deepEqual(minimal.setInputDockMode('terminal'), { ok: false, reason: 'adapter-missing' })
  assert.equal(minimal.getSnapshot().inputDock, null)
  assert.equal(minimal.getSnapshot().pickerOpen, false)
})

test('chat adapter activates a session without exposing messages', async () => {
  let selected = ''
  const adapter = createChatWorkbenchAdapter({
    getSession: () => ({ id: 'chat-1', title: 'Planning', streaming: true, messages: ['secret'] }),
    activateSession: async id => { selected = id },
  })
  assert.deepEqual(adapter.getSnapshot(), {
    itemId: 'chat:simple', kind: 'chat', title: 'Planning', sessionId: 'chat-1', streaming: true, surfaceState: null,
  })
  await adapter.activate({ chatTarget: { sessionId: 'chat-2' } })
  assert.equal(selected, 'chat-2')
})
