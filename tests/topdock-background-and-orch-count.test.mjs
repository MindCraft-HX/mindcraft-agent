import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import Module, { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

import { deriveTabBackgroundTasks } from '../packages/agent/src/components/agentCommon/utils/backgroundTasksModel.mjs'
import { checkStyle, loadLocales, loadSfc, renderComponent, textOf, translateWith } from './helpers/sfc-ssr.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8')
const locales = loadLocales()
const t = translateWith(locales, 'zh')

function flattenKeys(value, prefix = '', out = []) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    if (prefix) out.push(prefix)
    return out
  }
  for (const [key, child] of Object.entries(value)) flattenKeys(child, prefix ? `${prefix}.${key}` : key, out)
  return out
}

function tool(id, toolName, args = {}, extra = {}) {
  return {
    id,
    role: 'tool',
    toolName,
    toolUseId: `call-${id}`,
    args,
    text: JSON.stringify(args),
    status: 'done',
    ...extra,
  }
}

test('工具步骤收拢双语词条准确且语言包递归 key 完全对称', () => {
  assert.deepEqual(flattenKeys(locales.zh).sort(), flattenKeys(locales.en).sort())
  assert.equal(locales.zh.settings.toolDisplaySection, '工具步骤收拢')
  assert.equal(locales.zh.settings.toolDisplayMode, '步骤展示方式')
  assert.equal(locales.zh.settings.toolDisplayModeDesc, '连续的读文件、改代码、跑命令等底层步骤自动收拢为一条可展开面板，或按传统逐条平铺')
  assert.equal(locales.zh.settings.toolDisplayWorkbench, '聚合收拢')
  assert.equal(locales.zh.settings.toolDisplayClassic, '经典逐条')
  assert.equal(locales.en.settings.toolDisplaySection, 'Tool Step Grouping')
  assert.equal(locales.en.settings.toolDisplayMode, 'Step Display Mode')
  assert.equal(locales.en.settings.toolDisplayModeDesc, 'Group consecutive file reads, edits, and commands into an expandable bar, or show classic individual rows')
  assert.equal(locales.en.settings.toolDisplayWorkbench, 'Grouped')
  assert.equal(locales.en.settings.toolDisplayClassic, 'Classic Rows')
  for (const [key, zh, en] of [
    ['topDockTabBackground', '后台任务', 'Background Tasks'],
    ['bgTaskKindCommand', '后台命令', 'Command'],
    ['bgTaskKindSubagent', '后台子代理', 'Subagent'],
    ['bgTaskKindSchedule', '定时任务', 'Schedule'],
    ['bgTaskLocateCard', '定位卡片', 'Locate Card'],
    ['bgTaskEmpty', '当前没有运行中的后台任务', 'No active background tasks'],
  ]) {
    assert.equal(locales.zh.agent[key], zh)
    assert.equal(locales.en.agent[key], en)
  }
})

test('preload 活动订阅桥使用注册通道并只解绑自己的监听器', () => {
  const { CORE_CHANNELS } = require('../packages/agent/shared/ipcChannels.js')
  const { createAgentBridge } = require('../packages/agent/preload/index.js')
  const listeners = new Map()
  const ipcRenderer = {
    invoke: async () => ({}),
    send() {}, sendSync() {},
    on(channel, handler) {
      if (!listeners.has(channel)) listeners.set(channel, new Set())
      listeners.get(channel).add(handler)
    },
    removeListener(channel, handler) { listeners.get(channel)?.delete(handler) },
    removeAllListeners(channel) { listeners.delete(channel) },
  }
  const bridge = createAgentBridge(ipcRenderer)
  let payload = null
  const off = bridge.onOrchestratorActivityChanged(data => { payload = data })
  const channel = CORE_CHANNELS.ORCHESTRATOR_ACTIVITY_CHANGED
  assert.equal(channel, 'core-orchestrator-activity-changed')
  assert.equal(listeners.get(channel)?.size, 1)
  const handler = [...listeners.get(channel)][0]
  handler({}, { reason: 'turn-done' })
  assert.deepEqual(payload, { reason: 'turn-done' })
  off()
  assert.equal(listeners.get(channel)?.size, 0)
})

test('主进程登记、跨 provider 完成、停止、删除、注销与改名真实触发 60ms 合并广播', async (context) => {
  const orchestratorPath = require.resolve('../packages/agent/electron/shared/orchestrator.js')
  delete require.cache[orchestratorPath]
  const sent = []
  const contents = {
    isDestroyed: () => false,
    send: (channel, payload) => sent.push({ channel, payload }),
  }
  const originalLoad = Module._load
  Module._load = function (request, ...rest) {
    if (request === 'electron') return { webContents: { getAllWebContents: () => [contents] } }
    return originalLoad.call(this, request, ...rest)
  }
  context.after(() => {
    Module._load = originalLoad
    delete require.cache[orchestratorPath]
  })
  const orchestrator = require(orchestratorPath)
  const { CORE_CHANNELS } = require('../packages/agent/shared/ipcChannels.js')
  const cwd = 'D:/project'
  let running = false
  const dep = {
    listProjectSessions: async () => [],
    runProgrammaticQuery: async () => 0,
    getRuntimeState: () => ({ running, resultReceived: !running }),
    claimSession: () => ({ ok: true }),
    abortSession: () => { running = false; return true },
    deleteSessionArtifacts: async () => true,
    log() {},
  }
  orchestrator.registerOrchestratorProvider('claude', dep)
  orchestrator.registerOrchestratorProvider('codex', dep)
  const settle = async () => {
    await new Promise(resolve => setTimeout(resolve, 90))
    return sent.filter(item => item.channel === CORE_CHANNELS.ORCHESTRATOR_ACTIVITY_CHANGED).splice(0)
  }
  const activitySince = async (start, action) => {
    const before = sent.length
    await action()
    await new Promise(resolve => setTimeout(resolve, 90))
    return sent.slice(before).filter(item => item.channel === CORE_CHANNELS.ORCHESTRATOR_ACTIVITY_CHANGED)
  }

  let events = await activitySince(sent.length, async () => {
    orchestrator._internal.recordOrchestratedTarget({ provider: 'claude', chatKey: 'session-worker-1', title: 'Worker', cwd })
  })
  assert.equal(events.length, 1)
  assert.match(events[0].payload.reason, /target-recorded/)

  events = await activitySince(sent.length, async () => {
    orchestrator._internal.recordOrchestratedTarget({ provider: 'codex', chatKey: 'codex-session-worker-2', title: 'Codex', cwd })
    orchestrator.notifyOrchestratorTurnDone({ sessionId: 'codex-session-worker-2', reason: 'completed' })
  })
  assert.equal(events.length, 1, '同一窗口内的跨 provider 登记与完成应合并')
  assert.match(events[0].payload.reason, /target-recorded/)
  assert.match(events[0].payload.reason, /turn-done/)

  events = await activitySince(sent.length, async () => {
    assert.equal(orchestrator.refreshOrchestratedTargetTitle('session-worker-1', 'Renamed'), true)
  })
  assert.match(events.at(-1)?.payload.reason || '', /session-renamed/)

  running = true
  events = await activitySince(sent.length, async () => {
    const result = await orchestrator.dispatchOrchestratorTool('orchestrate_stop', {
      provider: 'claude', session: 'session-worker-1',
    }, { cwd, provider: 'claude', commander: { provider: 'ui', chatKey: 'console' } })
    assert.equal(JSON.parse(result.content[0].text).stopped, true)
  })
  assert.match(events.at(-1)?.payload.reason || '', /session-stopped/)

  events = await activitySince(sent.length, async () => {
    const result = await orchestrator.dispatchOrchestratorTool('orchestrate_delete_session', {
      provider: 'claude', session: 'session-worker-1', confirm: true,
    }, { cwd, provider: 'claude', commander: { provider: 'ui', chatKey: 'console' } })
    assert.equal(JSON.parse(result.content[0].text).deleted, true)
  })
  assert.match(events.at(-1)?.payload.reason || '', /session-deleted/)

  orchestrator._internal.recordOrchestratedTarget({ provider: 'claude', chatKey: 'session-worker-3', title: 'Three', cwd })
  await settle()
  events = await activitySince(sent.length, async () => {
    assert.equal(orchestrator.unregisterOrchestratorPanelSession({ provider: 'claude', chatKey: 'session-worker-3' }).ok, true)
  })
  assert.match(events.at(-1)?.payload.reason || '', /session-unregistered/)

  const source = read('packages/agent/electron/shared/orchestrator.js')
  assert.match(source, /async function drainDispatchQueue[\s\S]*?scheduleBroadcastOrchestratorActivity\(\{ reason: 'queue-dispatched' \}\)[\s\S]*?launchQueryWithStartupWindow/)
  assert.equal(orchestrator._internal.ORCH_ACTIVITY_BROADCAST_DEBOUNCE_MS, 60)
})

test('会话控制台两处计数都排除 selfKey，主进程推送走立即/60ms 快速刷新', () => {
  const panel = read('packages/agent/src/components/agentCommon/OrchestratorPanel.vue')
  const shell = read('packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue')
  assert.match(panel, /watch\(visibleRows, \(list\) => emit\('count', Array\.isArray\(list\) \? list\.length : 0\), \{ immediate: true \}\)/)
  assert.match(panel, /watch\(runningCount, \(n\) => emit\('running-count', n\), \{ immediate: true \}\)/)
  assert.match(panel, /onOrchestratorActivityChanged[\s\S]*?if \(isPollingEligible\(\)\) void refresh\(\)/)
  assert.match(shell, /const visibleList = list\.filter\(r => r\?\.chatKey !== selfKey\)/)
  assert.match(shell, /orchActivityCount\.value = visibleList\.length/)
  assert.match(shell, /orchRunningCount\.value = visibleList\.filter\(r => r\?\.running\)\.length/)
  assert.match(shell, /watch\(\(\) => activeTab\.value\?\.sessionId \|\| '',[\s\S]*?void probeOrchActivity\(\)/)
  assert.match(shell, /onOrchestratorActivityChanged[\s\S]*?scheduleFastOrchActivityProbe\(\)/)
  assert.match(shell, /function scheduleFastOrchActivityProbe[\s\S]*?clearOrchProbeThrottle\(\)[\s\S]*?\}, 60\)/)
})

test('Claude 显式后台任务关联来源卡片，冷历史推导项不误报', () => {
  const source = tool('claude-bash', 'Bash', { command: 'npm run dev', run_in_background: true }, { bashCmd: 'npm run dev' })
  const tab = {
    thinking: false,
    _awaitingDone: false,
    messages: [source],
    _activeBackgroundTasks: [{ taskId: 'task-12345678', description: 'Development server', toolUseId: source.toolUseId }],
  }
  const items = deriveTabBackgroundTasks(tab)
  assert.equal(items.length, 1)
  assert.deepEqual(items[0], {
    id: 'background:command:task-12345678', kind: 'command', title: 'Development server',
    subtitle: 'npm run dev', taskIdTail: '12345678', status: 'running', sourceMessageId: 'claude-bash',
  })
  tab._activeBackgroundTasks = []
  assert.deepEqual(deriveTabBackgroundTasks(tab), [], '非活跃且没有显式运行态时旧 Bash 卡片不应复活')
})

test('Antigravity 后台 run_command 可由 manage_task(kill) 销账，守护任务冷加载安全门控生效', () => {
  const running = tool('agy-run', 'run_command', { CommandLine: 'pnpm dev', IsDaemon: true }, {
    bashCmd: 'pnpm dev',
    toolResultContent: 'Command is running as a background task with task id: agy-task-1',
  })
  const tab = { thinking: true, messages: [running] }
  assert.equal(deriveTabBackgroundTasks(tab).length, 1)
  assert.equal(deriveTabBackgroundTasks(tab)[0].taskIdTail, 'agy-task-1'.slice(-8))
  tab.messages.push(tool('agy-kill', 'manage_task', { Action: 'kill', TaskId: 'agy-task-1' }, { toolResultContent: 'Task killed' }))
  assert.deepEqual(deriveTabBackgroundTasks(tab), [])

  tab.messages = [running]
  tab.thinking = false
  assert.equal(deriveTabBackgroundTasks(tab).length, 1, '本次软件运行期的显式守护任务可跨前台轮次保留')
  running._fromHistory = true
  assert.deepEqual(deriveTabBackgroundTasks(tab), [], '磁盘冷加载的守护卡片也不能冒充本进程活跃任务')
})

test('Codex Unified Exec 识别 session ID，write_stdin 退出后销账，普通输出不提前销账', () => {
  const start = tool('codex-exec', 'exec_command', { cmd: 'npm test' }, {
    bashCmd: 'npm test', toolResultContent: 'Process running with session ID 424242',
  })
  const poll = tool('codex-poll', 'write_stdin', { session_id: '424242', chars: '' }, { toolResultContent: 'partial output' })
  const tab = { thinking: true, messages: [start, poll] }
  assert.equal(deriveTabBackgroundTasks(tab).length, 1)
  poll.toolResultContent = 'Process exited with code 0'
  assert.deepEqual(deriveTabBackgroundTasks(tab), [])
})

test('后台子代理、spawn/close、invoke_subagent 与 schedule 使用统一归一化输出', () => {
  const agent = tool('agent', 'Agent', { description: 'Research', run_in_background: true })
  const spawned = tool('spawn', 'spawn_agent', { agent_id: 'worker-9', role: 'Builder' })
  const invoke = tool('invoke', 'invoke_subagent', { role: 'Reviewer' })
  const schedule = tool('schedule', 'schedule', { TaskId: 'cron-1', description: 'Refresh', CronExpression: '*/5 * * * *' })
  const tab = { thinking: true, messages: [agent, spawned, invoke, schedule] }
  const items = deriveTabBackgroundTasks(tab)
  assert.equal(items.length, 4)
  assert.deepEqual(items.map(item => item.kind).sort(), ['schedule', 'subagent', 'subagent', 'subagent'].sort())
  assert.ok(items.every(item => item.status === 'running' && item.sourceMessageId && item.taskIdTail))

  tab.messages.push(tool('close', 'close_agent', { agent_id: 'worker-9' }))
  assert.equal(deriveTabBackgroundTasks(tab).some(item => item.id.includes('worker-9')), false)
  invoke.toolResultContent = 'Review complete'
  assert.equal(deriveTabBackgroundTasks(tab).some(item => item.sourceMessageId === 'invoke'), false)
})

test('Claude task_notification 与 KillShell 生命周期销账，历史消息即使活跃也不复活', () => {
  const start = tool('bash-bg', 'Bash', { command: 'node server.js', run_in_background: true })
  const tab = { thinking: true, messages: [start] }
  assert.equal(deriveTabBackgroundTasks(tab).length, 1)
  tab.messages.push({ id: 'notice', role: 'system', subtype: 'task_notification', task_id: 'real-task-id', tool_use_id: start.toolUseId, status: 'completed' })
  assert.deepEqual(deriveTabBackgroundTasks(tab), [])

  tab.messages = [tool('shell-bg', 'shell', { command: 'node server.js', run_in_background: true })]
  assert.equal(deriveTabBackgroundTasks(tab).length, 1)
  tab.messages.push(tool('kill', 'KillShell', { shell_id: 'call-shell-bg' }))
  assert.deepEqual(deriveTabBackgroundTasks(tab), [])

  tab.messages = [tool('old', 'Bash', { command: 'old', run_in_background: true }, { _fromHistory: true })]
  assert.deepEqual(deriveTabBackgroundTasks(tab), [])
})

test('BackgroundTasksPanel SSR、定位点击和后台圆点零循环动画；状态栏点击接顶栏', async () => {
  const modules = { 'vue-i18n': { useI18n: () => ({ t }) } }
  const { component, descriptor, source } = loadSfc(
    'packages/agent/src/components/agentCommon/components/BackgroundTasksPanel.vue',
    'background-tasks-panel-test', modules,
  )
  checkStyle(descriptor, 'BackgroundTasksPanel.vue', 'background-tasks-panel-test')
  const items = [{
    id: 'background:command:task-1', kind: 'command', title: 'npm run dev', subtitle: '',
    taskIdTail: 'task-1', status: 'running', sourceMessageId: 'message-1',
  }]
  const html = await renderComponent(component, { items }, { locales })
  assert.match(textOf(html), /后台命令/)
  assert.match(textOf(html), /npm run dev/)
  assert.match(html, /定位卡片/)
  assert.doesNotMatch(source, /@keyframes|animation\s*:/)

  const emitted = []
  const render = component.setup({ items }, { emit: (...args) => emitted.push(args), attrs: {}, slots: {}, expose() {} })
  const vnode = render({}, [])
  const visit = (node, fn) => {
    if (!node || typeof node !== 'object') return
    fn(node)
    const children = Array.isArray(node.children) ? node.children : []
    for (const child of children) visit(child, fn)
  }
  let clicked = false
  visit(vnode, node => {
    if (clicked || node.type !== 'button' || typeof node.props?.onClick !== 'function') return
    node.props.onClick()
    clicked = true
  })
  assert.equal(clicked, true)
  assert.deepEqual(emitted, [['jump-to-message', 'message-1']])

  const status = read('packages/agent/src/components/agentCommon/components/StatusBarMetrics.vue')
  const dotStyle = status.match(/\.sb-background-dot\s*\{[^}]*\}/)?.[0] || ''
  assert.ok(dotStyle)
  assert.doesNotMatch(dotStyle, /animation|box-shadow/)
  assert.match(status, /@click\.stop="emit\('background-tasks-click'\)"/)
  const shell = read('packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue')
  assert.match(shell, /@background-tasks-click="openBackgroundTasksDock"/)
  assert.match(shell, /function openBackgroundTasksDock[\s\S]*?dockActiveKey\.value = 'background'[\s\S]*?orchDockCollapsed\.value = false/)
  assert.match(shell, /key: 'background'[\s\S]*?badge: String\(backgroundTasks\.value\.length\)/)
})
