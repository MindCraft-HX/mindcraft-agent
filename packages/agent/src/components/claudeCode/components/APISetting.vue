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
        <div class="theme-row">
          <span class="theme-label">{{ $t('settings.webFetch') }}</span>
          <div class="theme-options">
            <button
              type="button"
              class="mini-toggle"
              :class="{ active: skipWebFetchPreflight }"
              :title="skipWebFetchPreflight ? $t('settings.skipVerifyHint') : $t('settings.execVerifyHint')"
              @click="toggleSkipWebFetchPreflight"
            >
              <span class="mini-toggle-knob"></span>
            </button>
            <span class="toggle-hint">{{ skipWebFetchPreflight ? $t('settings.skipVerify') : $t('settings.execVerify') }}</span>
          </div>
        </div>

        <div class="theme-row">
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
        api-base-type="claude"
        :api="channelApi"
        :adapter="claudeChannelAdapter"
        :list-policy="claudePanelProfile.listPolicy"
        :channel-defaults="claudePanelProfile.channelDefaults"
        :api-formats="claudePanelProfile.channel.apiFormats"
        :key-apply-url="claudePanelProfile.keyApplyUrl"
        :copy="channelCopy"
        @changed="handleProviderChanged"
      >
        <template #title-actions>
          <button
            v-if="repairEnabled"
            type="button"
            class="import-legacy-btn repair settings-section-action"
            :title="$t(repairHintKey)"
            @click="repairClaudeSettingsJson"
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

        <template #model-advanced="{ draft }">
          <ChannelTierMapping
            :modelValue="tierMappingModel(draft)"
            :supported-tiers="supportedTiers"
            :loading="supportedLoading"
            @update:modelValue="onTierMappingUpdate(draft, $event)"
          />
        </template>

        <template #fields-extra="{ draft }">
          <ClaudeChannelFields :draft="draft" />
        </template>

        <template #permissions="{ draft }">
          <ChannelFieldSelect
            :label="$t('settings.permissionPolicy')"
            :model-value="draft.permissionPolicy || 'ask'"
            :options="permissionPolicyOptions"
            :hint="$t('settings.permissionHint')"
            test-id="claude-permission-policy"
            @update:model-value="draft.permissionPolicy = $event"
          />
        </template>
      </ProviderChannelsSettings>
    </SettingsPageShell>
  </div>
</template>

<script setup>
import { nextTick, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus'
import ConfirmDialog from '../../agentCommon/components/ConfirmDialog.vue'
import SettingsPageShell from '../../agentCommon/components/SettingsPageShell.vue'
import SettingsOptionsSection from '../../agentCommon/components/SettingsOptionsSection.vue'
import CliEnvironmentSetting from '../../agentCommon/components/CliEnvironmentSetting.vue'
import ProviderChannelsSettings from '../../agentCommon/components/ProviderChannelsSettings.vue'
import ChannelFieldSelect from '../../agentCommon/components/channelFields/ChannelFieldSelect.vue'
import ClaudeChannelFields from './ClaudeChannelFields.vue'
import ChannelTierMapping from './ChannelTierMapping.vue'
import { claudePanelProfile } from '../panelProfile.mjs'
import {
  claudeChannelAdapter,
  cleanClaudeChannelProvider,
} from '../utils/channelAdapter.mjs'
import { resolveClaudeProviderDefaults } from '../utils/claudeProviderDefaults.mjs'

const { t } = useI18n()
const emit = defineEmits(['providerActivated'])
defineProps({ embedded: { type: Boolean, default: false } })

const confirmDialogRef = ref(null)
const environmentSettingRef = ref(null)
const channelManagerRef = ref(null)

const environmentProfile = claudePanelProfile.settings.environment
const repairSetting = claudePanelProfile.settings.channelRepair || {}
const repairEnabled = repairSetting.enabled === true
const repairLabelKey = repairSetting.labelKey || 'settings.claudeRepairConfig'
const repairHintKey = repairSetting.hintKey || 'settings.claudeRepairConfigHint'
const optionsEnabled = claudePanelProfile.settings.options?.enabled === true

const channelCopy = {
  urlPlaceholder: 'https://api.mindcraft.com.cn',
  requireUrl: false,
  defaultModelPlaceholder: 'settings.modelNamePlaceholder',
}

const permissionPolicyOptions = [
  { id: 'ask', labelKey: 'settings.permAsk' },
  { id: 'allow_all', labelKey: 'settings.permAllow' },
  { id: 'read_only', labelKey: 'settings.permReadonly' },
]

const compactWindowMin = 10000
const compactWindowMax = 1000000

const showSettings = ref(false)
const skipWebFetchPreflight = ref(true)
const compactWindowLocal = ref(null)
const supportedTiers = ref([])
const supportedLoading = ref(false)
const fullSettingsJson = ref(null)
let lastActiveSignature = ''
let activationStamp = 0

function confirmEnvironmentAction(options) {
  return confirmDialogRef.value?.open(options)
}

function emitActivated() {
  emit('providerActivated')
}

// ── 渠道 API（公开形状）──────────────────────────────────────────────────
const channelApi = {
  get: () => window.electronAPI?.claudeGetPublicProviders?.(),
  set: payload => window.electronAPI?.claudeSetProviders?.(payload),
  activate: (payload) => {
    const promise = window.electronAPI?.claudeActivateProvider?.(payload)
    return Promise.resolve(promise).finally(() => {
      activationStamp = Date.now()
    })
  },
  probe: payload => window.electronAPI?.claudeProbeChannel?.(payload),
}

async function reloadChannels() {
  try { await channelManagerRef.value?.loadProviders?.() } catch (_) {}
}

function activeSignature(provider) {
  if (!provider || typeof provider !== 'object') return ''
  return JSON.stringify({
    id: provider.id || '',
    key: !!provider.hasApiKey,
    url: provider.url || '',
    model: provider.model || '',
    models: provider.models || [],
    tierModels: provider.tierModels || {},
    selectedTier: provider.selectedTier || '',
    effortLevel: provider.effortLevel || '',
    permissionPolicy: provider.permissionPolicy || '',
    language: provider.language || '',
    config: provider.config || {},
  })
}

async function loadPublicProviders() {
  try {
    const pub = await window.electronAPI?.claudeGetPublicProviders?.()
    const rows = Array.isArray(pub?.providers) ? pub.providers : []
    const idx = Number.isInteger(pub?.activeIdx) ? pub.activeIdx : -1
    return { rows, idx, active: idx >= 0 ? rows[idx] || null : null }
  } catch (_) {
    return { rows: [], idx: -1, active: null }
  }
}

async function syncActivePrefs({ applyRuntime = true, force = false } = {}) {
  const api = window.electronAPI
  const { rows, idx, active } = await loadPublicProviders()
  if (!active) return
  const sig = activeSignature(active)
  const changedSinceSeen = Boolean(lastActiveSignature) && sig !== lastActiveSignature
  const recentlyActivated = Date.now() - activationStamp < 800
  if (active.permissionPolicy && ['ask', 'allow_all', 'read_only'].includes(active.permissionPolicy)) {
    try { await api?.claudeSetPermissionPolicy?.(active.permissionPolicy) } catch (_) {}
  }
  if (active.language && ['zh-CN', 'en-US'].includes(active.language)) {
    try { await api?.claudeSetLanguage?.(active.language) } catch (_) {}
  }
  if (applyRuntime && idx >= 0 && (force || (changedSinceSeen && !recentlyActivated))) {
    try {
      const cleaned = rows.map(row => cleanClaudeChannelProvider(row))
      await api?.claudeActivateProvider?.({ providers: cleaned, activeIdx: idx })
    } catch (_) {}
  }
  lastActiveSignature = sig
}

async function handleProviderChanged() {
  await syncActivePrefs()
  emitActivated()
}

// ── 选项区 ──────────────────────────────────────────────────────────────
async function loadOptions() {
  const api = window.electronAPI
  try {
    const skip = await api?.claudeGetSkipWebFetchPreflight?.()
    skipWebFetchPreflight.value = skip ?? true
  } catch (_) {
    skipWebFetchPreflight.value = true
  }
  try {
    const windowValue = await api?.claudeGetAutoCompactWindow?.()
    compactWindowLocal.value = windowValue ?? null
  } catch (_) {
    compactWindowLocal.value = null
  }
}

async function toggleSkipWebFetchPreflight() {
  skipWebFetchPreflight.value = !skipWebFetchPreflight.value
  try {
    await window.electronAPI?.claudeSetSkipWebFetchPreflight?.(skipWebFetchPreflight.value)
    ElMessage.success(skipWebFetchPreflight.value ? t('system.skipWebFetch') : t('settings.webFetchDisabled'))
  } catch (_) {
    ElMessage.error(t('common.saveFailed'))
    skipWebFetchPreflight.value = !skipWebFetchPreflight.value
  }
}

async function saveCompactWindow() {
  const raw = compactWindowLocal.value
  if (raw === '' || raw === null || raw === undefined) {
    await resetCompactWindow()
    return
  }
  const num = parseInt(raw, 10)
  if (!Number.isFinite(num) || num <= 0) {
    ElMessage.warning(t('settings.invalidThresholdRange', { min: compactWindowMin, max: compactWindowMax }))
    return
  }
  const clamped = Math.min(compactWindowMax, Math.max(compactWindowMin, num))
  compactWindowLocal.value = clamped
  try {
    const res = await window.electronAPI?.claudeSetAutoCompactWindow?.(clamped)
    if (res?.ok) ElMessage.success(t('settings.compactThresholdSet', { n: clamped }))
    else ElMessage.error(t('settings.saveFailed') + (res?.message || t('system.unknownError')))
  } catch (e) {
    ElMessage.error(t('settings.saveFailed') + (e?.message || e))
  }
}

async function resetCompactWindow() {
  compactWindowLocal.value = null
  try {
    const res = await window.electronAPI?.claudeSetAutoCompactWindow?.(null)
    if (res?.ok) ElMessage.success(t('system.restoredSdk'))
    else ElMessage.error(t('settings.resetFailed') + (res?.message || t('system.unknownError')))
  } catch (e) {
    ElMessage.error(t('settings.resetFailed') + (e?.message || e))
  }
}

// ── 分档映射 ────────────────────────────────────────────────────────────
function tierMappingModel(draft) {
  const tiers = draft?.tierModels && typeof draft.tierModels === 'object' ? draft.tierModels : {}
  return {
    haiku: tiers.haiku || '',
    sonnet: tiers.sonnet || '',
    opus: tiers.opus || '',
    fable: tiers.fable || '',
    selectedTier: draft?.selectedTier || 'sonnet',
  }
}

function onTierMappingUpdate(draft, value = {}) {
  draft.tierModels = {
    haiku: String(value.haiku || ''),
    sonnet: String(value.sonnet || ''),
    opus: String(value.opus || ''),
    fable: String(value.fable || ''),
  }
  if (['haiku', 'sonnet', 'opus', 'fable'].includes(value.selectedTier)) {
    draft.selectedTier = value.selectedTier
  }
}

async function loadSupported() {
  const api = window.electronAPI
  if (typeof api?.claudeGetSupportedModels !== 'function') return
  supportedLoading.value = true
  try {
    const res = await api.claudeGetSupportedModels()
    if (Array.isArray(res?.tiers)) supportedTiers.value = res.tiers
  } catch (_) {
    supportedTiers.value = []
  } finally {
    supportedLoading.value = false
  }
}

// ── Claude 配置修复 / 本地覆盖 ──────────────────────────────────────────
const TIER_ENV_MAP = {
  haiku: 'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  sonnet: 'ANTHROPIC_DEFAULT_SONNET_MODEL',
  opus: 'ANTHROPIC_DEFAULT_OPUS_MODEL',
  fable: 'ANTHROPIC_DEFAULT_FABLE_MODEL',
}

function trim(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function buildClaudeSettingsFromProvider(provider) {
  const base = (fullSettingsJson.value && typeof fullSettingsJson.value === 'object')
    ? JSON.parse(JSON.stringify(fullSettingsJson.value))
    : {}
  const defaults = resolveClaudeProviderDefaults(provider, {
    selectedTier: provider?.selectedTier,
    effortLevel: provider?.effortLevel,
  })
  const env = {
    ...(base.env && typeof base.env === 'object' ? base.env : {}),
    ...(provider?.config?.env && typeof provider.config.env === 'object' ? provider.config.env : {}),
  }
  const key = trim(provider?.key || env.ANTHROPIC_AUTH_TOKEN || base.primaryApiKey || base.apiKey)
  const url = trim(provider?.url || env.ANTHROPIC_BASE_URL || base.baseURL || base.apiBaseUrl)
  if (key) env.ANTHROPIC_AUTH_TOKEN = key
  if (url) env.ANTHROPIC_BASE_URL = url
  const tiers = defaults.tierModels || {}
  for (const [tier, envKey] of Object.entries(TIER_ENV_MAP)) {
    const value = trim(tiers[tier])
    if (value) env[envKey] = value
    else delete env[envKey]
  }
  delete env.ANTHROPIC_REASONING_MODEL
  const unifiedModel = trim(provider?.model) || trim(tiers[defaults.selectedTier]) || ''
  if (unifiedModel) env.ANTHROPIC_MODEL = unifiedModel
  else delete env.ANTHROPIC_MODEL

  base.env = env
  base.model = defaults.selectedTier
  if (defaults.effortLevel) base.effortLevel = defaults.effortLevel
  delete base.key
  delete base.url
  delete base.primaryApiKey
  delete base.apiKey
  delete base.baseURL
  delete base.apiBaseUrl
  delete base.permissionPolicy
  delete base.pathToClaudeCodeExecutable
  delete base.gitMirrorUrl
  delete base.theme
  if (['zh-CN', 'en-US'].includes(base.language)) delete base.language
  if (base.skipWebFetchPreflight !== false) base.skipWebFetchPreflight = true
  return base
}

function extractClaudeSettingsFields(sj) {
  const env = sj && typeof sj.env === 'object' && sj.env ? sj.env : {}
  let key = env.ANTHROPIC_AUTH_TOKEN || ''
  let url = env.ANTHROPIC_BASE_URL || ''
  if (!key && sj?.primaryApiKey) key = sj.primaryApiKey
  if (!key && sj?.apiKey) key = sj.apiKey
  if (!url && sj?.baseURL) url = sj.baseURL
  if (!url && sj?.apiBaseUrl) url = sj.apiBaseUrl
  const tierModels = {
    haiku: trim(env.ANTHROPIC_DEFAULT_HAIKU_MODEL),
    sonnet: trim(env.ANTHROPIC_DEFAULT_SONNET_MODEL),
    opus: trim(env.ANTHROPIC_DEFAULT_OPUS_MODEL),
    fable: trim(env.ANTHROPIC_DEFAULT_FABLE_MODEL),
  }
  const legacyReasoning = trim(env.ANTHROPIC_REASONING_MODEL)
  const rawModel = trim(sj?.model || sj?.defaultModel || '')
  let selectedTier = ''
  let concreteModel = ''
  if (['haiku', 'sonnet', 'opus', 'fable'].includes(rawModel)) {
    selectedTier = rawModel
  } else if (rawModel) {
    concreteModel = rawModel
    for (const tier of ['haiku', 'sonnet', 'opus', 'fable']) {
      if (tierModels[tier] && tierModels[tier] === rawModel) {
        selectedTier = tier
        if (!tierModels[tier]) tierModels[tier] = rawModel
        break
      }
    }
  }
  if (!selectedTier) {
    selectedTier = 'sonnet'
    for (const tier of ['haiku', 'sonnet', 'opus', 'fable']) {
      if (tierModels[tier] && tierModels[tier] === concreteModel) {
        selectedTier = tier
        break
      }
    }
  }
  if (legacyReasoning && !concreteModel && !tierModels[selectedTier]) concreteModel = legacyReasoning
  const effortRaw = trim(sj?.effortLevel).toLowerCase()
  const effortLevel = ['low', 'medium', 'high', 'xhigh', 'max'].includes(effortRaw) ? effortRaw : ''
  const model = tierModels[selectedTier] || concreteModel || tierModels.sonnet || legacyReasoning || ''
  return { key: trim(key), url: trim(url), tierModels, selectedTier, model, effortLevel }
}

async function repairClaudeSettingsJson() {
  const api = window.electronAPI
  let raw = null
  try { raw = await api?.claudeGetProviders?.() } catch (_) {}
  const rawRows = Array.isArray(raw?.providers) ? raw.providers : []
  const rawActiveIdx = Number.isInteger(raw?.activeIdx) ? raw.activeIdx : (rawRows.length ? 0 : -1)
  const targetProvider = rawActiveIdx >= 0 ? rawRows[rawActiveIdx] || null : null
  if (!targetProvider || !trim(targetProvider.key)) {
    ElMessage.warning(t('settings.claudeRepairNoKey'))
    return
  }
  const ok = await confirmDialogRef.value?.open({
    message: t('settings.claudeRepairConfigMsg'),
    okText: t('settings.claudeRepairConfig'),
    cancelText: t('common.cancel'),
  })
  if (!ok) return
  try {
    const latest = await api?.claudeReadSettingsJson?.()
    fullSettingsJson.value = (latest && typeof latest === 'object') ? latest : {}
    const repaired = buildClaudeSettingsFromProvider(targetProvider)
    const res = await api?.claudeRepairSettingsJson?.(repaired)
    if (!res?.ok) {
      ElMessage.error(t('settings.claudeRepairFailed') + (res?.message || t('system.unknownError')))
      return
    }
    try {
      const pub = await api?.claudeGetPublicProviders?.()
      const pubRows = Array.isArray(pub?.providers) ? [...pub.providers] : []
      const byId = targetProvider.id ? pubRows.findIndex(row => row?.id === targetProvider.id) : -1
      const targetIdx = byId >= 0 ? byId : (Number.isInteger(pub?.activeIdx) ? pub.activeIdx : rawActiveIdx)
      if (targetIdx >= 0 && pubRows[targetIdx]) {
        pubRows[targetIdx] = { ...pubRows[targetIdx], config: repaired }
        await api?.claudeSetProviders?.({ providers: pubRows, activeIdx: Number.isInteger(pub?.activeIdx) ? pub.activeIdx : -1 })
      }
    } catch (_) {}
    fullSettingsJson.value = repaired
    await reloadChannels()
    emitActivated()
    ElMessage.success(res.changed ? t('settings.claudeRepairDone') : t('settings.claudeRepairNoChange'))
  } catch (e) {
    ElMessage.error(t('settings.claudeRepairFailed') + (e?.message || e || t('system.unknownError')))
  }
}

async function importFromFile(index, provider) {
  const api = window.electronAPI
  const name = provider?.name || t('settings.unnamed')
  const ok = await confirmDialogRef.value?.open({
    message: t('settings.importOverwriteMsg', { name }),
  })
  if (!ok) return
  try {
    const sj = await api?.claudeReadSettingsJson?.()
    if (!sj) { ElMessage.warning(t('settings.importNoSettingsJson')); return }
    const fields = extractClaudeSettingsFields(sj)
    if (!fields.key && !fields.url) { ElMessage.warning(t('settings.importNoApiKey')); return }
    const stored = await api?.claudeGetPublicProviders?.()
    const rows = Array.isArray(stored?.providers) ? [...stored.providers] : []
    const byId = provider?.id ? rows.findIndex(row => row?.id === provider.id) : -1
    const targetIdx = byId >= 0 ? byId : index
    if (targetIdx < 0 || !rows[targetIdx]) {
      ElMessage.error(t('settings.importFailedGeneric'))
      return
    }
    const activeIdx = Number.isInteger(stored?.activeIdx) ? stored.activeIdx : -1
    const target = rows[targetIdx]
    const updated = {
      ...target,
      key: fields.key,
      url: fields.url,
      tierModels: fields.tierModels,
      selectedTier: fields.selectedTier,
      model: fields.model,
      config: sj,
    }
    if (fields.effortLevel) updated.effortLevel = fields.effortLevel
    rows[targetIdx] = updated
    let res
    if (targetIdx === activeIdx) {
      res = await api?.claudeActivateProvider?.({
        providers: rows.map(row => cleanClaudeChannelProvider(row)),
        activeIdx,
      })
    } else {
      res = await api?.claudeSetProviders?.({
        providers: rows.map(row => cleanClaudeChannelProvider(row)),
      })
    }
    if (res?.ok === false) {
      ElMessage.error(t('settings.importFailedGeneric') + (res?.error || t('system.unknownError')))
      return
    }
    await reloadChannels()
    if (targetIdx === activeIdx) emitActivated()
    ElMessage.success(t('settings.importOverwritten', { name: provider?.name || t('settings.unnamed') }))
  } catch (e) {
    ElMessage.error(t('settings.importFailedGeneric') + (e?.message || e))
  }
}

// ── 生命周期 / expose ───────────────────────────────────────────────────
function openSettings() {
  showSettings.value = true
  void loadOptions()
  void loadSupported()
  void reloadChannels()
  void syncActivePrefs({ applyRuntime: false })
  void nextTick(() => {
    environmentSettingRef.value?.open?.()
    void channelManagerRef.value?.loadProviders?.()
  })
}

function closeSettings() {
  showSettings.value = false
}

onMounted(() => {
  void loadOptions()
  void loadSupported()
})

defineExpose({ openSettings })
</script>

<style lang="scss" scoped>
@use '../../agentCommon/styles/settings-page' as sp;
@use '../../agentCommon/styles/settings-env';

.settings-input { @include sp.control-input; }
.compact-window-input { width: 150px; }
</style>
