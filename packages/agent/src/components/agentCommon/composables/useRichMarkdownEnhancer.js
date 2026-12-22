/**
 * 富文本 Markdown 懒增强 composable（Mermaid 图表 + KaTeX 公式）。
 *
 * 性能约束：
 * - 普通消息（无闭合 Mermaid、无公式占位）在 O(1) querySelector 检查后直接返回，零异步模块加载。
 * - 主题切换时仅对包含 Mermaid 的容器重渲（命中内容哈希缓存时同步回填）。
 * - 隐藏容器 / 后台非活跃会话不加载也不渲染；组件卸载时清理观察器。
 */

import { computed, onActivated, onBeforeUnmount, onMounted, watch } from 'vue'
import { useClaudeThemeStore } from '../../../stores/claudeTheme.js'
import {
  detectActiveTheme,
  disconnectMermaidObserver,
  hydrateMermaidBlocks,
} from '../markdown/mermaidRuntime.js'
import {
  disconnectMathObserver,
  hydrateMathBlocks,
} from '../markdown/mathRuntime.js'

export function useRichMarkdownEnhancer(containerRef, watchSources = []) {
  let themeStore = null
  try {
    themeStore = useClaudeThemeStore()
  } catch (_) {
    themeStore = null
  }

  const currentTheme = computed(() => themeStore?.theme || detectActiveTheme(containerRef.value))

  function runHydrate() {
    const el = containerRef.value
    if (!el) return
    if (el.querySelector?.('.mermaid-block[data-mermaid-ready="1"]')) {
      void hydrateMermaidBlocks(el, { theme: currentTheme.value })
    }
    if (el.querySelector?.('[data-math-tex]:not([data-math-rendered="1"])')) {
      void hydrateMathBlocks(el)
    }
  }

  onMounted(runHydrate)
  onActivated(runHydrate)

  if (Array.isArray(watchSources) && watchSources.length) {
    watch(watchSources, runHydrate, { flush: 'post' })
  }

  watch(currentTheme, () => {
    const el = containerRef.value
    if (!el || !el.querySelector?.('.mermaid-block[data-mermaid-ready="1"]')) return
    void hydrateMermaidBlocks(el, { theme: currentTheme.value })
  }, { flush: 'post' })

  onBeforeUnmount(() => {
    const el = containerRef.value
    if (el) {
      disconnectMermaidObserver(el)
      disconnectMathObserver(el)
    }
  })

  return { runHydrate }
}
