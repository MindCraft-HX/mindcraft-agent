import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { parse, compileScript, compileTemplate, compileStyle } = require('vue/compiler-sfc')
const { createSSRApp, h } = require('vue')
const { renderToString } = require('vue/server-renderer')

const ROOT = new URL('..', import.meta.url)
const read = relative => fs.readFileSync(new URL(relative, ROOT), 'utf8')
const COMPONENTS = 'packages/agent/src/components/agentCommon/components/'
const locales = {
  zh: JSON.parse(read('src/locales/zh-CN.json')),
  en: JSON.parse(read('src/locales/en.json')),
}
const lookup = (lang, key) => key.split('.').reduce((node, part) => (node == null ? undefined : node[part]), locales[lang])

function translate(lang) {
  return (key, values = {}) => {
    let text = String(lookup(lang, key) ?? key)
    for (const [name, value] of Object.entries(values)) text = text.replaceAll(`{${name}}`, String(value))
    return text
  }
}

function loadSfc(filename, id) {
  const path = `${COMPONENTS}${filename}`
  const source = read(path)
  const { descriptor, errors } = parse(source, { filename: path })
  assert.deepEqual(errors, [], `${filename} SFC 解析无错`)
  const script = compileScript(descriptor, { id, inlineTemplate: true })
  const code = script.content
    .replace(/import\s*\{([^}]*)\}\s*from\s*["']vue["'];?/g, (_, names) => {
      const bindings = names.replace(/\s+as\s+/g, ': ').replace(/\s+/g, ' ').trim()
      return `const { ${bindings} } = require("vue");`
    })
    .replace(/export default/, 'module.exports =')
  const module = { exports: {} }
  new Function('require', 'module', `${code}\nreturn module.exports;`)(require, module)
  return { component: module.exports, descriptor, source, path }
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

async function renderComponent(component, props = {}, lang = 'zh') {
  const app = createSSRApp({ render: () => h(component, props) })
  app.config.globalProperties.$t = translate(lang)
  return (await renderToString(app)).replace(/<!--.*?-->/gs, '')
}

const text = html => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()

// ── ComposerSlashPopup ─────────────────────────────────────────────────────────

test('ComposerSlashPopup compiles, keeps the command-only layout and has no embedded model group', () => {
  const { component, descriptor, source, path } = loadSfc('ComposerSlashPopup.vue', 'a2-slash-popup')
  assert.ok(component)
  checkCompileStyle(descriptor, path, 'a2-slash-popup')
  assert.doesNotMatch(source, /claude|codex|codebuddy|antigravity/i)
  assert.doesNotMatch(source, /showModelGroup|#model-group|openModelPicker|setEffortLevel|toggleThinking/)
  assert.doesNotMatch(source, /window\.electronAPI|ipcRenderer/)
  const template = descriptor.template.content
  assert.match(template, /role="listbox"/)
  assert.match(template, /role="option"/)
  assert.match(template, /:aria-selected="i === activeIdx"/)
  assert.match(template, /<span class="composer-slash-cmd"/)
  assert.match(template, /<span class="composer-slash-desc"/)
  assert.match(template, /v-if="loading"/)
  assert.match(template, /\$t\('agent\.loadingSlash'\)/)
  assert.match(template, /\$t\('slashCmd\.groupCommands'\)/)
  // Props 契约
  const script = descriptor.scriptSetup.content
  assert.match(script, /suggestions:\s*\{\s*type:\s*Array,\s*default:\s*\(\)\s*=>\s*\[\]\s*\}/)
  assert.match(script, /activeIdx:\s*\{\s*type:\s*Number,\s*default:\s*-1\s*\}/)
  assert.match(script, /loading:\s*\{\s*type:\s*Boolean,\s*default:\s*false\s*\}/)
  assert.match(script, /defineEmits\(\['apply'\]\)/)
})

test('ComposerSlashPopup renders the order as given, the group label and the loading bar only when loading', async () => {
  const { component } = loadSfc('ComposerSlashPopup.vue', 'a2-slash-popup-render')
  const suggestions = [
    { cmd: '/model', desc: '切换模型和推理强度' },
    { cmd: '/memory', desc: '管理项目记忆' },
    { cmd: '/review', desc: '审查当前代码修改', input: '<file>' },
  ]
  const html = await renderComponent(component, { suggestions, activeIdx: 1, loading: false })
  assert.match(html, /role="listbox"/)
  assert.equal((html.match(/role="option"/g) || []).length, 3)
  const order = [...html.matchAll(/class="composer-slash-cmd"[^>]*>([^<]+)/g)].map(match => match[1])
  assert.deepEqual(order, ['/model', '/memory', '/review'], 'menu order is exactly the merge order')
  assert.match(html, /<div class="composer-slash-item active"[^>]*title="管理项目记忆"[^>]*><span class="composer-slash-cmd" title="\/memory">\/memory<\/span>/)
  assert.match(html, /<span class="composer-slash-input">&lt;file&gt;<\/span>/)
  assert.equal(html.includes('composer-slash-loading-bar'), false, 'no loading bar when loading=false')
  assert.equal(text(html).includes('命令'), true)

  const loading = await renderComponent(component, { suggestions: [suggestions[0]], loading: true })
  assert.match(loading, /class="composer-slash-loading-bar"/)
  assert.match(loading, /class="composer-slash-loading-dot"/)
  assert.match(text(loading), /正在加载 skills \/ commands…/)
})

test('ComposerSlashPopup renders loading bar only with no suggestions too', async () => {
  const { component } = loadSfc('ComposerSlashPopup.vue', 'a2-slash-popup-loading')
  const html = await renderComponent(component, { suggestions: [], loading: true })
  assert.equal(html.includes('role="option"'), false)
  assert.match(html, /role="listbox"/)
  assert.match(html, /class="composer-slash-loading-bar"/)
  assert.match(text(html), /正在加载 skills \/ commands…/)
})

test('ComposerSlashPopup uses the English loading text from en locale', async () => {
  const { component } = loadSfc('ComposerSlashPopup.vue', 'a2-slash-popup-en')
  const html = await renderComponent(component, { suggestions: [], loading: true }, 'en')
  assert.match(text(html), /Loading skills \/ commands/)
})

// ── ComposerPlusMenu ────────────────────────────────────────────────────────────

test('ComposerPlusMenu compiles and its template declares trigger, action and role=switch toggle', () => {
  const { component, descriptor, source, path } = loadSfc('ComposerPlusMenu.vue', 'a2-plus-menu')
  assert.ok(component)
  checkCompileStyle(descriptor, path, 'a2-plus-menu')
  assert.doesNotMatch(source, /claude|codex|codebuddy|antigravity/i)
  assert.doesNotMatch(source, /window\.electronAPI|ipcRenderer|\.invoke\(/)
  const template = descriptor.template.content
  assert.match(template, /v-if="entries && entries\.length"/)
  assert.match(template, /:title="\$t\('agent\.moreActions'\)"/)
  assert.match(template, /:disabled="disabled"/)
  assert.match(template, /role="menu"/)
  assert.match(template, /role="menuitem"/)
  assert.match(template, /@click="selectEntry\(entry\.id\)"/)
  assert.match(template, /role="switch"/)
  assert.match(template, /:aria-checked="entry\.toggle\.checked \? 'true' : 'false'"/)
  assert.match(template, /\$t\(entry\.toggle\.titleOnKey\)/)
  assert.match(template, /\$t\(entry\.toggle\.titleOffKey\)/)
  const script = descriptor.scriptSetup.content
  assert.match(script, /entries:\s*\{\s*type:\s*Array,\s*default:\s*\(\)\s*=>\s*\[\]\s*\}/)
  assert.match(script, /disabled:\s*\{\s*type:\s*Boolean,\s*default:\s*false\s*\}/)
  assert.match(script, /defineEmits\(\['action', 'toggle'\]\)/)
  assert.match(script, /emit\('action', id\)/)
  assert.match(script, /emit\('toggle', entry\.id, !entry\.toggle\.checked\)/)
})

test('ComposerPlusMenu renders nothing without entries and renders the + trigger with title otherwise', async () => {
  const { component } = loadSfc('ComposerPlusMenu.vue', 'a2-plus-menu-render')
  const empty = await renderComponent(component, { entries: [] })
  assert.equal(empty.trim(), '', 'entries 为空不渲染加号按钮')
  const missing = await renderComponent(component, {})
  assert.equal(missing.trim(), '', '未传 entries 等同于无入口')

  const entries = [
    { id: 'plugins', labelKey: 'agent.plugins' },
    { id: 'skills', labelKey: 'agent.skills', icon: '◎' },
    {
      id: 'sessionInstruction',
      labelKey: 'agent.sessionInstruction',
      toggle: { checked: true, titleOnKey: 'agent.sessionInstructionDisable', titleOffKey: 'agent.sessionInstructionEnable' },
    },
  ]
  const html = await renderComponent(component, { entries })
  assert.match(html, /class="composer-plus-trigger"/)
  assert.match(html, /data-testid="composer-plus"/)
  assert.match(html, /title="更多"/)
  assert.match(html, /aria-label="更多"/)
  assert.match(html, /aria-expanded="false"/)
  assert.match(html, />\+<\/button>/)
  assert.equal(html.includes('composer-plus-popup'), false, 'menu is closed initially')

  const disabled = await renderComponent(component, { entries, disabled: true })
  assert.match(disabled, /<button(?=[^>]*class="composer-plus-trigger")(?=[^>]*disabled)[^>]*>/)

  const english = await renderComponent(component, { entries }, 'en')
  assert.match(english, /title="More"/)
})
