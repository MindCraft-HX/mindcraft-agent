'use strict';

/**
 * CodeBuddy CLI transport（参照 codex/cliTransport.js 模式）。
 *
 * P0 实测协议差异（docs/codebuddy-provider-plan.md 附录 A.3/A.4）落地点：
 * - prompt 经 stdin 传入（`-p` 无参数时从 stdin 读取，实测可行），
 *   避免长 prompt 撞 Windows 命令行长度限制。
 * - 鉴权经环境变量注入：CODEBUDDY_API_KEY / CODEBUDDY_BASE_URL（A.7）。
 * - 退出码恒 0：协议级错误不体现在 exitCode，靠 result.is_error + errors[]
 *   判定（A.4 决策①）。exitCode!==0 仅出现在 CLI 自身崩溃 → 此时抛错。
 * - abort：CLI 无优雅中止事件，taskkill /t /f 终止进程树后由调用方
 *   自构 turn_aborted 消息（A.4 决策⑤，与 codex terminateOwnedChild 同款）。
 * - run_mode 两档：'auto'（-y 跳过权限）与 'readonly'（无 -y，工具调用被
 *   tool_result is_error=true 拒绝，A.4 决策②）。
 * - resume：-r <sessionId>；session_id 从 system/init 事件回读绑定。
 * - 收尾有上限（独立验收 TR4/TR3）：result 送达后不再等 stdout 的 EOF；进程退不掉 /
 *   杀不掉也只等一小会儿（RESULT_EXIT_GRACE_MS 等三个常量），不让会话永远锁在「运行中」。
 */

const { execFile, spawn } = require('child_process');
const readline = require('readline');
const { maskCodebuddySecret, tailOfText } = require('./secretMask');

/**
 * CLI 崩溃时带进错误信息的 stderr 上限（字符）。取末尾：失败原因几乎总在最后几行，
 * 而调试输出可能有几千行，整段进 IPC 消息和面板状态文件没有意义
 */
const STDERR_TAIL_CHARS = 2000;
/** 不是合法 stream-json 的一行 stdout 带进错误信息的上限 */
const BAD_STDOUT_CHARS = 240;
/**
 * 收尾等待的上限（毫秒）。独立验收 TR4/TR3：此前 result 之后一直等 stdout 的 EOF 和进程退出，
 * 而后代进程继承了 stdout 写端 / 进程树杀不掉时这两件事永远不来，会话就一直锁在「运行中」
 * - RESULT_EXIT_GRACE_MS：result 已送达之后等根进程自己退出
 * - ABORT_DRAIN_MS：中止之后给已缓冲的事件排空，之后不再读 stdout
 * - ABORT_EXIT_GRACE_MS：中止之后等进程退出
 */
const RESULT_EXIT_GRACE_MS = 5000;
const ABORT_DRAIN_MS = 500;
const ABORT_EXIT_GRACE_MS = 2000;

function positiveMillis(value, fallback) {
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

/**
 * 最多等 promise 这么久。超时不算失败：调用方按「等不到就自己收尾」处理
 * @template T
 * @param {Promise<T>} promise
 * @param {number} ms
 * @returns {Promise<{ timedOut: boolean, value: T | undefined }>}
 */
function settleWithin(promise, ms) {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve({ timedOut: true, value: undefined }), ms);
    if (timer.unref) timer.unref();
    Promise.resolve(promise).then(
      value => { clearTimeout(timer); resolve({ timedOut: false, value }); },
      () => { clearTimeout(timer); resolve({ timedOut: false, value: undefined }); },
    );
  });
}

function isWindowsCommandShim(executablePath, platform = process.platform) {
  return platform === 'win32' && /\.(cmd|bat)$/i.test(String(executablePath || ''));
}

function terminateOwnedChild(child, { platform = process.platform, execFileImpl = execFile } = {}) {
  if (!child || child.exitCode !== null || child.killed) return false;
  if (platform === 'win32' && Number.isInteger(child.pid)) {
    execFileImpl('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true }, () => {});
    return true;
  }
  try { return child.kill('SIGTERM'); } catch (_) { return false; }
}

/**
 * spawn 失败的错误补上下文：cwd 不存在时 libuv 同样报 ENOENT，原始错误里
 * 只看得到可执行文件名，用户分不清是 CLI 没装还是项目目录没了。
 * 只带路径，不带 env（鉴权走 CODEBUDDY_API_KEY 环境变量，不得进入任何错误信息）。
 */
function describeSpawnFailure(error, { executablePath = '', workingDirectory = '' } = {}) {
  const reason = error instanceof Error ? error.message : String(error);
  const context = [`executable: ${executablePath || '(unknown)'}`];
  if (workingDirectory) context.push(`cwd: ${workingDirectory}`);
  const wrapped = new Error(`CodeBuddy CLI failed to start (${reason}; ${context.join(', ')})`, { cause: error });
  if (error && typeof error === 'object' && error.code) wrapped.code = error.code;
  return wrapped;
}

/**
 * run_mode 两档（A.4 决策②）：
 * - 'auto'：追加 -y（跳过权限确认；HIGH/CRITICAL 仍会询问，CLI 内部兜底）
 * - 'readonly'（默认）：不追加 -y，工具调用被 CLI 以 tool_result is_error 拒绝
 */
const PERMISSION_MODES = Object.freeze({
  AUTO: 'auto',
  READONLY: 'readonly',
});

function buildCodebuddyCliArgs({
  threadId = '',
  model = '',
  permissionMode = PERMISSION_MODES.READONLY,
  additionalDirectories = [],
  capabilities = null,
  inputFormat = '',
} = {}) {
  const args = ['-p', '--output-format', 'stream-json'];
  if (model) args.push('--model', model);
  // resume 必须在 prompt 之前；prompt 走 stdin，无位置参数
  if (threadId) args.push('-r', threadId);
  if (permissionMode === PERMISSION_MODES.AUTO) args.push('-y');
  const dirs = capabilities?.additionalDirectories !== false && Array.isArray(additionalDirectories)
    ? additionalDirectories
    : [];
  for (const directory of dirs) {
    if (directory) args.push('--add-dir', directory);
  }
  // 图片输入：stdin 走 CC 兼容 stream-json 用户消息（A.2 实测 image-stream）
  if (inputFormat) args.push('--input-format', inputFormat);
  return args;
}

/** AGENT_QUERY 的 images → CC 兼容 content blocks（image-stream.jsonl 形态） */
function toContentBlocks(input) {
  const parts = Array.isArray(input)
    ? input
    : [{ type: 'text', text: typeof input === 'string' ? input : '' }];
  const blocks = [];
  for (const part of parts) {
    if (!part || typeof part !== 'object') continue;
    if (part.type === 'text' && typeof part.text === 'string' && part.text) {
      blocks.push({ type: 'text', text: part.text });
    } else if (part.type === 'image' && part.source) {
      // source 已是 {type:'base64',media_type,data} 形态；防御性校验必填字段
      const { type, media_type: mediaType, data } = part.source;
      if (type === 'base64' && mediaType && data) {
        blocks.push({ type: 'image', source: { type: 'base64', media_type: mediaType, data } });
      }
    }
  }
  return blocks;
}

class CodebuddyCliThread {
  constructor(client, threadId, threadOptions = {}) {
    this.client = client;
    this.id = threadId || null;
    this.threadOptions = threadOptions;
    this.child = null;
    this.lines = null;
  }

  async runStreamed(input, { signal } = {}) {
    return { events: this.runStreamedInternal(input, { signal }) };
  }

  async *runStreamedInternal(input, { signal } = {}) {
    const blocks = toContentBlocks(input);
    const hasImages = blocks.some(block => block.type === 'image');
    const stdinPayload = hasImages
      ? `${JSON.stringify({
        type: 'user',
        message: { role: 'user', content: blocks },
      })}\n`
      : blocks.map(block => block.text).join('\n\n');
    const args = buildCodebuddyCliArgs({
      ...this.threadOptions,
      threadId: this.id || '',
      capabilities: this.client.capabilities,
      inputFormat: hasImages ? 'stream-json' : '',
    });
    const env = {
      ...this.client.env,
      ...(this.threadOptions.extraEnv && typeof this.threadOptions.extraEnv === 'object'
        ? this.threadOptions.extraEnv
        : null),
    };
    if (this.client.apiKey) env.CODEBUDDY_API_KEY = this.client.apiKey;
    if (this.client.baseUrl) env.CODEBUDDY_BASE_URL = this.client.baseUrl;
    const executable = this.client.executablePath;
    const useShim = isWindowsCommandShim(executable, this.client.platform);
    const command = useShim ? 'cmd.exe' : executable;
    const commandArgs = useShim ? ['/c', executable, ...args] : args;
    const child = this.client.spawn(command, commandArgs, {
      cwd: this.threadOptions.workingDirectory || undefined,
      env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child = child;
    let spawnError = null;
    let aborted = false;
    let abortKilled = false;
    let lines = null;
    let abortDrainTimer = null;
    /**
     * 不再等 stdout 的 EOF：关掉 readline（进行中的 for await 随之结束），流保持 flowing
     * 把后续输出直接丢弃。不 destroy 读端——后代进程（CLI 拉起的长驻命令）还攥着写端时，
     * 关掉管道会让它写出错；保持 flowing 既不攒内存也不会让它写堵塞
     */
    const stopReading = () => {
      try { lines?.close(); } catch (_) {}
      try { child.stdout?.resume?.(); } catch (_) {}
    };
    const abort = () => {
      aborted = true;
      abortKilled = terminateOwnedChild(child, { platform: this.client.platform, execFileImpl: this.client.execFile });
      // 进程树杀不掉 / 根进程已退而后代还攥着 stdout 写端时 EOF 永远不来：给一小段时间让
      // 已缓冲的事件排空，之后不再等（独立验收 TR3：否则这一轮永远收不了尾，会话一直「收尾中」）
      if (!abortDrainTimer) {
        abortDrainTimer = setTimeout(stopReading, positiveMillis(this.client.abortDrainMs, ABORT_DRAIN_MS));
        if (abortDrainTimer.unref) abortDrainTimer.unref();
      }
    };
    if (signal) {
      if (signal.aborted) abort();
      else signal.addEventListener('abort', abort, { once: true });
    }
    const stderrChunks = [];
    const onStderrData = chunk => stderrChunks.push(Buffer.from(chunk));
    child.stderr?.on('data', onStderrData);
    let settleExit = null;
    const exit = new Promise(resolve => { settleExit = resolve; });
    // spawn 失败（可执行文件缺失、cwd 被删/移走等）时 Node 只发 'error'、不发 'exit'：
    // 这里必须一并结束 exit promise，否则 await exit 永不返回、上层会话锁永不释放。
    // 用 on 而非 once：finally 里 terminateOwnedChild 的 kill 失败还会再发一次 'error'，
    // once 摘掉监听后那一次就成了主进程未捕获异常。
    child.on('error', error => {
      // 保留首个错误（spawn 根因）；后续的是清理阶段 kill 失败之类，不覆盖
      if (!spawnError) spawnError = error;
      settleExit({ code: null, signal: null });
    });
    child.once('exit', (code, exitSignal) => settleExit({ code, signal: exitSignal }));
    if (!child.stdin || !child.stdout) {
      abort();
      throw new Error('CodeBuddy CLI child process has no stdin/stdout');
    }
    // CLI 没读完 stdin 就退出时，写入端会异步 emit EPIPE/EOF；没有监听器就是未捕获异常。
    // 真正的失败经 stdout 关闭 + exit 事件走下面的正常错误链，这里只需吞掉写入端噪音。
    child.stdin.on('error', () => {});
    child.stdin.end(stdinPayload);
    lines = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    this.lines = lines;
    let consumedNormally = false;
    try {
      let sawResult = false;
      for await (const line of lines) {
        if (!String(line).trim()) continue;
        let event;
        try {
          event = JSON.parse(line);
        } catch (error) {
          // 独立验收 TR8：CLI 直接打到 stdout 的文本什么都有可能带（调试输出 / 配置回显），
          // 这条错误会原样进 system/error 消息——先打码
          throw new Error(`CodeBuddy CLI emitted non-JSON stdout: ${maskCodebuddySecret(String(line).slice(0, BAD_STDOUT_CHARS), this.client.apiKey)}`, { cause: error });
        }
        // 会话绑定：system/init 携带 session_id（A.2 事件 schema）
        if (event?.type === 'system' && event?.subtype === 'init' && event?.session_id) {
          this.id = event.session_id;
        }
        yield event;
        // result 是每轮的最后一个事件（A.2：每轮必以 result 收尾）：交给调用方之后不再读 stdout
        if (event?.type === 'result') {
          sawResult = true;
          break;
        }
      }
      // 独立验收 TR4：result 之后不等 stdout 的 EOF。后代进程（auto 模式下拉起的长驻命令等）
      // 继承了 stdout 写端，根进程也常常要等它们结束才退——等下去这一轮就一直「运行中」，
      // 直到 10 分钟空闲超时才被当成挂死收掉，而回答其实早就完整送达了。所以 result 之后
      // 只等根进程自己退出一小会儿；等不到就收掉进程树，按 result 正常收尾。
      // 独立验收 TR3：中止之后同理——进程杀不掉也不能让会话永远锁着。
      // 没等到 result 输出就断了的情况也一样有上限，并且如实报出来。
      const exitGraceMs = positiveMillis(this.client.resultExitGraceMs, RESULT_EXIT_GRACE_MS);
      const exitedOnItsOwn = { code: 0, signal: null };
      let settled;
      // 进程是被我们收掉的：之后的退出码不是 CLI 自己的状态，不能当崩溃报
      let forcedFinish = abortKilled;
      if (sawResult) {
        stopReading();
        settled = await settleWithin(exit, exitGraceMs);
        if (settled.timedOut) {
          terminateOwnedChild(child, { platform: this.client.platform, execFileImpl: this.client.execFile });
          forcedFinish = true;
          settled = { timedOut: false, value: exitedOnItsOwn };
        }
      } else if (aborted || signal?.aborted) {
        settled = await settleWithin(exit, positiveMillis(this.client.abortExitGraceMs, ABORT_EXIT_GRACE_MS));
        if (settled.timedOut) {
          forcedFinish = true;
          settled = { timedOut: false, value: exitedOnItsOwn };
        }
      } else {
        settled = await settleWithin(exit, exitGraceMs);
        if (settled.timedOut) {
          // finally 里会收掉进程树；这里只负责把「没等到 result 也没退出」如实报出来
          throw new Error(`CodeBuddy CLI did not exit within ${exitGraceMs}ms after its output ended without a result (process tree terminated)`);
        }
      }
      const result = settled.value;
      if (spawnError) throw describeSpawnFailure(spawnError, {
        executablePath: this.client.executablePath,
        workingDirectory: this.threadOptions.workingDirectory,
      });
      // result 已经送达就不算中止：之后的「停止」/ 超时对这一轮没有意义（回答是完整的）
      if (!sawResult && (aborted || signal?.aborted)) {
        const error = new Error('The operation was aborted');
        error.name = 'AbortError';
        throw error;
      }
      // A.4 决策①：CBC 退出码恒 0，协议错误靠 result.is_error（transform 层）。
      // 非零退出码只在 CLI 自身崩溃（node 异常等）时出现。
      if ((result.code !== 0 || result.signal) && !forcedFinish) {
        const detail = result.signal ? `signal ${result.signal}` : `code ${result.code ?? 1}`;
        // 独立验收 TR8：stderr 原文会进 system/error 消息并落到面板状态文件。
        // 网关回显的鉴权头、调试输出里的环境变量都在这里——只留末尾一段，并且打码
        const stderrText = tailOfText(
          maskCodebuddySecret(Buffer.concat(stderrChunks).toString('utf8'), this.client.apiKey),
          STDERR_TAIL_CHARS,
        );
        throw new Error(`CodeBuddy CLI exited with ${detail}: ${stderrText}`);
      }
      consumedNormally = true;
    } finally {
      if (abortDrainTimer) clearTimeout(abortDrainTimer);
      lines.close();
      if (signal) signal.removeEventListener('abort', abort);
      // 这一轮不再消费输出：摘掉攒 stderr 的监听，读端保持 flowing 直接丢弃（同 stopReading，
      // 不 destroy）。否则后代进程活着多久，stderrChunks 就攒多久
      child.stderr?.removeListener?.('data', onStderrData);
      try { child.stdout?.resume?.(); } catch (_) {}
      try { child.stderr?.resume?.(); } catch (_) {}
      // Parser/stream failures must not leave a child writing an unobserved
      // transcript after MindCraft has released its iterator.
      if (!consumedNormally && child.exitCode === null && !child.killed) {
        terminateOwnedChild(child, { platform: this.client.platform, execFileImpl: this.client.execFile });
      }
      this.child = null;
      this.lines = null;
    }
  }

  forceCloseAfterTerminal() {
    if (!this.child) return false;
    const child = this.child;
    const terminated = terminateOwnedChild(child, { platform: this.client.platform, execFileImpl: this.client.execFile });
    // A descendant can inherit stdout after the root process has already
    // exited. Closing this run's read side releases the iterator even when the
    // old root PID can no longer be targeted by taskkill.
    let readSideClosed = false;
    try {
      if (this.lines) {
        this.lines.close();
        readSideClosed = true;
      }
      if (child.stdout && !child.stdout.destroyed) {
        child.stdout.destroy();
        readSideClosed = true;
      }
    } catch (_) {}
    return terminated || readSideClosed;
  }

  cancel() {
    terminateOwnedChild(this.child, { platform: this.client.platform, execFileImpl: this.client.execFile });
  }

  stop() {
    this.cancel();
  }
}

class CodebuddyCliClient {
  constructor({
    executablePath,
    apiKey = '',
    baseUrl = '',
    capabilities = null,
    env = process.env,
    spawnImpl = spawn,
    execFileImpl = execFile,
    platform = process.platform,
    resultExitGraceMs = RESULT_EXIT_GRACE_MS,
    abortDrainMs = ABORT_DRAIN_MS,
    abortExitGraceMs = ABORT_EXIT_GRACE_MS,
  } = {}) {
    if (!executablePath) throw new Error('CodeBuddy CLI executable path is required');
    this.executablePath = executablePath;
    this.apiKey = apiKey;
    this.baseUrl = baseUrl;
    this.capabilities = capabilities;
    this.env = { ...env };
    this.spawn = spawnImpl;
    this.execFile = execFileImpl;
    this.platform = platform;
    // 收尾等待上限（见 cliTransport 顶部三个常量的说明）；非有限数 / 负数回落默认值
    this.resultExitGraceMs = positiveMillis(resultExitGraceMs, RESULT_EXIT_GRACE_MS);
    this.abortDrainMs = positiveMillis(abortDrainMs, ABORT_DRAIN_MS);
    this.abortExitGraceMs = positiveMillis(abortExitGraceMs, ABORT_EXIT_GRACE_MS);
  }

  startThread(options = {}) {
    return new CodebuddyCliThread(this, '', options);
  }

  resumeThread(id, options = {}) {
    return new CodebuddyCliThread(this, id, options);
  }
}

module.exports = {
  CodebuddyCliClient,
  CodebuddyCliThread,
  buildCodebuddyCliArgs,
  toContentBlocks,
  isWindowsCommandShim,
  terminateOwnedChild,
  describeSpawnFailure,
  PERMISSION_MODES,
};
