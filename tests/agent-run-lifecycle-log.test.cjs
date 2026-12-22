'use strict';

/**
 * Agent 崩溃与异常黑匣子日志（agentRunLifecycleLog）单测。
 *
 * 验证清理 A 方案契约：
 *   1. 常规对话生命周期（run-start / stream-input / completed|aborted run-end / handlers-ready 等）0 磁盘写入；
 *   2. 仅进程崩溃、子进程异常退出、致命错误、非预期中断（interrupted/failed/control-broken/stderr-hot）落盘；
 *   3. 512KB × 2 轮转上限，永不抛错。
 */

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')

const {
  getRunLifecycleLogPath,
  shouldPersistLifecycleEvent,
  logRunLifecycleEvent,
  recordClaudeStderrChunk,
  _setRunLifecycleLogPathForTest,
} = require('../packages/agent/electron/agentRunLifecycleLog')

const tempDirsToCleanup = []
function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-lifecycle-'))
  tempDirsToCleanup.push(dir)
  return dir
}
process.on('exit', () => {
  for (const dir of tempDirsToCleanup) {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch (_) {}
  }
})

function readLogLines(logPath) {
  return fs.readFileSync(logPath, 'utf8').split('\n').filter(Boolean)
}

test('routine normal conversation events perform zero disk writes', () => {
  const dir = makeTempDir()
  const logPath = path.join(dir, 'logs', 'agent-run-lifecycle.log')
  _setRunLifecycleLogPathForTest(logPath)

  assert.equal(logRunLifecycleEvent('claude:handlers-ready', { pid: process.pid }), false)
  assert.equal(logRunLifecycleEvent('claude:run-start', { chatKey: 'chat-1', runId: 1 }), false)
  assert.equal(logRunLifecycleEvent('claude:stream-input', { chatKey: 'chat-1', runId: 1 }), false)
  assert.equal(logRunLifecycleEvent('claude:run-end', { chatKey: 'chat-1', runId: 1, reason: 'completed', exitCode: 0 }), false)
  assert.equal(logRunLifecycleEvent('claude:run-end', { chatKey: 'chat-1', runId: 2, reason: 'aborted', abortRequested: true, exitCode: 1 }), false)
  assert.equal(logRunLifecycleEvent('power:on-ac', {}), false)
  assert.equal(logRunLifecycleEvent('main:navigate-local-markdown', { doc: 'README.md' }), false)

  assert.equal(fs.existsSync(logPath), false, 'normal conversation events must not touch disk')
})

test('persists crash, child-process-gone, and abnormal run-end events as JSON lines', () => {
  const dir = makeTempDir()
  const logPath = path.join(dir, 'logs', 'agent-run-lifecycle.log')
  _setRunLifecycleLogPathForTest(logPath)

  const ok = logRunLifecycleEvent('claude:run-end', {
    chatKey: 'chat-1', runId: 42, reason: 'interrupted', exitCode: 0,
    danglingToolUse: true, durationMs: 1234,
  })
  assert.equal(ok, true)
  assert.equal(logRunLifecycleEvent('main:uncaught-exception', { name: 'Error', message: 'boom' }), true)
  assert.equal(logRunLifecycleEvent('main:child-process-gone', { type: 'GPU', reason: 'crashed', exitCode: 255 }), true)
  assert.equal(fs.existsSync(logPath), true, 'parent dir + file created on abnormal event')

  const lines = readLogLines(logPath)
  assert.equal(lines.length, 3)
  const entry = JSON.parse(lines[0])
  assert.equal(entry.event, 'claude:run-end')
  assert.equal(entry.runId, 42)
  assert.equal(entry.reason, 'interrupted')
  assert.equal(entry.danglingToolUse, true)
  assert.equal(typeof entry.t, 'string')
  assert.ok(!Number.isNaN(Date.parse(entry.t)), 't is ISO timestamp')
})

test('shouldPersistLifecycleEvent distinguishes fatal stderr-tail from benign stderr-tail', () => {
  assert.equal(shouldPersistLifecycleEvent('claude:stderr-tail', { abnormal: false, tail: 'DeprecationWarning: punycode' }), false)
  assert.equal(shouldPersistLifecycleEvent('claude:stderr-tail', { abnormal: true, tail: 'process died' }), true)
  assert.equal(shouldPersistLifecycleEvent('claude:stderr-tail', { abnormal: false, tail: 'FATAL ERROR: JavaScript heap out of memory' }), true)
})

test('never throws on non-serializable fields; returns false', () => {
  const dir = makeTempDir()
  const logPath = path.join(dir, 'agent-run-lifecycle.log')
  _setRunLifecycleLogPathForTest(logPath)

  const circular = {}
  circular.self = circular
  let threw = false
  let result = true
  try {
    result = logRunLifecycleEvent('claude:run-error', { err: circular })
  } catch (_) {
    threw = true
  }
  assert.equal(threw, false, 'must not throw')
  assert.equal(result, false, 'returns false on serialize failure')
})

test('rotates after exceeding 512KB (main file capped, .1 keeps history)', () => {
  const dir = makeTempDir()
  const logPath = path.join(dir, 'agent-run-lifecycle.log')
  _setRunLifecycleLogPathForTest(logPath)

  const chunk = 'x'.repeat(900)
  for (let i = 0; i < 700; i++) {
    logRunLifecycleEvent('claude:run-error', { i, chunk })
  }
  const stat = fs.statSync(logPath)
  assert.ok(stat.size <= 512 * 1024 + 2048, `main file capped (size=${stat.size})`)
  assert.equal(fs.existsSync(`${logPath}.1`), true, 'rotated copy exists')
  const rotated = readLogLines(`${logPath}.1`)
  assert.ok(rotated.length > 0)
  const first = JSON.parse(rotated[0])
  assert.equal(first.event, 'claude:run-error')
})

test('getRunLifecycleLogPath falls back to userData dir after clearing override', () => {
  _setRunLifecycleLogPathForTest('')
  const p = getRunLifecycleLogPath()
  assert.ok(p.endsWith(path.join('logs', 'agent-run-lifecycle.log')), `unexpected path: ${p}`)
})

test('recordClaudeStderrChunk accumulates tail and counts chunks; benign text not logged immediately', () => {
  const dir = makeTempDir()
  _setRunLifecycleLogPathForTest(path.join(dir, 'agent-run-lifecycle.log'))

  const state = {}
  recordClaudeStderrChunk(state, 'some deprecation warning\n')
  recordClaudeStderrChunk(state, 'another benign line\n')

  assert.equal(state.stderrTail, 'some deprecation warning\nanother benign line\n')
  assert.equal(state.stderrChunks, 2)
  assert.equal(fs.existsSync(path.join(dir, 'agent-run-lifecycle.log')), false,
    'benign stderr must not spam the lifecycle log')
})

test('recordClaudeStderrChunk writes claude:stderr-hot immediately on fatal pattern', () => {
  const dir = makeTempDir()
  const logPath = path.join(dir, 'agent-run-lifecycle.log')
  _setRunLifecycleLogPathForTest(logPath)

  const state = {}
  recordClaudeStderrChunk(state, '<— Last few GCs —>\nFATAL ERROR: Reached heap limit - JavaScript heap out of memory\n', {
    chatKey: 'chat-9', runId: 7,
  })

  const lines = readLogLines(logPath)
  assert.equal(lines.length, 1)
  const entry = JSON.parse(lines[0])
  assert.equal(entry.event, 'claude:stderr-hot')
  assert.equal(entry.chatKey, 'chat-9')
  assert.equal(entry.runId, 7)
  assert.ok(entry.excerpt.includes('heap'), `excerpt keeps the fatal text: ${entry.excerpt}`)
  assert.ok(state.stderrTail.includes('FATAL ERROR'))
})

test('recordClaudeStderrChunk caps tail buffer at 8KB (keeps the newest part)', () => {
  const dir = makeTempDir()
  _setRunLifecycleLogPathForTest(path.join(dir, 'agent-run-lifecycle.log'))

  const state = {}
  const block = 'x'.repeat(1024)
  for (let i = 0; i < 12; i++) recordClaudeStderrChunk(state, block)
  assert.ok(state.stderrTail.length <= 8 * 1024, `tail capped: ${state.stderrTail.length}`)
  assert.equal(state.stderrChunks, 12, 'chunk count keeps total, not capped')
  assert.equal(state.stderrTail, block.repeat(8), 'kept the newest 8KB')
})
