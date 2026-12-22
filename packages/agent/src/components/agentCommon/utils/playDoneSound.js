import { playSoundPreset } from './notificationAudio.js'
import {
  getLiveAppPreferences,
  shouldPlaySoundByTriggerPolicy,
} from '../../../settings/appPreferences.mjs'

/**
 * 任务完成提示音（受总开关、音量滑块、音色选择及前台/后台播放策略控制）。
 * @param {{ isBackgroundSession?: boolean, force?: boolean }} [options]
 */
export async function playDoneSound(options = {}) {
  const prefs = getLiveAppPreferences()
  if (!options.force) {
    const docHidden = typeof document !== 'undefined' ? Boolean(document.hidden) : false
    const winFocused = typeof document !== 'undefined' && typeof document.hasFocus === 'function'
      ? Boolean(document.hasFocus())
      : true
    const allowed = shouldPlaySoundByTriggerPolicy({
      soundEnabled: prefs.soundEnabled,
      soundVolume: prefs.soundVolume,
      preset: prefs.doneSoundPreset,
      triggerMode: prefs.soundTriggerMode,
      isBackgroundSession: Boolean(options.isBackgroundSession),
      documentHidden: docHidden,
      windowFocused: winFocused,
    })
    if (!allowed) return false
  }
  return playSoundPreset(prefs.doneSoundPreset, { volumePercent: prefs.soundVolume })
}
