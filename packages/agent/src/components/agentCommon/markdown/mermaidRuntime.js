/**
 * Mermaid 懒加载主题渲染引擎（动态 import('mermaid')，绝不进首屏主包）。
 *
 * 缓存契约（遵循 AGENTS.md 缓存规范）：
 * - Owner: packages/agent/src/components/agentCommon/markdown/mermaidRuntime.js
 * - Key: `${theme}:${contentHash}`（theme ∈ dark|blue|brown|light；contentHash = hashMermaidSource(src)）
 * - Source of truth: mermaid.render() 在 securityLevel='strict' 下的消毒 SVG 输出
 * - Invalidation: LRU 上限 120 条；主题切换自然命中/填充新 theme 键，不破坏其他主题缓存
 * - Size / Dedup: 48KB 熔断上限（MERMAID_MAX_SOURCE_CHARS）；同 key 并发去重（pendingRenders）
 * - Visibility: 后台非活跃会话 / 隐藏容器不触发加载与渲染，通过 IntersectionObserver 在可见后补渲
 */

import {
  MERMAID_MAX_SOURCE_CHARS,
  hashMermaidSource,
  normalizeMermaidSource,
} from './mermaidBlock.js'

export const MERMAID_SVG_CACHE_MAX = 120

const VALID_THEMES = new Set(['dark', 'light', 'blue', 'brown'])

const THEME_PALETTES = {
  dark: {
    darkMode: true,
    background: '#161616',
    primaryColor: '#252b36',
    primaryTextColor: '#e4e8f0',
    primaryBorderColor: '#4a5568',
    secondaryColor: '#1f2937',
    secondaryTextColor: '#d4d4d4',
    secondaryBorderColor: '#3f4b5c',
    tertiaryColor: '#232323',
    tertiaryTextColor: '#cccccc',
    tertiaryBorderColor: '#444444',
    lineColor: '#8b9ab0',
    textColor: '#e0e0e0',
    mainBkg: '#252b36',
    nodeBorder: '#4a5568',
    clusterBkg: '#1d222b',
    clusterBorder: '#3f4b5c',
    edgeLabelBackground: '#1a1d24',
    actorBkg: '#252b36',
    actorBorder: '#5b6b82',
    actorTextColor: '#e4e8f0',
    noteBkgColor: '#2d2a1f',
    noteTextColor: '#f3e7c3',
    noteBorderColor: '#6b5e36',
    cScale0: '#2d4a7c',
    cScale1: '#2d6a4f',
    cScale2: '#6b4c35',
    cScale3: '#5a3d7a',
  },
  light: {
    darkMode: false,
    background: '#faf9f7',
    primaryColor: '#eef2f9',
    primaryTextColor: '#1a202c',
    primaryBorderColor: '#94a3b8',
    secondaryColor: '#f3f1ec',
    secondaryTextColor: '#222222',
    secondaryBorderColor: '#cbd5e1',
    tertiaryColor: '#f8f7f4',
    tertiaryTextColor: '#333333',
    tertiaryBorderColor: '#cbd5e1',
    lineColor: '#475569',
    textColor: '#1a202c',
    mainBkg: '#eef2f9',
    nodeBorder: '#94a3b8',
    clusterBkg: '#f4f3ef',
    clusterBorder: '#cbd5e1',
    edgeLabelBackground: '#ffffff',
    actorBkg: '#eef2f9',
    actorBorder: '#64748b',
    actorTextColor: '#1a202c',
    noteBkgColor: '#fef9e7',
    noteTextColor: '#422006',
    noteBorderColor: '#d97706',
    cScale0: '#dbeafe',
    cScale1: '#dcfce7',
    cScale2: '#fef3c7',
    cScale3: '#f3e8ff',
  },
  blue: {
    darkMode: true,
    background: '#0c1826',
    primaryColor: '#163150',
    primaryTextColor: '#e2ecf5',
    primaryBorderColor: '#3b6ea5',
    secondaryColor: '#112640',
    secondaryTextColor: '#c0d4e8',
    secondaryBorderColor: '#2d5580',
    tertiaryColor: '#132a47',
    tertiaryTextColor: '#a0bcd5',
    tertiaryBorderColor: '#2a4c72',
    lineColor: '#74a8d8',
    textColor: '#e2ecf5',
    mainBkg: '#163150',
    nodeBorder: '#3b6ea5',
    clusterBkg: '#0f2238',
    clusterBorder: '#2d5580',
    edgeLabelBackground: '#0c1826',
    actorBkg: '#163150',
    actorBorder: '#4c82bb',
    actorTextColor: '#e2ecf5',
    noteBkgColor: '#1e3550',
    noteTextColor: '#dceeff',
    noteBorderColor: '#4b7eb3',
    cScale0: '#1e4976',
    cScale1: '#1b5e5a',
    cScale2: '#4e5283',
    cScale3: '#2e5d8f',
  },
  brown: {
    darkMode: false,
    background: '#f0eae0',
    primaryColor: '#e6dac8',
    primaryTextColor: '#2c1e12',
    primaryBorderColor: '#9c7c5c',
    secondaryColor: '#ebe2d3',
    secondaryTextColor: '#3b2a1c',
    secondaryBorderColor: '#b59879',
    tertiaryColor: '#f4efe6',
    tertiaryTextColor: '#483525',
    tertiaryBorderColor: '#c2a88c',
    lineColor: '#695240',
    textColor: '#2c1e12',
    mainBkg: '#e6dac8',
    nodeBorder: '#9c7c5c',
    clusterBkg: '#eae3d6',
    clusterBorder: '#b59879',
    edgeLabelBackground: '#f4efe6',
    actorBkg: '#e6dac8',
    actorBorder: '#8c6b4a',
    actorTextColor: '#2c1e12',
    noteBkgColor: '#f7ebd2',
    noteTextColor: '#3b2a1c',
    noteBorderColor: '#b38b59',
    cScale0: '#e2d0b9',
    cScale1: '#d5dec7',
    cScale2: '#ebd5be',
    cScale3: '#dfd3dc',
  },
}

export function normalizeThemeName(theme) {
  const name = String(theme || '').trim().toLowerCase()
  return VALID_THEMES.has(name) ? name : 'dark'
}

export function getMermaidThemeConfig(theme = 'dark') {
  const resolved = normalizeThemeName(theme)
  const vars = THEME_PALETTES[resolved]
  return {
    startOnLoad: false,
    securityLevel: 'strict',
    suppressErrorRendering: true,
    theme: 'base',
    fontFamily: "var(--mc-font-family, 'Inter', 'Segoe UI', system-ui, sans-serif)",
    flowchart: { htmlLabels: true, curve: 'basis' },
    themeVariables: {
      fontSize: '13px',
      ...vars,
    },
  }
}

export function detectActiveTheme(el = null) {
  const fromNode = el?.closest?.('.cc-theme-dark, .cc-theme-blue, .cc-theme-brown, .cc-theme-light')
  const candidate = fromNode
    || (typeof document !== 'undefined'
      ? document.querySelector?.('.cc-theme-dark, .cc-theme-blue, .cc-theme-brown, .cc-theme-light')
      : null)
  const cls = String(candidate?.className || '')
  const m = cls.match(/cc-theme-(dark|blue|brown|light)/)
  return m ? m[1] : 'dark'
}

export function isContainerVisible(el) {
  if (!el) return false
  if (el.isConnected === false) return false
  if (typeof document !== 'undefined' && document.hidden === true) return false
  if (typeof el.getClientRects === 'function') {
    const rects = el.getClientRects()
    if (rects && rects.length === 0) return false
  }
  return true
}

const FORBIDDEN_SVG_TAGS = new Set([
  'script', 'iframe', 'object', 'embed', 'link', 'meta', 'base',
  'form', 'input', 'button', 'textarea', 'select', 'audio', 'video', 'applet',
])

function isUnsafeUri(value) {
  const normalized = String(value || '').replace(/[\u0000-\u0020]+/g, '').toLowerCase()
  return (
    normalized.startsWith('javascript:')
    || normalized.startsWith('vbscript:')
    || normalized.startsWith('data:text/html')
    || normalized.startsWith('data:image/svg')
  )
}

function sanitizeStyleText(cssText) {
  return String(cssText || '')
    .replace(/@import\b[^;]*;?/gi, '')
    .replace(/expression\s*\([^)]*\)/gi, '')
    .replace(/javascript\s*:/gi, '')
    .replace(/vbscript\s*:/gi, '')
}

/**
 * 对 Mermaid 输出 SVG 做二次纵深消毒（防 XSS）：
 * - 移除危险标签（script / iframe / object / embed 等）
 * - 移除所有 on* 事件属性与 javascript:/vbscript:/data:text/html 链接
 * - 清理 <style> 中的 @import / expression() / javascript:
 */
export function sanitizeMermaidSvg(svgHtml) {
  const raw = String(svgHtml || '').trim()
  if (!raw) return ''

  if (typeof DOMParser === 'function') {
    try {
      const parser = new DOMParser()
      const doc = parser.parseFromString(raw, 'image/svg+xml')
      const root = doc?.documentElement
      const parseError = doc?.querySelector?.('parsererror')
      if (root && root.tagName.toLowerCase() === 'svg' && !parseError) {
        const walk = (node) => {
          const children = [...(node.children || [])]
          for (const child of children) {
            const tag = String(child.tagName || '').toLowerCase()
            if (FORBIDDEN_SVG_TAGS.has(tag)) {
              child.remove()
              continue
            }
            if (tag === 'style') {
              child.textContent = sanitizeStyleText(child.textContent)
            }
            const attrs = [...(child.attributes || [])]
            for (const attr of attrs) {
              const name = String(attr.name || '').toLowerCase()
              const val = String(attr.value || '')
              if (name.startsWith('on')) {
                child.removeAttribute(attr.name)
                continue
              }
              if ((name === 'href' || name === 'xlink:href' || name === 'src' || name === 'action' || name === 'formaction')) {
                if (isUnsafeUri(val) || (tag === 'use' && /^https?:|^\/\//i.test(val.trim()))) {
                  child.removeAttribute(attr.name)
                }
              }
              if (name === 'style' && /expression\s*\(|javascript\s*:|vbscript\s*:|@import/i.test(val)) {
                child.removeAttribute(attr.name)
              }
            }
            walk(child)
          }
        }
        // 清理根节点自身属性
        for (const attr of [...(root.attributes || [])]) {
          if (String(attr.name || '').toLowerCase().startsWith('on')) {
            root.removeAttribute(attr.name)
          }
        }
        walk(root)
        return root.outerHTML || new XMLSerializer().serializeToString(root)
      }
    } catch (_) {
      // 降级到正则消毒
    }
  }

  // 无 DOMParser 环境（纯 Node 测试）的正则纵深消毒
  return raw
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<(iframe|object|embed|link|meta|base|form)\b[\s\S]*?(?:<\/\1>|\/?>)/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s(href|xlink:href|src)\s*=\s*(['"])\s*(?:javascript|vbscript|data:text\/html)[\s\S]*?\2/gi, '')
}

export function formatMermaidError(error) {
  const raw = String(error?.str || error?.message || error || '语法解析失败')
    .replace(/\s+/g, ' ')
    .trim()
  return raw.length > 200 ? `${raw.slice(0, 197)}…` : raw
}

// ── 缓存与懒加载状态 ────────────────────────────────────────────────────

const svgCache = new Map() // key: `${theme}:${hash}` -> sanitized svg string
const pendingRenders = new Map() // key -> Promise<string>
let mermaidModulePromise = null
let customLoaderForTest = null
let renderQueue = Promise.resolve()
let renderSeq = 0
let lastInitializedTheme = ''

async function loadMermaidModule(overrideLoader = null) {
  if (typeof overrideLoader === 'function') {
    const mod = await overrideLoader()
    return mod?.default || mod
  }
  if (typeof customLoaderForTest === 'function') {
    const mod = await customLoaderForTest()
    return mod?.default || mod
  }
  if (!mermaidModulePromise) {
    mermaidModulePromise = import('mermaid')
      .then((mod) => mod?.default || mod)
      .catch((err) => {
        mermaidModulePromise = null
        throw err
      })
  }
  return mermaidModulePromise
}

function getCacheKey(source, theme) {
  return `${normalizeThemeName(theme)}:${hashMermaidSource(source)}`
}

export function getCachedMermaidSvg(source, theme = 'dark') {
  const key = getCacheKey(source, theme)
  if (!svgCache.has(key)) return null
  const val = svgCache.get(key)
  // LRU touch
  svgCache.delete(key)
  svgCache.set(key, val)
  return val
}

function setCachedMermaidSvg(key, svg) {
  if (svgCache.has(key)) svgCache.delete(key)
  else if (svgCache.size >= MERMAID_SVG_CACHE_MAX) {
    svgCache.delete(svgCache.keys().next().value)
  }
  svgCache.set(key, svg)
}

function cleanupStrayMermaidDom(renderId) {
  if (typeof document === 'undefined' || !renderId) return
  try {
    document.getElementById(`d${renderId}`)?.remove?.()
    document.getElementById(renderId)?.remove?.()
  } catch (_) {}
}

export async function renderMermaidSvg(source, { theme = 'dark', loader = null } = {}) {
  const normalized = normalizeMermaidSource(source)
  if (!normalized.trim()) {
    throw new Error('图表内容为空')
  }
  if (normalized.length > MERMAID_MAX_SOURCE_CHARS) {
    throw new Error('Mermaid 源码超过 48KB 渲染上限')
  }

  const resolvedTheme = normalizeThemeName(theme)
  const hash = hashMermaidSource(normalized)
  const cacheKey = `${resolvedTheme}:${hash}`
  const cached = getCachedMermaidSvg(normalized, resolvedTheme)
  if (cached) {
    return { svg: cached, hash, theme: resolvedTheme, fromCache: true }
  }

  if (pendingRenders.has(cacheKey)) {
    const svg = await pendingRenders.get(cacheKey)
    return { svg, hash, theme: resolvedTheme, fromCache: true }
  }

  const task = (async () => {
    const mermaid = await loadMermaidModule(loader)
    // 串行化 initialize + render，避免 Mermaid 模块级全局主题状态并发串味
    const run = async () => {
      renderSeq += 1
      const renderId = `mc-mmd-${renderSeq}`
      if (lastInitializedTheme !== resolvedTheme || typeof loader === 'function' || typeof customLoaderForTest === 'function') {
        mermaid.initialize?.(getMermaidThemeConfig(resolvedTheme))
        lastInitializedTheme = resolvedTheme
      }
      try {
        const result = await mermaid.render(renderId, normalized)
        const rawSvg = typeof result === 'string' ? result : result?.svg
        const cleanSvg = sanitizeMermaidSvg(rawSvg)
        if (!cleanSvg || !/<svg\b/i.test(cleanSvg)) {
          throw new Error('Mermaid 未返回有效 SVG')
        }
        return cleanSvg
      } finally {
        cleanupStrayMermaidDom(renderId)
      }
    }

    const prev = renderQueue
    let release
    renderQueue = new Promise((resolve) => { release = resolve })
    await prev
    try {
      const svg = await run()
      setCachedMermaidSvg(cacheKey, svg)
      return svg
    } finally {
      release()
    }
  })()

  pendingRenders.set(cacheKey, task)
  try {
    const svg = await task
    return { svg, hash, theme: resolvedTheme, fromCache: false }
  } finally {
    if (pendingRenders.get(cacheKey) === task) {
      pendingRenders.delete(cacheKey)
    }
  }
}

function applyMermaidSuccess(block, svg, renderedKey) {
  const body = block.querySelector?.('.mermaid-diagram-body')
  const banner = block.querySelector?.('.mermaid-error-banner')
  if (body) body.innerHTML = svg
  if (banner) {
    banner.textContent = ''
    banner.setAttribute('hidden', '')
  }
  block.classList?.remove?.('is-loading', 'is-error')
  block.setAttribute?.('data-mermaid-state', 'rendered')
  block.setAttribute?.('data-mermaid-rendered-key', renderedKey)
}

function applyMermaidError(block, errorMessage) {
  const banner = block.querySelector?.('.mermaid-error-banner')
  const toggleBtn = block.querySelector?.('[data-mermaid-toggle]')
  const labelEl = toggleBtn?.querySelector?.('.mermaid-toggle-label')
  if (banner) {
    banner.textContent = `Mermaid 语法错误：${errorMessage}`
    banner.removeAttribute('hidden')
  }
  block.classList?.remove?.('is-loading')
  block.classList?.add?.('is-error', 'is-source-view')
  block.setAttribute?.('data-mermaid-state', 'error')
  block.setAttribute?.('data-mermaid-view', 'source')
  if (labelEl) labelEl.textContent = toggleBtn.getAttribute('data-label-diagram') || '图'
}

const observedHiddenContainers = new WeakMap()

function observeUntilVisible(container, callback) {
  if (typeof IntersectionObserver !== 'function' || !container) return
  if (observedHiddenContainers.has(container)) return
  const observer = new IntersectionObserver((entries) => {
    if (entries.some((entry) => entry.isIntersecting)) {
      observer.disconnect()
      observedHiddenContainers.delete(container)
      callback()
    }
  }, { rootMargin: '120px' })
  observer.observe(container)
  observedHiddenContainers.set(container, observer)
}

export function disconnectMermaidObserver(container) {
  const observer = observedHiddenContainers.get(container)
  if (observer) {
    observer.disconnect()
    observedHiddenContainers.delete(container)
  }
}

/**
 * 对容器内所有已闭合的 Mermaid 代码块执行懒渲染（后台/隐藏容器跳过）。
 */
export async function hydrateMermaidBlocks(container, { theme = '', active = true, loader = null, checkVisibility = true } = {}) {
  if (!container || !active) return { rendered: 0, cached: 0, errors: 0, skipped: true }
  const blocks = [...(container.querySelectorAll?.('.mermaid-block[data-mermaid-ready="1"]') || [])]
  if (!blocks.length) return { rendered: 0, cached: 0, errors: 0, skipped: false }

  if (checkVisibility && !isContainerVisible(container)) {
    observeUntilVisible(container, () => {
      void hydrateMermaidBlocks(container, { theme, active: true, loader, checkVisibility: true })
    })
    return { rendered: 0, cached: 0, errors: 0, skipped: true }
  }

  const resolvedTheme = normalizeThemeName(theme || detectActiveTheme(container))
  let rendered = 0
  let cached = 0
  let errors = 0

  for (const block of blocks) {
    if (block.isConnected === false) continue
    const codeEl = block.querySelector?.('pre.mermaid-source code') || block.querySelector?.('pre code')
    const rawSource = codeEl?.textContent ?? ''
    const hash = block.getAttribute?.('data-mermaid-hash') || hashMermaidSource(rawSource)
    const targetKey = `${resolvedTheme}:${hash}`

    if (block.getAttribute?.('data-mermaid-rendered-key') === targetKey && block.getAttribute?.('data-mermaid-state') === 'rendered') {
      cached += 1
      continue
    }

    const syncCached = getCachedMermaidSvg(rawSource, resolvedTheme)
    if (syncCached) {
      applyMermaidSuccess(block, syncCached, targetKey)
      cached += 1
      continue
    }

    try {
      const res = await renderMermaidSvg(rawSource, { theme: resolvedTheme, loader })
      // 防陈旧写入：流式切帧或卸载后不再修改旧 DOM
      if (block.isConnected === false) continue
      const currentHash = block.getAttribute?.('data-mermaid-hash')
      if (currentHash && currentHash !== res.hash) continue
      applyMermaidSuccess(block, res.svg, `${res.theme}:${res.hash}`)
      if (res.fromCache) cached += 1
      else rendered += 1
    } catch (err) {
      if (block.isConnected === false) continue
      applyMermaidError(block, formatMermaidError(err))
      errors += 1
    }
  }

  return { rendered, cached, errors, skipped: false }
}

// ── Mermaid 灯箱放大弹窗（复用 .cc-img-lightbox 视觉与交互规范） ─────────

let diagramLightboxEl = null
let diagramLightboxScale = 1
let diagramLightboxKeyHandler = null

export function closeMermaidLightbox() {
  if (diagramLightboxKeyHandler && typeof document !== 'undefined') {
    document.removeEventListener('keydown', diagramLightboxKeyHandler, true)
    diagramLightboxKeyHandler = null
  }
  if (diagramLightboxEl) {
    diagramLightboxEl.remove()
    diagramLightboxEl = null
  }
  diagramLightboxScale = 1
}

export function openMermaidLightbox(svgHtml) {
  if (typeof document === 'undefined' || !svgHtml) return false
  const cleanSvg = sanitizeMermaidSvg(svgHtml)
  if (!cleanSvg) return false
  closeMermaidLightbox()

  const theme = detectActiveTheme()
  diagramLightboxScale = 1

  const overlay = document.createElement('div')
  overlay.className = `cc-img-lightbox mc-mermaid-lightbox cc-theme-${theme}`
  overlay.setAttribute('role', 'dialog')
  overlay.setAttribute('aria-modal', 'true')
  overlay.setAttribute('aria-label', 'Mermaid 图表预览')

  const wrapper = document.createElement('div')
  wrapper.className = 'mc-mermaid-lightbox-card'
  wrapper.addEventListener('click', (e) => e.stopPropagation())

  const toolbar = document.createElement('div')
  toolbar.className = 'mc-mermaid-lightbox-toolbar'

  const stage = document.createElement('div')
  stage.className = 'mc-mermaid-lightbox-stage'

  const canvas = document.createElement('div')
  canvas.className = 'mc-mermaid-lightbox-canvas'
  canvas.innerHTML = cleanSvg

  const zoomLabel = document.createElement('span')
  zoomLabel.className = 'mc-mermaid-lightbox-zoom-val'
  const applyZoom = (next) => {
    diagramLightboxScale = Math.min(3, Math.max(0.4, Math.round(next * 100) / 100))
    canvas.style.transform = `scale(${diagramLightboxScale})`
    zoomLabel.textContent = `${Math.round(diagramLightboxScale * 100)}%`
  }

  const mkBtn = (text, title, onClick) => {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'mc-mermaid-lightbox-btn'
    btn.title = title
    btn.textContent = text
    btn.addEventListener('click', onClick)
    return btn
  }

  toolbar.appendChild(mkBtn('−', '缩小', () => applyZoom(diagramLightboxScale - 0.2)))
  toolbar.appendChild(zoomLabel)
  toolbar.appendChild(mkBtn('+', '放大', () => applyZoom(diagramLightboxScale + 0.2)))
  toolbar.appendChild(mkBtn('100%', '重置缩放', () => applyZoom(1)))
  const closeBtn = mkBtn('✕', '关闭 (Esc)', () => closeMermaidLightbox())
  closeBtn.classList.add('is-close')
  toolbar.appendChild(closeBtn)

  stage.addEventListener('wheel', (e) => {
    if (!e.ctrlKey && !e.metaKey) return
    e.preventDefault()
    applyZoom(diagramLightboxScale + (e.deltaY < 0 ? 0.15 : -0.15))
  }, { passive: false })

  stage.appendChild(canvas)
  wrapper.appendChild(toolbar)
  wrapper.appendChild(stage)
  overlay.appendChild(wrapper)
  overlay.addEventListener('click', () => closeMermaidLightbox())

  diagramLightboxKeyHandler = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      closeMermaidLightbox()
    } else if (e.key === '+' || e.key === '=') {
      applyZoom(diagramLightboxScale + 0.2)
    } else if (e.key === '-') {
      applyZoom(diagramLightboxScale - 0.2)
    } else if (e.key === '0') {
      applyZoom(1)
    }
  }
  document.addEventListener('keydown', diagramLightboxKeyHandler, true)
  document.body.appendChild(overlay)
  diagramLightboxEl = overlay
  applyZoom(1)
  return true
}

/**
 * Mermaid 卡片点击交互（图/源码切换 + 放大弹窗）。
 */
export function handleMermaidActionClick(event, { openLightbox = openMermaidLightbox } = {}) {
  const toggleBtn = event?.target?.closest?.('[data-mermaid-toggle]')
  if (toggleBtn) {
    event.preventDefault?.()
    const block = toggleBtn.closest?.('.mermaid-block')
    if (!block) return null
    const nextSource = !block.classList?.contains?.('is-source-view')
    block.classList?.toggle?.('is-source-view', nextSource)
    block.setAttribute?.('data-mermaid-view', nextSource ? 'source' : 'diagram')
    const labelEl = toggleBtn.querySelector?.('.mermaid-toggle-label')
    const nextLabel = nextSource
      ? (toggleBtn.getAttribute?.('data-label-diagram') || '图')
      : (toggleBtn.getAttribute?.('data-label-source') || '源码')
    if (labelEl) labelEl.textContent = nextLabel
    else toggleBtn.textContent = nextLabel
    return { action: 'mermaid-toggle', view: nextSource ? 'source' : 'diagram' }
  }

  const zoomBtn = event?.target?.closest?.('[data-mermaid-zoom]')
  const diagramSvg = !zoomBtn ? event?.target?.closest?.('.mermaid-diagram-body svg') : null
  if (zoomBtn || diagramSvg) {
    const block = (zoomBtn || diagramSvg).closest?.('.mermaid-block')
    if (!block || block.getAttribute?.('data-mermaid-state') !== 'rendered') return null
    const svgEl = block.querySelector?.('.mermaid-diagram-body svg')
    const svgHtml = svgEl?.outerHTML || block.querySelector?.('.mermaid-diagram-body')?.innerHTML || ''
    if (!svgHtml) return null
    event.preventDefault?.()
    openLightbox(svgHtml)
    return { action: 'mermaid-zoom', ok: true }
  }

  return null
}

// ── 测试钩子 ────────────────────────────────────────────────────────────

export function setMermaidLoaderForTest(loader) {
  customLoaderForTest = typeof loader === 'function' ? loader : null
  lastInitializedTheme = ''
}

export function clearMermaidRuntimeForTest() {
  svgCache.clear()
  pendingRenders.clear()
  mermaidModulePromise = null
  customLoaderForTest = null
  lastInitializedTheme = ''
  renderQueue = Promise.resolve()
  closeMermaidLightbox()
}

export function getMermaidCacheStatsForTest() {
  return {
    cacheSize: svgCache.size,
    pendingSize: pendingRenders.size,
    keys: [...svgCache.keys()],
  }
}
