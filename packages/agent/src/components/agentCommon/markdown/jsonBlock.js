/**
 * JSON 代码块结构化视图（零框架、零运行时重解析）。
 *
 * 只在围栏闭合、源码不超过 48KB、顶层为对象/数组且树规模安全时返回 HTML。
 * 树面板与原始高亮源码同时输出；视图记忆由 :root[data-mc-json-view] 控制显隐，
 * 因而 renderCache / codeBlockHtmlCache 不需要把视图模式编码进缓存键。
 */

import {
  APP_PREFERENCES_SETTING_KEY,
  JSON_CODE_VIEW_MODES,
  getLiveAppPreferences,
  setLiveAppPreferences,
} from '../../../settings/appPreferences.mjs'

export const MAX_JSON_SOURCE_CHARS = 48 * 1024
export const MAX_JSON_TREE_NODES = 1200
export const MAX_JSON_TREE_DEPTH = 64

const JSON_LANGS = new Set(['json', 'json5', 'jsonc'])
const URL_RE = /^https?:\/\/[^\s]+$/i
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})$/i

const LABELS = {
  zh: {
    structured: '结构视图', raw: '原始代码', expandAll: '全部展开', collapse: '收起深层',
    viewGroup: 'JSON 视图', object: '对象', array: '数组', emptyObject: '空对象', emptyArray: '空数组',
    fields: (n) => `${n} 个字段`, items: (n) => `${n} 项`, previewItems: (n) => `${n} 项`,
  },
  en: {
    structured: 'Structured', raw: 'Raw', expandAll: 'Expand all', collapse: 'Collapse',
    viewGroup: 'JSON view', object: 'Object', array: 'Array', emptyObject: 'Empty object', emptyArray: 'Empty array',
    fields: (n) => `${n} ${n === 1 ? 'field' : 'fields'}`, items: (n) => `${n} ${n === 1 ? 'item' : 'items'}`,
    previewItems: (n) => `${n} ${n === 1 ? 'item' : 'items'}`,
  },
}

export function isJsonLang(lang) {
  return JSON_LANGS.has(String(lang || '').trim().toLowerCase())
}

export function normalizeJsonSource(code) {
  return String(code || '').replace(/\r\n/g, '\n').replace(/\n$/, '')
}

function detectJsonLocale() {
  const docLang = String(globalThis?.document?.documentElement?.lang || '').trim().toLowerCase()
  if (docLang) return docLang.startsWith('zh') ? 'zh' : 'en'
  try {
    const stored = JSON.parse(globalThis?.localStorage?.getItem?.('mindcraft_locale') || 'null')
    if (stored?.locale) return String(stored.locale).toLowerCase().startsWith('zh') ? 'zh' : 'en'
  } catch (_) {}
  const browserLang = String(globalThis?.navigator?.language || '').trim().toLowerCase()
  return browserLang && !browserLang.startsWith('zh') ? 'en' : 'zh'
}

function defaultEscapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function defaultEscapeAttr(value) {
  return defaultEscapeHtml(value)
}

function isContainer(value) {
  return value !== null && typeof value === 'object'
}

function containerEntries(value) {
  return Array.isArray(value)
    ? value.map((entry, index) => [index, entry])
    : Object.keys(value).map((key) => [key, value[key]])
}

/** 在生成任何 HTML 前做迭代式预算检查，避免超深递归与超大 DOM。 */
export function inspectJsonTree(root) {
  let nodeCount = 0
  let hasNestedContainers = false
  const stack = [{ value: root, depth: 0, root: true }]

  while (stack.length) {
    const current = stack.pop()
    nodeCount += 1
    if (nodeCount > MAX_JSON_TREE_NODES || current.depth > MAX_JSON_TREE_DEPTH) return null
    if (!isContainer(current.value)) continue

    const entries = containerEntries(current.value)
    if (!current.root && entries.length) hasNestedContainers = true
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      stack.push({ value: entries[index][1], depth: current.depth + 1, root: false })
    }
  }
  return { nodeCount, hasNestedContainers }
}

function truncatePreview(value, maxChars = 36) {
  const text = String(value ?? '')
  return text.length > maxChars ? `${text.slice(0, Math.max(1, maxChars - 1))}…` : text
}

function previewPrimitive(value) {
  if (typeof value === 'string') return JSON.stringify(truncatePreview(value))
  if (value === null) return 'null'
  if (Array.isArray(value)) return value.length ? '[…]' : '[]'
  if (isContainer(value)) return Object.keys(value).length ? '{…}' : '{}'
  return String(value)
}

function buildInlinePreview(value, labels) {
  const entries = containerEntries(value)
  if (!entries.length) return ''
  const isArray = Array.isArray(value)
  const previews = entries.slice(0, 4).map(([key, entry]) => {
    const primitive = previewPrimitive(entry)
    return isArray ? primitive : `${truncatePreview(key, 18)}: ${primitive}`
  })
  if (entries.length > previews.length) previews.push('…')
  const open = isArray ? '[' : '{'
  const close = isArray ? ']' : '}'
  return `${open} ${labels.previewItems(entries.length)} · ${previews.join(', ')} ${close}`
}

function shouldDefaultOpen(value, depth) {
  if (depth === 0) return true
  if (depth >= 3) return false
  return !Array.isArray(value) || value.length <= 15
}

function renderKey(key, isArrayIndex, escapeHtml) {
  if (isArrayIndex) {
    return `<span class="json-key json-array-index" aria-label="索引 ${key}">[${key}]</span>`
  }
  return `<span class="json-key">${escapeHtml(key)}</span><span class="json-key-separator" aria-hidden="true">:</span>`
}

function renderStringValue(value, escapeHtml, escapeAttr) {
  const isUrl = URL_RE.test(value)
  const isDate = ISO_DATE_RE.test(value) && !Number.isNaN(Date.parse(value))
  const needsQuotes = value === '' || value.trim() !== value
  const visible = needsQuotes ? JSON.stringify(value) : value
  const classes = ['json-value', 'json-string-value']
  if (isDate) classes.push('json-date-value')
  if (needsQuotes) classes.push('json-string-marked')
  if (isUrl) {
    const href = escapeAttr(value)
    return `<a class="md-link ${classes.join(' ')}" href="${href}" target="_blank" rel="noopener noreferrer">${escapeHtml(visible)}</a>`
  }
  if (isDate) {
    return `<time class="${classes.join(' ')}" datetime="${escapeAttr(value)}">${escapeHtml(visible)}</time>`
  }
  return `<span class="${classes.join(' ')}">${escapeHtml(visible)}</span>`
}

function renderPrimitiveLine(key, value, { isArrayIndex, escapeHtml, escapeAttr, labels, root = false }) {
  const keyHtml = root ? '' : renderKey(key, isArrayIndex, escapeHtml)
  if (isContainer(value)) {
    const isArray = Array.isArray(value)
    const emptyLabel = isArray ? labels.emptyArray : labels.emptyObject
    const brace = isArray ? '[]' : '{}'
    return `<div class="json-property json-primitive json-empty-property${root ? ' json-root-empty' : ''}">${keyHtml}<span class="json-empty-value"><span>${escapeHtml(emptyLabel)}</span><code>${brace}</code></span></div>`
  }

  let valueHtml
  if (typeof value === 'string') {
    valueHtml = renderStringValue(value, escapeHtml, escapeAttr)
  } else if (typeof value === 'number') {
    valueHtml = `<span class="json-value json-number-value">${escapeHtml(String(value))}</span>`
  } else if (typeof value === 'boolean') {
    valueHtml = `<span class="json-value json-boolean-value ${value ? 'is-true' : 'is-false'}">${value}</span>`
  } else {
    valueHtml = '<span class="json-value json-null-value">null</span>'
  }
  return `<div class="json-property json-primitive${root ? ' json-root-scalar' : ''}">${keyHtml}${valueHtml}</div>`
}

function renderNode(key, value, depth, context, isArrayIndex = false) {
  const { escapeHtml, labels } = context
  if (!isContainer(value) || containerEntries(value).length === 0) {
    return renderPrimitiveLine(key, value, { ...context, isArrayIndex, root: depth === 0 })
  }

  const entries = containerEntries(value)
  const isArray = Array.isArray(value)
  const defaultOpen = shouldDefaultOpen(value, depth)
  const typeLabel = isArray ? labels.array : labels.object
  const countLabel = isArray ? labels.items(entries.length) : labels.fields(entries.length)
  const keyHtml = depth === 0 ? '' : renderKey(key, isArrayIndex, escapeHtml)
  const rootCount = depth === 0 ? `<span class="json-container-count">${escapeHtml(countLabel)}</span>` : ''
  const preview = buildInlinePreview(value, labels)
  const children = entries.map(([childKey, childValue]) => (
    renderNode(childKey, childValue, depth + 1, context, isArray)
  )).join('')

  return (
    `<details class="json-node${depth === 0 ? ' json-root-node' : ''}"${defaultOpen ? ' open' : ''}`
    + ` data-json-default-open="${defaultOpen ? '1' : '0'}" data-json-depth="${depth}">`
    + '<summary class="json-node-summary">'
    + '<span class="json-node-chevron" aria-hidden="true"></span>'
    + keyHtml
    + `<span class="json-container-type">${escapeHtml(depth === 0 ? typeLabel : (isArray ? '[ ]' : '{ }'))}</span>`
    + rootCount
    + `<span class="json-inline-preview">${escapeHtml(preview)}</span>`
    + '</summary>'
    + `<div class="json-node-children">${children}</div>`
    + '</details>'
  )
}

function setRootViewAttribute(mode, doc) {
  const root = doc?.documentElement
  if (!root) return
  if (root.dataset) root.dataset.mcJsonView = mode
  else root.setAttribute?.('data-mc-json-view', mode)
}

/** 同步全部已挂载卡片；新卡片由构建时的 data-json-mode 与根属性继承同一模式。 */
export function syncJsonCodeBlocksView(mode, doc = globalThis?.document) {
  if (!JSON_CODE_VIEW_MODES.includes(mode)) return false
  setRootViewAttribute(mode, doc)
  const blocks = [...(doc?.querySelectorAll?.('.json-code-block') || [])]
  for (const block of blocks) {
    block.setAttribute?.('data-json-mode', mode)
    if (block.dataset) block.dataset.jsonMode = mode
    const buttons = block.querySelectorAll?.('[data-json-view-btn]') || []
    for (const button of buttons) {
      const active = button.getAttribute?.('data-json-view-btn') === mode
      button.setAttribute?.('aria-pressed', active ? 'true' : 'false')
      button.classList?.toggle?.('is-active', active)
    }
  }
  return true
}

function currentJsonViewMode() {
  return getLiveAppPreferences().jsonCodeViewMode
}

// 独立轻量对话不一定挂载 Pinia Store；模块加载时也从 localStorage 恢复根属性。
if (typeof document !== 'undefined') {
  setRootViewAttribute(currentJsonViewMode(), document)
}

/**
 * @returns {string} 不符合结构化条件时返回空串，由 render.js 走普通代码块降级路径。
 */
export function buildJsonBlockHtml(rawCode, {
  streamingUnclosed = false,
  copyBtnHtml = '',
  highlightSource = () => '',
  escapeHtml = defaultEscapeHtml,
  escapeAttr = defaultEscapeAttr,
  lang = 'json',
} = {}) {
  if (streamingUnclosed || !isJsonLang(lang)) return ''
  const normalized = normalizeJsonSource(rawCode)
  if (!normalized || normalized.length > MAX_JSON_SOURCE_CHARS) return ''

  let parsed
  try {
    parsed = JSON.parse(normalized)
  } catch (_) {
    return ''
  }
  if (!isContainer(parsed)) return ''
  const inspection = inspectJsonTree(parsed)
  if (!inspection) return ''

  const labels = LABELS[detectJsonLocale()]
  const entries = containerEntries(parsed)
  const isArray = Array.isArray(parsed)
  const stats = isArray ? labels.items(entries.length) : labels.fields(entries.length)
  const mode = currentJsonViewMode()
  setRootViewAttribute(mode, globalThis?.document)
  const treeHtml = renderNode('', parsed, 0, { escapeHtml, escapeAttr, labels })
  const highlightedSourceHtml = highlightSource(normalized)
  const foldBtnHtml = inspection.hasNestedContainers
    ? `<button type="button" class="code-copy-btn json-fold-btn" data-json-fold-toggle="1" data-json-expanded="false" aria-expanded="false" data-expand-text="${escapeAttr(labels.expandAll)}" data-collapse-text="${escapeAttr(labels.collapse)}" title="${escapeAttr(labels.expandAll)}" aria-label="${escapeAttr(labels.expandAll)}"><span class="json-fold-label">${escapeHtml(labels.expandAll)}</span></button>`
    : ''
  const viewBtn = (viewMode, text) => (
    `<button type="button" class="json-view-btn${viewMode === mode ? ' is-active' : ''}" data-json-view-btn="${viewMode}" aria-pressed="${viewMode === mode ? 'true' : 'false'}">${escapeHtml(text)}</button>`
  )

  return (
    `<div class="code-block json-code-block" data-json-mode="${mode}" data-json-has-nested="${inspection.hasNestedContainers ? 'true' : 'false'}">`
    + '<div class="code-header json-code-header">'
    + '<div class="json-code-meta">'
    + '<span class="code-lang json-type-badge">JSON</span>'
    + `<span class="json-structure-stats">${escapeHtml(isArray ? labels.array : labels.object)} · ${escapeHtml(stats)}</span>`
    + '</div>'
    + '<div class="json-actions">'
    + `<div class="json-view-switch" role="group" aria-label="${escapeAttr(labels.viewGroup)}">${viewBtn('tree', labels.structured)}${viewBtn('raw', labels.raw)}</div>`
    + foldBtnHtml
    + copyBtnHtml
    + '</div></div>'
    + `<div class="json-tree-pane">${treeHtml}</div>`
    + `<pre class="json-raw-pane json-raw-pre"><code class="hljs">${highlightedSourceHtml}</code></pre>`
    + '</div>'
  )
}

function persistJsonViewMode(mode) {
  const next = setLiveAppPreferences(
    { jsonCodeViewMode: mode },
    { persistLocal: true, applyCss: true, emitEvent: true },
  )
  try {
    const pending = globalThis?.window?.electronAPI?.setSetting?.(APP_PREFERENCES_SETTING_KEY, next)
    if (pending && typeof pending.catch === 'function') pending.catch(() => {})
  } catch (_) {}
  return next
}

/** JSON 专用动作；复制仍复用 render.js 的统一原始 pre code 读取链路。 */
export function handleJsonBlockActionClick(event) {
  const viewBtn = event?.target?.closest?.('[data-json-view-btn]')
  if (viewBtn) {
    const mode = viewBtn.getAttribute?.('data-json-view-btn')
    const block = viewBtn.closest?.('.json-code-block')
    if (!block || !JSON_CODE_VIEW_MODES.includes(mode)) return null
    event.preventDefault?.()
    persistJsonViewMode(mode)
    const doc = block.ownerDocument || globalThis?.document
    syncJsonCodeBlocksView(mode, doc)
    // 未挂到 document 的轻量测试/离屏卡片也立即更新。
    if (!doc && block) {
      block.setAttribute?.('data-json-mode', mode)
      if (block.dataset) block.dataset.jsonMode = mode
    }
    return { action: 'json-view', mode }
  }

  const foldBtn = event?.target?.closest?.('[data-json-fold-toggle]')
  if (!foldBtn) return null
  const block = foldBtn.closest?.('.json-code-block')
  if (!block) return null
  event.preventDefault?.()
  const expanded = foldBtn.getAttribute?.('data-json-expanded') !== 'true'
  const nodes = block.querySelectorAll?.('details.json-node') || []
  for (const node of nodes) {
    node.open = expanded || node.dataset?.jsonDefaultOpen === '1'
  }
  foldBtn.setAttribute?.('data-json-expanded', expanded ? 'true' : 'false')
  foldBtn.setAttribute?.('aria-expanded', expanded ? 'true' : 'false')
  const label = expanded
    ? (foldBtn.getAttribute?.('data-collapse-text') || '收起深层')
    : (foldBtn.getAttribute?.('data-expand-text') || '全部展开')
  const labelEl = foldBtn.querySelector?.('.json-fold-label')
  if (labelEl) labelEl.textContent = label
  else foldBtn.textContent = label
  foldBtn.setAttribute?.('title', label)
  foldBtn.setAttribute?.('aria-label', label)
  return { action: 'json-fold', expanded }
}
