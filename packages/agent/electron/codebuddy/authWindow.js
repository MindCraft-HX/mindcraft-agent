'use strict';

/**
 * CodeBuddy 授权页应用内窗口（A.6 定案：「授权 URL 应用内 BrowserWindow 打开」）。
 *
 * - isCodebuddyAuthUrl：白名单域校验。该窗口无地址栏，不接受任意 URL（防钓鱼）；
 *   授权页域：copilot.tencent.com；SSO 端点域：*.tencent.com / *.codebuddy.cn。
 * - createCodebuddyAuthWindowOpener：依赖注入工厂。单例窗口——重复调用
 *   loadURL + show + focus；parent 注入（主窗口非模态子窗口，主窗口仍可操作）；
 *   closeAuthWindow 供登录成功信号自动关闭（用户无需手动关）。
 */

const AUTH_HOST_EXACT = ['copilot.tencent.com'];
const AUTH_HOST_SUFFIXES = ['.tencent.com', '.codebuddy.cn'];

function isCodebuddyAuthUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return false;
  let parsed;
  try {
    parsed = new URL(String(raw).trim());
  } catch (_) {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  const host = String(parsed.hostname || '').toLowerCase();
  return AUTH_HOST_EXACT.includes(host)
    || AUTH_HOST_SUFFIXES.some((sfx) => host.endsWith(sfx) && host.length > sfx.length);
}

function createCodebuddyAuthWindowOpener({ BrowserWindow, getParentWindow = null } = {}) {
  let win = null;

  function resolveParent() {
    try {
      if (typeof getParentWindow !== 'function') return null;
      const parent = getParentWindow();
      if (parent && !parent.isDestroyed?.()) return parent;
    } catch (_) { /* 主窗口已关闭等场景：退化为独立窗口 */ }
    return null;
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
      title: 'CodeBuddy 登录',
      autoHideMenuBar: true,
      // 主窗口的非模态子窗口（不设 modal，主窗口仍可操作）；无主窗口时退化为独立窗口
      ...(parent ? { parent } : {}),
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    win.setMenu(null);
    win.on('closed', () => { win = null; });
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

module.exports = { isCodebuddyAuthUrl, createCodebuddyAuthWindowOpener, AUTH_HOST_EXACT, AUTH_HOST_SUFFIXES };
