import test, { afterEach, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import {
  handleCodeBlockActionClick,
  renderContent,
} from '../packages/agent/src/components/agentCommon/render.js'
import {
  MAX_JSON_SOURCE_CHARS,
  MAX_JSON_TREE_NODES,
  buildJsonBlockHtml,
  inspectJsonTree,
} from '../packages/agent/src/components/agentCommon/markdown/jsonBlock.js'
import {
  APP_PREFERENCES_SETTING_KEY,
  APP_PREFERENCES_STORAGE_KEY,
  DEFAULT_APP_PREFERENCES,
  JSON_CODE_VIEW_MODES,
  _resetLiveAppPreferencesForTest,
  applyAppearanceCssVars,
  getLiveAppPreferences,
  normalizeAppPreferences,
} from '../packages/agent/src/settings/appPreferences.mjs'

const fence = (lang, source) => `\`\`\`${lang}\n${source}\n\`\`\``
const quotaSample = {
  endpoint: '/codingplan_v1/quotas',
  supported_models: ['qwen3-coder-plus', 'qwen3-max'],
  window_quotas: [
    { window: '5h', used_percent: 22.5, reset_at: '2026-12-24T10:00:00Z', enabled: true, quota: null },
    { window: '7d', used_percent: 8, reset_at: '2026-12-25T00:00:00Z', enabled: false, quota: 100 },
  ],
  documentation: 'https://example.com/codingplan_v1/quotas?full=1&lang=zh',
  metadata: { region: { flags: { beta: true }, empty: {}, list: [] } },
}
const quotaJson = JSON.stringify(quotaSample, null, 2)

let previousGlobals = null
let fakeDocument = null
let fakeWindow = null
let fakeStorage = null
let persistedSettings = null

function makeClassList() {
  const classes = new Set()
  return {
    add: (...names) => names.forEach((name) => classes.add(name)),
    remove: (...names) => names.forEach((name) => classes.delete(name)),
    contains: (name) => classes.has(name),
    toggle(name, force) {
      const next = force === undefined ? !classes.has(name) : Boolean(force)
      if (next) classes.add(name)
      else classes.delete(name)
      return next
    },
  }
}

function makeElement(attrs = {}) {
  const values = new Map(Object.entries(attrs).map(([key, value]) => [key, String(value)]))
  return {
    dataset: {},
    classList: makeClassList(),
    getAttribute: (key) => values.get(key) ?? null,
    setAttribute(key, value) {
      values.set(key, String(value))
      if (key === 'data-json-mode') this.dataset.jsonMode = String(value)
    },
  }
}

/** 只模拟统一委托需要的 DOM 面，避免 Node 22 的 jsdom CJS/ESM 冲突。 */
function makeJsonBlock(rawText = quotaJson) {
  const block = makeElement({ 'data-json-mode': 'tree' })
  const rawCode = { textContent: rawText }
  const viewButtons = []
  const details = []
  block.querySelector = (selector) => (selector === 'pre code' ? rawCode : null)
  block.querySelectorAll = (selector) => {
    if (selector === '[data-json-view-btn]') return viewButtons
    if (selector === 'details.json-node') return details
    return []
  }
  return { block, viewButtons, details, rawCode }
}

function attachViewButton(card, mode) {
  const button = makeElement({
    'data-json-view-btn': mode,
    'aria-pressed': mode === 'tree' ? 'true' : 'false',
  })
  button.closest = (selector) => {
    if (selector === '[data-json-view-btn]') return button
    if (selector === '.json-code-block' || selector === '.code-block') return card.block
    return null
  }
  card.viewButtons.push(button)
  return button
}

function attachFoldButton(card) {
  const label = { textContent: '全部展开' }
  const button = makeElement({
    'data-json-fold-toggle': '1',
    'data-json-expanded': 'false',
    'aria-expanded': 'false',
    'data-expand-text': '全部展开',
    'data-collapse-text': '收起深层',
  })
  button.querySelector = (selector) => (selector === '.json-fold-label' ? label : null)
  button.closest = (selector) => {
    if (selector === '[data-json-fold-toggle]') return button
    if (selector === '.json-code-block' || selector === '.code-block') return card.block
    return null
  }
  return { button, label }
}

function attachCopyButton(card) {
  const label = { textContent: '复制' }
  const button = makeElement({ 'data-code-copy': '1' })
  button.querySelector = (selector) => (selector === '.code-copy-label' ? label : null)
  button.closest = (selector) => {
    if (selector === '[data-code-copy]') return button
    if (selector === '.code-block') return card.block
    return null
  }
  return { button, label }
}

beforeEach(() => {
  previousGlobals = {
    document: globalThis.document,
    window: globalThis.window,
    localStorage: globalThis.localStorage,
  }
  const stored = new Map()
  fakeStorage = {
    getItem: (key) => stored.get(key) ?? null,
    setItem: (key, value) => stored.set(key, String(value)),
  }
  fakeDocument = {
    documentElement: {
      lang: 'zh-CN',
      dataset: {},
      style: { setProperty() {} },
    },
    querySelectorAll: () => [],
  }
  persistedSettings = []
  fakeWindow = {
    dispatchEvent() {},
    electronAPI: {
      async setSetting(key, value) {
        persistedSettings.push({ key, value })
        return true
      },
    },
  }
  globalThis.document = fakeDocument
  globalThis.window = fakeWindow
  globalThis.localStorage = fakeStorage
  _resetLiveAppPreferencesForTest(DEFAULT_APP_PREFERENCES)
})

afterEach(() => {
  _resetLiveAppPreferencesForTest(DEFAULT_APP_PREFERENCES)
  for (const [key, value] of Object.entries(previousGlobals || {})) {
    if (value === undefined) delete globalThis[key]
    else globalThis[key] = value
  }
})

test('偏好默认结构视图、非法值回退，并同步根节点零重解析开关', () => {
  assert.deepEqual(JSON_CODE_VIEW_MODES, ['tree', 'raw'])
  assert.equal(DEFAULT_APP_PREFERENCES.jsonCodeViewMode, 'tree')
  assert.equal(normalizeAppPreferences({ jsonCodeViewMode: 'raw' }).jsonCodeViewMode, 'raw')
  assert.equal(normalizeAppPreferences({ jsonCodeViewMode: 'broken' }).jsonCodeViewMode, 'tree')
  assert.equal(normalizeAppPreferences({ jsonCodeViewMode: true }).jsonCodeViewMode, 'tree')

  applyAppearanceCssVars({ jsonCodeViewMode: 'raw' }, fakeDocument)
  assert.equal(fakeDocument.documentElement.dataset.mcJsonView, 'raw')
})

test('配额 JSON 对象渲染精致双视图、类型值、嵌套摘要与默认深层折叠', () => {
  const html = renderContent(fence('json', quotaJson))
  assert.ok(html.includes('code-block json-code-block'))
  assert.ok(html.includes('data-json-mode="tree"'))
  assert.ok(html.includes('json-tree-pane'))
  assert.ok(html.includes('json-raw-pane json-raw-pre'))
  assert.ok(html.includes('data-json-view-btn="tree"'))
  assert.ok(html.includes('data-json-view-btn="raw"'))
  assert.ok(html.includes('data-json-fold-toggle="1"'))
  assert.ok(html.includes('data-code-copy="1"'))
  assert.ok(html.includes('对象 · 5 个字段'))
  assert.ok(html.includes('class="json-key">supported_models</span>'))
  assert.ok(!html.includes('class="json-key">"supported_models"</span>'), '字段名不显示语法双引号')
  assert.ok(html.includes('json-array-index'))
  assert.ok(html.includes('json-number-value">22.5</span>'))
  assert.ok(html.includes('json-boolean-value is-true">true</span>'))
  assert.ok(html.includes('json-boolean-value is-false">false</span>'))
  assert.ok(html.includes('json-null-value">null</span>'))
  assert.ok(html.includes('<time class="json-value json-string-value json-date-value"'))
  assert.ok(html.includes('href="https://example.com/codingplan_v1/quotas?full=1&amp;lang=zh"'))
  assert.ok(html.includes('json-inline-preview'))
  assert.ok(html.includes('data-json-default-open="0" data-json-depth="3"'))
  assert.ok(html.includes('空对象'))
  assert.ok(html.includes('空数组'))
  assert.ok(html.includes('hljs-string'), '原始面板保留高亮源码')
})

test('顶层数组、json5/jsonc 标准 JSON 与空容器均可结构化', () => {
  const arrayHtml = renderContent(fence('json', JSON.stringify(['alpha', { ok: true }])))
  assert.ok(arrayHtml.includes('数组 · 2 项'))
  assert.ok(arrayHtml.includes('json-root-node'))
  assert.ok(arrayHtml.includes('[0]'))
  assert.ok(arrayHtml.includes('[1]'))

  for (const lang of ['JSON', 'json5', 'jsonc']) {
    const html = renderContent(fence(lang, '{"langSpecific":1}'))
    assert.ok(html.includes('json-code-block'), `${lang} 可解析内容应结构化`)
  }
  const emptyHtml = renderContent(fence('json', '{}'))
  assert.ok(emptyHtml.includes('json-root-empty'))
  assert.ok(!emptyHtml.includes('data-json-fold-toggle'), '无嵌套容器不显示折叠按钮')
})

test('流式未闭合绝不建树，围栏闭合后无缝升级为双视图', () => {
  const source = '{"stream":{"ok":true,"items":[1,2,3]}}'
  const streaming = renderContent(`\`\`\`json\n${source}`, 'json:stream', { streaming: true })
  assert.ok(!streaming.includes('json-code-block'))
  assert.ok(!streaming.includes('json-tree-pane'))
  assert.ok(!streaming.includes('data-json-view-btn'))
  assert.ok(streaming.includes('code-lang">json</span>'))

  const closed = renderContent(fence('json', source), 'json:closed', { streaming: true })
  assert.ok(closed.includes('json-code-block'))
  assert.ok(closed.includes('json-tree-pane'))
  assert.ok(closed.includes('json-raw-pre'))
})

test('非法 JSON、顶层标量、带注释 JSONC、超 48KB 与超节点预算全部优雅降级', () => {
  const fallbacks = [
    fence('json', '{broken'),
    fence('json', '"hello"'),
    fence('json', '123'),
    fence('json', 'true'),
    fence('json', 'null'),
    fence('jsonc', '{"a":1 // comment\n}'),
    fence('json', JSON.stringify({ payload: 'x'.repeat(MAX_JSON_SOURCE_CHARS) })),
  ]
  for (const markdown of fallbacks) {
    const html = renderContent(markdown)
    assert.ok(!html.includes('json-code-block'), markdown.slice(0, 80))
    assert.ok(html.includes('code-block'), '仍保留普通代码块')
  }

  const tooManyNodes = Object.fromEntries(
    Array.from({ length: MAX_JSON_TREE_NODES }, (_, index) => [`key${index}`, index]),
  )
  assert.equal(inspectJsonTree(tooManyNodes), null)
  assert.equal(buildJsonBlockHtml(JSON.stringify(tooManyNodes), { lang: 'json' }), '')
  assert.equal(inspectJsonTree({ only: 1 }).nodeCount, 2)

  let deep = { value: 1 }
  for (let index = 0; index < 70; index += 1) deep = { nested: deep }
  assert.equal(inspectJsonTree(deep), null, '超深 JSON 在递归构建前熔断')
})

test('视图切换同步所有卡片并持久化，缓存不清空，重复冒泡不二次翻转', async () => {
  const first = makeJsonBlock()
  const second = makeJsonBlock('{"second":true}')
  const cards = [first, second]
  fakeDocument.querySelectorAll = (selector) => (
    selector === '.json-code-block' ? cards.map((card) => card.block) : []
  )
  first.block.ownerDocument = fakeDocument
  second.block.ownerDocument = fakeDocument
  const rawButton = attachViewButton(first, 'raw')
  attachViewButton(first, 'tree')
  const treeButton = attachViewButton(second, 'tree')
  attachViewButton(second, 'raw')

  const event = { target: rawButton, preventDefault() {} }
  const result = await handleCodeBlockActionClick(event)
  assert.deepEqual(result, { action: 'json-view', mode: 'raw' })
  assert.equal(event.__mcCodeBlockHandled, true)
  assert.equal(fakeDocument.documentElement.dataset.mcJsonView, 'raw')
  assert.equal(getLiveAppPreferences().jsonCodeViewMode, 'raw')
  for (const card of cards) {
    assert.equal(card.block.getAttribute('data-json-mode'), 'raw')
    assert.equal(card.block.dataset.jsonMode, 'raw')
  }
  assert.equal(rawButton.getAttribute('aria-pressed'), 'true')
  assert.equal(JSON.parse(fakeStorage.getItem(APP_PREFERENCES_STORAGE_KEY)).jsonCodeViewMode, 'raw')
  assert.equal(persistedSettings.length, 1)
  assert.equal(persistedSettings[0].key, APP_PREFERENCES_SETTING_KEY)
  assert.equal(persistedSettings[0].value.jsonCodeViewMode, 'raw')

  const duplicate = await handleCodeBlockActionClick(event)
  assert.equal(duplicate, null)
  assert.equal(getLiveAppPreferences().jsonCodeViewMode, 'raw', 'document 冒泡不得反向切回 tree')
  assert.equal(persistedSettings.length, 1, '重复事件不得重复写主进程设置')

  const cached = renderContent(fence('json', quotaJson))
  assert.equal(cached, renderContent(fence('json', quotaJson)), '视图切换不清空或改写渲染缓存')
  assert.ok(renderContent(fence('json', '{"newCardAfterRaw":1}')).includes('data-json-mode="raw"'), '新卡片继承记忆')

  const treeResult = await handleCodeBlockActionClick({ target: treeButton, preventDefault() {} })
  assert.deepEqual(treeResult, { action: 'json-view', mode: 'tree' })
  assert.equal(fakeDocument.documentElement.dataset.mcJsonView, 'tree')
  assert.ok(cards.every((card) => card.block.getAttribute('data-json-mode') === 'tree'))
  assert.equal(persistedSettings.length, 2)
})

test('全部展开与收起深层只操作原生 details，并恢复默认层级', async () => {
  const card = makeJsonBlock()
  card.block.ownerDocument = fakeDocument
  card.details.push(
    { open: true, dataset: { jsonDefaultOpen: '1' } },
    { open: false, dataset: { jsonDefaultOpen: '0' } },
    { open: false, dataset: { jsonDefaultOpen: '0' } },
  )
  const { button, label } = attachFoldButton(card)
  const event = { target: button, preventDefault() {} }

  assert.deepEqual(await handleCodeBlockActionClick(event), { action: 'json-fold', expanded: true })
  assert.ok(card.details.every((node) => node.open))
  assert.equal(button.getAttribute('aria-expanded'), 'true')
  assert.equal(label.textContent, '收起深层')
  assert.equal(await handleCodeBlockActionClick(event), null, '同一冒泡不重复折叠')
  assert.ok(card.details.every((node) => node.open))

  const collapseEvent = { target: button, preventDefault() {} }
  assert.deepEqual(await handleCodeBlockActionClick(collapseEvent), { action: 'json-fold', expanded: false })
  assert.deepEqual(card.details.map((node) => node.open), [true, false, false])
  assert.equal(label.textContent, '全部展开')
})

test('结构/原始视图复制均读取完整原始 JSON，且重复事件只复制一次', async () => {
  const card = makeJsonBlock(quotaJson)
  card.block.ownerDocument = fakeDocument
  fakeDocument.querySelectorAll = (selector) => (selector === '.json-code-block' ? [card.block] : [])
  const rawView = attachViewButton(card, 'raw')
  attachViewButton(card, 'tree')
  const { button: copyButton, label } = attachCopyButton(card)
  const writes = []
  const writeClipboard = async (text) => { writes.push(text); return true }

  const copyEvent = { target: copyButton, preventDefault() {} }
  const copied = await handleCodeBlockActionClick(copyEvent, { writeClipboard })
  assert.deepEqual(copied, { action: 'copy', text: quotaJson, ok: true })
  assert.equal(writes[0], quotaJson)
  assert.equal(writes[0].includes('/codingplan_v1/quotas'), true)
  assert.equal(label.textContent, '已复制')
  assert.equal(await handleCodeBlockActionClick(copyEvent, { writeClipboard }), null)
  assert.equal(writes.length, 1)

  await handleCodeBlockActionClick({ target: rawView, preventDefault() {} })
  assert.equal(fakeDocument.documentElement.dataset.mcJsonView, 'raw')
  const copiedRaw = await handleCodeBlockActionClick(
    { target: copyButton, preventDefault() {} },
    { writeClipboard },
  )
  assert.equal(copiedRaw.text, quotaJson)
  assert.equal(writes.length, 2)
  assert.equal(writes[1], quotaJson, '原始视图复制不丢字段、空白或转义')
})
