import { getCurrentInstance, ref, onUnmounted } from 'vue'

/**
 * 低频步进数字动画：在真实样本之间按 ~120ms 步进 3 拍追赶目标值，
 * 避免 60fps 逐帧 rAF 抢占输入与流式渲染帧预算，同时严格遵守“仅在真实样本间插值、不虚构增长”。
 *
 * 用法：
 *   const { display, update } = useAnimatedNumber()
 *   watch(() => sourceValue, (nv) => update(nv))
 *   模板中：{{ fmtK(display) }}
 *
 * 行为：
 *   - 首次 update / reset 后首次增长：直接同步显示值（无基线不插值）
 *   - 正常增长：低频步进（默认 120ms × 3 拍）收敛到目标值（值始终取整）
 *   - 重置/切 tab（newTarget < display）：立即同步，不播放递减动画
 *   - 同一值重复 update：无操作
 */
export function useAnimatedNumber({ stepIntervalMs = 120, maxSteps = 3 } = {}) {
  const display = ref(0)
  let target = 0
  let initialized = false
  let snapNext = false // reset 后首次增长直接 snap，避免 session 切换时动画
  let remainingSteps = 0
  let timer = null

  function clearTimer() {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
  }

  function step() {
    timer = null
    if (display.value >= target || remainingSteps <= 1) {
      display.value = target
      remainingSteps = 0
      return
    }
    const delta = Math.ceil((target - display.value) / remainingSteps)
    display.value = Math.min(target, display.value + Math.max(1, delta))
    remainingSteps -= 1
    if (display.value >= target || remainingSteps <= 0) {
      display.value = target
      remainingSteps = 0
      return
    }
    timer = setTimeout(step, stepIntervalMs)
    if (typeof timer?.unref === 'function') timer.unref()
  }

  function update(newTarget, options = {}) {
    const shouldSnap = options?.snap === true

    // 数据回退（切 tab / 新 session / 上游修正采样）→ 立即同步，不播放反向动画。
    if (newTarget < display.value || newTarget < target) {
      clearTimer()
      display.value = newTarget
      target = newTarget
      remainingSteps = 0
      initialized = true
      snapNext = true
      return
    }

    // 值未变 → 跳过
    if (newTarget === target) return
    if (shouldSnap) {
      clearTimer()
      display.value = newTarget
      target = newTarget
      remainingSteps = 0
      initialized = true
      snapNext = false
      return
    }

    // 首次调用 / reset 后首次增长 → 直接同步（无基线不插值）
    if (!initialized || target === 0 || snapNext) {
      clearTimer()
      initialized = true
      snapNext = false
      display.value = newTarget
      target = newTarget
      remainingSteps = 0
      return
    }

    // 正常增长：收敛为最多 maxSteps 拍低频步进，仅向真实样本收敛
    target = newTarget
    const diff = target - display.value
    const steps = Math.min(maxSteps, Math.max(1, diff))
    if (steps <= 1) {
      clearTimer()
      display.value = target
      remainingSteps = 0
      return
    }
    remainingSteps = steps
    if (!timer) {
      timer = setTimeout(step, stepIntervalMs)
      if (typeof timer?.unref === 'function') timer.unref()
    }
  }

  function reset() {
    clearTimer()
    display.value = 0
    target = 0
    initialized = false
    snapNext = false
    remainingSteps = 0
  }

  if (getCurrentInstance()) {
    onUnmounted(() => {
      clearTimer()
    })
  }

  return { display, update, reset }
}
