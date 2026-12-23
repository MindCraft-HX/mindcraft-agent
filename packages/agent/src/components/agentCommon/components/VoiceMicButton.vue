<template>
  <div ref="rootRef" class="voice-mic-wrap">
    <button
      type="button"
      class="voice-mic-btn"
      :class="{
        'is-listening': isListening,
        'is-speaking': isListening && speaking,
        'is-installing': isInstalling && !isListening,
        'is-popover-open': downloadPopoverOpen,
      }"
      :disabled="disabled && !isListening"
      :title="buttonTooltip"
      :aria-label="buttonTooltip"
      :aria-pressed="isListening ? 'true' : 'false'"
      data-testid="voice-mic-btn"
      @pointerdown="onPointerDown"
      @click="onButtonClick"
    >
      <!-- Outer shrinking ring during final 1.5s of silence countdown -->
      <svg
        v-if="isListening && silenceCountdownRatio > 0"
        class="voice-silence-ring"
        width="28"
        height="28"
        viewBox="0 0 28 28"
        aria-hidden="true"
      >
        <circle
          class="voice-silence-ring-track"
          cx="14"
          cy="14"
          r="12"
          fill="none"
          stroke-width="1.6"
        />
        <circle
          class="voice-silence-ring-progress"
          cx="14"
          cy="14"
          r="12"
          fill="none"
          stroke-width="1.8"
          :stroke-dasharray="SILENCE_RING_CIRCUMFERENCE"
          :stroke-dashoffset="silenceRingDashoffset"
        />
      </svg>

      <!-- State 3: Listening -> 3 live RMS audio bars (GPU compositor scaleY, 0 layout) -->
      <span v-if="isListening" class="voice-wave-bars" aria-hidden="true">
        <span
          v-for="(scale, idx) in barScales"
          :key="idx"
          class="voice-wave-bar"
          :style="{ transform: `scaleY(${scale})` }"
        ></span>
      </span>

      <!-- State 2: Downloading -> Circular progress ring -->
      <span v-else-if="isInstalling" class="voice-dl-ring-wrap" aria-hidden="true">
        <svg class="voice-dl-ring" width="20" height="20" viewBox="0 0 20 20">
          <circle
            class="voice-dl-ring-track"
            cx="10"
            cy="10"
            r="7.5"
            fill="none"
            stroke-width="1.8"
          />
          <circle
            class="voice-dl-ring-fill"
            cx="10"
            cy="10"
            r="7.5"
            fill="none"
            stroke-width="1.8"
            :stroke-dasharray="DL_RING_CIRCUMFERENCE"
            :stroke-dashoffset="downloadRingDashoffset"
          />
        </svg>
        <svg class="voice-dl-arrow" width="9" height="9" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
          <path d="M6 2.2v6.6" />
          <polyline points="3.5 6.5 6 9 8.5 6.5" />
        </svg>
      </span>

      <!-- State 1: Idle -> Crisp linear vector microphone + subtle uninstalled indicator -->
      <span v-else class="voice-mic-icon-wrap" aria-hidden="true">
        <svg
          class="voice-mic-svg"
          width="14"
          height="14"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          stroke-width="1.6"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <rect x="5.5" y="1.8" width="5" height="7.4" rx="2.5" />
          <path d="M3.3 7.2a4.7 4.7 0 0 0 9.4 0" />
          <line x1="8" y1="11.9" x2="8" y2="14.2" />
          <line x1="5.6" y1="14.2" x2="10.4" y2="14.2" />
        </svg>
        <span v-if="!modelInstalled" class="voice-mic-dl-dot"></span>
      </span>
    </button>

    <!-- Lightweight inline on-demand download / permission popover -->
    <div
      v-if="downloadPopoverOpen"
      class="voice-popover"
      role="dialog"
      data-testid="voice-download-popover"
      @click.stop
    >
      <!-- Microphone permission blocked guide -->
      <template v-if="permissionDenied">
        <div class="voice-popover-header">
          <span class="voice-popover-title">{{ $t('settings.voicePermDeniedTitle') }}</span>
          <button type="button" class="voice-popover-close" :title="$t('common.close')" @click="closePopover">✕</button>
        </div>
        <p class="voice-popover-desc">{{ $t('settings.voicePermDeniedDesc') }}</p>
        <div class="voice-popover-actions">
          <button
            type="button"
            class="voice-popover-btn voice-popover-btn--primary"
            data-testid="voice-open-privacy-popover-btn"
            @click="openPrivacySettings"
          >{{ $t('settings.voiceSystemPrivacyBtn') }}</button>
        </div>
      </template>

      <!-- Active download progress -->
      <template v-else-if="isInstalling">
        <div class="voice-popover-header">
          <span class="voice-popover-title">{{ $t('settings.voicePopoverTitle') }}</span>
          <span class="voice-popover-pct">{{ Math.round(downloadPercent) }}%</span>
        </div>
        <div class="voice-progress-bar">
          <div class="voice-progress-fill" :style="{ width: `${downloadPercent}%` }"></div>
        </div>
        <div class="voice-popover-meta">
          <span>{{ formattedTransferredMB }} / {{ formattedTotalMB }} MB</span>
          <span v-if="formattedSpeedMBps">{{ formattedSpeedMBps }} MB/s</span>
        </div>
        <div class="voice-popover-actions">
          <button
            type="button"
            class="voice-popover-btn"
            data-testid="voice-popover-cancel-btn"
            @click="onCancelDownload"
          >{{ $t('settings.voiceCancelDownload') }}</button>
        </div>
      </template>

      <!-- First-time on-demand download prompt -->
      <template v-else>
        <div class="voice-popover-header">
          <span class="voice-popover-title">{{ $t('settings.voicePopoverTitle') }}</span>
          <button type="button" class="voice-popover-close" :title="$t('common.close')" @click="closePopover">✕</button>
        </div>
        <p class="voice-popover-desc">{{ $t('settings.voicePopoverDesc') }}</p>
        <div v-if="installError" class="voice-popover-error">{{ installError }}</div>
        <div class="voice-popover-actions">
          <button
            type="button"
            class="voice-popover-btn"
            @click="closePopover"
          >{{ $t('common.cancel') }}</button>
          <button
            type="button"
            class="voice-popover-btn voice-popover-btn--primary"
            data-testid="voice-popover-install-btn"
            @click="onStartDownload"
          >{{ $t('settings.voicePopoverDownloadStart') }}</button>
        </div>
      </template>
    </div>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref, unref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useVoiceDictation } from '../composables/useVoiceDictation.js'

defineOptions({ name: 'VoiceMicButton' })

const props = defineProps({
  dictation: { type: Object, default: null },
  textarea: { type: [Object, Function], default: null },
  getText: { type: Function, default: null },
  setText: { type: Function, default: null },
  scopeKey: { type: String, default: '' },
  onCommitScopeDraft: { type: Function, default: null },
  disabled: { type: Boolean, default: false },
  active: { type: Boolean, default: true },
  priority: { type: Number, default: 10 },
})

const emit = defineEmits(['auto-send'])

const { t } = useI18n()
const rootRef = ref(null)

function resolvePropTextarea() {
  if (typeof props.textarea === 'function') return props.textarea()
  return unref(props.textarea) || null
}

const controller = props.dictation || useVoiceDictation({
  getTextarea: resolvePropTextarea,
  getText: () => (props.getText ? props.getText() : (resolvePropTextarea()?.value || '')),
  setText: (val, caret) => {
    if (props.setText) props.setText(val, caret)
    else {
      const el = resolvePropTextarea()
      if (el) el.value = val
    }
  },
  getScopeKey: () => props.scopeKey,
  onCommitScopeDraft: props.onCommitScopeDraft,
  onAutoSend: (text) => emit('auto-send', text),
  isDisabled: () => props.disabled,
  isActive: () => props.active,
  priority: props.priority,
})

const {
  modelInstalled,
  isInstalling,
  installProgress,
  installError,
  isListening,
  speaking,
  rms,
  silenceCountdownRatio,
  downloadPopoverOpen,
  permissionDenied,
  shortcutLabel,
} = controller

const SILENCE_RING_CIRCUMFERENCE = Number((2 * Math.PI * 12).toFixed(2))
const DL_RING_CIRCUMFERENCE = Number((2 * Math.PI * 7.5).toFixed(2))

const silenceRingDashoffset = computed(() => {
  const ratio = Math.min(1, Math.max(0, Number(silenceCountdownRatio.value) || 0))
  return Number((SILENCE_RING_CIRCUMFERENCE * (1 - ratio)).toFixed(2))
})

const downloadPercent = computed(() => {
  const pct = Number(installProgress.value?.percent) || 0
  return Math.min(100, Math.max(0, pct))
})

const downloadRingDashoffset = computed(() => {
  return Number((DL_RING_CIRCUMFERENCE * (1 - downloadPercent.value / 100)).toFixed(2))
})

const formattedTransferredMB = computed(() => {
  const bytes = Number(installProgress.value?.transferredBytes) || 0
  return (bytes / (1024 * 1024)).toFixed(1)
})

const formattedTotalMB = computed(() => {
  const bytes = Number(installProgress.value?.totalBytes) || 157225135
  return Math.max(1, Math.round(bytes / (1024 * 1024)))
})

const formattedSpeedMBps = computed(() => {
  const bps = Number(installProgress.value?.speedBps) || 0
  if (bps <= 0) return ''
  return (bps / (1024 * 1024)).toFixed(1)
})

const barScales = computed(() => {
  const rawRms = Math.max(0, Number(rms.value) || 0)
  const norm = Math.min(1, Math.pow(rawRms * 7.5, 0.65))
  const base = speaking.value ? Math.max(0.28, norm) : norm * 0.45
  const s1 = Number(((4 + base * 7.5) / 16).toFixed(3))
  const s2 = Number(((5 + Math.min(1, base * 1.22) * 10.5) / 16).toFixed(3))
  const s3 = Number(((4 + base * 8.5) / 16).toFixed(3))
  return [s1, s2, s3]
})

const isAutoSendActive = computed(() => {
  const autoSend = controller.autoSendEnabled !== undefined
    ? Boolean(unref(controller.autoSendEnabled))
    : true
  const silenceMs = controller.silenceTimeoutMs !== undefined
    ? Number(unref(controller.silenceTimeoutMs))
    : 3500
  const mode = controller.dictationMode !== undefined
    ? String(unref(controller.dictationMode))
    : 'continuous'
  return autoSend && silenceMs > 0 && mode !== 'ptt'
})

const buttonTooltip = computed(() => {
  if (isListening.value) {
    return isAutoSendActive.value
      ? t('settings.voiceTooltipListeningAutoSend')
      : t('settings.voiceTooltipListening')
  }
  if (isInstalling.value) {
    return t('settings.voiceTooltipDownloading', { percent: Math.round(downloadPercent.value) })
  }
  const keyStr = shortcutLabel.value
  if (keyStr) {
    return t('settings.voiceTooltipIdleWithKey', { keys: keyStr })
  }
  return t('settings.voiceTooltipIdleNoKey')
})

function onPointerDown() {
  controller.triggerWarmup()
}

function onButtonClick() {
  void controller.toggleDictation()
}

function onStartDownload() {
  void controller.startDownloadAndAutoListen()
}

function onCancelDownload() {
  void controller.cancelDownload()
}

function closePopover() {
  downloadPopoverOpen.value = false
}

function openPrivacySettings() {
  controller.openSystemMicrophoneSettings()
  downloadPopoverOpen.value = false
}

function onDocumentPointerDown(event) {
  if (!downloadPopoverOpen.value) return
  const root = rootRef.value
  if (root && event?.target && !root.contains(event.target)) {
    downloadPopoverOpen.value = false
  }
}

onMounted(() => {
  if (typeof document !== 'undefined') {
    document.addEventListener('mousedown', onDocumentPointerDown)
  }
})

onBeforeUnmount(() => {
  if (typeof document !== 'undefined') {
    document.removeEventListener('mousedown', onDocumentPointerDown)
  }
})

defineExpose({
  isListening,
  isInstalling,
  speaking,
  rms,
  silenceCountdownRatio,
  startListening: controller.startListening,
  stop: controller.flushAndStop,
  flushAndStop: controller.flushAndStop,
  flushBeforeSend: controller.flushBeforeSend,
  flushAndStopOnScopeChange: controller.flushAndStopOnScopeChange,
  toggleDictation: controller.toggleDictation,
  controller,
})
</script>

<style scoped>
.voice-mic-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
}

.voice-mic-btn {
  position: relative;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--cc-text-secondary);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: color 0.14s, background 0.14s, border-color 0.14s, box-shadow 0.18s;
}

.voice-mic-btn:hover:not(:disabled) {
  color: var(--cc-text);
  background: var(--cc-bg-hover);
}

.voice-mic-btn:disabled {
  opacity: 0.38;
  cursor: default;
}

.voice-mic-btn.is-popover-open:not(.is-listening) {
  color: var(--cc-primary);
  background: var(--cc-bg-hover);
}

.voice-mic-btn.is-installing {
  color: var(--cc-primary);
}

.voice-mic-btn.is-listening {
  color: var(--cc-primary);
  background: color-mix(in srgb, var(--cc-primary) 14%, transparent);
  border-color: color-mix(in srgb, var(--cc-primary) 34%, transparent);
}

.voice-mic-btn.is-speaking {
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--cc-primary) 20%, transparent);
}

.voice-mic-icon-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.voice-mic-dl-dot {
  position: absolute;
  right: -2px;
  bottom: -1px;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--cc-primary);
  box-shadow: 0 0 0 1.5px var(--cc-bg-secondary);
}

.voice-wave-bars {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 2.2px;
  height: 16px;
}

.voice-wave-bar {
  width: 2.2px;
  height: 16px;
  border-radius: 2px;
  background: currentColor;
  transform-origin: center center;
  will-change: transform;
  transition: transform 0.08s ease-out;
}

.voice-silence-ring {
  position: absolute;
  inset: -1px;
  width: 28px;
  height: 28px;
  pointer-events: none;
  transform: rotate(-90deg);
}

.voice-silence-ring-track {
  stroke: color-mix(in srgb, var(--cc-primary) 16%, transparent);
}

.voice-silence-ring-progress {
  stroke: var(--cc-primary);
  stroke-linecap: round;
  transition: stroke-dashoffset 0.07s linear;
}

.voice-dl-ring-wrap {
  position: relative;
  width: 20px;
  height: 20px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.voice-dl-ring {
  transform: rotate(-90deg);
}

.voice-dl-ring-track {
  stroke: var(--cc-border-strong);
}

.voice-dl-ring-fill {
  stroke: var(--cc-primary);
  stroke-linecap: round;
  transition: stroke-dashoffset 0.15s ease;
}

.voice-dl-arrow {
  position: absolute;
  color: var(--cc-primary);
}

/* Inline floating download / permission popover */
.voice-popover {
  position: absolute;
  right: 0;
  bottom: calc(100% + 8px);
  width: 258px;
  padding: 11px 12px;
  border-radius: 10px;
  background: var(--cc-bg-elevated);
  border: 1px solid var(--cc-border-strong);
  box-shadow: 0 10px 28px var(--cc-shadow);
  color: var(--cc-text);
  z-index: 120;
  display: flex;
  flex-direction: column;
  gap: 8px;
  text-align: left;
}

.voice-popover-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.voice-popover-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--cc-text);
  line-height: 1.35;
}

.voice-popover-pct {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--cc-primary);
  font-variant-numeric: tabular-nums;
}

.voice-popover-close {
  width: 20px;
  height: 20px;
  padding: 0;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--cc-text-dim);
  font-size: 12px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.voice-popover-close:hover {
  color: var(--cc-text);
  background: var(--cc-bg-hover);
}

.voice-popover-desc {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.48;
  color: var(--cc-text-dim);
}

.voice-popover-error {
  padding: 5px 8px;
  border-radius: 6px;
  background: var(--cc-error-bg);
  border: 1px solid var(--cc-error-border);
  color: var(--cc-error-text);
  font-size: 11px;
  line-height: 1.4;
  word-break: break-word;
}

.voice-progress-bar {
  width: 100%;
  height: 5px;
  border-radius: 3px;
  background: var(--cc-border);
  overflow: hidden;
}

.voice-progress-fill {
  height: 100%;
  border-radius: 3px;
  background: var(--cc-primary);
  transition: width 0.14s ease-out;
}

.voice-popover-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  color: var(--cc-text-dim);
  font-variant-numeric: tabular-nums;
}

.voice-popover-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  margin-top: 2px;
}

.voice-popover-btn {
  height: 26px;
  padding: 0 10px;
  border-radius: 6px;
  border: 1px solid var(--cc-border-strong);
  background: var(--cc-bg-secondary);
  color: var(--cc-text-secondary);
  font-size: 11.5px;
  font-family: inherit;
  cursor: pointer;
  transition: color 0.12s, background 0.12s, border-color 0.12s;
}

.voice-popover-btn:hover {
  color: var(--cc-text);
  border-color: var(--cc-border-hover);
  background: var(--cc-bg-hover);
}

.voice-popover-btn--primary {
  background: var(--cc-primary);
  border-color: var(--cc-primary);
  color: var(--cc-btn-primary-text);
  font-weight: 500;
}

.voice-popover-btn--primary:hover {
  background: var(--cc-primary-hover);
  border-color: var(--cc-primary-hover);
  color: var(--cc-btn-primary-text);
}
</style>
