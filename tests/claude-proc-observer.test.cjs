'use strict';

/**
 * claudeProcObserver（beta.9 断流取证）单测：
 * 进程快照解析 + 日志落盘行为。exec 注入假实现，不真起 PowerShell。
 */

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')

const {
  observeClaudeProcesses,
  extractResumeUuid,
  normalizeProcs,
} = require('../packages/agent/electron/claudeProcObserver')
const { _setRunLifecycleLogPathForTest } = require('../packages/agent/electron/agentRunLifecycleLog')

const tempDirsToCleanup = []
function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-procobs-'))
  tempDirsToCleanup.push(dir)
  return dir
}
process.on('exit', () => {
  for (const dir of tempDirsToCleanup) {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch (_) {}
  }
})

function fakeExec(output, { error = null } = {}) {
  const calls = []
  const exec = (cmd, args, opts, cb) => {
    calls.push({ cmd, args })
    setImmediate(() => cb(error, output))
  }
  exec.calls = calls
  return exec
}

test('extractResumeUuid pulls the session uuid out of a real-style command line', () => {
  const cmd = 'C:\\npm\\claude.exe --output-format stream-json --input-format stream-json --permission-prompt-tool stdio --resume=0751ccf8-0213-43dd-b240-ee14710fe622 --verbose'
  assert.equal(extractResumeUuid(cmd), '0751ccf8-0213-43dd-b240-ee14710fe622')
  assert.equal(extractResumeUuid('claude.exe --resume=UPPER-CASE-1234-AAAAAAAAAAAAAAAAAAAA'), '',
    '非 uuid 形态不误报')
  assert.equal(extractResumeUuid(undefined), '')
  assert.equal(extractResumeUuid(null), '')
})

test('normalizeProcs handles single object, array, and empty', () => {
  const single = { ProcessId: 31856, WorkingSetSize: 366e6, CommandLine: 'claude.exe --resume=0751ccf8-0213-43dd-b240-ee14710fe622' }
  const out = normalizeProcs(single)
  assert.equal(out.length, 1)
  assert.equal(out[0].pid, 31856)
  assert.equal(out[0].mb, 349)
  assert.equal(out[0].resume, '0751ccf8-0213-43dd-b240-ee14710fe622')

  const arr = normalizeProcs([single, { ProcessId: 1, WorkingSetSize: 100 }])
  assert.equal(arr.length, 2)
  assert.equal(arr[1].resume, '')

  assert.deepEqual(normalizeProcs(null), [])
  assert.deepEqual(normalizeProcs([]), [])
})

test('observeClaudeProcesses logs claude:proc-observed with procs', async () => {
  const dir = makeTempDir()
  const logPath = path.join(dir, 'agent-run-lifecycle.log')
  _setRunLifecycleLogPathForTest(logPath)

  const exec = fakeExec(JSON.stringify({ ProcessId: 42, WorkingSetSize: 209715200, CommandLine: 'claude.exe --resume=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' }))
  const ok = await observeClaudeProcesses({ exec })
  assert.equal(ok, true)
  assert.equal(exec.calls.length, 1)
  assert.ok(exec.calls[0].args.join(' ').includes('claude.exe'), 'filters claude.exe only')

  const lines = fs.readFileSync(logPath, 'utf8').split('\n').filter(Boolean)
  assert.equal(lines.length, 1)
  const entry = JSON.parse(lines[0])
  assert.equal(entry.event, 'claude:proc-observed')
  assert.equal(entry.count, 1)
  assert.equal(entry.procs[0].pid, 42)
  assert.equal(entry.procs[0].mb, 200)
  assert.equal(entry.procs[0].resume, 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee')
})

test('observeClaudeProcesses stays silent when no claude.exe / powershell fails / bad json', async () => {
  const dir = makeTempDir()
  const logPath = path.join(dir, 'agent-run-lifecycle.log')
  _setRunLifecycleLogPathForTest(logPath)

  // 无进程：ConvertTo-Json 空输出
  assert.equal(await observeClaudeProcesses({ exec: fakeExec('') }), false)
  // PowerShell 报错且无输出
  assert.equal(await observeClaudeProcesses({ exec: fakeExec('', { error: new Error('ps missing') }) }), false)
  // 非 JSON 输出
  assert.equal(await observeClaudeProcesses({ exec: fakeExec('<garbage>') }), false)
  assert.equal(fs.existsSync(logPath), false, '失败路径绝不写日志、绝不抛错')

  // inflight 守卫：慢 exec 期间再调一次应直接跳过
  let release = null
  const slowExec = (cmd, args, opts, cb) => { release = () => cb(null, '[]') }
  const first = observeClaudeProcesses({ exec: slowExec })
  assert.equal(await observeClaudeProcesses({ exec: slowExec }), false, 'inflight 时跳过')
  release()
  assert.equal(await first, false)
})

test('observeClaudeProcesses recovers after inflight completes', async () => {
  const dir = makeTempDir()
  const logPath = path.join(dir, 'agent-run-lifecycle.log')
  _setRunLifecycleLogPathForTest(logPath)

  let release = null
  const slowExec = (cmd, args, opts, cb) => { release = () => cb(null, JSON.stringify([{ ProcessId: 7, WorkingSetSize: 1048576 }])) }
  const first = observeClaudeProcesses({ exec: slowExec })
  release()
  assert.equal(await first, true)

  // 上一轮已结束，新一轮照常执行
  assert.equal(await observeClaudeProcesses({ exec: fakeExec(JSON.stringify([{ ProcessId: 8, WorkingSetSize: 2097152 }])) }), true)
  const lines = fs.readFileSync(logPath, 'utf8').split('\n').filter(Boolean)
  assert.equal(lines.length, 2, '两轮各写一条')
  _setRunLifecycleLogPathForTest('')
})
