import assert from 'node:assert/strict'
import test from 'node:test'
import {
  TERMINAL_DOCK_HEIGHT,
  clampDockHeight,
  computeDockVisibilityFactors,
  createDockRequestIdFactory,
  decideTerminalEntry,
  dockHeightFor,
  interpretControlResult,
  interpretEnsureResult,
  projectTerminalTabs,
} from '../src/workbench/terminal/terminalDockModel.mjs'

test('可见性因子：四因子 AND 语义，mode/picker/surface/document 各自独立翻转', () => {
  assert.deepEqual(
    computeDockVisibilityFactors({ surfaceVisible: true, documentVisible: true, mode: 'terminal', pickerOpen: false }),
    { hostVisible: true, windowVisible: true, terminalMode: true, unoccluded: true },
  )
  // chat 模式：terminalMode=false → main coordinator 隐藏 view（不销毁）
  assert.equal(computeDockVisibilityFactors({ surfaceVisible: true, mode: 'chat' }).terminalMode, false)
  // surface 被覆盖/隐藏
  assert.equal(computeDockVisibilityFactors({ surfaceVisible: false, mode: 'terminal' }).hostVisible, false)
  // picker 等弹层遮挡
  assert.equal(computeDockVisibilityFactors({ surfaceVisible: true, mode: 'terminal', pickerOpen: true }).unoccluded, false)
  // 窗口隐藏（托盘/最小化）
  assert.equal(computeDockVisibilityFactors({ surfaceVisible: true, mode: 'terminal', documentVisible: false }).windowVisible, false)
  // 缺省安全：全缺省 = 全隐藏（chat 模式 + 不可见 surface）
  const fallback = computeDockVisibilityFactors()
  assert.equal(fallback.terminalMode, false)
  assert.equal(fallback.hostVisible, false)
})

test('tab 投影：只携带轻量字段，active 标记对齐 activeTerminalId，坏结构防御', () => {
  const tabs = projectTerminalTabs({
    terminals: [
      { terminalId: 't1', title: 'repo: PowerShell', status: 'running', cwd: 'D:/secret', output: 'leak' },
      { terminalId: 't2', title: 'repo: PowerShell (2)', status: 'exited' },
    ],
    activeTerminalId: 't2',
  })
  assert.deepEqual(tabs, [
    { terminalId: 't1', title: 'repo: PowerShell', status: 'running', active: false },
    { terminalId: 't2', title: 'repo: PowerShell (2)', status: 'exited', active: true },
  ])
  assert.deepEqual(projectTerminalTabs(null), [])
  assert.deepEqual(projectTerminalTabs({ terminals: [{ title: 'no-id' }] }), [])
})

test('高度钳制：非法值回落 collapsed，越界收敛到 MIN/MAX', () => {
  assert.equal(clampDockHeight(Number.NaN), TERMINAL_DOCK_HEIGHT.COLLAPSED)
  assert.equal(clampDockHeight('abc'), TERMINAL_DOCK_HEIGHT.COLLAPSED)
  assert.equal(clampDockHeight(10), TERMINAL_DOCK_HEIGHT.MIN)
  assert.equal(clampDockHeight(9999), TERMINAL_DOCK_HEIGHT.MAX)
  assert.equal(clampDockHeight(300), 300)
  assert.equal(dockHeightFor(false), TERMINAL_DOCK_HEIGHT.COLLAPSED)
  assert.equal(dockHeightFor(true), TERMINAL_DOCK_HEIGHT.EXPANDED)
})

test('requestId 工厂：同毫秒内单调不重复，前缀透传', () => {
  const nextId = createDockRequestIdFactory({ now: () => 1000 })
  const first = nextId('term')
  const second = nextId('term')
  assert.notEqual(first, second)
  assert.ok(first.startsWith('term-'))
  assert.ok(second > first)
})

test('进入终端模式决策：未 ready 先 ensure，ready 无终端自动创建，有终端只显示', () => {
  assert.equal(decideTerminalEntry({ phase: 'idle', terminalCount: 0 }), 'ensure')
  assert.equal(decideTerminalEntry({ phase: 'ensuring', terminalCount: 3 }), 'ensure')
  assert.equal(decideTerminalEntry({ phase: 'error', terminalCount: 3 }), 'ensure')
  assert.equal(decideTerminalEntry({ phase: 'ready', terminalCount: 0 }), 'create')
  assert.equal(decideTerminalEntry({ phase: 'ready', terminalCount: 2 }), 'show')
})

test('ensure 应答解释：ready 携带整数 viewEpoch，loading/created 继续轮询，error 归一', () => {
  assert.deepEqual(interpretEnsureResult({ status: 'ready', viewEpoch: 3 }), { kind: 'ready', viewEpoch: 3 })
  assert.deepEqual(interpretEnsureResult({ status: 'loading' }), { kind: 'pending' })
  assert.deepEqual(interpretEnsureResult({ status: 'created' }), { kind: 'pending' })
  assert.deepEqual(interpretEnsureResult({ status: 'ready', viewEpoch: 'x' }), { kind: 'error', code: 'unknown', message: '' })
  assert.deepEqual(interpretEnsureResult({ status: 'error', code: 'role', message: 'denied' }), { kind: 'error', code: 'role', message: 'denied' })
  assert.deepEqual(interpretEnsureResult(null), { kind: 'error', code: 'no-response' })
})

test('控制面错误归一：error payload 提取 code/message，其余视为成功', () => {
  assert.deepEqual(interpretControlResult({ status: 'error', code: 'workspace-not-authorized', message: 'x' }),
    { ok: false, code: 'workspace-not-authorized', message: 'x' })
  assert.deepEqual(interpretControlResult({ status: 'granted' }), { ok: true })
  assert.deepEqual(interpretControlResult(undefined), { ok: true })
})
