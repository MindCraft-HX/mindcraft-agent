/**
 * 应用偏好设置纯逻辑层（外观字号、代码字体族、发送快捷键、划词复制、提示音与桌面通知）。
 *
 * 纯数据与纯函数：不依赖 Vue / Pinia / Electron，可被 node:test 直接导入单测，
 * 同时提供内存镜像 + localStorage 同步读写，确保首帧 0ms 无闪烁应用 CSS 变量，
 * 以及非 Vue 工具模块（如 notificationAudio / useSelectionCopy）同步读取最新偏好。
 */

export const APP_PREFERENCES_STORAGE_KEY = 'mindcraft_app_preferences_v1'
export const APP_PREFERENCES_SETTING_KEY = 'uiPreferences'
export const APP_PREFERENCES_CHANGED_EVENT = 'mindcraft-app-preferences-changed'

export const CHAT_FONT_SIZE_OPTIONS = Object.freeze([12, 13, 14, 15, 16])
export const CODE_FONT_SIZE_MODES = Object.freeze(['follow', '11', '12', '13', '14', '15'])
export const TOOL_DISPLAY_MODES = Object.freeze(['workbench', 'classic'])
export const TOOL_WORKBENCH_SORT_ORDERS = Object.freeze(['desc', 'asc'])
export const JSON_CODE_VIEW_MODES = Object.freeze(['tree', 'raw'])

export const CODE_FONT_FAMILY_PRESETS = Object.freeze([
  {
    id: 'default',
    stack: "'Cascadia Code', 'Fira Code', 'JetBrains Mono', Consolas, monospace",
  },
  {
    id: 'cascadia',
    stack: "'Cascadia Code', Consolas, monospace",
  },
  {
    id: 'jetbrains',
    stack: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
  },
  {
    id: 'fira',
    stack: "'Fira Code', 'Cascadia Code', Consolas, monospace",
  },
  {
    id: 'consolas',
    stack: "Consolas, 'Courier New', monospace",
  },
])

export const CODE_FONT_FAMILY_IDS = Object.freeze(CODE_FONT_FAMILY_PRESETS.map(p => p.id))
export const CODE_FONT_STACK_BY_ID = Object.freeze(
  Object.fromEntries(CODE_FONT_FAMILY_PRESETS.map(p => [p.id, p.stack])),
)

export const SEND_SHORTCUT_MODES = Object.freeze(['enter', 'ctrlEnter'])
export const VOICE_SILENCE_TIMEOUT_OPTIONS = Object.freeze([2000, 3500, 5000, 8000, 0])
export const VOICE_VAD_THRESHOLD_OPTIONS = Object.freeze([0.3, 0.45, 0.6, 0.72])
export const VOICE_VAD_PAUSE_OPTIONS = Object.freeze([350, 550, 800, 1200])
export const SOUND_PRESET_IDS = Object.freeze([
  'bubble',
  'marimba',
  'chord',
  'bell',
  'minimal',
  'retro',
  'mute',
])
export const SOUND_TRIGGER_MODES = Object.freeze(['always', 'background'])

export const DEFAULT_APP_PREFERENCES = Object.freeze({
  chatFontSize: 13,
  codeFontSizeMode: 'follow',
  codeFontFamily: 'default',
  toolDisplayMode: 'workbench',
  toolWorkbenchSortOrder: 'desc',
  jsonCodeViewMode: 'tree',
  sendShortcut: 'enter',
  selectionCopyEnabled: true,
  soundEnabled: true,
  soundVolume: 70,
  doneSoundPreset: 'bubble',
  askSoundPreset: 'bell',
  soundTriggerMode: 'always',
  desktopNotificationEnabled: true,
  flashTaskbarEnabled: true,
  voiceAutoSend: true,
  voiceSilenceTimeoutMs: 3500,
  voiceVadThreshold: 0.45,
  voiceVadPauseMs: 550,
  voiceDeviceId: '',
  voiceIdleHibernate: true,
})

function clampInt(val, min, max, fallback) {
  const n = Number(val)
  if (!Number.isFinite(n)) return fallback
  return Math.min(Math.max(Math.round(n), min), max)
}

function normalizeVoiceSilenceTimeoutMs(val) {
  if (val === '' || val === null || val === undefined || typeof val === 'boolean') {
    return DEFAULT_APP_PREFERENCES.voiceSilenceTimeoutMs
  }
  const n = Number(val)
  return VOICE_SILENCE_TIMEOUT_OPTIONS.includes(n)
    ? n
    : DEFAULT_APP_PREFERENCES.voiceSilenceTimeoutMs
}

function normalizeVoiceVadThreshold(val) {
  if (val === '' || val === null || val === undefined || typeof val === 'boolean') {
    return DEFAULT_APP_PREFERENCES.voiceVadThreshold
  }
  const n = Number(val)
  if (!Number.isFinite(n) || n < 0.2 || n > 0.85) {
    return DEFAULT_APP_PREFERENCES.voiceVadThreshold
  }
  return Number(n.toFixed(2))
}

function normalizeVoiceVadPauseMs(val) {
  if (val === '' || val === null || val === undefined || typeof val === 'boolean') {
    return DEFAULT_APP_PREFERENCES.voiceVadPauseMs
  }
  const n = Number(val)
  return VOICE_VAD_PAUSE_OPTIONS.includes(n)
    ? n
    : DEFAULT_APP_PREFERENCES.voiceVadPauseMs
}

export function normalizeAppPreferences(input = {}) {
  const raw = input && typeof input === 'object' ? input : {}

  const chatFontSize = CHAT_FONT_SIZE_OPTIONS.includes(Number(raw.chatFontSize))
    ? Number(raw.chatFontSize)
    : DEFAULT_APP_PREFERENCES.chatFontSize

  const codeModeStr = String(raw.codeFontSizeMode ?? '').trim()
  const codeFontSizeMode = CODE_FONT_SIZE_MODES.includes(codeModeStr)
    ? codeModeStr
    : DEFAULT_APP_PREFERENCES.codeFontSizeMode

  const codeFontFamily = CODE_FONT_FAMILY_IDS.includes(raw.codeFontFamily)
    ? raw.codeFontFamily
    : DEFAULT_APP_PREFERENCES.codeFontFamily

  const toolDisplayMode = TOOL_DISPLAY_MODES.includes(raw.toolDisplayMode)
    ? raw.toolDisplayMode
    : DEFAULT_APP_PREFERENCES.toolDisplayMode

  const toolWorkbenchSortOrder = TOOL_WORKBENCH_SORT_ORDERS.includes(raw.toolWorkbenchSortOrder)
    ? raw.toolWorkbenchSortOrder
    : DEFAULT_APP_PREFERENCES.toolWorkbenchSortOrder

  const jsonCodeViewMode = JSON_CODE_VIEW_MODES.includes(raw.jsonCodeViewMode)
    ? raw.jsonCodeViewMode
    : DEFAULT_APP_PREFERENCES.jsonCodeViewMode

  const sendShortcut = SEND_SHORTCUT_MODES.includes(raw.sendShortcut)
    ? raw.sendShortcut
    : DEFAULT_APP_PREFERENCES.sendShortcut

  const selectionCopyEnabled = typeof raw.selectionCopyEnabled === 'boolean'
    ? raw.selectionCopyEnabled
    : DEFAULT_APP_PREFERENCES.selectionCopyEnabled

  const soundEnabled = typeof raw.soundEnabled === 'boolean'
    ? raw.soundEnabled
    : DEFAULT_APP_PREFERENCES.soundEnabled

  const soundVolume = clampInt(raw.soundVolume, 0, 100, DEFAULT_APP_PREFERENCES.soundVolume)

  const doneSoundPreset = SOUND_PRESET_IDS.includes(raw.doneSoundPreset)
    ? raw.doneSoundPreset
    : DEFAULT_APP_PREFERENCES.doneSoundPreset

  const askSoundPreset = SOUND_PRESET_IDS.includes(raw.askSoundPreset)
    ? raw.askSoundPreset
    : DEFAULT_APP_PREFERENCES.askSoundPreset

  const soundTriggerMode = SOUND_TRIGGER_MODES.includes(raw.soundTriggerMode)
    ? raw.soundTriggerMode
    : DEFAULT_APP_PREFERENCES.soundTriggerMode

  const desktopNotificationEnabled = typeof raw.desktopNotificationEnabled === 'boolean'
    ? raw.desktopNotificationEnabled
    : DEFAULT_APP_PREFERENCES.desktopNotificationEnabled

  const flashTaskbarEnabled = typeof raw.flashTaskbarEnabled === 'boolean'
    ? raw.flashTaskbarEnabled
    : DEFAULT_APP_PREFERENCES.flashTaskbarEnabled

  const voiceAutoSend = typeof raw.voiceAutoSend === 'boolean'
    ? raw.voiceAutoSend
    : DEFAULT_APP_PREFERENCES.voiceAutoSend

  const voiceSilenceTimeoutMs = normalizeVoiceSilenceTimeoutMs(raw.voiceSilenceTimeoutMs)

  const voiceVadThreshold = normalizeVoiceVadThreshold(raw.voiceVadThreshold)

  const voiceVadPauseMs = normalizeVoiceVadPauseMs(raw.voiceVadPauseMs)

  const voiceDeviceId = typeof raw.voiceDeviceId === 'string'
    ? raw.voiceDeviceId.trim()
    : DEFAULT_APP_PREFERENCES.voiceDeviceId

  const voiceIdleHibernate = typeof raw.voiceIdleHibernate === 'boolean'
    ? raw.voiceIdleHibernate
    : DEFAULT_APP_PREFERENCES.voiceIdleHibernate

  return {
    chatFontSize,
    codeFontSizeMode,
    codeFontFamily,
    toolDisplayMode,
    toolWorkbenchSortOrder,
    jsonCodeViewMode,
    sendShortcut,
    selectionCopyEnabled,
    soundEnabled,
    soundVolume,
    doneSoundPreset,
    askSoundPreset,
    soundTriggerMode,
    desktopNotificationEnabled,
    flashTaskbarEnabled,
    voiceAutoSend,
    voiceSilenceTimeoutMs,
    voiceVadThreshold,
    voiceVadPauseMs,
    voiceDeviceId,
    voiceIdleHibernate,
  }
}

export function resolveCodeFontSize(prefs = DEFAULT_APP_PREFERENCES) {
  const normalized = normalizeAppPreferences(prefs)
  if (normalized.codeFontSizeMode === 'follow') {
    return Math.max(11, normalized.chatFontSize - 1)
  }
  return clampInt(normalized.codeFontSizeMode, 11, 16, 12)
}

export function resolveCodeFontFamilyStack(prefs = DEFAULT_APP_PREFERENCES) {
  const familyId = prefs?.codeFontFamily
  return CODE_FONT_STACK_BY_ID[familyId] || CODE_FONT_STACK_BY_ID.default
}

/**
 * 统一判定键盘事件是否触发“发送消息”：
 *   - 'enter' 模式（默认）：按 Enter 发送，Shift+Enter 换行；
 *   - 'ctrlEnter' 模式：按 Ctrl+Enter（或 macOS Cmd+Enter）发送，单独按 Enter 换行。
 */
export function shouldTriggerSendOnKeydown(event, sendShortcut = 'enter') {
  if (!event || event.key !== 'Enter') return false
  if (event.isComposing) return false
  if (sendShortcut === 'ctrlEnter') {
    return Boolean((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey)
  }
  return Boolean(!event.shiftKey && !event.altKey)
}

/**
 * 判定当前提示音触发策略下是否应播放声音：
 *   - 'always'：始终允许；
 *   - 'background'：仅当窗口失焦/隐藏，或目标会话本身属于后台非当前活跃会话时播放。
 */
export function shouldPlaySoundByTriggerPolicy({
  soundEnabled = true,
  soundVolume = 70,
  preset = 'bubble',
  triggerMode = 'always',
  isBackgroundSession = false,
  documentHidden = false,
  windowFocused = true,
} = {}) {
  if (!soundEnabled) return false
  if (Number(soundVolume) <= 0) return false
  if (!preset || preset === 'mute') return false
  if (triggerMode === 'background') {
    return Boolean(isBackgroundSession || documentHidden || !windowFocused)
  }
  return true
}

let _livePrefs = null

export function readStoredAppPreferencesFromLocalStorage(storage = globalThis?.localStorage) {
  try {
    const raw = storage?.getItem?.(APP_PREFERENCES_STORAGE_KEY)
    if (!raw) return normalizeAppPreferences(DEFAULT_APP_PREFERENCES)
    return normalizeAppPreferences(JSON.parse(raw))
  } catch (_) {
    return normalizeAppPreferences(DEFAULT_APP_PREFERENCES)
  }
}

export function getLiveAppPreferences() {
  if (!_livePrefs) {
    _livePrefs = readStoredAppPreferencesFromLocalStorage()
  }
  return _livePrefs
}

export function applyAppearanceCssVars(prefs = getLiveAppPreferences(), doc = globalThis?.document) {
  const normalized = normalizeAppPreferences(prefs)
  const codeSize = resolveCodeFontSize(normalized)
  const codeStack = resolveCodeFontFamilyStack(normalized)
  const root = doc?.documentElement
  if (root) {
    const viewMode = normalized.jsonCodeViewMode
    if (root.dataset) root.dataset.mcJsonView = viewMode
    else root.setAttribute?.('data-mc-json-view', viewMode)
  }
  if (root?.style?.setProperty) {
    root.style.setProperty('--mc-chat-font-size', `${normalized.chatFontSize}px`)
    root.style.setProperty('--mc-code-font-size', `${codeSize}px`)
    root.style.setProperty('--mc-code-font-family', codeStack)
  }
  return {
    chatFontSize: normalized.chatFontSize,
    codeFontSize: codeSize,
    codeFontFamilyStack: codeStack,
  }
}

export function setLiveAppPreferences(partial = {}, { persistLocal = true, applyCss = true, emitEvent = true } = {}) {
  const base = _livePrefs || readStoredAppPreferencesFromLocalStorage()
  const next = normalizeAppPreferences({ ...base, ...(partial || {}) })
  _livePrefs = next

  if (persistLocal) {
    try {
      globalThis?.localStorage?.setItem?.(APP_PREFERENCES_STORAGE_KEY, JSON.stringify(next))
    } catch (_) {}
  }
  if (applyCss) {
    applyAppearanceCssVars(next)
  }
  if (emitEvent && typeof globalThis?.window?.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
    try {
      globalThis.window.dispatchEvent(new CustomEvent(APP_PREFERENCES_CHANGED_EVENT, { detail: next }))
    } catch (_) {}
  }
  return next
}

export function _resetLiveAppPreferencesForTest(initial = null) {
  _livePrefs = initial ? normalizeAppPreferences(initial) : null
}
