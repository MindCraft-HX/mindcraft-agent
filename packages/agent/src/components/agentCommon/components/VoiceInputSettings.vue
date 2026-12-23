<template>
  <div class="vi-panel">
    <!-- 1. 本地离线语音引擎卡片 -->
    <section class="vi-section">
      <div class="vi-section-title">{{ $t('settings.voiceEngineSection') }}</div>

      <div class="vi-engine-card" data-testid="voice-engine-card">
        <div class="vi-engine-top">
          <div class="vi-engine-icon" aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
              <rect x="5.5" y="1.8" width="5" height="7.4" rx="2.5" />
              <path d="M3.3 7.2a4.7 4.7 0 0 0 9.4 0" />
              <line x1="8" y1="11.9" x2="8" y2="14.2" />
              <line x1="5.6" y1="14.2" x2="10.4" y2="14.2" />
            </svg>
          </div>
          <div class="vi-engine-info">
            <div class="vi-engine-title-row">
              <span class="vi-engine-name">{{ $t('settings.voiceEngineTitle') }}</span>
              <span
                class="vi-status-badge"
                :class="{
                  'is-ready': modelInstalled && !isInstalling,
                  'is-downloading': isInstalling,
                  'is-missing': !modelInstalled && !isInstalling,
                }"
                data-testid="voice-engine-status-badge"
              >{{ engineStatusText }}</span>
            </div>
            <div class="vi-engine-features">{{ $t('settings.voiceEngineFeatures') }}</div>
          </div>
        </div>

        <!-- 下载进度条 -->
        <div v-if="isInstalling" class="vi-download-box" data-testid="voice-settings-progress">
          <div class="vi-progress-track">
            <div class="vi-progress-fill" :style="{ width: `${downloadPercent}%` }"></div>
          </div>
          <div class="vi-progress-meta">
            <span>{{ Math.round(downloadPercent) }}% · {{ formattedTransferredMB }} / {{ formattedTotalMB }} MB</span>
            <span v-if="formattedSpeedMBps">{{ formattedSpeedMBps }} MB/s</span>
          </div>
        </div>

        <!-- 已安装元信息 -->
        <div v-else-if="modelInstalled" class="vi-engine-meta">
          <span class="vi-meta-pill">{{ $t('settings.voiceDiskUsage', { size: formattedDiskUsage }) }}</span>
          <span class="vi-meta-sep">·</span>
          <span class="vi-meta-pill" :class="{ 'is-active': status.workerState === 'ready' }">{{ workerRuntimeLabel }}</span>
        </div>

        <!-- 未安装说明 -->
        <div v-else class="vi-engine-hint">
          {{ $t('settings.voiceStatusNotInstalledHint', { size: expectedDownloadMB }) }}
        </div>

        <div v-if="actionError || installError" class="vi-error-banner">
          {{ actionError || installError }}
        </div>

        <div class="vi-engine-actions">
          <template v-if="isInstalling">
            <button
              type="button"
              class="vi-btn"
              data-testid="voice-cancel-install-btn"
              @click="handleCancelInstall"
            >{{ $t('settings.voiceCancelDownload') }}</button>
          </template>
          <template v-else-if="modelInstalled">
            <button
              type="button"
              class="vi-btn"
              :disabled="busyAction"
              data-testid="voice-repair-btn"
              @click="handleRepairModel"
            >{{ $t('settings.voiceRepairModel') }}</button>
            <button
              type="button"
              class="vi-btn vi-btn--danger"
              :disabled="busyAction"
              data-testid="voice-remove-btn"
              @click="handleRemoveModel"
            >{{ $t('settings.voiceRemoveModel') }}</button>
          </template>
          <template v-else>
            <button
              type="button"
              class="vi-btn vi-btn--primary"
              :disabled="busyAction"
              data-testid="voice-install-btn"
              @click="handleInstallModel"
            >{{ $t('settings.voiceDownloadNow') }}</button>
          </template>
        </div>
      </div>
    </section>

    <!-- 2. 听写交互与 VAD 参数卡片 -->
    <section class="vi-section">
      <div class="vi-section-header">
        <div class="vi-section-title">{{ $t('settings.voiceInteractionSection') }}</div>
        <button
          v-if="isVadCustomized"
          type="button"
          class="vi-reset-link"
          data-testid="voice-vad-reset-btn"
          @click="handleResetVadDefaults"
        >{{ $t('settings.voiceVadResetDefaults') }}</button>
      </div>

      <div class="vi-row">
        <div class="vi-row-info">
          <div class="vi-row-label">{{ $t('settings.voiceAutoSend') }}</div>
          <div class="vi-row-desc">{{ $t('settings.voiceAutoSendDesc') }}</div>
        </div>
        <button
          type="button"
          class="vi-toggle"
          :class="{ active: appPrefs.voiceAutoSend }"
          role="switch"
          :aria-checked="appPrefs.voiceAutoSend ? 'true' : 'false'"
          data-testid="voice-auto-send-toggle"
          @click="appPrefs.updatePreferences({ voiceAutoSend: !appPrefs.voiceAutoSend })"
        >
          <span class="vi-toggle-knob"></span>
        </button>
      </div>

      <div class="vi-row vi-row--stacked">
        <div class="vi-row-info">
          <div class="vi-row-label">{{ $t('settings.voiceSilenceTimeout') }}</div>
          <div class="vi-row-desc">{{ $t('settings.voiceSilenceTimeoutDesc') }}</div>
        </div>
        <div class="vi-segmented" role="radiogroup" :aria-label="$t('settings.voiceSilenceTimeout')">
          <button
            v-for="opt in silenceOptions"
            :key="opt.value"
            type="button"
            class="vi-seg-btn"
            :class="{ active: appPrefs.voiceSilenceTimeoutMs === opt.value }"
            :data-testid="`voice-silence-${opt.value}`"
            @click="appPrefs.updatePreferences({ voiceSilenceTimeoutMs: opt.value })"
          >{{ $t(opt.labelKey) }}</button>
        </div>
      </div>

      <div class="vi-row vi-row--stacked">
        <div class="vi-row-info">
          <div class="vi-row-label">{{ $t('settings.voiceVadPause') }}</div>
          <div class="vi-row-desc">{{ $t('settings.voiceVadPauseDesc') }}</div>
        </div>
        <div class="vi-segmented" role="radiogroup" :aria-label="$t('settings.voiceVadPause')">
          <button
            v-for="opt in vadPauseOptions"
            :key="opt.value"
            type="button"
            class="vi-seg-btn"
            :class="{ active: appPrefs.voiceVadPauseMs === opt.value }"
            :data-testid="`voice-vad-pause-${opt.value}`"
            @click="appPrefs.updatePreferences({ voiceVadPauseMs: opt.value })"
          >{{ $t(opt.labelKey) }}</button>
        </div>
      </div>

      <div class="vi-row vi-row--stacked">
        <div class="vi-row-info">
          <div class="vi-row-label">{{ $t('settings.voiceVadThreshold') }}</div>
          <div class="vi-row-desc">{{ $t('settings.voiceVadThresholdDesc') }}</div>
        </div>
        <div class="vi-segmented" role="radiogroup" :aria-label="$t('settings.voiceVadThreshold')">
          <button
            v-for="opt in vadThresholdOptions"
            :key="opt.value"
            type="button"
            class="vi-seg-btn"
            :class="{ active: appPrefs.voiceVadThreshold === opt.value }"
            :data-testid="`voice-vad-threshold-${opt.value}`"
            @click="appPrefs.updatePreferences({ voiceVadThreshold: opt.value })"
          >{{ $t(opt.labelKey) }}</button>
        </div>
      </div>

      <div class="vi-row" :class="{ 'is-conflict': hasShortcutConflict }">
        <div class="vi-row-info">
          <div class="vi-row-label">{{ $t('settings.voiceShortcutLabel') }}</div>
          <div class="vi-row-desc">{{ $t('settings.voiceShortcutDesc') }}</div>
        </div>
        <div class="vi-shortcut-controls">
          <button
            type="button"
            class="vi-shortcut-pill"
            :class="{ 'is-recording': isRecordingShortcut }"
            :title="$t('shortcuts.clickToChange')"
            data-testid="voice-shortcut-recorder"
            @click="startRecordingShortcut"
          >
            <template v-if="isRecordingShortcut">
              <span class="vi-shortcut-waiting">{{ $t('shortcuts.recording') }}</span>
            </template>
            <template v-else-if="currentShortcutKeys">
              <kbd v-for="(k, idx) in formatKeyTokens(currentShortcutKeys)" :key="idx">{{ k }}</kbd>
            </template>
            <template v-else>
              <span class="vi-shortcut-disabled">{{ $t('shortcuts.disabled') }}</span>
            </template>
          </button>

          <button
            v-if="isShortcutCustomized"
            type="button"
            class="vi-icon-btn"
            :title="$t('shortcuts.reset')"
            data-testid="voice-shortcut-reset"
            @click="resetVoiceShortcut"
          >
            <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor">
              <path d="M5.5 2A3.5 3.5 0 002 5.5v5A3.5 3.5 0 005.5 14h5a3.5 3.5 0 003.5-3.5V8a.5.5 0 011 0v2.5a4.5 4.5 0 01-4.5 4.5h-5A4.5 4.5 0 011 10.5v-5A4.5 4.5 0 015.5 1H8a.5.5 0 010 1H5.5z"/>
              <path d="M11.854 1.146a.5.5 0 010 .708L9.707 4H13.5a.5.5 0 010 1h-4a.5.5 0 01-.5-.5v-4a.5.5 0 011 0v3.793l2.146-2.147a.5.5 0 01.708 0z"/>
            </svg>
          </button>

          <span
            v-if="hasShortcutConflict"
            class="vi-conflict-badge"
            :title="$t('shortcuts.conflict')"
          >!</span>
        </div>
      </div>
    </section>

    <!-- 3. 麦克风输入设备卡片 -->
    <section class="vi-section">
      <div class="vi-section-title">{{ $t('settings.voiceDeviceSection') }}</div>

      <div class="vi-row">
        <div class="vi-row-info">
          <div class="vi-row-label">{{ $t('settings.voiceInputDevice') }}</div>
          <div class="vi-row-desc">{{ $t('settings.voiceInputDeviceDesc') }}</div>
        </div>
        <div class="vi-device-controls">
          <select
            class="vi-select"
            :value="selectedDeviceValue"
            data-testid="voice-device-select"
            @change="onDeviceChange($event.target.value)"
          >
            <option value="">{{ $t('settings.voiceDefaultMic') }}</option>
            <option
              v-for="(dev, idx) in audioDevices"
              :key="dev.deviceId"
              :value="dev.deviceId"
            >{{ dev.label || $t('settings.voiceMicFallbackName', { n: idx + 1 }) }}</option>
          </select>

          <button
            type="button"
            class="vi-btn"
            :disabled="refreshingDevices"
            :title="$t('settings.voiceRefreshDevices')"
            data-testid="voice-refresh-devices-btn"
            @click="refreshAudioDevices"
          >{{ $t('settings.voiceRefreshDevices') }}</button>

          <button
            type="button"
            class="vi-btn"
            data-testid="voice-open-privacy-btn"
            @click="openMicrophonePrivacySettings"
          >{{ $t('settings.voiceSystemPrivacyBtn') }}</button>
        </div>
      </div>
    </section>

    <!-- 4. 后台内存策略卡片 -->
    <section class="vi-section">
      <div class="vi-section-title">{{ $t('settings.voiceMemorySection') }}</div>

      <div class="vi-row">
        <div class="vi-row-info">
          <div class="vi-row-label">{{ $t('settings.voiceIdleHibernate') }}</div>
          <div class="vi-row-desc">{{ $t('settings.voiceIdleHibernateDesc') }}</div>
        </div>
        <button
          type="button"
          class="vi-toggle"
          :class="{ active: appPrefs.voiceIdleHibernate }"
          role="switch"
          :aria-checked="appPrefs.voiceIdleHibernate ? 'true' : 'false'"
          data-testid="voice-idle-hibernate-toggle"
          @click="appPrefs.updatePreferences({ voiceIdleHibernate: !appPrefs.voiceIdleHibernate })"
        >
          <span class="vi-toggle-knob"></span>
        </button>
      </div>
    </section>
  </div>
</template>

<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useAppPreferencesStore } from '../../../stores/useAppPreferencesStore.js'
import { useShortcutStore } from '../../../stores/useShortcutStore.js'
import { DEFAULT_SHORTCUTS } from '../../../settings/defaultShortcuts.js'
import { useVoiceEngineState } from '../composables/useVoiceDictation.js'

defineOptions({ name: 'VoiceInputSettings' })

defineProps({
  embedded: { type: Boolean, default: false },
})

const VOICE_SHORTCUT_ID = 'voice.dictation'
const KEY_DISPLAY_MAP = {
  ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
  Enter: '↵', Escape: 'Esc', Tab: 'Tab',
  Control: 'Ctrl', Shift: 'Shift', Alt: 'Alt', Meta: 'Cmd',
}

const { t } = useI18n()
const appPrefs = useAppPreferencesStore()
const shortcutStore = useShortcutStore()
const engine = useVoiceEngineState()

const {
  status,
  modelInstalled,
  isInstalling,
  installProgress,
  installError,
} = engine

const busyAction = ref(false)
const actionError = ref('')
const audioDevices = ref([])
const refreshingDevices = ref(false)
const isRecordingShortcut = ref(false)
const hasShortcutConflict = ref(false)

const silenceOptions = [
  { value: 2000, labelKey: 'settings.voiceSilence2000' },
  { value: 3500, labelKey: 'settings.voiceSilence3500' },
  { value: 5000, labelKey: 'settings.voiceSilence5000' },
  { value: 8000, labelKey: 'settings.voiceSilence8000' },
  { value: 0, labelKey: 'settings.voiceSilence0' },
]

const vadPauseOptions = [
  { value: 350, labelKey: 'settings.voiceVadPause350' },
  { value: 550, labelKey: 'settings.voiceVadPause550' },
  { value: 800, labelKey: 'settings.voiceVadPause800' },
  { value: 1200, labelKey: 'settings.voiceVadPause1200' },
]

const vadThresholdOptions = [
  { value: 0.3, labelKey: 'settings.voiceVadThreshold030' },
  { value: 0.45, labelKey: 'settings.voiceVadThreshold045' },
  { value: 0.6, labelKey: 'settings.voiceVadThreshold060' },
  { value: 0.72, labelKey: 'settings.voiceVadThreshold072' },
]

const isVadCustomized = computed(() => (
  appPrefs.voiceSilenceTimeoutMs !== 3500
  || appPrefs.voiceVadPauseMs !== 550
  || appPrefs.voiceVadThreshold !== 0.45
))

function handleResetVadDefaults() {
  if (typeof appPrefs.resetVoiceVadDefaults === 'function') {
    void appPrefs.resetVoiceVadDefaults()
    return
  }
  void appPrefs.updatePreferences({
    voiceSilenceTimeoutMs: 3500,
    voiceVadPauseMs: 550,
    voiceVadThreshold: 0.45,
  })
}

const engineStatusText = computed(() => {
  if (isInstalling.value) return t('settings.voiceStatusDownloading')
  if (modelInstalled.value) return t('settings.voiceStatusReady')
  return t('settings.voiceStatusNotInstalled')
})

const workerRuntimeLabel = computed(() => {
  const st = status.value?.workerState
  if (st === 'ready') return t('settings.voiceWorkerReady')
  if (st === 'warming') return t('settings.voiceWorkerWarming')
  return t('settings.voiceWorkerHibernated')
})

const formattedDiskUsage = computed(() => {
  const bytes = Number(status.value?.diskBytes || status.value?.totalBytes) || 241357257
  return `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MB`
})

const expectedDownloadMB = computed(() => {
  const bytes = Number(status.value?.expectedDownloadBytes) || 157225135
  return Math.max(1, Math.round(bytes / (1024 * 1024)))
})

const downloadPercent = computed(() => {
  const pct = Number(installProgress.value?.percent) || 0
  return Math.min(100, Math.max(0, pct))
})

const formattedTransferredMB = computed(() => {
  const bytes = Number(installProgress.value?.transferredBytes) || 0
  return (bytes / (1024 * 1024)).toFixed(1)
})

const formattedTotalMB = computed(() => {
  const bytes = Number(installProgress.value?.totalBytes) || Number(status.value?.expectedDownloadBytes) || 157225135
  return Math.max(1, Math.round(bytes / (1024 * 1024)))
})

const formattedSpeedMBps = computed(() => {
  const bps = Number(installProgress.value?.speedBps) || 0
  if (bps <= 0) return ''
  return (bps / (1024 * 1024)).toFixed(1)
})

const defaultShortcutKeys = computed(() => DEFAULT_SHORTCUTS[VOICE_SHORTCUT_ID]?.keys || 'Alt+V')

const currentShortcutKeys = computed(() => {
  const resolved = shortcutStore.resolvedShortcuts?.[VOICE_SHORTCUT_ID]
  if (resolved === null) return ''
  return resolved?.keys || defaultShortcutKeys.value
})

const isShortcutCustomized = computed(() => {
  return currentShortcutKeys.value !== defaultShortcutKeys.value
})

const selectedDeviceValue = computed(() => {
  const saved = appPrefs.voiceDeviceId || ''
  if (!saved) return ''
  const exists = audioDevices.value.some(d => d.deviceId === saved)
  return exists ? saved : ''
})

function formatKeyTokens(combo) {
  if (!combo) return []
  return combo.split('+').map(k => KEY_DISPLAY_MAP[k] || (k.length === 1 ? k.toUpperCase() : k))
}

async function handleInstallModel() {
  actionError.value = ''
  busyAction.value = true
  try {
    await engine.installModel()
  } finally {
    busyAction.value = false
  }
}

async function handleRepairModel() {
  actionError.value = ''
  busyAction.value = true
  try {
    await engine.installModel()
  } finally {
    busyAction.value = false
  }
}

async function handleCancelInstall() {
  actionError.value = ''
  await engine.cancelInstall()
}

async function handleRemoveModel() {
  actionError.value = ''
  busyAction.value = true
  try {
    const res = await engine.removeModel()
    if (res && res.ok === false && res.error) {
      actionError.value = String(res.error)
    }
  } finally {
    busyAction.value = false
  }
}

// ── Shortcut recording (two-way synced with useShortcutStore) ──

function normalizeRecordedComboCase(combo) {
  if (!combo) return combo
  return combo
    .split('+')
    .map(part => (part.length === 1 ? part.toUpperCase() : part))
    .join('+')
}

function onRecordKeydown(event) {
  if (!isRecordingShortcut.value) return
  event.preventDefault()
  event.stopPropagation()

  if (event.key === 'Escape') {
    stopRecordingShortcut()
    return
  }
  if (['Control', 'Alt', 'Shift', 'Meta'].includes(event.key)) return

  const rawCombo = shortcutStore._eventToKeyCombo(event)
  if (!rawCombo) return
  const combo = normalizeRecordedComboCase(rawCombo)

  const conflicts = shortcutStore.findConflicts(VOICE_SHORTCUT_ID, combo)
  hasShortcutConflict.value = conflicts.length > 0
  shortcutStore.updateShortcut(VOICE_SHORTCUT_ID, combo)
  stopRecordingShortcut()
}

function startRecordingShortcut() {
  stopRecordingShortcut()
  isRecordingShortcut.value = true
  if (typeof window !== 'undefined') {
    window.__mc_recording_shortcut = true
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('keydown', onRecordKeydown, true)
  }
}

function stopRecordingShortcut() {
  isRecordingShortcut.value = false
  if (typeof window !== 'undefined') {
    window.__mc_recording_shortcut = false
  }
  if (typeof document !== 'undefined') {
    document.removeEventListener('keydown', onRecordKeydown, true)
  }
}

function resetVoiceShortcut() {
  shortcutStore.resetShortcut(VOICE_SHORTCUT_ID)
  hasShortcutConflict.value = false
}

// ── Microphone device enumeration ──

async function refreshAudioDevices() {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
    audioDevices.value = []
    return
  }
  refreshingDevices.value = true
  try {
    const list = await navigator.mediaDevices.enumerateDevices()
    audioDevices.value = (list || [])
      .filter(d => d && d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default')
      .map(d => ({
        deviceId: d.deviceId,
        label: d.label || '',
      }))
  } catch (_) {
    audioDevices.value = []
  } finally {
    refreshingDevices.value = false
  }
}

function onDeviceChange(deviceId) {
  void appPrefs.updatePreferences({ voiceDeviceId: String(deviceId || '') })
}

function openMicrophonePrivacySettings() {
  window.electronAPI?.openSystemSettings?.()
}

function openSettings() {
  actionError.value = ''
  void appPrefs.hydrateFromMain()
  void engine.refreshStatus({ force: true })
  void refreshAudioDevices()
}

onMounted(() => {
  openSettings()
  if (typeof navigator !== 'undefined' && navigator.mediaDevices?.addEventListener) {
    navigator.mediaDevices.addEventListener('devicechange', refreshAudioDevices)
  }
})

onUnmounted(() => {
  stopRecordingShortcut()
  if (typeof navigator !== 'undefined' && navigator.mediaDevices?.removeEventListener) {
    navigator.mediaDevices.removeEventListener('devicechange', refreshAudioDevices)
  }
})

defineExpose({ openSettings })
</script>

<style lang="scss" scoped>
@use '../styles/settings-page' as sp;

.vi-panel {
  padding: 20px 28px 28px;
  color: var(--cc-text);
}

.vi-section {
  padding-bottom: 20px;
  margin-bottom: 20px;
  border-bottom: 1px solid var(--cc-border-light);
  &:last-child {
    border-bottom: none;
    margin-bottom: 0;
    padding-bottom: 0;
  }
}

.vi-section-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
  .vi-section-title {
    margin-bottom: 0;
  }
}

.vi-section-title {
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--cc-text-dim);
  margin-bottom: 12px;
}

.vi-reset-link {
  height: 23px;
  padding: 0 9px;
  border-radius: 6px;
  border: 1px solid var(--cc-border);
  background: transparent;
  color: var(--cc-text-secondary);
  font-size: 11.5px;
  font-family: inherit;
  cursor: pointer;
  white-space: nowrap;
  transition: color 0.12s, border-color 0.12s, background 0.12s;
  &:hover {
    color: var(--cc-primary);
    border-color: var(--cc-primary);
    background: var(--cc-bg-hover);
  }
}

.vi-engine-card {
  padding: 14px 16px;
  border-radius: 10px;
  border: 1px solid var(--cc-border);
  background: var(--cc-bg-elevated);
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.vi-engine-top {
  display: flex;
  align-items: flex-start;
  gap: 12px;
}

.vi-engine-icon {
  width: 36px;
  height: 36px;
  border-radius: 9px;
  background: var(--cc-primary-bg);
  color: var(--cc-primary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.vi-engine-info {
  flex: 1;
  min-width: 0;
}

.vi-engine-title-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.vi-engine-name {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--cc-text);
}

.vi-status-badge {
  display: inline-flex;
  align-items: center;
  padding: 1.5px 8px;
  border-radius: 10px;
  font-size: 11px;
  font-weight: 500;
  border: 1px solid var(--cc-border-strong);
  color: var(--cc-text-dim);
  background: var(--cc-bg-secondary);
  &.is-ready {
    color: var(--cc-success-text);
    background: var(--cc-success-bg);
    border-color: var(--cc-success-border);
  }
  &.is-downloading {
    color: var(--cc-primary);
    background: var(--cc-primary-bg);
    border-color: var(--cc-primary-border);
  }
}

.vi-engine-features {
  margin-top: 3px;
  font-size: 12px;
  color: var(--cc-text-dim);
  line-height: 1.45;
}

.vi-engine-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 12px;
  color: var(--cc-text-secondary);
}

.vi-meta-pill.is-active {
  color: var(--cc-success-text);
}

.vi-meta-sep {
  color: var(--cc-text-dim);
}

.vi-engine-hint {
  font-size: 12px;
  line-height: 1.5;
  color: var(--cc-text-dim);
}

.vi-download-box {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.vi-progress-track {
  width: 100%;
  height: 6px;
  border-radius: 3px;
  background: var(--cc-border);
  overflow: hidden;
}

.vi-progress-fill {
  height: 100%;
  border-radius: 3px;
  background: var(--cc-primary);
  transition: width 0.14s ease-out;
}

.vi-progress-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11.5px;
  color: var(--cc-text-dim);
  font-variant-numeric: tabular-nums;
}

.vi-error-banner {
  padding: 7px 10px;
  border-radius: 7px;
  background: var(--cc-error-bg);
  border: 1px solid var(--cc-error-border);
  color: var(--cc-error-text);
  font-size: 12px;
  line-height: 1.45;
}

.vi-engine-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.vi-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 10px 0;
  &.is-conflict {
    padding: 10px;
    border-radius: 8px;
    background: var(--cc-error-bg);
  }
}

.vi-row--stacked {
  flex-direction: column;
  align-items: stretch;
  gap: 10px;
}

.vi-row-info {
  flex: 1;
  min-width: 0;
}

.vi-row-label {
  font-size: 13px;
  font-weight: 500;
  color: var(--cc-text);
}

.vi-row-desc {
  font-size: 12px;
  color: var(--cc-text-dim);
  margin-top: 2px;
  line-height: 1.48;
}

.vi-segmented {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 4px;
  padding: 3px;
  border-radius: 8px;
  background: var(--cc-bg-deep, var(--cc-bg-tertiary));
  border: 1px solid var(--cc-border);
  align-self: flex-start;
}

.vi-seg-btn {
  height: 26px;
  padding: 0 11px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--cc-text-secondary);
  font-size: 12px;
  font-family: inherit;
  cursor: pointer;
  white-space: nowrap;
  transition: color 0.12s, background 0.12s;
  &:hover {
    color: var(--cc-text);
  }
  &.active {
    background: var(--cc-bg-elevated);
    color: var(--cc-primary);
    font-weight: 600;
    box-shadow: 0 1px 2px var(--cc-shadow-light);
  }
}

.vi-shortcut-controls {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.vi-shortcut-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 28px;
  min-width: 68px;
  padding: 3px 9px;
  border: 1px solid var(--cc-border-strong);
  border-radius: 6px;
  background: var(--cc-bg-elevated);
  color: var(--cc-text);
  font-family: inherit;
  cursor: pointer;
  transition: border-color 0.12s, background 0.12s;
  &:hover {
    border-color: var(--cc-primary);
  }
  &.is-recording {
    border-color: var(--cc-primary);
    background: var(--cc-primary-bg);
  }
}

.vi-shortcut-pill kbd {
  display: inline-block;
  padding: 1.5px 5px;
  border-radius: 4px;
  background: var(--cc-bg-secondary);
  border: 1px solid var(--cc-border);
  font-size: 11px;
  font-family: inherit;
  color: var(--cc-text);
  line-height: 1.3;
}

.vi-shortcut-waiting {
  font-size: 11.5px;
  color: var(--cc-primary);
}

.vi-shortcut-disabled {
  font-size: 11.5px;
  color: var(--cc-text-dim);
}

.vi-icon-btn {
  width: 26px;
  height: 26px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--cc-text-dim);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  &:hover {
    background: var(--cc-bg-hover);
    color: var(--cc-primary);
  }
}

.vi-conflict-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 19px;
  height: 19px;
  border-radius: 50%;
  background: var(--cc-error);
  color: var(--cc-btn-primary-text);
  font-size: 11px;
  font-weight: 700;
}

.vi-device-controls {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  flex-shrink: 0;
}

.vi-select {
  @include sp.control-select;
  min-width: 185px;
  max-width: 260px;
}

.vi-btn {
  @include sp.control-button;
}

.vi-btn--primary {
  @include sp.control-button(true);
}

.vi-btn--danger {
  &:hover:not(:disabled) {
    border-color: var(--cc-error);
    color: var(--cc-error-text);
  }
}

.vi-toggle {
  position: relative;
  width: 38px;
  height: 21px;
  padding: 0;
  border: none;
  border-radius: 11px;
  background: var(--cc-border-strong, var(--cc-border));
  cursor: pointer;
  flex-shrink: 0;
  transition: background 0.18s;
  &.active {
    background: var(--cc-primary);
  }
}

.vi-toggle-knob {
  position: absolute;
  top: 2.5px;
  left: 2.5px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--cc-btn-primary-text);
  transition: transform 0.18s;
}

.vi-toggle.active .vi-toggle-knob {
  transform: translateX(17px);
}
</style>
