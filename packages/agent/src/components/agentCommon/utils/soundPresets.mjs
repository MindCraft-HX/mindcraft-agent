/**
 * Web Audio 多风格提示音合成音色库（零外部音频文件依赖、零延迟）。
 *
 * 注意：位于 agentCommon 共享层，严禁包含任何特定 Provider 名称。
 */

export const NOTIFICATION_SOUND_PRESETS = Object.freeze([
  {
    id: 'bubble',
    labelKey: 'settings.soundPresetBubble',
    tones: Object.freeze([
      { frequency: 660, toFrequency: 830, offset: 0, duration: 0.14, attack: 0.01, volume: 0.36, type: 'sine' },
      { frequency: 1320, toFrequency: 1660, offset: 0, duration: 0.10, attack: 0.008, volume: 0.07, type: 'sine' },
      { frequency: 830, toFrequency: 1046.5, offset: 0.10, duration: 0.19, attack: 0.01, volume: 0.34, type: 'sine' },
      { frequency: 1660, toFrequency: 2093, offset: 0.10, duration: 0.14, attack: 0.008, volume: 0.06, type: 'sine' },
    ]),
  },
  {
    id: 'marimba',
    labelKey: 'settings.soundPresetMarimba',
    tones: Object.freeze([
      { frequency: 523.25, offset: 0, duration: 0.14, attack: 0.005, volume: 0.34, type: 'triangle' },
      { frequency: 2093, offset: 0, duration: 0.032, attack: 0.003, volume: 0.09, type: 'sine' },
      { frequency: 659.25, offset: 0.075, duration: 0.15, attack: 0.005, volume: 0.34, type: 'triangle' },
      { frequency: 2637, offset: 0.075, duration: 0.032, attack: 0.003, volume: 0.08, type: 'sine' },
      { frequency: 783.99, offset: 0.15, duration: 0.22, attack: 0.005, volume: 0.36, type: 'triangle' },
      { frequency: 3135.96, offset: 0.15, duration: 0.035, attack: 0.003, volume: 0.08, type: 'sine' },
    ]),
  },
  {
    id: 'chord',
    labelKey: 'settings.soundPresetChord',
    tones: Object.freeze([
      { frequency: 523.25, offset: 0, duration: 0.36, attack: 0.024, volume: 0.22, type: 'sine' },
      { frequency: 659.25, offset: 0.03, duration: 0.35, attack: 0.024, volume: 0.20, type: 'sine' },
      { frequency: 783.99, offset: 0.06, duration: 0.34, attack: 0.024, volume: 0.19, type: 'sine' },
      { frequency: 987.77, offset: 0.09, duration: 0.36, attack: 0.026, volume: 0.17, type: 'triangle' },
    ]),
  },
  {
    id: 'bell',
    labelKey: 'settings.soundPresetBell',
    tones: Object.freeze([
      { frequency: 1046.5, offset: 0, duration: 0.14, attack: 0.006, volume: 0.28, type: 'triangle' },
      { frequency: 2093, offset: 0, duration: 0.06, attack: 0.004, volume: 0.08, type: 'sine' },
      { frequency: 783.99, offset: 0.14, duration: 0.20, attack: 0.006, volume: 0.26, type: 'triangle' },
      { frequency: 1567.98, offset: 0.14, duration: 0.08, attack: 0.004, volume: 0.07, type: 'sine' },
    ]),
  },
  {
    id: 'minimal',
    labelKey: 'settings.soundPresetMinimal',
    tones: Object.freeze([
      { frequency: 740, toFrequency: 360, offset: 0, duration: 0.045, attack: 0.003, volume: 0.32, type: 'sine' },
      { frequency: 1180, toFrequency: 620, offset: 0, duration: 0.022, attack: 0.002, volume: 0.12, type: 'triangle' },
    ]),
  },
  {
    id: 'retro',
    labelKey: 'settings.soundPresetRetro',
    tones: Object.freeze([
      { frequency: 880, offset: 0, duration: 0.075, attack: 0.004, volume: 0.13, type: 'square' },
      { frequency: 1318.51, offset: 0.09, duration: 0.115, attack: 0.004, volume: 0.13, type: 'square' },
    ]),
  },
  {
    id: 'mute',
    labelKey: 'settings.soundPresetMute',
    tones: Object.freeze([]),
  },
])

const PRESET_MAP = new Map(NOTIFICATION_SOUND_PRESETS.map(p => [p.id, p]))

export function getSoundPresetById(id, fallbackId = 'bubble') {
  if (PRESET_MAP.has(id)) return PRESET_MAP.get(id)
  return PRESET_MAP.get(fallbackId) || NOTIFICATION_SOUND_PRESETS[0]
}

/**
 * 将 0~100 的用户百分比音量映射为增益缩放因子：
 *   0% -> 0（完全静音）
 *   70%（默认）-> 1.0（标准参考响度）
 *   100% -> ~1.42（高响度增强，单音内部仍被 clamp 在 ≤ 1.0 防止爆音削波）
 */
export function resolveVolumeScale(volumePercent = 70) {
  const pct = Number(volumePercent)
  if (!Number.isFinite(pct) || pct <= 0) return 0
  const clamped = Math.min(Math.max(pct, 0), 100)
  return Math.pow(clamped / 70, 1.15)
}
