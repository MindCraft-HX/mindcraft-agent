import test from 'node:test'
import assert from 'node:assert/strict'
import {
  renderContent,
  handleCodeBlockActionClick,
} from '../packages/agent/src/components/agentCommon/render.js'
import {
  MERMAID_MAX_SOURCE_CHARS,
  hashMermaidSource,
} from '../packages/agent/src/components/agentCommon/markdown/mermaidBlock.js'
import {
  hydrateMermaidBlocks,
  sanitizeMermaidSvg,
  getMermaidThemeConfig,
  setMermaidLoaderForTest,
  clearMermaidRuntimeForTest,
  getMermaidCacheStatsForTest,
  closeMermaidLightbox,
} from '../packages/agent/src/components/agentCommon/markdown/mermaidRuntime.js'
import {
  hydrateMathBlocks,
  setKatexLoaderForTest,
  clearMathRuntimeForTest,
  getMathCacheStatsForTest,
} from '../packages/agent/src/components/agentCommon/markdown/mathRuntime.js'

// 轻量零依赖 DOM 模拟（避免 Node 22 下 jsdom 的 CJS/ESM 冲突），支持本测试所需的
// querySelector / querySelectorAll / closest / attributes / classList / innerHTML / body / keydown。
function decodeEntities(s) {
  return String(s || '')
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

class MiniElement {
  constructor(tagName, attrs = {}) {
    this.tagName = String(tagName || 'div').toUpperCase()
    this.attrs = new Map()
    this.children = []
    this.parentNode = null
    this.style = {}
    this.listeners = new Map()
    this._text = ''
    this._rawInnerHtml = null
    this.isConnected = true
    for (const [k, v] of Object.entries(attrs)) {
      this.attrs.set(k.toLowerCase(), v == null ? '' : String(v))
    }
    this.classList = {
      add: (...cls) => {
        const set = this._classSet()
        cls.forEach((c) => { if (c) set.add(c) })
        this.attrs.set('class', [...set].join(' '))
      },
      remove: (...cls) => {
        const set = this._classSet()
        cls.forEach((c) => set.delete(c))
        this.attrs.set('class', [...set].join(' '))
      },
      contains: (c) => this._classSet().has(c),
      toggle: (c, force) => {
        const set = this._classSet()
        const next = force === undefined ? !set.has(c) : Boolean(force)
        if (next) set.add(c)
        else set.delete(c)
        this.attrs.set('class', [...set].join(' '))
        return next
      },
    }
  }

  _classSet() {
    return new Set(String(this.attrs.get('class') || '').split(/\s+/).filter(Boolean))
  }

  get className() { return this.attrs.get('class') || '' }
  set className(v) { this.attrs.set('class', String(v || '')) }

  getAttribute(name) {
    const key = String(name || '').toLowerCase()
    return this.attrs.has(key) ? this.attrs.get(key) : null
  }
  setAttribute(name, val) { this.attrs.set(String(name || '').toLowerCase(), String(val)) }
  removeAttribute(name) { this.attrs.delete(String(name || '').toLowerCase()) }
  hasAttribute(name) { return this.attrs.has(String(name || '').toLowerCase()) }

  appendChild(child) {
    child.parentNode = this
    child.isConnected = this.isConnected
    this.children.push(child)
    return child
  }

  remove() {
    if (this.parentNode) {
      const idx = this.parentNode.children.indexOf(this)
      if (idx >= 0) this.parentNode.children.splice(idx, 1)
      this.parentNode = null
    }
    this.isConnected = false
  }

  addEventListener(type, fn) {
    const list = this.listeners.get(type) || []
    list.push(fn)
    this.listeners.set(type, list)
  }

  get textContent() {
    if (this.children.length === 0) return this._text
    return this._text + this.children.map((c) => c.textContent).join('')
  }
  set textContent(v) {
    this.children = []
    this._rawInnerHtml = null
    this._text = String(v ?? '')
  }

  get innerHTML() {
    if (this._rawInnerHtml !== null) return this._rawInnerHtml
    return this.children.map((c) => c.outerHTML).join('') || this._text
  }
  set innerHTML(html) {
    this._rawInnerHtml = String(html || '')
    this.children = []
    this._text = ''
    parseMiniHtmlInto(this, this._rawInnerHtml)
  }

  get outerHTML() {
    const tag = this.tagName.toLowerCase()
    const attrStr = [...this.attrs.entries()].map(([k, v]) => ` ${k}="${v}"`).join('')
    return `<${tag}${attrStr}>${this.innerHTML}</${tag}>`
  }

  matches(selector) {
    const parts = String(selector || '').split(',').map((s) => s.trim()).filter(Boolean)
    return parts.some((part) => matchCompound(this, part))
  }

  closest(selector) {
    let cur = this
    while (cur) {
      if (cur.matches(selector)) return cur
      cur = cur.parentNode
    }
    return null
  }

  querySelectorAll(selector) {
    const selectors = String(selector || '').split(',').map((s) => s.trim()).filter(Boolean)
    const out = []
    const walk = (node) => {
      for (const child of node.children) {
        if (selectors.some((sel) => matchDescendant(child, sel))) out.push(child)
        walk(child)
      }
    }
    walk(this)
    return out
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null
  }
}

function matchCompound(el, compound) {
  let rest = compound.trim()
  // handle :not([...])
  const notMatches = [...rest.matchAll(/:not\(([^)]+)\)/g)]
  for (const m of notMatches) {
    if (matchCompound(el, m[1])) return false
    rest = rest.replace(m[0], '')
  }
  // tag
  const tagMatch = rest.match(/^[a-zA-Z][\w-]*/)
  if (tagMatch) {
    if (el.tagName.toLowerCase() !== tagMatch[0].toLowerCase()) return false
    rest = rest.slice(tagMatch[0].length)
  }
  // attributes [a="b"] or [a]
  for (const m of rest.matchAll(/\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/g)) {
    const attr = m[1].toLowerCase()
    if (!el.hasAttribute(attr)) return false
    if (m[2] !== undefined && el.getAttribute(attr) !== m[2]) return false
  }
  rest = rest.replace(/\[[^\]]+\]/g, '')
  // classes .foo
  for (const m of rest.matchAll(/\.([a-zA-Z0-9_-]+)/g)) {
    if (!el.classList.contains(m[1])) return false
  }
  return true
}

function matchDescendant(el, selector) {
  const tokens = selector.trim().split(/\s+/)
  if (!matchCompound(el, tokens[tokens.length - 1])) return false
  let cur = el.parentNode
  let idx = tokens.length - 2
  while (idx >= 0 && cur) {
    if (matchCompound(cur, tokens[idx])) idx -= 1
    cur = cur.parentNode
  }
  return idx < 0
}

const VOID_TAGS = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'rect', 'circle', 'path', 'line', 'polygon', 'use'])

function parseMiniHtmlInto(parent, html) {
  const stack = [parent]
  const tokenRe = /<(\/)?([a-zA-Z][\w:-]*)((?:\s+[^<>]*?)?)(\/)?>|([^<]+)/g
  let m
  while ((m = tokenRe.exec(String(html || ''))) !== null) {
    if (m[5] !== undefined) {
      const top = stack[stack.length - 1]
      if (top) top._text += decodeEntities(m[5])
      continue
    }
    const isClose = Boolean(m[1])
    const tag = m[2].toLowerCase()
    const rawAttrs = m[3] || ''
    const isSelfClose = Boolean(m[4]) || VOID_TAGS.has(tag)
    if (isClose) {
      for (let k = stack.length - 1; k >= 1; k -= 1) {
        if (stack[k].tagName.toLowerCase() === tag) {
          stack.length = k
          break
        }
      }
      continue
    }
    const attrs = {}
    for (const am of rawAttrs.matchAll(/([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g)) {
      attrs[am[1]] = decodeEntities(am[2] ?? am[3] ?? '')
    }
    const el = new MiniElement(tag, attrs)
    stack[stack.length - 1].appendChild(el)
    if (!isSelfClose) stack.push(el)
  }
}

function withDom(html, theme = 'dark', { visible = true } = {}) {
  const body = new MiniElement('body')
  const host = new MiniElement('div', { class: `cc-theme-${theme}`, id: 'host' })
  host.innerHTML = html
  host.getClientRects = () => (visible ? [{ width: 400, height: 120 }] : [])
  body.appendChild(host)

  const docListeners = new Map()
  const fakeDoc = {
    hidden: false,
    body,
    createElement: (tag) => new MiniElement(tag),
    querySelector: (sel) => body.querySelector(sel),
    querySelectorAll: (sel) => body.querySelectorAll(sel),
    getElementById: (id) => body.querySelector(`[id="${id}"]`),
    addEventListener: (type, fn) => {
      const list = docListeners.get(type) || []
      list.push(fn)
      docListeners.set(type, list)
    },
    removeEventListener: (type, fn) => {
      const list = docListeners.get(type) || []
      const idx = list.indexOf(fn)
      if (idx >= 0) list.splice(idx, 1)
    },
    dispatchKeydown: (key) => {
      const ev = { key, preventDefault() {} }
      for (const fn of [...(docListeners.get('keydown') || [])]) fn(ev)
    },
  }

  const prevDocument = globalThis.document
  globalThis.document = fakeDoc

  const cleanup = () => {
    closeMermaidLightbox()
    globalThis.document = prevDocument
  }
  return { host, doc: fakeDoc, cleanup }
}

test('Mermaid: plain markdown and unclosed streaming mermaid never invoke lazy loader', async () => {
  clearMermaidRuntimeForTest()
  let loaderCalls = 0
  setMermaidLoaderForTest(async () => {
    loaderCalls += 1
    return {
      initialize() {},
      async render() { return { svg: '<svg><g></g></svg>' } },
    }
  })

  // 1. Plain markdown with JS code block
  const plainHtml = renderContent('```js\nconst a = 1\n```')
  assert.ok(!plainHtml.includes('data-mermaid-ready'))
  {
    const { host, cleanup } = withDom(plainHtml)
    try {
      const res = await hydrateMermaidBlocks(host, { theme: 'dark' })
      assert.equal(res.rendered, 0)
      assert.equal(loaderCalls, 0)
    } finally {
      cleanup()
    }
  }

  // 2. Unclosed streaming mermaid block stays source placeholder, does NOT render
  const streamingMd = '分析如下：\n\n```mermaid\nflowchart TD\n  A[Start] --> B[End]'
  const streamingHtml = renderContent(streamingMd, 'test:stream', { streaming: true })
  assert.ok(streamingHtml.includes('data-mermaid-pending="1"'), 'unclosed streaming mermaid marks pending')
  assert.ok(!streamingHtml.includes('data-mermaid-ready="1"'), 'unclosed streaming mermaid is not ready')
  assert.ok(streamingHtml.includes('生成中…'), 'unclosed streaming mermaid shows pending badge')
  {
    const { host, cleanup } = withDom(streamingHtml)
    try {
      const res = await hydrateMermaidBlocks(host, { theme: 'dark' })
      assert.equal(res.rendered, 0)
      assert.equal(loaderCalls, 0)
      assert.equal(getMermaidCacheStatsForTest().cacheSize, 0)
    } finally {
      cleanup()
    }
  }

  // 3. Once closed, renders via lazy loader exactly once
  const closedHtml = renderContent(`${streamingMd}\n\`\`\``, 'test:closed', { streaming: false })
  assert.ok(closedHtml.includes('data-mermaid-ready="1"'))
  {
    const { host, cleanup } = withDom(closedHtml)
    try {
      const res = await hydrateMermaidBlocks(host, { theme: 'dark' })
      assert.equal(res.rendered, 1)
      assert.equal(loaderCalls, 1)
      const block = host.querySelector('.mermaid-block')
      assert.equal(block.getAttribute('data-mermaid-state'), 'rendered')
      assert.ok(block.querySelector('.mermaid-diagram-body svg'))
    } finally {
      cleanup()
    }
  }
  clearMermaidRuntimeForTest()
})

test('Mermaid: content-hash cache avoids re-render across remounts and separates 4 themes', async () => {
  clearMermaidRuntimeForTest()
  let renderCalls = 0
  const initThemes = []
  setMermaidLoaderForTest(async () => ({
    initialize(cfg) {
      initThemes.push({
        securityLevel: cfg.securityLevel,
        darkMode: cfg.themeVariables?.darkMode,
        bg: cfg.themeVariables?.background,
      })
    },
    async render(id, code) {
      renderCalls += 1
      return { svg: `<svg data-render-id="${id}" data-theme-bg="${initThemes.at(-1)?.bg || ''}"><text>${code.slice(0, 12)}</text></svg>` }
    },
  }))

  const md = '```mermaid\nsequenceDiagram\n  A->>B: ping\n```'
  const html = renderContent(md)
  const expectedHash = hashMermaidSource('sequenceDiagram\n  A->>B: ping')
  assert.ok(html.includes(`data-mermaid-hash="${expectedHash}"`))

  // First mount in dark theme -> renders once
  {
    const { host, cleanup } = withDom(html, 'dark')
    try {
      const r1 = await hydrateMermaidBlocks(host, { theme: 'dark' })
      assert.equal(r1.rendered, 1)
      assert.equal(renderCalls, 1)
      assert.equal(initThemes[0].securityLevel, 'strict')
    } finally {
      cleanup()
    }
  }

  // Second mount (tab switch / remount) in dark theme -> cache hit, 0 extra renders
  {
    const { host, cleanup } = withDom(html, 'dark')
    try {
      const r2 = await hydrateMermaidBlocks(host, { theme: 'dark' })
      assert.equal(r2.rendered, 0)
      assert.equal(r2.cached, 1)
      assert.equal(renderCalls, 1)
    } finally {
      cleanup()
    }
  }

  // Switch across light / blue / brown -> distinct theme palettes & separate cache keys
  for (const theme of ['light', 'blue', 'brown']) {
    const cfg = getMermaidThemeConfig(theme)
    assert.equal(cfg.securityLevel, 'strict')
    assert.ok(cfg.themeVariables.background)
    const { host, cleanup } = withDom(html, theme)
    try {
      const r = await hydrateMermaidBlocks(host, { theme })
      assert.equal(r.rendered, 1)
    } finally {
      cleanup()
    }
  }
  assert.equal(renderCalls, 4)
  assert.equal(getMermaidCacheStatsForTest().cacheSize, 4)

  // Back to blue -> cache hit
  {
    const { host, cleanup } = withDom(html, 'blue')
    try {
      const rBack = await hydrateMermaidBlocks(host, { theme: 'blue' })
      assert.equal(rBack.cached, 1)
      assert.equal(renderCalls, 4)
    } finally {
      cleanup()
    }
  }
  clearMermaidRuntimeForTest()
})

test('Mermaid: inactive or hidden background session skips loading and rendering', async () => {
  clearMermaidRuntimeForTest()
  let loaderCalls = 0
  setMermaidLoaderForTest(async () => {
    loaderCalls += 1
    return {
      initialize() {},
      async render() { return { svg: '<svg></svg>' } },
    }
  })

  const html = renderContent('```mermaid\ngraph LR\n  A --> B\n```')

  // Hidden container (getClientRects = [])
  {
    const { host, cleanup } = withDom(html, 'dark', { visible: false })
    try {
      const res = await hydrateMermaidBlocks(host, { theme: 'dark', checkVisibility: true })
      assert.equal(res.skipped, true)
      assert.equal(loaderCalls, 0)
    } finally {
      cleanup()
    }
  }

  // Explicit active: false
  {
    const { host, cleanup } = withDom(html, 'dark', { visible: true })
    try {
      const res = await hydrateMermaidBlocks(host, { theme: 'dark', active: false })
      assert.equal(res.skipped, true)
      assert.equal(loaderCalls, 0)
    } finally {
      cleanup()
    }
  }
  clearMermaidRuntimeForTest()
})

test('Mermaid: syntax error falls back to source view with concise banner and never throws', async () => {
  clearMermaidRuntimeForTest()
  setMermaidLoaderForTest(async () => ({
    initialize() {},
    async render() {
      throw new Error('Parse error on line 2: unexpected token')
    },
  }))

  const html = renderContent('```mermaid\nflowchart TD\n  A --> --> B\n```')
  const { host, cleanup } = withDom(html, 'dark')
  try {
    const res = await hydrateMermaidBlocks(host, { theme: 'dark' })
    assert.equal(res.errors, 1)
    assert.equal(res.rendered, 0)
    const block = host.querySelector('.mermaid-block')
    assert.equal(block.getAttribute('data-mermaid-state'), 'error')
    assert.equal(block.getAttribute('data-mermaid-view'), 'source')
    assert.ok(block.classList.contains('is-source-view'))
    assert.ok(block.classList.contains('is-error'))
    const banner = block.querySelector('.mermaid-error-banner')
    assert.equal(banner.hasAttribute('hidden'), false)
    assert.ok(banner.textContent.includes('Parse error on line 2'))
    assert.equal(block.querySelector('pre.mermaid-source code').textContent, 'flowchart TD\n  A --> --> B')
  } finally {
    cleanup()
  }
  clearMermaidRuntimeForTest()
})

test('Mermaid: >48KB fuse bypasses loader and falls back to source immediately', async () => {
  clearMermaidRuntimeForTest()
  let loaderCalls = 0
  setMermaidLoaderForTest(async () => {
    loaderCalls += 1
    return { initialize() {}, async render() { return { svg: '<svg></svg>' } } }
  })

  const huge = 'graph TD\n' + '  A --> B\n'.repeat(Math.ceil(MERMAID_MAX_SOURCE_CHARS / 8))
  const html = renderContent(`\`\`\`mermaid\n${huge}\n\`\`\``)
  assert.ok(!html.includes('data-mermaid-ready="1"'))
  assert.ok(html.includes('48KB'))
  const { host, cleanup } = withDom(html, 'dark')
  try {
    const res = await hydrateMermaidBlocks(host, { theme: 'dark' })
    assert.equal(res.rendered, 0)
    assert.equal(loaderCalls, 0)
  } finally {
    cleanup()
  }
  clearMermaidRuntimeForTest()
})

test('Mermaid: sanitizeMermaidSvg strips XSS vectors (script, event handlers, javascript: href, style @import)', () => {
  const dirtySvg = [
    '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)">',
    '<script>alert(3)</script>',
    '<iframe src="https://evil.test"></iframe>',
    '<foreignObject><script>alert(4)</script><div onclick="alert(5)">ok</div></foreignObject>',
    '<a href="javascript:alert(6)"><text>click</text></a>',
    '<rect width="10" height="10" onmouseover="alert(7)" />',
    '</svg>',
  ].join('')

  const clean = sanitizeMermaidSvg(dirtySvg)
  assert.ok(!/<script/i.test(clean), 'script tags removed')
  assert.ok(!/<iframe/i.test(clean), 'iframe tags removed')
  assert.ok(!/onload|onclick|onmouseover/i.test(clean), 'event handlers removed')
  assert.ok(!/javascript:/i.test(clean), 'javascript: URI removed')
  assert.ok(clean.includes('<rect'), 'safe SVG elements preserved')
})

test('Mermaid: card interactions support diagram/source toggle, copy source, and zoom lightbox', async () => {
  clearMermaidRuntimeForTest()
  setMermaidLoaderForTest(async () => ({
    initialize() {},
    async render() { return { svg: '<svg viewBox="0 0 100 40"><rect width="100" height="40"/></svg>' } },
  }))

  const src = 'pie title Pets\n  "Dogs" : 60\n  "Cats" : 40'
  const html = renderContent(`\`\`\`mermaid\n${src}\n\`\`\``)
  const { host, doc, cleanup } = withDom(html, 'light')
  try {
    await hydrateMermaidBlocks(host, { theme: 'light' })
    const block = host.querySelector('.mermaid-block')
    const toggleBtn = block.querySelector('[data-mermaid-toggle]')
    const zoomBtn = block.querySelector('[data-mermaid-zoom]')
    const copyBtn = block.querySelector('[data-code-copy]')

    // Toggle to source
    const t1 = await handleCodeBlockActionClick({ target: toggleBtn, preventDefault() {} })
    assert.deepEqual(t1, { action: 'mermaid-toggle', view: 'source' })
    assert.ok(block.classList.contains('is-source-view'))
    assert.equal(toggleBtn.querySelector('.mermaid-toggle-label').textContent, '图')

    // Toggle back to diagram
    const t2 = await handleCodeBlockActionClick({ target: toggleBtn, preventDefault() {} })
    assert.deepEqual(t2, { action: 'mermaid-toggle', view: 'diagram' })
    assert.ok(!block.classList.contains('is-source-view'))
    assert.equal(toggleBtn.querySelector('.mermaid-toggle-label').textContent, '源码')

    // Copy raw mermaid source
    let copied = ''
    const c = await handleCodeBlockActionClick(
      { target: copyBtn, preventDefault() {} },
      { writeClipboard: async (txt) => { copied = txt; return true } },
    )
    assert.equal(c.action, 'copy')
    assert.equal(c.ok, true)
    assert.equal(copied, src)

    // Zoom opens lightbox matching theme
    const z = await handleCodeBlockActionClick({ target: zoomBtn, preventDefault() {} })
    assert.deepEqual(z, { action: 'mermaid-zoom', ok: true })
    const lightbox = doc.querySelector('.mc-mermaid-lightbox')
    assert.ok(lightbox, 'lightbox mounted on document.body')
    assert.ok(lightbox.classList.contains('cc-theme-light'))
    assert.ok(lightbox.querySelector('svg'))

    // Escape closes lightbox
    doc.dispatchKeydown('Escape')
    assert.equal(doc.querySelector('.mc-mermaid-lightbox'), null)
  } finally {
    cleanup()
  }
  clearMermaidRuntimeForTest()
})

test('KaTeX: lazy loads only for math, supports inline/block/cache, and avoids currency/code false positives', async () => {
  clearMathRuntimeForTest()
  let katexLoads = 0
  let katexRenders = 0
  setKatexLoaderForTest(async () => {
    katexLoads += 1
    return {
      renderToString(formula, opts) {
        katexRenders += 1
        assert.equal(opts.trust, false)
        return `<span class="katex" data-display="${opts.displayMode ? '1' : '0'}">${formula}</span>`
      },
    }
  })

  // 1. Currency, env vars, and inline code must NOT be parsed as math
  const nonMathMd = 'Cost is $10 today, or between $100 and $200. Env $HOME and `$x^2$` stay code.'
  const nonMathHtml = renderContent(nonMathMd)
  assert.ok(!nonMathHtml.includes('data-math-tex'), 'currency/env/inline-code should not produce math placeholders')
  {
    const { host, cleanup } = withDom(nonMathHtml)
    try {
      const r = await hydrateMathBlocks(host)
      assert.equal(r.rendered, 0)
      assert.equal(katexLoads, 0)
    } finally {
      cleanup()
    }
  }

  // 2. Unclosed streaming block $$ must NOT produce math placeholder
  const unclosedMath = '推导：\n\n$$\nE = mc^2'
  const unclosedHtml = renderContent(unclosedMath, 'test:math-stream', { streaming: true })
  assert.ok(!unclosedHtml.includes('data-math-tex'), 'unclosed block $$ stays plain text')

  // 3. Closed block $$...$$ and inline $...$ / \(...\) render lazily and cache
  const mathMd = [
    '质能方程 $E = mc^2$ 与 \\(\\alpha + \\beta\\)。',
    '',
    '$$',
    '\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}',
    '$$',
  ].join('\n')
  const mathHtml = renderContent(mathMd)
  assert.ok(mathHtml.includes('class="md-math-inline"'))
  assert.ok(mathHtml.includes('class="md-math-block"'))

  {
    const { host, cleanup } = withDom(mathHtml)
    try {
      const r1 = await hydrateMathBlocks(host)
      assert.equal(r1.rendered, 3)
      assert.equal(katexRenders, 3)
      assert.equal(host.querySelectorAll('.katex').length, 3)
      assert.equal(getMathCacheStatsForTest().cacheSize, 3)
    } finally {
      cleanup()
    }
  }

  // Remount hits cache -> 0 new katex.renderToString calls
  {
    const { host, cleanup } = withDom(mathHtml)
    try {
      const r2 = await hydrateMathBlocks(host)
      assert.equal(r2.rendered, 0)
      assert.equal(r2.cached, 3)
      assert.equal(katexRenders, 3)
    } finally {
      cleanup()
    }
  }

  clearMathRuntimeForTest()
})
