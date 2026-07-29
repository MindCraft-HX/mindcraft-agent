'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')

const root = path.resolve(__dirname, '..')
const main = fs.readFileSync(path.join(root, 'src', 'Main.vue'), 'utf8')
const shell = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'WorkbenchShell.vue'), 'utf8')
const flag = fs.readFileSync(path.join(root, 'src', 'workbench', 'workbenchFeatureFlag.mjs'), 'utf8')

test('the stable routed UI is preserved verbatim as the default surface', () => {
  assert.match(main, /<router-view v-if="!workbenchUiEnabled \|\| !onWorkbenchRoute" v-slot="\{ Component \}">/)
  assert.match(main, /<keep-alive :include="\['codeHub', 'mdViewer', 'chat'\]">/)
})

test('the Workbench shell is mounted only behind the build-time flag', () => {
  // 模板：flag 关闭时整块不渲染；路由不在三元组时仍回落 router-view
  assert.match(main, /<WorkbenchShell v-if="workbenchUiEnabled" :visible="onWorkbenchRoute" \/>/)
  assert.match(main, /const workbenchUiEnabled = isWorkbenchUiEnabled\(\)/)
  assert.match(main, /const onWorkbenchRoute = computed\(\(\) => isWorkbenchRoutePath\(route\.path\)\)/)
})

test('the workbench UI flag defaults to off and is build-time only', () => {
  assert.match(flag, /defaultValue:\s*false/)
  assert.match(flag, /VITE_WORKBENCH_UI/)
  // flag 纪律（设计 10.0）：不经 localStorage / 运行时切换（注释中的否定性提及不算使用）
  assert.doesNotMatch(flag, /localStorage\.\w/)
})

test('business views mount only inside flag-gated item hosts, never in Main.vue', () => {
  // shell 自身不 import 业务视图——真实宿主隔离在 surface 组件中
  assert.doesNotMatch(shell, /import\s+.*(?:CodeHub|mdViewer|ChatView|DocumentItemView)/)
  // Main.vue 只挂 WorkbenchShell，不直接 import 任何业务视图
  assert.doesNotMatch(main, /import\s+.*(?:CodeHub|mdViewer|ChatView|DocumentItemView)/)

  // agent 真实宿主（P3-5b）：唯一 CodeHub 经 item host 挂载，external 单层 tab
  const agentSurface = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'AgentSurface.vue'), 'utf8')
  assert.match(agentSurface, /import \{ CodeHub \} from '@mindcraft\/agent'/)
  assert.match(agentSurface, /tab-presentation="external"/)
  assert.match(agentSurface, /createWorkbenchAdapter/)
  assert.match(agentSurface, /bindAdapter\(AGENT_ITEM_ID/)
  // item host 的 agent 类型映射到真实宿主
  const itemHost = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'WorkbenchItemHost.vue'), 'utf8')
  assert.match(itemHost, /agent: AgentSurface/)

  // chat 真实宿主（P3-5c）：唯一 ChatView 经 item host 挂载
  const chatSurface = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'ChatSurface.vue'), 'utf8')
  assert.match(chatSurface, /import \{ ChatView \} from '@mindcraft\/agent'/)
  assert.match(chatSurface, /createWorkbenchAdapter/)
  assert.match(chatSurface, /bindAdapter\(CHAT_ITEM_ID/)
  assert.match(itemHost, /chat: ChatSurface/)
})
