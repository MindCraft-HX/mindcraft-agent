<template>
  <div class="orchestration-report-body">
    <div ref="reportContentRef" class="msg-text" v-html="renderContent(visibleText, source)"></div>
    <button
      v-if="collapsible"
      type="button"
      class="orchestration-report-toggle"
      :aria-expanded="expanded"
      @click="msg.expanded = !msg.expanded"
    >{{ expanded ? $t('agent.orchestrationReportCollapse') : $t('agent.orchestrationReportExpand') }}</button>
  </div>
</template>

<script setup>
import { computed, ref } from 'vue'
import { renderContent } from '../../render.js'
import { useRichMarkdownEnhancer } from '../../composables/useRichMarkdownEnhancer.js'

const props = defineProps({
  msg: { type: Object, required: true },
  text: { type: String, default: '' },
  source: { type: String, default: 'Agent:OrchestrationReport:text' },
})

const PREVIEW_LENGTH = 720
const COLLAPSE_THRESHOLD = 900

const expanded = computed(() => props.msg.expanded === true)
const collapsible = computed(() => props.text.length > COLLAPSE_THRESHOLD)

function buildSafeReportPreview(fullText, previewLength) {
  const normalized = String(fullText || '').replace(/\r\n/g, '\n')
  let sliced = normalized.slice(0, previewLength).trimEnd()
  const lines = sliced.split('\n')
  let inFence = false
  let openFenceLineIdx = -1
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim()
    if (!inFence) {
      if (/^```([\w-]+)?\s*$/.test(trimmed)) {
        inFence = true
        openFenceLineIdx = i
      }
    } else if (trimmed.startsWith('```')) {
      inFence = false
      openFenceLineIdx = -1
    }
  }
  if (!inFence) {
    const lastTrimmed = (lines[lines.length - 1] || '').trim()
    if (/^`{1,2}$/.test(lastTrimmed)) {
      sliced = lines.slice(0, -1).join('\n').trimEnd()
    }
    return `${sliced}…`
  }
  if (openFenceLineIdx === lines.length - 1) {
    const beforeFence = lines.slice(0, openFenceLineIdx).join('\n').trimEnd()
    return `${beforeFence}…`
  }
  return `${sliced}\n\`\`\`\n…`
}

// 只在显示层生成预览；props.text / msg.text 始终保留完整汇报，展开时不重新读取或补数据。
const visibleText = computed(() => {
  if (!collapsible.value || expanded.value) return props.text
  return buildSafeReportPreview(props.text, PREVIEW_LENGTH)
})

const reportContentRef = ref(null)
useRichMarkdownEnhancer(reportContentRef, [visibleText])
</script>

<style scoped>
.orchestration-report-body {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
}
.msg-text {
  white-space: pre-wrap;
  word-break: break-word;
}
.orchestration-report-toggle {
  border: 0;
  border-top: 1px solid currentColor;
  background: transparent;
  color: inherit;
  padding: 4px 0 0;
  font: inherit;
  font-size: 12px;
  line-height: 1.5;
  text-decoration: underline;
  text-underline-offset: 2px;
  cursor: pointer;
  opacity: 0.86;
}
.orchestration-report-toggle:hover,
.orchestration-report-toggle:focus-visible {
  opacity: 1;
}
.orchestration-report-toggle:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: 2px;
}
</style>
