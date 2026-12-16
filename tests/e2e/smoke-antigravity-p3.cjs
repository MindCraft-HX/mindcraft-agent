#!/usr/bin/env node
'use strict'

/**
 * Antigravity P3 真实编排冒烟（本机反代；不进 CI）。
 * 经生产 registerAgentIPCs + 注册项 dep + orchestrator 工具执行 create/send/wait/stop/rename/delete。
 * 禁止 agy login/logout；只使用 ACP 与 agy conversations clean 官方删除命令。
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '../..')
const BASE_URL = 'https://api.mindcraft.com.cn/antigravity'
const KEY_FILE = path.join(ROOT, 'docs/local/antigravity-proxy/runtime/server-keys.json')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function createIpcTransport() {
  const handlers = new Map()
  const listeners = new Map()
  const emit = (channel, payload) => {
    for (const listener of listeners.get(channel) || []) listener({}, payload)
  }
  const ipcMain = {
    handle(channel, handler) {
      if (handlers.has(channel)) throw new Error(`duplicate handler: ${channel}`)
      handlers.set(channel, handler)
    },
    on(channel, handler) {
      if (!listeners.has(channel)) listeners.set(channel, new Set())
      listeners.get(channel).add(handler)
    },
    once() {}, removeHandler(channel) { handlers.delete(channel) },
  }
  const renderer = {
    invoke: (channel, ...args) => Promise.resolve().then(() => {
      const handler = handlers.get(channel)
      if (!handler) throw new Error(`missing handler: ${channel}`)
      return handler({ sender: { send: emit } }, ...args)
    }),
    send() {}, sendSync: () => undefined,
    on(channel, listener) {
      if (!listeners.has(channel)) listeners.set(channel, new Set())
      listeners.get(channel).add(listener)
      return () => renderer.removeListener(channel, listener)
    },
    removeListener(channel, listener) { listeners.get(channel)?.delete(listener) },
    removeAllListeners(channel) { listeners.delete(channel) },
  }
  return { ipcMain, renderer, handlers }
}

const transport = createIpcTransport()
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-agy-p3-user-'))
const pushed = []
const sender = {
  isDestroyed: () => false,
  send(channel, payload) {
    pushed.push({ channel, payload })
    for (const listener of transport.rendererListeners?.get(channel) || []) listener({}, payload)
  },
}
// renderer.on 的监听与 webContents.send 需要在同一脚本内闭环。
const rendererListeners = new Map()
transport.rendererListeners = rendererListeners
const originalOn = transport.renderer.on
transport.renderer.on = (channel, listener) => {
  if (!rendererListeners.has(channel)) rendererListeners.set(channel, new Set())
  rendererListeners.get(channel).add(listener)
  return () => rendererListeners.get(channel)?.delete(listener)
}
void originalOn

const electronStub = {
  app: {
    getPath: () => userData, getName: () => 'mindcraft-antigravity-p3-smoke', getVersion: () => '0.0.0',
    isReady: () => true, on() {}, whenReady: () => Promise.resolve(),
  },
  ipcMain: transport.ipcMain,
  BrowserWindow: { getAllWindows: () => [{ isDestroyed: () => false, webContents: sender }] },
  webContents: { getAllWebContents: () => [sender] },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
  shell: {}, nativeTheme: {},
}
const electronResolved = require.resolve('electron')
require.cache[electronResolved] = { id: electronResolved, filename: electronResolved, loaded: true, exports: electronStub, children: [], parent: null, path: electronResolved, isPreloading: false }

class MemoryConf {
  constructor() { this.values = new Map() }
  get(key, fallback) { return this.values.has(key) ? this.values.get(key) : fallback }
  set(key, value) { this.values.set(key, value) }
  delete(key) { this.values.delete(key) }
}
const confResolved = require.resolve('electron-conf')
require.cache[confResolved] = { id: confResolved, filename: confResolved, loaded: true, exports: { Conf: MemoryConf }, children: [], parent: null, path: confResolved, isPreloading: false }

const req = relative => require(path.join(ROOT, 'packages/agent', relative))
for (const [relative, setupName, resetName] of [
  ['electron/claudeAgent.js', 'setupClaudeHandlers', 'resetClaudeRuntime'],
  ['electron/codexAgent.js', 'setupCodexCliHandlers', 'resetCodexRuntime'],
  ['electron/codebuddyAgent.js', 'setupCodebuddyCliHandlers', 'resetCodebuddyRuntime'],
]) {
  const module = req(relative)
  module[setupName] = () => {}
  module[resetName] = () => {}
}
req('electron/claudeAgent.js').getClaudeProviderStorage = () => ({
  confGet: async () => null, confSet: async () => {}, getMindCraftUserDataDir: () => userData,
  readRuntimeConfigFromUserSettingsFile: () => ({}),
})
req('electron/codexAgent.js').getCodexProviderStorage = () => ({ readProviders: async () => [], readCodexConfigTomlRaw: () => '' })

const productionEntry = req('electron/index.js')
const orchestrator = req('electron/shared/orchestrator.js')
const { ANTIGRAVITY_CHANNELS: CHANNELS } = req('shared/ipcChannels.js')
const { createAgentBridge } = req('preload/index.js')
const bridge = createAgentBridge(transport.renderer)
const { getAntigravityTranscriptPath } = req('electron/antigravity/historyReader.js')

let failures = 0
function check(label, condition, detail = '') {
  console.log(`[${condition ? 'PASS' : 'FAIL'}] ${label}${detail ? ` — ${detail}` : ''}`)
  if (!condition) failures += 1
}
function resultBody(result) {
  const text = result?.content?.[0]?.text || ''
  try { return JSON.parse(text) } catch (_) { return { error: text } }
}
function assertTool(result, label) {
  const body = resultBody(result)
  check(label, result?.isError === false, body.error || '')
  if (result?.isError !== false) throw new Error(`${label}: ${body.error || 'unknown tool error'}`)
  return body
}
const commander = {
  cwd: '', provider: 'claude',
  commander: { provider: 'claude', chatKey: 'session-p3-real-commander', cwd: '' },
}

async function main() {
  const keyPayload = JSON.parse(fs.readFileSync(KEY_FILE, 'utf8'))
  const apiKey = String(keyPayload.key_user || '').trim()
  if (!apiKey) throw new Error('key_user is empty')
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-agy-p3-work-'))
  commander.cwd = workDir
  commander.commander.cwd = workDir
  const title = `P3 Real Smoke ${Date.now()}`
  let target = null
  let cliSessionId = ''
  let deleted = false
  try {
    productionEntry.registerAgentIPCs(transport.ipcMain, {
      onWorkspaceOpened() {}, isWorkspaceAuthorized: () => true, getParentWindow: () => null,
    })
    orchestrator._internal.setDbUserDataDirForTest(userData)
    check('production IPC + declarative dep ready', transport.handlers.has(CHANNELS.AGENT_QUERY)
      && orchestrator.PROVIDERS.includes('antigravity'))
    await bridge.antigravitySetApiConfig({ apiKey, baseUrl: BASE_URL, runMode: 'default' })

    // create + send + image_paths→ACP image + wait:true。
    const first = await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
      session: title,
      prompt: '附件图片的主要颜色是什么？只回答颜色。',
      create: true, wait: false, notify: false,
      image_paths: [path.join(ROOT, 'tests/fixtures/codebuddy/red16.png')],
      provider: 'antigravity',
    }, commander)
    const created = assertTool(first, 'orchestrate create/send with real image')
    check('create prefix present', created.created === true && Boolean(created.target?.chatKeyTail), created.target?.chatKeyTail || '')
    target = [...orchestrator._internal.getOrchestratedTargetsForTest().values()].find(item => item.chatKey.endsWith(created.target.chatKeyTail))
    check('orchestrated target registered with create prefix', target?.chatKey.startsWith('session-orch-ag-') === true)
    const firstWait = await orchestrator.dispatchOrchestratorTool('orchestrate_wait', {
      sessions: [target.chatKey.slice(-8)], timeout_seconds: 180, provider: 'antigravity',
    }, commander)
    const firstWaitBody = assertTool(firstWait, 'orchestrate wait for create turn')
    check('create turn completed', firstWaitBody.allDone === true && firstWaitBody.results[0]?.done === true,
      JSON.stringify(firstWaitBody.results || null))
    if (!firstWaitBody.results[0]?.done) throw new Error(`first turn did not finish: ${JSON.stringify(firstWaitBody.results || null)}`)
    const firstDone = pushed.find(item => item.channel === CHANNELS.AGENT_DONE && item.payload.sessionId === target?.chatKey)
    cliSessionId = firstDone?.payload?.cliSessionId || ''
    check('official cliSessionId bound', Boolean(cliSessionId))
    const firstText = pushed.filter(item => item.channel === CHANNELS.AGENT_MESSAGE && item.payload.sessionId === target?.chatKey)
      .map(item => item.payload.msg).filter(msg => msg?.type === 'assistant')
      .flatMap(msg => msg.message?.content || []).map(block => block.text || '').join('')
    check('real ACP image answer', /红色|red/i.test(firstText), firstText.slice(0, 80))
    check('ensure + orchestrated user UI receipts', pushed.some(item => item.channel === CHANNELS.ORCHESTRATE_ENSURE_SESSION && item.payload.chatKey === target?.chatKey)
      && pushed.some(item => item.channel === CHANNELS.AGENT_MESSAGE && item.payload.msg?._orchestrated))

    // 第二轮长回复：send → stop → wait。
    const second = await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
      session: target.chatKey.slice(-8), prompt: '请写一篇至少 3000 字的中文散文，讨论本地优先软件，不要使用工具。',
      wait: false, notify: false, provider: 'antigravity',
    }, commander)
    assertTool(second, 'second send reuses orchestration chatKey')
    await sleep(800)
    const stopped = await orchestrator.dispatchOrchestratorTool('orchestrate_stop', {
      session: target.chatKey.slice(-8), provider: 'antigravity',
    }, commander)
    const stopBody = assertTool(stopped, 'orchestrate stop')
    check('running turn accepted stop', stopBody.stopped === true)
    const waited = await orchestrator.dispatchOrchestratorTool('orchestrate_wait', {
      sessions: [target.chatKey.slice(-8)], timeout_seconds: 30, provider: 'antigravity',
    }, commander)
    const waitBody = assertTool(waited, 'wait after stop')
    check('aborted done observed', waitBody.allDone === true
      && waitBody.results.some(item => item.done && (item.reason === 'aborted' || item.reason === 'completed' || item.reason === 'already-idle')))

    // 用户级重命名后，扫描池必须保留 create chatKey 并可按新名解析。
    const renamedTitle = `P3 Renamed ${Date.now()}`
    const renamed = await orchestrator.dispatchOrchestratorTool('orchestrate_rename_session', {
      session: target.chatKey.slice(-8), title: renamedTitle, provider: 'antigravity',
    }, commander)
    const renameBody = assertTool(renamed, 'orchestrate rename')
    check('rename persisted without degraded DB write', renameBody.renamed === true && renameBody.degraded !== true)
    const listed = await orchestrator.dispatchOrchestratorTool('orchestrate_list_sessions', {
      provider: 'antigravity', recent: true,
    }, commander)
    const listBody = assertTool(listed, 'list after rename')
    const renamedRow = listBody.sessions?.find(item => item.chatKey === target.chatKey)
    check('new title visible on same chatKey', renamedRow?.title === renamedTitle)

    const transcript = getAntigravityTranscriptPath(cliSessionId)
    const removed = await orchestrator.dispatchOrchestratorTool('orchestrate_delete_session', {
      session: target.chatKey.slice(-8), confirm: true, provider: 'antigravity',
    }, commander)
    const deleteBody = assertTool(removed, 'orchestrate delete')
    deleted = deleteBody.deleted === true
    check('official transcript and orchestration row deleted', deleteBody.transcriptFileDeleted === true
      && !fs.existsSync(transcript) && !orchestrator._internal.getOrchestratedTargetsForTest().has(target.chatKey))
    const scanned = await bridge.antigravityScanSessions({ cwd: workDir })
    check('official session/list no longer contains deleted conversation', !scanned.sessions?.some(item => item.cliSessionId === cliSessionId))

    console.log('SMOKE SUMMARY', JSON.stringify({
      createPrefix: target.chatKey.split('-').slice(0, 4).join('-') + '-', stop: stopBody.stopped,
      renamed: renameBody.renamed, deleted: deleteBody.deleted, transcriptDeleted: !fs.existsSync(transcript),
      oauthTriggered: false,
    }))
  } finally {
    if (!cliSessionId && target?.chatKey) await sleep(1000)
    if (!cliSessionId && target?.chatKey) {
      cliSessionId = req('electron/antigravityAgent.js').__test__.bindings.get(target.chatKey) || ''
    }
    if (!deleted && cliSessionId) {
      try {
        const transcript = getAntigravityTranscriptPath(cliSessionId)
        await req('electron/antigravityAgent.js').getAntigravityOrchestrationDeps().deleteSessionArtifacts(transcript)
      } catch (error) { console.error(`cleanup failed: ${error.message}`) }
    }
    await Promise.resolve(productionEntry.resetAllProviderRuntimes('antigravity-p3-smoke'))
    fs.rmSync(workDir, { recursive: true, force: true })
    fs.rmSync(userData, { recursive: true, force: true })
  }
  if (failures) throw new Error(`${failures} smoke checks failed`)
  console.log('ANTIGRAVITY P3 REAL ORCHESTRATION SMOKE OK')
}

main().catch(error => {
  console.error(`ANTIGRAVITY P3 REAL ORCHESTRATION SMOKE FAILED: ${error.stack || error.message}`)
  process.exitCode = 1
})
