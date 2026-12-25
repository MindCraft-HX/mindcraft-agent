'use strict'

// 会话编排 P1 渲染端/接线契约测试：源码切片断言（与 agent-lifecycle-
// characterization 同族）。锁定的不是实现细节，而是编排链路的关键接线点：
//   1. codex 渲染端必须处理 _orchestrated user 消息（否则合成气泡被丢弃）
//   2. 双 provider 渲染端必须注册 ORCHESTRATE_ENSURE_SESSION 预激活监听
//   3. 程序化入口必须先发 ensure 再发 user 气泡（webContents.send 保序依赖）
//   4. preload 必须暴露面板三件套 + ensure 监听，且 off* 清理覆盖
//   5. 主进程共享入口注册面板 IPC，且面板 send/stop 必须经 orchestrator 分发
// 契约见 docs/session-orchestration.md。

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

test('codex 渲染端：_orchestrated user 消息有渲染分支（不被 unhandled 丢弃）', () => {
  const src = read('packages/agent/src/components/codeX/composables/useCodexAgentStream.js')
  assert.match(src, /msg\.type === 'user' && msg\._orchestrated/, 'codex onAgentMessage 必须显式处理编排 user 消息')
  assert.match(src, /orchestratedBy/, 'codex 推送 user 消息必须带 orchestratedBy 标识')
})

test('claude 渲染端：_orchestrated user 消息有渲染分支', () => {
  const src = read('packages/agent/src/components/claudeCode/composables/useClaudeAgentStream.js')
  assert.match(src, /msg\._orchestrated/, 'claude onAgentMessage 必须处理 _orchestrated user 消息')
  assert.match(src, /orchestratedBy/)
})

test('双 provider 渲染端：注册 ORCHESTRATE_ENSURE_SESSION 预激活监听并物化 chat', () => {
  // Claude 经共用壳：profile.ipc 走 preload 桥，壳监听并物化 chat，shellAdapters 恢复态补 _pendingSessionBinding=false。
  {
    const wrapper = read('packages/agent/src/components/claudeCode/index.vue')
    assert.match(wrapper, /<CliAgentPanelShell/)
    const profile = read('packages/agent/src/components/claudeCode/panelProfile.mjs')
    assert.match(profile, /onOrchestrateEnsureSession:\s*'onClaudeOrchestrateEnsureSession'/)
    const adapters = read('packages/agent/src/components/claudeCode/shellAdapters.mjs')
    assert.match(adapters, /chat\._pendingSessionBinding = false/)
  }
  // CodeX 经共用壳：profile.ipc.onOrchestrateEnsureSession 走 preload 桥，壳物化 chat 后由
  // shellAdapters 的 makeRestoredChat 包装补齐 Codex 字段（编排 summary 无 resumeAllowed=false → 可恢复）。
  const shell = read('packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue')
  assert.match(shell, /listen\('onOrchestrateEnsureSession', onOrchestrateEnsureSession\)/)
  assert.match(shell, /async function onOrchestrateEnsureSession\(data\)/)
  const codexProfile = read('packages/agent/src/components/codeX/panelProfile.mjs')
  assert.match(codexProfile, /onOrchestrateEnsureSession:\s*'onCodexOrchestrateEnsureSession'/)
  const adapters = read('packages/agent/src/components/codeX/shellAdapters.mjs')
  assert.match(adapters, /summary\s*\?\s*summary\.resumeAllowed !== false/)
  assert.match(adapters, /c\._resumeAllowed !== false/)
})

test('程序化入口：先发 ensure（保序），再发 _orchestrated 气泡，再执行 query', () => {
  for (const [file, channelConst] of [
    ['packages/agent/electron/claudeAgent.js', 'CLAUDE_CHANNELS.ORCHESTRATE_ENSURE_SESSION'],
    ['packages/agent/electron/codexAgent.js', 'CODEX_CHANNELS.ORCHESTRATE_ENSURE_SESSION'],
  ]) {
    const src = read(file)
    const ensureIdx = src.indexOf(channelConst)
    const bubbleIdx = src.indexOf('_orchestrated: { by: payload._orchestration?.by')
    // beta.36：query 调用带 imagePaths→images 形状转换后的 payload（不再原样透传）
    const queryRe = new RegExp('return handle' + (file.includes('claude') ? 'Claude' : 'Codex') + 'AgentQuery\\(\\{ sender \\}, \\{ \\.\\.\\.payload, images')
    const queryIdx = src.search(queryRe)
    assert.ok(ensureIdx > 0, `${file} 必须发送 ${channelConst}`)
    assert.ok(bubbleIdx > 0, `${file} 必须发送 _orchestrated user 气泡`)
    assert.ok(queryIdx > 0, `${file} 必须执行程序化 query`)
    assert.ok(ensureIdx < bubbleIdx && bubbleIdx < queryIdx, `${file} ensure → 气泡 → query 顺序不可颠倒`)
  }
})

test('自动完成汇报：四家 IPC 与三条渲染链保留 report 标记和完整文本', () => {
  for (const file of [
    'packages/agent/electron/claudeAgent.js',
    'packages/agent/electron/codexAgent.js',
    'packages/agent/electron/codebuddyAgent.js',
    'packages/agent/electron/antigravityAgent.js',
  ]) {
    const src = read(file)
    assert.match(src, /_orchestrated:\s*\{\s*by:[^}]+report:\s*payload\??\._orchestration\?\.report === true/,
      `${file} 必须把 report 元数据交给渲染端`)
    assert.match(src, /content:\s*\[\{\s*type:\s*'text',\s*text:\s*String\(payload\.prompt\)\s*\}\]/,
      `${file} 必须发送未截断的完整 prompt`)
  }
  for (const file of [
    'packages/agent/src/components/claudeCode/composables/useClaudeAgentStream.js',
    'packages/agent/src/components/codeX/composables/useCodexAgentStream.js',
    'packages/agent/src/components/agentCommon/composables/createAgentStreamComposable.mjs',
  ]) {
    const src = read(file)
    assert.match(src, /orchestrationReport:\s*msg\._orchestrated\?\.report === true/, file)
  }
})

test('跨项目/跨窗口编排：活动项目登记目标 sender，后台扫描不得抢路由', () => {
  for (const [file, channelConst, preloadApi] of [
    ['packages/agent/electron/claudeAgent.js', 'CLAUDE_CHANNELS.ORCHESTRATE_ACTIVE_PROJECT', 'claudeOrchestratorNoteActiveProject'],
    ['packages/agent/electron/codexAgent.js', 'CODEX_CHANNELS.ORCHESTRATE_ACTIVE_PROJECT', 'codexOrchestratorNoteActiveProject'],
  ]) {
    const src = read(file)
    assert.match(src, /createOrchestratorSenderRouter/, `${file} 必须使用项目窗口路由器`)
    assert.match(src, /getPreferredOrchestratorSender\(payload\?\.cwd\)/, `${file} 必须按目标 cwd 选 sender`)
    assert.match(src, new RegExp(channelConst.replace(/\./g, '\\.')), `${file} 必须注册活动项目 IPC`)
    assert.doesNotMatch(src, /SCANNER_PROJECTS_SESSIONS[\s\S]{0,250}noteProjectSender|LIST_SESSIONS_BY_CWD[\s\S]{0,250}noteProjectSender/, `${file} 后台扫描不得登记/抢路由`)
    assert.ok(read('packages/agent/preload/index.js').includes(preloadApi), `preload 必须暴露 ${preloadApi}`)
  }
  const hub = read('packages/agent/src/components/codeHub/index.vue')
  assert.match(hub, /activeOrchestratorProjectKey/, 'CodeHub 必须按活动 agent 项目登记目标窗口')
  assert.match(hub, /activeTabId\.value = tab\.id[\s\S]{0,260}noteActiveOrchestratorProject\(tab\)/, '实际激活 Tab 时必须同步登记，不能只依赖派生 key watcher')
  assert.match(hub, /getActiveProjectApi\(tab\.agentType\)/, 'CodeHub 必须按注册声明解析活动项目登记 API；逐 provider 行为由下一条契约执行验证')
})

test('活动项目登记按注册声明路由：codeBuddy 标签不得登记成 Codex 的路由目标', async () => {
  // 契约升级：不再抠三运算符源码，真实加载注册声明 adapter 后执行同一组件函数。
  // 若用「非 claudeCode 即 codex」的二分法，激活 codeBuddy 标签会把它的工作目录登记给 Codex，
  // 多窗口下同目录的 codex 面板就收不到编排派发。把函数源码抠出来真跑，逐个 agent 类型验证。
  const hub = read('packages/agent/src/components/codeHub/index.vue')
  const start = hub.indexOf('function noteActiveOrchestratorProject(tab) {')
  assert.ok(start >= 0, 'CodeHub 必须有 noteActiveOrchestratorProject')
  const bodyEnd = hub.indexOf('\n}', start)
  assert.ok(bodyEnd > start, 'noteActiveOrchestratorProject 函数体必须能定位到结束')
  const fnSource = hub.slice(start, bodyEnd + 2)

  const { getActiveProjectApi } = await import('../packages/agent/src/components/agentCommon/runtime/providerCapabilities.mjs')
  const calls = []
  const note = new Function('window', 'indexRestored', 'getActiveProjectApi', `${fnSource}\nreturn noteActiveOrchestratorProject;`)(
    {
      electronAPI: {
        claudeOrchestratorNoteActiveProject: (cwd) => { calls.push(['claude', cwd]); return Promise.resolve(true) },
        codexOrchestratorNoteActiveProject: (cwd) => { calls.push(['codex', cwd]); return Promise.resolve(true) },
      },
    },
    { value: true },
    getActiveProjectApi,
  )

  // claude / codex 的既有行为不变：各登记到自己的通道
  note({ agentType: 'claudeCode', cwd: 'D:/proj' })
  note({ agentType: 'codex', cwd: 'D:/proj' })
  assert.deepEqual(calls, [['claude', 'D:/proj'], ['codex', 'D:/proj']], 'claude / codex 标签照常登记各自的活动项目')

  // codeBuddy 与未知 agent：不登记到任何 provider
  calls.length = 0
  note({ agentType: 'codeBuddy', cwd: 'D:/proj' })
  note({ agentType: 'codeBuddy' })
  note({ agentType: 'somethingElse', cwd: 'D:/proj' })
  assert.deepEqual(calls, [], 'codeBuddy / 未知 agent 的标签不能登记成任何 provider 的活动项目')

  // 没有 electronAPI（非 Electron 环境）时不抛错
  const bare = new Function('window', 'indexRestored', 'getActiveProjectApi', `${fnSource}\nreturn noteActiveOrchestratorProject;`)({}, { value: true }, getActiveProjectApi)
  assert.doesNotThrow(() => bare({ agentType: 'codex', cwd: 'D:/proj' }))
})


test('preload：面板三件套 + ensure 监听 + off 清理', () => {
  const src = read('packages/agent/preload/index.js')
  for (const api of [
    'orchestratorPanelSnapshot', 'orchestratorPanelSend', 'orchestratorPanelStop',
    'onClaudeOrchestrateEnsureSession', 'onCodexOrchestrateEnsureSession',
  ]) {
    assert.ok(src.includes(api), `preload 必须暴露 ${api}`)
  }
  assert.match(src, /removeAllListeners\(CLAUDE_CHANNELS\.ORCHESTRATE_ENSURE_SESSION\)/, 'offClaudeAgentListeners 必须清理 ensure 监听')
  assert.match(src, /removeAllListeners\(CODEX_CHANNELS\.ORCHESTRATE_ENSURE_SESSION\)/, 'offCodexAgentListeners 必须清理 ensure 监听')
})

test('通道注册表：编排通道齐备（硬约束，防裸字符串）', () => {
  const channels = require('../packages/agent/shared/ipcChannels')
  assert.equal(channels.CLAUDE_CHANNELS.ORCHESTRATE_ENSURE_SESSION, 'claude-orchestrate-ensure-session')
  assert.equal(channels.CODEX_CHANNELS.ORCHESTRATE_ENSURE_SESSION, 'codex-orchestrate-ensure-session')
  assert.equal(channels.CLAUDE_CHANNELS.ORCHESTRATE_ACTIVE_PROJECT, 'claude-orchestrate-active-project')
  assert.equal(channels.CODEX_CHANNELS.ORCHESTRATE_ACTIVE_PROJECT, 'codex-orchestrate-active-project')
  for (const ch of ['ORCHESTRATOR_PANEL_SNAPSHOT', 'ORCHESTRATOR_PANEL_SEND', 'ORCHESTRATOR_PANEL_STOP']) {
    assert.ok(channels.CORE_CHANNELS[ch], `CORE_CHANNELS.${ch} 必须注册`)
    assert.ok(channels.ALL_CHANNELS.has(channels.CORE_CHANNELS[ch]))
  }
})

test('共享入口：面板 IPC 注册且经编排核心分发（不允许旁路 busy/claim 保护）', () => {
  const src = read('packages/agent/electron/index.js')
  assert.match(src, /ORCHESTRATOR_PANEL_SNAPSHOT/)
  assert.match(src, /ORCHESTRATOR_PANEL_SEND/)
  assert.match(src, /ORCHESTRATOR_PANEL_STOP/)
  assert.match(src, /orchestrator\.getOrchestratorPanelSnapshot/, '快照必须来自编排核心')
  assert.match(src, /orchestrator\.dispatchOrchestratorPanelSend/, '面板分派必须复用 orchestrate_send 链路')
  assert.match(src, /orchestrator\.dispatchOrchestratorPanelStop/, '面板停止必须复用 orchestrate_stop 链路')
})

test('会话控制台行管理（beta.39）：重命名/删除全链路 + 删除广播清内存', async () => {
  // 背景（beta.39 用户建议）：会话控制台只能派活/停止，希望能直接重命名和
  // 删除会话。契约：重命名=登记表+SQLite（title_source='user'，扫描合并
  // registry 优先，侧栏同步生效）；删除=先走双 provider 既有
  // DELETE_SESSION_FILE（transcript+SQLite+运行回收），再注销登记表并广播
  // ORCHESTRATOR_SESSION_DELETED——各窗口视图监听清内存 chats，防 saveHistory
  // 把死引用写回 panel state（跨项目删除时目标视图无感知）。
  const mainSrc = read('packages/agent/electron/index.js')
  assert.match(mainSrc, /ORCHESTRATOR_PANEL_RENAME[\s\S]*renameOrchestratorPanelSession/, '重命名 IPC 必须落到编排核心')
  assert.match(mainSrc, /ORCHESTRATOR_PANEL_DELETE[\s\S]*unregisterOrchestratorPanelSession/, '删除 IPC 必须注销登记表')
  assert.match(mainSrc, /ORCHESTRATOR_SESSION_DELETED/, '删除后必须广播事件')
  const orch = read('packages/agent/electron/shared/orchestrator.js')
  assert.match(orch, /title_source='user'/, '重命名必须以用户标题落 SQLite（扫描合并时 registry 优先）')
  assert.match(orch, /running && !state\.resultReceived[\s\S]*?会话运行中，请先停止再删除/, '主进程必须兜底拒绝删除运行中目标')
  const preloadSrc = read('packages/agent/preload/index.js')
  assert.match(preloadSrc, /orchestratorPanelRenameSession/, 'preload 必须暴露重命名 IPC')
  assert.match(preloadSrc, /orchestratorPanelDeleteSession/, 'preload 必须暴露删除 IPC')
  assert.match(preloadSrc, /onOrchestratorSessionDeleted/, 'preload 必须暴露删除广播监听')
  const panelSrc = read('packages/agent/src/components/agentCommon/OrchestratorPanel.vue')
  assert.match(panelSrc, /confirmDeleteKey/, '删除必须两步确认（防误触不可恢复操作）')
  // 契约升级：不再锁面板里的三家 API 分支原文，验证声明式 adapter 生成同一 IPC 调用。
  const { buildProviderSessionDeleteCall } = await import('../packages/agent/src/components/agentCommon/runtime/providerCapabilities.mjs')
  assert.deepEqual(
    buildProviderSessionDeleteCall({ provider: 'claude', chatKey: 'session-a', filePath: 'D:/a.jsonl' }),
    { api: 'claudeDeleteSessionFile', args: ['D:/a.jsonl'] },
  )
  assert.deepEqual(
    buildProviderSessionDeleteCall({ provider: 'codex', chatKey: 'codex-session-b', filePath: 'D:/b.jsonl' }),
    { api: 'codexDeleteSessionFile', args: ['D:/b.jsonl'] },
  )
  assert.deepEqual(
    buildProviderSessionDeleteCall({ provider: 'codebuddy', chatKey: 'codebuddy-session-c' }),
    { api: 'codebuddyDeleteSession', args: [{ chatKey: 'codebuddy-session-c', cliSessionId: 'c', filePath: undefined }] },
  )
  assert.equal(buildProviderSessionDeleteCall({ provider: 'claude', chatKey: 'session-unwritten' }), null)
  for (const view of ['packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue']) {
    const src = read(view)
    assert.match(src, /onOrchestratorSessionDeleted/, `${view} 必须监听删除广播`)
    assert.match(src, /saveHistory\(\{ immediate: true \}\)/, `${view} 删除清理后必须立即落盘（防死引用写回）`)
  }
  // Claude 经共用壳消费删除广播（provider 过滤由 profile.provider 决定）
  const claudeWrapper = read('packages/agent/src/components/claudeCode/index.vue')
  assert.match(claudeWrapper, /<CliAgentPanelShell/)
  const claudeProfileDel = read('packages/agent/src/components/claudeCode/panelProfile.mjs')
  assert.match(claudeProfileDel, /provider:\s*'claude'/)
  // CodeX 面板经共用壳消费删除广播（provider 过滤由 profile.provider 决定）
  const codexProfile = read('packages/agent/src/components/codeX/panelProfile.mjs')
  assert.match(codexProfile, /provider:\s*'codex'/)
})

test('侧栏改名同步编排登记表（beta.40）：recent 列表/跨项目匹配不再显示旧标题', () => {
  // 背景（beta.40 用户反馈）：侧栏改名只写 SQLite（title_source='user'，扫描
  // 合并链路正常），但编排登记表快照 title 不刷新——list_sessions recent:true
  // 与会话控制台继续显示旧标题，跨项目 send 按新名匹配失败（登记条目补集是
  // 扫描池外目标的唯一来源）。契约：AGENT_SET_SESSION_TITLE 成功后必须回调
  // refreshOrchestratedTargetTitle；面板重命名与侧栏改名共用该写点。
  const ipcSrc = read('packages/agent/electron/sessionInstructionIpc.js')
  const m = ipcSrc.match(/AGENT_SET_SESSION_TITLE[\s\S]*?stop\(\); return result/)
  assert.ok(m, '必须存在 AGENT_SET_SESSION_TITLE handler')
  assert.match(
    m[0].slice(0, 900),
    /refreshOrchestratedTargetTitle\(payload\.chatKey, payload\.title\)/,
    '改名写库成功后必须刷新编排登记表（recent 列表/控制台/跨项目匹配数据源）'
  )
  const orch = read('packages/agent/electron/shared/orchestrator.js')
  assert.match(orch, /function refreshOrchestratedTargetTitle/, '编排核心必须提供登记表标题刷新写点')
  // renameOrchestratorPanelSession 不得再各自为政（共用写点防漂移）
  const renameIdx = orch.indexOf('async function renameOrchestratorPanelSession')
  assert.match(orch.slice(renameIdx, renameIdx + 900), /refreshOrchestratedTargetTitle\(key, trimmed\)/,
    '面板重命名必须复用 refresh 写点')
})

test('面板组件：轻量数据契约（不引入完整 messages）', () => {
  const src = read('packages/agent/src/components/agentCommon/OrchestratorPanel.vue')
  assert.match(src, /orchestratorPanelSnapshot/, '面板数据源必须是轻量快照 IPC')
  assert.match(src, /POLL_INTERVAL_MS/, '轮询必须有节流间隔')
  // 不允许把 chat.messages 数组作为 prop 整体传入面板（性能红线）
  assert.doesNotMatch(src, /:messages=|:chats-messages=/)
})

test('打包：mcpStdioServer 经 asarUnpack 解包，运行时重写 asar 路径', () => {
  const pkg = JSON.parse(read('package.json'))
  assert.ok(
    (pkg.build?.asarUnpack || []).some(p => String(p).includes('orchestratorBridge')),
    'asarUnpack 必须包含 orchestratorBridge'
  )
  const src = read('packages/agent/electron/codexAgent.js')
  assert.match(src, /\.asar\.unpacked/, 'codexAgent 必须在打包态重写到解包路径')
  const agyMcp = read('packages/agent/electron/antigravity/orchestratorMcp.js')
  assert.match(agyMcp, /app\.asar\.unpacked/, 'antigravity/orchestratorMcp 必须在打包态重写到解包路径')
})

test('编排 turn 运行时状态：被编排会话的 thinking 生命周期（侧栏标识/输入锁/停止按钮）', () => {
  // 背景（beta.22 实测）：编排驱动的 turn 无人在渲染端做启动标记，IDLE 态 chat
  // 的流活动被 markXxxStreamActivity 守卫忽略 → 侧栏 thinking 不亮、输入锁
  // (isCodexTurnLocked) 失效（用户可并发写入）、停止按钮不显示。
  // 契约：两侧 stream composable 的 _orchestrated user 气泡分支必须补启动标记。
  const codexSrc = read('packages/agent/src/components/codeX/composables/useCodexAgentStream.js')
  const codexIdx = codexSrc.indexOf("msg.type === 'user' && msg._orchestrated")
  assert.ok(codexIdx > 0, 'codex stream 必须处理 _orchestrated user 气泡')
  const codexBranch = codexSrc.slice(codexIdx, codexIdx + 1200)
  assert.match(codexBranch, /tab\._awaitingDone = true/, 'codex 编排气泡必须置 _awaitingDone（流活动守卫的钥匙）')
  assert.match(codexBranch, /markCodexStreamActivity\(tab/, 'codex 编排气泡必须触发流活动标记（置 thinking）')

  const claudeSrc = read('packages/agent/src/components/claudeCode/composables/useClaudeAgentStream.js')
  const claudeIdx = claudeSrc.indexOf('msg._orchestrated && block.text')
  assert.ok(claudeIdx > 0, 'claude stream 必须处理 _orchestrated user 气泡')
  const claudeBranch = claudeSrc.slice(claudeIdx, claudeIdx + 1200)
  assert.match(claudeBranch, /markClaudeTurnStarting\(tab\)/, 'claude 编排气泡必须做 turn 启动标记（置 thinking）')

  // 顶部信息坞（beta.24）：TopDock 统一持有 header（整行点击伸缩）与 tab，
  // 面板降级为纯内容（监控为主），派活收进卡片 hover 操作
  const dockSrc = read('packages/agent/src/components/agentCommon/TopDock.vue')
  assert.match(dockSrc, /<header[^>]*@click="toggleCollapsed"/, 'TopDock header 整行可点击伸缩')
  assert.match(dockSrc, /top-dock__actions" @click\.stop/, '动作按钮区域必须阻止冒泡')
  assert.match(dockSrc, /update:activeKey/, 'TopDock 必须支持 tab 切换（v-model:active-key）')
  for (const view of ['claudeCode']) {
    const wrapper = read(`packages/agent/src/components/${view}/index.vue`)
    assert.match(wrapper, /<CliAgentPanelShell/, `${view} 视图经共用壳承载 TopDock`)
  }
  // Claude / CodeX 经共用壳的 TopDock（orchestration 能力由 profile 声明）
  const sharedShell = read('packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue')
  assert.match(sharedShell, /<TopDock/, '共用壳必须经 TopDock 承载顶部信息坞')
  const claudeProfile = read('packages/agent/src/components/claudeCode/panelProfile.mjs')
  assert.match(claudeProfile, /orchestration:\s*true/)
  const codexProfile = read('packages/agent/src/components/codeX/panelProfile.mjs')
  assert.match(codexProfile, /orchestration:\s*true/)
  const panelSrc = read('packages/agent/src/components/agentCommon/OrchestratorPanel.vue')
  assert.match(panelSrc, /dispatchKey === rowKey\(row\)/, '派活输入必须收进卡片操作（点击展开，非常驻）')
  assert.doesNotMatch(panelSrc, /<header/, '面板不得再持有自己的 header（由 TopDock 统一）')
  assert.match(panelSrc, /emit\('running-count'/, '面板必须上抛运行计数（供 dock tab 徽标）')
})

test('切回项目恢复"上次查看的会话"+ 收起信息坞（编排期指挥会话不被 worker 顶走）', () => {
  // 背景（beta.27 用户反馈）：编排期 worker 会话频繁收尾，最近活跃排序把它们
  // 顶到 chats[0]，切换项目时无条件选 chats[0] 会把用户带离正在关注的指挥会话。
  // 契约：switchChat 记录 project._lastViewedChatId；项目加载/切换的选中
  // 优先级含 lastViewed；切换项目时 TopDock 收起（展开态是视图级，跨项目残留）。
  // Claude / CodeX 均经共用壳：loadProjectChatsFromScan 结尾 running > lastViewed > chats[0]
  const claudeWrapper = read('packages/agent/src/components/claudeCode/index.vue')
  assert.match(claudeWrapper, /<CliAgentPanelShell/)
  for (const [file, restoreMarker] of [
    ['packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue', /running\?\.id \|\| lastViewed\?\.id \|\| proj\.chats\[0\]/],
  ]) {
    const src = read(file)
    assert.match(src, /proj(?:ect)?\._lastViewedChatId = id/, `${file} switchChat 必须记录上次查看会话`)
    assert.match(src, restoreMarker, `${file} 项目加载选中优先级必须含 lastViewed（指挥会话不被 worker 顶走）`)
    assert.match(src, /watch\(activeProjectId, \(\) => \{ (orchD|d)ockCollapsed\.value = true \}\)/,
      `${file} 切换项目必须收起信息坞（视图级展开态跨项目残留）`)
  }
  // beta.38：codex switchProject 快速路径（有缓存不扫描）此前漏配恢复链——
  // getLatestChatId（最近活跃）兜底把用户带离上次查看的会话；与扫描路径双锁定
  // 1.5.8 进一步将 lastViewed 提升至 running 之前，防止跨项目切回时被后台运行会话顶走
  const codexSrc2 = read('packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue')
  assert.match(codexSrc2, /lastViewed\?\.id \|\| running\?\.id \|\| getLatestChatId/,
    'codex switchProject 快速路径选中优先级必须以 lastViewed 优先（扫描路径之外不得回退到纯最近活跃）')
})

test('上次查看会话跨重启持久化（beta.38）：保存白名单 + 主进程写盘不得剥字段', () => {
  // 背景（beta.38 用户反馈）：切换项目不回上次查看会话、自动选第一个。运行时
  // 修复只对"不重启"有效——_lastViewedChatId 是运行时字段，保存链路上有两处
  // 剥离导致装包/重启必丢：① claude adapter buildPanelState 显式白名单不含
  // 该字段；② 主进程 writeClaudeCodePanelState 只写 lastCwd+projects（连
  // activeProjectId/activeChatId 也剥，codex 侧 writePanelState 原样写全）。
  // 契约：双 provider adapter 的 buildPanelState/applyProjects 均保留
  // _lastViewedChatId；claude 写盘保留活跃选中字段。
  const adapter = read('packages/agent/src/components/agentCommon/composables/historyProviderAdapter.mjs')
  const persistSpreads = adapter.match(/\.\.\.\(p\._lastViewedChatId \? \{ _lastViewedChatId: p\._lastViewedChatId \} : \{\}\)/g) || []
  assert.ok(persistSpreads.length >= 4,
    `adapter 双 provider 的 buildPanelState+applyProjects 共 4 处必须保留 _lastViewedChatId（实际 ${persistSpreads.length} 处）`)
  const claudeMain = read('packages/agent/electron/claudeAgent.js')
  assert.match(claudeMain, /activeProjectId: typeof payload\?\.activeProjectId === 'string' \? payload\.activeProjectId : null/,
    'writeClaudeCodePanelState 必须持久化 activeProjectId（不得剥掉活跃选中）')
  assert.match(claudeMain, /activeChatId: typeof payload\?\.activeChatId === 'string' \? payload\.activeChatId : null/,
    'writeClaudeCodePanelState 必须持久化 activeChatId')
})

test('编排按需建会话（beta.29/30）：send 支持 create 模式且双 provider 同构、sessionName 透传', async () => {
  // 背景（beta.28 用户反馈）：gaotongfont-web 项目 AI 派活时目标会话不存在，
  // orchestrate_send 报"未找到会话"后 AI 只能落盘任务书等用户手动建会话。
  // 契约：send 带 create:true 时按 session 名新建会话（全新 chatKey +
  // sessionName 透传保证扫描标题可读）；claude/codex 双 provider 同构
  // （codex 走 startThread + thread.started 绑定，链路既有）；未传 create
  // 的错误必须带 hint 引导 AI 重试，而不是静默失败。
  const src = read('packages/agent/electron/shared/orchestrator.js')
  assert.match(src, /args\?\.create === true/, 'toolSend 必须有 create 分支')
  // beta.31 自动兜底：beta.30 实测模型拿到 hint 也不传 create（七连败取证），
  // 完全无匹配时服务端必须自动走 create 路径（返回 autoCreated 标注），
  // 多命中歧义仍报错列候选——不许回到"报错等模型传参"的旧路。
  assert.match(src, /Array\.isArray\(matched\.candidates\) && matched\.candidates\.length > 0/, '必须有歧义判定（candidates 非空 = 多命中，不自动新建）')
  assert.match(src, /autoCreated: true/, '自动兜底必须在返回体标注 autoCreated（模型可感知可纠正）')
  assert.match(src, /createChatKeyForOrchestration/, 'create 分支必须生成全新 chatKey')
  // 契约升级（P0.5c）：新建前缀与 run_mode 透传改由注册项声明派生，核心里不再有逐家手写分支可锁。
  // 行为断言：经编排核心真调用 createChatKeyForOrchestration 与 create 派发链路核对。
  const orchestrator = require('../packages/agent/electron/shared/orchestrator')
  const core = orchestrator._internal
  assert.match(core.createChatKeyForOrchestration('claude'), /^session-orch-[0-9a-z]{12,}$/, '编排新建会话的 chatKey 必须有专属前缀（区别于 UI 建的 session-）')
  assert.match(core.createChatKeyForOrchestration('codex'), /^session-orch-cdx-[0-9a-z]{12,}$/, 'codex 新建会话 chatKey 必须有 cdx 区分前缀（日志/取证）')
  const launched = []
  const probeDep = {
    listProjectSessions: async () => [],
    runProgrammaticQuery: async (payload) => { launched.push(payload); return 0 },
    getRuntimeState: () => null,
    claimSession: async () => ({ ok: true }),
    log: () => {},
  }
  for (const provider of ['claude', 'codex']) {
    orchestrator.registerOrchestratorProvider(provider, probeDep)
    const res = await orchestrator.dispatchOrchestratorTool('orchestrate_send',
      { session: 'runmode 探针', prompt: 'x', create: true },
      { cwd: 'D:/wiring-probe', provider, commander: { provider, chatKey: 'cmd', cwd: 'D:/wiring-probe' } })
    assert.ok(!res.isError, `${provider} create 派发应成功: ${res.content?.[0]?.text}`)
  }
  const claudePayload = launched.find((p) => p.sessionId.startsWith('session-orch-') && !p.sessionId.startsWith('session-orch-cdx-'))
  const codexPayload = launched.find((p) => p.sessionId.startsWith('session-orch-cdx-'))
  assert.ok(claudePayload && codexPayload, '两家各派发一次')
  // runMode 只透传给声明了 runMode 的 provider（claude）；codex 的派发 payload 不得带 runMode
  assert.equal(claudePayload.runMode, 'edit_automatically', 'claude 派发 payload 带 runMode（默认 edit_automatically）')
  assert.equal('runMode' in codexPayload, false, 'runMode 仅 claude 透传（codex exec 无 run_mode）')
  assert.equal(claudePayload.sessionName, 'runmode 探针', 'create 分支必须透传 sessionName（transcript 会话名标签，扫描标题可读）')
  assert.equal(codexPayload.sessionName, 'runmode 探针', 'create 分支必须透传 sessionName（transcript 会话名标签，扫描标题可读）')
  assert.match(src, /"create":\s*true/, '未传 create 的错误提示必须引导 AI 带 create 重试')
  // send 工具 schema 必须声明 create 参数（MCP 侧 LLM 可见）
  const specs = require('../packages/agent/electron/shared/orchestrator')._internal.buildToolSpecs()
  const send = specs.find(t => t.name === 'orchestrate_send')
  assert.ok(send, 'orchestrate_send 工具必须存在')
  assert.ok(send.inputSchema.create, 'send 的 inputSchema 必须含 create 参数')
  assert.match(send.description, /create/, 'send 的 description 必须说明 create 用法')
})

test('跨项目编排（beta.30）：登记表数据源 + 解析池 + 面板跳转打开目标项目', () => {
  // 背景：用户需求——控制台不再列当前项目全部会话，只显示本次/最近激活的
  // 编排目标（跨项目、跨 provider）；跨项目目标在 codeHub 已打开时正常显示
  // 运行状态，未打开时不自动渲染（transcript 落盘），点击跳转才打开项目。
  // 契约分四层：编排核心登记表、工具解析池、面板数据源/派活 cwd、双视图跳转。
  const orch = read('packages/agent/electron/shared/orchestrator.js')
  assert.match(orch, /const orchestratedTargets = new Map\(\)/, '必须有编排活动登记表（面板"最近激活"数据源）')
  assert.match(orch, /ORCHESTRATED_TARGETS_LIMIT/, '登记表必须有 LRU 上限（内存态防无限增长）')
  assert.match(orch, /function resolveSessionPool\(/, '必须有统一解析池（本项目扫描 ∪ 登记表）')
  assert.match(orch, /targetCwd !== this\.cwd \? \{ targetCwd \}/, '跨项目 send 的日志必须记录目标项目目录（取证）')
  // 快照数据源必须是登记表（getOrchestratorPanelSnapshot 内不得再按 cwd 扫描）
  const snapIdx = orch.indexOf('async function getOrchestratorPanelSnapshot')
  const snapBody = orch.slice(snapIdx, orch.indexOf('\n}', snapIdx))
  assert.ok(snapIdx > 0)
  assert.match(snapBody, /for \(const entry of orchestratedTargets\.values\(\)\)/, '快照数据源=登记表（跨项目）')
  assert.doesNotMatch(snapBody, /listProjectSessions/, '快照不得再按项目扫描（否则跨项目目标不可见）')
  assert.match(snapBody, /cwd: entry\.cwd \|\| ''/, '快照行必须带 cwd（渲染端派活/跳转依据）')
  // beta.37 视野隔离：快照按 byCwd（发起项目）过滤——控制台只显示当前项目指挥的会话
  assert.match(snapBody, /normalizeCwdKey\(entry\.byCwd\)/, '快照必须按 byCwd（发起项目）过滤（防其他项目指挥的会话串台）')
  assert.match(orch, /commander\?\.cwd \|\| this\.cwd/, '登记 byCwd 必须优先取 commander.cwd（面板跨项目派发时与目标 cwd 分离）')

  // 面板：跨项目行用目标 cwd 派活/停止（transcript 落目标项目）
  const panel = read('packages/agent/src/components/agentCommon/OrchestratorPanel.vue')
  assert.match(panel, /cwd: row\.cwd \|\| props\.cwd/, '面板 send/stop 必须用目标会话自己的 cwd')
  assert.match(panel, /row\.cwd !== props\.cwd/, '跨项目行必须有项目 chip（区分来源项目）')
  assert.match(panel, /originCwd: props\.cwd/, '面板派发必须带 originCwd（发起项目，byCwd 登记依据）')
  assert.match(panel, /orchestratorPanelSnapshot\(props\.cwd\)/, '快照请求必须带面板项目 cwd（视野过滤依据）')

  // 双视图：跳转支持跨项目（按 cwd 找/建项目 + 选中目标会话）；Claude/CodeX 经共用壳实现。
  const claudeCrossWrapper = read('packages/agent/src/components/claudeCode/index.vue')
  assert.match(claudeCrossWrapper, /<CliAgentPanelShell/)
  for (const file of [
    'packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue',
  ]) {
    const src = read(file)
    assert.match(src, /findProjectByCwd/, `${file} 跳转必须支持按 cwd 定位项目`)
    assert.match(src, /onOrchestratorPanelJump[\s\S]{0,900}switchProject/, `${file} 跨项目跳转必须先切项目再选会话`)
  }
  const claudeProfileJump = read('packages/agent/src/components/claudeCode/panelProfile.mjs')
  assert.match(claudeProfileJump, /jumpTargets:\s*\{/)
  const codexProfile = read('packages/agent/src/components/codeX/panelProfile.mjs')
  assert.match(codexProfile, /jumpTargets:\s*\{/)
  // codex 选中链：跳转意图在扫描后消费并优先 switchChat（不被 worker 顶走）。
  const codexShell = read('packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue')
  assert.match(codexShell, /_pendingJumpSessionId\.value = row\.chatKey/)
  assert.match(codexShell, /c\.sessionId === _pendingJumpSessionId\.value \|\| c\.cliSessionId === _pendingJumpSessionId\.value/)
  assert.match(codexShell, /if \(target\) switchChat\(target\.id\)/)
})

test('编排总开关 + 空活动隐藏控制台 + 派发启动窗口（beta.31）', () => {
  // 背景 1（开关）：编排 MCP 默认随安装注入所有会话（claude 进程内 SDK MCP /
  //   codex stdio MCP），其他用户无感知也无从关闭——加设置总开关（默认开启）。
  // 背景 2（300s 超时）：gt-font-factory 实测 codex 指挥会话派发全量
  //   "timed out awaiting tools/call after 300s"——runProgrammaticQuery 等目标
  //   整轮才 resolve，wait:false 语义未兑现；登记表/面板/日志全空但目标在跑。
  // 背景 3（空 tab）：无编排活动时控制台列表恒空，与任务 bar"有任务才出现"
  //   不一致——空时隐藏 tab。
  const channels = require('../packages/agent/shared/ipcChannels')
  assert.equal(channels.CORE_CHANNELS.GET_ORCHESTRATION_ENABLED, 'get-orchestration-enabled')
  assert.equal(channels.CORE_CHANNELS.SET_ORCHESTRATION_ENABLED, 'set-orchestration-enabled')

  // facade：默认开启（老用户升级无感知），存 app.orchestrationEnabled
  const facade = read('packages/agent/electron/settingsFacade.js')
  assert.match(facade, /getOrchestrationEnabled/, 'facade 必须有编排开关读')
  assert.match(facade, /orchestrationEnabled === 'boolean' \? s\.orchestrationEnabled : true/, '缺省必须为 true')

  // 双 provider 注入点受控（每 turn 现查，关掉即时生效）
  const claudeAgent = read('packages/agent/electron/claudeAgent.js')
  assert.match(claudeAgent, /buildOrchestratorMcpServersForQuery[\s\S]{0,400}getOrchestrationEnabled/, 'claude MCP 注入前必须查开关')
  const codexAgent = read('packages/agent/electron/codexAgent.js')
  assert.match(codexAgent, /if \(orchestrationEnabled\) \{[\s\S]{0,1200}mcp_servers/, 'codex MCP 注入必须在开关内')
  const antigravityAgent = read('packages/agent/electron/antigravityAgent.js')
  assert.match(antigravityAgent, /orchestratorMcpServersForRun[\s\S]{0,400}getOrchestrationEnabled/, 'AGY MCP 注入前必须查开关')
  assert.match(antigravityAgent, /_orchestration: payload\._orchestration/, 'AGY run 必须保存编排上下文以计算 allowWrite 断环')
  const agyMcp = read('packages/agent/electron/antigravity/orchestratorMcp.js')
  assert.match(agyMcp, /allowWrite:\s*orchestrationAllowsWrite\(orchestration\)/, 'AGY 指挥官上下文必须按 worker/report 区分 allowWrite')
  assert.match(agyMcp, /env:\s*Object\.entries\(env\)\.map/, 'AGY ACP stdio env 必须转为 {name,value} 数组')

  // 面板分派拒绝（关掉后面板 IPC 不再触达编排核心）
  const sharedEntry = read('packages/agent/electron/index.js')
  assert.match(sharedEntry, /会话编排已在设置中关闭/, '面板 send/stop 必须受开关拒绝')

  // 派发启动窗口：wait:false 不等目标整轮（3s 窗口，后台失败落日志）
  const orch = read('packages/agent/electron/shared/orchestrator.js')
  assert.match(orch, /ORCH_DISPATCH_STARTUP_WINDOW_MS = 3000/, '启动窗口常量必须存在')
  assert.match(orch, /orchestrate-send-async-error/, '窗口后失败必须落 async-error 日志')
  assert.match(orch, /launchQueryWithStartupWindow\(rt, provider/, 'send/create 派发必须走启动窗口')

  // 跨项目行"实质内容"（beta.32）：登记行带最近派发任务摘要，面板跨项目行回落展示
  assert.match(orch, /normalizeLastPrompt\(entry\.lastPrompt\)/, '登记行必须存 lastPrompt 摘要')
  assert.match(orch, /lastPrompt: entry\.lastPrompt \|\| ''/, '面板快照行必须输出 lastPrompt')
  assert.ok((orch.match(/lastPrompt: prompt/g) || []).length >= 2, 'send/create 两条登记路径都必须传派发 prompt')
  const panel = read('packages/agent/src/components/agentCommon/OrchestratorPanel.vue')
  assert.match(panel, /row\.lastPrompt/, '面板 activityText 必须回落登记行 lastPrompt')
})

test('完成推送（beta.33）：攒批合并注入指挥会话 + report 断环豁免', () => {
  // 背景：wait 是指挥官主动 pull；子会话完成无人推送时指挥官只能轮询。
  // 完成事件（AGENT_DONE）已单点汇聚 notifyOrchestratorTurnDone——在此挂
  // 推送器：攒批窗口内多个完成合并成一条注入（子会话结果可能有顺序关联，
  // 逐条唤醒会漏用兄弟结论），指挥会话 busy 续攒，失败重试 ≤3 次。
  const orch = read('packages/agent/electron/shared/orchestrator.js')
  assert.match(orch, /ORCH_REPORT_COALESCE_MS = 5000/, '攒批窗口常量')
  assert.match(orch, /ORCH_REPORT_MAX_ATTEMPTS = 3/, '推送重试上限')
  assert.match(orch, /function queueOrchDoneReport/, '入批函数')
  assert.match(orch, /function flushOrchReports/, '冲刷函数')
  assert.match(orch, /orchestrate-report-push/, '推送落取证日志')
  assert.match(orch, /orchestrate-report-push-error/, '失败/放弃落日志')
  assert.match(orch, /report: true,/, '推送 turn 带 report 标记（断环豁免依据）')
  assert.match(orch, /const byCwd = String\(entry\.byCwd \|\| previous\?\.byCwd \|\| knownSessionCwd\(by\) \|\| ''\)\.trim\(\)/, '登记行必须补全指挥会话 cwd（byCwd）')
  assert.match(orch, /\.\.\.\(byCwd \? \{ byCwd \} : \{\}\)/, '登记行必须保留非空指挥会话 cwd（byCwd）')
  assert.match(orch, /notify: zz\.boolean\(\)\.optional\(\)/, 'send schema 必须有 notify 参数')
  // 摘要提取：transcript 尾部最后一条 assistant 回复（claude/codex 双格式）
  const titleUtils = read('packages/agent/electron/sessionTitleUtils.js')
  assert.match(titleUtils, /function extractLastAssistantSummary/, '尾部摘要提取函数')
  // report turn = 指挥官被唤醒的决策 turn，双 provider 断环规则必须豁免
  const claudeAgent = read('packages/agent/electron/claudeAgent.js')
  assert.match(claudeAgent, /orchestrationDriven: Boolean\(orchestration\?\.by\) && orchestration\?\.report !== true/, 'claude 断环必须豁免 report turn')
  const codexAgent = read('packages/agent/electron/codexAgent.js')
  assert.match(codexAgent, /_orchestration\.report !== true/, 'codex 断环必须豁免 report turn')
})

test('会话排队（beta.33）：when_busy:"queue" FIFO + turn done 自动消费 + stop 连带清空', () => {
  // 背景：busy 默认 reject（不静默排队——拿到 sent:true 实际排在半小时后
  // 会扰乱模型时间线认知）；排队是指挥官的显式选择。队列在主进程（双 provider
  // 均支持，不受 codex CLI 单轮串行限制），内存态不持久化。
  const orch = read('packages/agent/electron/shared/orchestrator.js')
  assert.match(orch, /ORCH_DISPATCH_QUEUE_LIMIT = 5/, '队列上限常量')
  assert.match(orch, /const dispatchQueues = new Map\(\)/, '队列存储')
  assert.match(orch, /function drainDispatchQueue/, 'turn done 消费函数')
  assert.match(orch, /void drainDispatchQueue\(chatKey\)/, 'drain 必须挂在 notifyOrchestratorTurnDone')
  assert.match(orch, /when_busy: zz\.enum\(\['reject', 'queue', 'interrupt'\]\)/, 'send schema 必须有 when_busy（beta.35 扩展 interrupt）')
  assert.match(orch, /orchestrate-send-queued/, '入队落取证日志')
  assert.match(orch, /orchestrate-queue-dispatch`,/, '出队发送落日志')
  assert.match(orch, /orchestrate-queue-dispatch-error/, '出队失败落日志')
  assert.match(orch, /queuedDispatches/, 'status 行必须带队列长度')
  assert.match(orch, /clearedQueue/, 'stop 必须连带清空队列并在返回中标注')

  // 控制台 tab：空活动隐藏（双视图），独立 5s 探测（面板卸载后轮询停转的补偿）；Claude/CodeX 经共用壳。
  const claudeQueueWrapper = read('packages/agent/src/components/claudeCode/index.vue')
  assert.match(claudeQueueWrapper, /<CliAgentPanelShell/)
  for (const file of [
    'packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue',
  ]) {
    const src = read(file)
    assert.match(src, /probeOrchActivity/, `${file} 必须有活动探测`)
    assert.match(src, /orchActivityCount\.value (=== 0|> 0)/, `${file} tab 显隐必须依赖活动数`)
  }
})

test('运行中插队（beta.35）：claude 专属 when_busy:"interrupt" 复用 streamInput 通路', async () => {
  // 背景：UI 在运行中会话发消息本就走 handleClaudeAgentQuery 的 existing
  // 分支 query.streamInput（并入当前轮，不打断）。编排版插队=预检路由可安全
  // 注入（resolveClaudeRunRouting action==='stream-input'）后走同一派发路径。
  // 限制复述：SDK 已见过任意 result 的查询禁 streamInput（写入后立即关 stdin
  // 断权限问答通道）——预检不可注入时如实报错，回落 queue/wait 由指挥官选择。
  const orch = read('packages/agent/electron/shared/orchestrator.js')
  assert.match(orch, /whenBusy === 'interrupt'/, 'busy 分支必须处理 interrupt')
  assert.match(orch, /rt\.peekRunRouting/, '必须经 provider 预检（peekRunRouting）')
  assert.match(orch, /peek\?\.action !== 'stream-input' && peek\?\.action !== 'idle'/, '仅 stream-input/idle 放行，其余报错回落')
  // 契约升级（P0.5c）：不支持插队的准确原因改由注册项声明，核心不再写 provider 分支。
  // 行为断言：对运行中的 codex 目标发 when_busy:"interrupt"，必须拿到与原文逐字一致的报错。
  const orchestrator = require('../packages/agent/electron/shared/orchestrator')
  orchestrator.registerOrchestratorProvider('codex', {
    listProjectSessions: async () => [{ chatKey: 'codex-session-busy-1', title: 'Busy 探针', resumeAllowed: true }],
    runProgrammaticQuery: async () => ({ ok: true }),
    getRuntimeState: () => ({ running: true, runId: 'r1', resultReceived: false }),
    claimSession: async () => ({ ok: true }),
    log: () => {},
  })
  const interrupted = await orchestrator.dispatchOrchestratorTool('orchestrate_send',
    { session: 'Busy 探针', prompt: 'x', when_busy: 'interrupt' },
    { cwd: 'D:/wiring-probe', provider: 'codex', commander: { provider: 'codex', chatKey: 'cmd', cwd: 'D:/wiring-probe' } })
  assert.equal(interrupted.isError, true)
  assert.equal(JSON.parse(interrupted.content[0].text).error,
    'codex 不支持运行中插队（exec 单轮串行，注入消息会被 CLI 丢弃）',
    'codex 必须明确报不支持（exec 单轮串行）')
  assert.match(orch, /orchestrate-send\$\{interruptMode === 'stream-input' \? '-interrupt' : ''\}/, "插队派发落独立取证日志（orchestrate-send-interrupt）")
  assert.match(orch, /interrupted: true/, '成功返回必须带 interrupted 标注')
  assert.match(orch, /interruptMode \? \{ interrupt: interruptMode \}/, '派发 _orchestration 带插队取证标记')
  // claude 侧 deps：预检函数（用 run 自身 runtime 值比对，不误判 replace）
  const claudeAgent = read('packages/agent/electron/claudeAgent.js')
  assert.match(claudeAgent, /peekRunRouting: \(chatKey\) =>/, 'claudeAgent deps 必须注册 peekRunRouting')
  assert.match(claudeAgent, /resolveClaudeRunRouting\(s, \{ model: s\.model/, '预检必须复用路由纯函数')
})

test('图片附件（beta.36）：image_paths 存在性校验 + 双 provider 入口形状转换', () => {
  // 背景：指挥官常需要把设计稿/截图直接给目标会话看。claude=转 dataUrl（与
  // UI 粘贴同链路 buildContent）；codex={path} 直传（resolveImageInputPath
  // 对存在的系统路径不落临时文件）。存在性在编排层校验（静默丢图会骗指挥官）。
  const orch = read('packages/agent/electron/shared/orchestrator.js')
  assert.match(orch, /ORCH_IMAGE_ATTACH_LIMIT = 4/, '图片上限常量')
  assert.match(orch, /image_paths: zz\.array\(zz\.string\(\)\)\.optional\(\)/, 'send schema 必须有 image_paths')
  assert.match(orch, /图片路径不存在/, '不存在路径必须如实报错')
  assert.match(orch, /imagePaths\.length \? \{ imagePaths \}/, '统一派发 payload 必须透传 imagePaths')
  assert.match(orch, /prompt, runMode, imagePaths, by:/, '排队任务必须随队保留图片')
  assert.match(orch, /imagePaths: item\.imagePaths \}/, '出队派发必须带图片')
  const claudeAgent = read('packages/agent/electron/claudeAgent.js')
  assert.match(claudeAgent, /function loadLocalImageAsDataUrl/, 'claude 入口必须有 本地文件→dataUrl 转换')
  assert.match(claudeAgent, /orchestrate-image-load-failed/, '读图失败必须落日志（不静默）')
  const codexAgent = read('packages/agent/electron/codexAgent.js')
  assert.match(codexAgent, /images\.push\(\{ path: p \}\)/, 'codex 入口必须转 {path} 形状（直传不落临时文件）')
})

test('重命名 MCP 工具（beta.42）：orchestrate_rename_session 与侧栏改名同链路 + 登记表 provider 跟随', () => {
  // 背景：指挥官 agent 实测反馈"没有暴露重命名会话的 MCP API，只有 list/
  // send/status/stop/wait"——改名能力此前只接 UI（侧栏 IPC / 控制台面板），
  // agent 无从调用。beta.42 把改名暴露为 MCP 工具：写 SQLite
  // title_source='user'（与侧栏手动改名等价）+ 登记表刷新。
  const orch = read('packages/agent/electron/shared/orchestrator.js')
  // 工具目录：注册为写工具（allowWrite=false / 编排驱动 turn 断环拒绝）
  assert.match(orch, /name: 'orchestrate_rename_session'/, '工具目录必须注册 rename 工具')
  assert.match(orch, /const TOOL_WRITERS = new Set\(\['orchestrate_send', 'orchestrate_stop', 'orchestrate_rename_session', 'orchestrate_delete_session'\]\)/, 'TOOL_WRITERS 必须含 rename/delete（写权限管控）')
  assert.match(orch, /handler: toolRenameSession,\s*\n\s*write: true/, 'rename 必须标记 write:true')
  // 与侧栏/面板改名同链路：同一 SQLite 写点 + 登记表刷新点
  assert.match(orch, /async function toolRenameSession/, '工具实现函数')
  assert.match(orch, /const result = setSessionTitle\(db, target\.chatKey, trimmed, \{\s*\n\s*agent: provider,/, 'rename 工具必须经 setSessionTitle（用户级标题，与侧栏改名同链路）')
  assert.match(orch, /refreshOrchestratedTargetTitle\(target\.chatKey, trimmed\)/, 'rename 工具必须刷新登记表（recent 列表/控制台快照立即生效）')
  // 跨 provider：与 send/status/stop 一致的兜底语义
  assert.match(orch, /const targetProject = await resolveToolProject\(this, args\)\s*\n\s*if \(!targetProject\.ok\) return toolProjectError\(targetProject\)\s*\n\s*const resolved = await matchSessionForTool\(this, rp\.provider, hint, \{ targetProject \}\)\s*\n\s*const matched = resolved\.matched\s*\n\s*if \(matched\.error\) \{\s*\n\s*return toolSessionMatchError\(matched\)\s*\n\s*\}\s*\n\s*const provider = resolved\.crossProvider \? resolved\.provider : rp\.provider/, 'rename 目标解析必须复用带项目边界的跨 provider 工具层兜底')
  // db 隔离钩子：sql.js 纯 WASM 在纯 node 测试可真实加载，两处改名写点
  // 必须经 resolveDbUserDataDir（防测试写 ~/.mindcraft-agent 真实 fallback 库）
  assert.match(orch, /function resolveDbUserDataDir\(\)/, 'db userDataDir 解析函数（测试可注入隔离目录）')
  assert.match(orch, /function setDbUserDataDirForTest\(dir\)/, '测试隔离钩子导出')
  const renameCalls = orch.match(/getDb\(\{ userDataDir: [^}]+ \}\)/g) || []
  assert.ok(renameCalls.every(c => c.includes('resolveDbUserDataDir()')), `两处改名写点必须统一走 resolveDbUserDataDir（got ${JSON.stringify(renameCalls)}）`)
  // 登记表 provider 跟随（beta.42）：解析池合并登记表跨 provider 目标，
  // 命中后必须跟随条目真实 provider（否则按请求 provider 错路由）
  assert.match(orch, /provider: entry\.provider,\s*\n\s*cliSessionId: entry\.cliSessionId \|\| ''/, 'orchestratedTargetToSummary 必须带 provider')
  assert.match(orch, /const regProvider = matched\.session\?\.provider/, '命中登记条目时读取真实 provider')
  assert.match(orch, /crossProvider: \{ from: provider, to: regProvider, reason: '登记表条目属于另一 provider' \}/, '登记表跨 provider 命中必须返回 crossProvider 标注并跟随路由')
})

test('会话命名保护（beta.46）：首条消息自动命名不得覆盖已有名字的会话', () => {
  // 事故回放：编排 create 的会话"天生带名字、无人工首条消息"，而自动命名
  // 的唯一保护是 _userRenamed（仅手动改名置真）——创建时给的名字不受保护。
  // 用户打开子会话首次手动输入（历史未水化时计数=1），名字被输入内容覆盖
  // 并随 sessionName 标签写进 transcript 持久化。修复：自动命名仅限"未命名
  // 的新会话"（name 为空或仍是默认 chat.newChat 占位名）。
  // Claude / CodeX 均经共用壳发送：统一由壳的发送路径带"默认名才自动命名"闸门。
  const claudeWrapper = read('packages/agent/src/components/claudeCode/index.vue')
  assert.match(claudeWrapper, /<CliAgentPanelShell/)
  const shell = read('packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue')
  assert.match(shell, /countVisibleUserMessages\(tab\.messages\) === 1 && !tab\._userRenamed && \(!tab\.name \|\| tab\.name === t\('chat\.newChat'\)\)/, '发送路径（共用壳）必须带同一闸门')
})

test('script setup TDZ 红线：watch 首参必须先声明后使用（beta.24/25 ClaudeCode 白屏事故）', () => {
  // 事故回放：dockTabs/watch(taskBarVisible) 被插在 taskBarVisible 声明之前，
  // setup 同步执行到 watch 行即抛 ReferenceError（TDZ）→ claudeCode 面板挂载
  // 失败整屏空白。e2e 冒烟不挂载 provider 面板（CodeHub 需先发现会话），
  // 静态扫描是唯一防线。
  for (const file of [
    'packages/agent/src/components/claudeCode/index.vue',
    'packages/agent/src/components/codeX/index.vue',
  ]) {
    const src = read(file)
    const lines = src.split('\n')
    // 顶层 const/let 声明行号（script setup 主体无缩进；缩进的是函数体内声明）
    const decl = new Map()
    lines.forEach((line, i) => {
      const m = line.match(/^(?:const|let)\s+([\w$]+)/)
      if (m) decl.set(m[1], i + 1)
    })
    lines.forEach((line, i) => {
      const m = line.match(/watch\(\s*([\w$]+)\s*,/)
      if (!m) return
      const declLine = decl.get(m[1])
      if (declLine === undefined) return // 导入/解构来源的响应式对象，非本文件顶层声明
      assert.ok(
        declLine < i + 1,
        `${file}:${i + 1} watch(${m[1]}) 出现在其声明（line ${declLine}）之前——` +
        'setup TDZ ReferenceError，面板挂载即白屏'
      )
    })
  }
})

test('运行态对账（beta.43）：主进程权威 active-runs 三件套 + 双 provider 渲染端唤醒/对账', () => {
  // 背景：用户实测报告"会话明明在跑，侧栏没亮运行中"（gaotongfont-web
  // "多国语言速查工具"，orchestrate_status 显示 running:true 而侧栏 dot 熄灭）。
  // 根因：claude 渲染端 populateProjectChatsFromScan 全量替换 chats（新对象
  // thinking=false），IDLE 态被 markClaudeStreamActivity 守卫卡死不自愈；codex
  // 侧有启动一次性对账但缺中途挂点。修复 = 主进程 active-runs 权威查询
  // （对齐 codex AGENT_ACTIVE_RUNS）+ 渲染端扫描/ensure/启动三挂点对账 +
  // working 流消息 IDLE 唤醒。
  const chans = read('packages/agent/shared/ipcChannels.js')
  assert.match(chans, /AGENT_ACTIVE_RUNS: 'claude-agent-active-runs'/, 'CLAUDE_CHANNELS 必须注册 AGENT_ACTIVE_RUNS（对齐 codex）')

  const agent = read('packages/agent/electron/claudeAgent.js')
  assert.match(agent, /function listActiveClaudeRuns\(sessions = agentSessions\)/, '主进程必须提供 active-runs 权威列表（数据源 agentSessions，run 结束即除名）')
  assert.match(agent, /ipcMain\.handle\(CLAUDE_CHANNELS\.AGENT_ACTIVE_RUNS, \(\) => listActiveClaudeRuns\(\)\)/, 'active-runs 必须 IPC 注册')
  assert.match(agent, /startedAt: runStartedAt,\s*\n\s*cwd: resolvedCwd,/, 'sessionRun 必须携带 startedAt（渲染端点亮时回填真实计时起点）')

  const preload = read('packages/agent/preload/index.js')
  assert.match(preload, /claudeGetActiveRuns: \(\) => ipcRenderer\.invoke\(CLAUDE_CHANNELS\.AGENT_ACTIVE_RUNS\)/, 'preload 必须暴露 claudeGetActiveRuns')

  const rtState = read('packages/agent/src/components/claudeCode/utils/claudeRuntimeState.mjs')
  assert.match(rtState, /export function restoreClaudeActiveRuns\(chats = \[\], activeRuns = \[\]\)/, 'restoreClaudeActiveRuns 导出（行为锁定见 claudeRuntimeRestore.test.js）')

  // Claude 经共用壳：对账函数迁至 claudePanelRuntime，扫描重建后由 shellAdapters 挂接。
  const ccWrapper = read('packages/agent/src/components/claudeCode/index.vue')
  assert.match(ccWrapper, /<CliAgentPanelShell/)
  const ccProfile = read('packages/agent/src/components/claudeCode/panelProfile.mjs')
  assert.match(ccProfile, /getActiveRuns:\s*'claudeGetActiveRuns'/)
  assert.match(ccProfile, /restoreActiveRuns:\s*restoreClaudeActiveRuns/)
  const ccRuntime = read('packages/agent/src/components/claudeCode/utils/claudePanelRuntime.mjs')
  assert.match(ccRuntime, /export async function reconcileClaudeActiveRuns\(\)/, '渲染端对账函数')
  assert.match(ccRuntime, /restoreClaudeActiveRuns\(getProjects\(\)\.flatMap\(p => p\.chats \|\| \[\]\), activeRuns\)/, '对账必须覆盖所有已打开项目的 chats')
  const ccAdapters = read('packages/agent/src/components/claudeCode/shellAdapters.mjs')
  assert.match(ccAdapters, /await reconcileClaudeActiveRuns\(\)/, '扫描后必须对账（全量替换后点亮运行中会话）')

  const ccStream = read('packages/agent/src/components/claudeCode/composables/useClaudeAgentStream.js')
  assert.match(ccStream, /if \(!tab\.thinking\) markClaudeTurnStarting\(tab\)\s*\n\s*markClaudeStreamActivity\(tab, msg\)/, 'isWorkingMsg 分支必须先唤醒再记活动（IDLE 守卫卡死自愈）')

  const cxStream = read('packages/agent/src/components/codeX/composables/useCodexAgentStream.js')
  assert.match(cxStream, /if \(!tab\.thinking && !tab\._awaitingDone\) tab\._awaitingDone = true\s*\n\s*markCodexStreamActivity\(tab, msg\)/, 'codex isWorking 分支对称唤醒（置 _awaitingDone 放行守卫）')

  const cxRuntime = read('packages/agent/src/components/codeX/utils/codexPanelRuntime.mjs')
  assert.match(cxRuntime, /export async function reconcileCodexActiveRuns\(\)/, 'codex 渲染端对账函数（复用既有 restoreCodexActiveRuns）')
  assert.match(cxRuntime, /restoreCodexActiveRuns\(/)
  const cxAdapters = read('packages/agent/src/components/codeX/shellAdapters.mjs')
  assert.match(cxAdapters, /await reconcileCodexActiveRuns\(\)/, '扫描后必须对账')
  const cxProfile = read('packages/agent/src/components/codeX/panelProfile.mjs')
  assert.match(cxProfile, /restoreActiveRuns:\s*restoreCodexActiveRuns/)
  const shellEnsureCalls = read('packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue').match(/void reconcileActiveRuns\(\)/g) || []
  assert.ok(shellEnsureCalls.length >= 2, `共用壳 ensure 两分支必须对账（got ${shellEnsureCalls.length}）`)
})

test('删除 MCP 工具（beta.44）：orchestrate_delete_session 与面板删除同链路 + confirm 门 + 运行中拒绝', () => {
  // 背景：beta.42 rename 上线后 agent 侧仍无删除能力（"删除请在 UI 侧栏操作"），
  // 用户要求 agent 可直接清理误建/临时 worker。beta.44 把删除暴露为 MCP 工具，
  // 与控制台面板 deleteRow 完全同链路；agent 无 UI 两步确认 → confirm:true
  // 强制门 + 运行中拒绝（防孤儿进程）。
  const orch = read('packages/agent/electron/shared/orchestrator.js')
  assert.match(orch, /name: 'orchestrate_delete_session'/, '工具目录必须注册 delete 工具')
  assert.match(orch, /const TOOL_WRITERS = new Set\(\['orchestrate_send', 'orchestrate_stop', 'orchestrate_rename_session', 'orchestrate_delete_session'\]\)/, 'TOOL_WRITERS 必须含 delete（写权限管控 + 断环）')
  assert.match(orch, /handler: toolDeleteSession,\s*\n\s*write: true/, 'delete 必须标记 write:true')
  assert.match(orch, /async function toolDeleteSession/, '工具实现函数')
  // confirm 强制门（agent 侧无 UI 两步确认的替代）
  assert.match(orch, /if \(args\?\.confirm !== true\) \{\s*\n\s*return textResult\('未确认：删除不可恢复/, 'confirm !== true 必须拒绝')
  // 运行中拒绝（与 unregisterOrchestratorPanelSession 同兜底语义）
  assert.match(orch, /if \(state\?\.running && !state\.resultReceived\) \{\s*\n\s*return textResult\(`会话运行中（runId \$\{state\.runId \|\| ''\}\）：请先 orchestrate_stop 停止后再删除`, true\)/, '运行中目标必须拒绝删除')
  // 同链路 1：经 dep.deleteSessionArtifacts（各 agent 注入 DELETE_SESSION_FILE 全链路）
  assert.match(orch, /typeof rt\?\.deleteSessionArtifacts === 'function'/, '必须经 provider dep 删除工件')
  // 同链路 2：注销登记表 + 与面板 ORCHESTRATOR_PANEL_DELETE 同通道广播
  assert.match(orch, /orchestratedTargets\.delete\(chatKey\)/, '登记表注销')
  assert.match(orch, /function broadcastSessionDeleted\(\{ provider, chatKey, filePath \}\)/, '删除广播函数')
  assert.match(orch, /wc\.send\(CORE_CHANNELS\.ORCHESTRATOR_SESSION_DELETED, \{ provider, chatKey, filePath \}\)/, '广播载荷与面板删除 IPC 一致（各窗口清内存 chats）')
  // rename 工具描述同步指向 delete 工具（不再说"删除请在 UI 侧栏操作"）
  assert.ok(!/删除请在 UI 侧栏操作/.test(orch), 'rename 描述不得再引导去 UI 删除')

  // agent 侧接线：DELETE_SESSION_FILE 抽具名函数（IPC 与 MCP dep 共用，零分叉）
  const claudeAgent = read('packages/agent/electron/claudeAgent.js')
  assert.match(claudeAgent, /async function deleteClaudeSessionWithCleanup\(filePath\)/, 'claude 删除全链路抽函数')
  assert.match(claudeAgent, /ipcMain\.handle\(CLAUDE_CHANNELS\.DELETE_SESSION_FILE, async \(_, \{ filePath \}\) => \{\s*\n\s*return deleteClaudeSessionWithCleanup\(filePath\)/, 'IPC handler 复用抽函数')
  assert.match(claudeAgent, /deleteSessionArtifacts: deleteClaudeSessionWithCleanup,/, 'orchestrator dep 注入（MCP 工具同链路）')

  const codexAgent = read('packages/agent/electron/codexAgent.js')
  assert.match(codexAgent, /async function deleteCodexSessionWithCleanup\(filePath\)/, 'codex 删除全链路抽函数')
  assert.match(codexAgent, /ipcMain\.handle\(CODEX_CHANNELS\.DELETE_SESSION_FILE, async \(_, \{ filePath \}\) => \{\s*\n\s*return deleteCodexSessionWithCleanup\(filePath\)/, 'codex IPC handler 复用抽函数')
  assert.match(codexAgent, /deleteSessionArtifacts: deleteCodexSessionWithCleanup,/, 'codex orchestrator dep 注入')
})

test('codex 指挥官致盲三连修（beta.45）：汇报推送 provider 前缀 + 解析池隔离 + 派发秒败检测', () => {
  // 真实故障（2026-11-14，gt-font-factory 矢量字库 V3 E2E）：beta.33 完成推送的
  // commanderProviderOf 误判 'codex::' 前缀（真实 chatKey 是 codex-session-*）→
  // codex 指挥官的汇报全部被 claude 执行器 resume codex uuid 秒败（40+ 次无一
  // 成功）→ 指挥官全天收不到 worker 汇报；自救探测时 send(provider:'claude')
  // 又在"claude 池"命中登记表里的 codex worker（补池不分 provider）→ 错误执行
  // 器 + sent:true 假成功 → 反复重发无果 → 弃 codex 全体漂移到 claude 新建。
  // 三处修复：前缀判定（治致盲）、池按 provider 隔离（治错路由）、启动窗口内
  // 秒败如实上报（治假成功）。教训一并锁死：panel 测试的 chatKey 假格式
  // （codex::）恰与笔误互相吻合，逃过全部既有测试——beta.45 用例全部改用
  // 真实格式（codex-session-* / session-*）。
  const orch = read('packages/agent/electron/shared/orchestrator.js')
  // 修复 1：汇报推送按真实 chatKey 前缀路由（codex-session- → codex）
  // 契约升级（P0.5c）：前缀表改由注册项派生，核心里不再有 startsWith 三元可锁。
  // 行为断言：经编排核心真调用 inferProviderFromChatKey，真实前缀逐项核对。
  const core = require('../packages/agent/electron/shared/orchestrator')._internal
  assert.equal(core.inferProviderFromChatKey('codex-session-chat-34-1794304236225'), 'codex', 'commanderProviderOf 必须按真实前缀 codex-session- 判定')
  assert.equal(core.inferProviderFromChatKey('codex-session-1783abcdef'), 'codex')
  assert.equal(core.inferProviderFromChatKey('session-1783abcdef'), 'claude', 'session- 前缀判为 claude')
  assert.equal(core.inferProviderFromChatKey('session-orch-cdx-m5x2abc1ef12'), 'codex', '编排新建的 codex 前缀先于通用前缀命中')
  assert.equal(core.inferProviderFromChatKey('session-orch-m5x2abc1ef12'), 'claude')
  assert.equal(core.inferProviderFromChatKey(''), 'claude', '空前缀回落缺省 provider')
  assert.equal(core.inferProviderFromChatKey('6f1c2a3e-aaaa-bbbb-cccc-000000000000'), 'claude', '裸 cliSessionId 回落缺省 provider')
  assert.ok(!/startsWith\('codex::'\)/.test(orch), '幽灵前缀 codex:: 不得残留')
  // 修复 2：解析池按 provider 隔离（登记表补池不得混入异 provider 条目）
  assert.match(orch, /if \(entry\.provider !== provider\) continue/, 'resolveSessionPool 补池必须过滤异 provider 条目')
  // 修复 3：启动窗口内秒败检测（claude resolve(exitCode) / codex resolve({ok})）
  assert.match(orch, /function programmaticLaunchFailed\(provider, value\)/, '秒败判定函数')
  assert.match(orch, /typeof value === 'number' && value !== 0/, 'claude exitCode 非 0 = 启动即败')
  assert.match(orch, /value\.ok === false/, 'codex ok:false = 启动即败')
  assert.match(orch, /resolve\(programmaticLaunchFailed\(provider, value\)\)/, '启动窗口 then 分支必须走秒败检测（不再无条件 sent:true）')
  // 测试导出面（panel 用例直接锁行为）
  assert.match(orch, /commanderProviderOf,\s*\n\s*programmaticLaunchFailed,/, '_internal 导出两个判定函数')
})

test('codebuddy 编排接入（P3）：dep 注册 + AGENT_DONE observer + 物化通道 + chatKey 规范', () => {
  // P3 三 provider 泛化落地侧：orchestrator 侧行为由 tests/orchestrator-codebuddy.test.cjs
  // 锁（mock dep 注入）；本块锁 codebuddy 侧接线文本（纯 node 下 electron ipcMain
  // 未初始化，dep 注册链路无法直接执行——按本测试文件惯例用源码文本断言锁）。
  const cb = read('packages/agent/electron/codebuddyAgent.js')
  // dep 注册（与 claude/codex 同契约：P3 provider dep 契约第三实现）
  assert.match(cb, /orchestrator\.registerOrchestratorProvider\('codebuddy', \{/, 'codebuddy dep 必须注册进统一注册表')
  assert.match(cb, /listProjectSessions: \(cwd\) => Promise\.resolve\(listCodebuddySessionsForOrchestration\(cwd\)\)/, '扫描池走 chatKey 规范化包装')
  assert.match(cb, /runProgrammaticQuery: runCodebuddyAgentQueryProgrammatic/, '程序化派发入口')
  assert.match(cb, /getRuntimeState: getCodebuddyOrchestrationRuntimeState/, '运行态上报（panel/queue/interrupt 判据）')
  assert.match(cb, /claimSession: async \(\) => \(\{ ok: true \}\)/, 'claim 放行（扫描池 resume 恒可行）')
  assert.match(cb, /abortSession: \(chatKey\) => abortActiveCodebuddyRun\(chatKey\)/, 'orchestrate_stop 接 abort')
  assert.match(cb, /deleteSessionArtifacts: deleteCodebuddySessionArtifacts/, 'orchestrate_delete_session 同链路')
  // AGENT_DONE observer：完成推送（beta.33 机制）对 codebuddy 生效
  assert.match(cb, /channel === CODEBUDDY_CHANNELS\.AGENT_DONE\) orchestrator\.notifyOrchestratorTurnDone\(args\[0\]\)/, 'safeSend 必须单点上报 turn done（queue 出队与完成推送依赖）')
  // AGENT_QUERY 抽具名函数（IPC 与编排程序化入口共用，零分叉）
  assert.match(cb, /async function handleCodebuddyAgentQuery\(event, \{/, 'AGENT_QUERY handler 抽函数')
  assert.match(cb, /ipcMain\.handle\(CODEBUDDY_CHANNELS\.AGENT_QUERY, \(event, payload\) => handleCodebuddyAgentQuery\(event, payload\)\)/, 'IPC handler 复用抽函数')
  // resume 兜底：编排派发带 cliSessionIdOverride（UI 不发该字段行为不变）
  assert.match(cb, /cliSessionId: cliSessionIdOverride/, 'AGENT_QUERY 支持 cliSessionIdOverride 参数')
  assert.match(cb, /cliSessionIds\.get\(sessionId\) \|\| String\(cliSessionIdOverride \|\| ''\)\.trim\(\)/, 'resume 链路：内存 Map 优先，编排 override 兜底')
  // chatKey 规范化（P3 不歧义方案）：扫描池 chatKey 加 codebuddy-session- 前缀，
  // 与渲染端 chat.sessionId 派生同族——前缀推断（commanderProviderOf）唯一依据
  assert.match(cb, /chatKey: `codebuddy-session-\$\{s\.cliSessionId\}`/, '扫描池 chatKey 必须规范成 codebuddy-session-<cliSessionId>')
  // create cwd 门（不静默落任意目录）
  assert.match(cb, /编排目标缺少工作区目录（cwd）/, 'dep 派发 cwd 为空必须明确报错')
  // image_paths → base64（dep 入口形状转换，与 claude dataUrl / codex bridge 同位）
  assert.match(cb, /loadLocalImageAsCodebuddyBase64\(/, '图片附件入口形状转换')

  // IPC 通道注册（命名族：codebuddy:<verb>-<noun）+ preload 桥
  const channels = read('packages/agent/shared/ipcChannels.js')
  assert.match(channels, /ORCHESTRATE_ENSURE_SESSION: 'codebuddy:orchestrate-ensure-session'/, '渲染端物化通道（对齐 claude/codex 同名通道）')
  const preload = read('packages/agent/preload/index.js')
  assert.match(preload, /onCodebuddyOrchestrateEnsureSession: \(callback\) => ipcRenderer\.on\(CODEBUDDY_CHANNELS\.ORCHESTRATE_ENSURE_SESSION, \(_, data\) => callback\(data\)\)/, 'preload 物化订阅桥')
  assert.match(preload, /removeAllListeners\(CODEBUDDY_CHANNELS\.ORCHESTRATE_ENSURE_SESSION\)/, 'off 批量解绑必须含物化通道（防切项目泄漏监听）')

  // 渲染端物化：主进程 ORCHESTRATE_ENSURE_SESSION → chat 物化（chat.sessionId
  // 显式覆盖防二次前缀）+ 启动运行态对账
  const vue = read('packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue')
  assert.match(vue, /async function onOrchestrateEnsureSession\(data\)/, '物化入口函数')
  assert.match(vue, /listen\('onOrchestrateEnsureSession', onOrchestrateEnsureSession\)/, 'onMounted 订阅物化事件')
  assert.match(vue, /async function reconcileActiveRuns\(\)/, '运行态对账抽函数（启动恢复/物化后共用）')
})

test('antigravity 编排接入（P3）：声明式 dep + ACP 图片 + done observer + 官方删除链路', () => {
  const registration = require('../packages/agent/electron/providers/antigravity')
  const declared = registration.orchestration
  assert.equal(registration.sessionKeyPrefix, 'antigravity-session-')
  assert.equal(declared.createPrefix, 'session-orch-ag-')
  assert.equal(declared.startupWindowMs, 8000)
  assert.equal(declared.launchResult, 'accepted')
  assert.equal(declared.fallbackScope, 'all')
  assert.equal(declared.legacyFallback, false)
  assert.deepEqual(declared.runMode.values, ['auto', 'default', 'plan'])
  assert.equal(declared.runMode.default, 'auto')
  assert.equal(typeof declared.deps, 'function', 'dep 必须由注册项惰性提供')

  const agent = read('packages/agent/electron/antigravityAgent.js')
  assert.match(agent, /listProjectSessions: scanProjectSessions/, '编排列表复用 ACP session/list 扫描')
  assert.match(agent, /runProgrammaticQuery,/, '程序化入口注入 dep')
  assert.match(agent, /getRuntimeState: getOrchestrationRuntimeState/, '运行态注入 dep')
  assert.match(agent, /claimSession,/, '会话认领注入 dep')
  assert.match(agent, /abortSession,/, '停止注入 dep')
  assert.match(agent, /deleteSessionArtifacts,/, '删除注入 dep')
  assert.match(agent, /ORCHESTRATE_ENSURE_SESSION/, '必须先物化目标 chat')
  assert.match(agent, /_orchestrated: \{ by: payload\?\._orchestration\?\.by/, '必须生成编排用户气泡')
  assert.match(agent, /notifyOrchestratorTurnDone\(donePayload\)/, '正常 done 必须通知编排核心')
  assert.match(agent, /notifyOrchestratorTurnDone\(done\)/, 'preflight 失败补发 done 也必须通知')
  assert.match(agent, /ORCHESTRATION_IMAGE_MAX_BYTES = 20 \* 1024 \* 1024/, '编排单图 20MiB 上限')
  assert.match(agent, /base64: buffer\.toString\('base64'\), mediaType/, 'image_paths 转 ACP 可消费的 base64/mediaType')
  assert.match(agent, /toAcpPromptContent\(run\)/, '实际发送仍走 P1 ACP image block 主链路')
  assert.match(agent, /'conversations', 'clean', '--yes', cliSessionId/, '删除必须走 agy 官方会话清理，不手改官方 SQLite')

  const channels = require('../packages/agent/shared/ipcChannels')
  assert.equal(channels.ANTIGRAVITY_CHANNELS.ORCHESTRATE_ENSURE_SESSION, 'antigravity:orchestrate-ensure-session')
  const preload = read('packages/agent/preload/index.js')
  assert.match(preload, /createAgentBridge/, '声明式 preload 工厂存在')
  const channelDef = read('packages/agent/shared/channels/antigravity.js')
  assert.match(channelDef, /ORCHESTRATE_ENSURE_SESSION: \{ api: 'onAntigravityOrchestrateEnsureSession', kind: 'on' \}/)

  assert.equal(typeof registration.sessionIndex.panelStateFile, 'function')
  assert.equal(registration.homeMetrics.transcript.depth, 3)
  assert.equal(registration.homeMetrics.transcript.scanMode, 'tail')
  assert.equal(typeof registration.homeMetrics.transcript.readUsageRow, 'function')
  assert.equal(typeof registration.title.extractTextFromRow, 'function')
})

test('codebuddy preload：登录状态订阅返回解绑函数，解绑只摘自己这个监听器（上线前审查 D9）', () => {
  // preload 是纯工厂（createAgentBridge(ipcRenderer)），ipcRenderer 用最小 mock
  const { createAgentBridge } = require('../packages/agent/preload/index.js')
  const listeners = new Map()
  const ipcRenderer = {
    on: (channel, fn) => {
      if (!listeners.has(channel)) listeners.set(channel, new Set())
      listeners.get(channel).add(fn)
      return ipcRenderer // Electron 语义：on() 返回 ipcRenderer 自身，不是解绑函数
    },
    removeListener: (channel, fn) => { listeners.get(channel)?.delete(fn); return ipcRenderer },
    removeAllListeners: (channel) => { listeners.delete(channel); return ipcRenderer },
    invoke: () => Promise.resolve(undefined),
    send: () => {},
    sendSync: () => undefined,
  }
  const bridge = createAgentBridge(ipcRenderer)

  const { CODEBUDDY_CHANNELS } = require('../packages/agent/shared/ipcChannels')
  const channel = CODEBUDDY_CHANNELS.LOGIN_STATE
  const seenByPanelInstance = []
  const seenBySettingsInstance = []
  createAgentBridge(ipcRenderer).onCodebuddyLoginState((data) => seenByPanelInstance.push(data))
  const offSettingsInstance = bridge.onCodebuddyLoginState((data) => seenBySettingsInstance.push(data))
  assert.equal(typeof offSettingsInstance, 'function', 'onCodebuddyLoginState 必须返回解绑函数（旧实现返回 ipcRenderer 对象，卸载时调用会抛 TypeError，监听摘不掉）')

  const push = (payload) => { for (const fn of [...(listeners.get(channel) || [])]) fn({}, payload) }
  push({ state: 'url-ready', authorizationUrl: 'https://copilot.tencent.com/x' })
  assert.equal(seenByPanelInstance.length, 1)
  assert.equal(seenBySettingsInstance.length, 1)

  // 共享设置页关掉：只摘设置页实例这一个监听，面板内嵌实例照常收
  offSettingsInstance()
  push({ state: 'logged-in' })
  assert.equal(seenBySettingsInstance.length, 1, '已解绑的实例不再收到推送')
  assert.equal(seenByPanelInstance.length, 2, '其它订阅方不受影响')

  // 面板卸载的整频道清空仍覆盖 LOGIN_STATE
  bridge.offCodebuddyAgentListeners()
  push({ state: 'exited' })
  assert.equal(seenByPanelInstance.length, 2, 'offCodebuddyAgentListeners 之后不再有残留监听')
})

test('AGY 编排嵌入与新建会话标题锁定契约：只读 MCP 独立命名 + MCP instructions + ACP systemPrompt 引导 + create 标题锁定', () => {
  const orch = read('packages/agent/electron/shared/orchestrator.js')
  assert.match(orch, /ORCHESTRATOR_READONLY_MCP_SERVER_NAME = 'mindcraft-orchestrator-readonly'/, '只读 worker MCP 必须有独立 serverName 防覆盖全局懒加载 schema')
  assert.match(orch, /function buildOrchestratorInstructions\(/, '编排核心必须统一输出 MCP instructions 并区分宿主会话编排与 CLI 内置子智能体')
  assert.match(orch, /persistOrchestratedCreateTitle\(/, 'orchestrate_send create 必须将显式标题作为用户级标题持久化锁定')

  const httpBridge = read('packages/agent/electron/orchestratorBridge/httpServer.js')
  assert.match(httpBridge, /body\.op === '__instructions'/, 'HTTP bridge 必须暴露 __instructions 查询')
  const stdioMcp = read('packages/agent/electron/orchestratorBridge/mcpStdioServer.js')
  assert.match(stdioMcp, /op: '__instructions'/, 'stdio MCP initialize 必须返回 instructions 供 CLI 生成 instructions.md / 提示')

  const agyMcp = read('packages/agent/electron/antigravity/orchestratorMcp.js')
  assert.match(agyMcp, /ORCHESTRATOR_READONLY_MCP_SERVER_NAME/, 'AGY worker turn 必须切换为只读 serverName')
  assert.match(agyMcp, /buildAntigravityOrchestratorSystemPrompt/, 'AGY 必须提供宿主会话编排 vs invoke_subagent 区分引导词')

  const acpTransport = read('packages/agent/electron/antigravity/acpTransport.js')
  assert.match(acpTransport, /agentCapabilities\?\._meta\?\.antigravity\?\.systemPrompt\?\.append === true/, '仅在 ACP 宣告支持时经 _meta.antigravity.systemPrompt.append 注入宿主编排说明')

  const shell = read('packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue')
  assert.match(shell, /summary\.titleSource === 'user'/, '渲染端物化与后台扫描合并必须尊重用户级锁定标题')
})

test('跨窗口改名广播与 AGY 存量手动改名治愈契约：ORCHESTRATOR_SESSION_RENAMED + preload 解绑 + 壳层实时同步 + panelState 回填', () => {
  const { CORE_CHANNELS } = require('../packages/agent/shared/ipcChannels')
  assert.equal(CORE_CHANNELS.ORCHESTRATOR_SESSION_RENAMED, 'core-orchestrator-session-renamed')

  const { createAgentBridge } = require('../packages/agent/preload/index.js')
  const listeners = new Map()
  const ipcRenderer = {
    on: (ch, fn) => {
      if (!listeners.has(ch)) listeners.set(ch, new Set())
      listeners.get(ch).add(fn)
      return ipcRenderer
    },
    removeListener: (ch, fn) => { listeners.get(ch)?.delete(fn); return ipcRenderer },
    removeAllListeners: (ch) => { listeners.delete(ch); return ipcRenderer },
    invoke: () => Promise.resolve(undefined),
    send: () => {},
    sendSync: () => undefined,
  }
  const bridge = createAgentBridge(ipcRenderer)
  const receivedA = []
  const receivedB = []
  const offA = bridge.onOrchestratorSessionRenamed(data => receivedA.push(data))
  bridge.onOrchestratorSessionRenamed(data => receivedB.push(data))
  assert.equal(typeof offA, 'function')

  const emit = payload => {
    for (const fn of [...(listeners.get(CORE_CHANNELS.ORCHESTRATOR_SESSION_RENAMED) || [])]) fn({}, payload)
  }
  emit({ provider: 'antigravity', chatKey: 'k1', title: '中文标题1', titleSource: 'user' })
  assert.equal(receivedA.length, 1)
  assert.equal(receivedB.length, 1)
  offA()
  emit({ provider: 'antigravity', chatKey: 'k1', title: '中文标题2', titleSource: 'user' })
  assert.equal(receivedA.length, 1, '已解绑监听器不再接收改名广播')
  assert.equal(receivedB.length, 2, '其他窗口监听器照常接收改名广播')

  const orch = read('packages/agent/electron/shared/orchestrator.js')
  assert.match(orch, /function broadcastSessionRenamed\(/, '编排核心统一提供改名广播与 provider 运行态同步')
  assert.match(orch, /rt\?\.onSessionRenamed\?\.\(/, '改名广播必须同步回调 provider onSessionRenamed')

  const sessionIpc = read('packages/agent/electron/sessionInstructionIpc.js')
  assert.match(sessionIpc, /broadcastSessionRenamed\(/, 'AGENT_SET_SESSION_TITLE 必须复用同一改名广播通知')

  const agyAgent = read('packages/agent/electron/antigravityAgent.js')
  assert.match(agyAgent, /onSessionRenamed: \(\{ chatKey, cliSessionId, title \}\) => lockSessionTitle/, 'AGY orchestrationDeps 必须实时更新 lockedTitles')
  assert.match(agyAgent, /backfillUserTitlesFromPanelState\(db, 'antigravity', state\)/, 'AGY 加载面板状态必须一次性回填存量手动改名到 SQLite')

  const shell = read('packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue')
  assert.match(shell, /onOrchestratorSessionRenamed\?\.\(/, 'CliAgentPanelShell 必须监听跨窗口改名广播并持久化')
  assert.match(shell, /existing\.titleSource = 'user'/, 'onOrchestrateEnsureSession 命中已挂载会话时也必须升级用户级标题锁')
})
