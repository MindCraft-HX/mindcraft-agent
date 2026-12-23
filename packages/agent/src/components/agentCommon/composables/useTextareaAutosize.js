import { onUnmounted } from 'vue'

/**
 * textarea autosize rAF 合并 — Phase 5
 *
 * 同一帧内多次输入只 resize 一次，避免每次 input 事件中同步读写 layout。
 * 保留 paste / send clear 等场景的显式 resizeNow()。
 *
 * 用法：
 *   const autosize = useTextareaAutosize()
 *   autosize.bindTextarea(inputEl.value)     // 绑定 DOM 元素（自动 resize 已有内容）
 *   autosize.scheduleResize()                // rAF 合并的 resize（input handler 中调用）
 *   autosize.resizeNow()                     // 立即 resize（粘贴/清空/mention 后调用）
 */

export function useTextareaAutosize({ maxHeight = 160, minHeight = 22 } = {}) {
  let el = null
  let rafId = null
  let lastHeight = 0
  let lastLen = -1
  let lastHasNewline = false
  let lastClientWidth = 0
  let baseMinHeight = minHeight

  function resetTrackedState() {
    lastHeight = 0
    lastLen = -1
    lastHasNewline = false
    lastClientWidth = 0
    baseMinHeight = minHeight
  }

  function measureAndApply({ force = false } = {}) {
    if (!el) return
    const hasTextProp = typeof el.value === 'string'
    if (!hasTextProp) {
      el.style.height = 'auto'
      const nextH = Math.min(el.scrollHeight, maxHeight)
      el.style.height = nextH + 'px'
      lastHeight = nextH
      return
    }

    const text = el.value
    const len = text.length
    const hasNewline = text.includes('\n')
    const clientWidth = typeof el.clientWidth === 'number' ? el.clientWidth : 0
    const widthChanged = lastClientWidth > 0 && clientWidth > 0 && clientWidth !== lastClientWidth

    if (!force && !widthChanged && lastHeight > 0) {
      // 内容与宽度未变：零 DOM 读写
      if (len === lastLen && hasNewline === lastHasNewline) return

      // 单行短文本且当前处于单行最小高度：绝无换行可能，O(1) 短路
      const safeSingleLineChars = clientWidth > 0
        ? Math.max(8, Math.floor((clientWidth - 16) / 16))
        : 12
      if (!hasNewline && lastHeight <= baseMinHeight && len <= safeSingleLineChars) {
        lastLen = len
        lastHasNewline = false
        if (clientWidth > 0) lastClientWidth = clientWidth
        return
      }

      // 已达 maxHeight 且仍在增字（未删减行数）：高度已封顶，O(1) 短路
      const isGrowingOrSame = len >= lastLen && (hasNewline || !lastHasNewline)
      if (lastHeight >= maxHeight && isGrowingOrSame) {
        lastLen = len
        lastHasNewline = hasNewline
        if (clientWidth > 0) lastClientWidth = clientWidth
        return
      }

      // 删字但已处于单行最小高度且无换行：无法继续收缩，O(1) 短路
      if (!isGrowingOrSame && !hasNewline && lastHeight <= baseMinHeight) {
        lastLen = len
        lastHasNewline = false
        if (clientWidth > 0) lastClientWidth = clientWidth
        return
      }

      // 增字未触顶：仅只读 el.scrollHeight，不先写 height='auto' 弄脏布局
      if (isGrowingOrSame) {
        const sh = el.scrollHeight
        if (sh > lastHeight) {
          const nextH = Math.min(sh, maxHeight)
          if (nextH !== lastHeight) {
            el.style.height = nextH + 'px'
            lastHeight = nextH
          }
        }
        lastLen = len
        lastHasNewline = hasNewline
        if (clientWidth > 0) lastClientWidth = clientWidth
        return
      }
    }

    // 首次测量 / 删字收缩 / 宽度变化 / 显式 force：重置 auto 测量真实高度
    el.style.height = 'auto'
    const rawH = el.scrollHeight
    const nextH = Math.min(rawH, maxHeight)
    el.style.height = nextH + 'px'
    lastHeight = nextH
    if (!hasNewline && len === 0 && rawH > 0 && rawH <= maxHeight) {
      baseMinHeight = rawH
    } else if (!hasNewline && len <= 8 && rawH > 0 && rawH <= 40) {
      baseMinHeight = Math.max(minHeight, rawH)
    }
    lastLen = len
    lastHasNewline = hasNewline
    if (clientWidth > 0) lastClientWidth = clientWidth
  }

  /** 绑定 textarea DOM 元素，并立即 resize 适配已有内容（如 draft 恢复） */
  function bindTextarea(textarea) {
    el = textarea
    resetTrackedState()
    resizeNow()
  }

  /** rAF 合并 resize — 同一帧内多次调用只执行一次 */
  function scheduleResize() {
    if (rafId != null || !el) return
    rafId = requestAnimationFrame(() => {
      rafId = null
      measureAndApply({ force: false })
    })
  }

  /** 立即 resize — 用于粘贴 / 发送清空 / applyMention 等需同步高度的场景 */
  function resizeNow() {
    if (rafId != null) {
      cancelAnimationFrame(rafId)
      rafId = null
    }
    measureAndApply({ force: true })
  }

  onUnmounted(() => {
    if (rafId != null) cancelAnimationFrame(rafId)
    el = null
    rafId = null
    resetTrackedState()
  })

  return { bindTextarea, scheduleResize, resizeNow }
}
