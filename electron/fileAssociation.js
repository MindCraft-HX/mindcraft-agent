'use strict'

/**
 * 系统把 Markdown 文档交给 MindCraft 时，从启动参数里认出被打开的文件。
 *
 * 文件关联（资源管理器双击 / "打开方式"）给的是普通路径；但经由系统外壳
 * 转交时（shell.openExternal("file:///…")、其他编辑器/浏览器的 Markdown
 * 预览链接、把文件拖进窗口非放置区），%1 可能是 file URL——非 ASCII 与空格
 * 以百分号编码出现。旧实现把参数直接交给 path.resolve：file URL 被当成
 * 相对路径、判定"文件不存在"后静默丢弃，主实例只把窗口拉到前台，文档
 * 打不开也没有任何提示（2026-11-27 font-naming.md 打不开的根因）。
 *
 * 本模块只做"参数 → 文件系统路径"的归一与校验，不触碰 Electron。
 */

const fs = require('fs')
const path = require('path')
const { fileURLToPath } = require('url')

// 与 electron/mainModules/documentLocator.js、viewerRegistry.mjs 及 build/builder.*.json 的 fileAssociations 保持一致
const MARKDOWN_EXTENSIONS = new Set(['.md', '.markdown', '.mdx'])
const FILE_URL_PREFIX = /^file:/i
// "/D:/docs/a.md"：去掉协议头后残留的盘符前导斜杠
const LEADING_SLASH_DRIVE = /^\/([a-zA-Z]:[\\/])/

function isMarkdownPath(filePath) {
  if (typeof filePath !== 'string' || !filePath) return false
  return MARKDOWN_EXTENSIONS.has(path.extname(filePath).toLowerCase())
}

/** 去掉外壳转交时偶现的整体包裹引号（"D:\docs\a b\x.md"）与首尾空白。 */
function stripWrappingQuotes(value) {
  const trimmed = value.trim()
  if (trimmed.length >= 2) {
    const first = trimmed[0]
    const last = trimmed[trimmed.length - 1]
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return trimmed.slice(1, -1).trim()
    }
  }
  return trimmed
}

/**
 * 把一个启动参数还原成文件系统路径。file URL 一律按 URL 解析（百分号
 * 解码、盘符/UNC/localhost 归一）；无法还原的返回 ''。
 */
function toFileSystemPath(argument) {
  const value = stripWrappingQuotes(String(argument))
  if (!value) return ''
  if (FILE_URL_PREFIX.test(value)) {
    try {
      return fileURLToPath(value)
    } catch (_) {
      // 非法 file URL（如把分隔符也编码成 %2F）：不猜，按"不认识"处理
      return ''
    }
  }
  return value.replace(LEADING_SLASH_DRIVE, '$1')
}

/**
 * 从命令行里找出被打开的 Markdown 文档，返回绝对路径；没有则返回 null。
 *
 * @param {string[]} commandLine 进程参数（process.argv 或 second-instance 的 commandLine）
 * @param {object} [options]
 * @param {(filePath: string) => boolean} [options.existsSync] 存在性判断，默认 fs.existsSync
 * @param {string} [options.cwd] 相对路径的解析基准；second-instance 应传入其
 *   workingDirectory（发起方的工作目录），否则相对路径会按主进程自己的 cwd 解析
 */
function findAssociatedMarkdownPath(commandLine, { existsSync = fs.existsSync, cwd } = {}) {
  if (!Array.isArray(commandLine)) return null

  const baseDir = typeof cwd === 'string' && cwd ? cwd : process.cwd()

  for (const argument of commandLine) {
    if (typeof argument !== 'string' || argument.startsWith('-')) continue

    const candidate = toFileSystemPath(argument)
    if (!candidate) continue

    const filePath = path.resolve(baseDir, candidate)
    if (!isMarkdownPath(filePath)) continue
    if (existsSync && !existsSync(filePath)) continue
    return filePath
  }

  return null
}

/**
 * 主窗口导航拦截用：url 是指向现存 Markdown 文档的 file URL 时返回其
 * 文件系统路径，否则返回 null（其余导航维持交给系统的既有行为）。
 */
function resolveMarkdownFileUrl(url, { existsSync = fs.existsSync } = {}) {
  if (typeof url !== 'string' || !FILE_URL_PREFIX.test(url)) return null
  let filePath
  try {
    filePath = fileURLToPath(url)
  } catch (_) {
    return null
  }
  if (!isMarkdownPath(filePath)) return null
  if (existsSync && !existsSync(filePath)) return null
  return filePath
}

/** 生命周期日志用：只报参数形态，不落参数原文（可能带任意内容）。 */
function describeArgumentKind(argument) {
  if (typeof argument !== 'string') return 'other'
  if (argument.startsWith('-')) return 'flag'
  const value = stripWrappingQuotes(argument)
  if (FILE_URL_PREFIX.test(value)) return 'file-url'
  if (isMarkdownPath(value)) return 'markdown-path'
  return 'other'
}

module.exports = {
  findAssociatedMarkdownPath,
  resolveMarkdownFileUrl,
  describeArgumentKind,
}
