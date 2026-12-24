import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { computed, reactive } from 'vue'

import { buildWorkbenchDisplayBlocks } from '../packages/agent/src/components/agentCommon/utils/toolWorkbenchModel.mjs'
import { normalizeSubagentCard } from '../packages/agent/src/components/agentCommon/components/messages/tools/subagentCard.mjs'
import { normalizeOrchestratorCard } from '../packages/agent/src/components/agentCommon/components/messages/tools/orchestratorCard.mjs'
import { deriveTabBackgroundTasks } from '../packages/agent/src/components/agentCommon/utils/backgroundTasksModel.mjs'

const require = createRequire(import.meta.url)
const { discoverKnownProjects } = require('../packages/agent/electron/shared/orchestratorProjectDiscovery.js')
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function completedWorkbenchTool(index) {
  const id = `tool-${index + 1}`
  const base = { id, role: 'tool', rawType: 'tool_use', status: 'done' }
  if (index % 3 === 0) {
    const filePath = `src/file-${index}.vue`
    const diffLines = Array.from({ length: 120 }, (_, line) => `-old-${line}\n+new-${line}`).join('\n')
    return {
      ...base,
      toolName: 'Edit',
      filePath,
      text: JSON.stringify({ file_path: filePath, old_string: 'old', new_string: 'new' }),
      _fileChanges: [{ path: filePath, unified_diff: `@@ -1,120 +1,120 @@\n${diffLines}` }],
    }
  }
  if (index % 3 === 1) {
    const command = `node task-${index}.cjs --once`
    return { ...base, toolName: 'Bash', bashCmd: command, text: JSON.stringify({ command }) }
  }
  const filePath = `src/read-${index}.vue`
  return { ...base, toolName: 'Read', filePath, text: JSON.stringify({ file_path: filePath }) }
}

test('探针 1：50 条历史工具在 30 次正文 delta 中零重解析，memoKey 100% 恒定', () => {
  const messages = [
    ...Array.from({ length: 50 }, (_, index) => completedWorkbenchTool(index)),
    { id: 'assistant-stream', role: 'assistant', text: 'seed' },
  ]
  const originalParse = JSON.parse
  let parseCount = 0
  JSON.parse = function countedParse(...args) {
    parseCount += 1
    return originalParse.apply(JSON, args)
  }
  try {
    const initialBlocks = buildWorkbenchDisplayBlocks(messages)
    const initial = initialBlocks.find(block => block.kind === 'workbench')
    assert.equal(initial.steps.length, 50)
    assert.equal(parseCount, 100, '首轮每条工具只在分组元数据与步骤输入各解析一次')
    const initialMemoKey = initial.memoKey
    assert.equal(typeof initialMemoKey, 'string')
    const firstMeta = initial.steps[0].meta
    const firstDiffStat = initial.steps[0].diffStat

    for (let delta = 0; delta < 30; delta += 1) {
      messages.at(-1).text += ` delta-${delta}`
      const blocks = buildWorkbenchDisplayBlocks(messages)
      const workbench = blocks.find(block => block.kind === 'workbench')
      assert.equal(workbench.memoKey, initialMemoKey, `第 ${delta + 1} 次 delta 不得改变历史收拢栏 memoKey`)
      assert.equal(workbench.steps[0].meta, firstMeta)
      assert.equal(workbench.steps[0].diffStat, firstDiffStat)
    }
    assert.equal(parseCount, 100, '正文流式增长期间历史工具 JSON.parse 增量必须为 0')

    const added = completedWorkbenchTool(50)
    messages.push(added)
    const blocks = buildWorkbenchDisplayBlocks(messages)
    assert.equal(blocks.filter(block => block.kind === 'workbench').length, 2)
    assert.equal(blocks.find(block => block.kind === 'workbench').memoKey, initialMemoKey)
    assert.equal(parseCount, 102, '第 51 条工具只增加自身的两次解析，前 50 条必须命中 WeakMap')

    const messageList = fs.readFileSync(path.join(ROOT, 'packages/agent/src/components/agentCommon/components/messages/MessageList.vue'), 'utf8')
    assert.match(messageList, /block\.kind === 'workbench' \? \[block\.memoKey, appPrefs\.toolWorkbenchSortOrder\]/)
    assert.doesNotMatch(messageList, /block\.kind === 'workbench' \? \{\}/)

    const streamingThought = {
      id: 'thinking-stream', role: 'tool', toolName: 'thinking', status: 'running', text: 'seed',
    }
    const activeCommand = {
      id: 'active-command', role: 'tool', toolName: 'Bash', status: 'done', bashCmd: 'node active.cjs',
    }
    const activeMessages = [activeCommand, streamingThought]
    const activeInitial = buildWorkbenchDisplayBlocks(activeMessages)[0]
    const activeInitialMemoKey = activeInitial.memoKey
    const activeCommandMeta = activeInitial.steps[0].meta
    const parseBeforeThinking = parseCount
    streamingThought.text += ' delta'
    const activeNext = buildWorkbenchDisplayBlocks(activeMessages)[0]
    assert.notEqual(activeNext.memoKey, activeInitialMemoKey, '最新流式思考增长必须刷新活跃块 memoKey')
    assert.equal(activeNext.steps[0].meta, activeCommandMeta, '活跃思考增长不得重算前序工具描述符')
    assert.equal(parseCount, parseBeforeThinking, '流式思考增长不得增加 JSON.parse')

    streamingThought.status = 'done'
    const historicalAssistant = { id: 'thought-assistant', role: 'assistant', text: 'answer' }
    const historicalMessages = [...activeMessages, historicalAssistant]
    const historical = buildWorkbenchDisplayBlocks(historicalMessages)[0]
    const historicalMemoKey = historical.memoKey
    const parseBeforeHistoricalDeltas = parseCount
    for (let delta = 0; delta < 20; delta += 1) {
      historicalAssistant.text += ` delta-${delta}`
      const next = buildWorkbenchDisplayBlocks(historicalMessages)[0]
      assert.equal(next.memoKey, historicalMemoKey, '含思考的历史工作台在后续正文流式期间必须恒定')
    }
    assert.equal(parseCount, parseBeforeHistoricalDeltas, '含思考的历史工作台在正文流式期间必须 0 次 JSON.parse')
  } finally {
    JSON.parse = originalParse
  }
})

test('探针 2：子代理/编排卡片 20 次规范化复用严格同引用，底层 JSON 各解析一次', () => {
  const subagentMessage = {
    id: 'agent-card', role: 'tool', toolName: 'Agent', status: 'done',
    text: { description: '调研', prompt: '生成报告', subagent_type: 'Explore' },
    toolResultContent: JSON.stringify({ agent_id: 'agent-12345678', report: 'done' }),
  }
  const orchestratorMessage = {
    id: 'orch-card', role: 'tool', toolName: 'orchestrate_send', status: 'done',
    text: { session: 'worker', prompt: '执行任务' },
    toolResultContent: JSON.stringify({ sent: true, target: { title: 'worker', chatKeyTail: '12345678' } }),
  }
  const originalParse = JSON.parse
  let parseCount = 0
  JSON.parse = function countedParse(...args) {
    parseCount += 1
    return originalParse.apply(JSON, args)
  }
  try {
    const firstSubagent = normalizeSubagentCard(subagentMessage)
    for (let call = 1; call < 20; call += 1) {
      assert.equal(normalizeSubagentCard(subagentMessage), firstSubagent)
    }
    assert.equal(parseCount, 1, '同一子代理消息 20 次调用只解析一次 JSON')

    const firstOrchestrator = normalizeOrchestratorCard(orchestratorMessage)
    for (let call = 1; call < 20; call += 1) {
      assert.equal(normalizeOrchestratorCard(orchestratorMessage), firstOrchestrator)
    }
    assert.equal(parseCount, 2, '同一编排消息也只增加一次 JSON 解析')

    subagentMessage.toolResultContent = JSON.stringify({ agent_id: 'agent-12345678', report: 'changed' })
    const changed = normalizeSubagentCard(subagentMessage)
    assert.notEqual(changed, firstSubagent)
    assert.equal(changed.resultMarkdown, 'changed')
    assert.equal(parseCount, 3, '结果签名变化必须自动失效')
  } finally {
    JSON.parse = originalParse
  }
})

test('探针 3：assistant/thinking 流式文本不触发后台 computed，旧工具描述符命中 WeakMap', () => {
  let assistantTextReads = 0
  let thinkingTextReads = 0
  const assistant = {
    id: 'assistant', role: 'assistant', _stream: 'a',
    get text() { assistantTextReads += 1; return this._stream },
    set text(value) { this._stream = value },
  }
  const thinking = {
    id: 'thinking', role: 'tool', toolName: 'thinking', _stream: 't',
    get text() { thinkingTextReads += 1; return this._stream },
    set text(value) { this._stream = value },
  }
  const background = {
    id: 'background', role: 'tool', toolName: 'Bash', toolUseId: 'call-background', status: 'done',
    text: JSON.stringify({ command: 'node server.cjs', run_in_background: true }),
    bashCmd: 'node server.cjs',
  }
  const tab = reactive({ thinking: true, _awaitingDone: false, _activeBackgroundTasks: [], messages: [assistant, thinking, background] })
  const originalParse = JSON.parse
  let parseCount = 0
  let evaluations = 0
  JSON.parse = function countedParse(...args) {
    parseCount += 1
    return originalParse.apply(JSON, args)
  }
  try {
    const projection = computed(() => {
      evaluations += 1
      return deriveTabBackgroundTasks(tab)
    })
    assert.equal(projection.value.length, 1)
    assert.equal(evaluations, 1)
    assert.equal(parseCount, 1)

    for (let delta = 0; delta < 30; delta += 1) {
      assistant.text += ` delta-${delta}`
      thinking.text += ` thought-${delta}`
      assert.equal(projection.value.length, 1)
    }
    assert.equal(evaluations, 1, '正文/思考文本未进入依赖图，computed 必须保持 0 次增量重算')
    assert.equal(assistantTextReads, 30, '只有探针自身执行 += 时读取正文，投影读取次数必须为 0')
    assert.equal(thinkingTextReads, 30, '只有探针自身执行 += 时读取思考，投影读取次数必须为 0')
    assert.equal(parseCount, 1, '流式期间后台工具不得重跑 JSON.parse')

    tab.messages.push({
      id: 'schedule', role: 'tool', toolName: 'schedule', toolUseId: 'call-schedule', status: 'done',
      text: JSON.stringify({ TaskId: 'cron-1', CronExpression: '*/5 * * * *', description: 'refresh' }),
    })
    assert.equal(projection.value.length, 2)
    assert.equal(evaluations, 2)
    assert.equal(parseCount, 2, '新增相关工具只解析新消息，旧后台工具命中 WeakMap')
  } finally {
    JSON.parse = originalParse
  }
})

test('探针 4：panel-state 五次发现只读盘一次，mtimeMs/size 变化自动失效；SQLite 使用 GROUP BY', async () => {
  const dir = fs.mkdtempSync(path.join(ROOT, 'tests', 'v155-perf-'))
  const stateFile = path.join(dir, 'panel-state.json')
  const cwd = path.join(dir, 'project')
  fs.mkdirSync(cwd, { recursive: true })
  const writeState = projectName => {
    fs.writeFileSync(stateFile, JSON.stringify({
      projects: [{ name: projectName, cwd, chats: [{ updatedAt: 1000, messages: Array.from({ length: 50 }, () => ({ text: 'not cached' })) }] }],
    }), 'utf8')
  }
  writeState('project')
  const provider = {
    id: 'claude',
    sessionIndex: { panelStateFile: () => stateFile },
    homeMetrics: { recentProject: { stateFiles: () => [stateFile], projectName: project => project.name } },
  }
  const queries = []
  const db = {
    exec(sql) {
      queries.push(sql)
      return []
    },
  }
  const originalReadFileSync = fs.readFileSync
  let stateReads = 0
  fs.readFileSync = function countedRead(file, ...args) {
    if (path.resolve(String(file)) === path.resolve(stateFile)) stateReads += 1
    return originalReadFileSync.call(this, file, ...args)
  }
  try {
    let projects = []
    for (let call = 0; call < 5; call += 1) {
      projects = await discoverKnownProjects({ userDataDir: dir, providers: [provider], db })
    }
    assert.equal(stateReads, 1, '未修改的 panel-state.json 五次发现只能 readFileSync 一次')
    assert.equal(projects.find(project => project.cwd === cwd)?.projectName, 'project')
    assert.ok(queries.length >= 1)
    assert.match(queries[0], /SELECT agent, cwd, MAX\(updated_at\) AS max_updated/)
    assert.match(queries[0], /GROUP BY agent, cwd/)
    assert.doesNotMatch(queries[0], /metadata_json|title_source|\*/)

    writeState('project-renamed-with-a-longer-name')
    projects = await discoverKnownProjects({ userDataDir: dir, providers: [provider], db })
    assert.equal(stateReads, 2, 'size/mtimeMs 变化后必须重读并重建轻量摘要')
    assert.equal(projects.find(project => project.cwd === cwd)?.projectName, 'project-renamed-with-a-longer-name')
  } finally {
    fs.readFileSync = originalReadFileSync
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
