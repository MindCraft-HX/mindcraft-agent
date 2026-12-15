'use strict';

/**
 * Parameterized stream-json child-process transport.
 *
 * Providers own argv/stdin/env construction, session binding, terminal-event
 * detection and exit validation. This module owns spawn, JSONL parsing,
 * cancellation, bounded finalization, process-tree cleanup and error masking.
 */

const { execFile, spawn } = require('child_process');
const readline = require('readline');
const { maskSecret, tailOfText } = require('./secretMask');
const { resolveExecutableCommand } = require('./cliEnvironment');

const STDERR_TAIL_CHARS = 2000;
const BAD_STDOUT_CHARS = 240;
const RESULT_EXIT_GRACE_MS = 5000;
const ABORT_DRAIN_MS = 500;
const ABORT_EXIT_GRACE_MS = 2000;

function positiveMillis(value, fallback) {
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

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
  return resolveExecutableCommand(executablePath, [], platform).isCmdShim;
}

function terminateOwnedChild(child, { platform = process.platform, execFileImpl = execFile } = {}) {
  if (!child || child.exitCode !== null || child.killed) return false;
  if (platform === 'win32' && Number.isInteger(child.pid)) {
    execFileImpl('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true }, () => {});
    return true;
  }
  try { return child.kill('SIGTERM'); } catch (_) { return false; }
}

function describeSpawnFailure(error, {
  displayName = 'CLI', executablePath = '', workingDirectory = '',
} = {}) {
  const reason = error instanceof Error ? error.message : String(error);
  const context = [`executable: ${executablePath || '(unknown)'}`];
  if (workingDirectory) context.push(`cwd: ${workingDirectory}`);
  const wrapped = new Error(`${displayName} failed to start (${reason}; ${context.join(', ')})`, { cause: error });
  if (error && typeof error === 'object' && error.code) wrapped.code = error.code;
  return wrapped;
}

class StreamJsonCliThread {
  constructor(client, threadId, threadOptions = {}) {
    this.client = client;
    this.id = threadId || null;
    this.threadOptions = threadOptions;
    this.child = null;
    this.lines = null;
    this.terminalCloseForced = false;
  }

  async runStreamed(input, { signal } = {}) {
    return { events: this.runStreamedInternal(input, { signal }) };
  }

  async *runStreamedInternal(input, { signal } = {}) {
    this.terminalCloseForced = false;
    const client = this.client;
    const prepared = client.prepareInput({
      input,
      threadId: this.id || '',
      threadOptions: this.threadOptions,
      client,
    });
    const executable = client.executablePath;
    const resolved = resolveExecutableCommand(executable, prepared.args, client.platform);
    const child = client.spawn(resolved.command, resolved.args, {
      cwd: this.threadOptions.workingDirectory || undefined,
      env: prepared.env || client.env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child = child;
    let spawnError = null;
    let aborted = false;
    let abortKilled = false;
    let lines = null;
    let abortDrainTimer = null;
    const secret = prepared.secret ?? client.secret;
    const maskError = text => client.maskError(text, secret);
    const terminate = () => terminateOwnedChild(child, {
      platform: client.platform, execFileImpl: client.execFile,
    });
    const stopReading = () => {
      try { lines?.close(); } catch (_) {}
      try { child.stdout?.resume?.(); } catch (_) {}
    };
    const abort = () => {
      aborted = true;
      abortKilled = terminate();
      if (!abortDrainTimer) {
        abortDrainTimer = setTimeout(stopReading, positiveMillis(client.abortDrainMs, ABORT_DRAIN_MS));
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
    child.on('error', error => {
      if (!spawnError) spawnError = error;
      settleExit({ code: null, signal: null });
    });
    child.once('exit', (code, exitSignal) => settleExit({ code, signal: exitSignal }));
    if (!child.stdin || !child.stdout) {
      abort();
      throw new Error(`${client.displayName} child process has no stdin/stdout`);
    }
    child.stdin.on('error', () => {});
    child.stdin.end(prepared.stdinPayload);
    lines = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    this.lines = lines;
    let consumedNormally = false;
    try {
      let sawTerminal = false;
      let terminalEvent = null;
      for await (const line of lines) {
        if (!String(line).trim()) continue;
        let event;
        try {
          event = JSON.parse(line);
        } catch (error) {
          throw new Error(`${client.displayName} emitted non-JSON stdout: ${maskError(String(line).slice(0, client.badStdoutChars))}`, { cause: error });
        }
        if (typeof client.onEvent === 'function') client.onEvent(event, this);
        yield event;
        if (client.stopOnTerminal && client.isTerminalEvent(event)) {
          sawTerminal = true;
          terminalEvent = event;
          break;
        }
      }
      const exitGraceMs = positiveMillis(client.resultExitGraceMs, RESULT_EXIT_GRACE_MS);
      const exitedOnItsOwn = { code: 0, signal: null };
      let settled;
      let forcedFinish = abortKilled || (client.terminalCloseSuppressesExitError && this.terminalCloseForced);
      if (sawTerminal) {
        stopReading();
        settled = await settleWithin(exit, exitGraceMs);
        if (settled.timedOut) {
          terminate();
          forcedFinish = true;
          settled = { timedOut: false, value: exitedOnItsOwn };
        }
      } else if (aborted || signal?.aborted) {
        settled = await settleWithin(exit, positiveMillis(client.abortExitGraceMs, ABORT_EXIT_GRACE_MS));
        if (settled.timedOut) {
          forcedFinish = true;
          settled = { timedOut: false, value: exitedOnItsOwn };
        }
      } else if (client.exitAfterEof === 'unbounded') {
        settled = { timedOut: false, value: await exit };
      } else {
        settled = await settleWithin(exit, exitGraceMs);
        if (settled.timedOut) {
          throw new Error(`${client.displayName} did not exit within ${exitGraceMs}ms after its output ended without a result (process tree terminated)`);
        }
      }
      const result = settled.value;
      if (spawnError) {
        throw describeSpawnFailure(spawnError, {
          displayName: client.displayName,
          executablePath: client.executablePath,
          workingDirectory: this.threadOptions.workingDirectory,
        });
      }
      if ((!sawTerminal || client.abortAfterTerminal) && (aborted || signal?.aborted)) {
        const error = new Error('The operation was aborted');
        error.name = 'AbortError';
        throw error;
      }
      const stderrText = () => tailOfText(
        maskError(Buffer.concat(stderrChunks).toString('utf8')),
        client.stderrTailChars,
      );
      if (typeof client.validateExit === 'function') {
        await client.validateExit({
          result,
          forcedFinish,
          sawTerminal,
          terminalEvent,
          stderrText: stderrText(),
          displayName: client.displayName,
        });
      } else if ((result.code !== 0 || result.signal) && !forcedFinish) {
        const detail = result.signal ? `signal ${result.signal}` : `code ${result.code ?? 1}`;
        throw new Error(`${client.displayName} exited with ${detail}: ${stderrText()}`);
      }
      consumedNormally = true;
    } finally {
      if (abortDrainTimer) clearTimeout(abortDrainTimer);
      lines.close();
      if (signal) signal.removeEventListener('abort', abort);
      child.stderr?.removeListener?.('data', onStderrData);
      try { child.stdout?.resume?.(); } catch (_) {}
      try { child.stderr?.resume?.(); } catch (_) {}
      if (!consumedNormally && child.exitCode === null && !child.killed) terminate();
      this.child = null;
      this.lines = null;
      this.terminalCloseForced = false;
    }
  }

  forceCloseAfterTerminal() {
    if (!this.child) return false;
    this.terminalCloseForced = true;
    const child = this.child;
    const terminated = terminateOwnedChild(child, {
      platform: this.client.platform, execFileImpl: this.client.execFile,
    });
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
    terminateOwnedChild(this.child, {
      platform: this.client.platform, execFileImpl: this.client.execFile,
    });
  }

  stop() {
    this.cancel();
  }
}

class StreamJsonCliClient {
  constructor({
    executablePath,
    displayName = 'CLI',
    env = process.env,
    secret = '',
    spawnImpl = spawn,
    execFileImpl = execFile,
    platform = process.platform,
    prepareInput,
    onEvent = null,
    isTerminalEvent = () => false,
    stopOnTerminal = true,
    abortAfterTerminal = false,
    terminalCloseSuppressesExitError = true,
    exitAfterEof = 'bounded',
    validateExit = null,
    maskError = maskSecret,
    resultExitGraceMs = RESULT_EXIT_GRACE_MS,
    abortDrainMs = ABORT_DRAIN_MS,
    abortExitGraceMs = ABORT_EXIT_GRACE_MS,
    stderrTailChars = STDERR_TAIL_CHARS,
    badStdoutChars = BAD_STDOUT_CHARS,
    threadFactory = null,
  } = {}) {
    if (!executablePath) throw new Error(`${displayName} executable path is required`);
    if (typeof prepareInput !== 'function') throw new Error('stream-json prepareInput is required');
    this.executablePath = executablePath;
    this.displayName = displayName;
    this.env = { ...env };
    this.secret = secret;
    this.spawn = spawnImpl;
    this.execFile = execFileImpl;
    this.platform = platform;
    this.prepareInput = prepareInput;
    this.onEvent = onEvent;
    this.isTerminalEvent = isTerminalEvent;
    this.stopOnTerminal = stopOnTerminal;
    this.abortAfterTerminal = abortAfterTerminal;
    this.terminalCloseSuppressesExitError = terminalCloseSuppressesExitError;
    this.exitAfterEof = exitAfterEof;
    this.validateExit = validateExit;
    this.maskError = maskError;
    this.resultExitGraceMs = positiveMillis(resultExitGraceMs, RESULT_EXIT_GRACE_MS);
    this.abortDrainMs = positiveMillis(abortDrainMs, ABORT_DRAIN_MS);
    this.abortExitGraceMs = positiveMillis(abortExitGraceMs, ABORT_EXIT_GRACE_MS);
    this.stderrTailChars = stderrTailChars;
    this.badStdoutChars = badStdoutChars;
    this.threadFactory = threadFactory || ((client, id, options) => new StreamJsonCliThread(client, id, options));
  }

  startThread(options = {}) {
    return this.threadFactory(this, '', options);
  }

  resumeThread(id, options = {}) {
    return this.threadFactory(this, id, options);
  }
}

module.exports = {
  StreamJsonCliClient,
  StreamJsonCliThread,
  isWindowsCommandShim,
  terminateOwnedChild,
  describeSpawnFailure,
  settleWithin,
  STDERR_TAIL_CHARS,
  BAD_STDOUT_CHARS,
  RESULT_EXIT_GRACE_MS,
  ABORT_DRAIN_MS,
  ABORT_EXIT_GRACE_MS,
};
