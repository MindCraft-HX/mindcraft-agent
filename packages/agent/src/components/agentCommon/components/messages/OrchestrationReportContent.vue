<template>
  <div class="orchestration-report-body">
    <div class="msg-text" v-html="renderContent(visibleText, source)"></div>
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
import { computed } from 'vue'
import { renderContent } from '../../render.js'

const props = defineProps({
  msg: { type: Object, required: true },
  text: { type: String, default: '' },
  source: { type: String, default: 'Agent:OrchestrationReport:text' },
})

const PREVIEW_LENGTH = 720
const COLLAPSE_THRESHOLD = 900

const expanded = computed(() => props.msg.expanded === true)
const collapsible = computed(() => props.text.length > COLLAPSE_THRESHOLD)
// 只在显示层生成预览；props.text / msg.text 始终保留完整汇报，展开时不重新读取或补数据。
const visibleText = computed(() => {
  if (!collapsible.value || expanded.value) return props.text
  return `${props.text.slice(0, PREVIEW_LENGTH).trimEnd()}…`
})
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
