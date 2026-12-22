<template>
  <div class="ws-panel">
    <!-- 多会话协作编排 -->
    <section class="ws-section">
      <div class="ws-section-title">{{ $t('settings.orchestrationSection') }}</div>

      <div class="ws-row">
        <div class="ws-row-info">
          <div class="ws-row-label">{{ $t('settings.multiSessionOrchestration') }}</div>
          <div class="ws-row-desc">{{ $t('settings.multiSessionOrchestrationDesc') }}</div>
        </div>
        <button
          type="button"
          class="ws-toggle"
          :class="{ active: orchestrationEnabled }"
          role="switch"
          :aria-checked="orchestrationEnabled ? 'true' : 'false'"
          data-testid="orchestration-toggle"
          @click="toggleOrchestration"
        >
          <span class="ws-toggle-knob"></span>
        </button>
      </div>

      <div class="ws-row" :class="{ 'is-disabled': !orchestrationEnabled }">
        <div class="ws-row-info">
          <div class="ws-row-label">{{ $te?.('settings.orchestrationModelControl') ? $t('settings.orchestrationModelControl') : '允许编排指定模型与思考强度' }}</div>
          <div class="ws-row-desc">{{ $te?.('settings.orchestrationModelControlDesc') ? $t('settings.orchestrationModelControlDesc') : '开启后，指挥会话派发任务时可从目标渠道已添加模型中选择模型与思考强度；关闭后将隐藏相关参数并沿用目标会话原配置。' }}</div>
        </div>
        <button
          type="button"
          class="ws-toggle"
          :class="{ active: orchestrationEnabled && orchestrationModelControlEnabled }"
          role="switch"
          :aria-checked="(orchestrationEnabled && orchestrationModelControlEnabled) ? 'true' : 'false'"
          :disabled="!orchestrationEnabled"
          data-testid="orchestration-model-control-toggle"
          @click="toggleOrchestrationModelControl"
        >
          <span class="ws-toggle-knob"></span>
        </button>
      </div>
    </section>

    <!-- 内置浏览器 -->
    <section class="ws-section">
      <div class="ws-section-title">{{ $t('settings.browserSection') }}</div>

      <div class="ws-row">
        <div class="ws-row-info">
          <div class="ws-row-label">{{ $t('settings.keepBrowserHistory') }}</div>
          <div class="ws-row-desc">{{ $t('settings.keepBrowserHistoryDesc') }}</div>
        </div>
        <button
          type="button"
          class="ws-toggle"
          :class="{ active: historyEnabled }"
          role="switch"
          :aria-checked="historyEnabled ? 'true' : 'false'"
          data-testid="browser-history-toggle"
          @click="toggleBrowserHistory"
        >
          <span class="ws-toggle-knob"></span>
        </button>
      </div>

      <div class="ws-row">
        <div class="ws-row-info">
          <div class="ws-row-label">{{ $t('settings.clearBrowserHistory') }}</div>
          <div class="ws-row-desc">{{ $t('settings.clearBrowserHistoryDesc') }}</div>
        </div>
        <div class="ws-actions">
          <span v-if="historyCleared" class="ws-cleared-tag">{{ $t('settings.browserHistoryCleared') }}</span>
          <button
            type="button"
            class="ws-btn"
            :disabled="historyBusy"
            data-testid="clear-browser-history-btn"
            @click="handleClearHistory"
          >{{ $t('settings.clearHistoryBtn') }}</button>
        </div>
      </div>
    </section>
  </div>
</template>

<script setup>
import { onMounted, ref } from 'vue'

defineProps({
  embedded: { type: Boolean, default: false },
})

const orchestrationEnabled = ref(true)
const orchestrationModelControlEnabled = ref(true)
const historyEnabled = ref(true)
const historyBusy = ref(false)
const historyCleared = ref(false)

async function loadState() {
  try {
    const orch = await window.electronAPI?.getOrchestrationEnabled?.()
    if (orch && typeof orch.enabled === 'boolean') {
      orchestrationEnabled.value = orch.enabled
    }
  } catch (_) {}

  try {
    const mc = await window.electronAPI?.getOrchestrationModelControlEnabled?.()
    if (mc && typeof mc.enabled === 'boolean') {
      orchestrationModelControlEnabled.value = mc.enabled
    }
  } catch (_) {}

  try {
    const saved = await window.electronAPI?.getSetting?.('previewHistoryEnabled')
    historyEnabled.value = saved !== false
  } catch (_) {}
}

async function toggleOrchestration() {
  const next = !orchestrationEnabled.value
  orchestrationEnabled.value = next
  try {
    const result = await window.electronAPI?.setOrchestrationEnabled?.(next)
    if (result && typeof result.enabled === 'boolean') {
      orchestrationEnabled.value = result.enabled
    }
  } catch (_) {
    orchestrationEnabled.value = !next
  }
}

async function toggleOrchestrationModelControl() {
  if (!orchestrationEnabled.value) return
  const next = !orchestrationModelControlEnabled.value
  orchestrationModelControlEnabled.value = next
  try {
    const result = await window.electronAPI?.setOrchestrationModelControlEnabled?.(next)
    if (result && typeof result.enabled === 'boolean') {
      orchestrationModelControlEnabled.value = result.enabled
    }
  } catch (_) {
    orchestrationModelControlEnabled.value = !next
  }
}

function notifyPreviewHistoryChanged() {
  try {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent('mindcraft-preview-history-changed'))
    }
  } catch (_) {}
}

async function toggleBrowserHistory() {
  const next = !historyEnabled.value
  historyEnabled.value = next
  try {
    await window.electronAPI?.setSetting?.('previewHistoryEnabled', next)
    notifyPreviewHistoryChanged()
  } catch (_) {
    historyEnabled.value = !next
  }
}

async function handleClearHistory() {
  historyBusy.value = true
  historyCleared.value = false
  try {
    await window.electronAPI?.setSetting?.('previewHistory', { version: 1, entries: [] })
    notifyPreviewHistoryChanged()
    historyCleared.value = true
  } catch (_) {
    // 静默保持原状
  } finally {
    historyBusy.value = false
  }
}

function openSettings() {
  historyCleared.value = false
  void loadState()
}

onMounted(() => {
  openSettings()
})

defineExpose({ openSettings })
</script>

<style lang="scss" scoped>
@use '../styles/settings-page' as sp;

.ws-panel {
  padding: 20px 28px 28px;
  color: var(--cc-text);
}

.ws-section {
  padding-bottom: 20px;
  margin-bottom: 20px;
  border-bottom: 1px solid var(--cc-border-light);
  &:last-child {
    border-bottom: none;
    margin-bottom: 0;
    padding-bottom: 0;
  }
}

.ws-section-title {
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--cc-text-dim);
  margin-bottom: 12px;
}

.ws-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 10px 0;
  &.is-disabled {
    opacity: 0.5;
  }
}
.ws-row-info {
  flex: 1;
  min-width: 0;
}
.ws-row-label {
  font-size: 13px;
  font-weight: 500;
  color: var(--cc-text);
}
.ws-row-desc {
  font-size: 12px;
  color: var(--cc-text-dim);
  margin-top: 2px;
  line-height: 1.48;
}

.ws-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
.ws-cleared-tag {
  font-size: 12px;
  color: var(--cc-success, #3fb950);
}
.ws-btn {
  @include sp.control-button;
}

.ws-toggle {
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
  &:disabled {
    cursor: not-allowed;
  }
}
.ws-toggle-knob {
  position: absolute;
  top: 2.5px;
  left: 2.5px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: #fff;
  transition: transform 0.18s;
}
.ws-toggle.active .ws-toggle-knob {
  transform: translateX(17px);
}
</style>
