import { logSoundPlayed } from './notifyDiagnostic.js'

let audioContext = null
let nextStartAt = 0
let unlockInstalled = false
// resume() 超过这个时长仍未返回 → 先记一条 resumeStuck 取证（只记录：不重建、不打断）
const RESUME_STUCK_MS = 1500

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
  return Math.min(Math.max(normalized, 0.0001), 1)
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

function setGainEnvelope(gainNode, at, volume, duration) {
  const safeVolume = clampVolume(volume)
  gainNode.gain.cancelScheduledValues(at)
  gainNode.gain.setValueAtTime(0.0001, at)
  gainNode.gain.exponentialRampToValueAtTime(safeVolume, at + 0.01)
  gainNode.gain.exponentialRampToValueAtTime(0.0001, at + duration)
}

function safeErrorText(error) {
  try {
    return `${error?.name || 'Error'}: ${error?.message || error}`
  } catch (_) {
    return 'Error'
  }
}

function reportSoundPlayed(facts, ctx) {
  try {
    facts.ctxAfter = ctx ? ctx.state : 'none'
    logSoundPlayed(facts)
  } catch (_) {
    // Notification sounds are best-effort only.
  }
}

/**
 * @param {Array} tones
 * @param {{ diagnostic?: object, resumeStuckMs?: number }} [options]
 *   diagnostic：仅任务结束提示音传入（playDoneSound）；传入时把播放事实记进取证日志。
 *   不传（如 playAskSound）时行为与之前完全一致、不记日志。
 */
export async function playToneSequence(tones = [], { diagnostic, resumeStuckMs = RESUME_STUCK_MS } = {}) {
  // 取证事实：只记录，不参与任何播放决策
  const facts = diagnostic
    ? { ...diagnostic, gate: 'ok', tones: tones.length, ctxBefore: 'none', resumed: false }
    : null
  let ctx = null
  let stuckTimer = null
  try {
    installNotificationAudioUnlock()
    ctx = getAudioContext()
    if (!ctx || !tones.length) return
    if (facts) facts.ctxBefore = ctx.state
    if (ctx.state === 'suspended') {
      if (facts) {
        facts.resumed = true
        stuckTimer = setTimeout(() => logSoundPlayed({ ...facts, resumeStuck: true }), resumeStuckMs)
      }
      const resumeStartedAt = Date.now()
      await ctx.resume()
      if (facts) facts.resumeMs = Date.now() - resumeStartedAt
    }

    const now = ctx.currentTime
    const startAt = Math.max(now, nextStartAt)
    let sequenceEnd = startAt

    for (const tone of tones) {
      const offset = Number(tone.offset || 0)
      const duration = Math.max(Number(tone.duration || 0.12), 0.02)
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
      setGainEnvelope(gain, at, Number(tone.volume || 0.14), duration)
      osc.start(at)
      osc.stop(at + duration + 0.02)
      sequenceEnd = Math.max(sequenceEnd, at + duration)
    }

    nextStartAt = sequenceEnd + 0.04
  } catch (error) {
    if (facts) facts.err = safeErrorText(error)
    // Notification sounds are best-effort only.
  } finally {
    if (stuckTimer) clearTimeout(stuckTimer)
    if (facts) reportSoundPlayed(facts, ctx)
  }
}
