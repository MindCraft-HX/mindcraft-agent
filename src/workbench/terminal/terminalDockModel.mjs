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

export const TERMINAL_DOCK_MODE = Object.freeze({ CHAT: 'chat', TERMINAL: 'terminal' })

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

/** VIEW_STATE 轻量投影 → strip tab 描述符（无 cwd/输入/输出，设计 6.3）。 */
export function projectTerminalTabs(viewState) {
  const terminals = Array.isArray(viewState?.terminals) ? viewState.terminals : []
  const activeTerminalId = typeof viewState?.activeTerminalId === 'string' ? viewState.activeTerminalId : null
  return terminals.slice(0, 16).map(entry => ({
    terminalId: String(entry?.terminalId || ''),
    title: String(entry?.title || ''),
    status: String(entry?.status || ''),
    active: String(entry?.terminalId || '') === activeTerminalId,
  })).filter(tab => tab.terminalId)
}

/** expandedSizePx 偏好范围校验（设计 8.1：serializer 只保存经范围校验的值）。 */
export function clampDockHeight(px) {
  const value = Number(px)
  if (!Number.isFinite(value)) return TERMINAL_DOCK_HEIGHT.COLLAPSED
  return Math.min(TERMINAL_DOCK_HEIGHT.MAX, Math.max(TERMINAL_DOCK_HEIGHT.MIN, Math.round(value)))
}

export function dockHeightFor(expanded) {
  return expanded ? TERMINAL_DOCK_HEIGHT.EXPANDED : TERMINAL_DOCK_HEIGHT.COLLAPSED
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
