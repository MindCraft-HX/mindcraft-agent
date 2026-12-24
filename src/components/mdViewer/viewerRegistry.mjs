const MARKDOWN_EXTS = new Set(['md', 'markdown', 'mdx'])
const CODE_TEXT_EXTS = new Set([
  'txt',
  'log',
  'js',
  'cjs',
  'mjs',
  'jsx',
  'ts',
  'tsx',
  'vue',
  'json',
  'css',
  'scss',
  'sass',
  'less',
  'xml',
  'yml',
  'yaml',
  'py',
  'java',
  'c',
  'cc',
  'cpp',
  'h',
  'hpp',
  'sh',
  'ps1',
  'bat',
  'cmd',
  'sql',
  'toml',
  'ini',
  'conf',
  'env',
  'cfg',
  'properties',
  'php',
  'rb',
  'go',
  'rs',
  'kt',
  'kts',
  'swift',
  'dart',
  'lua',
  'r',
  'scala',
  'cs',
  'erl',
  'hrl',
  'ex',
  'exs',
  'clj',
  'cljs',
  'edn',
  'hs',
  'groovy',
  'gradle',
  'tf',
  'tfvars',
  'proto',
  'graphql',
  'gql',
  'csv',
  'rst',
  'lock',
])
const HTML_EXTS = new Set(['html', 'htm'])
const PDF_EXTS = new Set(['pdf'])
export const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'avif'])
// SVG 独立 viewer：图形预览（img data URI）+ 源码编辑（CM xml 高亮）
const SVG_EXTS = new Set(['svg'])

export function inferDocumentExtension(filePath = '') {
  const value = String(filePath || '').trim()
  if (!value) return ''
  const normalized = value.replace(/[?#].*$/, '')
  const name = normalized.split(/[\\/]/).pop() || normalized
  const idx = name.lastIndexOf('.')
  if (idx < 0 || idx === name.length - 1) return ''
  return name.slice(idx + 1).toLowerCase()
}

export function isImageDocumentExtension(ext = '') {
  return IMAGE_EXTS.has(String(ext || '').trim().toLowerCase().replace(/^\./, ''))
}

export function resolveDocumentViewerType({ filePath = '' } = {}) {
  const ext = inferDocumentExtension(filePath)
  if (MARKDOWN_EXTS.has(ext)) return 'markdown'
  if (CODE_TEXT_EXTS.has(ext)) return 'code'
  if (HTML_EXTS.has(ext)) return 'html'
  if (SVG_EXTS.has(ext)) return 'svg'
  if (PDF_EXTS.has(ext)) return 'pdf'
  if (IMAGE_EXTS.has(ext)) return 'image'
  return 'unsupported'
}

export function isPreviewableDocument(payload = {}) {
  return resolveDocumentViewerType(payload) !== 'unsupported'
}

export function getDocumentAcceptExtensions() {
  return [
    ...MARKDOWN_EXTS,
    ...CODE_TEXT_EXTS,
    ...HTML_EXTS,
    ...SVG_EXTS,
    ...PDF_EXTS,
    ...IMAGE_EXTS,
  ]
}
