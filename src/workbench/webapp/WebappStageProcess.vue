<template>
  <!--
    过程视图（单主舞台·模式三）：TaskEvent 时间线投影（append-only）。
    authorization 事件只展示摘要（数据包/范围），凭证本体永不出现在事件流。
  -->
  <div class="wa-process">
    <template v-if="timeline.events.length">
      <ol class="wa-process-list">
        <li v-for="event in timeline.events" :key="event.id" :class="`is-${event.kind}`">
          <span class="wa-process-dot" aria-hidden="true"></span>
          <div class="wa-process-body">
            <p class="wa-process-head">
              <b>{{ kindLabel(event.kind) }}</b>
              <span class="wa-process-time">{{ formatTime(event.at) }}</span>
            </p>
            <p v-if="event.text" class="wa-process-text">{{ event.text }}</p>
            <p v-if="packLine(event)" class="wa-process-meta">{{ packLine(event) }}</p>
          </div>
        </li>
      </ol>
    </template>
    <div v-else class="wa-process-empty">
      <p>{{ $t('webapp.process.empty') }}</p>
    </div>
  </div>
</template>

<script setup>
/**
 * WebappStageProcess —— 过程模式视图：projectTaskTimeline 的直接渲染。
 * 事件类型 → 文案/样式的映射集中在此（kindLabel），不散落模板。
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

defineOptions({ name: 'WebappStageProcess' })

const props = defineProps({
  controller: { type: Object, required: true },
})

const { t, locale } = useI18n()

const timeline = computed(() => props.controller.timeline.value)

const KIND_LABEL_KEYS = Object.freeze({
  'task-created': 'webapp.process.kindTaskCreated',
  'user-input': 'webapp.process.kindUserInput',
  authorization: 'webapp.process.kindAuthorization',
  'tool-call': 'webapp.process.kindToolCall',
  'tool-result': 'webapp.process.kindToolResult',
  'assistant-message': 'webapp.process.kindAssistantMessage',
  'report-generated': 'webapp.process.kindReportGenerated',
  'awaiting-confirmation': 'webapp.process.kindAwaiting',
  'confirmation-decision': 'webapp.process.kindDecision',
  error: 'webapp.process.kindError',
  'task-done': 'webapp.process.kindTaskDone',
  'task-cancelled': 'webapp.process.kindTaskCancelled',
})

function kindLabel(kind) {
  const key = KIND_LABEL_KEYS[kind]
  return key ? t(key) : kind
}

/** 授权/数据包事件的 meta 行（只含摘要字段，绝无凭证）。 */
function packLine(event) {
  const data = event.data
  if (!data) return ''
  const parts = []
  if (data.packs) parts.push(String(data.packs))
  if (typeof data.customers === 'number') parts.push(t('webapp.process.metaCustomers', { count: data.customers }))
  if (typeof data.contracts === 'number') parts.push(t('webapp.process.metaContracts', { count: data.contracts }))
  if (typeof data.drafts === 'number') parts.push(t('webapp.process.metaDrafts', { count: data.drafts }))
  if (typeof data.decision === 'string') parts.push(t(data.decision === 'confirmed' ? 'webapp.report.confirmed' : 'webapp.report.rejectedStatus'))
  return parts.join(' · ')
}

function formatTime(iso) {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleTimeString(locale.value || 'zh-CN', { hour12: false })
}
</script>

<style scoped>
.wa-process {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 20px 26px 28px;
  background: var(--cc-bg, #ffffff);
}

.wa-process-list {
  list-style: none;
  margin: 0;
  padding: 0 0 0 18px;
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 16px;
  max-width: 720px;
}
.wa-process-list::before {
  content: '';
  position: absolute;
  left: 3.5px;
  top: 6px;
  bottom: 6px;
  width: 1px;
  background: var(--cc-border-medium, #d4deea);
}
.wa-process-list li { position: relative; display: flex; gap: 12px; }
.wa-process-dot {
  position: absolute;
  left: -18px;
  top: 5px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--cc-text-muted, #94a3b8);
  border: 2px solid var(--cc-bg, #ffffff);
}
li.is-user-input .wa-process-dot { background: var(--cc-primary, #2563eb); }
li.is-authorization .wa-process-dot { background: var(--cc-warning, #d97706); }
li.is-error .wa-process-dot { background: var(--cc-danger, #dc2626); }
li.is-task-done .wa-process-dot,
li.is-report-generated .wa-process-dot { background: var(--cc-success, #16a34a); }

.wa-process-body { min-width: 0; flex: 1; }
.wa-process-head { margin: 0 0 3px; display: flex; align-items: baseline; gap: 10px; }
.wa-process-head b { font-size: 13px; color: var(--cc-text, #334155); }
.wa-process-time { font-size: 11.5px; color: var(--cc-text-muted, #94a3b8); }
.wa-process-text { margin: 0; font-size: 12.5px; line-height: 1.65; color: var(--cc-text-dim, #64748b); }
.wa-process-meta { margin: 4px 0 0; font-size: 11.5px; color: var(--cc-text-muted, #94a3b8); }

.wa-process-empty { margin: auto; color: var(--cc-text-muted, #94a3b8); font-size: 13px; }
</style>
