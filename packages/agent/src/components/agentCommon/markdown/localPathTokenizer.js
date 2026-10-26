export function isAbsoluteFilePath(value = '') {
  const candidate = String(value || '').trim()
  if (!candidate) return false
  if (/^file:\/\//i.test(candidate)) return true
  if (/^\/[a-zA-Z]:[\\/]/.test(candidate)) return true
  // Windows absolute path (D:\) / UNC (\\server) / Unix absolute path (/home/...)
  return /^[a-zA-Z]:[\\/]/.test(candidate) || /^\\\\/.test(candidate) || /^\/(?!\/)./.test(candidate)
}

export function normalizeLocalPathHref(value = '') {
  const candidate = String(value || '').trim()
  if (!candidate) return ''
  if (/^file:\/\//i.test(candidate)) {
    return candidate.replace(/^file:\/\/\/?/i, '')
  }
  if (/^\/[a-zA-Z]:[\\/]/.test(candidate)) {
    return candidate.slice(1)
  }
  return candidate
}

export function isStrongLocalPathCandidate(text = '') {
  const value = String(text || '').trim()
  if (!value) return false
  if (isAbsoluteFilePath(value)) return true
  const normalized = value.replace(/\\/g, '/')
  if (/^\.{1,2}\//.test(normalized)) return true
  // Known project directory prefixes.
  if (/^(docs|src|electron|tests|build|packages|docs\/plan|lib|dist|config|scripts|app|public|assets)\//.test(normalized)) return true
  // Fallback: directory/file with common source/document extension.
  // The minimum directory length filters out prose like "he/she.go".
  return /^[a-zA-Z_][\w.-]{2,}\/[^\s]+\.(?:tsx?|jsx?|cjs|mjs|vue|py|rb|java|go|rs|c|cc|cpp|h|hpp|css|scss|less|html?|xml|ya?ml|json|toml|ini|conf|env|sh|ps1|bat|cmd|sql|md|txt|log|svg|png|jpe?g|gif|ico|pdf)$/i.test(normalized)
}

export function trimLocalPathCandidate(value = '') {
  return String(value || '')
    .trim()
    .replace(/^[`'"\u2018\u2019\u201c\u201d]+/g, '')
    .replace(/[`'"\u2018\u2019\u201c\u201d)>.,;:\u3002\uff0c\uff1b\uff1a\u3001\uff09\u3011\u300b]+$/g, '')
}

// \u884c/\u5217\u5b9a\u4f4d\u540e\u7f00\uff1a`app.js:42`\u3001`app.js:42:10`\u3001`app.js:42-58`\u3002
// Agent \u8f93\u51fa\u5e38\u5e26\u884c\u53f7\u5f15\u7528\uff1b\u628a\u540e\u7f00\u4ece\u5019\u9009\u8def\u5f84\u5265\u79bb\u4e3a\u7eaf\u6587\u672c\uff0c
// \u94fe\u63a5\u53ea\u8986\u76d6\u771f\u5b9e\u8def\u5f84\uff0c\u70b9\u51fb\u624d\u80fd\u6b63\u786e\u6253\u5f00\u6587\u4ef6\u3002
const PATH_LINE_SUFFIX_RE = /:(\d{1,7})(?::(\d{1,7}))?(?:-\d{1,7})?$/

/**
 * \u628a\u8def\u5f84\u6587\u672c\u62c6\u4e3a { path, lineSuffix, line }\u3002
 * \u4e0d\u542b\u884c\u53f7\u540e\u7f00\u65f6 lineSuffix \u4e3a\u7a7a\u4e32\u3001path \u539f\u6837\u8fd4\u56de\u3002
 * Windows \u76d8\u7b26\uff08`D:\...`\uff09\u4e0d\u53d7\u5f71\u54cd \u2014\u2014 \u6b63\u5219\u951a\u5b9a\u7ed3\u5c3e\uff0c\u53ea\u5339\u914d `:\u6570\u5b57` \u5c3e\u5df4\u3002
 */
export function splitLocalPathLineSuffix(value = '') {
  const text = String(value || '')
  const match = text.match(PATH_LINE_SUFFIX_RE)
  if (!match || match.index === 0) {
    return { path: text, lineSuffix: '', line: 0 }
  }
  return {
    path: text.slice(0, match.index),
    lineSuffix: match[0],
    line: Number(match[1]) || 0,
  }
}

export function stripLocalPathLineSuffix(value = '') {
  return splitLocalPathLineSuffix(value).path
}

const LOCAL_PATH_CANDIDATE_RE = /(^|[\s(\[:：])((?:file:\/\/\/?[^\s<>"')\]]+)|(?:[a-zA-Z]:[\\/][^\s<>"')\]]+)|(?:\\\\[^\s<>"')\]]+)|(?:\/[^\s<>"')\]]+)|(?:(?:docs|src|electron|tests|build|packages|docs\/plan|lib|dist|config|scripts|app|public|assets)(?:[\\/][^\s<>"')\]]+)+)|(?:(?:[a-zA-Z_][\w.-]*)(?:[\\/][^\s<>"')\]]+)*[\\/][^\s<>"')\]]+\.[a-zA-Z]{1,6})|(?:\.{1,2}[\\/][^\s<>"')\]]+))/g

export function splitLocalPathText(input = '') {
  const source = String(input || '')
  const segments = []
  let lastIndex = 0

  for (const match of source.matchAll(LOCAL_PATH_CANDIDATE_RE)) {
    const fullMatch = match[0]
    const prefix = match[1] || ''
    const candidate = match[2] || ''
    const matchIndex = match.index || 0
    let cleanCandidate = trimLocalPathCandidate(candidate)
    // 剥离行号后缀（`app.js:42`），否则相对路径因扩展名不在结尾而整体失配，
    // 绝对路径虽能生成链接但 candidate 带行号导致打开失败。行号保留为纯文本，
    // 同时随 segment 下发（segment.line）供锚点 data-line 使用——
    // 点击后查看器可定位到该行。
    const { path: lineStrippedPath, lineSuffix, line } = splitLocalPathLineSuffix(cleanCandidate)
    if (lineSuffix) {
      cleanCandidate = trimLocalPathCandidate(lineStrippedPath)
    }
    if (!cleanCandidate || !isStrongLocalPathCandidate(cleanCandidate)) continue

    const candidateOffset = matchIndex + prefix.length
    if (candidateOffset > lastIndex) {
      segments.push({ type: 'text', content: source.slice(lastIndex, candidateOffset) })
    }

    segments.push({
      type: 'path',
      content: cleanCandidate,
      candidate: cleanCandidate,
      line: lineSuffix ? (Number(line) || 0) : 0,
    })

    const suffix = candidate.slice(cleanCandidate.length)
    if (suffix) {
      segments.push({ type: 'text', content: suffix })
    }
    lastIndex = matchIndex + fullMatch.length
  }

  if (lastIndex < source.length) {
    segments.push({ type: 'text', content: source.slice(lastIndex) })
  }

  return segments.length ? segments : [{ type: 'text', content: source }]
}
