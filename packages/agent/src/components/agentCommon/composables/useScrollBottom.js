import { ref, watch, onMounted, onBeforeUnmount } from 'vue'

export function useScrollBottom(containerRef, { threshold = 200, atBottomRef } = {}) {
  const show = ref(false)
  const newMsgCount = ref(0)

  // 缓存 layout 属性，避免 scroll 事件中读 scrollHeight/clientHeight 触发强制重排
  let cachedScrollHeight = 0
  let cachedClientHeight = 0
  let lastObservedWidth = 0
  let widthChangePinUntil = 0

  function isElementHidden(el) {
    return !el || el.clientHeight <= 0 || el.scrollHeight <= 0
  }

  function refreshLayoutCache(el) {
    if (isElementHidden(el)) return
    cachedScrollHeight = el.scrollHeight
    cachedClientHeight = el.clientHeight
  }

  function isAtBottom() {
    return cachedScrollHeight - containerRef.value?.scrollTop - cachedClientHeight <= threshold
  }

  function onScroll() {
    const el = containerRef.value
    if (isElementHidden(el)) return
    if (cachedClientHeight <= 0 || cachedScrollHeight <= 0) {
      refreshLayoutCache(el)
    }
    // scroll 事件里只读 scrollTop（不触发重排），layout 属性已在 ResizeObserver 回调中缓存
    const atBottom = isAtBottom()
    if (!atBottom) widthChangePinUntil = 0
    show.value = !atBottom
    if (atBottom) newMsgCount.value = 0
    if (atBottomRef) atBottomRef.value = atBottom
  }

  function scrollToBottom(smooth = false) {
    const el = containerRef.value
    if (isElementHidden(el)) return
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'instant' })
    // 滚动后立即刷新缓存，避免后续 onScroll 用到旧值
    refreshLayoutCache(el)
    newMsgCount.value = 0
    show.value = false
    if (atBottomRef) atBottomRef.value = true
  }

  function bumpCount() {
    if (show.value) newMsgCount.value++
  }

  function scrollOrBump(smooth = false) {
    const el = containerRef.value
    if (isElementHidden(el)) return
    if (!show.value) scrollToBottom(smooth)
    else bumpCount()
  }

  let observer = null
  onMounted(() => {
    watch(containerRef, (el) => {
      observer?.disconnect()
      widthChangePinUntil = 0
      if (!el) {
        observer = null
        lastObservedWidth = 0
        return
      }
      lastObservedWidth = el.clientWidth > 0 ? el.clientWidth : 0
      observer = new ResizeObserver(() => {
        if (isElementHidden(el)) return
        const wasPinnedAtBottom = !show.value
        const nextWidth = el.clientWidth || 0
        const widthChanged = lastObservedWidth > 0 && nextWidth > 0 && Math.abs(nextWidth - lastObservedWidth) >= 2
        if (lastObservedWidth === 0 || widthChanged) {
          if (nextWidth > 0) lastObservedWidth = nextWidth
        }
        if (widthChanged) {
          widthChangePinUntil = Date.now() + 250
        }
        const reflowAfterWidthChange = !widthChanged
          && Date.now() <= widthChangePinUntil
          && cachedScrollHeight > 0
          && el.scrollHeight > cachedScrollHeight
        if (wasPinnedAtBottom && (widthChanged || reflowAfterWidthChange)) {
          el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight)
        }
        refreshLayoutCache(el)
        onScroll()
      })
      observer.observe(el)
      if (el.firstElementChild) observer.observe(el.firstElementChild)
    }, { immediate: true })
  })
  onBeforeUnmount(() => {
    observer?.disconnect()
  })

  /**
   * 同步布局缓存 + UI 状态（切 chat 后 restoreScroll 调用，避免按钮闪烁）。
   * 刷新 cachedScrollHeight/clientHeight，并基于当前位置更新 show/newMsgCount/atBottomRef。
   */
  function syncLayout() {
    const el = containerRef.value
    if (isElementHidden(el)) return
    if (el.clientWidth > 0) lastObservedWidth = el.clientWidth
    refreshLayoutCache(el)
    onScroll()
  }

  return { show, newMsgCount, scrollToBottom, scrollOrBump, onScroll, bumpCount, syncLayout }
}
