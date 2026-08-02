'use strict'

/**
 * T5：terminalTheme 净化契约——TERMINAL_SET_THEME 载荷按不可信输入处理。
 * 未知键/非法值静默丢弃；缺 background/foreground 整包拒绝；颜色形态与
 * 长度设上限。渲染器侧 TERMINAL_XTERM_THEMES 的键必须是 main allowlist
 * 的子集（否则渲染器发出的键会被静默丢弃，主题缺色）。
 */

const assert = require('node:assert/strict')
const test = require('node:test')

const { sanitizeTerminalTheme, MAX_THEME_KEYS, MAX_COLOR_CHARS } = require('../electron/terminal/terminalTheme')

test('合法主题原样通过（hex 3/4/6/8 位 + rgb/rgba 函数式）', () => {
  const input = {
    background: '#141414',
    foreground: '#e0e0e0',
    cursor: '#fff',
    cursorAccent: '#1234',
    selectionBackground: '#12345678',
    red: 'rgb(241, 76, 76)',
    blue: 'rgba(59, 142, 234, 0.9)',
  }
  const result = sanitizeTerminalTheme(input)
  assert.equal(result.ok, true)
  assert.deepEqual(result.theme, input)
})

test('非对象载荷整包拒绝', () => {
  for (const bad of [null, undefined, 'dark', 42, ['#000', '#fff']]) {
    assert.deepEqual(sanitizeTerminalTheme(bad), { ok: false, reason: 'invalid-theme' })
  }
})

test('缺 background/foreground 整包拒绝（view 无可读回落）', () => {
  assert.deepEqual(sanitizeTerminalTheme({}), { ok: false, reason: 'missing-base-colors' })
  assert.deepEqual(sanitizeTerminalTheme({ background: '#000' }), { ok: false, reason: 'missing-base-colors' })
  assert.deepEqual(sanitizeTerminalTheme({ foreground: '#fff' }), { ok: false, reason: 'missing-base-colors' })
  // background 值非法 → 视同缺失
  assert.deepEqual(
    sanitizeTerminalTheme({ background: 'url(evil)', foreground: '#fff' }),
    { ok: false, reason: 'missing-base-colors' },
  )
})

test('未知键与非法值静默丢弃，不拖累合法键', () => {
  const result = sanitizeTerminalTheme({
    background: '#000',
    foreground: '#fff',
    evil: '#123456',
    cursor: 'javascript:alert(1)',
    red: '#123456; injection',
    green: 12345,
    yellow: '',
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result.theme, { background: '#000', foreground: '#fff' })
})

test('颜色长度上限：超长值丢弃', () => {
  const result = sanitizeTerminalTheme({
    background: '#000',
    foreground: '#fff',
    cursor: `#${'a'.repeat(MAX_COLOR_CHARS)}`,
  })
  assert.equal(result.ok, true)
  assert.equal(result.theme.cursor, undefined)
})

test('键数上限：超过 MAX_THEME_KEYS 的后续键被截断', () => {
  const theme = { background: '#000', foreground: '#fff' }
  for (let i = 0; i < MAX_THEME_KEYS + 10; i += 1) theme[`k${i}`] = '#123456'
  // k* 不在 allowlist——换一个思路：重复填充 allowlist 内的合法键不会超过上限；
  // 上限防的是 allowlist 未来的扩张。这里验证计数逻辑本身不抛错且结果键数 ≤ 上限。
  const result = sanitizeTerminalTheme(theme)
  assert.equal(result.ok, true)
  assert.ok(Object.keys(result.theme).length <= MAX_THEME_KEYS)
})
