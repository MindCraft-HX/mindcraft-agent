<template>
  <div class="orchestration-report-body">
    <div
      ref="reportContentRef"
      class="msg-text agent-markdown"
      :class="{ 'is-collapsed': collapsible && !expanded }"
      v-html="renderedContent"
    ></div>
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
import { renderContent, sliceMarkdownAtSafeBoundary } from '../../render.js'
import { useRichMarkdownEnhancer } from '../../composables/useRichMarkdownEnhancer.js'

const props = defineProps({
  msg: { type: Object, required: true },
  text: { type: String, default: '' },
  source: { type: String, default: 'Agent:OrchestrationReport:text' },
})

const FULL_RENDER_CHAR_LIMIT = 12000
const COLLAPSE_THRESHOLD = 900

const expanded = computed(() => props.msg.expanded === true)
const collapsible = computed(() => props.text.length > COLLAPSE_THRESHOLD)

// 中短汇报缩略/展开共享同一份 HTML：切换仅改 CSS，不触碰 Markdown 源码或 DOM。
// 仅超长汇报在缩略态启用结构安全熔断，展开时再渲染完整原文。
const visibleText = computed(() => {
  if (!collapsible.value || props.text.length <= FULL_RENDER_CHAR_LIMIT || expanded.value) return props.text
  return sliceMarkdownAtSafeBoundary(props.text, FULL_RENDER_CHAR_LIMIT)
})
const renderedContent = computed(() => renderContent(visibleText.value, props.source))

const reportContentRef = ref(null)
useRichMarkdownEnhancer(reportContentRef, [visibleText])
</script>

<style scoped>
.orchestration-report-body {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  min-width: 0;
  max-width: 100%;
}
.msg-text {
  min-width: 0;
  max-width: 100%;
  white-space: normal;
  word-break: break-word;
}
.msg-text.is-collapsed {
  max-height: 180px;
  overflow: hidden;
  -webkit-mask-image: linear-gradient(to bottom, #000 72%, transparent 100%);
  mask-image: linear-gradient(to bottom, #000 72%, transparent 100%);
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
