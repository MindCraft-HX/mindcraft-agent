import assert from 'node:assert/strict'
import test from 'node:test'
import {
  TERMINAL_DOCK_EXPANDED_PREF,
  TERMINAL_DOCK_HEIGHT,
  TERMINAL_XTERM_THEMES,
  clampDockHeight,
  clampExpandedPref,
  computeDockVisibilityFactors,
  createDockRequestIdFactory,
  decideTerminalEntry,
  dockHeightFor,
  interpretControlResult,
  interpretEnsureResult,
  projectTerminalTabs,
  xtermThemeFor,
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

test('E 线 tab 投影：按 workspaceKey 过滤，只携带轻量字段，active 对齐 activeTerminalId', () => {
  const viewState = {
    terminals: [
      { terminalId: 't1', title: 'PowerShell', status: 'running', workspaceKey: 'cwd:d:/repo/a', cwd: 'D:/secret', output: 'leak' },
      { terminalId: 't2', title: 'PowerShell (2)', status: 'exited', workspaceKey: 'cwd:d:/repo/a' },
      { terminalId: 't3', title: 'PowerShell', status: 'running', workspaceKey: 'cwd:d:/repo/b' },
    ],
    activeTerminalId: 't3',
  }
  // 项目 A：只见 A 的两个会话，t3（B）被过滤；active 只对可见项生效
  assert.deepEqual(projectTerminalTabs(viewState, 'cwd:d:/repo/a'), [
    { terminalId: 't1', title: 'PowerShell', status: 'running', active: false },
    { terminalId: 't2', title: 'PowerShell (2)', status: 'exited', active: false },
  ])
  // 项目 B：只见 B 的会话且标记 active
  assert.deepEqual(projectTerminalTabs(viewState, 'cwd:d:/repo/b'), [
    { terminalId: 't3', title: 'PowerShell', status: 'running', active: true },
  ])
  // 无活动 workspace → 空（每项目独立终端：没有项目上下文就没有会话）
  assert.deepEqual(projectTerminalTabs(viewState), [])
  assert.deepEqual(projectTerminalTabs(viewState, ''), [])
  assert.deepEqual(projectTerminalTabs(null, 'cwd:d:/repo/a'), [])
  assert.deepEqual(projectTerminalTabs({ terminals: [{ title: 'no-id', workspaceKey: 'cwd:d:/repo/a' }] }, 'cwd:d:/repo/a'), [])
})

test('E 线 tab 投影：先按 workspace 过滤再钳 16 上限（切片在过滤之后）', () => {
  const terminals = []
  for (let i = 0; i < 17; i += 1) {
    terminals.push({ terminalId: `a${i}`, title: 'PowerShell', status: 'running', workspaceKey: 'cwd:d:/repo/a' })
  }
  for (let i = 0; i < 5; i += 1) {
    terminals.push({ terminalId: `b${i}`, title: 'PowerShell', status: 'running', workspaceKey: 'cwd:d:/repo/b' })
  }
  const viewState = { terminals, activeTerminalId: 'a0' }
  const tabsA = projectTerminalTabs(viewState, 'cwd:d:/repo/a')
  assert.equal(tabsA.length, 16, '同一项目 17 个会话钳到 16')
  // 若先全局 slice(0,16) 再 filter，b* 会被截掉——现在必须能看到全部 5 个 B 会话
  const tabsB = projectTerminalTabs(viewState, 'cwd:d:/repo/b')
  assert.equal(tabsB.length, 5, 'B 项目 5 个会话不被全局截断吞掉')
  assert.deepEqual(tabsB.map(t => t.terminalId), ['b0', 'b1', 'b2', 'b3', 'b4'])
})

test('高度钳制：非法值回落 collapsed，越界收敛到 MIN/MAX', () => {
  assert.equal(clampDockHeight(Number.NaN), TERMINAL_DOCK_HEIGHT.COLLAPSED)
  assert.equal(clampDockHeight('abc'), TERMINAL_DOCK_HEIGHT.COLLAPSED)
  assert.equal(clampDockHeight(10), TERMINAL_DOCK_HEIGHT.MIN)
  assert.equal(clampDockHeight(9999), TERMINAL_DOCK_HEIGHT.MAX)
  assert.equal(clampDockHeight(300), 300)
  assert.equal(dockHeightFor(false), TERMINAL_DOCK_HEIGHT.COLLAPSED)
})

test('展开高度偏好（T5，设计 8.1）：钳制对齐布局 schema 240–900/420，expanded 读取持久偏好', () => {
  assert.equal(clampExpandedPref(Number.NaN), TERMINAL_DOCK_EXPANDED_PREF.DEFAULT)
  assert.equal(clampExpandedPref(undefined), TERMINAL_DOCK_EXPANDED_PREF.DEFAULT)
  assert.equal(clampExpandedPref('abc'), TERMINAL_DOCK_EXPANDED_PREF.DEFAULT)
  assert.equal(clampExpandedPref(10), TERMINAL_DOCK_EXPANDED_PREF.MIN)
  assert.equal(clampExpandedPref(9999), TERMINAL_DOCK_EXPANDED_PREF.MAX)
  assert.equal(clampExpandedPref(512.6), 513)
  // 未保存偏好时展开 = 默认 420（不是旧的运行态常量 520）
  assert.equal(dockHeightFor(true), TERMINAL_DOCK_EXPANDED_PREF.DEFAULT)
  assert.equal(dockHeightFor(true, 600), 600)
  assert.equal(dockHeightFor(true, 99999), TERMINAL_DOCK_EXPANDED_PREF.MAX)
  assert.equal(dockHeightFor(false, 600), TERMINAL_DOCK_HEIGHT.COLLAPSED)
})

test('xterm 四主题映射（T5，设计 7.2）：四主题齐备，未知回落 dark，含基础色 + 16 色 ANSI 盘', () => {
  assert.deepEqual(Object.keys(TERMINAL_XTERM_THEMES).sort(), ['blue', 'brown', 'dark', 'light'])
  for (const name of ['dark', 'light', 'blue', 'brown']) {
    const theme = xtermThemeFor(name)
    assert.equal(typeof theme.background, 'string')
    assert.equal(typeof theme.foreground, 'string')
    assert.ok(theme.background.startsWith('#'))
    // 16 色 ANSI 盘齐备
    for (const key of ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
      'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite']) {
      assert.equal(typeof theme[key], 'string', `${name}.${key}`)
    }
  }
  assert.equal(xtermThemeFor('nope'), TERMINAL_XTERM_THEMES.dark)
  assert.equal(xtermThemeFor(undefined), TERMINAL_XTERM_THEMES.dark)
  // 冻结：渲染器不能意外改写共享主题对象
  assert.ok(Object.isFrozen(TERMINAL_XTERM_THEMES.dark))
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
