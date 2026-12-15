import { playToneSequence } from './notificationAudio.js'

/**
 * 任务结束提示音。
 * @param {{ diagnostic?: object }} [options] diagnostic：取证事实（面板处理结束事件时
 * 的闸门结论 / 页面可见性等），传入时 playToneSequence 会连同播放事实记进取证日志。
 * 播放行为与是否传入 diagnostic 无关。
 */
export async function playDoneSound(options = {}) {
  await playToneSequence([
    { frequency: 660, toFrequency: 820, duration: 0.16, volume: 0.42, type: 'sine' },
    { frequency: 820, toFrequency: 980, offset: 0.11, duration: 0.20, volume: 0.36, type: 'sine' },
  ], options)
}
