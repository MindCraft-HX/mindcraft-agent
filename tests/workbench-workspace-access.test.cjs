'use strict'

// C4：workspace 注册接线 + 通道鉴权。
// - workspaceAccess 单例：项目打开登记 → cwd 授权判定（大小写/尾斜杠归一）
// - git workspace 双通道：注入授权判定时拒绝未注册 cwd，不执行 git 命令
// - main/agent 接线源码断言（注册只能来自可信流程）

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')

const {
  initWorkspaceAccess,
  getWorkspaceRegistry,
  registerOpenedWorkspace,
  isWorkspaceAuthorizedCwd,
} = require('../electron/workbench/workspaceAccess')
const { registerGitWorkspaceIpc } = require('../packages/agent/electron/gitWorkspace')
const { CORE_CHANNELS } = require('../packages/agent/shared/ipcChannels')

function createMockIpcMain() {
  const handlers = new Map()
  return {
    handlers,
    handle(channel, fn) { handlers.set(channel, fn) },
  }
}

test('workspaceAccess registers opened projects and authorizes normalized cwd', () => {
  initWorkspaceAccess({ realpath: p => `real:${p}`, now: () => 1000 })
  assert.equal(getWorkspaceRegistry() !== null, true)
  assert.equal(isWorkspaceAuthorizedCwd('D:/repo/a'), false)

  const entry = registerOpenedWorkspace({ cwd: 'D:\\Repo\\A\\', source: 'claude-project-scan' })
  assert.equal(entry.workspaceKey, 'cwd:d:/repo/a')
  assert.equal(entry.source, 'claude-project-scan')

  // 大小写/尾斜杠/反斜杠差异不影响授权判定（同一 workspaceKey 契约）
  assert.equal(isWorkspaceAuthorizedCwd('D:/repo/a'), true)
  assert.equal(isWorkspaceAuthorizedCwd('d:\\repo\\a\\'), true)
  assert.equal(isWorkspaceAuthorizedCwd('D:/repo/other'), false)
  assert.equal(isWorkspaceAuthorizedCwd(''), false)
})

test('workspaceAccess ignores invalid cwd and reports unregistered workspaces', () => {
  initWorkspaceAccess({ realpath: p => `real:${p}` })
  assert.equal(registerOpenedWorkspace({ cwd: '' }), null)
  assert.equal(registerOpenedWorkspace({}), null)
  assert.equal(isWorkspaceAuthorizedCwd('D:/repo/a'), false)
})

test('git workspace channels reject cwd that was never opened as a project', async () => {
  const ipc = createMockIpcMain()
  registerGitWorkspaceIpc(ipc, { isWorkspaceAuthorized: () => false })

  const changes = await ipc.handlers.get(CORE_CHANNELS.GIT_WORKSPACE_CHANGES)(null, { cwd: 'X:/never/registered' })
  assert.equal(changes.errorCode, 'WORKSPACE_NOT_AUTHORIZED')
  assert.equal(changes.isGitRepo, false)

  const diff = await ipc.handlers.get(CORE_CHANNELS.GIT_FILE_DIFF)(null, {
    cwd: 'X:/never/registered', relativePath: 'a.md', changeKind: 'unstaged',
  })
  assert.equal(diff.errorCode, 'WORKSPACE_NOT_AUTHORIZED')
  assert.equal(diff.diff, '')
})

test('git workspace channels serve authorized cwd and keep NO_CWD precedence', async () => {
  const ipc = createMockIpcMain()
  registerGitWorkspaceIpc(ipc, { isWorkspaceAuthorized: cwd => cwd === process.cwd() })

  // 未授权判定先于 git 执行；授权 cwd 走真实 service（本仓库即 git repo）
  const result = await ipc.handlers.get(CORE_CHANNELS.GIT_WORKSPACE_CHANGES)(null, { cwd: process.cwd() })
  assert.notEqual(result.errorCode, 'WORKSPACE_NOT_AUTHORIZED')

  // 空 cwd 仍是 NO_CWD（授权判定不替代入参校验）
  const noCwd = await ipc.handlers.get(CORE_CHANNELS.GIT_WORKSPACE_CHANGES)(null, { cwd: '' })
  assert.equal(noCwd.errorCode, 'NO_CWD')
})

test('git workspace channels keep legacy behavior without an authorization predicate', async () => {
  const ipc = createMockIpcMain()
  registerGitWorkspaceIpc(ipc)
  const result = await ipc.handlers.get(CORE_CHANNELS.GIT_WORKSPACE_CHANGES)(null, { cwd: '' })
  assert.equal(result.errorCode, 'NO_CWD')
})

test('workspace registration only happens through trusted main-side flows', () => {
  const root = path.resolve(__dirname, '..')
  const mainSource = fs.readFileSync(path.join(root, 'electron/main.js'), 'utf8')
  assert.ok(mainSource.includes('initWorkspaceAccess()'), 'main must init the registry before agent IPCs')
  assert.ok(mainSource.includes('onWorkspaceOpened: registerOpenedWorkspace'), 'agent scan flows must register opened projects')
  assert.ok(mainSource.includes('isWorkspaceAuthorized: isWorkspaceAuthorizedCwd'), 'workspace-scoped channels must receive the authorization predicate')
  assert.ok(mainSource.includes("source: 'select-directory'"), 'native directory dialog must register the picked directory')

  const agentIndex = fs.readFileSync(path.join(root, 'packages/agent/electron/index.js'), 'utf8')
  assert.ok(agentIndex.includes('registerGitWorkspaceIpc(targetIpcMain, { isWorkspaceAuthorized })'), 'git channels must receive the predicate')

  // 契约升级（P0.5c）：生产入口改为遍历注册项挂载，不再有逐家手写的 setupXxx 调用可锁。
  // 行为断言：把 claude / codex agent 模块的 setup 换成探针，执行平台挂载函数后，
  // 两家的 setup 必须按注册顺序各被调用一次，且收到同一个 onWorkspaceOpened。
  const claudeAgent = require('../packages/agent/electron/claudeAgent')
  const codexAgent = require('../packages/agent/electron/codexAgent')
  const agentEntry = require('../packages/agent/electron')
  const { getProvider } = require('../packages/agent/electron/providers')
  const setups = []
  const originals = [claudeAgent.setupClaudeHandlers, codexAgent.setupCodexCliHandlers]
  claudeAgent.setupClaudeHandlers = (options) => { setups.push(['claude', options]) }
  codexAgent.setupCodexCliHandlers = (options) => { setups.push(['codex', options]) }
  const onWorkspaceOpened = () => {}
  try {
    agentEntry.mountProviderHandlers(
      { onWorkspaceOpened },
      [getProvider('claude'), getProvider('codex')],
    )
  } finally {
    claudeAgent.setupClaudeHandlers = originals[0]
    codexAgent.setupCodexCliHandlers = originals[1]
  }
  assert.deepEqual(setups.map(([id]) => id), ['claude', 'codex'], 'claude and codex handlers must be mounted, in registry order')
  for (const [, options] of setups) {
    assert.equal(options.onWorkspaceOpened, onWorkspaceOpened, 'agent handlers must receive the workspace callback')
  }

  for (const [file, marker] of [
    ['packages/agent/electron/claudeAgent.js', "onWorkspaceOpened?.({ cwd, source: 'claude-project-scan' })"],
    ['packages/agent/electron/codexAgent.js', "onWorkspaceOpened?.({ cwd, source: 'codex-project-scan' })"],
  ]) {
    const source = fs.readFileSync(path.join(root, file), 'utf8')
    assert.ok(source.includes(marker), `${file} must register workspaces on project scan`)
  }
})
