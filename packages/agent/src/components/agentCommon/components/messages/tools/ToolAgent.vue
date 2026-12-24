<template>
  <!-- Legacy direct-mount compatibility: early callers supplied only msg.text, with no toolName. -->
  <div v-if="isLegacyBareMessage" ref="legacyPanelRef" class="agent-panel">
    <div class="agent-meta">
      <span v-if="legacyData.subagent_type" class="agent-tag">{{ legacyData.subagent_type }}</span>
      <span v-if="legacyData.model" class="agent-tag model">{{ legacyData.model }}</span>
    </div>
    <div v-if="legacyData.description" class="agent-desc agent-markdown" v-html="legacyDescriptionHtml"></div>
    <details v-if="legacyData.prompt" class="agent-prompt-details" @toggle="onLegacyPromptToggle">
      <summary>Prompt</summary>
      <div v-if="legacyPromptOpen" class="agent-prompt agent-markdown" v-html="legacyPromptHtml"></div>
    </details>
  </div>

  <!-- Single-line, Markdown-free header embedded in ToolMessageCard. -->
  <div
    v-else-if="part === 'header' && resolvedCard"
    class="subagent-header-bar"
    :class="[`is-kind-${resolvedCard.kind}`, { 'is-error': resolvedCard.isError }]"
  >
    <span class="subagent-action-badge" :class="`is-${resolvedCard.kind}`">
      {{ actionBadgeText }}
    </span>
    <span v-if="resolvedCard.roleLabel" class="subagent-role-pill" :title="resolvedCard.roleLabel">
      <span class="subagent-role-dot" aria-hidden="true" />
      <span class="subagent-role-label">{{ resolvedCard.roleLabel }}</span>
    </span>
    <span v-if="showAgentType" class="subagent-tag is-type">{{ resolvedCard.agentType }}</span>
    <span
      v-if="resolvedCard.modelInfo"
      class="subagent-tag is-model"
      :title="resolvedCard.modelInfo.model"
    >{{ resolvedCard.modelInfo.shortModel }}</span>
    <span v-if="resolvedCard.workspaceMode" class="subagent-tag">
      {{ workspaceText }}
    </span>
    <span v-if="resolvedCard.isBackground" class="subagent-tag is-background">
      {{ tWithFallback('subagentCard.background', '后台运行', 'Background') }}
    </span>
    <span v-if="resolvedCard.agentIdShort" class="subagent-agent-id">#{{ resolvedCard.agentIdShort }}</span>
    <span
      v-if="!expanded && !resolvedCard.isError && resolvedCard.singleLinePreview"
      class="subagent-inline-preview"
      :title="resolvedCard.singleLinePreview"
    >{{ resolvedCard.singleLinePreview }}</span>
    <span
      v-else-if="!expanded && resolvedCard.isError && resolvedCard.errorMessage"
      class="subagent-inline-error"
      :title="resolvedCard.errorMessage"
    >{{ resolvedCard.errorMessage }}</span>
  </div>

  <!-- Expanded task briefing + report. Also the backward-compatible default detail mode. -->
  <div v-else-if="resolvedCard" ref="agentPanelRef" class="subagent-detail-body">
    <div v-if="resolvedCard.isError" class="subagent-error-banner" role="alert">
      {{ resolvedCard.errorMessage || tWithFallback('subagentCard.unknownError', '子代理执行失败', 'Subagent execution failed') }}
    </div>

    <section v-if="resolvedCard.promptMarkdown" class="subagent-section">
      <div class="subagent-section-title">
        <span class="subagent-section-marker" aria-hidden="true" />
        {{ promptSectionTitle }}
      </div>
      <div class="subagent-markdown-box is-prompt">
        <div
          class="subagent-markdown-content agent-markdown"
          :class="{ 'is-collapsed': promptCollapsible && !promptExpanded }"
          v-html="renderedPrompt"
        ></div>
        <button
          v-if="promptCollapsible"
          type="button"
          class="subagent-expand-btn"
          :aria-expanded="promptExpanded ? 'true' : 'false'"
          @click.stop="promptExpanded = !promptExpanded"
        >{{ promptExpanded
          ? tWithFallback('subagentCard.collapsePrompt', '收起指令', 'Collapse instructions')
          : tWithFallback('subagentCard.expandPrompt', '展开完整指令', 'Show full instructions') }}</button>
      </div>
    </section>

    <section
      v-if="resolvedCard.resultMarkdown || resolvedCard.statusItems.length"
      class="subagent-section"
    >
      <div class="subagent-section-title is-result">
        <span class="subagent-section-marker" aria-hidden="true" />
        {{ tWithFallback('subagentCard.result', '执行结果', 'Result') }}
      </div>

      <div v-if="resolvedCard.statusItems.length" class="subagent-status-list">
        <div
          v-for="(item, index) in resolvedCard.statusItems"
          :key="item.id || item.label || index"
          class="subagent-status-row"
          :class="`is-${item.state}`"
        >
          <span class="subagent-status-dot" aria-hidden="true" />
          <span class="subagent-status-name">
            {{ item.label || (item.agentIdShort ? `#${item.agentIdShort}` : `${tWithFallback('subagentCard.agent', '子代理', 'Agent')} ${index + 1}`) }}
          </span>
          <span v-if="item.agentIdShort && item.label" class="subagent-agent-id">#{{ item.agentIdShort }}</span>
          <span class="subagent-status-badge" :class="`is-${item.state}`">{{ statusLabel(item.state) }}</span>
          <span v-if="item.summary" class="subagent-status-summary" :title="item.summary">{{ item.summary }}</span>
        </div>
      </div>

      <div v-if="resolvedCard.resultMarkdown" class="subagent-markdown-box is-result">
        <div
          class="subagent-markdown-content agent-markdown"
          :class="{ 'is-collapsed': resultCollapsible && !resultExpanded }"
          v-html="renderedResult"
        ></div>
        <button
          v-if="resultCollapsible"
          type="button"
          class="subagent-expand-btn"
          :aria-expanded="resultExpanded ? 'true' : 'false'"
          @click.stop="resultExpanded = !resultExpanded"
        >{{ resultExpanded
          ? tWithFallback('subagentCard.collapseResult', '收起结果', 'Collapse result')
          : tWithFallback('subagentCard.expandResult', '展开完整结果', 'Show full result') }}</button>
      </div>
    </section>

    <div v-if="hasFooter" class="subagent-status-footer">
      <div class="subagent-footer-meta">
        <span v-if="resolvedCard.agentIdShort" class="subagent-footer-id">
          {{ tWithFallback('subagentCard.sessionId', '子代理会话', 'Subagent session') }}
          <code>#{{ resolvedCard.agentIdShort }}</code>
        </span>
        <span v-if="resolvedCard.workspaceMode">{{ workspaceText }}</span>
        <span v-if="resolvedCard.isRunning" class="subagent-running-label">
          {{ tWithFallback('subagentCard.running', '运行中', 'Running') }}
        </span>
      </div>
      <button
        v-if="hasRawDebug"
        type="button"
        class="subagent-raw-btn"
        :aria-expanded="showRaw ? 'true' : 'false'"
        @click.stop="showRaw = !showRaw"
      >{{ tWithFallback('subagentCard.rawData', '原始数据', 'Raw data') }} {{ showRaw ? '▴' : '▾' }}</button>
    </div>

    <div v-if="showRaw && hasRawDebug" class="subagent-raw-panel">
      <div v-if="resolvedCard.rawDebug.input" class="subagent-raw-section">
        <div class="subagent-raw-label">{{ tWithFallback('subagentCard.rawInput', '输入参数', 'Input') }}</div>
        <pre class="subagent-raw-pre">{{ resolvedCard.rawDebug.input }}</pre>
      </div>
      <div v-if="resolvedCard.rawDebug.output" class="subagent-raw-section">
        <div class="subagent-raw-label">{{ tWithFallback('subagentCard.rawOutput', '原始返回', 'Raw output') }}</div>
        <pre class="subagent-raw-pre">{{ resolvedCard.rawDebug.output }}</pre>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, getCurrentInstance, ref } from 'vue'
import { normalizeSubagentCard } from './subagentCard.mjs'
import { renderContent, sliceMarkdownAtSafeBoundary } from '../../../render.js'
import { useRichMarkdownEnhancer } from '../../../composables/useRichMarkdownEnhancer.js'

const props = defineProps({
  msg: { type: Object, required: true },
  card: { type: Object, default: null },
  part: { type: String, default: 'detail' }, // 'header' | 'detail'; detail preserves legacy callers
  expanded: { type: Boolean, default: true },
})

const globalProperties = getCurrentInstance()?.appContext?.config?.globalProperties || {}
const translate = key => (typeof globalProperties.$t === 'function' ? globalProperties.$t(key) : key)
const te = key => (typeof globalProperties.$te === 'function' ? globalProperties.$te(key) : false)
const isZhLocale = computed(() => {
  const localeValue = globalProperties.$i18n?.locale?.value ?? globalProperties.$i18n?.locale
  const rawLocale = typeof localeValue === 'string' ? localeValue.toLowerCase() : ''
  if (rawLocale) return rawLocale.startsWith('zh')
  return /[一-鿿]/.test(String(translate('agent.thinkingEffort') || ''))
})

function tWithFallback(key, zhFallback, enFallback = zhFallback) {
  if (te(key)) return translate(key)
  const resolved = translate(key)
  if (resolved && resolved !== key) return resolved
  return isZhLocale.value ? zhFallback : enFallback
}

const promptExpanded = ref(false)
const resultExpanded = ref(false)
const showRaw = ref(false)
const agentPanelRef = ref(null)
const legacyPanelRef = ref(null)
const legacyPromptOpen = ref(false)
const FULL_RENDER_CHAR_LIMIT = 12000

const isLegacyBareMessage = computed(() => !props.card && !props.msg?.toolName && !props.msg?.rawType)
const legacyData = computed(() => {
  const raw = props.msg?.text
  if (!raw || typeof raw !== 'string') return {}
  try { return JSON.parse(raw) } catch (_) { return {} }
})
const legacyDescriptionHtml = computed(() => (
  isLegacyBareMessage.value && legacyData.value.description
    ? renderContent(String(legacyData.value.description), 'Agent:ToolAgent:description')
    : ''
))
const legacyPromptHtml = computed(() => (
  isLegacyBareMessage.value && legacyPromptOpen.value && legacyData.value.prompt
    ? renderContent(String(legacyData.value.prompt), 'Agent:ToolAgent:prompt')
    : ''
))
function onLegacyPromptToggle(event) {
  legacyPromptOpen.value = Boolean(event?.target?.open)
}
useRichMarkdownEnhancer(legacyPanelRef, [legacyDescriptionHtml, legacyPromptHtml])

const resolvedCard = computed(() => props.card || normalizeSubagentCard(props.msg))
const actionBadgeText = computed(() => {
  const card = resolvedCard.value
  return card ? tWithFallback(card.badgeKey, card.actionBadge, card.actionBadgeEn) : ''
})
const showAgentType = computed(() => {
  const card = resolvedCard.value
  if (!card?.agentType) return false
  return card.agentType.trim().toLowerCase() !== String(card.roleLabel || '').trim().toLowerCase()
})
const workspaceText = computed(() => {
  const mode = resolvedCard.value?.workspaceMode || ''
  if (mode === 'branch') return tWithFallback('subagentCard.workspaceBranch', '隔离工作区', 'Isolated workspace')
  if (mode === 'share') return tWithFallback('subagentCard.workspaceShare', '共享工作区', 'Shared workspace')
  return mode
})
const promptSectionTitle = computed(() => {
  switch (resolvedCard.value?.kind) {
    case 'message': return tWithFallback('subagentCard.messageBody', '消息正文', 'Message')
    case 'define': return tWithFallback('subagentCard.systemPrompt', '系统提示词', 'System prompt')
    case 'swarm': return tWithFallback('subagentCard.workflowBrief', '协作简报', 'Workflow brief')
    default: return tWithFallback('subagentCard.prompt', '任务指令', 'Task instructions')
  }
})

function isCollapsibleMarkdown(text) {
  const source = String(text || '')
  return source.length > 480 || source.split('\n').length > 6
}

const promptCollapsible = computed(() => isCollapsibleMarkdown(resolvedCard.value?.promptMarkdown))
const resultCollapsible = computed(() => isCollapsibleMarkdown(resolvedCard.value?.resultMarkdown))

// These render texts intentionally do not depend on promptExpanded/resultExpanded. For ordinary
// content the exact same HTML is CSS-clamped; toggling only changes a class. Oversized content is
// cut at a safe Markdown boundary before the parser is ever invoked.
const promptRenderText = computed(() => {
  if (props.part !== 'detail' || !props.expanded) return ''
  const fullText = resolvedCard.value?.promptMarkdown || ''
  return fullText.length > FULL_RENDER_CHAR_LIMIT
    ? sliceMarkdownAtSafeBoundary(fullText, FULL_RENDER_CHAR_LIMIT)
    : fullText
})
const resultRenderText = computed(() => {
  if (props.part !== 'detail' || !props.expanded) return ''
  const fullText = resolvedCard.value?.resultMarkdown || ''
  return fullText.length > FULL_RENDER_CHAR_LIMIT
    ? sliceMarkdownAtSafeBoundary(fullText, FULL_RENDER_CHAR_LIMIT)
    : fullText
})
const renderedPrompt = computed(() => (
  promptRenderText.value ? renderContent(promptRenderText.value, 'Agent:ToolAgent:prompt') : ''
))
const renderedResult = computed(() => (
  resultRenderText.value ? renderContent(resultRenderText.value, 'Agent:ToolAgent:result') : ''
))
useRichMarkdownEnhancer(agentPanelRef, [promptRenderText, resultRenderText])

const hasRawDebug = computed(() => Boolean(
  resolvedCard.value?.rawDebug?.input || resolvedCard.value?.rawDebug?.output,
))
const hasFooter = computed(() => Boolean(
  hasRawDebug.value || resolvedCard.value?.agentIdShort
  || resolvedCard.value?.workspaceMode || resolvedCard.value?.isRunning,
))

function statusLabel(state) {
  if (state === 'completed') return tWithFallback('subagentCard.statusCompleted', '已完成', 'Completed')
  if (state === 'error') return tWithFallback('subagentCard.statusError', '失败', 'Failed')
  if (state === 'running') return tWithFallback('subagentCard.statusRunning', '运行中', 'Running')
  return tWithFallback('subagentCard.statusPending', '等待中', 'Pending')
}
</script>

<style scoped>
/* Bare-message legacy mode (kept for direct mounts from early integrations/tests). */
.agent-panel {
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.agent-meta { display: flex; gap: 6px; align-items: center; }
.agent-tag {
  font-size: 10px;
  padding: 1px 7px;
  border-radius: 10px;
  background: var(--cc-info-bg);
  color: var(--cc-info-text);
}
.agent-tag.model { background: var(--cc-warning-bg); color: var(--cc-primary); }
.agent-desc {
  font-size: 12px;
  color: var(--cc-text-secondary);
  line-height: 1.4;
  white-space: normal;
  word-break: break-word;
}
.agent-desc :deep(.agent-markdown > :first-child),
.agent-prompt :deep(.agent-markdown > :first-child) { margin-top: 0; }
.agent-desc :deep(.agent-markdown > :last-child),
.agent-prompt :deep(.agent-markdown > :last-child) { margin-bottom: 0; }
.agent-prompt-details { border-top: 1px solid var(--cc-bg-tertiary); margin-top: 2px; }
.agent-prompt-details > summary {
  cursor: pointer;
  font-size: 11px;
  color: var(--cc-text-dim);
  padding: 5px 0 3px;
  user-select: none;
}
.agent-prompt {
  margin: 0;
  padding: 6px 0;
  font-size: 11px;
  color: var(--cc-text-muted);
  line-height: 1.5;
  font-family: inherit;
  white-space: normal;
  word-break: break-word;
  max-height: 320px;
  overflow: auto;
}
.agent-prompt :deep(.code-block) { margin: 6px 0; }

/* Header: deliberately compact and visually distinct from cross-session orchestration. */
.subagent-header-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-width: 0;
  overflow: hidden;
}
.subagent-action-badge {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  height: 19px;
  padding: 0 7px;
  border: 1px solid color-mix(in srgb, var(--cc-tool-color-agent, var(--cc-primary)) 34%, transparent);
  border-radius: 5px;
  background: color-mix(in srgb, var(--cc-tool-color-agent, var(--cc-primary)) 12%, transparent);
  color: var(--cc-tool-color-agent, var(--cc-primary));
  font-size: 11px;
  font-weight: 650;
  white-space: nowrap;
}
.subagent-action-badge.is-message,
.subagent-action-badge.is-wait {
  color: var(--cc-info-text);
  background: var(--cc-info-bg);
  border-color: var(--cc-info-border, var(--cc-border));
}
.subagent-action-badge.is-define,
.subagent-action-badge.is-manage {
  color: var(--cc-text-secondary);
  background: var(--cc-bg-elevated);
  border-color: var(--cc-border);
}
.subagent-role-pill {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 250px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 20px;
  padding: 0 8px;
  border: 1px solid var(--cc-border-strong, var(--cc-border));
  border-radius: 999px;
  background: var(--cc-bg-secondary);
  color: var(--cc-text);
  font-size: 11.5px;
  font-weight: 600;
}
.subagent-role-dot {
  flex-shrink: 0;
  width: 6px;
  height: 6px;
  border-radius: 2px;
  background: var(--cc-tool-color-agent, var(--cc-primary));
  transform: rotate(45deg);
}
.subagent-role-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.subagent-tag {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  height: 18px;
  padding: 0 6px;
  border: 1px solid var(--cc-border);
  border-radius: 4px;
  background: var(--cc-bg-elevated);
  color: var(--cc-text-muted);
  font-size: 10.5px;
  white-space: nowrap;
}
.subagent-tag.is-type {
  color: var(--cc-info-text);
  background: var(--cc-info-bg);
}
.subagent-tag.is-model {
  max-width: 170px;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--cc-primary);
  background: var(--cc-warning-bg);
  font-family: var(--mc-code-font-family, 'Cascadia Code', Consolas, monospace);
}
.subagent-agent-id {
  flex-shrink: 0;
  color: var(--cc-text-dim);
  font-family: var(--mc-code-font-family, 'Cascadia Code', Consolas, monospace);
  font-size: 10.5px;
}
.subagent-inline-preview,
.subagent-inline-error {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  color: var(--cc-text-dim);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.subagent-inline-error { color: var(--cc-error-text); }

/* Detail briefing and report. */
.subagent-detail-body {
  display: flex;
  flex-direction: column;
  gap: 9px;
  padding: 9px 10px 8px;
  border-top: 1px solid var(--cc-border);
  background: var(--cc-bg-tertiary);
}
.subagent-section {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}
.subagent-section-title {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--cc-text-secondary);
  font-size: 11px;
  font-weight: 650;
  letter-spacing: 0.15px;
}
.subagent-section-marker {
  width: 3px;
  height: 11px;
  border-radius: 2px;
  background: var(--cc-tool-color-agent, var(--cc-primary));
}
.subagent-section-title.is-result .subagent-section-marker { background: var(--cc-success); }
.subagent-markdown-box {
  position: relative;
  overflow: hidden;
  border: 1px solid var(--cc-border);
  border-radius: 6px;
  background: var(--cc-bg-secondary);
}
.subagent-markdown-box.is-prompt { border-left: 2.5px solid color-mix(in srgb, var(--cc-tool-color-agent, var(--cc-primary)) 65%, var(--cc-border)); }
.subagent-markdown-box.is-result { border-left: 2.5px solid color-mix(in srgb, var(--cc-success) 62%, var(--cc-border)); }
.subagent-markdown-content {
  box-sizing: border-box;
  padding: 8px 11px;
  color: var(--cc-text);
  font-size: 12px;
  line-height: 1.58;
  white-space: normal;
  word-break: break-word;
}
.subagent-markdown-content.is-collapsed {
  max-height: 140px;
  overflow: hidden;
  -webkit-mask-image: linear-gradient(to bottom, #000 70%, transparent 100%);
  mask-image: linear-gradient(to bottom, #000 70%, transparent 100%);
}
.subagent-markdown-content :deep(.agent-markdown > :first-child) { margin-top: 0; }
.subagent-markdown-content :deep(.agent-markdown > :last-child) { margin-bottom: 0; }
.subagent-markdown-content :deep(.code-block) { max-width: 100%; margin: 6px 0; }
.subagent-markdown-content :deep(table) { font-size: 11px; }
.subagent-expand-btn {
  width: 100%;
  padding: 4px 10px;
  border: 0;
  border-top: 1px dashed var(--cc-border);
  background: color-mix(in srgb, var(--cc-bg-elevated) 60%, var(--cc-bg-secondary));
  color: var(--cc-tool-color-agent, var(--cc-primary));
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}
.subagent-expand-btn:hover { background: var(--cc-bg-hover); }

/* Structured wait/manage/swarm states. */
.subagent-status-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.subagent-status-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  padding: 5px 8px;
  border: 1px solid var(--cc-border);
  border-radius: 5px;
  background: var(--cc-bg-secondary);
  font-size: 11px;
}
.subagent-status-dot {
  flex-shrink: 0;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--cc-text-dim);
}
.subagent-status-row.is-running .subagent-status-dot {
  background: var(--cc-success);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--cc-success) 20%, transparent);
}
.subagent-status-row.is-error .subagent-status-dot { background: var(--cc-error); }
.subagent-status-name {
  flex-shrink: 0;
  max-width: 190px;
  overflow: hidden;
  color: var(--cc-text);
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.subagent-status-badge {
  flex-shrink: 0;
  padding: 0 5px;
  border-radius: 4px;
  background: var(--cc-bg-elevated);
  color: var(--cc-text-muted);
  font-size: 10px;
}
.subagent-status-badge.is-completed { color: var(--cc-success-text, var(--cc-success)); background: var(--cc-success-bg); }
.subagent-status-badge.is-running { color: var(--cc-info-text); background: var(--cc-info-bg); }
.subagent-status-badge.is-error { color: var(--cc-error-text); background: var(--cc-error-bg); }
.subagent-status-summary {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  color: var(--cc-text-dim);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.subagent-error-banner {
  padding: 7px 10px;
  border: 1px solid var(--cc-error-border);
  border-radius: 6px;
  background: var(--cc-error-bg);
  color: var(--cc-error-text);
  font-size: 12px;
  line-height: 1.5;
  word-break: break-word;
}
.subagent-status-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 18px;
  color: var(--cc-text-dim);
  font-size: 10.5px;
}
.subagent-footer-meta {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.subagent-footer-id code {
  color: var(--cc-text-muted);
  font-family: var(--mc-code-font-family, 'Cascadia Code', Consolas, monospace);
}
.subagent-running-label { color: var(--cc-success-text, var(--cc-success)); }
.subagent-raw-btn {
  flex-shrink: 0;
  padding: 1px 4px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--cc-text-faint, var(--cc-text-dim));
  font-family: inherit;
  font-size: 10.5px;
  cursor: pointer;
  opacity: 0.75;
}
.subagent-raw-btn:hover { color: var(--cc-text-secondary); opacity: 1; }
.subagent-raw-panel {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 6px;
  border-top: 1px dashed var(--cc-border);
}
.subagent-raw-section { display: flex; flex-direction: column; gap: 2px; }
.subagent-raw-label {
  color: var(--cc-text-dim);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.3px;
  text-transform: uppercase;
}
.subagent-raw-pre {
  max-height: 170px;
  margin: 0;
  padding: 6px 8px;
  overflow: auto;
  border: 1px solid var(--cc-border);
  border-radius: 5px;
  background: var(--cc-bg-code-deep, var(--cc-bg-secondary));
  color: var(--cc-text-dim);
  font-family: var(--mc-code-font-family, 'Cascadia Code', Consolas, monospace);
  font-size: 11px;
  line-height: 1.45;
  white-space: pre-wrap;
  word-break: break-word;
}
</style>
