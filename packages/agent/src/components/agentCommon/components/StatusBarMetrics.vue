<template>
  <div class="status-bar-metrics">
    <div class="sb-left">
      <span v-if="showModel && shortModel" class="sb-group">
        <span class="sb-icon">🤖</span>
        <span class="sb-val">{{ shortModel }}</span>
      </span>

      <span v-if="hasTokenData" class="sb-group">
        <span class="sb-icon">📊</span>
        <span class="sb-val">in {{ fmtK(inputDisplay) }}</span>
        <span class="sb-sep">/</span>
        <span class="sb-val">out {{ fmtK(outputDisplay) }}</span>
        <span v-if="hasCache" class="sb-sep">/</span>
        <span v-if="hasCache" class="sb-val sb-cache">cache {{ fmtK(cacheDisplay) }}</span>
      </span>

      <span
        v-if="m.contextWindow > 0 || compacting"
        class="sb-group sb-context-wrap"
        :class="{ 'sb-warn': contextPct > 80, 'sb-compacting': compacting, 'sb-compact-disabled': compactDisabled }"
        @click="compactContext"
      >
        <svg class="sb-ring" :class="{ 'sb-ring-spin': compacting }" viewBox="0 0 24 24" width="16" height="16">
          <circle class="sb-ring-bg" cx="12" cy="12" r="9" fill="none" stroke-width="2.5"/>
          <circle
            v-if="!compacting"
            class="sb-ring-fg"
            cx="12"
            cy="12"
            r="9"
            fill="none"
            stroke-width="2.5"
            :stroke-dasharray="`${contextPct * 0.5655} 56.55`"
            stroke-linecap="round"
            transform="rotate(-90 12 12)"
          />
          <circle
            v-else
            class="sb-ring-fg sb-ring-compacting"
            cx="12"
            cy="12"
            r="9"
            fill="none"
            stroke-width="2.5"
            stroke-dasharray="28 56.55"
            stroke-linecap="round"
            transform="rotate(-90 12 12)"
          />
        </svg>
        <span v-if="!compacting" class="sb-val">{{ contextPct }}%</span>
        <span v-else class="sb-val sb-compacting-text">{{ t(compactTitleKey) }}</span>
        <span class="sb-tooltip">
          <template v-if="!compacting">
            <span class="sb-tooltip-title">{{ contextTooltipText }}</span>
            <span class="sb-tooltip-sub">{{ t(compactHintKey) }}</span>
          </template>
          <span v-else class="sb-tooltip-title">{{ t(compactingKey) }}</span>
        </span>
      </span>
    </div>

    <div class="sb-right">
      <button
        v-if="backgroundTaskCount > 0"
        type="button"
        class="sb-group sb-background-task"
        @click.stop="emit('background-tasks-click')"
      >
        <span class="sb-background-dot"></span>
        <span class="sb-val">{{ t('agent.backgroundTasksRunning', { n: backgroundTaskCount }) }}</span>
      </button>
      <span v-if="finalizing" class="sb-group sb-finalizing">
        <span class="sb-dot"></span>
        <span class="sb-val">{{ t('agent.finalizing') }}</span>
      </span>
      <span v-else-if="m.thinking" class="sb-group sb-thinking">
        <span class="sb-dot"></span>
        <span class="sb-val">{{ t('agent.runningDuration', { time: formatDuration(displayDurationMs) }) }}</span>
      </span>
      <span v-else-if="displayDurationMs > 0" class="sb-group">
        <span class="sb-val">{{ t('agent.duration', { time: formatDuration(displayDurationMs) }) }}</span>
      </span>

      <span v-if="hasSpeed" class="sb-group">
        <span class="sb-icon">⚡</span>
        <span class="sb-val">out {{ m.speedOutputPerSec }}/s</span>
      </span>

      <span v-if="m.gitBranch" class="sb-group">
        <button
          v-if="gitInteractive"
          type="button"
          class="sb-git-btn"
          :aria-label="'Git: ' + m.gitBranch + (m.gitChanges > 0 ? ' (' + m.gitChanges + ' changes)' : '')"
          @click.stop="emit('git-click')"
        >
          <span class="sb-icon">🔀</span>
          <span class="sb-val sb-branch">{{ m.gitBranch }}</span>
          <span v-if="m.gitChanges > 0" class="sb-val sb-changes">({{ m.gitChanges }})</span>
        </button>
        <template v-else>
          <span class="sb-icon">🔀</span>
          <span class="sb-val sb-branch">{{ m.gitBranch }}</span>
          <span v-if="m.gitChanges > 0" class="sb-val sb-changes">({{ m.gitChanges }})</span>
        </template>
      </span>

      <span v-if="m.usageApiSessionPct != null" class="sb-group" :class="{ 'sb-warn': m.usageApiSessionPct > 80 }">
        <span class="sb-icon">⏱</span>
        <span class="sb-val">{{ m.usageApiSessionPct.toFixed(0) }}%</span>
      </span>
    </div>
  </div>
</template>

<script setup>
import { computed, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useAnimatedNumber } from '../composables/useAnimatedNumber.js'
import { shortModelName } from '../utils/modelDisplay.mjs'

const props = defineProps({
  metrics: { type: Object, required: true },
  liveDurationMs: { type: Number, default: 0 },
  thinkingStart: { type: Number, default: 0 },
  panelActive: { type: Boolean, default: true },
  compacting: { type: Boolean, default: false },
  compactDisabled: { type: Boolean, default: false },
  modelDisplay: { type: String, default: 'short' },
  showModel: { type: Boolean, default: true },
  compactTitleKey: { type: String, default: 'agent.compactTitle' },
  compactHintKey: { type: String, default: 'agent.compactHint' },
  compactingKey: { type: String, default: 'agent.compacting' },
  gitInteractive: { type: Boolean, default: false },
  backgroundTaskCount: { type: Number, default: 0 },
  finalizing: { type: Boolean, default: false },
})
const emit = defineEmits(['send-message', 'git-click', 'background-tasks-click'])
const { t } = useI18n()

const { display: inputDisplay, update: updateInput } = useAnimatedNumber()
const { display: outputDisplay, update: updateOutput } = useAnimatedNumber()
const { display: cacheDisplay, update: updateCache } = useAnimatedNumber()

watch(() => props.metrics.inputTokens, (nv) => { updateInput(nv, { snap: !props.metrics.thinking || !props.panelActive }) }, { immediate: true })
watch(() => props.metrics.outputTokens, (nv) => { updateOutput(nv, { snap: !props.metrics.thinking || !props.panelActive }) }, { immediate: true })
watch(() => props.metrics.cacheReadTokens || 0, (nv) => { updateCache(nv, { snap: !props.metrics.thinking || !props.panelActive }) }, { immediate: true })

const m = computed(() => props.metrics)

const shortModel = computed(() => {
  const model = String(m.value.model || '')
  if (!model) return ''
  // Legacy provider-prefixed `*-short` values also land on the unified short display.
  if (props.modelDisplay === 'full') return model
  return shortModelName(model)
})

const hasTokenData = computed(() => m.value.inputTokens > 0 || m.value.outputTokens > 0 || m.value.cacheReadTokens > 0)
const hasCache = computed(() => m.value.cacheReadTokens > 0)

const contextPct = computed(() => {
  if (!m.value.contextUsage || !m.value.contextWindow) return 0
  return Math.min(100, Math.round((m.value.contextUsage / m.value.contextWindow) * 100))
})

const contextTooltipText = computed(() => {
  if (!m.value.contextWindow) return ''
  return t('agent.contextUsed', {
    percent: contextPct.value,
    used: fmtK(m.value.contextUsage),
    total: fmtK(m.value.contextWindow),
  })
})

// 运行时长秒级跳动下沉到状态栏局部组件内，避免每秒反向重渲整个父壳（4800+ 行模板）。
const localLiveDurationMs = ref(0)
let localDurationTimer = null

function clearLocalDurationInterval() {
  if (localDurationTimer) {
    clearInterval(localDurationTimer)
    localDurationTimer = null
  }
}

function stopLocalDurationTimer() {
  clearLocalDurationInterval()
  localLiveDurationMs.value = 0
}

function syncLocalDurationTimer() {
  if (!m.value.thinking || props.liveDurationMs > 0 || !(props.thinkingStart > 0)) {
    stopLocalDurationTimer()
    return
  }
  if (!props.panelActive) {
    clearLocalDurationInterval()
    return
  }
  const startAt = props.thinkingStart
  localLiveDurationMs.value = Math.max(0, Date.now() - startAt)
  clearLocalDurationInterval()
  localDurationTimer = setInterval(() => {
    localLiveDurationMs.value = Math.max(0, Date.now() - startAt)
  }, 1000)
}

watch(
  [() => m.value.thinking, () => props.thinkingStart, () => props.liveDurationMs, () => props.panelActive],
  () => { syncLocalDurationTimer() },
  { immediate: true },
)

onUnmounted(() => {
  stopLocalDurationTimer()
})

const effectiveLiveDurationMs = computed(() => (
  props.liveDurationMs > 0 ? props.liveDurationMs : localLiveDurationMs.value
))

const displayDurationMs = computed(() => {
  if (m.value.thinking && effectiveLiveDurationMs.value > 0) return effectiveLiveDurationMs.value
  if (m.value.durationMs > 0) return m.value.durationMs
  return effectiveLiveDurationMs.value || 0
})

const hasSpeed = computed(() => m.value.speedOutputPerSec > 0)

function compactContext() {
  if (props.compacting || props.compactDisabled) return
  emit('send-message', '/compact')
}

function fmtK(n) {
  if (!n) return '0'
  if (n >= 1000) return (n / 1000).toFixed(1) + 'k'
  return String(Math.round(n))
}

function formatDuration(ms) {
  if (!ms) return '0s'
  const sec = Math.floor(ms / 1000)
  if (sec < 60) return sec + 's'
  const min = Math.floor(sec / 60)
  const rem = sec % 60
  if (min < 60) return `${min}m${rem > 0 ? rem + 's' : ''}`
  const hr = Math.floor(min / 60)
  const rMin = min % 60
  return `${hr}h${rMin > 0 ? rMin + 'm' : ''}`
}
</script>

<style scoped>
.status-bar-metrics {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 14px;
  font-size: 12px;
  color: var(--cc-statusbar-text);
  background: var(--cc-statusbar-bg);
  border-top: 1px solid var(--cc-statusbar-border);
  flex-shrink: 0;
  min-height: 28px;
  user-select: none;
}

.sb-left, .sb-right {
  display: flex;
  align-items: center;
  gap: 0;
}

.sb-right {
  gap: 0;
}

.sb-group {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0 8px;
  white-space: nowrap;
}

.sb-group:first-child { padding-left: 0; }

.sb-icon {
  font-size: 11px;
  opacity: 0.7;
}

.sb-val {
  color: var(--cc-text-secondary);
  font-weight: 500;
}

.sb-sep {
  color: var(--cc-text-dim);
  margin: 0 1px;
}

.sb-cache {
  color: var(--cc-statusbar-muted);
}

.sb-branch {
  max-width: 110px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.sb-changes {
  color: var(--cc-warning);
}

.sb-git-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0;
  border: none;
  background: transparent;
  color: inherit;
  font-size: inherit;
  font-family: inherit;
  line-height: inherit;
  cursor: pointer;
  border-radius: 3px;
  outline-offset: 1px;
}

.sb-git-btn:hover {
  background: var(--cc-bg-hover, #2a2a2a);
}

.sb-git-btn:focus-visible {
  outline: 1px solid var(--cc-accent, #4caf50);
}

.sb-warn .sb-val {
  color: var(--cc-warning);
}

.sb-thinking .sb-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--cc-success-text);
  animation: sb-pulse 1.5s ease-in-out infinite;
}

.sb-finalizing .sb-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--cc-warning);
  animation: sb-pulse 1.5s ease-in-out infinite;
}

.sb-background-task {
  border: none;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
  border-radius: 4px;
}
.sb-background-task:hover {
  background: var(--cc-bg-hover, #2a2a2a);
}
.sb-background-task:focus-visible {
  outline: 1px solid var(--cc-accent, #4caf50);
  outline-offset: 1px;
}

.sb-background-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--cc-success, #2f9e8f);
}

@keyframes sb-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.3; }
}

.sb-context-wrap {
  position: relative;
  cursor: pointer;
}

.sb-context-wrap:hover .sb-tooltip {
  display: flex;
}

.sb-ring {
  flex-shrink: 0;
  display: block;
}

.sb-ring-bg {
  stroke: var(--cc-border-light);
}

.sb-ring-fg {
  stroke: var(--cc-success-text);
  transition: stroke-dasharray 0.4s ease;
}

.sb-warn .sb-ring-fg {
  stroke: var(--cc-warning);
}

.sb-compacting,
.sb-compact-disabled {
  cursor: default;
}

.sb-ring-spin {
  animation: sb-ring-rotate 1.2s linear infinite;
}

@keyframes sb-ring-rotate {
  to { transform: rotate(360deg); }
}

.sb-ring-compacting {
  stroke: var(--cc-primary);
  transition: none;
}

.sb-compacting-text {
  color: var(--cc-primary) !important;
}

.sb-tooltip {
  display: none;
  flex-direction: column;
  gap: 4px;
  position: absolute;
  bottom: calc(100% + 8px);
  left: 50%;
  transform: translateX(-50%);
  background: var(--cc-bg-elevated);
  border: 1px solid var(--cc-border-light);
  border-radius: 6px;
  padding: 8px 12px;
  white-space: nowrap;
  width: max-content;
  pointer-events: none;
  z-index: 9999;
  box-shadow: 0 4px 16px var(--cc-shadow);
}

.sb-tooltip-title {
  font-size: 12px;
  color: var(--cc-text-secondary);
  font-weight: 400;
  line-height: 1.4;
  white-space: normal;
  max-width: 320px;
}

.sb-tooltip-sub {
  font-size: 11px;
  color: var(--cc-text-muted);
}
</style>
