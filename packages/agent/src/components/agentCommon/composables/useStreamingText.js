/**
 * useStreamingText — streaming 消息 v-html 更新节流
 *
 * 问题：streaming 期间每 30-50ms 一个 chunk，msg.text += chunk 触发 v-html
 * 销毁整个 DOM 子树并重新解析 HTML。renderContent 本身很快（~2ms），但浏览器
 * innerHTML 解析+layout+paint 在大文本时成为卡顿来源。
 *
 * 方案：对 streaming append 做 50ms 最小间隔节流。同帧内的多次变更合并为一次
 * v-html 更新，削减约 40-60% 的 DOM 解析次数。
 *
 * 用法：
 *   const { displayText } = useStreamingText(() => props.msg.text)
 *   // 模板中用 displayText 替代 msg.text:
 *   // v-html="renderContent(displayText, ...)"
 */

import { ref, watch, onBeforeUnmount } from 'vue'

const DEFAULT_MIN_INTERVAL = 50

/**
 * @param {() => string} textGetter — 返回当前消息文本的 getter
 * @param {{ minInterval?: number }} [opts]
 * @returns {{ displayText: import('vue').Ref<string>, flush: () => void }}
 */
export function useStreamingText(textGetter, { minInterval = DEFAULT_MIN_INTERVAL } = {}) {
  const displayText = ref(textGetter())
  const isStreaming = ref(false)
  let timer = null
  let settleTimer = null

  function resolveEffectiveInterval(len) {
    if (len > 16000) return Math.max(minInterval, 140)
    if (len > 4000) return Math.max(minInterval, 90)
    return minInterval
  }

  function clearTimers() {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    if (settleTimer) {
      clearTimeout(settleTimer)
      settleTimer = null
    }
  }

  function scheduleSettle(delay) {
    if (settleTimer) clearTimeout(settleTimer)
    settleTimer = setTimeout(() => {
      settleTimer = null
      if (!timer) isStreaming.value = false
    }, Math.max(delay, 80))
  }

  function flush() {
    clearTimers()
    isStreaming.value = false
    displayText.value = textGetter()
  }

  const unwatch = watch(
    textGetter,
    (newText, oldText) => {
      // 非 streaming append（新消息加载/切换/清空）→ 立即显示并退出流式态
      if (!newText || (oldText && !newText.startsWith(oldText))) {
        flush()
        return
      }
      if (newText === oldText) return
      isStreaming.value = true
      const interval = resolveEffectiveInterval(newText.length)
      // streaming append → 自适应节流（长消息自动降频，流停止后 settle 回完整高亮）
      if (!timer) {
        timer = setTimeout(() => {
          timer = null
          const latest = textGetter()
          displayText.value = latest
          scheduleSettle(resolveEffectiveInterval((latest || '').length))
        }, interval)
      }
    },
    { flush: 'sync' }
  )

  onBeforeUnmount(() => {
    clearTimers()
    unwatch?.()
  })

  return { displayText, isStreaming, flush }
}
