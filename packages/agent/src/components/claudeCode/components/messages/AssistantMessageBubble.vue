<template>
  <div class="msg-assistant">
    <div class="assistant-avatar mindcraft-flow-win-iconfont  icon-mindcraft-claude1"></div>
    <div class="assistant-content">
      <ApiErrorCard v-if="parsedApiError" :error="parsedApiError" />
      <div v-else ref="contentRef" v-html="renderContent(displayText, 'ClaudeCode:AssistantBubble', { streaming: isStreaming })"></div>
      <TokenMetaRow v-if="msg._turnTokens" v-bind="msg._turnTokens" />
    </div>
  </div>
</template>

<script setup>
import { computed, ref } from 'vue'
import { renderContent } from '../../../agentCommon/render.js'
import { useStreamingText } from '../../../agentCommon/composables/useStreamingText.js'
import { useRichMarkdownEnhancer } from '../../../agentCommon/composables/useRichMarkdownEnhancer.js'
import { parseApiError } from '../../../agentCommon/utils/apiErrorParser.mjs'
import TokenMetaRow from '../../../agentCommon/components/TokenMetaRow.vue'
import ApiErrorCard from '../../../agentCommon/components/messages/ApiErrorCard.vue'
import '../../../agentCommon/markdown.css'

const props = defineProps({
  msg: { type: Object, required: true },
})

// T179 Phase 3.1: streaming 期间 v-html 更新节流 + 未闭合代码块轻量高亮/分段前缀缓存
const { displayText, isStreaming } = useStreamingText(() => props.msg.text)
const contentRef = ref(null)
useRichMarkdownEnhancer(contentRef, [displayText, isStreaming])
const parsedApiError = computed(() => (isStreaming.value ? null : parseApiError(props.msg)))

// 快速判断：不含任何 markdown 标记时直接渲染纯文本，跳过正则和 v-html
</script>

<style scoped>
/* 助手消息 */
.msg-assistant { display: flex; gap: 9px; align-items: flex-start; padding: 2px 14px; }
.assistant-avatar {
  width: 22px; height: 22px; border-radius: 5px; flex-shrink: 0; margin-top: 2px;
  background: var(--cc-assistant-bg); border: 1px solid var(--cc-assistant-border);
  display: flex; align-items: center; justify-content: center;
  font-size: 10px; color: var(--cc-assistant-label);
}
.assistant-content {
  flex: 1; min-width: 0; line-height: 1.65; color: var(--cc-assistant-text);
  word-break: break-word; font-size: var(--mc-chat-font-size, 13px); white-space: pre-wrap;
}
.assistant-content:deep(.agent-markdown),
.assistant-content.agent-markdown { color: inherit; }

/* highlight.js token 颜色 */
:deep(.hljs-keyword)  { color: var(--cc-hljs-keyword); }
:deep(.hljs-built_in) { color: var(--cc-hljs-built-in); }
:deep(.hljs-string)   { color: var(--cc-hljs-string); }
:deep(.hljs-number)   { color: var(--cc-hljs-number); }
:deep(.hljs-comment)  { color: var(--cc-hljs-comment); font-style: italic; }
:deep(.hljs-function) { color: var(--cc-hljs-function); }
:deep(.hljs-title)    { color: var(--cc-hljs-function); }
:deep(.hljs-params)   { color: var(--cc-hljs-params); }
:deep(.hljs-variable) { color: var(--cc-hljs-params); }
:deep(.hljs-attr)     { color: var(--cc-hljs-params); }
:deep(.hljs-name)     { color: var(--cc-hljs-type); }
:deep(.hljs-tag)      { color: var(--cc-hljs-tag); }
:deep(.hljs-type)     { color: var(--cc-hljs-type); }
:deep(.hljs-literal)  { color: var(--cc-hljs-tag); }
:deep(.hljs-operator) { color: var(--cc-hljs-operator); }
:deep(.hljs-punctuation) { color: var(--cc-hljs-operator); }

.assistant-content :deep(.code-block) {
  background: var(--cc-assistant-code-bg) !important; border: 1px solid var(--cc-assistant-code-border); border-radius: 6px;
  box-sizing: border-box;
}
.assistant-content :deep(.code-block .code-header) {
  color: var(--cc-assistant-label);
  background: color-mix(in srgb, var(--cc-assistant-code-bg) 82%, #fff 18%);
}
.assistant-content :deep(.code-block pre),
.assistant-content :deep(.code-block code) {
  color: var(--cc-assistant-text);
}
.assistant-content :deep(.inline-code) {
  background: var(--cc-assistant-inline-code-bg); border-radius: 3px; padding: 1px 5px;
  font-size: var(--mc-code-font-size, 12px); color: var(--cc-assistant-inline-code-text);
  font-family: var(--mc-code-font-family, 'Cascadia Code', Consolas, monospace);
}
.assistant-content :deep(.md-h1),
.assistant-content :deep(.md-h2),
.assistant-content :deep(.md-h3),
.assistant-content :deep(.md-h4),
.assistant-content :deep(.md-strong-line) { color: var(--cc-assistant-heading); }
.assistant-content :deep(.md-link) { color: var(--cc-assistant-heading); }
.assistant-content :deep(a.inline-code.md-file-link) {
  color: var(--cc-assistant-inline-code-text);
  border-bottom-color: currentColor;
}
.assistant-content :deep(.md-blockquote) {
  border-left-color: var(--cc-assistant-table-border);
  color: var(--cc-text-secondary);
}
.assistant-content :deep(.md-table-wrap) {
  display: inline-block;
  max-width: 100%; overflow-x: auto;
  margin: 8px 0; border: 1px solid var(--cc-assistant-table-border); border-radius: 6px;
}
.assistant-content :deep(.md-table) { border-collapse: collapse; font-size: 11px; }
.assistant-content :deep(.md-table th),
.assistant-content :deep(.md-table td) { border-right: 1px solid var(--cc-border); border-bottom: 1px solid var(--cc-border); text-align: left; }
.assistant-content :deep(.md-table th) { color: var(--cc-assistant-th-text); background: var(--cc-assistant-th-bg); font-weight: 600; position: sticky; top: 0; }
.assistant-content :deep(.md-table td) { color: var(--cc-assistant-td-text); }
.assistant-content :deep(.md-table th:last-child),
.assistant-content :deep(.md-table td:last-child) { border-right: none; }
</style>

