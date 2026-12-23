/**
 * terminalDockModel（T4，设计 6.3/7.2）——输入 dock 的纯逻辑层。
 *
 * 红线：
 * - 主 renderer 只有控制面（ensure/visibility/bounds/focus/new/select/
 *   kill-active），绝不接触数据面字节；本模块不含任何 IPC/DOM，纯函数。
 * - 终端最终可见性 = 全部因子 AND（main coordinator 语义）——本模块是
 *   host 侧唯一的因子计算点，任何调用方不得自行拼因子。
 * - mode/expanded 是运行时状态，不持久化（设计 8.1：serializer 只保存
 *   expandedSizePx 偏好——T4 暂不接线，见台账）。
 */

export const TERMINAL_DOCK_HEIGHT = Object.freeze({
  COLLAPSED: 260,
  EXPANDED: 520,
  MIN: 160,
  MAX: 800,
})

// 持久化偏好（expandedSizePx）的边界——与布局 schema 严格对齐
// （src/workbench/layoutModel.mjs + electron/workbench/layoutSchema.js：
// 240–900，默认 420）。运行态拖拽/展开高度一律走这个钳制，否则存进去
// 的值会被 schema 静默改写。
export const TERMINAL_DOCK_EXPANDED_PREF = Object.freeze({
  DEFAULT: 420,
  MIN: 240,
  MAX: 900,
})

export const TERMINAL_DOCK_MODE = Object.freeze({ CHAT: 'chat', SIDE_ASK: 'side_ask', TERMINAL: 'terminal' })

/**
 * 四主题 --cc-* token → xterm ITheme 映射（T5，设计 7.2）。
 * 色值取自 src/styles/cc-theme-{dark,light,blue,brown}.css：
 * background=--cc-bg-input、foreground/cursor=--cc-text、
 * selectionBackground=--cc-bg-selected。dark/blue 是暗色底用暗色 ANSI
 * 盘，light/brown 是浅色底用浅色 ANSI 盘（黄/蓝在浅底上压暗）。
 * 未知主题名回落 dark（应用默认主题）。
 */
const ANSI_DARK = Object.freeze({
  black: '#1e1e1e', red: '#f14c4c', green: '#23d18b', yellow: '#e5e510',
  blue: '#3b8eea', magenta: '#d670d6', cyan: '#29b8db', white: '#e5e5e5',
  brightBlack: '#666666', brightRed: '#f14c4c', brightGreen: '#23d18b', brightYellow: '#f5f543',
  brightBlue: '#3b8eea', brightMagenta: '#d670d6', brightCyan: '#29b8db', brightWhite: '#ffffff',
})
const ANSI_LIGHT = Object.freeze({
  black: '#000000', red: '#cd3131', green: '#00bc00', yellow: '#949800',
  blue: '#0451a5', magenta: '#bc05bc', cyan: '#0598bc', white: '#555555',
  brightBlack: '#666666', brightRed: '#cd3131', brightGreen: '#14ce14', brightYellow: '#b5ba00',
  brightBlue: '#0451a5', brightMagenta: '#bc05bc', brightCyan: '#0598bc', brightWhite: '#a5a5a5',
})

export const TERMINAL_XTERM_THEMES = Object.freeze({
  dark: Object.freeze({
    background: '#141414', foreground: '#e0e0e0', cursor: '#e0e0e0',
    cursorAccent: '#141414', selectionBackground: '#252525', ...ANSI_DARK,
  }),
  light: Object.freeze({
    background: '#ffffff', foreground: '#111111', cursor: '#111111',
    cursorAccent: '#ffffff', selectionBackground: '#e4e1dc', ...ANSI_LIGHT,
  }),
  blue: Object.freeze({
    background: '#0c1826', foreground: '#e2ecf5', cursor: '#e2ecf5',
    cursorAccent: '#0c1826', selectionBackground: '#243f5e', ...ANSI_DARK,
  }),
  brown: Object.freeze({
    background: '#f4efe6', foreground: '#2c1e12', cursor: '#2c1e12',
    cursorAccent: '#f4efe6', selectionBackground: '#d9ccb6', ...ANSI_LIGHT,
  }),
})

/** 主题名 → xterm theme（未知名回落 dark；返回的是冻结对象，可安全共享）。 */
export function xtermThemeFor(themeName) {
  return TERMINAL_XTERM_THEMES[themeName] || TERMINAL_XTERM_THEMES.dark
}

/**
 * 可见性因子（设计 6.3 公式：hostVisible && workbenchRoute && terminalMode
 * && dockVisible && !occluded && !windowHidden 的 V1 落地）。
 * workbenchRoute 由 surface 挂载位置保证（agent surface 只在工作区路由
 * 挂载），windowHidden 由 main 窗口生命周期兜底，renderer 侧提交四个因子。
 */
export function computeDockVisibilityFactors({
  surfaceVisible = false,
  documentVisible = true,
  mode = TERMINAL_DOCK_MODE.CHAT,
  pickerOpen = false,
} = {}) {
  return {
    hostVisible: Boolean(surfaceVisible),
    windowVisible: Boolean(documentVisible),
    terminalMode: mode === TERMINAL_DOCK_MODE.TERMINAL,
    unoccluded: !pickerOpen,
  }
}

/**
 * VIEW_STATE 轻量投影 → strip tab 描述符（无 cwd/输入/输出，设计 6.3）。
 * E 线（每项目独立终端）：按 workspaceKey 过滤——tab strip 只显示当前项目
 * 的会话，切项目即换一组终端（与输入框内容每项目 context 对齐）。无活动
 * workspace 时投影为空（没有项目上下文就没有可显示的会话）。
 */
export function projectTerminalTabs(viewState, workspaceKey) {
  const terminals = Array.isArray(viewState?.terminals) ? viewState.terminals : []
  const activeTerminalId = typeof viewState?.activeTerminalId === 'string' ? viewState.activeTerminalId : null
  const scope = typeof workspaceKey === 'string' && workspaceKey.length > 0 ? workspaceKey : null
  if (!scope) return []
  // 先按当前项目过滤，再钳 16 上限——16 是对"该项目可见 tab"的数量约束，
  // 不是全局截断（若先 slice 再 filter，同一项目第 17 个会话会被错误丢弃）。
  return terminals
    .filter(entry => String(entry?.workspaceKey || '') === scope)
    .slice(0, 16)
    .map(entry => ({
      terminalId: String(entry?.terminalId || ''),
      title: String(entry?.title || ''),
      status: String(entry?.status || ''),
      active: String(entry?.terminalId || '') === activeTerminalId,
    }))
    .filter(tab => tab.terminalId)
}

/** expandedSizePx 偏好范围校验（设计 8.1：serializer 只保存经范围校验的值）。 */
export function clampDockHeight(px) {
  const value = Number(px)
  if (!Number.isFinite(value)) return TERMINAL_DOCK_HEIGHT.COLLAPSED
  return Math.min(TERMINAL_DOCK_HEIGHT.MAX, Math.max(TERMINAL_DOCK_HEIGHT.MIN, Math.round(value)))
}

/** expandedSizePx 持久化偏好钳制（边界=布局 schema 240–900/420）。 */
export function clampExpandedPref(px) {
  const value = Number(px)
  if (!Number.isFinite(value)) return TERMINAL_DOCK_EXPANDED_PREF.DEFAULT
  return Math.min(TERMINAL_DOCK_EXPANDED_PREF.MAX, Math.max(TERMINAL_DOCK_EXPANDED_PREF.MIN, Math.round(value)))
}

/** 展开高度 = 持久化偏好（设计 8.1：mode/expanded 运行态，expandedSizePx 持久）。 */
export function dockHeightFor(expanded, savedPx) {
  return expanded ? clampExpandedPref(savedPx) : TERMINAL_DOCK_HEIGHT.COLLAPSED
}

/** 控制面 requestId：时间戳 + 实例序号（同一 renderer 内单调，双击去重友好）。 */
export function createDockRequestIdFactory({ now = () => Date.now() } = {}) {
  let seq = 0
  return prefix => `${String(prefix || 'dock')}-${now().toString(36)}-${(++seq).toString(36)}`
}

/**
 * 进入终端模式的决策（controller 唯一依据）：
 * - phase !== 'ready' → 先 ensure
 * - ready 且无终端 → 自动创建首个终端（VSCode 语义：进入即有 shell）
 * - 否则只提交可见性/焦点
 */
export function decideTerminalEntry({ phase = 'idle', terminalCount = 0 } = {}) {
  if (phase !== 'ready') return 'ensure'
  if (terminalCount <= 0) return 'create'
  return 'show'
}

/** ensure 轮询的判定：main ensureView 返回 {status, viewEpoch?}。 */
export function interpretEnsureResult(result) {
  if (!result || typeof result !== 'object') return { kind: 'error', code: 'no-response' }
  if (result.status === 'ready' && Number.isInteger(result.viewEpoch)) {
    return { kind: 'ready', viewEpoch: result.viewEpoch }
  }
  if (result.status === 'loading' || result.status === 'created') return { kind: 'pending' }
  return { kind: 'error', code: String(result.code || 'unknown'), message: String(result.message || '') }
}

/** 控制面 invoke 返回的错误归一（TerminalProtocolError payload 或 null）。 */
export function interpretControlResult(result) {
  if (result && result.status === 'error') {
    return { ok: false, code: String(result.code || 'unknown'), message: String(result.message || '') }
  }
  return { ok: true }
}
