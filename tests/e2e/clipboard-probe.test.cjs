'use strict';

/**
 * 剪贴板可读性探测（tests/e2e/clipboard-probe.cjs）的决策逻辑守卫。
 *
 * 用注入的假 execFile 覆盖每一条分支，不依赖机器此刻是锁屏还是解锁：
 *   - 读得到（无论 LogonUI 在不在）→ readable，调用方不跳过；
 *   - 连续读不到 → unreadable，带上异常类型名与 LogonUI 状态供调用方写原因；
 *   - 第一次读不到、之后读得到 → readable（短暂占用靠重试消化）；
 *   - 探测出错或输出不认识 → error，调用方不跳过（不能用 skip 掩盖）；
 *   - 非 Windows → not-probed，且不调用 PowerShell。
 * 同时锁住探测脚本本身：只把“能不能读”写进输出，不写剪贴板内容。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { probeClipboardReadability, probeClipboardOnce, PROBE_SCRIPT } = require('./clipboard-probe.cjs');

/** 依次返回给定结果；用完之后一直重复最后一个。结果为 Error 时模拟 execFile 回调失败。 */
function fakeExecFile(results) {
  let index = 0;
  const calls = [];
  const impl = (command, args, options, callback) => {
    calls.push({ command, args, options });
    const next = results[Math.min(index++, results.length - 1)];
    if (next instanceof Error) setImmediate(() => callback(next, '', ''));
    else setImmediate(() => callback(null, next, ''));
  };
  impl.calls = calls;
  return impl;
}

const readable = () => 'READABLE\r\nLOGONUI:0\r\n';
const locked = () => 'UNREADABLE:ExternalException\r\nLOGONUI:1\r\n';

test('probe script only reports readability: clipboard content is discarded and never written to output', () => {
  assert.match(PROBE_SCRIPT, /try \{ \$null = Get-Clipboard -Raw -ErrorAction Stop;/);
  const outputs = PROBE_SCRIPT.split('\n').filter(line => line.includes('Write-Output'));
  assert.equal(outputs.length, 3, '脚本只有三处输出：判定、异常类型名、LogonUI 状态');
  assert.match(outputs[0], /Write-Output 'READABLE'/);
  assert.match(outputs[1], /Write-Output \('UNREADABLE:' \+ \$_\.Exception\.GetType\(\)\.Name\)/);
  assert.match(outputs[2], /^Write-Output \('LOGONUI:' \+ /);
  // 读到的内容只进 $null：脚本里读剪贴板只此一处，且左侧就是 $null
  assert.equal((PROBE_SCRIPT.match(/Get-Clipboard/g) || []).length, 1);
  assert.match(PROBE_SCRIPT, /\$null = Get-Clipboard -Raw -ErrorAction Stop;/);
});

test('clipboard readable while unlocked: readable, PowerShell is asked once', async () => {
  const execFileImpl = fakeExecFile([readable()]);
  const result = await probeClipboardReadability({ execFileImpl, platform: 'win32', retryMs: 1 });
  assert.deepEqual(result, { state: 'readable' });
  assert.equal(execFileImpl.calls.length, 1);
  const [{ command, args, options }] = execFileImpl.calls;
  assert.equal(command, 'powershell.exe');
  assert.ok(args.includes('-NonInteractive') && args.includes('-EncodedCommand'));
  assert.deepEqual(options.stdio, ['ignore', 'pipe', 'ignore'], 'stderr 不采集，异常文本不会外泄');
});

test('clipboard readable while LogonUI happens to be running: still readable (no skip)', async () => {
  const result = await probeClipboardReadability({ execFileImpl: fakeExecFile(['READABLE\r\nLOGONUI:1\r\n']), platform: 'win32', retryMs: 1 });
  assert.deepEqual(result, { state: 'readable' });
});

test('clipboard unreadable every time (locked session): unreadable with the exception name and LogonUI state', async () => {
  const execFileImpl = fakeExecFile([locked()]);
  const result = await probeClipboardReadability({ execFileImpl, platform: 'win32', retryMs: 1 });
  assert.deepEqual(result, { state: 'unreadable', exception: 'ExternalException', logonUi: true });
  assert.equal(execFileImpl.calls.length, 3, '默认重试三次都读不到才判定');
});

test('clipboard unreadable without LogonUI: unreadable, and logonUi is false so the caller cannot claim "locked"', async () => {
  const result = await probeClipboardReadability({ execFileImpl: fakeExecFile(['UNREADABLE:ExternalException\r\nLOGONUI:0\r\n']), platform: 'win32', retryMs: 1 });
  assert.deepEqual(result, { state: 'unreadable', exception: 'ExternalException', logonUi: false });
});

test('briefly held by another process: the retry succeeds and the result is readable', async () => {
  const execFileImpl = fakeExecFile([locked(), readable()]);
  const result = await probeClipboardReadability({ execFileImpl, platform: 'win32', retryMs: 1 });
  assert.deepEqual(result, { state: 'readable' });
  assert.equal(execFileImpl.calls.length, 2);
});

test('probe itself fails (timeout / cannot start): error, never unreadable', async () => {
  const timeout = Object.assign(new Error('Command failed'), { killed: true });
  assert.deepEqual(await probeClipboardReadability({ execFileImpl: fakeExecFile([timeout]), platform: 'win32', retryMs: 1 }), { state: 'error', note: 'probe timed out' });
  const failed = Object.assign(new Error('Command failed'), { code: 1 });
  const result = await probeClipboardReadability({ execFileImpl: fakeExecFile([failed]), platform: 'win32', retryMs: 1 });
  assert.equal(result.state, 'error');
  assert.match(result.note, /probe exited with 1/);
});

test('probe output not recognised: error', async () => {
  assert.deepEqual(await probeClipboardOnce(fakeExecFile(['garbage\r\n'])), { state: 'error', note: 'probe output not recognised' });
  assert.deepEqual(await probeClipboardOnce(fakeExecFile([''])), { state: 'error', note: 'probe output not recognised' });
});

test('non-Windows: not probed and PowerShell is not started', async () => {
  const execFileImpl = fakeExecFile([readable()]);
  assert.deepEqual(await probeClipboardReadability({ execFileImpl, platform: 'darwin', retryMs: 1 }), { state: 'not-probed' });
  assert.equal(execFileImpl.calls.length, 0);
});
