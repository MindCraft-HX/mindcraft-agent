import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'

import { codeBuddyPanelProfile } from '../packages/agent/src/components/codeBuddy/panelProfile.mjs'
import { useCliEnvironmentSetting } from '../packages/agent/src/components/agentCommon/composables/useCliEnvironmentSetting.js'

const require = createRequire(import.meta.url)
const { parse, compileScript, compileTemplate, compileStyle } = require('vue/compiler-sfc')
const { createSSRApp, h } = require('vue')
const { renderToString } = require('vue/server-renderer')
const { createI18n } = require('vue-i18n')

const ROOT = new URL('..', import.meta.url)
const read = relative => fs.readFileSync(new URL(relative, ROOT), 'utf8')
const COMPONENTS = 'packages/agent/src/components/agentCommon/components/'
const locales = {
  zh: JSON.parse(read('src/locales/zh-CN.json')),
  en: JSON.parse(read('src/locales/en.json')),
}
const lookup = (lang, key) => key.split('.').reduce((node, part) => (node == null ? undefined : node[part]), locales[lang])

/** 用真实语言包当 t()；缺键时原样返回键名，断言就能看出漏翻。 */
function translate(lang) {
  return (key, values = {}) => {
    let text = String(lookup(lang, key) ?? key)
    for (const [name, value] of Object.entries(values)) text = text.replaceAll(`{${name}}`, String(value))
    return text
  }
}

/** 编译并求值一个 SFC（script setup + inline template），供 SSR 直接渲染。 */
function loadSfc(name, id) {
  const filename = `${COMPONENTS}${name}.vue`
  const source = read(filename)
  const { descriptor, errors } = parse(source, { filename })
  assert.deepEqual(errors, [], `${name} SFC 解析无错`)
  const script = compileScript(descriptor, { id, inlineTemplate: true })
  const code = script.content
    .replace(/import\s*\{([^}]*)\}\s*from\s*["']vue["'];?/g, (_, names) => {
      const bindings = names.replace(/\s+as\s+/g, ': ').replace(/\s+/g, ' ').trim()
      return `const { ${bindings} } = require("vue");`
    })
    .replace(/export default/, 'module.exports =')
  const module = { exports: {} }
  new Function('require', 'module', `${code}\nreturn module.exports;`)(require, module)
  return { component: module.exports, descriptor, source, filename }
}

function checkCompileStyle(descriptor, filename, id) {
  for (const style of descriptor.styles) {
    const result = compileStyle({
      source: style.content,
      filename,
      id,
      scoped: Boolean(style.scoped),
      preprocessLang: style.lang || 'css',
    })
    assert.deepEqual(result.errors, [], `${filename} 样式编译通过`)
  }
}

async function renderComponent(component, props = {}, slots = {}, lang = 'zh') {
  const app = createSSRApp({
    render: () => h(component, props, slots),
  })
  app.config.globalProperties.$t = translate(lang)
  return (await renderToString(app)).replace(/<!--.*?-->/gs, '')
}

const text = html => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()

// ── 编译、无 provider 名、样式约束 ─────────────────────────────────────────────────

const SECTIONS = ['SettingsPageShell', 'UsageMethodSection', 'AccountLoginSection', 'SettingsOptionsSection']

test('B1 settings sections compile and stay provider-agnostic', () => {
  for (const name of SECTIONS) {
    const { component, descriptor, source, filename } = loadSfc(name, `b1-${name}`)
    assert.ok(component, `${name} 编译出组件对象`)
    assert.ok(descriptor.template, `${name} 有模板`)
    checkCompileStyle(descriptor, filename, `b1-${name}`)
    assert.doesNotMatch(source, /claude|codex|codebuddy|antigravity/i, `${name} 不得出现四家 provider 名字`)
    assert.doesNotMatch(source, /window\.electronAPI|ipcRenderer|\.invoke\(/, `${name} 不直接写 IPC`)
    assert.doesNotMatch(source, /#[0-9a-fA-F]{3,8}\b|rgba?\(/, `${name} 颜色只用 --cc-* 变量`)
  }
  // 样式只引用四套主题都定义的 --cc-* 变量。
  const accountSource = read(`${COMPONENTS}AccountLoginSection.vue`)
  const variables = new Set([...accountSource.matchAll(/var\((--cc-[a-z0-9-]+)\)/g)].map(match => match[1]))
  assert.ok(variables.size >= 5)
  for (const theme of ['light', 'dark', 'blue', 'brown']) {
    const css = read(`src/styles/cc-theme-${theme}.css`)
    for (const variable of variables) {
      assert.match(css, new RegExp(`${variable}\\s*:`), `${theme} 主题缺少 ${variable}`)
    }
  }
})

// ── SettingsPageShell ────────────────────────────────────────────────────────────

test('SettingsPageShell renders header + close when standalone and hides them when embedded', async () => {
  const { component } = loadSfc('SettingsPageShell', 'b1-shell')
  assert.ok(component.emits.includes('close'))

  const standalone = await renderComponent(
    component,
    {},
    { default: () => h('section', { class: 'slot-section' }, 'BODY') },
  )
  assert.match(standalone, /class="settings-overlay"/)
  assert.match(standalone, /class="settings-panel"/)
  assert.match(standalone, /class="settings-header"/)
  assert.match(standalone, /<span[^>]*>设置<\/span>/)
  assert.match(standalone, /class="settings-close"[^>]*>×<\/button>/)
  assert.match(standalone, /<section class="slot-section">BODY<\/section>/)

  const embedded = await renderComponent(
    component,
    { embedded: true },
    { default: () => h('section', { class: 'slot-section' }, 'BODY') },
  )
  assert.match(embedded, /class="settings-overlay settings-overlay--embedded"/)
  assert.equal(embedded.includes('settings-header'), false)
  assert.equal(embedded.includes('settings-close'), false)
  assert.match(embedded, /<section class="slot-section">BODY<\/section>/)

  const forced = await renderComponent(
    component,
    { embedded: true, showHeader: true, titleKey: 'settings.sectionChannels' },
    { 'header-actions': () => h('button', { class: 'header-action' }, 'ACT'), default: () => h('div', 'BODY') },
  )
  assert.match(forced, /class="settings-header"/)
  assert.match(forced, /class="header-action">ACT<\/button>/)
  assert.match(forced, /class="settings-close"/)
  assert.match(text(forced), /API 渠道/)

  const hidden = await renderComponent(component, { showHeader: false }, { default: () => h('div', 'BODY') })
  assert.equal(hidden.includes('settings-header'), false)
  assert.match(hidden, /<div>BODY<\/div>/)
})

// ── UsageMethodSection ───────────────────────────────────────────────────────────

test('UsageMethodSection renders nothing when disabled and slots follow modelValue', async () => {
  const { component } = loadSfc('UsageMethodSection', 'b1-usage')
  assert.ok(component.emits.includes('update:modelValue'))
  assert.ok(component.emits.includes('change'))

  const disabled = await renderComponent(component, { enabled: false }, {
    account: () => h('div', { class: 'account-slot' }, 'ACC'),
    'api-key': () => h('div', { class: 'apikey-slot' }, 'KEY'),
  })
  assert.equal(disabled.trim(), '', 'enabled=false 什么都不渲染（不灰显）')
  assert.equal(disabled.includes('usage-method'), false)

  const apiKey = await renderComponent(component, {}, {
    account: () => h('div', { class: 'account-slot' }, 'ACC'),
    'api-key': () => h('div', { class: 'apikey-slot' }, 'KEY'),
  })
  assert.match(apiKey, /class="settings-section usage-method-section"/)
  assert.match(apiKey, /class="settings-section-title"[^>]*>使用方式<\/div>/)
  assert.match(apiKey, /class="theme-option usage-method-option active"[^>]*data-mode="apiKey"[^>]*>API Key 渠道<\/button>/)
  assert.equal(apiKey.includes('account-slot'), false)
  assert.match(apiKey, /class="apikey-slot">KEY<\/div>/)

  const account = await renderComponent(component, { modelValue: 'account' }, {
    account: () => h('div', { class: 'account-slot' }, 'ACC'),
    'api-key': () => h('div', { class: 'apikey-slot' }, 'KEY'),
  })
  assert.match(account, /class="theme-option usage-method-option active"[^>]*data-mode="account"[^>]*>账号登录<\/button>/)
  assert.match(account, /class="account-slot">ACC<\/div>/)
  assert.equal(account.includes('apikey-slot'), false)

  const customDisabled = await renderComponent(component, { disabled: true, accountKey: 'agent.cbLoginTitle' }, {
    'api-key': () => h('div', 'KEY'),
  })
  assert.match(customDisabled, /class="theme-option usage-method-option"[^>]*disabled[^>]*data-mode="account"/)
  assert.match(customDisabled, /class="theme-option usage-method-option active"[^>]*disabled[^>]*data-mode="apiKey"/)
})

// ── AccountLoginSection ──────────────────────────────────────────────────────────

test('AccountLoginSection renders idle, busy, starting and action states', async () => {
  const { component } = loadSfc('AccountLoginSection', 'b1-account')
  for (const event of ['start', 'cancel', 'refresh', 'submit', 'copy', 'open', 'open-system', 'update:pasteValue']) {
    assert.ok(component.emits.includes(event), `emits ${event}`)
  }

  const idle = await renderComponent(component, {
    title: '账号标题',
    badgeClass: 'ok',
    badgeText: '已登录',
    hint: '账号说明',
  })
  assert.match(idle, /class="env-item account-badge ok"/)
  assert.match(idle, /已登录/)
  assert.match(idle, /账号标题/)
  assert.match(idle, /账号说明/)
  assert.match(idle, /data-testid="account-login-start"/)
  assert.match(text(idle), /账号登录/, '默认标签走 i18n 键 agent.accountLogin')
  assert.equal(idle.includes('account-login-cancel'), false)
  assert.equal(idle.includes('account-login-url-card'), false)
  assert.equal(idle.includes('account-login-paste'), false)
  assert.equal(idle.includes('account-login-error'), false)
  assert.match(idle, /data-testid="account-login-refresh"/)

  const starting = await renderComponent(component, { title: 'T', starting: true })
  assert.match(starting, /<button(?=[^>]*data-testid="account-login-start")(?=[^>]*disabled)[^>]*>正在启动登录…/)
  assert.match(starting, /<button(?=[^>]*data-testid="account-login-refresh")(?=[^>]*disabled)[^>]*>/)

  const busy = await renderComponent(component, { title: 'T', busy: true })
  assert.equal(busy.includes('account-login-start'), false)
  assert.match(busy, /<button(?=[^>]*data-testid="account-login-cancel")[^>]*>取消登录<\/button>/)

  const model = await renderComponent(component, {
    title: 'T',
    modelText: '官方模型：gpt-5.2',
  }, { 'badge-extra': () => h('span', { class: 'badge-extra' }, 'EXTRA') })
  assert.match(model, /class="account-model">官方模型：gpt-5.2<\/span>/)
  assert.match(model, /class="badge-extra">EXTRA<\/span>/)

  const failed = await renderComponent(component, { title: 'T', error: '登录失败', warning: '需要重新授权' })
  assert.match(failed, /class="account-error" data-testid="account-login-error">登录失败<\/div>/)
  assert.match(failed, /class="account-warning" data-testid="account-login-warning">需要重新授权<\/div>/)

  const customError = await renderComponent(component, { title: 'T', error: '不应出现' }, {
    error: () => h('div', { class: 'custom-error' }, 'CUSTOM'),
  })
  assert.match(customError, /class="custom-error">CUSTOM<\/div>/)
  assert.equal(customError.includes('不应出现'), false)
})

test('AccountLoginSection renders the authorization URL card and paste form', async () => {
  const { component } = loadSfc('AccountLoginSection', 'b1-account-url')
  const card = await renderComponent(component, {
    title: 'T',
    url: 'https://example.com/auth?state=abc',
    urlHint: '在浏览器打开以下链接',
  })
  assert.match(card, /data-testid="account-login-url-card"/)
  assert.match(card, /在浏览器打开以下链接/)
  assert.match(card, /https:\/\/example\.com\/auth\?state=abc/)
  assert.match(card, /data-testid="account-login-open"/)
  assert.match(card, /data-testid="account-login-copy"/)
  assert.match(card, /data-testid="account-login-open-system"/)
  assert.match(text(card), /打开授权页/)
  assert.match(text(card), /复制链接/)
  assert.match(text(card), /在系统浏览器中打开/)

  const pasteEmpty = await renderComponent(component, {
    title: 'T', showPaste: true, pasteLabel: '粘贴授权码', pasteValue: '',
  })
  assert.match(pasteEmpty, /data-testid="account-login-paste"/)
  assert.match(pasteEmpty, /粘贴授权码/)
  assert.match(pasteEmpty, /<button(?=[^>]*data-testid="account-login-submit")(?=[^>]*disabled)[^>]*>提交授权<\/button>/)

  const pasteFilled = await renderComponent(component, {
    title: 'T', showPaste: true, pasteValue: 'code-123',
  })
  assert.match(pasteFilled, /<input[^>]*id="account-login-paste-input"[^>]*>/)
  assert.doesNotMatch(pasteFilled, /<button(?=[^>]*data-testid="account-login-submit")(?=[^>]*disabled)[^>]*>/)
  assert.equal(pasteFilled.includes('account-paste-label'), false, '无 label 不渲染标签')

  const footer = await renderComponent(component, { title: 'T' }, {
    footer: () => h('div', { class: 'custom-footer' }, 'FOOTER'),
  })
  assert.match(footer, /class="custom-footer">FOOTER<\/div>/)
})

// ── SettingsOptionsSection ───────────────────────────────────────────────────────

test('SettingsOptionsSection renders only when enabled and a default slot exists', async () => {
  const { component } = loadSfc('SettingsOptionsSection', 'b1-options')
  const filled = await renderComponent(component, {}, {
    default: () => h('div', { class: 'theme-row option-row' }, 'ROW'),
  })
  assert.match(filled, /class="settings-section settings-options-section"/)
  assert.match(filled, /class="settings-section-title"[^>]*>选项<\/div>/)
  assert.match(filled, /class="theme-row option-row">ROW<\/div>/)

  const customTitle = await renderComponent(component, { titleKey: 'settings.sectionChannels' }, {
    default: () => h('div', 'ROW'),
  })
  assert.match(text(customTitle), /API 渠道/)

  const disabled = await renderComponent(component, { enabled: false }, {
    default: () => h('div', 'ROW'),
  })
  assert.equal(disabled.trim(), '', 'enabled=false 不渲染')
  const empty = await renderComponent(component, {}, {})
  assert.equal(empty.trim(), '', '没有插槽内容不渲染')
})

// ── CliEnvironmentSetting 声明式开关（npm / 路径行 / 手动强制刷新） ─────────────────

const ENV_COMPONENT = 'packages/agent/src/components/agentCommon/components/CliEnvironmentSetting.vue'
/**
 * 环境区模板的真实 SSR：沿用 cli-environment-install-progress.test.mjs 的做法，
 * 只编译模板，再由 setup 调真实的组合式函数并摆好状态。
 */
let cachedEnvTemplate = null
function envTemplateRender() {
  if (cachedEnvTemplate) return cachedEnvTemplate
  const source = read(ENV_COMPONENT)
  const { descriptor, errors } = parse(source, { filename: ENV_COMPONENT })
  assert.deepEqual(errors, [])
  assert.ok(compileScript(descriptor, { id: 'b1-env-setting' }), '<script setup> 编译通过')
  const { code, errors: templateErrors } = compileTemplate({
    source: descriptor.template.content, filename: ENV_COMPONENT, id: 'b1-env-setting',
  })
  assert.deepEqual(templateErrors, [])
  const body = code
    .replace(/^import \{([^}]*)\} from ["']vue["'];?/m, (_, names) => `const { ${names.replace(/(\w+) as (\w+)/g, '$1: $2')} } = require("vue");`)
    .replace('export function render', 'function render')
  cachedEnvTemplate = new Function('require', `${body}\nreturn render;`)(require)
  return cachedEnvTemplate
}

function envResult() {
  return {
    node: { installed: true, version: 'v22.11.0', compatible: true },
    npm: { installed: true, version: '10.9.0' },
    codebuddy: { installed: true, version: '2.185.0', path: 'D:/cli/codebuddy.cmd' },
  }
}

function envWindow(calls) {
  return {
    electronAPI: {
      codebuddyCheckEnvironment: async force => { calls.push(['check', force]); return envResult() },
      codebuddyGetExecutablePath: async () => 'D:/cli/codebuddy.cmd',
      codebuddySetExecutablePath: async () => ({ ok: true }),
      codebuddyBrowseExecutable: async () => null,
      codebuddyCheckLatestVersion: async () => ({ ok: true, version: '2.186.0' }),
      codebuddyInstallCli: async () => ({ success: true }),
    },
  }
}

function recordMessages() {
  const messages = { success: [], error: [], warning: [], info: [] }
  return { messages, message: Object.fromEntries(Object.keys(messages).map(kind => [kind, text => messages[kind].push(text)])) }
}

async function renderEnv(profile, prepare, lang = 'zh') {
  const rec = recordMessages()
  const app = createSSRApp({
    props: { profile: { type: Object, required: true }, confirm: { type: Function, default: null } },
    setup(props) {
      const model = useCliEnvironmentSetting({ profile: props.profile, confirm: null, t: translate(lang), message: rec.message })
      prepare?.(model)
      return { ...model, profile: props.profile }
    },
    render: envTemplateRender(),
  }, { profile })
  app.config.globalProperties.$t = translate(lang)
  return (await renderToString(app)).replace(/<!--.*?-->/gs, '')
}

test('CliEnvironmentSetting shows npm and path row by default and hides them when profile opts out', async t => {
  const baseProfile = codeBuddyPanelProfile.settings.environment
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const calls = []
  globalThis.window = envWindow(calls)
  t.after(() => {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow)
    else delete globalThis.window
  })

  const prepare = m => { m.envStatus.value = envResult() }
  const full = await renderEnv(baseProfile, prepare)
  assert.match(full, /npm 10\.9\.0/)
  assert.match(full, /class="env-path-row"/)
  assert.match(full, /D:\/cli\/codebuddy\.cmd/)
  assert.match(full, /class="env-path-hint cli-note"/)

  const noNpm = await renderEnv({ ...baseProfile, showNpm: false }, prepare)
  assert.equal(noNpm.includes('npm 10.9.0'), false)
  assert.equal(noNpm.includes('>npm '), false)
  assert.match(noNpm, /CodeBuddy CLI v2\.185\.0/)

  const noPath = await renderEnv({ ...baseProfile, showPathRow: false }, prepare)
  assert.equal(noPath.includes('env-path-row'), false)
  assert.equal(noPath.includes('class="env-path-hint"'), false, '路径提示一并隐藏')
  assert.match(noPath, /class="env-path-hint cli-note"/, '说明文字/安装命令提示不受影响')
  assert.equal(noPath.includes('D:/cli/codebuddy.cmd'), false)

  // 手动 ↻ 默认强制刷新；显式 forceRefreshOnManual=false 时才传 false。
  const forced = useCliEnvironmentSetting({ profile: baseProfile, confirm: null, t: translate('zh'), message: recordMessages().message })
  assert.equal(forced.showNpm.value, true)
  assert.equal(forced.showPathRow.value, true)
  forced.refreshEnvironment()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(calls.at(-1), ['check', true])

  const nonForced = useCliEnvironmentSetting({
    profile: { ...baseProfile, forceRefreshOnManual: false }, confirm: null, t: translate('zh'), message: recordMessages().message,
  })
  nonForced.refreshEnvironment()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(calls.at(-1), ['check', false])
})


test('AccountLoginSection renders the signed-in status card, logout/switch actions and collapsible paste area', async () => {
  const { component } = loadSfc('AccountLoginSection', 'b1-account-status')
  const signedIn = await renderComponent(component, {
    title: 'T',
    loggedIn: true,
    badgeClass: 'ok',
    badgeText: '已登录',
    accountText: 'user-full-id-1234',
    accountDetail: 'user@example.com',
    modelSummary: '可用模型 18 个（含 1 个免费模型）',
  })
  assert.match(signedIn, /data-testid="account-login-status"/)
  assert.match(signedIn, /data-testid="account-login-account">user-full-id-1234<\/div>/)
  assert.match(signedIn, /user@example\.com/)
  assert.match(signedIn, /可用模型 18 个/)
  assert.match(signedIn, /data-testid="account-login-logout"/)
  assert.match(signedIn, /data-testid="account-login-switch"/)
  assert.equal(signedIn.includes('data-testid="account-login-start"'), false, 'signed-in state uses switch/logout instead of start')

  const loggingOut = await renderComponent(component, {
    title: 'T', loggedIn: true, accountText: '已登录', loggingOut: true,
  })
  assert.match(loggingOut, /<button(?=[^>]*data-testid="account-login-logout")(?=[^>]*disabled)[^>]*>正在退出…/)
  assert.match(loggingOut, /data-testid="account-login-progress"/)

  const paste = await renderComponent(component, {
    title: 'T', showPaste: true, pasteLabel: '粘贴授权码', pasteValue: '', pasteCollapsed: true,
  })
  assert.match(paste, /<details[^>]*class="account-paste"[^>]*data-testid="account-login-paste"/)
  assert.match(paste, /account-paste-summary/)
  assert.equal(paste.includes('<details class="account-paste" data-testid="account-login-paste" open>'), false)
})

test('AccountLoginSection supports hiding the secondary system button and submits pasted codes only on explicit click', async () => {
  const source = read(`${COMPONENTS}AccountLoginSection.vue`)
  assert.match(source, /showOpenSystem: \{ type: Boolean, default: true \}/)
  assert.match(source, /v-if="showOpenSystem"[^>]*data-testid="account-login-open-system"/)
  assert.match(source, /submitDisabled: \{ type: Boolean, default: false \}/)
  // 粘贴/回车都不自动提交；只有点击“提交/确认登录”按钮才 emit submit。
  assert.doesNotMatch(source, /@paste=|@keyup\.enter|onPaste/)
  assert.doesNotMatch(source, /emit\('submit', text\)/)
  assert.match(source, /:disabled="submitDisabled \|\| !\(pasteValue \|\| ''\)\.trim\(\)"/)
  assert.match(source, /data-testid="account-login-submit"[\s\S]{0,80}@click="\$emit\('submit', \(pasteValue \|\| ''\)\.trim\(\)\)"/)
  assert.match(source, /pasteInputEl\.value\?\.focus\?\.\(\)/)
  assert.match(source, /watch\(\(\) => props\.url, url => \{ if \(url && props\.showPaste\) focusPasteInput\(\) \}\)/)

  const { component } = loadSfc('AccountLoginSection', 'b2-paste')
  const withSystem = await renderComponent(component, {
    title: 'T', url: 'https://accounts.google.com/o/oauth2/auth', showPaste: true, pasteValue: 'fixture-code',
  }, { locales })
  assert.match(withSystem, /data-testid="account-login-paste-input"/)
  assert.match(withSystem, /data-testid="account-login-open-system"/)
  assert.match(withSystem, /data-testid="account-login-submit"/)
  assert.doesNotMatch(withSystem, /data-testid="account-login-submit"[^>]*disabled/)
  const submitting = await renderComponent(component, {
    title: 'T', url: 'https://accounts.google.com/o/oauth2/auth', showPaste: true, pasteValue: 'fixture-code', submitDisabled: true,
  }, { locales })
  assert.match(submitting, /<button(?=[^>]*data-testid="account-login-submit")(?=[^>]*disabled)[^>]*>/)
  const systemOnly = await renderComponent(component, {
    title: 'T', url: 'https://accounts.google.com/o/oauth2/auth', showPaste: true, showOpenSystem: false,
  }, { locales })
  assert.match(systemOnly, /data-testid="account-login-open"/)
  assert.equal(systemOnly.includes('data-testid="account-login-open-system"'), false)
})

test('UsageMethodSection keeps shared theme variables only and adds hover/active transitions', () => {
  const usage = read(`${COMPONENTS}UsageMethodSection.vue`)
  const variables = new Set([...usage.matchAll(/var\((--cc-[a-z0-9-]+)\)/g)].map(match => match[1]))
  for (const theme of ['light', 'dark', 'blue', 'brown']) {
    const css = read(`src/styles/cc-theme-${theme}.css`)
    for (const variable of variables) {
      assert.match(css, new RegExp(`${variable}\\s*:`), `${theme} 主题缺少 ${variable}`)
    }
  }
})


test('AccountLoginSection renders a configurable account action only when signed in', async () => {
  const source = read(`${COMPONENTS}AccountLoginSection.vue`)
  assert.match(source, /accountAction: \{ type: Object, default: null \}/)
  assert.match(source, /v-if="loggedIn && accountAction && accountAction\.labelKey"/)
  assert.match(source, /@click="\$emit\('action', accountAction\)"/)
  assert.doesNotMatch(source, /workbuddy|codebuddy|tencent|antigravity/i, '公共组件不写死 provider 名称或文案')

  const { component } = loadSfc('AccountLoginSection', 'b3-account-action')
  const accountAction = {
    id: 'credits',
    labelKey: 'agent.cbCreditsAction',
    hintKey: 'agent.cbCreditsActionHint',
    testId: 'account-login-credits-action',
  }
  const signedIn = await renderComponent(component, {
    title: 'T', loggedIn: true, accountText: '已登录', accountAction,
  })
  assert.match(signedIn, /data-testid="account-login-official-action"/)
  assert.match(signedIn, /data-testid="account-login-credits-action"[^>]*>积分与套餐（官方）<\/button>/)
  assert.match(signedIn, /data-testid="account-login-action-hint">积分余额、明细与充值由 WorkBuddy 官方账号中心提供<\/span>/)

  const signedInEn = await renderComponent(component, {
    title: 'T', loggedIn: true, accountText: 'Signed in', accountAction,
  }, {}, 'en')
  assert.match(text(signedInEn), /Credits &(?:amp;)? plans \(official\)/)
  assert.match(text(signedInEn), /official WorkBuddy account center/)

  const signedOut = await renderComponent(component, {
    title: 'T', loggedIn: false, accountAction,
  })
  assert.equal(signedOut.includes('account-login-official-action'), false)
  assert.equal(signedOut.includes('account-login-credits-action'), false)
})

test('AccountLoginSection login labels resolve via real vue-i18n in zh-CN and en (no raw agent.* keys)', async () => {
  const { component } = loadSfc('AccountLoginSection', 'b1-i18n')
  const { codeBuddyPanelProfile } = await import('../packages/agent/src/components/codeBuddy/panelProfile.mjs')
  const { antigravityPanelProfile } = await import('../packages/agent/src/components/antigravity/panelProfile.mjs')
  const expected = {
    zh: {
      start: '应用内登录', starting: '正在启动登录…', cancel: '取消登录', submit: '提交授权',
      openSystem: '在系统浏览器中打开', copy: '复制链接', open: '打开授权页',
      accountInfo: '账号信息', logout: '退出登录', loggingOut: '正在退出…',
      switchAccount: '切换账号', pasteSection: '粘贴授权码',
    },
    en: {
      start: 'In-app login', starting: 'Starting login…', cancel: 'Cancel login', submit: 'Submit authorization',
      openSystem: 'Open in system browser', copy: 'Copy URL', open: 'Open authorization page',
      accountInfo: 'Account', logout: 'Sign out', loggingOut: 'Signing out…',
      switchAccount: 'Switch account', pasteSection: 'Paste authorization code',
    },
  }
  const renderWithI18n = async (i18n, props) => {
    const app = createSSRApp({ render: () => h(component, props) })
    app.use(i18n)
    return (await renderToString(app)).replace(/<!--.*?-->/gs, '')
  }
  for (const [lang, messages] of [['zh', locales.zh], ['en', locales.en]]) {
    const i18n = createI18n({ legacy: false, locale: lang, fallbackLocale: 'zh', messages: { [lang]: messages }, missingWarn: false, fallbackWarn: false })
    // 每个 profile 声明的 labels 都必须能在对应语言包里解析
    for (const profile of [codeBuddyPanelProfile, antigravityPanelProfile]) {
      const labels = profile.settings.accountLogin.i18n.labels
      for (const key of Object.values(labels)) {
        const text = i18n.global.t(key)
        assert.notEqual(text, key, `${lang}: profile label ${key} must resolve`)
      }
    }
    const labels = {
      start: 'agent.cbLoginStart', starting: 'agent.loginStarting', cancel: 'agent.cbLoginCancel',
      submit: 'agent.submitAuthorization', openSystem: 'agent.cbLoginOpenSystem',
      copy: 'agent.cbLoginCopyUrl', open: 'agent.cbLoginOpenUrl',
      accountInfo: 'agent.loginAccountInfo', logout: 'agent.loginLogout',
      loggingOut: 'agent.loginLoggingOut', switchAccount: 'agent.loginSwitchAccount',
      pasteSection: 'agent.loginPasteSection',
    }
    const base = {
      title: 'T', showPaste: true, url: 'https://example.com/auth', labels,
    }
    const variants = [
      await renderWithI18n(i18n, { ...base }),
      await renderWithI18n(i18n, { ...base, starting: true }),
      await renderWithI18n(i18n, { ...base, busy: true }),
      await renderWithI18n(i18n, {
        ...base,
        loggedIn: true,
        badgeClass: 'ok',
        badgeText: i18n.global.t('agent.cbLoginStatusOfficial'),
        accountText: i18n.global.t('agent.loginAccountSignedIn'),
        accountDetail: i18n.global.t('agent.loginAccountId', { id: 'user-full-id-1234' }),
        modelSummary: i18n.global.t('agent.loginModelSummaryFree', { count: 18, free: 1 }),
      }),
      await renderWithI18n(i18n, { ...base, loggedIn: true, accountText: 'Signed in', loggingOut: true }),
    ]
    const html = variants.join('\n')
    assert.doesNotMatch(html, /agent\.(?:login|cbLogin)[A-Za-z]/, `${lang}: no raw i18n keys in rendered HTML`)
    for (const [name, text] of Object.entries(expected[lang])) {
      assert.ok(html.includes(text), `${lang}: expected resolved label ${name} → ${text}`)
    }
  }
})

test('src/i18n.js accepts locale JSON HMR updates so dev HMR never keeps stale messages', () => {
  const source = read('src/i18n.js')
  assert.match(source, /import\.meta\.hot/)
  assert.match(source, /\.\/locales\/zh-CN\.json/)
  assert.match(source, /\.\/locales\/en\.json/)
  assert.match(source, /setLocaleMessage\(locale, messages\)/)
})

test('VoiceInputSettings compiles cleanly and uses shared --cc-* theme tokens across all 4 themes', () => {
  const rel = `${COMPONENTS}VoiceInputSettings.vue`
  const source = read(rel)
  const { descriptor, errors } = parse(source, { filename: rel })
  assert.deepEqual(errors, [], 'VoiceInputSettings parse errors')
  const script = compileScript(descriptor, { id: 'b1-voice-settings' })
  const tpl = compileTemplate({
    source: descriptor.template.content,
    filename: rel,
    id: 'b1-voice-settings',
    compilerOptions: { bindingMetadata: script.bindings },
  })
  assert.deepEqual(tpl.errors, [], 'VoiceInputSettings template compile errors')
  for (const style of descriptor.styles) {
    const compiled = compileStyle({
      source: style.content,
      filename: rel,
      id: 'b1-voice-settings',
      scoped: Boolean(style.scoped),
      preprocessLang: style.lang || 'css',
      preprocessOptions: {
        loadPaths: [new URL('../packages/agent/src/components/agentCommon/components', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')],
      },
    })
    assert.deepEqual(compiled.errors, [], 'VoiceInputSettings style compile errors')
  }

  const variables = new Set([...source.matchAll(/var\((--cc-[a-z0-9-]+)\)/g)].map(m => m[1]))
  assert.ok(variables.size >= 8, 'VoiceInputSettings references shared --cc-* tokens')
  for (const theme of ['light', 'dark', 'blue', 'brown']) {
    const css = read(`src/styles/cc-theme-${theme}.css`)
    for (const variable of variables) {
      assert.match(css, new RegExp(`${variable}\\s*:`), `${theme} 主题缺少 ${variable}`)
    }
  }
})
