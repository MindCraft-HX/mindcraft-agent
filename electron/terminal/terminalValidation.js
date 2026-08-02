'use strict'

/**
 * 终端输入校验（设计 6.3 规则条）。
 *
 * - cwd：path.resolve、存在且为目录；拒绝空值、文件路径和 NUL。
 *   注册表在 register 时已 realpath，但目录可能随后被删除/替换，
 *   因此 broker 签发 grant 时必须重新校验（设计 7.2：cwd 失效显示
 *   可恢复错误，不静默回退）。
 * - requestId / workspaceKey：非空、定长上限、拒绝 NUL。
 * - 纯逻辑：fs/path 均可注入，node:test 直接测。
 */

const path = require('path')
const fs = require('fs')
const { LIMITS, TerminalProtocolError } = require('./terminalHostProtocol')

function validateCwd(cwd, { pathImpl = path, fsImpl = fs } = {}) {
  if (typeof cwd !== 'string' || cwd.length === 0 || cwd.length > LIMITS.MAX_CWD_CHARS || cwd.includes('\0')) {
    throw new TerminalProtocolError('cwd-invalid', 'cwd must be a bounded string without NUL')
  }
  let resolved
  try {
    resolved = pathImpl.resolve(cwd)
  } catch {
    throw new TerminalProtocolError('cwd-invalid', 'cwd cannot be resolved')
  }
  let stat = null
  try {
    stat = fsImpl.statSync(resolved)
  } catch {
    stat = null
  }
  if (!stat || typeof stat.isDirectory !== 'function' || !stat.isDirectory()) {
    throw new TerminalProtocolError('cwd-invalid', 'cwd must exist and be a directory')
  }
  return resolved
}

function validateWorkspaceKey(workspaceKey) {
  if (
    typeof workspaceKey !== 'string'
    || workspaceKey.length === 0
    || workspaceKey.length > LIMITS.MAX_WORKSPACE_KEY_CHARS
    || workspaceKey.includes('\0')
  ) {
    throw new TerminalProtocolError('workspace-key', 'invalid workspaceKey')
  }
  return workspaceKey
}

function validateRequestId(requestId) {
  if (
    typeof requestId !== 'string'
    || requestId.length === 0
    || requestId.length > LIMITS.MAX_REQUEST_ID_CHARS
    || requestId.includes('\0')
  ) {
    throw new TerminalProtocolError('request-id', 'invalid requestId')
  }
  return requestId
}

function validateViewId(viewId) {
  if (typeof viewId !== 'string' || viewId.length === 0 || viewId.length > LIMITS.MAX_TERMINAL_ID_CHARS || viewId.includes('\0')) {
    throw new TerminalProtocolError('view-id', 'invalid viewId')
  }
  return viewId
}

/**
 * T5d：终端 web-link 外链打开前的 URL 校验。
 * 沙箱 view 里的 URL 完全来自 PTY 输出（不可信），只有 http/https、
 * 定长上限、无 NUL 才允许交给 shell.openExternal——file://、
 * javascript:、UNC 等一律静默丢弃（返回 { ok: false }，不抛）。
 */
const MAX_EXTERNAL_URL_CHARS = 2048

function sanitizeExternalUrl(input) {
  if (typeof input !== 'string' || input.length === 0 || input.length > MAX_EXTERNAL_URL_CHARS) {
    return { ok: false }
  }
  if (input.includes('\0')) return { ok: false }
  if (!/^https?:\/\//i.test(input)) return { ok: false }
  return { ok: true, url: input }
}

module.exports = {
  validateCwd,
  validateWorkspaceKey,
  validateRequestId,
  validateViewId,
  sanitizeExternalUrl,
}
