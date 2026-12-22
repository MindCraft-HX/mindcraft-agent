/**
 * 轻量数学公式词法识别与占位 HTML 构造（零 KaTeX 静态依赖）。
 *
 * 严格避免误伤普通开发消息中的货币金额（$10 / $100 and $200）与环境变量（$HOME / $PATH）：
 * - 块级公式：$$...$$ 或 \[...\]
 * - 行内公式：\(...\) 或严格 $...$（开 $ 后无空白、闭 $ 前无空白、闭 $ 后不紧跟数字、单行）
 * - 代码块与行内代码外部已提前保护，绝不进入公式识别。
 */

export const MATH_MAX_FORMULA_CHARS = 4096

export function buildMathPlaceholderHtml(tex, displayMode, escapeHtml, escapeAttr) {
  const trimmed = String(tex || '').trim()
  if (!trimmed || trimmed.length > MATH_MAX_FORMULA_CHARS) {
    return escapeHtml(displayMode ? `$$${tex}$$` : `$${tex}$`)
  }
  const tag = displayMode ? 'div' : 'span'
  const cls = displayMode ? 'md-math-block' : 'md-math-inline'
  const displayVal = displayMode ? '1' : '0'
  return `<${tag} class="${cls}" data-math-tex="${escapeAttr(trimmed)}" data-math-display="${displayVal}"><code class="md-math-raw">${escapeHtml(trimmed)}</code></${tag}>`
}

function isAsciiWordOrDigit(ch) {
  return Boolean(ch && /[A-Za-z0-9]/.test(ch))
}

function isDigit(ch) {
  return Boolean(ch && /[0-9]/.test(ch))
}

function isSpace(ch) {
  return Boolean(ch && /\s/.test(ch))
}

/**
 * 从已完成行内代码保护的文本中提取行内数学公式，替换为 \x00MCMATH{i}\x00 占位符。
 * 输入 text 应为未经过 escapeHtml 的原文（以便保留 TeX 里的 < > & \），
 * 调用方在其余文本走完 markdown 行内规则后再把占位符还原。
 */
export function extractInlineMathTokens(rawText, { escapeHtml, escapeAttr }) {
  const text = String(rawText || '')
  if (!text || (!text.includes('$') && !text.includes('\\(') && !text.includes('\\['))) {
    return { text, tokens: [] }
  }

  const tokens = []
  let out = ''
  let i = 0
  const len = text.length

  const pushToken = (tex, displayMode) => {
    const idx = tokens.length
    tokens.push(buildMathPlaceholderHtml(tex, displayMode, escapeHtml, escapeAttr))
    return `\x00MCMATH${idx}\x00`
  }

  while (i < len) {
    const ch = text[i]

    // 跳过已保护的占位符（如 \x00MCINLINECODE0\x00）
    if (ch === '\x00') {
      const endNull = text.indexOf('\x00', i + 1)
      if (endNull > i) {
        out += text.slice(i, endNull + 1)
        i = endNull + 1
        continue
      }
    }

    // 1. LaTeX \(...\) 行内公式 & \[...\] 单行块级公式
    if (ch === '\\' && i + 1 < len && (text[i + 1] === '(' || text[i + 1] === '[')) {
      const isDisplay = text[i + 1] === '['
      const closeSeq = isDisplay ? '\\]' : '\\)'
      const closeIdx = text.indexOf(closeSeq, i + 2)
      if (closeIdx > i + 2) {
        const inner = text.slice(i + 2, closeIdx)
        if (inner.trim() && inner.length <= MATH_MAX_FORMULA_CHARS && !inner.includes('\x00')) {
          out += pushToken(inner, isDisplay)
          i = closeIdx + 2
          continue
        }
      }
    }

    // 2. 单行 $$...$$ 公式
    if (ch === '$' && text[i + 1] === '$' && (i === 0 || text[i - 1] !== '\\')) {
      const closeIdx = text.indexOf('$$', i + 2)
      if (closeIdx > i + 2) {
        const inner = text.slice(i + 2, closeIdx)
        if (inner.trim() && inner.length <= MATH_MAX_FORMULA_CHARS && !inner.includes('\x00')) {
          out += pushToken(inner, true)
          i = closeIdx + 2
          continue
        }
      }
    }

    // 3. 严格 $...$ 行内公式
    if (ch === '$' && text[i + 1] !== '$') {
      const prev = i > 0 ? text[i - 1] : ''
      const next = i + 1 < len ? text[i + 1] : ''
      const canOpen = prev !== '\\' && prev !== '$' && !isAsciiWordOrDigit(prev) && next && !isSpace(next) && next !== '$'
      if (canOpen) {
        let j = i + 1
        let found = -1
        while (j < len && j - i <= MATH_MAX_FORMULA_CHARS) {
          if (text[j] === '\n' || text[j] === '\x00') break
          if (text[j] === '\\' && j + 1 < len) {
            j += 2
            continue
          }
          if (text[j] === '$') {
            const beforeClose = text[j - 1]
            const afterClose = j + 1 < len ? text[j + 1] : ''
            if (!isSpace(beforeClose) && afterClose !== '$' && !isDigit(afterClose)) {
              found = j
              break
            }
          }
          j += 1
        }
        if (found > i + 1) {
          const inner = text.slice(i + 1, found)
          // 额外防货币误伤：纯数字或以货币标点结尾（如 $100, $200）不作为公式
          if (inner.trim() && !/^\d+(?:[.,]\d+)*$/.test(inner.trim())) {
            out += pushToken(inner, false)
            i = found + 1
            continue
          }
        }
      }
    }

    out += ch
    i += 1
  }

  return { text: out, tokens }
}
