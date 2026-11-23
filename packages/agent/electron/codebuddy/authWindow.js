'use strict';

/**
 * CodeBuddy 授权页应用内窗口（A.6 定案：「授权 URL 应用内 BrowserWindow 打开」）。
 *
 * - isCodebuddyAuthUrl：白名单域校验。该窗口无地址栏，不接受任意 URL（防钓鱼）；
 *   授权页域：copilot.tencent.com；SSO 端点域：*.tencent.com / *.codebuddy.cn。
 * - createCodebuddyAuthWindowOpener：依赖注入工厂。单例窗口——重复调用
 *   loadURL + show + focus；登录完成后由用户手动关闭（CLI 自行轮询握手，
 *   无可靠关闭时机信号，避免猜测）。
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

function createCodebuddyAuthWindowOpener({ BrowserWindow }) {
  let win = null;
  return function openCodebuddyAuthWindow(rawUrl) {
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
    win = new BrowserWindow({
      width: 480,
      height: 640,
      title: 'CodeBuddy 登录',
      autoHideMenuBar: true,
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
  };
}

module.exports = { isCodebuddyAuthUrl, createCodebuddyAuthWindowOpener, AUTH_HOST_EXACT, AUTH_HOST_SUFFIXES };
