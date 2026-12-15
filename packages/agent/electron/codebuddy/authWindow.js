'use strict';

/**
 * CodeBuddy 授权页应用内窗口（A.6 定案：「授权 URL 应用内 BrowserWindow 打开」）。
 *
 * - isCodebuddyAuthUrl：白名单域校验。该窗口无地址栏，不接受任意 URL（防钓鱼）；
 *   授权页域：copilot.tencent.com；SSO 端点域：*.tencent.com / *.codebuddy.cn。
 * - createCodebuddyAuthWindowOpener：依赖注入工厂。单例窗口——重复调用
 *   loadURL + show + focus；parent 注入（主窗口非模态子窗口，主窗口仍可操作）；
 *   closeCodebuddyAuthWindow 供登录终态（成功 / 取消 / 失败 / 超时）自动关闭。
 *
 * 加固（上线前审查 D1——窗口里加载的是第三方登录页，按不可信内容对待）：
 * - 独立内存 partition（不带 persist: 前缀，不落盘）：不与主窗口共享 cookie / 存储 /
 *   权限授予；该 session 的权限请求与权限检查一律拒绝
 * - 白名单只约束首跳（loadURL 入口）。窗口内的后续导航（will-navigate / will-redirect）
 *   只放行 https，不按域名拦——第三方登录会经过哪些域不确定，按域拦会把真实登录流程拦死
 * - 弹窗一律拒绝（setWindowOpenHandler）：https 链接改道系统浏览器，其余丢弃
 * - 标题固定：无地址栏窗口的标题栏是仅剩的可信 chrome，页面改 title 不生效
 */

const AUTH_HOST_EXACT = ['copilot.tencent.com'];
const AUTH_HOST_SUFFIXES = ['.tencent.com', '.codebuddy.cn'];
/** 授权窗口专用 session：不带 persist: 前缀 = 纯内存，应用退出即丢弃 */
const AUTH_SESSION_PARTITION = 'codebuddy-auth';
const AUTH_WINDOW_TITLE = 'WorkBuddy 登录';

function parseTrustedUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    return new URL(String(raw).trim());
  } catch (_) {
    return null;
  }
}

function isCodebuddyAuthUrl(raw) {
  const parsed = parseTrustedUrl(raw);
  if (!parsed || parsed.protocol !== 'https:') return false;
  const host = String(parsed.hostname || '').toLowerCase();
  return AUTH_HOST_EXACT.includes(host)
    || AUTH_HOST_SUFFIXES.some((sfx) => host.endsWith(sfx) && host.length > sfx.length);
}

function isHttpsUrl(raw) {
  const parsed = parseTrustedUrl(raw);
  return Boolean(parsed) && parsed.protocol === 'https:';
}

function createCodebuddyAuthWindowOpener({
  BrowserWindow, getParentWindow = null, session = null, shell = null,
} = {}) {
  let win = null;

  function resolveParent() {
    try {
      if (typeof getParentWindow !== 'function') return null;
      const parent = getParentWindow();
      if (parent && !parent.isDestroyed?.()) return parent;
    } catch (_) { /* 主窗口已关闭等场景：退化为独立窗口 */ }
    return null;
  }

  /** 授权专用 session：权限请求与权限检查一律拒绝（同一 partition 重复设置是幂等的） */
  function denyAllPermissionsOnAuthSession() {
    if (!session || typeof session.fromPartition !== 'function') return;
    const authSession = session.fromPartition(AUTH_SESSION_PARTITION);
    if (!authSession) return;
    if (typeof authSession.setPermissionRequestHandler === 'function') {
      authSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    }
    if (typeof authSession.setPermissionCheckHandler === 'function') {
      authSession.setPermissionCheckHandler(() => false);
    }
  }

  /** 弹窗改道：只外抛 https；file: / 自定义 scheme / javascript: 直接丢弃 */
  function redirectToSystemBrowser(rawUrl) {
    if (!isHttpsUrl(rawUrl) || !shell || typeof shell.openExternal !== 'function') return false;
    try {
      shell.openExternal(String(rawUrl).trim());
      return true;
    } catch (_) {
      return false;
    }
  }

  function hardenWindow(target) {
    if (typeof target.on === 'function') {
      target.on('page-title-updated', (event) => event.preventDefault());
    }
    const contents = target.webContents;
    if (!contents || typeof contents.on !== 'function') return;
    // Electron ≥33 起参数收进 event 对象（旧的位置参数仍会传入但已废弃）：两种形态都认
    const allowHttpsOnly = (event, url) => {
      const targetUrl = typeof url === 'string' && url ? url : String(event?.url || '');
      if (!isHttpsUrl(targetUrl)) event.preventDefault();
    };
    contents.on('will-navigate', allowHttpsOnly);
    contents.on('will-redirect', allowHttpsOnly);
    if (typeof contents.setWindowOpenHandler === 'function') {
      contents.setWindowOpenHandler(({ url } = {}) => {
        redirectToSystemBrowser(url);
        return { action: 'deny' };
      });
    }
  }

  function openCodebuddyAuthWindow(rawUrl) {
    if (!isCodebuddyAuthUrl(rawUrl)) return { ok: false, reason: 'untrusted_url' };
    const url = String(rawUrl).trim();
    if (win && !win.isDestroyed()) {
      try { win.loadURL(url); } catch (_) {}
      try {
        if (win.isMinimized()) win.restore();
        win.show();
        win.focus();
      } catch (_) {}
      return { ok: true, reused: true };
    }
    const parent = resolveParent();
    win = new BrowserWindow({
      width: 480,
      height: 640,
      title: AUTH_WINDOW_TITLE,
      autoHideMenuBar: true,
      // 主窗口的非模态子窗口（不设 modal，主窗口仍可操作）；无主窗口时退化为独立窗口
      ...(parent ? { parent } : {}),
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        // 独立内存 session：不与主窗口共享 cookie / 存储 / 权限授予
        partition: AUTH_SESSION_PARTITION,
      },
    });
    // 必须在 loadURL 之前挂好：页面加载后才有机会发起权限请求
    denyAllPermissionsOnAuthSession();
    win.setMenu(null);
    win.on('closed', () => { win = null; });
    hardenWindow(win);
    try { win.loadURL(url); } catch (_) { /* loadURL 异步；失败时窗口自显错误页 */ }
    win.show();
    return { ok: true, reused: false };
  }

  function closeCodebuddyAuthWindow() {
    try {
      if (win && !win.isDestroyed()) win.close();
    } catch (_) {}
    win = null;
  }

  return { openCodebuddyAuthWindow, closeCodebuddyAuthWindow };
}

module.exports = {
  isCodebuddyAuthUrl,
  createCodebuddyAuthWindowOpener,
  AUTH_HOST_EXACT,
  AUTH_HOST_SUFFIXES,
  AUTH_SESSION_PARTITION,
};
