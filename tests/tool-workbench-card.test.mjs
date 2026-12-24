import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  WORKBENCH_CATEGORIES,
  buildWorkbenchDisplayBlocks,
  filterWorkbenchSteps,
  getMessageDiffStat,
  orderWorkbenchSteps,
  resolveWorkbenchViewState,
  stripShellCommandWrapper,
} from '../packages/agent/src/components/agentCommon/utils/toolWorkbenchModel.mjs'
import {
  DEFAULT_APP_PREFERENCES,
  normalizeAppPreferences,
} from '../packages/agent/src/settings/appPreferences.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8')

const { createRenderer, h, nextTick, reactive, ref, shallowReactive } = await import('vue')
const { checkStyle, loadSfc, translateWith, loadLocales } = await import('./helpers/sfc-ssr.mjs')

const locales = loadLocales()
const t = translateWith(locales, 'zh')
const appPrefs = reactive({
  toolWorkbenchSortOrder: 'desc',
  updates: [],
  async updatePreferences(patch) {
    Object.assign(this, patch)
    this.updates.push(patch)
    return this
  },
})

const { component: ToolWorkbenchCard, descriptor, filename } = loadSfc(
  'packages/agent/src/components/agentCommon/components/messages/ToolWorkbenchCard.vue',
  'tool-workbench-card-test',
  {
    '../ToolIcon.vue': {
      props: ['icon', 'size'],
      render() { return h('i', { class: 'tool-icon-stub' }, this.icon) },
    },
    '../../../../stores/useAppPreferencesStore.js': {
      useAppPreferencesStore: () => appPrefs,
    },
    'vue-i18n': {
      useI18n: () => ({ t }),
    },
    '../../utils/toolWorkbenchModel.mjs': {
      WORKBENCH_CATEGORIES,
      resolveWorkbenchViewState,
    },
  },
)
checkStyle(descriptor, filename, 'tool-workbench-card-test')

const MessageItemStub = {
  props: ['msg', 'stageMode'],
  render() {
    return h('div', {
      class: 'detail-stub',
      'data-detail-id': this.msg.id,
      'data-stage-mode': String(this.stageMode),
    }, `${this.msg.id}:${this.msg.text || ''}`)
  },
}

function tool(id, toolName, extra = {}) {
  return { id, role: 'tool', toolName, status: 'done', ...extra }
}

function requiredProps(block) {
  const noop = () => ''
  const bool = () => false
  return {
    block,
    messageItemComponent: MessageItemStub,
    toolIcon: noop,
    toolLabel: noop,
    isWriteTool: bool,
    isEditTool: bool,
    isBashTool: bool,
    isReadTool: bool,
  }
}

function walkNodes(node, out = []) {
  if (!node) return out
  out.push(node)
  for (const child of node.children || []) walkNodes(child, out)
  return out
}

function matches(node, selector) {
  if (!node?.props) return false
  if (selector.startsWith('.')) return JSON.stringify(node.props.class || '').includes(selector.slice(1))
  const attr = selector.match(/^\[([^=]+)="([^"]*)"\]$/)
  return Boolean(attr && String(node.props[attr[1]] ?? '') === attr[2])
}

function nodeText(node) {
  if (!node) return ''
  return `${node.text || ''}${(node.children || []).map(nodeText).join('')}`.replace(/\s+/g, ' ').trim()
}

class NodeWrapper {
  constructor(node) { this.node = node }
  exists() { return Boolean(this.node) }
  attributes(name) { return this.node?.props?.[name] }
  text() { return nodeText(this.node) }
  async trigger(name) {
    const key = `on${name.charAt(0).toUpperCase()}${name.slice(1)}`
    const handler = this.node?.props?.[key]
    assert.equal(typeof handler, 'function', `缺少事件 ${key}`)
    await handler({ stopPropagation() {}, preventDefault() {} })
    await nextTick()
  }
}

function mountCard(block) {
  appPrefs.toolWorkbenchSortOrder = 'desc'
  appPrefs.updates = []
  const hostProps = shallowReactive(requiredProps(block))
  const renderer = createRenderer({
    createElement: tag => {
      const el = {
        tag,
        children: [],
        props: {},
        dataset: {},
        text: '',
        innerHTML: '',
        parent: null,
        offsetTop: 0,
        offsetHeight: 29,
        clientHeight: 232,
        scrollTop: 0,
      }
      el.querySelectorAll = selector => walkNodes(el).filter(node => node !== el && matches(node, selector))
      return el
    },
    createText: text => ({ text: String(text ?? ''), children: [], props: {}, parent: null }),
    createComment: text => ({ comment: text, children: [], props: {}, parent: null }),
    setText: (node, text) => { node.text = String(text ?? '') },
    setElementText: (node, text) => { node.text = String(text ?? '') },
    insert: (child, parent, anchor) => {
      if (!parent?.children) return
      child.parent = parent
      const currentIndex = parent.children.indexOf(child)
      if (currentIndex >= 0) parent.children.splice(currentIndex, 1)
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
      else {
        el.props[key] = next
        if (key.startsWith('data-')) {
          const dataKey = key.slice(5).replace(/-([a-z])/g, (_, char) => char.toUpperCase())
          el.dataset[dataKey] = String(next ?? '')
        }
      }
    },
    parentNode: node => node?.parent || null,
    nextSibling: node => {
      const siblings = node?.parent?.children
      const index = siblings ? siblings.indexOf(node) : -1
      return index >= 0 ? siblings[index + 1] || null : null
    },
  })
  const root = { tag: 'root', children: [], props: {} }
  const cardRef = ref(null)
  const app = renderer.createApp({ render: () => h(ToolWorkbenchCard, { ...hostProps, ref: cardRef }) })
  app.config.globalProperties.$t = t
  app.mount(root)
  return {
    findAll(selector) { return walkNodes(root).filter(node => matches(node, selector)).map(node => new NodeWrapper(node)) },
    find(selector) { return new NodeWrapper(walkNodes(root).find(node => matches(node, selector)) || null) },
    get(selector) {
      const found = this.find(selector)
      assert.equal(found.exists(), true, `找不到 ${selector}`)
      return found
    },
    async setProps(patch) { Object.assign(hostProps, patch); await nextTick() },
    async revealStep(messageId) {
      const revealed = cardRef.value?.revealStep?.(messageId) || false
      await nextTick()
      return revealed
    },
    unmount() { app.unmount() },
  }
}

function onlyWorkbench(messages, opts = {}) {
  const blocks = buildWorkbenchDisplayBlocks(messages, opts)
  assert.equal(blocks.length, 1)
  assert.equal(blocks[0].kind, 'workbench')
  return blocks[0]
}

test('连续底层工具聚合，高层沟通/协作/决策/错误严格独立切组，思考并入相邻工具', () => {
  const messages = [
    { id: 'u', role: 'user', text: 'start' },
    tool('read-1', 'Read', { filePath: 'src/a.vue' }),
    tool('grep-1', 'Grep', { text: '{"pattern":"md-table"}' }),
    tool('edit-1', 'Edit', { filePath: 'src/a.vue' }),
    tool('cmd-1', 'Bash', { bashCmd: 'npm run build' }),
    tool('think', 'thinking', { text: 'analysis' }),
    tool('read-2', 'Read'),
    tool('orch', 'orchestrate_send', {
      rawType: 'mcp_tool_call',
      serverName: 'mindcraft-orchestrator',
      mcpToolName: 'orchestrate_send',
    }),
    tool('write-1', 'Write'),
    tool('agent', 'Agent'),
    tool('cmd-2', 'Bash'),
    tool('plan', 'EnterPlanMode'),
    tool('glob', 'Glob'),
    tool('question', 'AskUserQuestion'),
    tool('read-3', 'Read'),
    tool('api-error', 'error', { toolError: 'HTTP 500' }),
    tool('other', 'mcp__vendor__lookup'),
    tool('todo', 'TaskUpdate'),
    { id: 'assistant', role: 'assistant', text: 'done' },
  ]
  const blocks = buildWorkbenchDisplayBlocks(messages)
  assert.deepEqual(blocks.map(block => block.kind), [
    'single', 'workbench',
    'single', 'workbench',
    'single', 'workbench',
    'single', 'workbench',
    'single', 'workbench',
    'single', 'workbench', 'single',
  ])
  assert.deepEqual(blocks[1].steps.map(step => step.id), ['read-1', 'grep-1', 'edit-1', 'cmd-1', 'think', 'read-2'])
  assert.deepEqual(blocks[1].steps.map(step => step.stepNumber), [1, 2, 3, 4, 5, 6])
  assert.equal(blocks[1].actionCount, 5)
  assert.equal(blocks[1].thinkCount, 1)
  assert.equal(blocks[1].steps[4].cat, 'think')
  assert.equal(blocks[1].steps[1].shortLabel, '"md-table"')
  assert.equal(blocks[1].steps[3].shortLabel, 'npm run build')
  assert.equal(blocks[3].steps.length, 1, '单条底层操作也使用工作台')
  assert.equal(blocks[11].steps[0].cat, 'other')
  assert.equal(blocks[11].steps[1].cat, 'other')
  assert.equal(blocks.at(-1).msg.id, 'assistant')
})

test('两句正式发言间的命令与中间思考合并为一个工作台并提供 think 筛选', () => {
  const messages = [
    { id: 'before', role: 'assistant', text: '我先查接口。' },
    tool('cmd-1', 'Bash', { bashCmd: 'node inspect-1.cjs' }),
    tool('think-1', 'thinking', { text: '  先看第一条日志。  \n再核对返回码。' }),
    tool('cmd-2', 'Bash', { bashCmd: 'node inspect-2.cjs' }),
    tool('think-2', 'thinking', { text: '第二段思考' }),
    tool('cmd-3', 'Bash', { bashCmd: 'node inspect-3.cjs' }),
    { id: 'after', role: 'assistant', text: '原因找到了。' },
  ]
  const blocks = buildWorkbenchDisplayBlocks(messages)
  assert.deepEqual(blocks.map(block => block.kind), ['single', 'workbench', 'single'])
  const workbench = blocks[1]
  assert.deepEqual(workbench.steps.map(step => step.id), ['cmd-1', 'think-1', 'cmd-2', 'think-2', 'cmd-3'])
  assert.equal(workbench.actionCount, 3)
  assert.equal(workbench.thinkCount, 2)
  assert.deepEqual(workbench.counts, { all: 5, think: 2, read: 0, edit: 0, cmd: 3, other: 0 })
  assert.deepEqual(filterWorkbenchSteps(workbench, 'think').map(step => step.id), ['think-1', 'think-2'])
  assert.equal(workbench.steps[1].shortLabel, '先看第一条日志。')
  assert.equal(workbench.steps[1].fullLabel, '先看第一条日志。 再核对返回码。')
  assert.deepEqual(WORKBENCH_CATEGORIES, ['all', 'think', 'read', 'edit', 'cmd', 'other'])
})

test('单独纯思考保持轻量 single，连续多段纯思考才合并', () => {
  const thought = tool('thought-only', 'thinking', { text: '单独一段推理' })
  const blocks = buildWorkbenchDisplayBlocks([
    { id: 'before', role: 'assistant', text: 'before' },
    thought,
    { id: 'after', role: 'assistant', text: 'after' },
  ])
  assert.deepEqual(blocks.map(block => block.kind), ['single', 'single', 'single'])
  assert.equal(blocks[1].msg, thought)

  const multi = onlyWorkbench([
    tool('thought-1', 'thinking', { text: '第一段' }),
    tool('thought-2', 'thinking', { text: '第二段' }),
  ])
  assert.equal(multi.actionCount, 0)
  assert.equal(multi.thinkCount, 2)
  assert.deepEqual(multi.steps.map(step => step.cat), ['think', 'think'])
})

test('stripShellCommandWrapper 剥离 PowerShell/CMD/POSIX 外壳并保留有效首行', () => {
  const cases = [
    [
      String.raw`"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "Get-Content app.log"`,
      'Get-Content app.log',
    ],
    [
      String.raw`"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "Write-Output \"ok\""`,
      'Write-Output "ok"',
    ],
    ["powershell.exe -NoProfile -Command 'Get-Item package.json'", 'Get-Item package.json'],
    ['pwsh -c "curl -s http://localhost:3000"', 'curl -s http://localhost:3000'],
    [String.raw`"C:\Windows\System32\cmd.exe" /d /s /c "dir C:\logs"`, String.raw`dir C:\logs`],
    ["cmd /c 'echo ready'", 'echo ready'],
    ['/bin/zsh -lc "curl -s http://localhost:3000\nprintf ignored"', 'curl -s http://localhost:3000'],
    ["/bin/bash -c 'printf ready'", 'printf ready'],
    ['sh -c "pwd"', 'pwd'],
    ['npm test\nnpm run build', 'npm test'],
  ]
  for (const [raw, expected] of cases) assert.equal(stripShellCommandWrapper(raw), expected, raw)

  const wrapped = onlyWorkbench([tool('wrapped', 'Bash', {
    bashCmd: 'powershell.exe -NoProfile -Command "Get-Content app.log"',
  })])
  assert.equal(wrapped.steps[0].shortLabel, 'Get-Content app.log')
  assert.equal(wrapped.steps[0].fullLabel, 'powershell.exe -NoProfile -Command "Get-Content app.log"')
})

test('Claude 原生 Task / LS / WebSearch 名称保持子智能体独立与读搜分类', () => {
  const blocks = buildWorkbenchDisplayBlocks([
    tool('task', 'Task'),
    tool('ls', 'LS'),
    tool('web', 'WebSearch'),
  ])
  assert.deepEqual(blocks.map(block => block.kind), ['single', 'workbench'])
  assert.deepEqual(blocks[1].steps.map(step => step.cat), ['read', 'read'])
})

test('四家全部子代理与多代理工具均为一级 single 卡片，不进入工具工作台', () => {
  const toolNames = [
    'Agent', 'Task', 'SendMessage', 'TaskOutput', 'TeamCreate',
    'multi_agent_v1', 'spawn_agent', 'send_input', 'wait', 'close_agent', 'resume_agent',
    'invoke_subagent', 'define_subagent', 'manage_subagents', 'send_message', 'swarm', 'run_workflow',
    'subagent', 'dispatch_subagent',
  ]
  const blocks = buildWorkbenchDisplayBlocks(toolNames.map((name, index) => tool(`subagent-${index}`, name)))
  assert.equal(blocks.length, toolNames.length)
  assert.deepEqual(blocks.map(block => block.kind), toolNames.map(() => 'single'))
  assert.deepEqual(blocks.map(block => block.msg.toolName), toolNames)
})

test('edit Diff 统计、整组汇总、多文件标签与完整命令提取', () => {
  const edit = tool('edit', 'Edit', {
    filePath: 'src/components/DocumentItemView.vue',
    diffLines: [
      { type: 'hunk', add: ['a', 'b'], del: ['old'] },
      { type: 'add', text: 'c' },
      { type: 'del', text: 'old-2' },
    ],
  })
  const change = tool('change', 'file_change', {
    rawType: 'file_change',
    filePath: 'src/one.vue\nsrc/two.vue',
    _fileChanges: [
      { path: 'src/one.vue', unified_diff: '@@ -1 +1 @@\n-old\n+new\n+next' },
      { path: 'src/two.vue', diffLines: [{ type: 'hunk', add: ['x'], del: [] }] },
    ],
  })
  const command = tool('cmd', 'run_command', { input: { command: '  npm run test\nnpm run build  ' } })
  const block = onlyWorkbench([edit, change, command])
  assert.deepEqual(block.steps[0].diffStat, { added: 3, deleted: 2 })
  assert.deepEqual(block.steps[1].diffStat, { added: 3, deleted: 1 })
  assert.equal(block.totalAdded, 6)
  assert.equal(block.totalDeleted, 3)
  assert.equal(block.steps[0].shortLabel, 'DocumentItemView.vue')
  assert.equal(block.steps[1].shortLabel, 'one.vue +1')
  assert.equal(block.steps[1].fullLabel, 'src/one.vue\nsrc/two.vue')
  assert.equal(block.steps[1].openPath, 'src/one.vue')
  assert.equal(block.steps[2].shortLabel, 'npm run test')
  assert.equal(block.steps[2].fullLabel, 'npm run test\nnpm run build')
  assert.deepEqual(getMessageDiffStat(tool('read', 'Read', { diffLines: ['+ignored'] })), null)
})

test('文件变更打开路径优先重命名目标，删除-only 步骤不提供无效入口', () => {
  const renamed = onlyWorkbench([
    tool('rename', 'file_change', {
      rawType: 'file_change',
      filePath: 'src/old.vue',
      _fileChanges: [{ kind: 'rename', path: 'src/old.vue', move_path: 'src/new.vue' }],
    }),
    tool('delete', 'file_change', {
      rawType: 'file_change',
      filePath: 'src/deleted.vue',
      _fileChanges: [{ kind: 'delete', path: 'src/deleted.vue' }],
    }),
  ])
  assert.equal(renamed.steps[0].openPath, 'src/new.vue')
  assert.equal(renamed.steps[1].openPath, '')
})

test('运行态自动跟拍最新步，追加独立消息后默认收起；pending 强制展开', () => {
  const running = onlyWorkbench([
    tool('s1', 'Read', { status: 'done' }),
    tool('s2', 'Bash', { status: 'running', bashCmd: 'npm test' }),
  ])
  let view = resolveWorkbenchViewState(running)
  assert.equal(view.stageVisible, true)
  assert.equal(view.directoryVisible, false)
  assert.equal(view.activeStep.id, 's2')

  const done = buildWorkbenchDisplayBlocks([
    tool('s1', 'Read'),
    tool('s2', 'Bash'),
    { id: 'a', role: 'assistant', text: 'finished' },
  ])[0]
  view = resolveWorkbenchViewState(done)
  assert.equal(done.isGroupLive, false)
  assert.equal(view.stageVisible, false)
  assert.equal(view.activeStep, null, '收起态不挂载详情')

  const pending = onlyWorkbench([
    tool('s1', 'Read'),
    tool('approval', 'Bash', { status: 'pending' }),
  ])
  view = resolveWorkbenchViewState(pending, { manuallyCollapsed: true })
  assert.equal(view.stageVisible, true)
  assert.equal(view.activeStep.id, 'approval')

  view = resolveWorkbenchViewState(pending, { drawerOpen: true, category: 'read' })
  assert.equal(view.category, 'all', '待授权优先时目录不得过滤掉授权步骤')
  assert.equal(view.activeStep.id, 'approval')
  assert.ok(view.filteredSteps.some(step => step.id === 'approval'))

  const awaiting = onlyWorkbench([tool('last', 'Read')], { thinking: true })
  assert.equal(awaiting.isGroupLive, true)
})

test('双栏目录默认倒序且真实编号不变，筛选/历史锁定/回到最新语义正确', () => {
  const block = onlyWorkbench([
    tool('r1', 'Read', { status: 'done' }),
    tool('e2', 'Edit', { status: 'done', diffLines: [{ type: 'add' }] }),
    tool('c3', 'Bash', { status: 'running' }),
  ])
  let view = resolveWorkbenchViewState(block, { drawerOpen: true })
  assert.deepEqual(view.orderedSteps.map(step => step.stepNumber), [3, 2, 1])
  assert.equal(view.activeStep.id, 'c3')
  assert.deepEqual(orderWorkbenchSteps(block.steps, 'asc').map(step => step.stepNumber), [1, 2, 3])
  assert.deepEqual(filterWorkbenchSteps(block, 'edit').map(step => step.id), ['e2'])

  view = resolveWorkbenchViewState(block, {
    drawerOpen: true,
    category: 'edit',
  })
  assert.deepEqual(view.filteredSteps.map(step => step.id), ['e2'])
  assert.equal(view.activeStep.id, 'e2')

  view = resolveWorkbenchViewState(block, {
    drawerOpen: true,
    selectedStepId: 'r1',
    userPinnedStepId: 'r1',
  })
  assert.equal(view.activeStep.id, 'r1')
  assert.equal(view.showBackToLatest, true)
  assert.equal(view.isFollowingLatest, false)

  view = resolveWorkbenchViewState(block, { drawerOpen: true })
  assert.equal(view.activeStep.id, 'c3')
  assert.equal(view.showBackToLatest, false)
})

test('classic 回退逐行投影，不改变任何消息引用', () => {
  const messages = [
    tool('r', 'Read'),
    tool('e', 'Edit'),
    { id: 'a', role: 'assistant', text: 'ok' },
  ]
  const blocks = buildWorkbenchDisplayBlocks(messages, { toolDisplayMode: 'classic' })
  assert.deepEqual(blocks.map(block => block.kind), ['single', 'single', 'single'])
  assert.deepEqual(blocks.map(block => block.msg), messages)
})

test('组件运行中只挂载一个详情并自动接替，锁定历史后不被新步骤抢走', async () => {
  const initial = onlyWorkbench([
    tool('s1', 'Read', { text: 'one' }),
    tool('s2', 'Edit', { status: 'running', text: 'two' }),
  ])
  const wrapper = mountCard(initial)
  assert.equal(wrapper.findAll('.detail-stub').length, 1)
  assert.equal(wrapper.find('.detail-stub').attributes('data-detail-id'), 's2')
  assert.equal(wrapper.find('.detail-stub').attributes('data-stage-mode'), 'true')

  const next = onlyWorkbench([
    tool('s1', 'Read'),
    tool('s2', 'Edit'),
    tool('s3', 'Bash', { status: 'running', text: 'three' }),
  ])
  await wrapper.setProps({ block: next })
  assert.equal(wrapper.findAll('.detail-stub').length, 1)
  assert.equal(wrapper.find('.detail-stub').attributes('data-detail-id'), 's3')

  await wrapper.get('[data-testid="workbench-expand"]').trigger('click')
  assert.equal(wrapper.find('[data-testid="workbench-split-drawer"]').exists(), true)
  await wrapper.get('[data-step-id="s1"]').trigger('click')
  assert.equal(wrapper.find('.detail-stub').attributes('data-detail-id'), 's1')
  assert.equal(wrapper.find('[data-testid="workbench-back-to-latest"]').exists(), true)

  const fourth = onlyWorkbench([
    tool('s1', 'Read'), tool('s2', 'Edit'), tool('s3', 'Bash'),
    tool('s4', 'Grep', { status: 'running' }),
  ])
  await wrapper.setProps({ block: fourth })
  assert.equal(wrapper.find('.detail-stub').attributes('data-detail-id'), 's1')
  assert.equal(wrapper.findAll('.detail-stub').length, 1)

  await wrapper.get('[data-testid="workbench-back-to-latest"]').trigger('click')
  assert.equal(wrapper.find('.detail-stub').attributes('data-detail-id'), 's4')
  wrapper.unmount()
})

test('组件完成默认 0 详情，展开后分类直达最新修改；pending 强制恢复舞台', async () => {
  const done = onlyWorkbench([
    tool('r1', 'Read'),
    tool('e2', 'Edit', { filePath: 'src/first.vue' }),
    tool('e3', 'Edit', { filePath: 'src/latest.vue' }),
  ])
  const wrapper = mountCard(done)
  assert.equal(wrapper.findAll('.detail-stub').length, 0)
  assert.match(wrapper.get('.wb-summary-title').text(), /已完成 3 项操作/)

  await wrapper.get('[data-testid="workbench-category-edit"]').trigger('click')
  assert.equal(wrapper.findAll('.detail-stub').length, 1)
  assert.equal(wrapper.find('.detail-stub').attributes('data-detail-id'), 'e3')
  assert.deepEqual(wrapper.findAll('.wb-step-item').map(node => node.attributes('data-step-id')), ['e3', 'e2'])

  await wrapper.get('[data-testid="workbench-category-edit"]').trigger('click')
  assert.equal(wrapper.findAll('.detail-stub').length, 0)

  const pending = onlyWorkbench([
    tool('r1', 'Read'),
    tool('e2', 'Edit'),
    tool('p3', 'Bash', { status: 'pending', permDesc: 'allow test' }),
  ])
  await wrapper.setProps({ block: pending })
  assert.equal(wrapper.find('.detail-stub').attributes('data-detail-id'), 'p3')
  assert.equal(wrapper.findAll('.detail-stub').length, 1)
  assert.equal(wrapper.find('[data-testid="workbench-collapse"]').exists(), false, '待授权单舞台不可被收起到隐藏审批')
  wrapper.unmount()
})

test('单工具完成态使用清爽摘要并隐藏分类胶囊，混合思考标题与舞台完整', async () => {
  const single = mountCard(onlyWorkbench([
    tool('single-cmd', 'Bash', { bashCmd: 'powershell.exe -Command "Get-Content app.log"' }),
  ]))
  const singleTitle = single.get('.wb-summary-title').text()
  assert.match(singleTitle, /执行命令/)
  assert.match(singleTitle, /Get-Content app\.log/)
  assert.doesNotMatch(singleTitle, /已完成 1 项操作/)
  assert.equal(single.findAll('.wb-cat-pill').length, 0)
  assert.equal(single.findAll('.wb-summary-tool-icon').length, 1)
  assert.match(single.get('[data-testid="workbench-expand"]').text(), /展开/)
  single.unmount()

  const wrapper = mountCard(onlyWorkbench([
    tool('mixed-cmd-1', 'Bash', { bashCmd: 'node one.cjs' }),
    tool('mixed-think', 'thinking', { text: '完整思考正文\n第二行' }),
    tool('mixed-cmd-2', 'Bash', { bashCmd: 'node two.cjs' }),
  ]))
  assert.equal(wrapper.get('.wb-summary-title').text(), '已完成 2 项操作 · 1 段思考')
  assert.equal(wrapper.get('[data-testid="workbench-category-think"]').text(), '思考 1')
  await wrapper.get('[data-testid="workbench-category-think"]').trigger('click')
  assert.equal(wrapper.find('.detail-stub').attributes('data-detail-id'), 'mixed-think')
  assert.equal(wrapper.find('.detail-stub').attributes('data-stage-mode'), 'true')
  assert.match(wrapper.get('.detail-stub').text(), /完整思考正文 第二行/)

  const running = onlyWorkbench([
    tool('mixed-cmd-1', 'Bash', { bashCmd: 'node one.cjs' }),
    tool('mixed-think', 'thinking', { status: 'running', text: '推理中' }),
  ])
  await wrapper.setProps({ block: running })
  assert.equal(wrapper.get('.wb-summary-title').text(), '正在思考 · 已执行 1 项操作')
  wrapper.unmount()

  for (const relative of [
    'packages/agent/src/components/agentCommon/components/messages/ToolMessageCard.vue',
    'packages/agent/src/components/claudeCode/components/messages/ToolMessageCard.vue',
  ]) {
    const source = read(relative)
    assert.match(source, /if \(props\.stageMode\) return true/)
    assert.match(source, /if \(kind === 'think'\) return ToolThinking/)
  }
})

test('运行中双栏收起后回到单舞台，再次收起才隐藏详情', async () => {
  const block = onlyWorkbench([
    tool('r1', 'Read'),
    tool('c2', 'Bash', { status: 'running' }),
  ])
  const wrapper = mountCard(block)
  await wrapper.get('[data-testid="workbench-expand"]').trigger('click')
  assert.equal(wrapper.find('[data-testid="workbench-split-drawer"]').exists(), true)

  await wrapper.get('[data-testid="workbench-collapse"]').trigger('click')
  assert.equal(wrapper.find('[data-testid="workbench-split-drawer"]').exists(), false)
  assert.equal(wrapper.findAll('.detail-stub').length, 1)
  assert.equal(wrapper.find('.detail-stub').attributes('data-detail-id'), 'c2')

  await wrapper.get('[data-testid="workbench-collapse"]').trigger('click')
  assert.equal(wrapper.findAll('.detail-stub').length, 0)
  wrapper.unmount()
})

test('组内锚点 reveal 会展开双栏并选中目标步骤', async () => {
  const block = onlyWorkbench([
    tool('r1', 'Read'),
    tool('e2', 'Edit'),
    tool('c3', 'Bash'),
  ])
  const wrapper = mountCard(block)
  assert.equal(wrapper.findAll('.detail-stub').length, 0)
  assert.equal(await wrapper.revealStep('e2'), true)
  assert.equal(wrapper.find('[data-testid="workbench-split-drawer"]').exists(), true)
  assert.equal(wrapper.find('.detail-stub').attributes('data-detail-id'), 'e2')
  assert.equal(await wrapper.revealStep('missing'), false)

  const messageList = read('packages/agent/src/components/agentCommon/components/messages/MessageList.vue')
  const shell = read('packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue')
  assert.match(messageList, /defineExpose\(\{ revealMessage \}\)/)
  assert.match(messageList, /revealStep\?\.\(normalizedId\)/)
  assert.match(shell, /messageListRef\.value\?\.revealMessage\?\.\(messageId\)/)
  wrapper.unmount()
})

test('排序按钮实时切换正序并调用偏好持久化，步骤编号保持真实时间序', async () => {
  const block = onlyWorkbench([
    tool('r1', 'Read'),
    tool('e2', 'Edit'),
    tool('c3', 'Bash'),
  ])
  const wrapper = mountCard(block)
  await wrapper.get('[data-testid="workbench-expand"]').trigger('click')
  assert.deepEqual(wrapper.findAll('.wb-step-number').map(node => node.text()), ['#3', '#2', '#1'])

  await wrapper.get('[data-testid="workbench-sort-toggle"]').trigger('click')
  await nextTick()
  assert.equal(appPrefs.toolWorkbenchSortOrder, 'asc')
  assert.deepEqual(appPrefs.updates, [{ toolWorkbenchSortOrder: 'asc' }])
  assert.deepEqual(wrapper.findAll('.wb-step-number').map(node => node.text()), ['#1', '#2', '#3'])
  assert.equal(wrapper.find('.detail-stub').attributes('data-detail-id'), 'c3', '排序不抢走最新选中步骤')

  await wrapper.get('[data-testid="workbench-sort-toggle"]').trigger('click')
  assert.deepEqual(appPrefs.updates.at(-1), { toolWorkbenchSortOrder: 'desc' })
  wrapper.unmount()
})

test('舞台文件入口复用 agent-file-link 文档打开通道', async () => {
  const previousWindow = globalThis.window
  const calls = []
  globalThis.window = {
    electronAPI: { openMdWin: payload => calls.push(payload) },
  }
  const wrapper = mountCard(onlyWorkbench([
    tool('read-doc', 'Read', { filePath: 'docs/guide.md', readContent: '# Guide' }),
  ]))
  try {
    await wrapper.get('[data-testid="workbench-expand"]').trigger('click')
    await wrapper.get('.wb-open-doc').trigger('click')
    assert.deepEqual(calls, [{
      filePath: 'docs/guide.md',
      content: '# Guide',
      source: 'agent-file-link',
    }])
  } finally {
    wrapper.unmount()
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
})

test('31px 对话轴线、紧凑微卡片与舞台思考展开样式契约', () => {
  const messageList = read('packages/agent/src/components/agentCommon/components/messages/MessageList.vue')
  assert.match(messageList, /\.msg-row\s*\{\s*padding:\s*3px 14px;/)
  assert.match(messageList, /\.thinking-row\s*\{[^}]*gap:\s*9px;[^}]*padding:\s*4px 14px;/)

  for (const relative of [
    'packages/agent/src/components/agentCommon/components/messages/AssistantMessageBubble.vue',
    'packages/agent/src/components/claudeCode/components/messages/AssistantMessageBubble.vue',
  ]) {
    const source = read(relative)
    assert.match(source, /\.msg-assistant\s*\{[^}]*padding:\s*2px 0;/, relative)
    assert.doesNotMatch(source, /\.msg-assistant\s*\{[^}]*padding:\s*2px 14px;/, relative)
  }

  for (const relative of [
    'packages/agent/src/components/agentCommon/components/messages/ToolMessageCard.vue',
    'packages/agent/src/components/claudeCode/components/messages/ToolMessageCard.vue',
    'packages/agent/src/components/agentCommon/components/messages/ToolWorkbenchCard.vue',
  ]) {
    const source = read(relative)
    const selector = relative.endsWith('ToolWorkbenchCard.vue') ? 'tool-workbench' : 'msg-tool'
    const body = source.match(new RegExp(`\\.${selector}\\s*\\{([^}]*)\\}`))?.[1] || ''
    if (selector === 'msg-tool') assert.match(body, /display:\s*block;/, relative)
    assert.match(body, /box-sizing:\s*border-box;/, relative)
    assert.match(body, /margin:\s*2px 0 2px 31px;/, relative)
    assert.match(body, /width:\s*calc\(100% - 31px\);/, relative)
    assert.match(body, /max-width:\s*960px;/, relative)
    assert.match(body, /border-radius:\s*7px;/, relative)
  }

  const workbench = read('packages/agent/src/components/agentCommon/components/messages/ToolWorkbenchCard.vue')
  assert.match(workbench, /\.tool-workbench::before\s*\{[^}]*width:\s*3px;/)
  assert.match(workbench, /\.wb-head\s*\{[^}]*min-height:\s*30px;[^}]*padding:\s*4px 10px;/)
  assert.match(workbench, /\.wb-cat-pill\s*\{[^}]*min-height:\s*20px;[^}]*padding:\s*0 7px;/)

  const system = read('packages/agent/src/components/agentCommon/components/messages/SystemMessageCard.vue')
  assert.match(system, /\.msg-system\s*\{[^}]*margin-left:\s*31px;/)
  assert.match(system, /\.compact-card\s*\{\s*margin:\s*4px 0 4px 31px;/)
  assert.match(system, /\.msg-system--listing\s*\{[^}]*margin:\s*4px 0 4px 31px;/)
  assert.match(system, /\.msg-system--diff\s*\{[^}]*margin:\s*8px 0 8px 31px;/)
})

test('新增偏好默认值/归一化、双语文档归属和 GPU 动画契约完整', () => {
  assert.equal(DEFAULT_APP_PREFERENCES.toolDisplayMode, 'workbench')
  assert.equal(DEFAULT_APP_PREFERENCES.toolWorkbenchSortOrder, 'desc')
  assert.deepEqual(normalizeAppPreferences({
    toolDisplayMode: 'classic',
    toolWorkbenchSortOrder: 'asc',
  }).toolDisplayMode, 'classic')
  const invalid = normalizeAppPreferences({ toolDisplayMode: 'bad', toolWorkbenchSortOrder: 'bad' })
  assert.equal(invalid.toolDisplayMode, 'workbench')
  assert.equal(invalid.toolWorkbenchSortOrder, 'desc')

  const collectKeys = (object, prefix = '', out = []) => {
    for (const [key, value] of Object.entries(object)) {
      const full = prefix ? `${prefix}.${key}` : key
      if (value && typeof value === 'object' && !Array.isArray(value)) collectKeys(value, full, out)
      else out.push(full)
    }
    return out.sort()
  }
  assert.deepEqual(collectKeys(locales.zh), collectKeys(locales.en))

  const ownership = read('tests/codehub-common-ownership.test.mjs')
  const migration = read('docs/codehub/migration-plan.md')
  for (const name of ['ToolWorkbenchCard.vue', 'toolWorkbenchModel.mjs']) {
    assert.ok(ownership.includes(`'${name}'`), `${name} 未登记 PUBLIC_MANIFEST`)
    assert.ok(migration.includes(name), `${name} 未登记 migration-plan`)
  }

  const css = descriptor.styles.map(style => style.content).join('\n')
  assert.doesNotMatch(css, /\.wb-open-doc\s*\{\s*display:\s*none/, '窄屏也必须保留文档入口')
  const keyframes = [...css.matchAll(/@keyframes[^{]+\{([\s\S]*?)\n\}/g)].map(match => match[1])
  assert.ok(keyframes.length > 0)
  for (const body of keyframes) {
    assert.doesNotMatch(body, /(?:box-shadow|background(?:-color)?)\s*:/)
    assert.match(body, /opacity\s*:/)
  }
})
