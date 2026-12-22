/**
 * Mermaid 代码块 HTML 骨架与内容哈希工具（零重依赖，可被 render.js 同步调用）。
 *
 * 契约：
 * - 流式未闭合（streamingUnclosed=true）绝不触发渲染，仅输出轻量源码占位卡片（data-mermaid-pending="1"）。
 * - 闭合后输出带内容哈希的渲染容器（data-mermaid-ready="1"）与隐藏源码（供复制与错误回退）。
 * - 超过 48KB（与 highlight.js 熔断上限一致）直接回退源码显示，不触发 Mermaid 引擎加载。
 */

export const MERMAID_MAX_SOURCE_CHARS = 48 * 1024

export function isMermaidLang(lang) {
  return String(lang || '').trim().toLowerCase() === 'mermaid'
}

export function normalizeMermaidSource(code) {
  return String(code || '').replace(/\r\n/g, '\n').replace(/\n$/, '')
}

/**
 * 双 32-bit FNV-1a 内容哈希（含长度前缀），同步且无 WebCrypto 依赖。
 */
export function hashMermaidSource(source) {
  const str = normalizeMermaidSource(source)
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b9
  for (let i = 0; i < str.length; i += 1) {
    const ch = str.charCodeAt(i)
    h1 ^= ch
    h1 = Math.imul(h1, 0x01000193)
    h2 ^= (ch + i) & 0xffff
    h2 = Math.imul(h2, 0x85ebca6b)
  }
  return `${str.length}_${(h1 >>> 0).toString(36)}_${(h2 >>> 0).toString(36)}`
}

const ZOOM_ICON_SVG = '<svg class="mermaid-action-icon" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5L14 14"/><path d="M5 7h4M7 5v4"/></svg>'
const VIEW_ICON_SVG = '<svg class="mermaid-action-icon" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 4.5L2 8l3.5 3.5"/><path d="M10.5 4.5L14 8l-3.5 3.5"/></svg>'

export function buildMermaidBlockHtml(rawCode, {
  streamingUnclosed = false,
  escapedSourceHtml = '',
  copyBtnHtml = '',
  escapeAttr = (s) => String(s || ''),
} = {}) {
  const normalized = normalizeMermaidSource(rawCode)

  if (streamingUnclosed) {
    return (
      '<div class="code-block mermaid-block is-streaming" data-mermaid-pending="1" data-mermaid-view="source">'
      + '<div class="code-header">'
      + '<span class="code-lang">mermaid</span>'
      + '<div class="mermaid-actions">'
      + '<span class="mermaid-streaming-badge">生成中…</span>'
      + copyBtnHtml
      + '</div>'
      + '</div>'
      + `<pre class="mermaid-source"><code class="hljs">${escapedSourceHtml}</code></pre>`
      + '</div>'
    )
  }

  const hash = hashMermaidSource(normalized)
  const tooLarge = normalized.length > MERMAID_MAX_SOURCE_CHARS
  if (tooLarge) {
    const notice = 'Mermaid 源码超过 48KB 渲染上限，已回退显示源码'
    return (
      `<div class="code-block mermaid-block is-error is-source-view" data-mermaid-hash="${escapeAttr(hash)}" data-mermaid-state="error" data-mermaid-view="source">`
      + '<div class="code-header">'
      + '<span class="code-lang">mermaid</span>'
      + `<div class="mermaid-actions">${copyBtnHtml}</div>`
      + '</div>'
      + `<div class="mermaid-error-banner" role="alert">${notice}</div>`
      + `<pre class="mermaid-source"><code class="hljs">${escapedSourceHtml}</code></pre>`
      + '</div>'
    )
  }

  const toggleBtnHtml = (
    '<button type="button" class="code-copy-btn mermaid-toggle-btn" data-mermaid-toggle="1"'
    + ' data-label-diagram="图" data-label-source="源码" title="切换图表与源码" aria-label="切换图表与源码">'
    + `${VIEW_ICON_SVG}<span class="mermaid-toggle-label">源码</span></button>`
  )
  const zoomBtnHtml = (
    '<button type="button" class="code-copy-btn mermaid-zoom-btn" data-mermaid-zoom="1"'
    + ' title="放大查看图表" aria-label="放大查看图表">'
    + `${ZOOM_ICON_SVG}<span class="mermaid-zoom-label">放大</span></button>`
  )

  return (
    `<div class="code-block mermaid-block is-loading" data-mermaid-ready="1" data-mermaid-hash="${escapeAttr(hash)}" data-mermaid-state="pending" data-mermaid-view="diagram">`
    + '<div class="code-header">'
    + '<span class="code-lang">mermaid</span>'
    + `<div class="mermaid-actions">${toggleBtnHtml}${zoomBtnHtml}${copyBtnHtml}</div>`
    + '</div>'
    + '<div class="mermaid-error-banner" role="alert" hidden></div>'
    + '<div class="mermaid-diagram-wrap"><div class="mermaid-diagram-body"><span class="mermaid-loading-hint">正在渲染图表…</span></div></div>'
    + `<pre class="mermaid-source"><code class="hljs">${escapedSourceHtml}</code></pre>`
    + '</div>'
  )
}
