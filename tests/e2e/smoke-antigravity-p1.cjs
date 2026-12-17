#!/usr/bin/env node
'use strict'

/**
 * Antigravity P1 真实主进程冒烟（需本机 agy + 指定反代，不进 CI）。
 *
 * 运行：node tests/e2e/smoke-antigravity-p1.cjs
 * 凭据：docs/local/antigravity-proxy/runtime/server-keys.json 的 key_user，仅注入 env，不打印。
 * 硬约束：绝不执行 agy login/logout；ACP 全程有 OAuth 守护；不启动 headless 对话，
 * 因而不存在可附加 --print-timeout 的 headless 进程（headless 约定值为 30s）。
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '../..')
const BASE_URL = 'https://api.mindcraft.com.cn/antigravity'
const KEY_FILE = path.join(ROOT, 'docs/local/antigravity-proxy/runtime/server-keys.json')

function createIpcTransport() {
  const handlers = new Map()
  const listeners = new Map()
  const emit = (channel, payload) => {
    for (const listener of listeners.get(channel) || []) listener({}, payload)
  }
  const invokeHandler = (channel, ...args) => {
    const handler = handlers.get(channel)
    if (!handler) throw new Error(`No handler registered for '${channel}'`)
    return handler({ sender: { send: emit } }, ...args)
  }
  const ipcMain = {
    handle(channel, handler) {
      if (handlers.has(channel)) throw new Error(`Attempted to register a second handler for '${channel}'`)
      handlers.set(channel, handler)
    },
    on(channel, handler) {
      if (!listeners.has(channel)) listeners.set(channel, new Set())
      listeners.get(channel).add(handler)
    },
    once() {}, removeHandler(channel) { handlers.delete(channel) },
  }
  const renderer = {
    invoke: (channel, ...args) => Promise.resolve().then(() => invokeHandler(channel, ...args)),
    send() {}, sendSync: () => undefined,
    on(channel, listener) {
      if (!listeners.has(channel)) listeners.set(channel, new Set())
      listeners.get(channel).add(listener)
      return () => renderer.removeListener(channel, listener)
    },
    removeListener(channel, listener) { listeners.get(channel)?.delete(listener) },
    removeAllListeners(channel) { listeners.delete(channel) },
  }
  return { ipcMain, renderer, handlers, invokeHandler }
}

const transport = createIpcTransport()
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-agy-smoke-user-'))
const electronStub = {
  app: {
    getPath: () => userData,
    getName: () => 'mindcraft-antigravity-p1-smoke', getVersion: () => '0.0.0',
    isReady: () => true, on() {}, whenReady: () => Promise.resolve(),
  },
  ipcMain: transport.ipcMain,
  BrowserWindow: { getAllWindows: () => [] },
  webContents: { getAllWebContents: () => [] },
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
// 只桩掉其它 provider 的 setup/reset；Antigravity 必须走自己的真实生产实现。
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
const { ANTIGRAVITY_CHANNELS: CHANNELS } = req('shared/ipcChannels.js')
const { createAgentBridge } = req('preload/index.js')
const bridge = createAgentBridge(transport.renderer)
const pushed = []
const offs = [
  bridge.onAntigravityAgentMessage(payload => pushed.push({ channel: CHANNELS.AGENT_MESSAGE, payload })),
  bridge.onAntigravityAgentMetrics(payload => pushed.push({ channel: CHANNELS.AGENT_METRICS, payload })),
  bridge.onAntigravityAgentDone(payload => pushed.push({ channel: CHANNELS.AGENT_DONE, payload })),
  bridge.onAntigravityPermissionRequest(payload => pushed.push({ channel: CHANNELS.PERMISSION_REQUEST, payload })),
]

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
let failures = 0
function check(label, condition, detail = '') {
  console.log(`[${condition ? 'PASS' : 'FAIL'}] ${label}${detail ? ` — ${detail}` : ''}`)
  if (!condition) failures += 1
}

async function waitDone(chatKey, runId, { timeoutMs = 90000, allowPermissions = true } = {}) {
  const answered = new Set()
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (allowPermissions) {
      for (const item of pushed.filter(item => item.channel === CHANNELS.PERMISSION_REQUEST && item.payload.sessionId === chatKey)) {
        const id = item.payload.request.requestId
        if (answered.has(id)) continue
        answered.add(id)
        await bridge.antigravityRespondPermission({ sessionId: chatKey, requestId: id, optionId: 'allow' })
      }
    }
    const done = pushed.find(item => item.channel === CHANNELS.AGENT_DONE
      && item.payload.sessionId === chatKey && item.payload.runId === runId)
    if (done) return done.payload
    await sleep(100)
  }
  const messages = pushed.filter(item => item.payload?.sessionId === chatKey)
  const stage = messages.map(item => item.channel === CHANNELS.AGENT_MESSAGE
    ? `${item.payload.msg?.type}:${item.payload.msg?.subtype || item.payload.msg?.item?.type || ''}`
    : item.channel.split(':').pop()).slice(-16)
  throw new Error(`Timed out waiting for AGENT_DONE: ${chatKey}; stages=${stage.join(',') || 'none'}`)
}

function runMessages(chatKey, runId) {
  return pushed.filter(item => item.channel === CHANNELS.AGENT_MESSAGE
    && item.payload.sessionId === chatKey && item.payload.msg?._runId === runId).map(item => item.payload.msg)
}

async function main() {
  const keyPayload = JSON.parse(fs.readFileSync(KEY_FILE, 'utf8'))
  const apiKey = String(keyPayload.key_user || '').trim()
  if (!apiKey) throw new Error('key_user is empty')
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-agy-p1-smoke-'))
  fs.writeFileSync(path.join(workDir, 'smoke-note.txt'), 'antigravity production smoke\nsecond line\n')
  const chatKey = `antigravity-session-smoke-${Date.now()}`
  let cliSessionId = ''
  try {
    productionEntry.registerAgentIPCs(transport.ipcMain, {
      onWorkspaceOpened() {}, isWorkspaceAuthorized: () => true, getParentWindow: () => null,
    })
    check('production registerAgentIPCs + declarative preload registered', transport.handlers.has(CHANNELS.AGENT_QUERY)
      && transport.handlers.has(CHANNELS.CHECK_ENVIRONMENT) && typeof bridge.antigravityAgentQuery === 'function')

    const environment = await bridge.antigravityCheckEnvironment(false)
    const cli = environment.antigravity || {}
    check('CLI discovery/version/ACP capabilities', cli.installed && cli.compatible && cli.version === '1.5.31', `v${cli.version || 'unknown'}`)

    await bridge.antigravityActivateProvider({
      providers: [{ name: 'P1 Live', key: apiKey, url: BASE_URL, model: '', thoughtLevel: '', runMode: 'default', noProxy: true }],
      activeIdx: 0,
    })
    const publicConfig = await bridge.antigravityGetApiConfig()
    check('proxy config roundtrip without key disclosure', publicConfig.hasApiKey === true
      && publicConfig.baseUrl === BASE_URL && !('apiKey' in publicConfig))

    const capability = await bridge.antigravityGetSessionCapabilities({ cwd: workDir })
    const thought = capability.configOptions?.find(option => option.id === 'thought_level')
    check('runtime models/modes/thought_level are available', capability.ok === true
      && capability.models?.availableModels?.length > 0 && thought?.options?.length > 0,
    `${capability.models?.availableModels?.length || 0} models / ${thought?.options?.length || 0} thought levels`)
    if (process.env.ANTIGRAVITY_P1_CAPABILITIES_ONLY === '1') return

    // 1) 流式文本 + 只读工具卡 + 用量。
    const first = await bridge.antigravityAgentQuery({
      sessionId: chatKey, cwd: workDir, permissionPolicy: 'callback',
      prompt: '请用 read_file 工具读取当前目录 smoke-note.txt，并只原样回复它的第一行。',
    })
    check('first ACP turn accepted', first.accepted === true && Boolean(first.runId))
    const firstDone = await waitDone(chatKey, first.runId)
    cliSessionId = firstDone.cliSessionId
    const firstMessages = runMessages(chatKey, first.runId)
    const firstText = firstMessages.filter(msg => msg.type === 'assistant').flatMap(msg => msg.message.content).map(block => block.text || '').join('')
    const firstTools = firstMessages.filter(msg => msg.type.startsWith('item.') && msg.item && !['reasoning', 'error'].includes(msg.item.type))
    const firstMetrics = pushed.filter(item => item.channel === CHANNELS.AGENT_METRICS && item.payload.sessionId === chatKey && item.payload._runId === first.runId)
    check('streaming assistant + read_file tool card', firstDone.reason === 'completed'
      && firstText.includes('antigravity production smoke') && firstTools.some(msg => msg.item.name === 'read_file'))
    check('turn usage + ACP context metrics', firstMetrics.some(item => item.payload.scope === 'turn-final'
      && item.payload.inputTokens > 0 && item.payload.outputTokens > 0 && item.payload.contextSize > 0))

    // 2) 写文件权限请求经生产 IPC 允许，并验证 diff 工具卡与真实落盘。
    const second = await bridge.antigravityAgentQuery({
      sessionId: chatKey, cwd: workDir, permissionPolicy: 'callback',
      prompt: '请用 write_file 在当前目录创建 agent-created.txt，内容严格为 hello-from-antigravity（换行结尾），完成后只回复 DONE。',
    })
    const secondDone = await waitDone(chatKey, second.runId)
    const secondMessages = runMessages(chatKey, second.runId)
    check('permission allow + file_change card + real write', secondDone.reason === 'completed'
      && fs.readFileSync(path.join(workDir, 'agent-created.txt'), 'utf8') === 'hello-from-antigravity\n'
      && secondMessages.some(msg => msg.item?.type === 'file_change' && msg.item.status === 'completed'))

    // 3) session/cancel；只有无响应时才由 transport 杀进程树兜底。
    const third = await bridge.antigravityAgentQuery({
      sessionId: chatKey, cwd: workDir, permissionPolicy: 'callback',
      prompt: '请写一篇至少 3000 字的中文散文，讨论本地优先软件，不要使用工具。',
    })
    await sleep(1000)
    const abort = await bridge.antigravityAgentAbort(chatKey)
    const thirdDone = await waitDone(chatKey, third.runId, { timeoutMs: 30000 })
    check('abort returns cancelled with bounded finalization', abort.ok === true && thirdDone.reason === 'aborted')

    // 4) ACP image block（真实红色 PNG），不经过 headless。
    const image = fs.readFileSync(path.join(ROOT, 'tests/fixtures/codebuddy/red16.png')).toString('base64')
    const fourth = await bridge.antigravityAgentQuery({
      sessionId: chatKey, cwd: workDir, permissionPolicy: 'callback',
      prompt: '附件图片的主要颜色是什么？只回答颜色。', images: [{ base64: image, mediaType: 'image/png' }],
    })
    const fourthDone = await waitDone(chatKey, fourth.runId)
    const fourthText = runMessages(chatKey, fourth.runId).filter(msg => msg.type === 'assistant')
      .flatMap(msg => msg.message.content).map(block => block.text || '').join('')
    check('ACP image input is recognized by the real model', fourthDone.reason === 'completed' && /红色|red/i.test(fourthText))

    // 5) 官方 transcript（含图片 media）与 session/list 的 cwd 过滤。
    const history = await bridge.antigravityGetSession({ sessionId: chatKey, cliSessionId })
    const media = history.events?.filter(event => event.type === 'user').flatMap(event => event.media || [])
    check('official transcript history + restored image media', history.exists === true
      && history.source === 'official_transcript' && history.events.length > 0
      && media.some(item => item.mimeType === 'image/png' && item.readable === true && item.data))
    const scanned = await bridge.antigravityScanSessions({ cwd: workDir })
    check('session/list filtered to current cwd', Array.isArray(scanned.sessions)
      && scanned.sessions.some(session => session.cliSessionId === cliSessionId)
      && scanned.sessions.every(session => session.cliSessionId))

    console.log('SMOKE SUMMARY', JSON.stringify({
      cliVersion: cli.version, sessionBound: Boolean(cliSessionId),
      streamMessages: firstMessages.length, toolCards: firstTools.length + secondMessages.filter(msg => msg.item?.type === 'file_change').length,
      metricSamples: firstMetrics.length, historyEvents: history.events?.length || 0,
      listedSessions: scanned.sessions?.length || 0, oauthTriggered: false,
    }))
  } finally {
    for (const off of offs) typeof off === 'function' && off()
    productionEntry.resetAllProviderRuntimes('antigravity-p1-smoke')
    await sleep(100)
    fs.rmSync(workDir, { recursive: true, force: true })
    fs.rmSync(userData, { recursive: true, force: true })
  }
  if (failures) throw new Error(`${failures} smoke checks failed`)
  console.log('ANTIGRAVITY P1 REAL SMOKE OK')
}

main().catch(error => {
  console.error(`ANTIGRAVITY P1 REAL SMOKE FAILED: ${error.message}`)
  process.exitCode = 1
})
