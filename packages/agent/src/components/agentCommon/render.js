import hljs from 'highlight.js/lib/common'
import { rcProbeStart, ensureRcProbeWindowApi } from './utils/renderContentProbe.mjs'
import {
  isAbsoluteFilePath,
  isStrongLocalPathCandidate,
  normalizeLocalPathHref,
  splitLocalPathText,
  splitLocalPathLineSuffix,
  trimLocalPathCandidate,
} from './markdown/localPathTokenizer.js'
import { buildMermaidBlockHtml, isMermaidLang } from './markdown/mermaidBlock.js'
import { buildJsonBlockHtml, handleJsonBlockActionClick } from './markdown/jsonBlock.js'
import { buildMathPlaceholderHtml, extractInlineMathTokens } from './markdown/mathParser.js'
import { handleMermaidActionClick } from './markdown/mermaidRuntime.js'
export { markdownItLocalPathPlugin } from './markdown/localPathPlugin.js'

const EXT_LANG_MAP = {
  py: 'python', js: 'javascript', ts: 'typescript', tsx: 'typescript',
  jsx: 'javascript', vue: 'xml', html: 'html', css: 'css', json: 'json',
  sh: 'bash', bash: 'bash', md: 'markdown', yaml: 'yaml', yml: 'yaml',
  rs: 'rust', go: 'go', java: 'java', cpp: 'cpp', c: 'c', cs: 'csharp',
  rb: 'ruby', sql: 'sql', xml: 'xml', svg: 'xml', toml: 'ini', ini: 'ini',
  php: 'php', swift: 'swift', kt: 'kotlin', scala: 'scala',
}

function getPathContext(target) {
  const container = target?.closest?.('[data-path-context-cwd]')
  return {
    cwd: container?.getAttribute?.('data-path-context-cwd') || '',
    workspaceRoot: container?.getAttribute?.('data-path-context-workspace-root') || '',
    source: container?.getAttribute?.('data-path-context-source') || '',
  }
}

function dispatchPathOpenToast(message, type = 'warning') {
  if (typeof window === 'undefined' || !message) return
  window.dispatchEvent(new CustomEvent('mindcraft-toast', {
    detail: { type, message },
  }))
}

function getDocumentOpenErrorMessage(result) {
  if (!result) return '文档打开失败'
  if (result.reason === 'multiple-matches') return '找到多个候选路径，请补全后再试'
  if (result.reason === 'not-found') {
    // 带上查找范围：用户一眼能看出"点的是示例路径，但工作区里没这个目录"，
    // 而不是误以为点击功能坏了（beta.5 实测反馈正是这个误会）。
    const base = String(result.searchBase || '').trim()
    return base
      ? `未找到对应文件或文件夹（已在 ${base} 下查找），请确认路径是否正确`
      : '未找到对应文件或文件夹（当前会话未关联工作区目录），请确认路径是否正确'
  }
  if (result.reason === 'empty-candidate') return '未识别到可打开的路径'
  if (result.reason === 'blocked-network-path') return '出于安全考虑，未打开消息中的网络路径（UNC），请确认来源后手动访问'
  if (result.reason === 'unsupported-platform') return '当前平台暂不支持复制文件'
  if (result.reason === 'copy-file-failed') return '复制文件失败'
  if (result.reason === 'blocked-executable-file') {
    const name = String(result.filePath || '').split(/[\\/]/).pop() || ''
    return name
      ? `出于安全考虑，不会自动打开 ${name}（可执行文件），请确认来源后手动运行`
      : '出于安全考虑，不会自动打开可执行文件，请确认来源后手动运行'
  }
  if (result.openMode === 'system-default' && result.shellResult) return result.shellResult
  return '文档打开失败'
}

async function openPathCandidateFromElement(target, source = '') {
  const rawText = target?.getAttribute?.('data-path-candidate') || ''
  if (!rawText) return
  // 行号引用（app.js:42）：随载荷下发，查看器打开后定位到该行
  const line = Number(target?.getAttribute?.('data-line')) || 0
  const context = getPathContext(target)
  const result = await window.electronAPI?.openDocumentCandidate?.({
    rawText,
    line,
    workspaceRoot: context.workspaceRoot,
    cwd: context.cwd,
    source: source || context.source || 'agent-message',
  })
  if (!result?.ok) {
    dispatchPathOpenToast(getDocumentOpenErrorMessage(result))
  }
}

function isTrustedPrimaryPathOpen(event) {
  return event?.isTrusted === true
    && event.button === 0
    && !event.ctrlKey
    && !event.metaKey
    && !event.shiftKey
    && !event.altKey
}

/**
 * 消息链接 → 浏览器预览 URL（B4/P8）：
 * 只认 `a.md-link` 且 href 为 http(s) 的链接，排除 `data-path-candidate`
 * 文件链接（那些走 openPathCandidateFromElement）。纯函数，stub anchor 可在
 * node 测试。返回归一化前的 href 字符串；不匹配返回 ''。
 */
function getHttpMessageLinkHref(anchor) {
  if (!anchor || typeof anchor.getAttribute !== 'function') return ''
  if (typeof anchor.hasAttribute === 'function' && anchor.hasAttribute('data-path-candidate')) return ''
  const href = String(anchor.getAttribute('href') || '').trim()
  return /^https?:\/\//i.test(href) ? href : ''
}

function openExternalLinkFromElement(target) {
  const href = getHttpMessageLinkHref(target)
  if (!href) return false
  window.electronAPI?.openExternalWindow?.(href)
  return true
}

if (typeof window !== 'undefined' && typeof document !== 'undefined' && !window.__mindcraftPathCandidateBound) {
  window.__mindcraftPathCandidateBound = true
  document.addEventListener('click', (event) => {
    const target = event.target?.closest?.('[data-path-candidate]')
    if (!target) return
    event.preventDefault()
    if (!isTrustedPrimaryPathOpen(event)) return
    void openPathCandidateFromElement(target)
  })
}

if (typeof window !== 'undefined' && typeof document !== 'undefined' && !window.__mindcraftExternalLinkBound) {
  window.__mindcraftExternalLinkBound = true
  document.addEventListener('click', (event) => {
    const target = event.target?.closest?.('a.md-link[href]')
    if (!target || target.hasAttribute('data-path-candidate')) return
    if (!openExternalLinkFromElement(target)) return
    event.preventDefault()
  })
}

// ── 消息链接 hover 菜单（B4/P8：消息内 URL 可"在浏览器中打开"）──
// 菜单注入 document.body 浮层，只对 a.md-link[href] 且 http(s) 的链接出现；
// 点击"在浏览器中打开"派发 mindcraft-open-preview CustomEvent，Main.vue
// 监听后转 open-preview intent（P8 桥）。红线：packages/agent 不 import
// src/workbench，agent → 主 renderer 一律走 window 事件桥（mindcraft-toast
// 同模式）。菜单可见性由 window.__mindcraftPreviewLinkEnabled 门控
// （Main.vue 在 workbenchUiEnabled 时置 true；独立 claude/codex 窗口无
// 浏览器模块，不显示死按钮）。
let previewLinkMenuEl = null
let previewLinkAnchorEl = null
let previewLinkHideTimer = null
const PREVIEW_LINK_HIDE_DELAY_MS = 180

function ensurePreviewLinkMenu() {
  if (previewLinkMenuEl) return previewLinkMenuEl
  const el = document.createElement('div')
  el.className = 'mc-link-menu'
  el.setAttribute('role', 'menu')
  const item = document.createElement('button')
  item.type = 'button'
  item.className = 'mc-link-menu-item'
  item.textContent = '在浏览器中打开'
  item.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    const url = previewLinkAnchorEl ? getHttpMessageLinkHref(previewLinkAnchorEl) : ''
    hidePreviewLinkMenu()
    if (url) {
      window.dispatchEvent(new CustomEvent('mindcraft-open-preview', { detail: { url } }))
    }
  })
  el.appendChild(item)
  // 光标从链接移到菜单上时不触发隐藏
  el.addEventListener('mouseover', () => { clearTimeout(previewLinkHideTimer) })
  document.body.appendChild(el)
  previewLinkMenuEl = el
  return el
}

function positionPreviewLinkMenu(anchor) {
  const el = ensurePreviewLinkMenu()
  const rect = anchor.getBoundingClientRect()
  if (!rect || (rect.width === 0 && rect.height === 0)) {
    hidePreviewLinkMenu()
    return
  }
  el.style.display = 'block'
  // offsetHeight 在 display:block 之后可读（一次性 layout）
  const menuHeight = el.offsetHeight || 30
  const menuWidth = el.offsetWidth || 120
  const top = Math.max(6, Math.min(rect.bottom + 6, window.innerHeight - menuHeight - 6))
  const left = Math.max(6, Math.min(rect.left, window.innerWidth - menuWidth - 6))
  el.style.top = `${Math.round(top)}px`
  el.style.left = `${Math.round(left)}px`
  el.classList.add('is-visible')
}

function showPreviewLinkMenu(anchor) {
  clearTimeout(previewLinkHideTimer)
  previewLinkAnchorEl = anchor
  positionPreviewLinkMenu(anchor)
}

function scheduleHidePreviewLinkMenu() {
  clearTimeout(previewLinkHideTimer)
  previewLinkHideTimer = setTimeout(hidePreviewLinkMenu, PREVIEW_LINK_HIDE_DELAY_MS)
}

function hidePreviewLinkMenu() {
  clearTimeout(previewLinkHideTimer)
  previewLinkAnchorEl = null
  if (previewLinkMenuEl) {
    previewLinkMenuEl.classList.remove('is-visible')
    previewLinkMenuEl.style.display = 'none'
  }
}

if (typeof window !== 'undefined' && typeof document !== 'undefined' && !window.__mindcraftPreviewLinkBound) {
  window.__mindcraftPreviewLinkBound = true
  const isPreviewLinkEnabled = () => window.__mindcraftPreviewLinkEnabled === true
  // mouseover 捕获：命中 http(s) 消息链接 → 显示菜单（靠近链接下方，视口 clamp）
  document.addEventListener('mouseover', (event) => {
    if (!isPreviewLinkEnabled()) return
    const anchor = event.target?.closest?.('a.md-link[href]')
    if (!anchor || !getHttpMessageLinkHref(anchor)) return
    showPreviewLinkMenu(anchor)
  }, true)
  // mouseout 捕获：离开链接 → 延时隐藏（移到菜单上会被菜单 mouseover 取消）
  document.addEventListener('mouseout', (event) => {
    const menu = previewLinkMenuEl
    const to = event.relatedTarget
    if (to && menu && (to === menu || menu.contains(to))) return
    const anchor = event.target?.closest?.('a.md-link[href]')
    if (anchor && getHttpMessageLinkHref(anchor)) scheduleHidePreviewLinkMenu()
  }, true)
  // 任意滚动/滚动容器滚动：菜单是 fixed 定位，链接已位移 → 立即隐藏
  document.addEventListener('scroll', hidePreviewLinkMenu, true)
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') hidePreviewLinkMenu()
  }, true)
  // 点击菜单外任意处隐藏（点击菜单项按钮时 target 在菜单内 → 保留）
  document.addEventListener('mousedown', (event) => {
    if (!previewLinkMenuEl) return
    const target = event.target
    if (target && (target === previewLinkMenuEl || previewLinkMenuEl.contains(target))) return
    hidePreviewLinkMenu()
  }, true)
}

// ── 路径链接右键菜单（复制文件路径 / 复制文件 / 打开所在文件夹）──
// 复用 .mc-link-menu 样式（markdown.css 已主题化）。动作统一走 main 侧
// documentCandidateAction：先按左键打开同一套 resolveCandidatePath 语义把
// candidate 解析为绝对路径（UNC 网络路径在 agent-message 来源下被拦截），
// 再执行具体动作；错误 toast 复用 getDocumentOpenErrorMessage。
const PATH_CONTEXT_MENU_ITEMS = [
  { action: 'copy-path', label: '复制文件路径', successToast: '已复制文件路径' },
  { action: 'copy-file', label: '复制文件', successToast: '已复制文件，可在目标位置粘贴' },
  { action: 'reveal-in-folder', label: '打开文件所在文件夹', successToast: '' },
]

/** contextmenu 事件是否落在路径锚点上（stub event 可在 node 测试）。 */
function shouldHandlePathContextMenu(event) {
  const target = event?.target?.closest?.('[data-path-candidate]')
  return Boolean(target)
}

let pathContextMenuEl = null
let pathContextMenuAnchor = null

function ensurePathContextMenu() {
  if (pathContextMenuEl) return pathContextMenuEl
  const el = document.createElement('div')
  el.className = 'mc-link-menu mc-path-menu'
  el.setAttribute('role', 'menu')
  for (const item of PATH_CONTEXT_MENU_ITEMS) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'mc-link-menu-item'
    button.dataset.pathAction = item.action
    button.textContent = item.label
    button.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      const anchor = pathContextMenuAnchor
      hidePathContextMenu()
      if (anchor) void runPathContextMenuAction(anchor, item)
    })
    el.appendChild(button)
  }
  document.body.appendChild(el)
  pathContextMenuEl = el
  return el
}

function showPathContextMenu(anchor, clientX, clientY) {
  const el = ensurePathContextMenu()
  pathContextMenuAnchor = anchor
  el.style.display = 'block'
  // offsetHeight/offsetWidth 在 display:block 之后可读（一次性 layout）
  const menuHeight = el.offsetHeight || 90
  const menuWidth = el.offsetWidth || 140
  const top = Math.max(6, Math.min(clientY, window.innerHeight - menuHeight - 6))
  const left = Math.max(6, Math.min(clientX, window.innerWidth - menuWidth - 6))
  el.style.top = `${Math.round(top)}px`
  el.style.left = `${Math.round(left)}px`
  el.classList.add('is-visible')
}

function hidePathContextMenu() {
  pathContextMenuAnchor = null
  if (pathContextMenuEl) {
    pathContextMenuEl.classList.remove('is-visible')
    pathContextMenuEl.style.display = 'none'
  }
}

async function runPathContextMenuAction(anchor, item) {
  const rawText = anchor?.getAttribute?.('data-path-candidate') || ''
  if (!rawText) return
  const context = getPathContext(anchor)
  const result = await window.electronAPI?.documentCandidateAction?.({
    rawText,
    workspaceRoot: context.workspaceRoot,
    cwd: context.cwd,
    source: context.source || 'agent-message',
    action: item.action,
  })
  if (!result?.ok) {
    dispatchPathOpenToast(getDocumentOpenErrorMessage(result))
    return
  }
  if (item.successToast) {
    dispatchPathOpenToast(item.successToast, 'success')
  }
}

if (typeof window !== 'undefined' && typeof document !== 'undefined' && !window.__mindcraftPathContextMenuBound) {
  window.__mindcraftPathContextMenuBound = true
  // 捕获阶段：命中路径锚点则接管（preventDefault 同时压制主进程原生编辑菜单）
  document.addEventListener('contextmenu', (event) => {
    const target = event.target?.closest?.('[data-path-candidate]')
    if (!target) {
      hidePathContextMenu()
      return
    }
    event.preventDefault()
    event.stopPropagation()
    showPathContextMenu(target, event.clientX || 0, event.clientY || 0)
  }, true)
  // 菜单外按下、Escape、滚动、失焦均关闭（菜单项 click 时 target 在菜单内 → 保留）
  document.addEventListener('mousedown', (event) => {
    if (!pathContextMenuEl) return
    const target = event.target
    if (target && (target === pathContextMenuEl || pathContextMenuEl.contains(target))) return
    hidePathContextMenu()
  }, true)
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') hidePathContextMenu()
  }, true)
  document.addEventListener('scroll', hidePathContextMenu, true)
  window.addEventListener('blur', hidePathContextMenu)
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function escapeHtmlPreserveEntities(str) {
  return String(str)
    .replace(/&(?![a-zA-Z0-9#]+;)/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function escapeAttr(str) {
  return escapeHtml(str).replace(/"/g, '&quot;')
}

function createPathCandidateAnchor(label, candidate, line = 0) {
  const escapedCandidate = escapeAttr(candidate)
  // 行号引用（app.js:42）：点击打开后查看器定位到该行。纯数字，无注入面。
  const lineAttr = line > 0 ? ` data-line="${line}"` : ''
  return `<a class="md-link md-file-link" href="#" title="打开 ${escapedCandidate}" data-path-candidate="${escapedCandidate}"${lineAttr}>${label}</a>`
}

function createInlineCodePathCandidateAnchor(code, candidate = '', line = 0) {
  const escapedCode = escapeHtmlPreserveEntities(code)
  const escapedCandidate = escapeAttr(candidate || code)
  const lineAttr = line > 0 ? ` data-line="${line}"` : ''
  return `<a class="md-link md-file-link inline-code" href="#" title="打开 ${escapedCandidate}" data-path-candidate="${escapedCandidate}"${lineAttr}>${escapedCode}</a>`
}

function linkifyStrongLocalPaths(input = '') {
  return splitLocalPathText(input).map((segment) => {
    if (segment.type !== 'path') return segment.content
    return createPathCandidateAnchor(escapeHtmlPreserveEntities(segment.content), segment.candidate, segment.line)
  }).join('')
}

function linkifyHtmlTextNodes(html = '') {
  const source = String(html || '')
  const out = []
  const rawTextStack = []
  const skipTextStack = []
  const tagRe = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\/?([A-Za-z][\w:-]*)(?:\s[^<>]*)?>/g
  const rawTextTags = new Set(['script', 'style'])
  const skipTextTags = new Set(['a', 'code', 'pre', 'textarea', 'kbd', 'samp'])
  let lastIndex = 0

  for (const match of source.matchAll(tagRe)) {
    const text = source.slice(lastIndex, match.index)
    out.push(rawTextStack.length || skipTextStack.length ? text : linkifyStrongLocalPaths(text))

    const tag = match[0]
    out.push(tag)
    const tagName = String(match[1] || '').toLowerCase()
    if (tagName) {
      const isClosing = /^<\//.test(tag)
      const isSelfClosing = /\/>$/.test(tag)
      if (rawTextTags.has(tagName)) {
        if (isClosing) {
          const idx = rawTextStack.lastIndexOf(tagName)
          if (idx >= 0) rawTextStack.splice(idx, 1)
        } else if (!isSelfClosing) {
          rawTextStack.push(tagName)
        }
      } else if (skipTextTags.has(tagName)) {
        if (isClosing) {
          const idx = skipTextStack.lastIndexOf(tagName)
          if (idx >= 0) skipTextStack.splice(idx, 1)
        } else if (!isSelfClosing) {
          skipTextStack.push(tagName)
        }
      }
    }
    lastIndex = match.index + tag.length
  }

  const tail = source.slice(lastIndex)
  out.push(rawTextStack.length || skipTextStack.length ? tail : linkifyStrongLocalPaths(tail))
  return out.join('')
}

function quickHighlight(code) {
  if (code.length < 30) return escapeHtml(code)
  let result = escapeHtml(code)
  const tokens = []
  const stash = (regex, wrap) => {
    result = result.replace(regex, (m) => {
      tokens.push(wrap(m))
      return `\x00HLJS_${tokens.length - 1}\x00`
    })
  }
  stash(/(["'`])(?:(?!\1|\\).|\\.)*?\1/g, (m) => `<span class="hljs-string">${m}</span>`)
  stash(/(\/\/.*$)/gm, (m) => `<span class="hljs-comment">${m}</span>`)
  stash(/(\/\*[\s\S]*?\*\/)/g, (m) => `<span class="hljs-comment">${m}</span>`)
  result = result.replace(
    /\b(const|let|var|function|async|await|return|if|else|for|while|class|import|export|from|new|this|try|catch|throw|switch|case|break|default|typeof|instanceof|extends|implements|interface|type|enum|void|null|undefined|true|false)\b/g,
    '<span class="hljs-keyword">$1</span>'
  )
  result = result.replace(/\b(\d+\.?\d*)\b/g, '<span class="hljs-number">$1</span>')
  result = result.replace(/\b([a-zA-Z_$][\w$]*)(\s*)\(/g, '<span class="hljs-title">$1</span>$2(')
  result = result.replace(/\x00HLJS_(\d+)\x00/g, (_, idx) => tokens[Number(idx)] || '')
  return result
}

function highlightCode(code, lang) {
  const trimmed = code.replace(/\n$/, '')
  try {
    if (lang && hljs.getLanguage(lang)) {
      return cachedHighlight(trimmed, lang)
    }
  } catch (_) {}
  return quickHighlight(trimmed)
}

function highlightDiffCode(code) {
  const lines = code.split('\n')
  // Detect target language from file path headers
  let detectedLang = null
  for (const line of lines) {
    const m = line.match(/^(\+\+\+|---)\s+[ab]\/(.+)$/)
    if (m) {
      const ext = (m[2] || '').split('.').pop().toLowerCase()
      if (EXT_LANG_MAP[ext]) { detectedLang = EXT_LANG_MAP[ext]; break }
    }
  }

  const out = []
  for (const line of lines) {
    if (line === '') { out.push(''); continue }
    const prefix = line[0]
    const content = line.slice(1)

    // Meta lines: @@ hunk headers
    if (/^@@\s/.test(line)) {
      out.push(`<span class="hljs-meta">${escapeHtml(line)}</span>`)
      continue
    }
    // Header lines: diff, index, ---, +++
    if (/^(diff\s|index\s|---\s|\+\+\+\s)/.test(line)) {
      out.push(`<span class="hljs-comment">${escapeHtml(line)}</span>`)
      continue
    }

    // Content lines with + / - / space prefix
    if (prefix === '+' || prefix === '-' || prefix === ' ') {
      let highlighted
      if (detectedLang && hljs.getLanguage(detectedLang)) {
        try {
          highlighted = hljs.highlight(content, { language: detectedLang }).value
        } catch (_) { highlighted = escapeHtml(content) }
      } else {
        highlighted = escapeHtml(content)
      }
      const cls = prefix === '+' ? 'addition' : prefix === '-' ? 'deletion' : ''
      const escapedPrefix = prefix === ' ' ? ' ' : escapeHtml(prefix)
      if (cls) {
        out.push(`<span class="hljs-${cls}">${escapedPrefix}${highlighted}</span>`)
      } else {
        out.push(`${escapedPrefix}${highlighted}`)
      }
    } else {
      out.push(escapeHtml(line))
    }
  }
  return out.join('\n')
}

function highlightCodePreservePathCandidates(code, lang) {
  const placeholders = []
  const protectedCode = splitLocalPathText(code).map((segment) => {
    if (segment.type !== 'path') return segment.content
    const token = `\x00MCPATH${placeholders.length}\x00`
    placeholders.push({ token, candidate: segment.candidate, label: segment.content, line: segment.line })
    return token
  }).join('')

  let highlighted = highlightCode(protectedCode, lang)
  for (const item of placeholders) {
    const tokenHtml = escapeHtml(item.token)
    const anchor = createPathCandidateAnchor(escapeHtmlPreserveEntities(item.label), item.candidate, item.line)
    highlighted = highlighted.split(tokenHtml).join(anchor)
  }
  return highlighted
}

function renderInline(text) {
  if (!text) return ''
  const raw = String(text)
  const hasPotentialMath = raw.includes('$') || raw.includes('\\(') || raw.includes('\\[')
  const inlineCodeTokens = []
  let mathTokens = []
  let s

  if (hasPotentialMath) {
    // 含潜在数学公式时：先保护行内代码（避免代码内 `$` 被误识），再在原文上提取公式
    // （避免 HTML 转义与 markdown 反斜杠去转义破坏 `\(...\)` / `a < b` / `a_i`）
    s = raw.replace(/(?<!\\)`([^`\n]+)`/g, (_, code) => {
      const token = `\x00MCINLINECODE${inlineCodeTokens.length}\x00`
      const escapedCode = escapeHtmlPreserveEntities(code)
      const trimmedCode = trimLocalPathCandidate(code)
      const { path: codeStrippedPath, line: codeLine } = splitLocalPathLineSuffix(trimmedCode)
      inlineCodeTokens.push(
        isStrongLocalPathCandidate(codeStrippedPath)
          ? createInlineCodePathCandidateAnchor(code, codeStrippedPath, codeLine)
          : `<code class="inline-code">${escapedCode}</code>`
      )
      return token
    })
    const extracted = extractInlineMathTokens(s, { escapeHtml, escapeAttr })
    s = escapeHtmlPreserveEntities(extracted.text)
    mathTokens = extracted.tokens
    s = s.replace(/\\([*_~`#\[\]()!\\])/g, (_, ch) => ch)
  } else {
    s = escapeHtmlPreserveEntities(raw)
    s = s.replace(/\\([*_~`#\[\]()!\\])/g, (_, ch) => ch)
    s = s.replace(/`([^`\n]+)`/g, (_, code) => {
      const token = `\x00MCINLINECODE${inlineCodeTokens.length}\x00`
      // 行内代码路径同样剥离去号后缀：标签保留原文（含 :42），candidate 用干净路径；
      // 行号提取自 trim 后的原文（trimLocalPathCandidate 之后 :42 仍在结尾）
      const trimmedCode = trimLocalPathCandidate(code)
      const { path: codeStrippedPath, line: codeLine } = splitLocalPathLineSuffix(trimmedCode)
      const codeCandidate = codeStrippedPath
      inlineCodeTokens.push(
        isStrongLocalPathCandidate(codeCandidate)
          ? createInlineCodePathCandidateAnchor(code, codeCandidate, codeLine)
          : `<code class="inline-code">${code}</code>`
      )
      return token
    })
  }
  s = s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
  s = s.replace(/\*([^*\n]+)\*/g, '<em>$1</em>')
  s = s.replace(/(^|[^\w\u4e00-\u9fa5])_([^_\n]+)_(?=($|[^\w\u4e00-\u9fa5]))/g, '$1<em>$2</em>')
  s = s.replace(/~~(.+?)~~/g, '<del>$1</del>')
  s = s.replace(/!\[([^\]]*)\]\(([^\s)]+)\)/g, (_, alt, src) =>
    `<img src="${escapeAttr(src)}" alt="${escapeAttr(alt)}" class="md-img" loading="lazy">`
  )
  s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, href) => {
    const normalizedHref = String(href || '').trim()
    if (/^https?:\/\//i.test(normalizedHref)) {
      return `<a class="md-link" href="${escapeAttr(normalizedHref)}" target="_blank" rel="noopener noreferrer">${label}</a>`
    }
    // markdown 链接 href 剥离行号后缀：[label](src/app.js:42) 打开的是 app.js，
    // 行号提取用于 data-line（查看器定位）
    const { path: strippedHrefPath, line: hrefLine } = splitLocalPathLineSuffix(trimLocalPathCandidate(normalizedHref))
    const strippedHref = strippedHrefPath
    const localHref = normalizeLocalPathHref(strippedHref)
    if (isAbsoluteFilePath(strippedHref) || isStrongLocalPathCandidate(localHref)) {
      return createPathCandidateAnchor(label, localHref || strippedHref, hrefLine)
    }
    if (isStrongLocalPathCandidate(strippedHref)) {
      return createPathCandidateAnchor(label, strippedHref, hrefLine)
    }
    return `<a class="md-link" href="${escapeAttr(normalizedHref)}">${label}</a>`
  })
  s = s.replace(/(?<![="'>])(https?:\/\/[^\s<>"')\]]+)/gi, (url) =>
    `<a class="md-link" href="${escapeAttr(url)}" target="_blank" rel="noopener noreferrer">${url}</a>`
  )
  s = linkifyHtmlTextNodes(s)
  if (mathTokens.length) {
    s = s.replace(/\x00MCMATH(\d+)\x00/g, (_, idx) => mathTokens[Number(idx)] || '')
  }
  s = s.replace(/\x00MCINLINECODE(\d+)\x00/g, (_, idx) => inlineCodeTokens[Number(idx)] || '')

  return s
}

function splitTableRow(line) {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  const cells = []
  let current = ''
  let escaped = false
  for (const ch of trimmed) {
    if (escaped) {
      current += ch
      escaped = false
      continue
    }
    if (ch === '\\') {
      escaped = true
      current += ch
      continue
    }
    if (ch === '|') {
      cells.push(current.trim().replace(/\\\|/g, '|'))
      current = ''
      continue
    }
    current += ch
  }
  cells.push(current.trim().replace(/\\\|/g, '|'))
  return cells
}

function parseTableAlignments(line) {
  const parts = splitTableRow(line)
  if (!parts.length) return null
  const aligns = []
  for (const part of parts) {
    if (!/^:?-{1,}:?$/.test(part.replace(/\s+/g, ''))) return null
    const compact = part.replace(/\s+/g, '')
    let align = ''
    if (compact.startsWith(':') && compact.endsWith(':')) align = 'center'
    else if (compact.endsWith(':')) align = 'right'
    else if (compact.startsWith(':')) align = 'left'
    aligns.push(align)
  }
  return aligns
}

function renderTable(headers, aligns, rows) {
  const thead = `<thead><tr>${headers.map((h, idx) => {
    const align = aligns[idx] ? ` style="text-align:${aligns[idx]}"` : ''
    return `<th${align}>${renderInline(h)}</th>`
  }).join('')}</tr></thead>`
  const tbody = `<tbody>${rows.map((row) => `<tr>${headers.map((_, idx) => {
    const align = aligns[idx] ? ` style="text-align:${aligns[idx]}"` : ''
    return `<td${align}>${renderInline(row[idx] || '')}</td>`
  }).join('')}</tr>`).join('')}</tbody>`
  return `<div class="md-table-scroll"><div class="md-table-wrap"><table class="md-table">${thead}${tbody}</table></div></div>`
}

function renderList(items, ordered) {
  const tag = ordered ? 'ol' : 'ul'
  const cls = ordered ? 'md-ol' : 'md-list'
  const start = ordered && Number.isInteger(items[0]?.order) && items[0].order > 1
    ? ` start="${items[0].order}"`
    : ''
  const body = items.map((item) => {
    let inner = renderInline(item.text)
    if (item.paragraphs?.length) {
      inner += item.paragraphs.map((paragraph) => `<p class="md-p">${renderInline(paragraph)}</p>`).join('')
    }
    if (item.blocks?.length) {
      inner += item.blocks.join('')
    }
    if (item.subHtml) inner += item.subHtml
    if (item.task) {
      return `<li class="md-task-item"><input class="md-task-checkbox" type="checkbox" disabled${item.checked ? ' checked' : ''}><span>${inner}</span></li>`
    }
    return `<li>${inner}</li>`
  }).join('')
  const finalClass = items.some((item) => item.task) ? `${cls} md-task-list` : cls
  return `<${tag} class="${finalClass}"${start}>${body}</${tag}>`
}

function isTableLine(line) {
  const cells = splitTableRow(line.trim())
  return cells.length >= 2
}

function findNextNonEmptyLine(lines, startIdx) {
  for (let i = startIdx; i < lines.length; i++) {
    if (lines[i].trim()) return i
  }
  return -1
}

function isOrderedListLine(line) {
  return /^\s*\d+\.\s+.+/.test(line)
}

function isTaskListLine(line) {
  return /^\s*[-*]\s+\[([ xX])\]\s+/.test(line)
}

function isBulletListLine(line) {
  return /^\s*[-*]\s+.+/.test(line)
}

function isSameListType(line, ordered) {
  if (ordered) return isOrderedListLine(line)
  return isTaskListLine(line) || isBulletListLine(line)
}

function getOrderedListNumber(line) {
  const match = line.match(/^\s*(\d+)\.\s+/)
  return match ? Number(match[1]) : null
}

function findNextBaseIndentListLine(lines, startIdx, baseIndent, ordered) {
  for (let i = startIdx; i < lines.length; i++) {
    const trimmed = lines[i].trim()
    if (!trimmed) continue
    const indent = lines[i].match(/^(\s*)/)[1].length
    if (indent < baseIndent) return null
    if (indent === baseIndent && isSameListType(lines[i], ordered)) {
      return { index: i, line: lines[i] }
    }
  }
  return null
}

function shouldTreatAsLooseOrderedListParagraph(lines, startIdx, baseIndent, lastOrder) {
  const nextList = findNextBaseIndentListLine(lines, startIdx, baseIndent, true)
  if (!nextList) return false
  const nextOrder = getOrderedListNumber(nextList.line)
  if (!Number.isInteger(nextOrder)) return false
  return lastOrder === 1 && nextOrder === 1
}

function renderNestedList(lines, startIdx, streaming = false) {
  const firstLine = lines[startIdx]
  const baseIndent = firstLine.match(/^(\s*)/)[1].length
  const ordered = isOrderedListLine(firstLine)
  const items = []
  let i = startIdx

  while (i < lines.length) {
    const line = lines[i]
    const indent = line.match(/^(\s*)/)[1].length
    const trimmed = line.trim()
    if (!trimmed) {
      const nextNonEmptyIdx = findNextNonEmptyLine(lines, i + 1)
      if (nextNonEmptyIdx === -1) break
      const nextLine = lines[nextNonEmptyIdx]
      const nextIndent = nextLine.match(/^(\s*)/)[1].length
      if (nextIndent < baseIndent) break
      if (nextIndent === baseIndent && isSameListType(nextLine, ordered)) {
        i = nextNonEmptyIdx
        continue
      }
      if (
        ordered &&
        items.length > 0 &&
        nextIndent === baseIndent &&
        shouldTreatAsLooseOrderedListParagraph(lines, nextNonEmptyIdx, baseIndent, items[items.length - 1].order || 1)
      ) {
        items[items.length - 1].paragraphs.push(lines[nextNonEmptyIdx].trim())
        i = nextNonEmptyIdx + 1
        continue
      }
      break
    }
    if (indent < baseIndent) break

    if (indent > baseIndent && items.length > 0) {
      const sub = renderNestedList(lines, i, streaming)
      if (sub.nextIdx > i) {
        items[items.length - 1].subHtml = (items[items.length - 1].subHtml || '') + sub.html
        i = sub.nextIdx
        continue
      }
      break
    }

    const orderedItem = line.match(/^\s*(\d+)\.\s+(.+)$/)
    const taskItem = line.match(/^\s*[-*]\s+\[([ xX])\]\s+(.+)$/)
    const bulletItem = line.match(/^\s*[-*]\s+(.+)$/)

    if (orderedItem) {
      items.push({ text: orderedItem[2], task: false, checked: false, paragraphs: [], blocks: [], order: Number(orderedItem[1]) })
    } else if (taskItem) {
      items.push({ text: taskItem[2], task: true, checked: taskItem[1].toLowerCase() === 'x', paragraphs: [], blocks: [] })
    } else if (bulletItem) {
      items.push({ text: bulletItem[1], task: false, checked: false, paragraphs: [], blocks: [] })
    } else {
      break
    }
    i++

    while (i < lines.length && items.length > 0) {
      const continuationLine = lines[i]
      const continuationTrimmed = continuationLine.trim()

      if (!continuationTrimmed) {
        const nextNonEmptyIdx = findNextNonEmptyLine(lines, i + 1)
        if (nextNonEmptyIdx === -1) {
          i = lines.length
          break
        }
        const nextIndent = lines[nextNonEmptyIdx].match(/^(\s*)/)[1].length
        if (nextIndent < baseIndent) break
        if (nextIndent === baseIndent && isSameListType(lines[nextNonEmptyIdx], ordered)) break
        if (
          !(ordered &&
            shouldTreatAsLooseOrderedListParagraph(lines, nextNonEmptyIdx, baseIndent, items[items.length - 1].order || 1))
        ) {
          break
        }
        i += 1
        continue
      }

      const continuationIndent = continuationLine.match(/^(\s*)/)[1].length
      if (continuationIndent < baseIndent) break
      if (continuationIndent === baseIndent && isSameListType(continuationLine, ordered)) break
      if (
        continuationIndent === baseIndent &&
        !(ordered &&
          shouldTreatAsLooseOrderedListParagraph(lines, i, baseIndent, items[items.length - 1].order || 1))
      ) {
        break
      }

      if (isOrderedListLine(continuationLine) || isTaskListLine(continuationLine) || isBulletListLine(continuationLine)) {
        const nested = renderNestedList(lines, i, streaming)
        if (nested.nextIdx > i) {
          items[items.length - 1].subHtml = (items[items.length - 1].subHtml || '') + nested.html
          i = nested.nextIdx
          continue
        }
      }

      if (continuationIndent > baseIndent) {
        const normalizedContinuation = continuationLine.slice(Math.min(continuationIndent, baseIndent + 3))
        const fence = normalizedContinuation.trim().match(/^```([\w-]+)?\s*$/)
        if (fence) {
          const lang = (fence[1] || '').trim()
          const codeLines = []
          i += 1
          while (i < lines.length) {
            const codeLine = lines[i]
            const codeIndent = codeLine.match(/^(\s*)/)[1].length
            const normalizedCodeLine = codeIndent > baseIndent
              ? codeLine.slice(Math.min(codeIndent, baseIndent + 3))
              : codeLine
            if (normalizedCodeLine.trim().startsWith('```')) break
            codeLines.push(normalizedCodeLine)
            i += 1
          }
          const code = codeLines.join('\n')
          const unclosed = i >= lines.length
          items[items.length - 1].blocks.push(buildCodeBlockHtml(code, lang, { streamingUnclosed: Boolean(streaming && unclosed) }))
          i += 1
          continue
        }
      }

      const normalizedParagraph = continuationIndent > baseIndent
        ? continuationLine.slice(Math.min(continuationIndent, baseIndent + 2)).trim()
        : continuationTrimmed
      if (normalizedParagraph) {
        items[items.length - 1].paragraphs.push(normalizedParagraph)
      }
      i += 1
    }
  }

  const endsWithOrderOne = ordered && items.length > 0 && (items[items.length - 1].order || 1) === 1
  return { html: renderList(items, ordered), nextIdx: i, endsWithOrderOne }
}

function highlightDiffCodeFast(code) {
  const lines = String(code || '').split('\n')
  const out = []
  for (const line of lines) {
    if (line === '') { out.push(''); continue }
    if (/^@@\s/.test(line)) { out.push(`<span class="hljs-meta">${escapeHtml(line)}</span>`); continue }
    if (/^(diff\s|index\s|---\s|\+\+\+\s)/.test(line)) { out.push(`<span class="hljs-comment">${escapeHtml(line)}</span>`); continue }
    const prefix = line[0]
    if (prefix === '+') out.push(`<span class="hljs-addition">${escapeHtml(line)}</span>`)
    else if (prefix === '-') out.push(`<span class="hljs-deletion">${escapeHtml(line)}</span>`)
    else out.push(escapeHtml(line))
  }
  return out.join('\n')
}

function findStreamingPrefixEntry(source) {
  let best = null
  let bestIdx = -1
  for (let idx = 0; idx < streamingPrefixCache.length; idx += 1) {
    const entry = streamingPrefixCache[idx]
    if (source.length > entry.prefix.length && source.startsWith(entry.prefix)) {
      if (!best || entry.prefix.length > best.prefix.length) {
        best = entry
        bestIdx = idx
      }
    }
  }
  if (best && bestIdx >= 0 && bestIdx !== streamingPrefixCache.length - 1) {
    streamingPrefixCache.splice(bestIdx, 1)
    streamingPrefixCache.push(best)
  }
  return best
}

function upsertStreamingPrefixEntry(prefix, html) {
  if (!prefix || prefix.length > RENDER_CACHE_MAX_TEXT_BYTES) return
  for (let idx = 0; idx < streamingPrefixCache.length; idx += 1) {
    const entry = streamingPrefixCache[idx]
    if (prefix.startsWith(entry.prefix) || entry.prefix.startsWith(prefix)) {
      streamingPrefixCache.splice(idx, 1)
      streamingPrefixCache.push({ prefix, html })
      return
    }
  }
  if (streamingPrefixCache.length >= STREAMING_PREFIX_CACHE_MAX) {
    streamingPrefixCache.shift()
  }
  streamingPrefixCache.push({ prefix, html })
}

function isPossibleTableBoundary(line, nextLine) {
  // renderContent 的表格可以省略首尾管道符；只在相邻行都含管道符时保守排除，
  // 避免把表头/分隔行/数据行从中间劈开，同时不误伤普通含 "|" 的独立段落。
  return String(line || '').includes('|') && String(nextLine || '').includes('|')
}

function findSafeSingleLinePrefix(source, maxChars) {
  // 极长的首行没有可用换行边界时，只回退到 Markdown 结构外的最后一个空白。
  // 找不到就宁可只显示省略号，也绝不制造半截链接或行内代码。
  let inCode = false
  let inBold = false
  let inLinkLabel = false
  let linkParenDepth = 0
  let lastWhitespace = -1
  for (let i = 0; i < maxChars; i += 1) {
    const ch = source[i]
    if (ch === '\\') {
      i += 1
      continue
    }
    if (ch === '`' && linkParenDepth === 0) {
      inCode = !inCode
      continue
    }
    if (!inCode && linkParenDepth === 0 && ch === '*' && source[i + 1] === '*') {
      inBold = !inBold
      i += 1
      continue
    }
    if (!inCode && linkParenDepth === 0) {
      if (ch === '[') inLinkLabel = true
      if (ch === ']') {
        inLinkLabel = false
        if (source[i + 1] === '(') {
          linkParenDepth = 1
          i += 1
          continue
        }
      }
    } else if (!inCode && linkParenDepth > 0) {
      if (ch === '(') linkParenDepth += 1
      if (ch === ')') linkParenDepth -= 1
    }
    if (/\s/.test(ch) && !inCode && !inBold && !inLinkLabel && linkParenDepth === 0) {
      lastWhitespace = i
    }
  }
  return lastWhitespace > 0 ? source.slice(0, lastWhitespace).trimEnd() : ''
}

/**
 * 超长 Markdown 缩略渲染的结构安全熔断。
 *
 * 优先在代码围栏与表格之外的完整行边界截断；不会闭合/续写任何 Markdown，
 * 因而不会把半截链接、表格或未闭合代码块交给渲染器。返回值保留原文，
 * 仅在确实发生截断时追加独立的省略号段落。
 */
export function sliceMarkdownAtSafeBoundary(text, maxChars = 12000) {
  const source = String(text || '').replace(/\r\n/g, '\n')
  const limit = Math.max(0, Math.floor(Number(maxChars) || 0))
  if (source.length <= limit) return source
  if (limit === 0) return '…'

  const lines = source.split('\n')
  let offset = 0
  let inFence = false
  let safeBoundary = -1

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const trimmed = line.trim()
    const isFence = /^```/.test(trimmed)
    if (isFence) inFence = !inFence

    const boundary = offset + line.length
    if (
      boundary <= limit
      && !inFence
      && !isPossibleTableBoundary(line, lines[i + 1])
    ) {
      safeBoundary = boundary
    }
    if (boundary >= limit) break
    offset = boundary + 1
  }

  let preview = safeBoundary >= 0 ? source.slice(0, safeBoundary).trimEnd() : ''
  if (!preview && safeBoundary < 0 && !source.slice(0, limit).includes('\n')) {
    preview = findSafeSingleLinePrefix(source, Math.min(limit, source.length))
  }
  return preview ? `${preview}\n\n…` : '…'
}

/**
 * 渲染 Markdown 文本为 HTML。
 * @param {string} text   - Markdown 原文
 * @param {string} [label] - 探针标签（可选），用于 T176 renderContent 性能分析
 * @param {{ streaming?: boolean }} [options] - 流式态：复用已闭合前置块 HTML，对未闭合尾部代码块使用轻量高亮且不污染缓存
 */
export function renderContent(text, label, options = {}) {
  if (!text) return ''
  const streaming = Boolean(options?.streaming)

  // T179 Phase 3: 首次调用时挂载 window RC stats API（放函数体内防 production tree-shake）
  ensureRcProbeWindowApi()

  // T179 Phase 3: 文本→HTML 缓存 — renderContent 是纯函数，同 text 总是同 HTML
  const cached = renderCache.get(text)
  if (cached) return cached

  const stopProbe = label ? rcProbeStart(label, text.length) : null
  const source = String(text).replace(/\r\n/g, '\n')
  const prefixHit = source.length >= 256 ? findStreamingPrefixEntry(source) : null
  const basePrefix = prefixHit ? prefixHit.prefix : ''
  const tailSource = basePrefix ? source.slice(basePrefix.length) : source
  const lines = tailSource.split('\n')
  const lineEndOffsets = new Array(lines.length)
  let runningOffset = 0
  for (let k = 0; k < lines.length; k += 1) {
    runningOffset += lines[k].length + (k < lines.length - 1 ? 1 : 0)
    lineEndOffsets[k] = runningOffset
  }

  const out = basePrefix ? [prefixHit.html] : []
  let lockedByOrderOneList = false
  let sealedTailEndOffset = 0
  let sealedOutCount = out.length

  const markSealedThrough = (endLineIdx, terminatorLineIdx) => {
    if (lockedByOrderOneList) return
    if (endLineIdx < 0 || terminatorLineIdx >= lines.length - 1) return
    sealedTailEndOffset = lineEndOffsets[endLineIdx]
    sealedOutCount = out.length
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const trimmed = line.trim()

    if (!trimmed) continue

    const fence = trimmed.match(/^```([\w-]+)?\s*$/)
    if (fence) {
      const lang = (fence[1] || '').trim()
      const codeLines = []
      i += 1
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i])
        i += 1
      }
      const unclosed = i >= lines.length
      const code = codeLines.join('\n')
      out.push(buildCodeBlockHtml(code, lang, { streamingUnclosed: Boolean(streaming && unclosed) }))
      if (!unclosed) markSealedThrough(i, i)
      continue
    }

    // 块级数学公式：$$...$$ 或 \[...\]（流式未闭合时绝不生成公式占位，按普通段落回退）
    if (trimmed.startsWith('$$') || trimmed.startsWith('\\[')) {
      const isDollar = trimmed.startsWith('$$')
      const openLen = 2
      const closeMark = isDollar ? '$$' : '\\]'
      if (trimmed.length > openLen + closeMark.length && trimmed.endsWith(closeMark)) {
        const tex = trimmed.slice(openLen, -closeMark.length).trim()
        if (tex) {
          out.push(buildMathPlaceholderHtml(tex, true, escapeHtml, escapeAttr))
          markSealedThrough(i, i)
          continue
        }
      } else {
        let closeIdx = -1
        for (let k = i + 1; k < lines.length; k += 1) {
          if (lines[k].trim().endsWith(closeMark)) {
            closeIdx = k
            break
          }
        }
        if (closeIdx > i) {
          const mathLines = []
          const firstRest = trimmed.slice(openLen).trim()
          if (firstRest) mathLines.push(firstRest)
          for (let k = i + 1; k < closeIdx; k += 1) {
            mathLines.push(lines[k])
          }
          const lastRest = lines[closeIdx].trim().slice(0, -closeMark.length).trim()
          if (lastRest) mathLines.push(lastRest)
          const tex = mathLines.join('\n').trim()
          if (tex) {
            out.push(buildMathPlaceholderHtml(tex, true, escapeHtml, escapeAttr))
            markSealedThrough(closeIdx, closeIdx)
            i = closeIdx
            continue
          }
        }
      }
    }

    const headerCells = splitTableRow(trimmed)
    if (headerCells.length >= 2 && i + 1 < lines.length) {
      const nextTrimmed = (lines[i + 1] || '').trim()
      const aligns = parseTableAlignments(nextTrimmed)
      if (aligns && aligns.length === headerCells.length) {
        const headers = headerCells
        let j = i + 2
        const rows = []
        while (j < lines.length) {
          const rowCells = splitTableRow(lines[j].trim())
          if (rowCells.length !== headerCells.length) break
          rows.push(rowCells)
          j += 1
        }
        out.push(renderTable(headers, aligns, rows))
        markSealedThrough(j - 1, j)
        i = j - 1
        continue
      }
    }

    if (isOrderedListLine(line) || isTaskListLine(line) || isBulletListLine(line)) {
      const { html, nextIdx, endsWithOrderOne } = renderNestedList(lines, i, streaming)
      // 防御：空列表项（如 "- " / "1. " 无内容）会导致 renderNestedList 不前进，
      // nextIdx === i 时回退 i 会造成死循环 → 整个应用卡死。
      if (nextIdx > i) {
        out.push(html)
        if (endsWithOrderOne) lockedByOrderOneList = true
        else markSealedThrough(nextIdx - 1, nextIdx)
        i = nextIdx - 1
        continue
      }
      // 退化为普通段落处理（不 continue，继续往下走）
    }

    if (/^---+$/.test(trimmed) || /^\*\*\*+$/.test(trimmed)) {
      out.push('<hr class="md-hr">')
      markSealedThrough(i, i)
      continue
    }

    const heading = trimmed.match(/^(#{1,6})\s+(.+)$/)
    if (heading) {
      const level = Math.min(heading[1].length, 6)
      out.push(`<h${level} class="md-h${level}">${renderInline(heading[2])}</h${level}>`)
      markSealedThrough(i, i)
      continue
    }

    if (/^\*\*(.+?)\*\*$/.test(trimmed)) {
      out.push(`<div class="md-strong-line">${renderInline(trimmed.slice(2, -2))}</div>`)
      markSealedThrough(i, i)
      continue
    }

    if (trimmed.startsWith('>')) {
      const quoteLines = []
      let j = i
      while (j < lines.length && lines[j].trim().startsWith('>')) {
        quoteLines.push(lines[j].trim().replace(/^>\s?/, ''))
        j += 1
      }
      out.push(`<blockquote class="md-blockquote">${quoteLines.map(renderInline).join('<br>')}</blockquote>`)
      markSealedThrough(j - 1, j)
      i = j - 1
      continue
    }

    const paragraphLines = [line]
    let j = i + 1
    while (j < lines.length) {
      const lookahead = lines[j]
      const lookTrimmed = lookahead.trim()
      if (!lookTrimmed) break
      if (
        /^```/.test(lookTrimmed) ||
        /^\$\$/.test(lookTrimmed) ||
        /^\\\[/.test(lookTrimmed) ||
        isTableLine(lookTrimmed) ||
        /^(#{1,4})\s+/.test(lookTrimmed) ||
        isBulletListLine(lookahead) ||
        isOrderedListLine(lookahead) ||
        lookTrimmed.startsWith('>') ||
        /^---+$/.test(lookTrimmed) ||
        /^\*\*\*+$/.test(lookTrimmed)
      ) break
      paragraphLines.push(lookahead)
      j += 1
    }
    out.push(`<p class="md-p">${paragraphLines.map(renderInline).join('<br>')}</p>`)
    markSealedThrough(j - 1, j)
    i = j - 1
  }

  if (sealedTailEndOffset > 0) {
    const nextPrefix = basePrefix + tailSource.slice(0, sealedTailEndOffset)
    if (nextPrefix.length >= 128 && nextPrefix.endsWith('\n')) {
      upsertStreamingPrefixEntry(nextPrefix, out.slice(0, sealedOutCount).join(''))
    }
  }

  const result = `<div class="agent-markdown">${out.join('')}</div>`
  // 流式帧不写入全文 renderCache，避免一次流式输出塞入数百条中间前缀将已完成历史消息逐出缓存
  if (!streaming) {
    if (renderCache.size >= RENDER_CACHE_MAX) {
      renderCache.delete(renderCache.keys().next().value)
    }
    if (text.length <= RENDER_CACHE_MAX_TEXT_BYTES) {
      renderCache.set(text, result)
    }
  }
  if (stopProbe) stopProbe()
  return result
}

export const CODE_BLOCK_COLLAPSE_LINES = 20
const STREAMING_QUICK_HIGHLIGHT_MAX_CHARS = 8 * 1024

function buildCodeBlockHtml(code, lang, { streamingUnclosed = false } = {}) {
  const rawCode = String(code || '')
  const canCacheBlock = !streamingUnclosed && rawCode.length <= MAX_HIGHLIGHT_CHARS
  const blockCacheKey = canCacheBlock ? `${lang || ''}\x00${rawCode}` : ''
  if (blockCacheKey && codeBlockHtmlCache.has(blockCacheKey)) {
    return codeBlockHtmlCache.get(blockCacheKey)
  }

  const normalized = rawCode.replace(/\r\n/g, '\n').replace(/\n$/, '')
  const copyBtnHtml = '<button type="button" class="code-copy-btn" data-code-copy="1" title="复制代码" aria-label="复制代码"><svg class="code-copy-icon" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5V3.5A1.5 1.5 0 0 0 9 2H3.5A1.5 1.5 0 0 0 2 3.5V9a1.5 1.5 0 0 0 1.5 1.5h2"/></svg><span class="code-copy-label">复制</span></button>'

  let html
  if (isMermaidLang(lang)) {
    html = buildMermaidBlockHtml(normalized, {
      streamingUnclosed,
      escapedSourceHtml: escapeHtml(normalized),
      copyBtnHtml,
      escapeAttr,
    })
  } else {
    const lineCount = normalized ? normalized.split('\n').length : 0
    const isLong = lineCount > CODE_BLOCK_COLLAPSE_LINES
    let highlighted
    if (streamingUnclosed) {
      // 流式未闭合代码块：跳过昂贵的 hljs 全语法解析与路径扫描，且不写入 hljsCache
      if (lang === 'diff') {
        highlighted = highlightDiffCodeFast(normalized)
      } else if (normalized.length <= STREAMING_QUICK_HIGHLIGHT_MAX_CHARS) {
        highlighted = quickHighlight(normalized)
      } else {
        highlighted = escapeHtml(normalized)
      }
    } else {
      highlighted = lang === 'diff'
        ? highlightDiffCode(rawCode)
        : highlightCodePreservePathCandidates(rawCode, lang)
    }
    const langLabel = lang || 'text'
    const structuredJsonHtml = streamingUnclosed ? '' : buildJsonBlockHtml(normalized, {
      lang,
      copyBtnHtml,
      highlightSource: () => highlighted,
      escapeHtml,
      escapeAttr,
    })
    if (structuredJsonHtml) {
      html = structuredJsonHtml
    } else if (!isLong) {
      html = `<div class="code-block"><div class="code-header"><span class="code-lang">${escapeHtml(langLabel)}</span>${copyBtnHtml}</div><pre><code class="hljs">${highlighted}</code></pre></div>`
    } else {
      const expandText = `展开全部 ${lineCount} 行`
      const collapseText = '收起代码'
      const toggleBtnHtml = `<button type="button" class="code-collapse-btn" data-code-toggle="1" aria-expanded="false" data-expand-text="${escapeAttr(expandText)}" data-collapse-text="${escapeAttr(collapseText)}"><span class="code-collapse-label">${escapeHtml(expandText)}</span></button>`
      html = `<div class="code-block is-long" data-code-lines="${lineCount}"><div class="code-header"><span class="code-lang">${escapeHtml(langLabel)}</span>${copyBtnHtml}</div><pre><code class="hljs">${highlighted}</code></pre>${toggleBtnHtml}</div>`
    }
  }

  if (blockCacheKey) {
    if (codeBlockHtmlCache.size >= CODE_BLOCK_CACHE_MAX) {
      codeBlockHtmlCache.delete(codeBlockHtmlCache.keys().next().value)
    }
    codeBlockHtmlCache.set(blockCacheKey, html)
  }
  return html
}

const codeCopyTimers = new WeakMap()

async function defaultWriteClipboardText(text) {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text)
    return true
  }
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.setAttribute('readonly', '')
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body?.appendChild?.(ta)
    ta.select?.()
    const ok = Boolean(document.execCommand?.('copy'))
    ta.remove?.()
    return ok
  }
  return false
}

export async function handleCodeBlockActionClick(event, { writeClipboard = defaultWriteClipboardText } = {}) {
  // MessageBubble 局部委托与 document 全局委托会先后收到同一次冒泡；只处理首个。
  if (event?.__mcCodeBlockHandled) return null

  const mermaidAction = handleMermaidActionClick(event)
  if (mermaidAction) {
    event.__mcCodeBlockHandled = true
    return mermaidAction
  }

  const jsonAction = handleJsonBlockActionClick(event)
  if (jsonAction) {
    event.__mcCodeBlockHandled = true
    return jsonAction
  }

  const toggleBtn = event?.target?.closest?.('[data-code-toggle]')
  if (toggleBtn) {
    event.preventDefault?.()
    const block = toggleBtn.closest?.('.code-block')
    if (!block) return null
    event.__mcCodeBlockHandled = true
    const expanded = Boolean(block.classList?.toggle?.('is-expanded'))
    toggleBtn.setAttribute?.('aria-expanded', expanded ? 'true' : 'false')
    const nextLabel = expanded
      ? (toggleBtn.getAttribute?.('data-collapse-text') || '收起代码')
      : (toggleBtn.getAttribute?.('data-expand-text') || '展开代码')
    const labelEl = toggleBtn.querySelector?.('.code-collapse-label')
    if (labelEl) labelEl.textContent = nextLabel
    else toggleBtn.textContent = nextLabel
    return { action: 'toggle', expanded }
  }

  const copyBtn = event?.target?.closest?.('[data-code-copy]')
  if (copyBtn) {
    event.preventDefault?.()
    event.__mcCodeBlockHandled = true
    const block = copyBtn.closest?.('.code-block')
    const codeEl = block?.querySelector?.('pre code')
    const rawCode = codeEl?.textContent ?? ''
    try {
      await writeClipboard(rawCode)
      copyBtn.classList?.add?.('is-copied')
      const labelEl = copyBtn.querySelector?.('.code-copy-label')
      if (labelEl) labelEl.textContent = '已复制'
      const prevTimer = codeCopyTimers.get(copyBtn)
      if (prevTimer) clearTimeout(prevTimer)
      const timer = setTimeout(() => {
        copyBtn.classList?.remove?.('is-copied')
        if (labelEl) labelEl.textContent = '复制'
        codeCopyTimers.delete(copyBtn)
      }, 1600)
      if (typeof timer?.unref === 'function') timer.unref()
      codeCopyTimers.set(copyBtn, timer)
      return { action: 'copy', text: rawCode, ok: true }
    } catch (_) {
      return { action: 'copy', text: rawCode, ok: false }
    }
  }

  return null
}

if (typeof window !== 'undefined' && typeof document !== 'undefined' && !window.__mindcraftCodeBlockActionsBound) {
  window.__mindcraftCodeBlockActionsBound = true
  document.addEventListener('click', (event) => {
    void handleCodeBlockActionClick(event)
  })
}

export { escapeHtml }
export {
  getDocumentOpenErrorMessage,
  getHttpMessageLinkHref,
  openPathCandidateFromElement,
  isTrustedPrimaryPathOpen,
  PATH_CONTEXT_MENU_ITEMS,
  shouldHandlePathContextMenu,
  isAbsoluteFilePath,
  isStrongLocalPathCandidate,
  normalizeLocalPathHref,
  trimLocalPathCandidate,
  splitLocalPathText,
  linkifyStrongLocalPaths,
  linkifyHtmlTextNodes,
  createPathCandidateAnchor,
}

const hljsCache = new Map()
const HLJS_CACHE_LIMIT = 2000

// 已闭合代码块整块 HTML 缓存（含路径链接保护 + 行数折叠头部），避免流式重渲反复分词与高亮
const codeBlockHtmlCache = new Map()
const CODE_BLOCK_CACHE_MAX = 600

// 流式消息已闭合前置块的增量前缀缓存（按最近活跃流 LRU 保留，上限 24 条并发流）
const streamingPrefixCache = []
const STREAMING_PREFIX_CACHE_MAX = 24

// T179 Phase 3: renderContent 文本→HTML 缓存（FIFO eviction via Map insertion order）
const renderCache = new Map()
const RENDER_CACHE_MAX = 800
const RENDER_CACHE_MAX_TEXT_BYTES = 131072 // 128KB — 超大消息不缓存，避免常驻大量内存

const MAX_HIGHLIGHT_CHARS = 48 * 1024

function cachedHighlight(code, lang) {
  if (code.length > MAX_HIGHLIGHT_CHARS) return escapeHtml(code)
  const cacheKey = lang ? `${lang}:${code}` : `auto:${code}`
  if (hljsCache.has(cacheKey)) return hljsCache.get(cacheKey)
  let result
  try {
    const r = lang
      ? hljs.highlight(code, { language: lang })
      : quickHighlight(code)
    result = r.value || r
  } catch (_) {
    result = escapeHtml(code)
  }
  if (hljsCache.size >= HLJS_CACHE_LIMIT) {
    hljsCache.delete(hljsCache.keys().next().value)
  }
  hljsCache.set(cacheKey, result)
  return result
}

export function highlight(code, filePath) {
  if (!code) return ''
  const ext = (filePath || '').split('.').pop().toLowerCase()
  return cachedHighlight(code, EXT_LANG_MAP[ext])
}
