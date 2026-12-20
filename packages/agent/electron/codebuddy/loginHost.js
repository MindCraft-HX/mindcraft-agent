'use strict';

/**
 * In-App Login 进程托管（P2 一等特性；A.6 定案实现路径）。
 *
 * 职责：node-pty 托管交互式 `codebuddy` TUI → loginStreamParser 状态机提取
 * 授权 URL → 推送给渲染端渲染二维码 → 检测登录成功 → 关闭进程。
 *
 * 关键实测事实（A.6，CLI v2.185.0 win32 ConPTY）：
 * - TUI 只在真 TTY 渲染，spawn+pipe 零输出 → 必须 pty。
 * - 启动先弹文件夹信任对话框 → 需回车确认。
 * - `/login` 与 `\r` 分开发送 + 重试（login-standalone.mjs 实证时序稳定）。
 * - 登录成功检测（按优先级）：① TUI 成功文案 ② local_storage 出现含
 *   userId 的大 entry（d43e9699 形态）③（探活，见 probeCodebuddyLoginChannel）
 *   `init.apiKeySource === 'copilot.tencent.com'`。
 *
 * 可测性：pty 创建 / 登录态存储检测 / 延时全部依赖注入，状态机单测不依赖
 * 真实 pty 与真实扫码（mock 登录输出驱动）。
 */

const { createLoginStreamParser, LOGIN_STATES } = require('./loginStreamParser');

const LOGIN_HOST_STATES = Object.freeze({
  IDLE: 'idle',
  STARTING: 'starting',
  NEGOTIATING: 'negotiating', // 信任对话框确认 + /login 重试
  URL_READY: 'url-ready', // 授权 URL 已提取，等待扫码
  LOGGED_IN: 'logged-in',
  CANCELLED: 'cancelled',
  FAILED: 'failed',
  EXITED: 'exited', // pty 进程退出（终态后的清理态）
});

/** ① 成功文案信号：CLI 版本可能中英文混合，宽松匹配 + 可注入覆盖 */
const DEFAULT_SUCCESS_PATTERN = /(login\s+(?:was\s+)?success(?:ful)?|logged\s+in|already\s+logged\s+in|登录成功|登陆成功)/i;

/**
 * 否定形态（"not logged in" / "never logged in" / "isn't logged in"）：未登录的 CLI 恰恰会打印
 * 这类提示，不先剔除就会被 DEFAULT_SUCCESS_PATTERN 里的 `logged\s+in` 误判成登录成功。
 */
const NEGATED_LOGIN_PHRASE = /(?:\bnot\b|\bnever\b|n't)\s+(?:(?:yet|been)\s+)?logged[\s-]*in\b/gi;

/** 裸文本（剥离 ANSI 转义 + 块元素）用于 ① 成功文案匹配 */
function stripAnsi(text) {
  return String(text || '')
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ' ')
    .replace(/[▀-▟⠀-⣿]/g, ' ');
}

/** ① 信号判定：否定短语先剔除再匹配成功文案 */
function isLoginSuccessText(rawText, pattern = DEFAULT_SUCCESS_PATTERN) {
  if (!pattern || typeof pattern.test !== 'function') return false;
  return pattern.test(stripAnsi(rawText).replace(NEGATED_LOGIN_PHRASE, ' '));
}

const DEFAULTS = {
  trustSettleDelayMs: 1200, // 首块输出后等待 TUI 稳定（信任对话框渲染）
  loginRetryDelayMs: 800, // /login 重试间隔
  maxLoginRetries: 5, // A.6：重试 5 次时序稳定
  storagePollIntervalMs: 1500, // ② local_storage 轮询间隔
  storagePollTimeoutMs: 5 * 60 * 1000, // URL 就绪后最长等待扫码 5 分钟
};

/**
 * @param {object} options
 * @param {string} options.executablePath
 * @param {string} [options.cwd]
 * @param {object} [options.env]
 * @param {(file:string,args:string[],opts:object)=>object} [options.spawnPty]
 *        pty 工厂（默认 node-pty spawn；测试注入 mock）。返回
 *        { write(data), kill(), pid, onData(cb), onExit(cb) }。
 * @param {() => string} [options.readLoginStorageFingerprint]
 *        登录标志 entry 的内容指纹（默认恒为 ''）。start() 在拉起 pty 之前取一次基线；
 *        ② 信号只在指纹相对基线「从无到有」或「内容变化」时成立——已登录机器上
 *        entry 本来就在，只看「存在与否」会在 URL 就绪后的第一个轮询周期误判成功。
 * @param {() => string} [options.readLoginStateFingerprint]
 *        更完整的登录态指纹（登录标志 + 扩展凭据落盘状态）。真实 CLI 在登录完成时
 *        可能只写/替换凭据文件而不改 local_storage 条目，此时只能靠这份指纹识别完成。
 *        未提供时退回 readLoginStorageFingerprint。
 * @param {() => boolean} [options.readLoggedInState]
 *        只读登录态判定（凭据 + 登录标志确认）。提供时要求「已登录为真」且相对基线
 *        发生变化（从 false→true，或指纹变化）才判定完成，避免把半途落盘误判成功。
 * @param {(ms:number) => Promise<void>} [options.delay]
 * @param {(state:string, payload?:object) => void} [options.onState]
 * @param {RegExp} [options.successPattern] TUI 成功文案（① 信号）
 * @param {number} [options.loginMethodIndex] 登录方式菜单选择（默认 0=中文站）
 */
function createCodebuddyLoginHost(options = {}) {
  const {
    executablePath,
    cwd,
    env,
    spawnPty,
    readLoginStorageFingerprint,
    readLoginStateFingerprint,
    readLoggedInState,
    delay = (ms) => new Promise(resolve => { setTimeout(resolve, ms); }),
    onState = () => {},
    successPattern = DEFAULT_SUCCESS_PATTERN,
    loginMethodIndex = 0,
  } = options;

  const cfg = { ...DEFAULTS, ...(options.timings || {}) };
  void loginMethodIndex; // loginStreamParser 内置 DEFAULT_LOGIN_METHOD_INDEX=0（中文站）
  const parser = createLoginStreamParser({
    onStateChange: (parserState, payload) => {
      if (parserState === LOGIN_STATES.METHOD_MENU) {
        const input = parser.nextInput();
        if (input) safePtyWrite(pty, input);
      }
      if (parserState === LOGIN_STATES.URL_READY) {
        setState(LOGIN_HOST_STATES.URL_READY, { authorizationUrl: payload?.authorizationUrl });
        // 基线刷新：URL 就绪之前用户还无从扫码，这段时间里的 local_storage / 凭据变化
        //（CLI 启动时的写入 / token 刷新）不能算作本次登录成功
        baselineFingerprint = readFingerprint();
        startStoragePolling();
        // URL 就绪后立即对账一次（覆盖「网络回调比 URL 渲染还快」或复用已落盘状态的情况）
        setTimeout(() => { reconcile(); }, 0);
      }
    },
  });

  let state = LOGIN_HOST_STATES.IDLE;
  let pty = null;
  let terminal = false; // 终态（logged-in/cancelled/failed/exited）标记
  let storagePollTimer = null;
  let storagePollDeadline = 0;
  let loginRetries = 0;
  let negotiateStopped = false;
  /** ② 信号基线：start() 拉起 pty 之前取；'' = 登录标志 entry 尚不存在 */
  let baselineFingerprint = '';
  /** 启动前是否已登录：已登录重登时不能仅凭「现在仍已登录」就判完成，必须看到指纹变化 */
  let baselineLoggedIn = false;
  /** ① 信号匹配用的裸文本尾巴（成功文案可能被 pty 分块切开） */
  let textTail = '';

  function readFingerprint() {
    try {
      const reader = readLoginStateFingerprint || readLoginStorageFingerprint;
      return reader ? String(reader() ?? '') : '';
    } catch (_) {
      return '';
    }
  }

  function readLoggedInNow() {
    if (typeof readLoggedInState !== 'function') return null;
    try {
      return readLoggedInState() === true;
    } catch (_) {
      return null;
    }
  }

  function setState(next, payload) {
    if (terminal && next !== LOGIN_HOST_STATES.EXITED) return;
    if (state === next) return;
    state = next;
    try { onState(next, payload || {}); } catch (_) {}
  }

  function finish(next, payload) {
    if (terminal) return;
    // 先推终态再置 terminal（setState 拦截已终结后的非 EXITED 迁移）
    setState(next, payload);
    terminal = true;
    negotiateStopped = true;
    stopStoragePolling();
    killPty();
    setState(LOGIN_HOST_STATES.EXITED);
  }

  function killPty() {
    if (!pty) return;
    try { pty.kill(); } catch (_) {}
    pty = null;
  }

  function safePtyWrite(target, data) {
    if (!target || terminal) return;
    try { target.write(data); } catch (_) {}
  }

  function handleData(chunk) {
    if (terminal) return;
    parser.write(String(chunk || ''));
    textTail = (textTail + stripAnsi(chunk)).slice(-512);
    if (isLoginSuccessText(textTail, successPattern)) {
      finish(LOGIN_HOST_STATES.LOGGED_IN, { signal: 'tui-text' });
    }
  }

  /**
   * ② 信号：URL 就绪后轮询 local_storage 大 entry（d43e9699 形态）。
   * 相对基线「从无到有」（基线为空）或「内容变化」才算数。
   */
  function loginStorageChangedSinceBaseline() {
    const current = readFingerprint();
    if (!baselineFingerprint) return Boolean(current);
    return current !== baselineFingerprint;
  }

  /**
   * 完成判定（只读）：
   * - 提供了 readLoggedInState 时，以「真正已登录」为准：从 false→true 或指纹变化均算完成；
   *   已登录重登（基线 true）则必须等到指纹变化（新凭据/新登录标志）。
   * - 未提供时保持旧契约：指纹相对基线变化即完成（兼容既有单测与调用）。
   */
  function completionSignal() {
    let changed = false;
    try { changed = loginStorageChangedSinceBaseline(); } catch (_) {}
    const loggedInNow = readLoggedInNow();
    if (loggedInNow === null) return changed ? 'local-storage' : '';
    if (!loggedInNow) return '';
    if (!baselineLoggedIn) return 'login-state';
    return changed ? 'login-state' : '';
  }

  /** 外部/轮询触发的即时对账：已满足完成条件则立刻结束登录中状态。 */
  function reconcile() {
    if (terminal || state !== LOGIN_HOST_STATES.URL_READY) return false;
    let signal = '';
    try { signal = completionSignal(); } catch (_) {}
    if (!signal) return false;
    finish(LOGIN_HOST_STATES.LOGGED_IN, { signal });
    return true;
  }

  function startStoragePolling() {
    if (storagePollTimer) return;
    storagePollDeadline = Date.now() + cfg.storagePollTimeoutMs;
    storagePollTimer = setInterval(() => {
      if (terminal) { stopStoragePolling(); return; }
      if (reconcile()) return;
      if (Date.now() > storagePollDeadline) {
        finish(LOGIN_HOST_STATES.FAILED, { reason: 'auth-wait-timeout' });
      }
    }, cfg.storagePollIntervalMs);
    if (storagePollTimer.unref) storagePollTimer.unref();
  }

  function stopStoragePolling() {
    if (storagePollTimer) {
      clearInterval(storagePollTimer);
      storagePollTimer = null;
    }
  }

  /** 信任对话框确认 + `/login` 分步发送重试（A.6 实证时序） */
  async function negotiateLogin() {
    await delay(cfg.trustSettleDelayMs);
    if (negotiateStopped || terminal) return;
    safePtyWrite(pty, '\r'); // 确认文件夹信任对话框
    while (!negotiateStopped && !terminal && loginRetries < cfg.maxLoginRetries) {
      loginRetries += 1;
      safePtyWrite(pty, '/login');
      await delay(cfg.loginRetryDelayMs / 2);
      safePtyWrite(pty, '\r');
      await delay(cfg.loginRetryDelayMs);
      if (parser.state !== LOGIN_STATES.DETECTING) return; // 菜单已出现
    }
    if (!terminal && parser.state === LOGIN_STATES.DETECTING) {
      finish(LOGIN_HOST_STATES.FAILED, { reason: 'login-menu-not-detected' });
    }
  }

  return {
    get state() { return state; },
    get authorizationUrl() { return parser.authorizationUrl; },

    async start() {
      if (!executablePath) throw new Error('CodeBuddy CLI executable path is required');
      if (state !== LOGIN_HOST_STATES.IDLE) throw new Error('login host already started');
      setState(LOGIN_HOST_STATES.STARTING);
      // ② 信号基线必须早于 pty 拉起：CLI 启动本身也可能写 local_storage
      baselineFingerprint = readFingerprint();
      baselineLoggedIn = readLoggedInNow() === true;
      let created;
      try {
        created = spawnPty
          ? spawnPty(executablePath, [], { name: 'xterm-256color', cwd, env, cols: 120, rows: 30 })
          : null;
        if (!created) throw new Error('pty factory unavailable');
      } catch (error) {
        finish(LOGIN_HOST_STATES.FAILED, { reason: 'pty-spawn-failed', error: error?.message || String(error) });
        return;
      }
      pty = created;
      if (typeof created.onData === 'function') created.onData(handleData);
      else if (created.on && typeof created.on === 'function') created.on('data', handleData);
      const onExit = () => {
        if (terminal) { setState(LOGIN_HOST_STATES.EXITED); return; }
        // 进程在登录完成后自行退出：先做一次完成对账，不要把成功报成 process-exited
        if (reconcile()) return;
        finish(LOGIN_HOST_STATES.FAILED, { reason: 'process-exited' });
      };
      if (typeof created.onExit === 'function') created.onExit(onExit);
      else if (created.on && typeof created.on === 'function') created.on('exit', onExit);

      setState(LOGIN_HOST_STATES.NEGOTIATING);
      negotiateLogin().catch(() => finish(LOGIN_HOST_STATES.FAILED, { reason: 'negotiate-error' }));
    },

    reconcile,

    cancel() {
      if (terminal || state === LOGIN_HOST_STATES.IDLE) return;
      finish(LOGIN_HOST_STATES.CANCELLED);
    },
  };
}

/** 退出登录（`/logout`）托管进程状态。 */
const LOGOUT_HOST_STATES = Object.freeze({
  IDLE: 'idle',
  STARTING: 'starting',
  NEGOTIATING: 'negotiating',
  WAITING: 'waiting',
  DONE: 'done',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
});

const DEFAULT_LOGOUT_TEXT_PATTERN = /(?:logged\s+out|signed\s+out|已退出(?:登录)?|退出登录成功|登出成功)/i;

/**
 * In-App Logout 托管（CLI 没有顶层 logout 命令，TUI 的 `/logout` 才会清理凭据）：
 * node-pty 拉起交互式 `codebuddy`，确认信任对话框后发送 `/logout`，轮询只读登录态
 * 直到CLI 写入 `.logged-out` 标记并使凭据失效。不直接改用户凭据文件。
 *
 * @param {object} options
 * @param {string} options.executablePath
 * @param {string} [options.cwd]
 * @param {object} [options.env]
 * @param {Function} options.spawnPty
 * @param {() => boolean} options.readLoggedInState 只读登录态；返回 false 表示已退出
 * @param {(state:string, payload?:object) => void} [options.onState]
 * @param {(ms:number) => Promise<void>} [options.delay]
 * @returns {{ start: () => Promise<{ok:boolean, reason?:string, state?:string, error?:string}>, cancel: () => void, get state(): string }}
 */
function createCodebuddyLogoutHost(options = {}) {
  const {
    executablePath,
    cwd,
    env,
    spawnPty,
    readLoggedInState = () => true,
    delay = (ms) => new Promise(resolve => { setTimeout(resolve, ms); }),
    onState = () => {},
    logoutTextPattern = DEFAULT_LOGOUT_TEXT_PATTERN,
  } = options;
  const cfg = {
    trustSettleDelayMs: 1200,
    retryDelayMs: 600,
    maxRetries: 3,
    pollIntervalMs: 350,
    timeoutMs: 20000,
    ...(options.timings || {}),
  };
  let pty = null;
  let state = LOGOUT_HOST_STATES.IDLE;
  let terminal = false;
  let exited = false;
  let outputTail = '';
  let resolveRun = null;
  let settled = false;

  function setState(next, payload = {}) {
    if (terminal) return;
    state = next;
    try { onState(next, payload); } catch (_) {}
  }

  function killPty() {
    if (!pty) return;
    try { pty.kill(); } catch (_) {}
    pty = null;
  }

  function settle(result) {
    if (settled) return;
    settled = true;
    terminal = true;
    killPty();
    const finish = resolveRun;
    resolveRun = null;
    if (finish) finish(result);
  }

  function finish(next, payload = {}) {
    if (terminal) return;
    state = next;
    try { onState(next, payload); } catch (_) {}
    const ok = next === LOGOUT_HOST_STATES.DONE;
    settle({
      ok,
      state: next,
      ...(ok ? {} : { reason: String(payload.reason || next), error: String(payload.error || '') }),
    });
  }

  function handleData(chunk) {
    if (terminal) return;
    outputTail = `${outputTail}${stripAnsi(chunk)}`.slice(-512);
    if (logoutTextPattern && logoutTextPattern.test(outputTail)) {
      // TUI 文案到达时不立刻判成功：以只读登录态为准（文案可能出现在旧输出重绘里）
      pollLoggedOutOnce();
    }
  }

  function pollLoggedOutOnce() {
    try {
      if (readLoggedInState() === false) {
        finish(LOGOUT_HOST_STATES.DONE);
        return true;
      }
    } catch (_) {}
    return false;
  }

  function cancel() {
    if (terminal) return;
    finish(LOGOUT_HOST_STATES.CANCELLED, { reason: 'user_cancelled' });
  }

  async function run() {
    if (!executablePath) {
      finish(LOGOUT_HOST_STATES.FAILED, { reason: 'cli_not_found' });
      return;
    }
    setState(LOGOUT_HOST_STATES.STARTING);
    try {
      const created = spawnPty
        ? spawnPty(executablePath, [], { name: 'xterm-256color', cwd, env, cols: 120, rows: 30 })
        : null;
      if (!created) throw new Error('pty factory unavailable');
      pty = created;
    } catch (error) {
      finish(LOGOUT_HOST_STATES.FAILED, { reason: 'pty-spawn-failed', error: error?.message || String(error) });
      return;
    }
    if (typeof pty.onData === 'function') pty.onData(handleData);
    else if (pty.on && typeof pty.on === 'function') pty.on('data', handleData);
    const onExit = () => {
      exited = true;
      if (terminal) return;
      if (pollLoggedOutOnce()) return;
      finish(LOGOUT_HOST_STATES.FAILED, { reason: 'process-exited' });
    };
    if (typeof pty.onExit === 'function') pty.onExit(onExit);
    else if (pty.on && typeof pty.on === 'function') pty.on('exit', onExit);

    setState(LOGOUT_HOST_STATES.NEGOTIATING);
    await delay(cfg.trustSettleDelayMs);
    if (terminal) return;
    try { pty?.write?.('\r'); } catch (_) {}
    await delay(cfg.retryDelayMs / 4);
    if (terminal) return;
    const write = (data) => { if (!terminal && pty) { try { pty.write(data); } catch (_) {} } };
    const deadline = Date.now() + cfg.timeoutMs;
    let retries = 0;
    setState(LOGOUT_HOST_STATES.WAITING);
    while (!terminal && Date.now() < deadline) {
      if (retries < cfg.maxRetries) {
        retries += 1;
        write('/logout');
        await delay(Math.min(120, cfg.retryDelayMs / 4));
        write('\r');
      }
      if (pollLoggedOutOnce()) return;
      if (exited && !terminal) {
        if (!pollLoggedOutOnce()) finish(LOGOUT_HOST_STATES.FAILED, { reason: 'process-exited' });
        return;
      }
      await delay(cfg.pollIntervalMs);
    }
    if (!terminal) {
      if (pollLoggedOutOnce()) return;
      finish(LOGOUT_HOST_STATES.FAILED, { reason: 'logout-timeout' });
    }
  }

  return {
    get state() { return state; },
    start() {
      if (terminal) return Promise.resolve({ ok: state === LOGOUT_HOST_STATES.DONE, state });
      if (resolveRun) return Promise.resolve({ ok: false, reason: 'already_running', state });
      return new Promise((resolve) => {
        resolveRun = resolve;
        run().catch((error) => {
          finish(LOGOUT_HOST_STATES.FAILED, { reason: 'logout-error', error: error?.message || String(error) });
        });
      });
    },
    cancel,
  };
}

/**
 * ③ 权威探活：`codebuddy -p` 的 init.apiKeySource 区分鉴权通道
 * （官方登录 = copilot.tencent.com；免登录 = www.codebuddy.ai，A.6/A.7）。
 * 设置页登录状态展示用；与登录托管进程互不依赖。
 * 注意：应用内登录状态已改读本地登录标志与凭据（见 codebuddy/loginStorage.js），
 * 不再在设置页启动一次真实的模型请求；此处保留给旧测试与诊断使用。
 */
async function probeCodebuddyLoginChannel({
  executablePath,
  apiKey = '',
  baseUrl = '',
  env = process.env,
  spawnImpl,
  timeoutMs = 20000,
  platform = process.platform,
} = {}) {
  const { spawn } = require('child_process');
  const readline = require('readline');
  const { isWindowsCommandShim } = require('./cliTransport');
  const { setEnvironmentKey } = require('../shared/envCredentials');
  const spawnFn = spawnImpl || spawn;
  const useShim = isWindowsCommandShim(executablePath, platform);
  const command = useShim ? 'cmd.exe' : executablePath;
  const args = useShim ? ['/c', executablePath, '-p', '--output-format', 'stream-json'] : ['-p', '--output-format', 'stream-json'];
  let probeEnv = setEnvironmentKey({ ...env }, 'CODEBUDDY_API_KEY', apiKey);
  probeEnv = setEnvironmentKey(probeEnv, 'CODEBUDDY_BASE_URL', baseUrl);

  return new Promise(resolve => {
    let settled = false;
    let child;
    const settle = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { if (child?.exitCode === null) child.kill(); } catch (_) {}
      resolve(result);
    };
    let timer = null;
    try {
      child = spawnFn(command, args, { env: probeEnv, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (error) {
      settle({ ok: false, error: error?.message || String(error) });
      return;
    }
    timer = setTimeout(() => settle({ ok: false, error: 'probe-timeout' }), timeoutMs);
    if (timer.unref) timer.unref();
    try { child.stdin?.end('ping'); } catch (_) {}
    const lines = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on('line', line => {
      const text = String(line || '').trim();
      if (!text) return;
      let event;
      try { event = JSON.parse(text); } catch (_) { return; }
      if (event?.type === 'system' && event.subtype === 'init') {
        const apiKeySource = String(event.apiKeySource || '');
        settle({
          ok: true,
          apiKeySource,
          official: apiKeySource === 'copilot.tencent.com',
          model: String(event.model || ''),
        });
      }
    });
    child.once('exit', () => settle({ ok: false, error: 'process-exited-before-init' }));
    child.once('error', error => settle({ ok: false, error: error?.message || String(error) }));
  });
}

module.exports = {
  LOGIN_HOST_STATES,
  LOGOUT_HOST_STATES,
  DEFAULT_SUCCESS_PATTERN,
  DEFAULT_LOGOUT_TEXT_PATTERN,
  isLoginSuccessText,
  createCodebuddyLoginHost,
  createCodebuddyLogoutHost,
  probeCodebuddyLoginChannel,
};
