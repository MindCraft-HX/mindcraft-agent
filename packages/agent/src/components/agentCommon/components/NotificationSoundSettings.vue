<template>
  <div class="ns-panel">
    <!-- 声音提醒与音色 -->
    <section class="ns-section">
      <div class="ns-section-title">{{ $t('settings.soundSection') }}</div>

      <div class="ns-row">
        <div class="ns-row-info">
          <div class="ns-row-label">{{ $t('settings.enableSoundAlert') }}</div>
          <div class="ns-row-desc">{{ $t('settings.enableSoundAlertDesc') }}</div>
        </div>
        <button
          type="button"
          class="ns-toggle"
          :class="{ active: appPrefs.soundEnabled }"
          role="switch"
          :aria-checked="appPrefs.soundEnabled ? 'true' : 'false'"
          data-testid="sound-master-toggle"
          @click="appPrefs.updatePreferences({ soundEnabled: !appPrefs.soundEnabled })"
        >
          <span class="ns-toggle-knob"></span>
        </button>
      </div>

      <div class="ns-row" :class="{ 'is-dimmed': !appPrefs.soundEnabled }">
        <div class="ns-row-info">
          <div class="ns-row-label">{{ $t('settings.soundVolume') }}</div>
          <div class="ns-row-desc">{{ $t('settings.soundVolumeDesc') }}</div>
        </div>
        <div class="ns-slider-wrap">
          <input
            type="range"
            min="0"
            max="100"
            step="5"
            class="ns-slider"
            :disabled="!appPrefs.soundEnabled"
            :value="appPrefs.soundVolume"
            data-testid="sound-volume-slider"
            @input="onVolumeInput"
            @change="onVolumeCommit"
          />
          <span class="ns-volume-badge">{{ appPrefs.soundVolume }}%</span>
        </div>
      </div>

      <div class="ns-row" :class="{ 'is-dimmed': !appPrefs.soundEnabled }">
        <div class="ns-row-info">
          <div class="ns-row-label">{{ $t('settings.doneSoundLabel') }}</div>
          <div class="ns-row-desc">{{ $t('settings.doneSoundDesc') }}</div>
        </div>
        <div class="ns-sound-controls">
          <select
            class="ns-select"
            :disabled="!appPrefs.soundEnabled"
            :value="appPrefs.doneSoundPreset"
            data-testid="done-sound-select"
            @change="onDonePresetChange($event.target.value)"
          >
            <option v-for="p in presets" :key="p.id" :value="p.id">{{ $t(p.labelKey) }}</option>
          </select>
          <button
            type="button"
            class="ns-preview-btn"
            :disabled="!appPrefs.soundEnabled || appPrefs.doneSoundPreset === 'mute' || appPrefs.soundVolume === 0"
            data-testid="done-sound-preview"
            @click="previewPreset(appPrefs.doneSoundPreset)"
          >▶ {{ $t('settings.previewSound') }}</button>
        </div>
      </div>

      <div class="ns-row" :class="{ 'is-dimmed': !appPrefs.soundEnabled }">
        <div class="ns-row-info">
          <div class="ns-row-label">{{ $t('settings.askSoundLabel') }}</div>
          <div class="ns-row-desc">{{ $t('settings.askSoundDesc') }}</div>
        </div>
        <div class="ns-sound-controls">
          <select
            class="ns-select"
            :disabled="!appPrefs.soundEnabled"
            :value="appPrefs.askSoundPreset"
            data-testid="ask-sound-select"
            @change="onAskPresetChange($event.target.value)"
          >
            <option v-for="p in presets" :key="p.id" :value="p.id">{{ $t(p.labelKey) }}</option>
          </select>
          <button
            type="button"
            class="ns-preview-btn"
            :disabled="!appPrefs.soundEnabled || appPrefs.askSoundPreset === 'mute' || appPrefs.soundVolume === 0"
            data-testid="ask-sound-preview"
            @click="previewPreset(appPrefs.askSoundPreset)"
          >▶ {{ $t('settings.previewSound') }}</button>
        </div>
      </div>

      <div class="ns-row" :class="{ 'is-dimmed': !appPrefs.soundEnabled }">
        <div class="ns-row-info">
          <div class="ns-row-label">{{ $t('settings.soundTriggerPolicy') }}</div>
          <div class="ns-row-desc">{{ $t('settings.soundTriggerPolicyDesc') }}</div>
        </div>
        <div class="ns-segmented">
          <button
            type="button"
            class="ns-seg-btn"
            :disabled="!appPrefs.soundEnabled"
            :class="{ active: appPrefs.soundTriggerMode === 'always' }"
            data-testid="sound-trigger-always"
            @click="appPrefs.updatePreferences({ soundTriggerMode: 'always' })"
          >{{ $t('settings.soundTriggerAlways') }}</button>
          <button
            type="button"
            class="ns-seg-btn"
            :disabled="!appPrefs.soundEnabled"
            :class="{ active: appPrefs.soundTriggerMode === 'background' }"
            data-testid="sound-trigger-background"
            @click="appPrefs.updatePreferences({ soundTriggerMode: 'background' })"
          >{{ $t('settings.soundTriggerBackground') }}</button>
        </div>
      </div>
    </section>

    <!-- 系统桌面横幅与任务栏提醒 -->
    <section class="ns-section">
      <div class="ns-section-title">{{ $t('settings.desktopAlertSection') }}</div>

      <div class="ns-row">
        <div class="ns-row-info">
          <div class="ns-row-label">{{ $t('settings.desktopBannerNotification') }}</div>
          <div class="ns-row-desc">{{ $t('settings.desktopBannerNotificationDesc') }}</div>
        </div>
        <div class="ns-sound-controls">
          <button
            type="button"
            class="ns-preview-btn"
            data-testid="desktop-notification-preview"
            @click="previewDesktopToast"
          >▶ {{ $t('settings.previewDesktopToast') }}</button>
          <button
            type="button"
            class="ns-toggle"
            :class="{ active: appPrefs.desktopNotificationEnabled }"
            role="switch"
            :aria-checked="appPrefs.desktopNotificationEnabled ? 'true' : 'false'"
            data-testid="desktop-notification-toggle"
            @click="appPrefs.updatePreferences({ desktopNotificationEnabled: !appPrefs.desktopNotificationEnabled })"
          >
            <span class="ns-toggle-knob"></span>
          </button>
        </div>
      </div>

      <div class="ns-row">
        <div class="ns-row-info">
          <div class="ns-row-label">{{ $t('settings.taskbarFlashAlert') }}</div>
          <div class="ns-row-desc">{{ $t('settings.taskbarFlashAlertDesc') }}</div>
        </div>
        <button
          type="button"
          class="ns-toggle"
          :class="{ active: appPrefs.flashTaskbarEnabled }"
          role="switch"
          :aria-checked="appPrefs.flashTaskbarEnabled ? 'true' : 'false'"
          data-testid="taskbar-flash-toggle"
          @click="appPrefs.updatePreferences({ flashTaskbarEnabled: !appPrefs.flashTaskbarEnabled })"
        >
          <span class="ns-toggle-knob"></span>
        </button>
      </div>
    </section>
  </div>
</template>

<script setup>
import { useI18n } from 'vue-i18n'
import { useAppPreferencesStore } from '../../../stores/useAppPreferencesStore.js'
import { useClaudeThemeStore } from '../../../stores/claudeTheme.js'
import { NOTIFICATION_SOUND_PRESETS } from '../utils/soundPresets.mjs'
import { playSoundPreset } from '../utils/notificationAudio.js'
import { sendAgentDesktopNotification } from '../utils/desktopNotification.mjs'

defineProps({
  embedded: { type: Boolean, default: false },
})

const { t } = useI18n()
const appPrefs = useAppPreferencesStore()
const claudeTheme = useClaudeThemeStore()
const presets = NOTIFICATION_SOUND_PRESETS
let previewSeq = 0

function previewDesktopToast() {
  const samples = [
    {
      kind: 'done',
      agentKey: 'claudeCode',
      agentTitle: 'Claude Code',
      cwd: 'D:/workspace/mindcraft-agent',
      sessionTitle: t('settings.desktopPreviewSampleSession'),
      statusLabel: t('settings.desktopNotifyStatusDone'),
      summaryText: t('settings.desktopPreviewSampleSummary'),
    },
    {
      kind: 'ask',
      subKind: 'permission',
      agentKey: 'antigravity',
      agentTitle: 'Antigravity',
      cwd: 'D:/workspace/gaotongfont-web',
      sessionTitle: t('settings.desktopPreviewSampleAskSession'),
      statusLabel: t('settings.desktopNotifyStatusPermission'),
      summaryText: t('settings.desktopPreviewSampleAskSummary'),
    },
    {
      kind: 'error',
      agentKey: 'codex',
      agentTitle: 'GPT Codex',
      cwd: 'D:/workspace/mindcraft-agent',
      sessionTitle: t('settings.desktopPreviewSampleErrorSession'),
      statusLabel: t('settings.desktopNotifyStatusError'),
      summaryText: t('settings.desktopPreviewSampleErrorSummary'),
    },
  ]
  const sample = samples[previewSeq % samples.length]
  previewSeq += 1
  sendAgentDesktopNotification({
    ...sample,
    theme: claudeTheme.theme || 'dark',
    isPreview: true,
    forceWhenFocused: true,
  })
}

function previewPreset(presetId) {
  if (!presetId || presetId === 'mute') return
  const vol = appPrefs.soundVolume > 0 ? appPrefs.soundVolume : 70
  void playSoundPreset(presetId, { volumePercent: vol, interrupt: true })
}

function onVolumeInput(event) {
  const val = Number(event?.target?.value)
  if (Number.isFinite(val)) {
    void appPrefs.updatePreferences({ soundVolume: val })
  }
}

function onVolumeCommit(event) {
  const val = Number(event?.target?.value)
  if (Number.isFinite(val) && val > 0 && appPrefs.soundEnabled) {
    const samplePreset = appPrefs.doneSoundPreset !== 'mute'
      ? appPrefs.doneSoundPreset
      : (appPrefs.askSoundPreset !== 'mute' ? appPrefs.askSoundPreset : 'bubble')
    void playSoundPreset(samplePreset, { volumePercent: val, interrupt: true })
  }
}

function onDonePresetChange(presetId) {
  void appPrefs.updatePreferences({ doneSoundPreset: presetId })
  if (presetId && presetId !== 'mute' && appPrefs.soundEnabled && appPrefs.soundVolume > 0) {
    previewPreset(presetId)
  }
}

function onAskPresetChange(presetId) {
  void appPrefs.updatePreferences({ askSoundPreset: presetId })
  if (presetId && presetId !== 'mute' && appPrefs.soundEnabled && appPrefs.soundVolume > 0) {
    previewPreset(presetId)
  }
}

function openSettings() {
  void appPrefs.hydrateFromMain()
}

defineExpose({ openSettings, previewDesktopToast })
</script>

<style lang="scss" scoped>
@use '../styles/settings-page' as sp;

.ns-panel {
  padding: 20px 28px 28px;
  color: var(--cc-text);
}

.ns-section {
  padding-bottom: 20px;
  margin-bottom: 20px;
  border-bottom: 1px solid var(--cc-border-light);
  &:last-child {
    border-bottom: none;
    margin-bottom: 0;
    padding-bottom: 0;
  }
}

.ns-section-title {
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--cc-text-dim);
  margin-bottom: 12px;
}

.ns-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 10px 0;
  transition: opacity 0.15s;
  &.is-dimmed {
    opacity: 0.48;
  }
}
.ns-row-info {
  flex: 1;
  min-width: 0;
}
.ns-row-label {
  font-size: 13px;
  font-weight: 500;
  color: var(--cc-text);
}
.ns-row-desc {
  font-size: 12px;
  color: var(--cc-text-dim);
  margin-top: 2px;
  line-height: 1.45;
}

.ns-sound-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.ns-select {
  @include sp.control-select;
  min-width: 150px;
}

.ns-preview-btn {
  @include sp.control-button;
  font-weight: 500;
}

.ns-slider-wrap {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
}
.ns-slider {
  width: 160px;
  accent-color: var(--cc-primary);
  cursor: pointer;
}
.ns-volume-badge {
  min-width: 38px;
  text-align: right;
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--cc-text-secondary);
}

.ns-segmented {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 4px;
  padding: 3px;
  border-radius: 8px;
  background: var(--cc-bg-deep, var(--cc-panel-bg));
  border: 1px solid var(--cc-border);
  flex-shrink: 0;
}
.ns-seg-btn {
  height: 26px;
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--cc-text-secondary);
  font-size: 12px;
  font-family: inherit;
  cursor: pointer;
  white-space: nowrap;
  &:hover:not(:disabled) {
    color: var(--cc-text);
  }
  &.active {
    background: var(--cc-bg-elevated);
    color: var(--cc-primary);
    border-color: var(--cc-border);
    font-weight: 600;
  }
  &:disabled {
    cursor: not-allowed;
  }
}

.ns-toggle {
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
.ns-toggle-knob {
  position: absolute;
  top: 2.5px;
  left: 2.5px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: #fff;
  transition: transform 0.18s;
}
.ns-toggle.active .ns-toggle-knob {
  transform: translateX(17px);
}
</style>
