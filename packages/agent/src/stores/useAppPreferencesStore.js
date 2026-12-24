import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import {
  APP_PREFERENCES_CHANGED_EVENT,
  APP_PREFERENCES_SETTING_KEY,
  APP_PREFERENCES_STORAGE_KEY,
  applyAppearanceCssVars,
  DEFAULT_APP_PREFERENCES,
  getLiveAppPreferences,
  normalizeAppPreferences,
  resolveCodeFontFamilyStack,
  resolveCodeFontSize,
  setLiveAppPreferences,
} from '../settings/appPreferences.mjs'

let hydrationPromise = null
let listenersInstalled = false

// 模块首次在浏览器加载时立即把 localStorage 缓存的字号/字体注入 :root，消除首屏字号跳变
if (typeof document !== 'undefined') {
  applyAppearanceCssVars(getLiveAppPreferences(), document)
}

export const useAppPreferencesStore = defineStore('appPreferences', () => {
  const prefs = ref(getLiveAppPreferences())
  const hydrated = ref(false)

  function syncFromLive(next) {
    const normalized = normalizeAppPreferences(next)
    prefs.value = normalized
    applyAppearanceCssVars(normalized)
  }

  if (!listenersInstalled && typeof window !== 'undefined') {
    listenersInstalled = true
    window.addEventListener(APP_PREFERENCES_CHANGED_EVENT, (event) => {
      if (event?.detail) {
        prefs.value = normalizeAppPreferences(event.detail)
      }
    })
    window.addEventListener('storage', (event) => {
      if (event?.key === APP_PREFERENCES_STORAGE_KEY && event.newValue) {
        try {
          const parsed = JSON.parse(event.newValue)
          const updated = setLiveAppPreferences(parsed, { persistLocal: false, emitEvent: false })
          prefs.value = updated
        } catch (_) {}
      }
    })
  }

  async function hydrateFromMain() {
    if (hydrated.value) return prefs.value
    if (hydrationPromise) return hydrationPromise
    hydrationPromise = (async () => {
      try {
        const saved = await window.electronAPI?.getSetting?.(APP_PREFERENCES_SETTING_KEY)
        if (saved && typeof saved === 'object') {
          const updated = setLiveAppPreferences(saved, { persistLocal: true, applyCss: true, emitEvent: true })
          syncFromLive(updated)
        } else {
          syncFromLive(prefs.value)
        }
      } catch (_) {
        syncFromLive(prefs.value)
      } finally {
        hydrated.value = true
        hydrationPromise = null
      }
      return prefs.value
    })()
    return hydrationPromise
  }

  // 启动后异步与主进程 app-settings.json 对齐一次
  if (typeof window !== 'undefined' && window.electronAPI?.getSetting) {
    void hydrateFromMain()
  }

  async function updatePreferences(patch = {}) {
    const next = setLiveAppPreferences(patch, { persistLocal: true, applyCss: true, emitEvent: true })
    prefs.value = next
    try {
      await window.electronAPI?.setSetting?.(APP_PREFERENCES_SETTING_KEY, next)
    } catch (_) {}
    return next
  }

  async function resetAppearanceDefaults() {
    return updatePreferences({
      chatFontSize: DEFAULT_APP_PREFERENCES.chatFontSize,
      codeFontSizeMode: DEFAULT_APP_PREFERENCES.codeFontSizeMode,
      codeFontFamily: DEFAULT_APP_PREFERENCES.codeFontFamily,
    })
  }

  async function resetVoiceVadDefaults() {
    return updatePreferences({
      voiceSilenceTimeoutMs: DEFAULT_APP_PREFERENCES.voiceSilenceTimeoutMs,
      voiceVadThreshold: DEFAULT_APP_PREFERENCES.voiceVadThreshold,
      voiceVadPauseMs: DEFAULT_APP_PREFERENCES.voiceVadPauseMs,
    })
  }

  async function setJsonCodeViewMode(mode) {
    return updatePreferences({ jsonCodeViewMode: mode })
  }

  const chatFontSize = computed(() => prefs.value.chatFontSize)
  const codeFontSizeMode = computed(() => prefs.value.codeFontSizeMode)
  const codeFontFamily = computed(() => prefs.value.codeFontFamily)
  const toolDisplayMode = computed(() => prefs.value.toolDisplayMode)
  const toolWorkbenchSortOrder = computed(() => prefs.value.toolWorkbenchSortOrder)
  const jsonCodeViewMode = computed(() => prefs.value.jsonCodeViewMode)
  const resolvedCodeFontSize = computed(() => resolveCodeFontSize(prefs.value))
  const resolvedCodeFontFamily = computed(() => resolveCodeFontFamilyStack(prefs.value))
  const sendShortcut = computed(() => prefs.value.sendShortcut)
  const selectionCopyEnabled = computed(() => prefs.value.selectionCopyEnabled)

  const soundEnabled = computed(() => prefs.value.soundEnabled)
  const soundVolume = computed(() => prefs.value.soundVolume)
  const doneSoundPreset = computed(() => prefs.value.doneSoundPreset)
  const askSoundPreset = computed(() => prefs.value.askSoundPreset)
  const soundTriggerMode = computed(() => prefs.value.soundTriggerMode)
  const desktopNotificationEnabled = computed(() => prefs.value.desktopNotificationEnabled)
  const flashTaskbarEnabled = computed(() => prefs.value.flashTaskbarEnabled)
  const voiceAutoSend = computed(() => prefs.value.voiceAutoSend)
  const voiceSilenceTimeoutMs = computed(() => prefs.value.voiceSilenceTimeoutMs)
  const voiceVadThreshold = computed(() => prefs.value.voiceVadThreshold)
  const voiceVadPauseMs = computed(() => prefs.value.voiceVadPauseMs)
  const voiceDeviceId = computed(() => prefs.value.voiceDeviceId)
  const voiceIdleHibernate = computed(() => prefs.value.voiceIdleHibernate)
  const isVoiceVadCustomized = computed(() => (
    prefs.value.voiceSilenceTimeoutMs !== DEFAULT_APP_PREFERENCES.voiceSilenceTimeoutMs
    || prefs.value.voiceVadThreshold !== DEFAULT_APP_PREFERENCES.voiceVadThreshold
    || prefs.value.voiceVadPauseMs !== DEFAULT_APP_PREFERENCES.voiceVadPauseMs
  ))

  return {
    prefs,
    hydrated,
    chatFontSize,
    codeFontSizeMode,
    codeFontFamily,
    toolDisplayMode,
    toolWorkbenchSortOrder,
    jsonCodeViewMode,
    resolvedCodeFontSize,
    resolvedCodeFontFamily,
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
    isVoiceVadCustomized,
    hydrateFromMain,
    updatePreferences,
    setJsonCodeViewMode,
    resetAppearanceDefaults,
    resetVoiceVadDefaults,
  }
})
