'use strict';

/**
 * Agent 运行生命周期取证日志（agentRunLifecycleLog）单测。
 *
 * 背景：2026-10-15 GT-HMI 会话"无声断流"——CLI 子进程消失，应用既无提示
 * 也无日志，事后无法判断。本模块是底线取证设施：始终开启（不随诊断开关）、
 * 单行 JSON、512KB×2 轮转、绝不抛错。
 */

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')

const {
  getRunLifecycleLogPath,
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

test('writes JSON lines with event, timestamp and fields; creates parent dir', () => {
  const dir = makeTempDir()
  const logPath = path.join(dir, 'logs', 'agent-run-lifecycle.log')
  _setRunLifecycleLogPathForTest(logPath)

  const ok = logRunLifecycleEvent('claude:run-end', {
    chatKey: 'chat-1', runId: 42, reason: 'interrupted', exitCode: 0,
    danglingToolUse: true, durationMs: 1234,
  })
  assert.equal(ok, true)
  assert.equal(fs.existsSync(logPath), true, 'parent dir + file created')

  const lines = readLogLines(logPath)
  assert.equal(lines.length, 1)
  const entry = JSON.parse(lines[0])
  assert.equal(entry.event, 'claude:run-end')
  assert.equal(entry.runId, 42)
  assert.equal(entry.reason, 'interrupted')
  assert.equal(entry.danglingToolUse, true)
  assert.equal(typeof entry.t, 'string')
  assert.ok(!Number.isNaN(Date.parse(entry.t)), 't is ISO timestamp')
})

test('always-on: writes even when diagnostics toggle is disabled (default off, no facade init)', () => {
  // 诊断开关默认关闭且未初始化 facade —— 生命周期日志必须照常写入
  const dir = makeTempDir()
  const logPath = path.join(dir, 'agent-run-lifecycle.log')
  _setRunLifecycleLogPathForTest(logPath)

  logRunLifecycleEvent('claude:handlers-ready', { pid: process.pid })
  assert.equal(readLogLines(logPath).length, 1)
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

  // 每条 ~1KB，写 700 条（> 512KB）触发轮转
  const chunk = 'x'.repeat(900)
  for (let i = 0; i < 700; i++) {
    logRunLifecycleEvent('claude:noise', { i, chunk })
  }
  const stat = fs.statSync(logPath)
  assert.ok(stat.size <= 512 * 1024 + 2048, `main file capped (size=${stat.size})`)
  assert.equal(fs.existsSync(`${logPath}.1`), true, 'rotated copy exists')
  const rotated = readLogLines(`${logPath}.1`)
  assert.ok(rotated.length > 0)
  const first = JSON.parse(rotated[0])
  assert.equal(first.event, 'claude:noise')
})

test('getRunLifecycleLogPath falls back to userData dir after clearing override', () => {
  _setRunLifecycleLogPathForTest('')
  const p = getRunLifecycleLogPath()
  assert.ok(p.endsWith(path.join('logs', 'agent-run-lifecycle.log')), `unexpected path: ${p}`)
})

// ── recordClaudeStderrChunk（beta.9：CLI stderr 尾巴捕获）──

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
  // 尾巴同样累积（run-end flush 用）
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
