import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'

import { antigravityPanelProfile } from '../packages/agent/src/components/antigravity/panelProfile.mjs'
import { codeBuddyPanelProfile } from '../packages/agent/src/components/codeBuddy/panelProfile.mjs'
import {
  resetEnvironmentCache,
  useCliEnvironmentSetting,
} from '../packages/agent/src/components/agentCommon/composables/useCliEnvironmentSetting.js'

/**
 * 环境区的安装体验：下载进度、取消、失败文案。
 * 组合式函数用假的 window.electronAPI 驱动；模板用真实 SFC 编译后做服务端渲染，文案取自真实的语言包。
 */

const require = createRequire(import.meta.url)
const { parse, compileScript, compileTemplate } = require('vue/compiler-sfc')
const { renderToString } = require('vue/server-renderer')
const { createSSRApp } = require('vue')

const ROOT = new URL('..', import.meta.url)
const read = relative => fs.readFileSync(new URL(relative, ROOT), 'utf8')
const COMPONENT = 'packages/agent/src/components/agentCommon/components/CliEnvironmentSetting.vue'
const COMPOSABLE = 'packages/agent/src/components/agentCommon/composables/useCliEnvironmentSetting.js'
const PROFILE = 'packages/agent/src/components/antigravity/panelProfile.mjs'
const locales = {
  zh: JSON.parse(read('src/locales/zh-CN.json')),
  en: JSON.parse(read('src/locales/en.json')),
}
const MiB = 1024 * 1024
const downloadProfile = antigravityPanelProfile.settings.environment
const npmProfile = codeBuddyPanelProfile.settings.environment

const lookup = (lang, key) => key.split('.').reduce((node, part) => (node == null ? undefined : node[part]), locales[lang])

/** 用真实语言包当 t()：缺键时原样返回键名，断言就能看出漏翻。 */
function translate(lang) {
  return (key, values = {}) => {
    let text = String(lookup(lang, key) ?? key)
    for (const [name, value] of Object.entries(values)) text = text.replaceAll(`{${name}}`, String(value))
    return text
  }
}

function recorder() {
  const messages = { success: [], error: [], warning: [], info: [] }
  return { messages, message: Object.fromEntries(Object.keys(messages).map(kind => [kind, text => messages[kind].push(text)])) }
}

function environmentResult({ installed = false, version = null, installing = false } = {}) {
  return {
    node: { installed: true, version: 'v22.11.0', compatible: true },
    npm: { installed: true, version: '10.9.0' },
    antigravity: { installed, version, path: installed ? 'C:/Users/e2e/agy/bin/agy.exe' : null },
    installing,
  }
}

/** 假的 window.electronAPI：方法名就是 Antigravity profile 里声明的桥接名（与真实 preload 生成的一致）。 */
function installWindow(overrides = {}) {
  const listeners = new Set()
  const calls = []
  const api = {
    antigravityCheckEnvironment: async force => { calls.push(['checkEnvironment', force]); return environmentResult() },
    antigravityGetExecutablePath: async () => '',
    antigravitySetExecutablePath: async () => ({ ok: true }),
    antigravityBrowseExecutable: async () => null,
    antigravityCheckLatestVersion: async () => ({ ok: true, version: '1.6.1' }),
    antigravityInstallCli: async () => { calls.push(['install']); return { success: true, path: 'C:/Users/e2e/agy/bin/agy.exe', version: '1.6.1' } },
    antigravityCancelInstall: async () => { calls.push(['cancel']); return { ok: true } },
    onAntigravityInstallProgress: callback => { listeners.add(callback); return () => listeners.delete(callback) },
    ...overrides,
  }
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  globalThis.window = { electronAPI: api }
  return {
    api, calls, previous,
    emit: event => { for (const listener of [...listeners]) listener(event) },
    listenerCount: () => listeners.size,
    restore: () => {
      if (previous) Object.defineProperty(globalThis, 'window', previous)
      else delete globalThis.window
    },
  }
}

const tick = () => new Promise(resolve => setImmediate(resolve))

function model({ profile = downloadProfile, lang = 'zh', confirm = null, message } = {}) {
  const rec = message || recorder()
  // 这些用例验证的是新实例上的安装/检测交互，从空缓存开始（缓存行为另有专项测试）。
  resetEnvironmentCache(profile)
  const model = useCliEnvironmentSetting({ profile, confirm, t: translate(lang), message: rec.message })
  return { model, messages: rec.messages }
}

function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}

// ── 声明与守卫 ─────────────────────────────────────────────────────────────────────

test('only the download-based install declares progress, cancel and failure copy; the npm-based one is unchanged', () => {
  assert.equal(downloadProfile.ipc.installProgress, 'onAntigravityInstallProgress')
  assert.equal(downloadProfile.ipc.cancelInstall, 'antigravityCancelInstall')
  assert.match(read(PROFILE), /installProgress: 'onAntigravityInstallProgress'/)
  assert.match(read(PROFILE), /cancelInstall: 'antigravityCancelInstall'/)
  assert.deepEqual(Object.keys(downloadProfile.i18n.installErrors).sort(), [
    'checksumMismatch', 'connectionReset', 'firstByteTimeout', 'httpStatus', 'idleTimeout', 'tooLarge',
  ])
  for (const key of Object.values(downloadProfile.i18n.installErrors)) {
    for (const lang of ['zh', 'en']) assert.equal(typeof lookup(lang, key), 'string', `${lang} 缺少 ${key}`)
  }
  // WorkBuddy 走 npm：没有字节数可报，安装中状态保持现状。
  assert.equal(npmProfile.ipc.installProgress, undefined)
  assert.equal(npmProfile.ipc.cancelInstall, undefined)
  assert.equal(npmProfile.i18n.installErrors, undefined)
  assert.doesNotMatch(read('packages/agent/src/components/codeBuddy/panelProfile.mjs'), /installProgress|cancelInstall|installErrors/)
})

test('the shared progress and cancel copy exists in both languages', () => {
  for (const key of ['installingPercent', 'installProgress', 'installProgressUnknownTotal', 'installCancelled', 'cancelInstall']) {
    assert.equal(typeof lookup('zh', `settings.${key}`), 'string', `zh 缺少 settings.${key}`)
    assert.equal(typeof lookup('en', `settings.${key}`), 'string', `en 缺少 settings.${key}`)
    assert.doesNotMatch(lookup('en', `settings.${key}`), /[一-鿿]/, `en settings.${key} 混入了中文`)
  }
  assert.equal(translate('zh')('settings.installingPercent', { percent: 45 }), '安装中 45%')
  assert.equal(translate('en')('settings.installProgress', { received: 140, total: 310 }), 'Downloaded 140 / 310 MiB')
})

test('common renderer files carry no provider-specific channel names or provider-id comparisons', () => {
  for (const file of [COMPONENT, COMPOSABLE]) {
    const source = read(file)
    assert.doesNotMatch(source, /antigravity/i, `${file} 不得出现 provider 专属的名字`)
    assert.doesNotMatch(source, /codebuddy|onCodebuddy/i, `${file} 不得出现 provider 专属的名字`)
    assert.doesNotMatch(source, /['"`](?:antigravity|codebuddy|codex|claude):[a-z-]+['"`]/, `${file} 不得出现 Provider 专属的通道名`)
    assert.doesNotMatch(source, /(?:===|!==)\s*['"`](?:antigravity|codex|codebuddy|claude)['"`]/, `${file} 不得与四家 id 比较`)
    assert.doesNotMatch(source, /console\.(?:log|warn|error|info)/, `${file} 不加默认控制台噪音`)
  }
  // IPC 与文案都经 profile 声明取用。
  assert.match(read(COMPOSABLE), /profile\.ipc\.installProgress/)
  assert.match(read(COMPOSABLE), /profile\.ipc\.cancelInstall/)
  assert.match(read(COMPOSABLE), /profile\.i18n\.installErrors\?\.\[/)
})

// ── 组合式函数 ─────────────────────────────────────────────────────────────────────

test('progress: the label, the progress line and cancel follow download events; cancel ends in 已取消', async t => {
  const window = installWindow()
  t.after(() => window.restore())
  const pending = deferred()
  window.api.antigravityInstallCli = () => pending.promise
  const { model: m, messages } = model()
  m.open()
  await tick()
  assert.equal(window.listenerCount(), 1, '一创建就订阅进度')

  const installing = m.installCli()
  assert.equal(m.envInstalling.value, true)
  assert.equal(m.installingLabel.value, '安装中…', '还没有字节数时与现状一致')
  assert.equal(m.canCancelInstall, true)

  window.emit({ phase: 'download', received: 140 * MiB, total: 310 * MiB })
  assert.equal(m.installPercent.value, 45)
  assert.equal(m.installingLabel.value, '安装中 45%')
  assert.equal(m.installProgressLabel.value, '已下载 140 / 310 MiB')

  await m.cancelInstall()
  assert.deepEqual(window.calls.filter(call => call[0] === 'cancel').length, 1)
  pending.resolve({ success: false, cancelled: true, reason: 'cancelled' })
  await installing
  assert.equal(m.envInstalling.value, false)
  assert.equal(m.installingLabel.value, '')
  assert.equal(m.installProgressLabel.value, '')
  assert.deepEqual(messages.info, ['已取消安装'])
  assert.deepEqual(messages.error, [], '取消不是失败')
  assert.equal(m.installError.value, '')
})

test('progress: without Content-Length there is no percentage, only the downloaded amount', async t => {
  const window = installWindow()
  t.after(() => window.restore())
  const pending = deferred()
  window.api.antigravityInstallCli = () => pending.promise
  const { model: m } = model()
  m.open()
  await tick()
  const installing = m.installCli()
  window.emit({ phase: 'download', received: 512 * 1024, total: null })
  assert.equal(m.installPercent.value, null)
  assert.equal(m.installingLabel.value, '安装中…')
  assert.equal(m.installProgressLabel.value, '已下载 0.5 MiB')
  window.emit({ phase: 'download', received: 'not-a-number', total: 0 })
  assert.equal(m.installPercent.value, null)
  assert.equal(m.installProgressLabel.value, '已下载 0.0 MiB', '坏载荷不会变成 NaN')
  // 结束事件先到、IPC 返回后到：两者都收尾。
  window.emit({ phase: 'end', outcome: 'success' })
  pending.resolve({ success: true, path: 'C:/Users/e2e/agy/bin/agy.exe', version: '1.6.1' })
  await installing
  assert.equal(m.envInstalling.value, false)
})

test('failures: a localized sentence with the 安装失败： prefix, kept in the environment area until the next install', async t => {
  const window = installWindow()
  t.after(() => window.restore())
  const cases = [
    [{ success: false, reason: 'firstByteTimeout', code: 'ETIMEDOUT', message: 'Request timed out after 30000ms' }, '安装失败：连接下载服务器超时，网络太慢或连接中断，请检查网络后重试'],
    [{ success: false, reason: 'idleTimeout', code: 'ETIMEDOUT', message: 'Request timed out after 60000ms' }, '安装失败：下载中途长时间没有收到数据，网络太慢或连接中断，请检查网络后重试'],
    [{ success: false, reason: 'tooLarge', code: 'ERR_BODY_TOO_LARGE', message: 'Response exceeds the allowed size' }, '安装失败：下载的文件超过了允许的大小上限，已停止安装'],
    [{ success: false, reason: 'httpStatus', code: 'ERR_HTTP_STATUS', message: 'HTTP 503' }, '安装失败：下载服务器返回了错误（HTTP 503），请稍后重试'],
    [{ success: false, reason: 'checksumMismatch', code: 'AGY_CHECKSUM_MISMATCH', message: 'Antigravity CLI checksum verification failed' }, '安装失败：下载的文件校验未通过，已放弃安装，请检查网络后重试'],
    [{ success: false, reason: 'connectionReset', code: 'ECONNRESET', message: 'read ECONNRESET' }, '安装失败：网络连接中断，请检查网络后重试'],
    [{ success: false, reason: 'unknown', code: 'ENOSPC', message: 'disk full' }, '安装失败：disk full'],
    [{ success: false, message: '请先停止正在运行的 Antigravity 会话，再安装或更新 CLI。' }, '安装失败：请先停止正在运行的 Antigravity 会话，再安装或更新 CLI。'],
    [{ success: false }, '安装失败：安装失败，请检查网络连接后重试'],
  ]
  for (const [result, expected] of cases) {
    window.api.antigravityInstallCli = async () => result
    const { model: m, messages } = model()
    await m.installCli()
    assert.deepEqual(messages.error, [expected])
    assert.equal(m.installError.value, expected, '留在环境区')
    assert.equal(m.envInstalling.value, false)
  }
  // IPC 本身抛错：同样带前缀、同样留在环境区。
  window.api.antigravityInstallCli = async () => { throw new Error('invoke failed') }
  const thrown = model()
  await thrown.model.installCli()
  assert.deepEqual(thrown.messages.error, ['安装失败：invoke failed'])
  assert.equal(thrown.model.installError.value, '安装失败：invoke failed')

  // 下一次安装一开始就清掉；成功之后也是空的。
  window.api.antigravityInstallCli = async () => ({ success: true, version: '1.6.1' })
  const next = model()
  next.model.installError.value = '安装失败：disk full'
  await next.model.installCli()
  assert.equal(next.model.installError.value, '')
})

test('update failure keeps the 更新失败： prefix and the same sentence', async t => {
  const window = installWindow()
  t.after(() => window.restore())
  window.api.antigravityCheckEnvironment = async () => environmentResult({ installed: true, version: '1.5.31' })
  window.api.antigravityInstallCli = async () => ({ success: false, reason: 'connectionReset', code: 'ECONNRESET', message: 'aborted' })
  const { model: m, messages } = model({ confirm: async () => true })
  await m.checkForUpdate()
  assert.deepEqual(messages.error, ['更新失败：网络连接中断，请检查网络后重试'])
  assert.equal(m.installError.value, '更新失败：网络连接中断，请检查网络后重试')
  assert.equal(m.envInstalling.value, false)
  assert.equal(m.envCheckingUpdate.value, false)

  // 更新途中取消：提示“已取消安装”，不留失败文案。
  const pending = deferred()
  window.api.antigravityInstallCli = () => pending.promise
  const again = model({ confirm: async () => true })
  const updating = again.model.checkForUpdate()
  for (let i = 0; i < 5; i += 1) await tick()
  window.emit({ phase: 'download', received: 100 * MiB, total: 310 * MiB })
  assert.equal(again.model.installingLabel.value, '安装中 32%')
  pending.resolve({ success: false, cancelled: true, reason: 'cancelled' })
  await updating
  assert.deepEqual(again.messages.info, ['已取消安装'])
  assert.deepEqual(again.messages.error, [])
  assert.equal(again.model.installError.value, '')
})

test('an install started elsewhere is picked up from the environment check and the event stream', async t => {
  const window = installWindow({ antigravityCheckEnvironment: async () => environmentResult({ installing: true }) })
  t.after(() => window.restore())
  const { model: m, messages } = model()
  m.open()
  await tick()
  assert.equal(m.envInstalling.value, true, '重新打开设置页时对上“正在安装”')
  assert.equal(m.canCancelInstall, true)
  window.emit({ phase: 'download', received: 100 * MiB, total: 310 * MiB })
  assert.equal(m.installingLabel.value, '安装中 32%')
  assert.equal(m.installProgressLabel.value, '已下载 100 / 310 MiB')

  // 别处装成功了：收起进度，并自己重测一次把版本徽标换掉。
  window.api.antigravityCheckEnvironment = async force => { window.calls.push(['checkEnvironment', force]); return environmentResult({ installed: true, version: '1.6.1' }) }
  window.emit({ phase: 'end', outcome: 'success' })
  await tick()
  await tick()
  assert.equal(m.envInstalling.value, false)
  assert.equal(m.cli.value.version, '1.6.1')
  assert.equal(m.installingLabel.value, '')

  // 别处失败了：旁观的实例拿不到 IPC 的返回值，原因随结束事件带来。
  window.emit({ phase: 'download', received: 10 * MiB, total: 310 * MiB })
  window.emit({ phase: 'end', outcome: 'failed', reason: 'idleTimeout', code: 'ETIMEDOUT', message: 'Request timed out after 60000ms' })
  assert.equal(m.envInstalling.value, false)
  assert.equal(m.installError.value, '安装失败：下载中途长时间没有收到数据，网络太慢或连接中断，请检查网络后重试')
  assert.deepEqual(messages.error, [], '旁观者只留在环境区，不再弹一次提示')
})

test('a stale observed state clears when the main process has nothing to cancel; inProgress keeps the installing state', async t => {
  const window = installWindow({ antigravityCancelInstall: async () => ({ ok: false }) })
  t.after(() => window.restore())
  const { model: m, messages } = model()
  window.emit({ phase: 'download', received: 10 * MiB, total: 310 * MiB })
  assert.equal(m.envInstalling.value, true)
  await m.cancelInstall()
  assert.equal(m.envInstalling.value, false, '主进程说没有进行中的安装：这里看到的是过期状态')
  assert.equal(m.cancelRequested.value, false)

  // 点“安装”时别处已经在装：留在“安装中”，不弹失败，等结束事件收尾。
  window.api.antigravityInstallCli = async () => ({ success: false, inProgress: true, message: '正在安装中，请稍后重试' })
  await m.installCli()
  assert.equal(m.envInstalling.value, true)
  assert.equal(m.canCancelInstall, true)
  assert.deepEqual(messages.error, [])
  window.emit({ phase: 'end', outcome: 'cancelled' })
  assert.equal(m.envInstalling.value, false)
})

test('the npm-based install is unchanged: no progress subscription, no cancel, 安装中… as before', async t => {
  const window = installWindow()
  t.after(() => window.restore())
  const pending = deferred()
  window.api.codebuddyCheckEnvironment = async () => environmentResult()
  window.api.codebuddyGetExecutablePath = async () => ''
  window.api.codebuddyInstallCli = () => pending.promise
  const { model: m, messages } = model({ profile: npmProfile })
  m.open()
  await tick()
  assert.equal(window.listenerCount(), 0, '不订阅进度')
  const installing = m.installCli()
  assert.equal(m.envInstalling.value, true)
  assert.equal(m.installingLabel.value, '安装中…')
  assert.equal(m.canCancelInstall, false)
  await m.cancelInstall()
  assert.equal(window.calls.some(call => call[0] === 'cancel'), false, '不发取消')
  window.emit({ phase: 'download', received: 10 * MiB, total: 310 * MiB })
  assert.equal(m.installProgressLabel.value, '')
  assert.equal(m.installingLabel.value, '安装中…')
  pending.resolve({ success: true })
  await installing
  assert.equal(m.envInstalling.value, false)
  assert.deepEqual(messages.error, [])
})

// ── 模板的服务端渲染 ───────────────────────────────────────────────────────────────

let cachedRender = null
function componentRender() {
  if (cachedRender) return cachedRender
  const source = read(COMPONENT)
  const { descriptor, errors } = parse(source, { filename: COMPONENT })
  assert.deepEqual(errors, [])
  assert.ok(compileScript(descriptor, { id: 'cli-environment-setting' }), '<script setup> 编译通过')
  const { code, errors: templateErrors } = compileTemplate({
    source: descriptor.template.content, filename: COMPONENT, id: 'cli-environment-setting',
  })
  assert.deepEqual(templateErrors, [])
  // 编译产物是 ES 模块：改写成可直接求值的 CommonJS。
  const body = code
    .replace(/^import \{([^}]*)\} from ["']vue["'];?/m, (_, names) => `const { ${names.replace(/(\w+) as (\w+)/g, '$1: $2')} } = require("vue");`)
    .replace('export function render', 'function render')
  cachedRender = new Function('require', `${body}\nreturn render;`)(require)
  return cachedRender
}

/** 用真实的模板 + 真实的组合式函数渲染一次；prepare 在 setup 里同步摆好状态。 */
async function render({ profile = downloadProfile, lang = 'zh', window, prepare }) {
  const messages = recorder()
  const app = createSSRApp({
    props: { profile: { type: Object, required: true }, confirm: { type: Function, default: null } },
    setup(props) {
      const m = useCliEnvironmentSetting({ profile: props.profile, confirm: null, t: translate(lang), message: messages.message })
      prepare(m)
      return { ...m, profile: props.profile }
    },
    render: componentRender(),
  }, { profile })
  app.config.globalProperties.$t = translate(lang)
  const html = (await renderToString(app)).replace(/<!--.*?-->/gs, '')
  return { html, messages: messages.messages }
}

const text = html => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()

test('template: installing with a known total shows the percentage, the downloaded line and 取消', async t => {
  const window = installWindow()
  t.after(() => window.restore())
  const pending = deferred()
  window.api.antigravityInstallCli = () => pending.promise
  const { html, messages } = await render({
    window,
    prepare: m => {
      m.envStatus.value = environmentResult()
      void m.installCli()
      window.emit({ phase: 'download', received: 140 * MiB, total: 310 * MiB })
    },
  })
  assert.match(html, /<button[^>]*class="env-install-btn"[^>]*disabled[^>]*>安装中 45%<\/button>/)
  assert.match(html, /<button[^>]*class="env-cancel-btn"[^>]*>取消<\/button>/)
  assert.match(html, /<div class="env-install-progress"[^>]*>/)
  assert.match(html, /<span class="env-install-bar-fill" style="width:45%;?"><\/span>/)
  assert.match(html, /<span class="env-install-text">已下载 140 \/ 310 MiB<\/span>/)
  assert.equal(html.includes('env-install-error'), false)
  assert.match(text(html), /Antigravity CLI 未安装/, '版本徽标照常')
  assert.deepEqual(messages.error, [])
  pending.resolve({ success: false, cancelled: true, reason: 'cancelled' })
  await tick()
})

test('template: without a total there is no bar and the button keeps 安装中…', async t => {
  const window = installWindow()
  t.after(() => window.restore())
  const pending = deferred()
  window.api.antigravityInstallCli = () => pending.promise
  const { html } = await render({
    window,
    prepare: m => {
      m.envStatus.value = environmentResult()
      void m.installCli()
      window.emit({ phase: 'download', received: 700 * 1024, total: null })
    },
  })
  assert.match(html, /<button[^>]*class="env-install-btn"[^>]*disabled[^>]*>安装中…<\/button>/)
  assert.equal(html.includes('env-install-bar'), false)
  assert.match(html, /<span class="env-install-text">已下载 0.7 MiB<\/span>/)
  assert.match(html, /class="env-cancel-btn"/)
  pending.resolve({ success: false, cancelled: true, reason: 'cancelled' })
  await tick()
})

test('template: an update in progress shows the same progress and 取消 next to the update button', async t => {
  const window = installWindow()
  t.after(() => window.restore())
  const pending = deferred()
  window.api.antigravityInstallCli = () => pending.promise
  const { html } = await render({
    window,
    prepare: m => {
      m.envStatus.value = environmentResult({ installed: true, version: '1.5.31' })
      m.envUpdateAvailable.value = true
      m.envLatestVersion.value = '1.6.1'
      void m.installCli()
      window.emit({ phase: 'download', received: 293 * MiB, total: 310 * MiB })
    },
  })
  assert.match(html, /<button[^>]*class="env-update-btn"[^>]*disabled[^>]*>安装中 94%<\/button>/)
  assert.equal(html.includes('env-install-btn'), false, '已安装时没有“一键安装”按钮')
  assert.match(html, /class="env-cancel-btn"/)
  assert.match(html, /已下载 293 \/ 310 MiB/)
  pending.resolve({ success: false, cancelled: true, reason: 'cancelled' })
  await tick()
})

test('template: a failure leaves a red sentence in the environment area and the button goes back to 一键安装', async t => {
  const window = installWindow()
  t.after(() => window.restore())
  // 文案由真实的组合式函数算出来（走一遍失败的安装），再原样摆进要渲染的实例。
  window.api.antigravityInstallCli = async () => ({ success: false, reason: 'connectionReset', code: 'ECONNRESET', message: 'read ECONNRESET' })
  const failed = model()
  await failed.model.installCli()
  const expected = '安装失败：网络连接中断，请检查网络后重试'
  assert.equal(failed.model.installError.value, expected)

  const { html } = await render({
    window,
    prepare: m => {
      m.envStatus.value = environmentResult()
      m.installError.value = failed.model.installError.value
    },
  })
  assert.match(html, /<div class="env-install-error"[^>]*>安装失败：网络连接中断，请检查网络后重试<\/div>/)
  assert.match(html, /<button[^>]*class="env-install-btn"[^>]*>一键安装<\/button>/)
  assert.equal(html.includes('env-cancel-btn'), false, '没有在安装，就没有取消')
  assert.equal(html.includes('env-install-progress'), false)
  assert.doesNotMatch(text(html), /Request timed out|ECONNRESET/, '认得的原因不把英文原文给用户看')
})

test('template: English copy renders the same states', async t => {
  const window = installWindow()
  t.after(() => window.restore())
  const pending = deferred()
  window.api.antigravityInstallCli = () => pending.promise
  const installing = await render({
    window, lang: 'en',
    prepare: m => {
      m.envStatus.value = environmentResult()
      void m.installCli()
      window.emit({ phase: 'download', received: 140 * MiB, total: 310 * MiB })
    },
  })
  assert.match(installing.html, /<button[^>]*class="env-install-btn"[^>]*disabled[^>]*>Installing 45%<\/button>/)
  assert.match(installing.html, /<button[^>]*class="env-cancel-btn"[^>]*>Cancel<\/button>/)
  assert.match(installing.html, /Downloaded 140 \/ 310 MiB/)
  pending.resolve({ success: false, cancelled: true, reason: 'cancelled' })
  await tick()

  window.api.antigravityInstallCli = async () => ({ success: false, reason: 'httpStatus', code: 'ERR_HTTP_STATUS', message: 'HTTP 503' })
  const failedEn = model({ lang: 'en' })
  await failedEn.model.installCli()
  assert.deepEqual(failedEn.messages.error, ['Install failed: The download server returned an error (HTTP 503). Please retry later'])
  const failed = await render({
    window, lang: 'en',
    prepare: m => {
      m.envStatus.value = environmentResult()
      m.installError.value = failedEn.model.installError.value
    },
  })
  assert.match(failed.html, /<div class="env-install-error"[^>]*>Install failed: The download server returned an error \(HTTP 503\)\. Please retry later<\/div>/)
})

test('template: the npm-based install renders as before — 安装中… without progress line or cancel', async t => {
  const window = installWindow()
  t.after(() => window.restore())
  const pending = deferred()
  window.api.codebuddyCheckEnvironment = async () => environmentResult()
  window.api.codebuddyGetExecutablePath = async () => ''
  window.api.codebuddyInstallCli = () => pending.promise
  const { html } = await render({
    window, profile: npmProfile,
    prepare: m => {
      m.envStatus.value = { ...environmentResult(), codebuddy: { installed: false, version: null, path: null } }
      void m.installCli()
    },
  })
  assert.match(html, /<button[^>]*class="env-install-btn"[^>]*disabled[^>]*>安装中…<\/button>/)
  assert.equal(html.includes('env-cancel-btn'), false)
  assert.equal(html.includes('env-install-progress'), false)
  assert.equal(html.includes('env-install-bar'), false)
  pending.resolve({ success: true })
  await tick()
})

test('template: styles only use --cc-* theme variables that all four themes define', () => {
  const source = read(COMPONENT)
  const variables = new Set([...source.matchAll(/var\((--cc-[a-z0-9-]+)\)/g)].map(match => match[1]))
  assert.ok(variables.size >= 5, `expected theme variables (got ${[...variables].join(', ')})`)
  for (const theme of ['light', 'dark', 'blue', 'brown']) {
    const css = read(`src/styles/cc-theme-${theme}.css`)
    for (const variable of variables) {
      assert.match(css, new RegExp(`${variable}\\s*:`), `${theme} 主题缺少 ${variable}`)
    }
  }
  // 环境区自己新增的三个部件都在，且没有写死颜色。
  for (const selector of ['.env-cancel-btn', '.env-install-progress', '.env-install-bar-fill', '.env-install-error']) {
    assert.match(source, new RegExp(`\\n${selector.replace('.', '\\.')} \\{`), `${selector} 有自己的样式块`)
  }
  assert.doesNotMatch(source, /#[0-9a-fA-F]{3,8}\b|rgba?\(/, '颜色只经 --cc-* 变量取')
})
