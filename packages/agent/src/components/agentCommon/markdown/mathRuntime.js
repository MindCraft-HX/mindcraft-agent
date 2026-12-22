/**
 * KaTeX 数学公式懒加载渲染引擎（动态 import('katex')，绝不进首屏主包）。
 *
 * 缓存契约（遵循 AGENTS.md 缓存规范）：
 * - Owner: packages/agent/src/components/agentCommon/markdown/mathRuntime.js
 * - Key: `${display ? 'D' : 'I'}:${tex}`
 * - Source of truth: katex.renderToString(..., { throwOnError: false, trust: false })
 * - Invalidation: LRU 上限 500 条；纯函数结果无需过期
 * - Visibility: 仅在容器存在 [data-math-tex] 且可见时加载 KaTeX，后台非活跃会话不加载不渲染
 */

import { MATH_MAX_FORMULA_CHARS } from './mathParser.js'
import { isContainerVisible } from './mermaidRuntime.js'

export const KATEX_HTML_CACHE_MAX = 500

const mathHtmlCache = new Map()
let katexModulePromise = null
let customLoaderForTest = null

async function loadKatexModule(overrideLoader = null) {
  if (typeof overrideLoader === 'function') {
    const mod = await overrideLoader()
    return mod?.default || mod
  }
  if (typeof customLoaderForTest === 'function') {
    const mod = await customLoaderForTest()
    return mod?.default || mod
  }
  if (!katexModulePromise) {
    katexModulePromise = Promise.all([
      import('katex'),
      import('katex/dist/katex.min.css').catch(() => null),
    ]).then(([mod]) => mod?.default || mod).catch((err) => {
      katexModulePromise = null
      throw err
    })
  }
  return katexModulePromise
}

function getCacheKey(tex, displayMode) {
  return `${displayMode ? 'D' : 'I'}:${tex}`
}

function getCachedMathHtml(key) {
  if (!mathHtmlCache.has(key)) return null
  const val = mathHtmlCache.get(key)
  mathHtmlCache.delete(key)
  mathHtmlCache.set(key, val)
  return val
}

function setCachedMathHtml(key, html) {
  if (mathHtmlCache.has(key)) mathHtmlCache.delete(key)
  else if (mathHtmlCache.size >= KATEX_HTML_CACHE_MAX) {
    mathHtmlCache.delete(mathHtmlCache.keys().next().value)
  }
  mathHtmlCache.set(key, html)
}

export async function renderMathHtml(tex, { displayMode = false, loader = null } = {}) {
  const formula = String(tex || '').trim()
  if (!formula || formula.length > MATH_MAX_FORMULA_CHARS) return null
  const key = getCacheKey(formula, displayMode)
  const cached = getCachedMathHtml(key)
  if (cached) return { html: cached, fromCache: true }

  const katex = await loadKatexModule(loader)
  const html = katex.renderToString(formula, {
    displayMode: Boolean(displayMode),
    throwOnError: false,
    strict: 'ignore',
    trust: false,
    maxExpand: 1000,
  })
  setCachedMathHtml(key, html)
  return { html, fromCache: false }
}

const observedMathContainers = new WeakMap()

function observeMathUntilVisible(container, callback) {
  if (typeof IntersectionObserver !== 'function' || !container) return
  if (observedMathContainers.has(container)) return
  const observer = new IntersectionObserver((entries) => {
    if (entries.some((entry) => entry.isIntersecting)) {
      observer.disconnect()
      observedMathContainers.delete(container)
      callback()
    }
  }, { rootMargin: '120px' })
  observer.observe(container)
  observedMathContainers.set(container, observer)
}

export function disconnectMathObserver(container) {
  const observer = observedMathContainers.get(container)
  if (observer) {
    observer.disconnect()
    observedMathContainers.delete(container)
  }
}

export async function hydrateMathBlocks(container, { active = true, loader = null, checkVisibility = true } = {}) {
  if (!container || !active) return { rendered: 0, cached: 0, errors: 0, skipped: true }
  const nodes = [...(container.querySelectorAll?.('[data-math-tex]:not([data-math-rendered="1"])') || [])]
  if (!nodes.length) return { rendered: 0, cached: 0, errors: 0, skipped: false }

  if (checkVisibility && !isContainerVisible(container)) {
    observeMathUntilVisible(container, () => {
      void hydrateMathBlocks(container, { active: true, loader, checkVisibility: true })
    })
    return { rendered: 0, cached: 0, errors: 0, skipped: true }
  }

  let rendered = 0
  let cached = 0
  let errors = 0

  for (const node of nodes) {
    if (node.isConnected === false) continue
    const tex = node.getAttribute?.('data-math-tex') || ''
    const displayMode = node.getAttribute?.('data-math-display') === '1'
    if (!tex) continue
    const cacheKey = getCacheKey(tex, displayMode)
    const syncCached = getCachedMathHtml(cacheKey)
    if (syncCached) {
      node.innerHTML = syncCached
      node.setAttribute?.('data-math-rendered', '1')
      cached += 1
      continue
    }
    try {
      const res = await renderMathHtml(tex, { displayMode, loader })
      if (node.isConnected === false || !res?.html) continue
      node.innerHTML = res.html
      node.setAttribute?.('data-math-rendered', '1')
      if (res.fromCache) cached += 1
      else rendered += 1
    } catch (_) {
      errors += 1
    }
  }

  return { rendered, cached, errors, skipped: false }
}

export function setKatexLoaderForTest(loader) {
  customLoaderForTest = typeof loader === 'function' ? loader : null
}

export function clearMathRuntimeForTest() {
  mathHtmlCache.clear()
  katexModulePromise = null
  customLoaderForTest = null
}

export function getMathCacheStatsForTest() {
  return { cacheSize: mathHtmlCache.size }
}
