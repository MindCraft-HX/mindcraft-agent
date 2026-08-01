'use strict'

/**
 * 浏览器预览 URL 鉴权策略（计划 5.2）。
 *
 * - 页面内导航（will-navigate）：目标必须过 isAllowedPreviewUrl（http/https、
 *   无内嵌凭证、定长）；同源放行，异源 http(s) 转 open-external（交系统浏览器），
 *   其余 deny。
 * - window.open / target=_blank（setWindowOpenHandler）：一律不在 APP 内开
 *   子窗口——http(s) 转 open-external，其余 deny。
 *
 * 纯逻辑：不 require electron；shell.openExternal 由调用方注入。
 * currentUrl / targetUrl 均来自页面（不可信），只做分类，不触碰内容。
 */

const { isAllowedPreviewUrl, MAX_PREVIEW_URL_CHARS } = require('../workbench/previewUrlPolicy.cjs')

function sameOrigin(a, b) {
  try {
    return new URL(a).origin === new URL(b).origin
  } catch {
    return false
  }
}

function boundedUrl(input) {
  return typeof input === 'string'
    && input.length > 0
    && input.length <= MAX_PREVIEW_URL_CHARS
    && !input.includes('\0')
}

/**
 * 页面内导航分类（will-navigate 用）。
 * @returns {{ action: 'allow'|'open-external'|'deny', url?: string }}
 */
function decideNavigation({ currentUrl, targetUrl } = {}) {
  if (!boundedUrl(targetUrl) || !isAllowedPreviewUrl(targetUrl)) {
    return { action: 'deny' }
  }
  // 当前页缺失/未完成首次加载时，以目标自身为基线（允许首跳）
  if (typeof currentUrl === 'string' && currentUrl.length > 0 && boundedUrl(currentUrl)) {
    if (sameOrigin(currentUrl, targetUrl)) return { action: 'allow', url: targetUrl }
  } else {
    return { action: 'allow', url: targetUrl }
  }
  return { action: 'open-external', url: targetUrl }
}

/**
 * window.open / target=_blank 分类（setWindowOpenHandler 用）。
 * @returns {{ action: 'open-external'|'deny', url?: string }}
 */
function decideWindowOpen({ targetUrl } = {}) {
  if (!boundedUrl(targetUrl) || !isAllowedPreviewUrl(targetUrl)) {
    return { action: 'deny' }
  }
  return { action: 'open-external', url: targetUrl }
}

module.exports = { decideNavigation, decideWindowOpen, sameOrigin }
