'use strict'

/**
 * terminalTheme（T5，设计 7.2）——xterm 主题载荷的纯校验。
 *
 * 主题从主 renderer 经控制面 TERMINAL_SET_THEME 进来，main 单播
 * TERMINAL_VIEW_THEME 给沙箱 view。view 是数据面信任域，但主题载荷
 * 仍按不可信输入处理：只允许 xterm ITheme 的已知颜色键，值必须是
 * 短颜色字符串（hex 或 rgb(a) 函数式），其余一律丢弃。
 *
 * 红线：纯逻辑——不 require electron / node-pty / 业务模块。
 */

const MAX_THEME_KEYS = 32
const MAX_COLOR_CHARS = 64

// xterm ITheme 颜色键（含 ANSI 16 色）
const ALLOWED_KEYS = new Set([
  'background', 'foreground', 'cursor', 'cursorAccent',
  'selectionBackground', 'selectionForeground', 'selectionInactiveBackground',
  'black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
  'brightBlack', 'brightRed', 'brightGreen', 'brightYellow',
  'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite',
])

// #rgb / #rgba / #rrggbb / #rrggbbaa，或 rgb()/rgba() 函数式（数字+逗号+%）
const COLOR_PATTERN = /^(#[0-9a-fA-F]{3,8}|rgba?\(\s*[0-9.,%\s]+\))$/

const ALLOWED_TERMINAL_FONTS = new Set([
  "'Cascadia Code', 'Fira Code', 'JetBrains Mono', Consolas, monospace",
  "'Cascadia Code', Consolas, monospace",
  "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
  "'Fira Code', 'Cascadia Code', Consolas, monospace",
  "Consolas, 'Courier New', monospace",
  'Consolas, "Cascadia Mono", monospace',
])

function isValidColor(value) {
  return typeof value === 'string'
    && value.length > 0
    && value.length <= MAX_COLOR_CHARS
    && COLOR_PATTERN.test(value)
}

/**
 * 归一化主题载荷（含可选的受控 fontSize / fontFamily）。
 * @returns {{ ok: true, theme: Object } | { ok: false, reason: string }}
 *   至少要求 background+foreground 合法（否则 view 无可读回落）；
 *   其余键逐条校验，非法键/值静默丢弃（不整包拒绝——单键坏不应
 *   让整个主题回退到硬编码 dark）。
 */
function sanitizeTerminalTheme(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, reason: 'invalid-theme' }
  }
  const theme = {}
  let count = 0
  for (const [key, value] of Object.entries(input)) {
    if (key === 'fontSize') {
      if (typeof value === 'number' && Number.isFinite(value) && value >= 10 && value <= 20) {
        theme.fontSize = Math.round(value)
      }
      continue
    }
    if (key === 'fontFamily') {
      if (typeof value === 'string' && ALLOWED_TERMINAL_FONTS.has(value)) {
        theme.fontFamily = value
      }
      continue
    }
    if (!ALLOWED_KEYS.has(key)) continue
    if (!isValidColor(value)) continue
    if (count >= MAX_THEME_KEYS) break
    theme[key] = value
    count += 1
  }
  if (!theme.background || !theme.foreground) {
    return { ok: false, reason: 'missing-base-colors' }
  }
  return { ok: true, theme }
}

module.exports = { sanitizeTerminalTheme, MAX_THEME_KEYS, MAX_COLOR_CHARS }
