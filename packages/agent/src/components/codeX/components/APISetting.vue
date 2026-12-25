<template>
  <div>
    <ConfirmDialog ref="confirmDialogRef" />
    <SettingsPageShell
      v-if="embedded || showSettings"
      :embedded="embedded"
      @close="closeSettings"
    >
      <!-- 运行环境 -->
      <section class="settings-section">
        <div class="settings-section-title">{{ $t('settings.sectionEnvironment') }}</div>
        <CliEnvironmentSetting
          ref="environmentSettingRef"
          :profile="environmentProfile"
          :confirm="confirmEnvironmentAction"
        />
      </section>

      <!-- 选项 -->
      <SettingsOptionsSection :enabled="optionsEnabled">
        <!-- 默认文件权限 -->
        <div class="theme-row">
          <span class="theme-label">{{ $t('settings.defaultFileAccess') }}</span>
          <div class="theme-options">
            <button
              v-for="s in codexConfigStore.sandboxLevels"
              :key="s.value"
              class="theme-option permission-option"
              :class="{ active: codexConfigStore.sandboxMode === s.value }"
              :title="$t(s.descKey)"
              @click="selectSandbox(s)"
            >
              <span class="theme-text">{{ $t(s.labelKey) }}</span>
            </button>
          </div>
        </div>

        <!-- 默认网络访问 -->
        <div class="theme-row">
          <span class="theme-label">{{ $t('settings.network') }}</span>
          <div class="theme-options">
            <button
              type="button"
              class="mini-toggle"
              :class="{ active: codexConfigStore.defaultNetworkAccess }"
              :title="$t('settings.networkAccessHint')"
              @click="toggleDefaultNetwork"
            >
              <span class="mini-toggle-knob"></span>
            </button>
            <span class="toggle-hint">{{ codexConfigStore.defaultNetworkAccess ? $t('settings.allowNetwork') : $t('settings.denyNetwork') }}</span>
          </div>
        </div>

        <!-- 默认网页搜索 -->
        <div class="theme-row">
          <span class="theme-label">{{ $t('settings.defaultSearch') }}</span>
          <div class="theme-options">
            <select
              :value="codexConfigStore.defaultWebSearch"
              class="settings-select"
              @change="onWebSearchChange"
            >
              <option v-for="o in codexConfigStore.webSearchOptions" :key="o.value" :value="o.value">{{ o.label }}</option>
            </select>
          </div>
        </div>

        <!-- 上下文窗口（全局，所有 Codex 渠道生效；输入框直接显示当前生效值） -->
        <div class="theme-row">
          <span class="theme-label">{{ $t('agent.contextWindow') }}</span>
          <div class="theme-options">
            <input
              class="settings-input context-window-input"
              type="number"
              :min="contextWindowMin"
              :max="contextWindowMax"
              step="1000"
              v-model="globalContextWindow"
              :placeholder="$t('agent.contextWindowPlaceholder')"
              @input="markContextWindowDirty"
              @keyup.enter="saveGlobalContextWindow"
              @blur="saveGlobalContextWindow"
            />
            <button class="env-path-btn save cw-save" @click="saveGlobalContextWindow" :title="$t('common.save')">{{ $t('common.save') }}</button>
          </div>
        </div>
        <!-- 自动压缩阈值（MindCraft 全局设置；0 / 留空跟随 Codex CLI 默认） -->
        <div class="theme-row" data-testid="codex-auto-compact-setting">
          <span class="theme-label">{{ $t('settings.autoCompact') }}</span>
          <div class="theme-options">
            <input
              type="number"
              class="settings-input compact-window-input"
              v-model="compactWindowLocal"
              :placeholder="$t('settings.defaultSdk')"
              :min="compactWindowMin"
              :max="compactWindowMax"
              step="1000"
              :title="$t('settings.compactThresholdHint')"
              @keyup.enter="saveCompactWindow"
            />
            <button type="button" class="env-path-btn save" :title="$t('settings.saveThreshold')" @click="saveCompactWindow">
              {{ $t('common.save') }}
            </button>
            <button type="button" class="env-path-btn" :title="$t('settings.restoreDefault')" @click="resetCompactWindow">
              {{ $t('settings.reset') }}
            </button>
          </div>
        </div>
      </SettingsOptionsSection>

      <!-- API 渠道 -->
      <ProviderChannelsSettings
        ref="channelManagerRef"
        api-base-type="codex"
        :api="channelApi"
        :adapter="codexChannelAdapter"
        :list-policy="codexPanelProfile.listPolicy"
        :channel-defaults="codexPanelProfile.channelDefaults"
        :api-formats="codexPanelProfile.channel.apiFormats"
        :key-apply-url="codexPanelProfile.keyApplyUrl"
        :copy="channelCopy"
        @changed="handleProviderChanged"
      >
        <template #title-actions>
          <button
            v-if="repairEnabled"
            type="button"
            class="import-legacy-btn repair settings-section-action"
            :title="$t(repairHintKey)"
            @click="repairCodexCliConfig"
          >
            <svg width="12" height="12" viewBox="0 0 12 12"><path d="M2 7 A4 4 0 1 0 4 2" stroke="currentColor" stroke-width="1.4" fill="none" stroke-linecap="round"/><path d="M4 2 H1 V5" stroke="currentColor" stroke-width="1.4" fill="none" stroke-linecap="round" stroke-linejoin="round"/><path d="M4 7 L5.5 8.5 L8.5 5" stroke="currentColor" stroke-width="1.4" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>{{ $t(repairLabelKey) }}
          </button>
        </template>

        <template #row-actions="{ provider, index }">
          <button
            type="button"
            class="sp-item-btn icon import"
            :title="$t('settings.overwriteFromLocalConfig')"
            @click.stop="importFromFile(index, provider)"
          >
            <svg viewBox="0 0 12 12"><path d="M6 1 L6 9 M3 6 L6 9 L9 6" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/><path d="M1 9 L1 11 L11 11 L11 9" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round"/></svg>
          </button>
        </template>

        <template #fields-extra="{ draft }">
          <CodexChannelFields :draft="draft" :cli-version="cliVersion" />
        </template>
      </ProviderChannelsSettings>
    </SettingsPageShell>
  </div>
</template>

<script setup>
import { computed, nextTick, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus'
import ConfirmDialog from '../../agentCommon/components/ConfirmDialog.vue'
import SettingsPageShell from '../../agentCommon/components/SettingsPageShell.vue'
import SettingsOptionsSection from '../../agentCommon/components/SettingsOptionsSection.vue'
import CliEnvironmentSetting from '../../agentCommon/components/CliEnvironmentSetting.vue'
import ProviderChannelsSettings from '../../agentCommon/components/ProviderChannelsSettings.vue'
import CodexChannelFields from './CodexChannelFields.vue'
import { useCodexConfigStore } from '../../../stores/codexConfig.js'
import { codexPanelProfile } from '../panelProfile.mjs'
import { codexChannelAdapter } from '../utils/channelAdapter.mjs'
import {
  CODEX_CONTEXT_WINDOW_MIN as contextWindowMin,
  CODEX_CONTEXT_WINDOW_MAX as contextWindowMax,
  CODEX_AUTO_COMPACT_MIN as compactWindowMin,
  CODEX_AUTO_COMPACT_MAX as compactWindowMax,
  buildManagedProviderToml,
  extractProviderDraftFromToml,
  mergeManagedProviderToml,
  normalizeCodexContextWindow,
  normalizeCodexReasoningEffort,
} from '../utils/providerToml.mjs'

const { t } = useI18n()
const confirmDialogRef = ref(null)
const environmentSettingRef = ref(null)
const channelManagerRef = ref(null)
const codexConfigStore = useCodexConfigStore()

const environmentProfile = codexPanelProfile.settings.environment
const repairSetting = codexPanelProfile.settings.channelRepair || {}
const repairEnabled = repairSetting.enabled === true
const repairLabelKey = repairSetting.labelKey || 'settings.codexRepairConfig'
const repairHintKey = repairSetting.hintKey || 'settings.codexRepairConfigHint'
const optionsEnabled = codexPanelProfile.settings.options?.enabled === true

const channelCopy = {
  urlPlaceholder: 'https://api.mindcraft.com.cn/v1',
  requireUrl: true,
  defaultModelPlaceholder: 'settings.modelNamePlaceholder',
}

const channelApi = {
  get: () => window.electronAPI?.codexGetPublicProviders?.(),
  // 公共渠道表单打开编辑时取含真实 Key/auth.json/toml 的完整行（旧设置页同源）；
  // 不落日志、不回显到列表，仅用于编辑草稿。
  getFull: () => window.electronAPI?.codexGetProviders?.(),
  set: payload => window.electronAPI?.codexSetProviders?.(payload),
  activate: payload => window.electronAPI?.codexActivateProvider?.(payload),
  probe: payload => window.electronAPI?.codexProbeChannel?.(payload),
}

const confirmEnvironmentAction = options => confirmDialogRef.value?.open(options)

const showSettings = ref(false)
const cliVersion = ref('')

async function loadCliVersion() {
  try {
    const cfg = await window.electronAPI?.codexGetApiConfig?.()
    cliVersion.value = String(cfg?.cliVersion || '')
  } catch (_) {
    cliVersion.value = ''
  }
}

function openSettings() {
  showSettings.value = true
  codexConfigStore.loadSandboxMode()
  codexConfigStore.loadDefaultNetworkAccess()
  codexConfigStore.loadDefaultWebSearch()
  void loadCliVersion()
  void loadGlobalContextWindow()
  void loadAutoCompactWindow()
  void nextTick(() => {
    environmentSettingRef.value?.open?.()
    channelManagerRef.value?.loadProviders?.()
  })
}

function closeSettings() {
  showSettings.value = false
}

// ── 选项区 ──────────────────────────────────────────────────────────────
function emitActivated() {
  emit('providerActivated')
}

function showSandboxToast(s) {
  ElMessage.success(t('settings.sandbox.modeChanged', { label: t(s.labelKey) }))
}

function selectSandbox(s) {
  codexConfigStore.setSandboxMode(s.value)
  showSandboxToast(s)
  emitActivated()
}

function toggleDefaultNetwork() {
  codexConfigStore.setDefaultNetworkAccess(!codexConfigStore.defaultNetworkAccess)
  emitActivated()
}

function onWebSearchChange(event) {
  codexConfigStore.setDefaultWebSearch(event.target.value)
  emitActivated()
}

// ---- 全局上下文窗口（所有 Codex 渠道生效） ----
const globalContextWindow = ref('')
let contextWindowRestoring = false
let contextWindowPristine = true

async function loadGlobalContextWindow() {
  try {
    const info = await window.electronAPI?.codexGetContextWindow?.()
    contextWindowRestoring = true
    const shown = info?.saved > 0 ? info.saved : (info?.effective || 0)
    globalContextWindow.value = shown > 0 ? String(shown) : ''
    contextWindowPristine = true
  } catch (_) {
  } finally {
    contextWindowRestoring = false
  }
}

function markContextWindowDirty() {
  if (!contextWindowRestoring) contextWindowPristine = false
}

function notifyContextSettingActivated() {
  emitActivated()
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('mindcraft-provider-activated', { detail: { agent: 'codeX' } }))
  }
}

async function saveGlobalContextWindow() {
  if (contextWindowRestoring || contextWindowPristine) return
  const raw = String(globalContextWindow.value ?? '').trim()
  if (!raw) {
    const res = await window.electronAPI?.codexSetContextWindow?.(0)
    if (res?.ok) {
      ElMessage.success(t('agent.contextWindowAutoSaved'))
      await loadGlobalContextWindow()
      notifyContextSettingActivated()
    }
    return
  }
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < contextWindowMin || value > contextWindowMax) {
    ElMessage.warning(t('agent.contextWindowInvalid'))
    return
  }
  const res = await window.electronAPI?.codexSetContextWindow?.(value)
  if (res?.ok) {
    ElMessage.success(t('agent.contextWindowSaved'))
    await loadGlobalContextWindow()
    notifyContextSettingActivated()
  }
}

// ---- 自动压缩阈值（所有 Codex 渠道生效） ----
const compactWindowLocal = ref('')

async function loadAutoCompactWindow() {
  try {
    const info = await window.electronAPI?.codexGetAutoCompactWindow?.()
    const shown = info?.saved > 0 ? info.saved : (info?.effective || 0)
    compactWindowLocal.value = shown > 0 ? String(shown) : ''
  } catch (_) {
    compactWindowLocal.value = ''
  }
}

async function saveCompactWindow() {
  const raw = String(compactWindowLocal.value ?? '').trim()
  if (!raw) {
    await resetCompactWindow()
    return
  }
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < compactWindowMin || value > compactWindowMax) {
    ElMessage.warning(t('settings.invalidThresholdRange', { min: compactWindowMin, max: compactWindowMax }))
    return
  }
  try {
    const res = await window.electronAPI?.codexSetAutoCompactWindow?.(value)
    if (res?.ok) {
      ElMessage.success(t('settings.compactThresholdSet', { n: value }))
      await loadAutoCompactWindow()
      notifyContextSettingActivated()
    } else {
      ElMessage.error(t('settings.saveFailed') + (res?.message || t('system.unknownError')))
    }
  } catch (error) {
    ElMessage.error(t('settings.saveFailed') + (error?.message || error))
  }
}

async function resetCompactWindow() {
  try {
    const res = await window.electronAPI?.codexSetAutoCompactWindow?.(0)
    if (res?.ok) {
      compactWindowLocal.value = ''
      ElMessage.success(t('system.restoredSdk'))
      await loadAutoCompactWindow()
      notifyContextSettingActivated()
    } else {
      ElMessage.error(t('settings.resetFailed') + (res?.message || t('system.unknownError')))
    }
  } catch (error) {
    ElMessage.error(t('settings.resetFailed') + (error?.message || error))
  }
}

// ── 渠道区 ──────────────────────────────────────────────────────────────
function handleProviderChanged() {
  emitActivated()
}

function normalizeProviderRecord(provider = {}) {
  const draft = extractProviderDraftFromToml(provider.tomlText || '')
  const key = String(provider.key || draft.apiKey || '').trim()
  return {
    ...provider,
    name: provider.name || draft.name || '',
    key,
    url: provider.url || draft.url || '',
    model: provider.model || draft.model || '',
    reasoningEffort: normalizeCodexReasoningEffort(provider.reasoningEffort || draft.reasoningEffort),
    contextWindow: normalizeCodexContextWindow(provider.contextWindow || draft.contextWindow),
    apiFormat: provider.apiFormat || draft.apiFormat || 'responses',
    authJson: provider.authJson || (key ? { OPENAI_API_KEY: key } : {}),
  }
}

async function repairCodexCliConfig() {
  let stored = null
  try { stored = await window.electronAPI?.codexGetProviders?.() } catch (_) {}
  const rows = Array.isArray(stored?.providers) ? stored.providers : []
  const activeIdx = Number.isInteger(stored?.activeIdx) ? stored.activeIdx : -1
  const p = activeIdx >= 0 ? rows[activeIdx] : null
  if (!p) {
    ElMessage.warning(t('settings.codexRepairNoKey'))
    return
  }
  const normalized = normalizeProviderRecord(p)
  if (!normalized.key) {
    ElMessage.warning(t('settings.codexRepairNoKey'))
    return
  }
  const ok = await confirmDialogRef.value?.open({
    message: t('settings.codexRepairConfigMsg'),
    okText: t('settings.codexRepairConfig'),
    cancelText: t('common.cancel'),
  })
  if (!ok) return
  try {
    const currentToml = await window.electronAPI?.codexReadConfigToml?.() || ''
    const freshToml = buildManagedProviderToml({
      name: normalized.name,
      model: normalized.model,
      url: normalized.url,
      reasoningEffort: normalized.reasoningEffort,
      contextWindow: normalized.contextWindow,
      apiFormat: normalized.apiFormat || 'responses',
      apiKey: normalized.key,
    })
    const mergedToml = mergeManagedProviderToml(currentToml, freshToml)
    const res = await window.electronAPI?.codexRepairConfigToml?.(mergedToml)
    if (!res?.ok) {
      ElMessage.error(t('settings.codexRepairFailed') + (res?.message || t('system.unknownError')))
      return
    }
    try {
      const pub = await window.electronAPI?.codexGetPublicProviders?.()
      const pubRows = Array.isArray(pub?.providers) ? [...pub.providers] : []
      const rowIdx = pubRows.findIndex(row => row?.id && row.id === p.id)
      const index = rowIdx >= 0 ? rowIdx : (pub?.activeIdx >= 0 ? pub.activeIdx : -1)
      if (index >= 0 && pubRows[index]) {
        pubRows[index] = { ...pubRows[index], tomlText: mergedToml }
        await window.electronAPI?.codexSetProviders?.({ providers: pubRows, activeIdx: pub?.activeIdx })
      }
    } catch (_) {}
    await channelManagerRef.value?.loadProviders?.()
    ElMessage.success(res.changed ? t('settings.codexRepairDone') : t('settings.codexRepairNoChange'))
  } catch (e) {
    ElMessage.error(t('settings.codexRepairFailed') + (e?.message || e || t('system.unknownError')))
  }
}

function extractTomlFields(tomlText) {
  const result = { auth_token: '', base_url: '', model: '', reasoning_effort: '', context_window: 0, api_format: '' }
  if (!tomlText) return result
  const draft = extractProviderDraftFromToml(tomlText)
  result.auth_token = draft.apiKey || ''
  result.base_url = draft.url || ''
  result.model = draft.model || ''
  result.reasoning_effort = draft.reasoningEffort || ''
  result.context_window = draft.contextWindow || 0
  result.api_format = draft.apiFormat || ''
  let inSection = false
  for (const rawLine of tomlText.split('\n')) {
    const line = rawLine.replace(/\r$/, '').trim()
    if (!line || line.startsWith('#')) continue
    if (/^\[.*\]$/.test(line)) { inSection = true; continue }
    const m = line.match(/^([a-z_]+)\s*=\s*"([^"]*)"\s*$/i)
    if (!m) continue
    const key = m[1].toLowerCase()
    const val = m[2]
    if (!inSection) {
      if (key === 'auth_token' && !result.auth_token) result.auth_token = val
      else if (key === 'model' && !result.model) result.model = val
      else if ((key === 'model_reasoning_effort' || key === 'reasoning_effort') && !result.reasoning_effort) {
        result.reasoning_effort = normalizeCodexReasoningEffort(val)
      }
    }
    if (key === 'base_url' && !result.base_url) result.base_url = val
  }
  return result
}

async function importFromFile(index, provider) {
  const name = provider?.name || t('settings.unnamed')
  const ok = await confirmDialogRef.value?.open({
    message: t('settings.codexImportOverwriteMsg', { name }),
  })
  if (!ok) return
  try {
    const tomlText = await window.electronAPI?.codexReadConfigToml?.()
    if (!tomlText) { ElMessage.warning(t('settings.importNoConfigToml')); return }
    const fields = extractTomlFields(tomlText)
    if (!fields.auth_token && !fields.base_url) { ElMessage.warning(t('settings.importNoAuthToken')); return }
    const stored = await window.electronAPI?.codexGetPublicProviders?.()
    const rows = Array.isArray(stored?.providers) ? [...stored.providers] : []
    const byId = provider?.id ? rows.findIndex(row => row?.id === provider.id) : -1
    const targetIdx = byId >= 0 ? byId : index
    if (targetIdx < 0 || !rows[targetIdx]) {
      ElMessage.error(t('settings.importFailedGeneric'))
      return
    }
    rows[targetIdx] = {
      ...rows[targetIdx],
      key: fields.auth_token,
      url: fields.base_url,
      model: fields.model,
      reasoningEffort: normalizeCodexReasoningEffort(fields.reasoning_effort),
      contextWindow: normalizeCodexContextWindow(fields.context_window),
      apiFormat: fields.api_format || 'responses',
      authJson: fields.auth_token ? { OPENAI_API_KEY: fields.auth_token } : {},
      tomlText,
    }
    const res = await window.electronAPI?.codexSetProviders?.({
      providers: rows,
      activeIdx: Number.isInteger(stored?.activeIdx) ? stored.activeIdx : -1,
    })
    if (res?.ok === false) {
      ElMessage.error(t('settings.importFailedGeneric') + (res?.error || t('system.unknownError')))
      return
    }
    await channelManagerRef.value?.loadProviders?.()
    emitActivated()
    ElMessage.success(t('settings.importOverwritten', { name: provider?.name || t('settings.unnamed') }))
  } catch (e) {
    ElMessage.error(t('settings.importFailedGeneric') + (e?.message || e))
  }
}

const emit = defineEmits(['providerActivated'])
defineProps({ embedded: { type: Boolean, default: false } })

onMounted(() => {
  void loadGlobalContextWindow()
  void loadAutoCompactWindow()
  void loadCliVersion()
})

defineExpose({ openSettings })
</script>

<style lang="scss" scoped>
@use '../../agentCommon/styles/settings-page' as sp;
@use '../../agentCommon/styles/settings-env';

/* 默认文件权限：分段按钮 */
.permission-option.active {
  box-shadow: 0 0 0 1px var(--cc-primary-border);
}

/* 默认网页搜索、上下文窗口 */
.settings-select {
  @include sp.control-select;
  min-width: 130px;
}
.settings-input { @include sp.control-input; }
.context-window-input,
.compact-window-input { width: 150px; }
</style>
