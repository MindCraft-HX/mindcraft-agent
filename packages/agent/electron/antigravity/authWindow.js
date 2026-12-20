'use strict'

/**
 * Antigravity 授权页应用内窗口（与 WorkBuddy 授权窗口同一套加固）。
 *
 * - isAntigravityAuthUrl：白名单域校验，只接受 Google 登录域（accounts.google.com、*.google.com）
 *   与 Antigravity 官方域（antigravity.google、*.antigravity.google）的 https 地址。
 * - createAntigravityAuthWindowOpener：单例窗口、持久化独立 session（persist:antigravity-auth，保存 Google
 *   登录态实现“内部记忆”）、权限全拒、弹窗改道系统浏览器、窗口内导航只放行 https、标题固定。
 */

const AUTH_HOST_EXACT = ['accounts.google.com', 'antigravity.google']
const AUTH_HOST_SUFFIXES = ['.google.com', '.antigravity.google']
// 持久 partition：Google 登录 cookie 保存在 Electron userData 的 Partitions 下，下次登录无需重新输入账号。
// 独立于主窗口 session；权限请求/检查仍全部拒绝。
const AUTH_SESSION_PARTITION = 'persist:antigravity-auth'
const AUTH_WINDOW_TITLE = 'Antigravity 登录'

/**
 * Google 登录页会拒绝含 Electron token 的 UA（"Your browser is not supported anymore"）。
 * 为应用内窗口生成与 Electron 内置 Chromium 主版本一致的桌面 Chrome UA，去掉 Electron/xxx。
 */
function buildDesktopChromeUserAgent({
  chromeVersion = process.versions.chrome || '131',
  platform = process.platform,
} = {}) {
  const major = String(chromeVersion || '').split('.')[0] || '131'
  const osToken = platform === 'darwin'
    ? 'Macintosh; Intel Mac OS X 10_15_7'
    : (platform === 'linux' ? 'X11; Linux x86_64' : 'Windows NT 10.0; Win64; x64')
  return `Mozilla/5.0 (${osToken}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`
}

function parseTrustedUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null
  try {
    return new URL(String(raw).trim())
  } catch (_) {
    return null
  }
}

function isAntigravityAuthUrl(raw) {
  const parsed = parseTrustedUrl(raw)
  if (!parsed || parsed.protocol !== 'https:') return false
  const host = String(parsed.hostname || '').toLowerCase()
  return AUTH_HOST_EXACT.includes(host)
    || AUTH_HOST_SUFFIXES.some(suffix => host.endsWith(suffix) && host.length > suffix.length)
}

function isHttpsUrl(raw) {
  const parsed = parseTrustedUrl(raw)
  return Boolean(parsed) && parsed.protocol === 'https:'
}

function createAntigravityAuthWindowOpener({
  BrowserWindow,
  getParentWindow = null,
  session = null,
  shell = null,
  chromeVersion = process.versions.chrome,
  platform = process.platform,
  userAgent = '',
} = {}) {
  let win = null
  let userAgentApplied = false
  const authUserAgent = String(userAgent || buildDesktopChromeUserAgent({ chromeVersion, platform }))

  function resolveParent() {
    try {
      if (typeof getParentWindow !== 'function') return null
      const parent = getParentWindow()
      if (parent && !parent.isDestroyed?.()) return parent
    } catch (_) {}
    return null
  }

  function denyAllPermissionsOnAuthSession() {
    if (!session || typeof session.fromPartition !== 'function') return
    const authSession = session.fromPartition(AUTH_SESSION_PARTITION)
    if (!authSession) return
    if (typeof authSession.setPermissionRequestHandler === 'function') {
      authSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    }
    if (typeof authSession.setPermissionCheckHandler === 'function') {
      authSession.setPermissionCheckHandler(() => false)
    }
  }

  function redirectToSystemBrowser(rawUrl) {
    if (!isHttpsUrl(rawUrl) || !shell || typeof shell.openExternal !== 'function') return false
    try {
      shell.openExternal(String(rawUrl).trim())
      return true
    } catch (_) {
      return false
    }
  }

  function applyChromeUserAgent() {
    if (userAgentApplied || !session || typeof session.fromPartition !== 'function') return
    const authSession = session.fromPartition(AUTH_SESSION_PARTITION)
    if (!authSession) return
    userAgentApplied = true
    try { authSession.setUserAgent?.(authUserAgent) } catch (_) {}
    const webRequest = authSession.webRequest
    if (webRequest && typeof webRequest.onBeforeSendHeaders === 'function') {
      webRequest.onBeforeSendHeaders((details, callback) => {
        const requestHeaders = { ...(details?.requestHeaders || {}) }
        for (const key of Object.keys(requestHeaders)) {
          if (key.toLowerCase() === 'user-agent') delete requestHeaders[key]
        }
        requestHeaders['User-Agent'] = authUserAgent
        callback({ requestHeaders })
      })
    }
  }

  function hardenWindow(target) {
    if (typeof target.on === 'function') {
      target.on('page-title-updated', (event) => event.preventDefault())
    }
    const contents = target.webContents
    if (!contents || typeof contents.on !== 'function') return
    const allowHttpsOnly = (event, url) => {
      const targetUrl = typeof url === 'string' && url ? url : String(event?.url || '')
      if (!isHttpsUrl(targetUrl)) event.preventDefault()
    }
    contents.on('will-navigate', allowHttpsOnly)
    contents.on('will-redirect', allowHttpsOnly)
    if (typeof contents.setWindowOpenHandler === 'function') {
      contents.setWindowOpenHandler(({ url } = {}) => {
        redirectToSystemBrowser(url)
        return { action: 'deny' }
      })
    }
  }

  function openAntigravityAuthWindow(rawUrl) {
    if (!isAntigravityAuthUrl(rawUrl)) return { ok: false, reason: 'untrusted_url' }
    const url = String(rawUrl).trim()
    if (win && !win.isDestroyed()) {
      try { win.loadURL(url) } catch (_) {}
      try {
        if (win.isMinimized()) win.restore()
        win.show()
        win.focus()
      } catch (_) {}
      return { ok: true, reused: true }
    }
    const parent = resolveParent()
    win = new BrowserWindow({
      width: 480,
      height: 640,
      title: AUTH_WINDOW_TITLE,
      autoHideMenuBar: true,
      ...(parent ? { parent } : {}),
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        partition: AUTH_SESSION_PARTITION,
      },
    })
    denyAllPermissionsOnAuthSession()
    applyChromeUserAgent()
    try { win.webContents?.setUserAgent?.(authUserAgent) } catch (_) {}
    win.setMenu?.(null)
    win.on?.('closed', () => { win = null })
    hardenWindow(win)
    try { win.loadURL(url) } catch (_) {}
    win.show?.()
    return { ok: true, reused: false }
  }

  function closeAntigravityAuthWindow() {
    try {
      if (win && !win.isDestroyed()) win.close()
    } catch (_) {}
    win = null
  }

  return { openAntigravityAuthWindow, closeAntigravityAuthWindow }
}

module.exports = {
  isAntigravityAuthUrl,
  buildDesktopChromeUserAgent,
  createAntigravityAuthWindowOpener,
  AUTH_HOST_EXACT,
  AUTH_HOST_SUFFIXES,
  AUTH_SESSION_PARTITION,
}
