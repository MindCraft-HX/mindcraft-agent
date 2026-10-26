'use strict'

/**
 * 把文件/文件夹本身复制到系统剪贴板（粘贴到资源管理器 = 复制该文件）。
 *
 * 为什么不能直接用 Electron clipboard：clipboard.writeBuffer(format, buf)
 * 在 Windows 上对任意 format 走 RegisterClipboardFormat，拿到的是新注册的
 * 格式 ID，而不是预定义的 CF_HDROP(15)，Explorer 因此永远认不出"剪贴板里
 * 有文件"。可靠的实现路径：
 *   - win32: PowerShell `Set-Clipboard -LiteralPath @(...)`（与资源管理器
 *     Ctrl+C 等价；仓库已有 spawn PowerShell 先例：claudeProcObserver）
 *   - darwin: osascript `set the clipboard to (POSIX file "...")`
 *   - 其他平台返回 unsupported-platform，由调用方给用户提示。
 *
 * 依赖全部可注入（platform / execFileImpl），纯 node 可测。
 */

const { execFile } = require('child_process')

const DEFAULT_TIMEOUT_MS = 15000

/** PowerShell 单引号字面量：内部单引号双写。 */
function psSingleQuoteLiteral(value) {
  return `'${String(value).replace(/'/g, "''")}'`
}

function normalizePaths(filePaths) {
  return (Array.isArray(filePaths) ? filePaths : [])
    .filter((p) => typeof p === 'string' && p.trim())
}

function copyFilesToClipboard(filePaths, {
  platform = process.platform,
  execFileImpl = execFile,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const paths = normalizePaths(filePaths)
  if (!paths.length) return Promise.resolve({ ok: false, reason: 'empty-paths' })

  if (platform === 'win32') {
    const command = `Set-Clipboard -LiteralPath @(${paths.map(psSingleQuoteLiteral).join(', ')})`
    const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command]
    return new Promise((resolve) => {
      execFileImpl('powershell.exe', args, { windowsHide: true, timeout: timeoutMs }, (error) => {
        resolve(error
          ? { ok: false, reason: 'copy-file-failed', error: String(error.message || error) }
          : { ok: true })
      })
    })
  }

  if (platform === 'darwin') {
    const list = paths.map((p) => `(POSIX file ${JSON.stringify(p)})`).join(', ')
    const script = `set the clipboard to {${list}}`
    return new Promise((resolve) => {
      execFileImpl('osascript', ['-e', script], { timeout: timeoutMs }, (error) => {
        resolve(error
          ? { ok: false, reason: 'copy-file-failed', error: String(error.message || error) }
          : { ok: true })
      })
    })
  }

  return Promise.resolve({ ok: false, reason: 'unsupported-platform' })
}

module.exports = {
  copyFilesToClipboard,
  psSingleQuoteLiteral,
}
