<template>
  <div class="ss-panel">
    <!-- 版本与更新检测 -->
    <div class="ss-section">
      <div class="ss-section-title">{{ $t('settings.versionAndUpdates') }}</div>
      <div class="ss-section-body">
        <div class="ss-item">
          <span class="ss-item-label">{{ $t('settings.appVersion') }}</span>
          <span class="ss-item-value ss-mono">v{{ appVersion || '…' }}</span>
        </div>

        <div class="ss-item ss-item-update">
          <button
            v-if="updateState !== 'downloaded'"
            class="ss-update-btn"
            :class="updateBtnClass"
            :disabled="updateState === 'checking' || updateState === 'downloading'"
            @click="handleCheckUpdate"
          >
            <span v-if="updateState === 'checking'" class="ss-spinner"></span>
            {{ updateBtnText }}
          </button>

          <button
            v-if="updateState === 'available' && !forceUpdate"
            class="ss-action-btn ss-action-btn--primary"
            @click="handleDownloadUpdate"
          >
            {{ $t('settings.downloadUpdate') }}
          </button>

          <span v-if="updateState === 'available' && forceUpdate" class="ss-status ss-status--force">
            {{ $t('settings.forceUpdateRequired') }}
          </span>

          <span v-if="updateState === 'available'" class="ss-status ss-status--warn">
            {{ $t('settings.appUpdateAvailable', { version: newVersion }) }}
          </span>
          <span v-else-if="updateState === 'not-available'" class="ss-status ss-status--ok">
            {{ isDevMode ? $t('settings.devMode') : $t('settings.appUpToDate') }}
          </span>
          <span v-else-if="updateState === 'error'" class="ss-status ss-status--err">
            {{ $t('settings.appUpdateFailed') }}
          </span>
          <span v-else-if="updateState === 'downloaded'" class="ss-status ss-status--ok">
            {{ $t('settings.appUpdateDownloaded') }}
          </span>
        </div>

        <div v-if="updateState === 'available' && releaseNotes" class="ss-item ss-release-notes">
          <pre class="ss-release-notes-text">{{ releaseNotes }}</pre>
        </div>

        <div v-if="updateState === 'downloaded'" class="ss-item">
          <button
            class="ss-action-btn ss-action-btn--primary"
            @click="handleInstallUpdate"
          >
            {{ $t('settings.restartToInstall') }}
          </button>
        </div>

        <div v-if="updateState === 'downloading'" class="ss-item ss-progress">
          <div class="ss-progress-bar">
            <div
              class="ss-progress-fill"
              :class="{ 'ss-progress-indeterminate': downloadProgress === 0 }"
              :style="{ width: downloadProgress > 0 ? Math.round(downloadProgress) + '%' : '30%' }"
            ></div>
          </div>
          <span class="ss-progress-text">
            {{ downloadProgress > 0 ? $t('settings.appUpdateDownloading', { progress: Math.round(downloadProgress) }) : $t('settings.downloading') }}
          </span>
        </div>
      </div>
    </div>

    <!-- 本地临时缓存与数据目录 -->
    <div class="ss-section">
      <div class="ss-section-title">{{ $t('settings.localStorageSection') }}</div>
      <div class="ss-section-body">
        <div class="ss-item ss-item-storage">
          <div class="ss-storage-meta">
            <span class="ss-item-label">{{ $t('settings.tempCacheSizeLabel') }}</span>
            <span class="ss-storage-badge ss-mono" data-testid="temp-cache-size">
              {{ cacheLoading ? '…' : formattedCacheBytes }}
            </span>
            <span v-if="cacheCleanedFeedback" class="ss-status ss-status--ok" data-testid="temp-cache-cleaned-msg">
              {{ cacheCleanedFeedback }}
            </span>
          </div>
          <div class="ss-storage-actions">
            <button
              type="button"
              class="ss-update-btn"
              :disabled="cacheBusy || cacheLoading || cacheBytes <= 0"
              data-testid="clear-temp-cache-btn"
              @click="handleClearTempCache"
            >
              <span v-if="cacheBusy" class="ss-spinner"></span>
              {{ $t('settings.clearTempCacheBtn') }}
            </button>
            <button
              type="button"
              class="ss-update-btn"
              data-testid="open-app-data-dir-btn"
              @click="handleOpenAppDataDir"
            >
              {{ $t('settings.openAppDataDirBtn') }}
            </button>
          </div>
        </div>
        <p class="ss-safety-note" data-testid="temp-cache-safety-note">
          {{ $t('settings.tempCacheSafetyHint') }}
        </p>
      </div>
    </div>

    <!-- 公司与版权信息 -->
    <div class="ss-section">
      <div class="ss-section-title">{{ $t('settings.aboutCompanySection') }}</div>
      <div class="ss-section-body">
        <div class="ss-item">
          <span class="ss-item-label">{{ $t('settings.company') }}</span>
          <span class="ss-item-value ss-mono">2019 - {{ currentYear }}</span>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useI18n } from 'vue-i18n'

defineProps({
  embedded: { type: Boolean, default: false },
})

const { t } = useI18n()

const currentYear = computed(() => new Date().getFullYear())

const appVersion = ref('')
const updateState = ref('idle')
const newVersion = ref('')
const downloadProgress = ref(0)
const isDevMode = ref(false)
const releaseNotes = ref('')
const forceUpdate = ref(false)
const initialized = ref(false)
const pendingManualCheckId = ref(0)

// 临时缓存统计与清理状态
const cacheBytes = ref(0)
const cacheLoading = ref(false)
const cacheBusy = ref(false)
const cacheCleanedFeedback = ref('')

let cleanupListener = null

function formatByteSize(bytes = 0) {
  const n = Number(bytes)
  if (!Number.isFinite(n) || n <= 0) return '0 B'
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

const formattedCacheBytes = computed(() => formatByteSize(cacheBytes.value))

const updateBtnText = computed(() => {
  switch (updateState.value) {
    case 'checking': return t('settings.checking')
    case 'downloading': return t('settings.appUpdateDownloading', { progress: Math.round(downloadProgress.value) })
    case 'downloaded': return t('settings.appUpdateDownloaded')
    case 'error': return t('common.retry')
    default: return t('settings.checkAppUpdate')
  }
})

const updateBtnClass = computed(() => ({
  checking: updateState.value === 'checking',
  downloading: updateState.value === 'downloading',
}))

async function handleCheckUpdate() {
  updateState.value = 'checking'
  try {
    const result = await window.electronAPI?.checkForUpdates?.()
    pendingManualCheckId.value = Number(result?.checkId || 0)
  } catch (_) {
    pendingManualCheckId.value = 0
    updateState.value = 'error'
  }
}

async function handleDownloadUpdate() {
  const result = await window.electronAPI?.downloadUpdate?.()
  if (!result?.success) {
    updateState.value = 'error'
  }
}

function handleInstallUpdate() {
  window.electronAPI?.installUpdate?.()
}

async function refreshTempCacheStats() {
  cacheLoading.value = true
  try {
    const stats = await window.electronAPI?.getTempCacheStats?.()
    if (stats?.ok) {
      cacheBytes.value = Number(stats.totalBytes) || 0
    }
  } catch (_) {
    // 静默兜底
  } finally {
    cacheLoading.value = false
  }
}

async function handleClearTempCache() {
  cacheBusy.value = true
  cacheCleanedFeedback.value = ''
  try {
    const res = await window.electronAPI?.clearTempCache?.()
    if (res?.ok) {
      cacheBytes.value = Number(res.remainingBytes) || 0
      cacheCleanedFeedback.value = t('settings.tempCacheClearedDone', {
        size: formatByteSize(res.freedBytes || 0),
      })
    }
  } catch (_) {
    // 静默兜底
  } finally {
    cacheBusy.value = false
  }
}

async function handleOpenAppDataDir() {
  try {
    await window.electronAPI?.openAppDataDir?.()
  } catch (_) {}
}

async function openSettings() {
  cacheCleanedFeedback.value = ''
  void refreshTempCacheStats()

  if (initialized.value) return
  initialized.value = true

  try {
    const v = await window.electronAPI?.getAppVersion()
    if (v) appVersion.value = v
  } catch (_) {
    appVersion.value = 'N/A'
  }

  try {
    const status = await window.electronAPI?.getAppUpdateStatus()
    if (status?.state) applyUpdateStatus(status, { fromSnapshot: true })
  } catch (_) {}

  cleanupListener = window.electronAPI?.onAppUpdateStatus?.((data) => {
    if (!data) return
    applyUpdateStatus(data)
  })
}

function applyUpdateStatus(data, options = {}) {
  const nextState = data.error ? 'error' : (data.state || 'idle')
  const fromSnapshot = Boolean(options.fromSnapshot)
  const checkId = Number(data.checkId || 0)

  if (nextState === 'checking' && checkId > 0) {
    pendingManualCheckId.value = checkId
  }
  if (!fromSnapshot && pendingManualCheckId.value > 0 && checkId > 0 && checkId < pendingManualCheckId.value) {
    return
  }

  updateState.value = nextState
  if (checkId > 0 && checkId === pendingManualCheckId.value && nextState !== 'checking') {
    pendingManualCheckId.value = 0
  }
  if (data.version !== undefined) newVersion.value = data.version || ''
  if (data.progress != null) downloadProgress.value = data.progress
  if (data.dev != null) isDevMode.value = Boolean(data.dev)
  if (data.releaseNotes !== undefined) releaseNotes.value = data.releaseNotes || ''
  if (data.force != null) forceUpdate.value = Boolean(data.force)
}

onMounted(() => {
  void openSettings()
})

onUnmounted(() => {
  if (typeof cleanupListener === 'function') cleanupListener()
})

defineExpose({ openSettings })
</script>

<style scoped>
.ss-panel {
  padding: 20px 28px 28px;
}

.ss-section {
  margin-bottom: 24px;
}
.ss-section:last-child {
  margin-bottom: 0;
}

.ss-section-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--cc-text-dim);
  letter-spacing: 0.3px;
  margin-bottom: 10px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--cc-border-light, var(--cc-border));
}

.ss-section-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ss-item {
  display: flex;
  align-items: center;
  gap: 16px;
  min-height: 32px;
}

.ss-item-storage {
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
}

.ss-storage-meta {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.ss-storage-badge {
  padding: 2px 8px;
  border-radius: 6px;
  background: var(--cc-bg-elevated);
  border: 1px solid var(--cc-border);
  color: var(--cc-text);
}

.ss-storage-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.ss-safety-note {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--cc-text-dim);
}

.ss-item-label {
  font-size: 13px;
  color: var(--cc-text);
  font-weight: 500;
}

.ss-item-value {
  font-size: 13px;
  color: var(--cc-text-dim);
  margin-left: auto;
}

.ss-mono {
  font-family: 'SF Mono', 'Cascadia Code', 'Consolas', monospace;
  font-size: 12px;
}

.ss-item-update {
  flex-wrap: wrap;
  gap: 10px;
}

.ss-update-btn {
  padding: 6px 14px;
  border-radius: 6px;
  border: 1px solid var(--cc-border);
  background: var(--cc-bg-elevated, var(--cc-bg-secondary));
  color: var(--cc-text-secondary, var(--cc-text));
  font-size: 12px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  transition: background 0.12s, color 0.12s, border-color 0.12s;
}
.ss-update-btn:hover:not(:disabled) {
  background: var(--cc-bg-hover, var(--cc-bg-elevated));
  color: var(--cc-primary);
  border-color: var(--cc-primary);
}
.ss-update-btn:disabled {
  opacity: 0.48;
  cursor: not-allowed;
}

.ss-spinner {
  width: 12px;
  height: 12px;
  border: 2px solid var(--cc-border);
  border-top-color: var(--cc-primary);
  border-radius: 50%;
  animation: ss-spin 0.8s linear infinite;
  display: inline-block;
}
@keyframes ss-spin {
  to { transform: rotate(360deg); }
}

.ss-status {
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
}
.ss-status--ok {
  color: var(--cc-success, #4caf50);
}
.ss-status--warn {
  color: var(--cc-warning);
}
.ss-status--err {
  color: var(--cc-error);
}

.ss-progress {
  flex-direction: column;
  align-items: stretch;
  gap: 6px;
}

.ss-progress-bar {
  width: 100%;
  max-width: 320px;
  height: 4px;
  background: var(--cc-border);
  border-radius: 2px;
  overflow: hidden;
}

.ss-progress-fill {
  height: 100%;
  background: var(--cc-primary);
  border-radius: 2px;
  transition: width 0.3s ease;
}
.ss-progress-indeterminate {
  animation: ss-progress-pulse 1.2s ease-in-out infinite;
  opacity: 0.6;
}
@keyframes ss-progress-pulse {
  0%   { opacity: 0.3; }
  50%  { opacity: 0.8; }
  100% { opacity: 0.3; }
}

.ss-progress-text {
  font-size: 11px;
  color: var(--cc-text-muted);
}

.ss-action-btn {
  padding: 6px 16px;
  border-radius: 6px;
  border: 1px solid var(--cc-primary);
  font-size: 12px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  transition: background 0.12s, color 0.12s;
}
.ss-action-btn--primary {
  background: var(--cc-primary);
  color: var(--cc-btn-primary-text, #fff);
}
.ss-action-btn--primary:hover {
  filter: brightness(1.08);
}

.ss-status--force {
  color: var(--cc-error);
  font-weight: 600;
}

.ss-release-notes {
  max-height: 120px;
  overflow-y: auto;
}
.ss-release-notes-text {
  margin: 0;
  font-size: 11px;
  color: var(--cc-text-muted);
  white-space: pre-wrap;
  word-break: break-word;
  line-height: 1.5;
}
</style>
