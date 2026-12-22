import { getSoundPresetById, resolveVolumeScale } from './soundPresets.mjs'

let audioContext = null
let nextStartAt = 0
let unlockInstalled = false

function getAudioContext() {
  if (typeof window === 'undefined') return null
  const AudioContextCtor = window.AudioContext || window.webkitAudioContext
  if (!AudioContextCtor) return null
  if (!audioContext || audioContext.state === 'closed') {
    audioContext = new AudioContextCtor()
  }
  return audioContext
}

function clampVolume(volume) {
  const normalized = Number(volume)
  if (!Number.isFinite(normalized)) return 0.14
  return Math.min(Math.max(normalized, 0.0001), 0.95)
}

export function installNotificationAudioUnlock() {
  if (unlockInstalled || typeof window === 'undefined') return
  unlockInstalled = true

  const unlock = async () => {
    try {
      const ctx = getAudioContext()
      if (ctx?.state === 'suspended') {
        await ctx.resume()
      }
    } catch (_) {
      // Notification sounds are best-effort only.
    }
  }

  window.addEventListener('pointerdown', unlock, { passive: true })
  window.addEventListener('keydown', unlock)
  window.addEventListener('touchstart', unlock, { passive: true })
}

function setGainEnvelope(gainNode, at, volume, duration, attack = 0.01) {
  const safeVolume = clampVolume(volume)
  const safeAttack = Math.min(Math.max(Number(attack) || 0.01, 0.002), duration * 0.6)
  gainNode.gain.cancelScheduledValues(at)
  gainNode.gain.setValueAtTime(0.0001, at)
  gainNode.gain.exponentialRampToValueAtTime(safeVolume, at + safeAttack)
  gainNode.gain.exponentialRampToValueAtTime(0.0001, at + duration)
}

/**
 * 播放一组振荡器音符序列。
 * @param {Array} tones
 * @param {{ volumeScale?: number, interrupt?: boolean }} [options]
 */
export async function playToneSequence(tones = [], { volumeScale = 1, interrupt = false } = {}) {
  try {
    if (!tones?.length || volumeScale <= 0) return false
    installNotificationAudioUnlock()
    const ctx = getAudioContext()
    if (!ctx) return false
    if (ctx.state === 'suspended') {
      await ctx.resume()
    }

    const now = ctx.currentTime
    const startAt = interrupt ? now + 0.005 : Math.max(now, nextStartAt)
    let sequenceEnd = startAt

    for (const tone of tones) {
      const offset = Number(tone.offset || 0)
      const duration = Math.max(Number(tone.duration || 0.12), 0.018)
      const at = startAt + offset
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()

      osc.type = tone.type || 'sine'
      osc.frequency.setValueAtTime(Number(tone.frequency || 880), at)
      if (tone.toFrequency) {
        osc.frequency.exponentialRampToValueAtTime(Number(tone.toFrequency), at + duration)
      }

      osc.connect(gain)
      gain.connect(ctx.destination)
      const scaledVolume = Number(tone.volume || 0.14) * volumeScale
      setGainEnvelope(gain, at, scaledVolume, duration, tone.attack)
      osc.start(at)
      osc.stop(at + duration + 0.02)
      sequenceEnd = Math.max(sequenceEnd, at + duration)
    }

    nextStartAt = sequenceEnd + 0.04
    return true
  } catch (_) {
    // Notification sounds are best-effort only.
    return false
  }
}

/**
 * 按音色预设 ID 播放（供真实提醒与设置页“▶ 试听”按钮共用）。
 */
export async function playSoundPreset(presetId, { volumePercent = 70, interrupt = false } = {}) {
  const preset = getSoundPresetById(presetId)
  if (!preset || preset.id === 'mute' || !preset.tones.length) return false
  const scale = resolveVolumeScale(volumePercent)
  if (scale <= 0) return false
  return playToneSequence(preset.tones, { volumeScale: scale, interrupt })
}
