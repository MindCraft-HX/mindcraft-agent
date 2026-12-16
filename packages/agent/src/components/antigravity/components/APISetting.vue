<template>
  <div>
    <ConfirmDialog ref="confirmDialogRef" />
    <div v-if="embedded || showSettings" class="settings-overlay" :class="{ 'settings-overlay--embedded': embedded }">
      <div class="settings-panel">
        <div v-if="!embedded" class="settings-header">
          <span>{{ $t('nav.settings') }}</span>
          <button class="settings-close" @click="closeSettings">×</button>
        </div>

        <CliEnvironmentSetting
          ref="environmentSettingRef"
          :profile="environmentProfile"
          :confirm="confirmEnvironmentAction"
        />
        <div class="agy-env-guide">
          <span>{{ $t('agent.antigravityEnvironmentGuide') }}</span>
          <button class="env-path-btn" @click="openCliDocs">{{ $t('agent.antigravityOpenCliGuide') }}</button>
        </div>

        <div class="theme-row agy-auth-row">
          <span class="theme-label">{{ $t('agent.antigravityAuthMethod') }}</span>
          <div class="theme-options">
            <button class="theme-option" :class="{ active: authMethod === 'proxy' }" @click="switchAuthMethod('proxy')">
              {{ $t('agent.antigravityProxyAuth') }}
            </button>
            <button class="theme-option" :class="{ active: authMethod === 'aistudio' }" @click="switchAuthMethod('aistudio')">
              {{ $t('agent.antigravityAiStudioAuth') }}
            </button>
          </div>
        </div>
        <div class="agy-billing-note">
          {{ authMethod === 'proxy' ? $t('agent.antigravityProxyBilling') : $t('agent.antigravityAiStudioBilling') }}
        </div>
        <div class="theme-row">
          <span class="theme-label">{{ $t('agent.antigravityBaseUrl') }}</span>
          <div class="theme-options agy-form-row">
            <input class="mode-select agy-form-input" v-model="apiForm.baseUrl" :placeholder="defaultBaseUrl" />
          </div>
        </div>
        <div class="theme-row">
          <span class="theme-label">{{ $t('agent.antigravityApiKey') }}</span>
          <div class="theme-options agy-form-row">
            <input
              class="mode-select agy-form-input"
              type="password"
              v-model="apiForm.apiKey"
              :placeholder="apiForm.hasApiKey ? $t('agent.antigravityApiKeyConfigured') : $t('agent.antigravityApiKeyPlaceholder')"
              autocomplete="new-password"
            />
          </div>
        </div>
        <div class="theme-row">
          <span class="theme-label">{{ $t('agent.antigravityProxyOptions') }}</span>
          <label class="agy-check-label">
            <input v-model="apiForm.noProxy" type="checkbox" />
            <span>{{ $t('agent.antigravityNoProxy') }}</span>
          </label>
        </div>
        <div class="agy-proxy-note">{{ $t('agent.antigravitySystemProxyHint') }}</div>

        <div class="theme-row">
          <span class="theme-label">{{ $t('agent.model') }}</span>
          <div class="theme-options agy-form-row">
            <select class="mode-select agy-form-input" v-model="apiForm.model" :disabled="!modelOptions.length || runtimeLoading" @change="syncEffortForModel">
              <option v-if="!modelOptions.length" value="">{{ runtimeLoading ? $t('settings.checking') : $t('agent.antigravityRuntimeUnavailable') }}</option>
              <option v-for="option in modelOptions" :key="option.id" :value="option.id">{{ option.name }}</option>
            </select>
          </div>
        </div>
        <div class="theme-row">
          <span class="theme-label">{{ $t('agent.antigravityThoughtLevel') }}</span>
          <div class="theme-options agy-form-row">
            <select class="mode-select agy-form-input" v-model="apiForm.thoughtLevel" :disabled="!effortOptions.length || runtimeLoading">
              <option v-if="!effortOptions.length" value="">{{ runtimeLoading ? $t('settings.checking') : $t('agent.antigravityRuntimeUnavailable') }}</option>
              <option v-for="option in effortOptions" :key="option.id" :value="option.id">{{ option.name }}</option>
            </select>
          </div>
        </div>
        <div v-if="runtimeError" class="agy-runtime-error">{{ $t('agent.antigravityRuntimeLoadFailed', { reason: runtimeError }) }}</div>
        <div class="theme-row">
          <span class="theme-label">{{ $t('agent.antigravityDefaultRunMode') }}</span>
          <div class="theme-options agy-mode-options">
            <span v-if="!runModeOptions.length" class="agy-save-hint">
              {{ runtimeLoading ? $t('settings.checking') : $t('agent.antigravityRuntimeUnavailable') }}
            </span>
            <button
              v-for="mode in runModeOptions"
              :key="mode.id"
              class="theme-option"
              :class="{ active: apiForm.runMode === mode.id }"
              @click="apiForm.runMode = mode.id"
            >{{ mode.labelKey ? $t(mode.labelKey) : mode.name }}</button>
          </div>
        </div>
        <div class="theme-row agy-save-row">
          <button class="env-path-btn save" :disabled="savingApiConfig" @click="saveApiConfig">
            {{ savingApiConfig ? $t('settings.saving') : $t('common.save') }}
          </button>
          <span class="agy-save-hint">{{ $t('agent.antigravityApiKeyHint') }}</span>
        </div>

        <div class="theme-row agy-login-row">
          <span class="theme-label">{{ $t('agent.antigravitySubscriptionLogin') }}</span>
          <div class="agy-login-area">
            <span class="agy-login-badge" :class="loginBadge.className">
              <span class="env-dot"></span>{{ $t(loginBadge.key) }}
            </span>
            <button class="env-refresh-btn" :disabled="loginChecking" @click="refreshLoginStatus" :title="$t('settings.redetect')">↻</button>
          </div>
        </div>
        <div class="agy-login-note">{{ $t('agent.antigravitySubscriptionHint') }}</div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus'
import ConfirmDialog from '../../agentCommon/components/ConfirmDialog.vue'
import CliEnvironmentSetting from '../../agentCommon/components/CliEnvironmentSetting.vue'
import { antigravityPanelProfile } from '../panelProfile.mjs'
import { getAcpRuntimeSelectors } from '../utils/acpRuntime.mjs'
import {
  DEFAULT_AI_STUDIO_URL,
  DEFAULT_ANTIGRAVITY_PROXY_URL,
  antigravityLoginBadge,
  buildAntigravityConfigPatch,
  detectAntigravityAuthMethod,
} from '../utils/settingsModel.mjs'

const { t } = useI18n()
const confirmDialogRef = ref(null)
const environmentSettingRef = ref(null)
const environmentProfile = antigravityPanelProfile.settings.environment
const confirmEnvironmentAction = options => confirmDialogRef.value?.open(options)
defineProps({ embedded: { type: Boolean, default: false } })
const emit = defineEmits(['providerActivated'])

const showSettings = ref(false)
const authMethod = ref('proxy')
const runtimeCapabilities = ref(null)
const runtimeLoading = ref(false)
const runtimeError = ref('')
const savingApiConfig = ref(false)
const loginChecking = ref(false)
const loginStatus = ref({ status: 'logged_out', loggedIn: false })
const apiForm = ref({
  hasApiKey: false, apiKey: '', baseUrl: DEFAULT_ANTIGRAVITY_PROXY_URL,
  model: '', thoughtLevel: '', runMode: 'default', noProxy: true,
})

const defaultBaseUrl = computed(() => authMethod.value === 'proxy' ? DEFAULT_ANTIGRAVITY_PROXY_URL : DEFAULT_AI_STUDIO_URL)
const selectors = computed(() => getAcpRuntimeSelectors(runtimeCapabilities.value, apiForm.value.model))
const modelOptions = computed(() => selectors.value.model.options)
const effortOptions = computed(() => selectors.value.effort.options)
const runModeOptions = computed(() => selectors.value.runMode.options)
const loginBadge = computed(() => antigravityLoginBadge(loginStatus.value))

function syncEffortForModel() {
  const options = effortOptions.value
  if (options.some(option => option.id === apiForm.value.thoughtLevel)) return
  const runtimeValue = selectors.value.effort.currentValue
  apiForm.value.thoughtLevel = options.some(option => option.id === runtimeValue) ? runtimeValue : ''
}

function switchAuthMethod(method) {
  if (authMethod.value === method) return
  const previousDefault = defaultBaseUrl.value
  authMethod.value = method
  if (!apiForm.value.baseUrl || apiForm.value.baseUrl === previousDefault) {
    apiForm.value.baseUrl = defaultBaseUrl.value
  }
  apiForm.value.apiKey = ''
}

async function loadApiConfig() {
  try {
    const config = await window.electronAPI?.antigravityGetApiConfig?.()
    if (!config) return
    authMethod.value = detectAntigravityAuthMethod(config)
    apiForm.value.hasApiKey = Boolean(config.hasApiKey)
    apiForm.value.baseUrl = config.baseUrl || defaultBaseUrl.value
    apiForm.value.model = config.model || ''
    apiForm.value.thoughtLevel = config.thoughtLevel || ''
    apiForm.value.runMode = ['default', 'accept-edits', 'plan'].includes(config.runMode) ? config.runMode : 'default'
    apiForm.value.noProxy = config.noProxy !== false
  } catch (_) {}
}

async function loadRuntimeCapabilities() {
  runtimeLoading.value = true
  runtimeError.value = ''
  try {
    const result = await window.electronAPI?.antigravityGetSessionCapabilities?.({})
    if (!result?.ok) throw new Error(result?.reason || result?.error || 'unavailable')
    runtimeCapabilities.value = result
    const runtime = getAcpRuntimeSelectors(result, apiForm.value.model)
    if (!apiForm.value.model) apiForm.value.model = runtime.model.currentValue
    if (!apiForm.value.thoughtLevel) apiForm.value.thoughtLevel = runtime.effort.currentValue
  } catch (error) {
    runtimeCapabilities.value = null
    runtimeError.value = String(error?.message || error)
  } finally {
    runtimeLoading.value = false
  }
}

async function refreshLoginStatus() {
  loginChecking.value = true
  try {
    loginStatus.value = await window.electronAPI?.antigravityGetLoginStatus?.() || { status: 'error', loggedIn: false }
  } catch (_) {
    loginStatus.value = { status: 'error', loggedIn: false }
  } finally {
    loginChecking.value = false
  }
}

async function saveApiConfig() {
  savingApiConfig.value = true
  try {
    const result = await window.electronAPI?.antigravitySetApiConfig?.(buildAntigravityConfigPatch(apiForm.value))
    if (result?.ok === false) throw new Error(result.error || result.reason || 'save failed')
    apiForm.value.apiKey = ''
    await loadApiConfig()
    await loadRuntimeCapabilities()
    ElMessage.success(t('settings.saved'))
    emit('providerActivated')
  } catch (error) {
    ElMessage.error(t('settings.saveFailed') + (error?.message || ''))
  } finally {
    savingApiConfig.value = false
  }
}

function openCliDocs() {
  window.electronAPI?.openExternalWindow?.('https://antigravity.google/docs/cli/reference')
}

function openSettings() {
  showSettings.value = true
  environmentSettingRef.value?.open()
  void loadApiConfig().then(loadRuntimeCapabilities)
  void refreshLoginStatus()
}
function closeSettings() { showSettings.value = false }

defineExpose({ openSettings, loadRuntimeCapabilities })
</script>

<style lang="scss" scoped>
.settings-overlay { position: fixed; inset: 0; background: var(--cc-overlay-bg); z-index: 200; display: flex; align-items: center; justify-content: center; }
.settings-overlay--embedded { position: relative; background: transparent; z-index: auto; }
.settings-panel { width: 650px; background: var(--cc-bg-secondary); border: 1px solid var(--cc-border); border-radius: 12px; display: flex; flex-direction: column; box-shadow: 0 20px 60px var(--cc-shadow); max-height: 80vh; overflow-y: auto; }
.settings-header { display: flex; align-items: center; justify-content: space-between; padding: 13px 16px 11px; border-bottom: 1px solid var(--cc-border); font-size: 13px; font-weight: 600; color: var(--cc-text); }
.settings-close { width: 24px; height: 24px; border-radius: 50%; background: none; border: none; color: var(--cc-text-dim); font-size: 18px; cursor: pointer; }
.settings-close:hover { background: var(--cc-bg-hover); color: var(--cc-text); }
.theme-row { display: flex; align-items: center; gap: 12px; padding: 10px 16px; border-bottom: 1px solid var(--cc-border); }
.theme-label { font-size: 12px; color: var(--cc-text-dim); font-weight: 500; white-space: nowrap; }
.theme-options { display: flex; gap: 6px; align-items: center; }
.theme-option { padding: 5px 12px; border-radius: 6px; border: 1px solid var(--cc-border-strong); background: var(--cc-bg-elevated); color: var(--cc-text-muted); font-size: 12px; cursor: pointer; }
.theme-option.active { border-color: var(--cc-primary); color: var(--cc-text); background: var(--cc-primary-bg); }
.mode-select { padding: 6px 8px; border-radius: 6px; border: 1px solid var(--cc-border-strong); background: var(--cc-bg-elevated); color: var(--cc-text); font-size: 12px; outline: none; }
.mode-select:disabled { opacity: .6; }
.env-path-btn { padding: 5px 10px; border-radius: 6px; border: 1px solid var(--cc-border-strong); background: var(--cc-bg-elevated); color: var(--cc-text-muted); font-size: 12px; cursor: pointer; white-space: nowrap; }
.env-path-btn.save { color: var(--cc-info); border-color: var(--cc-info); }
.env-path-btn:disabled { opacity: .45; cursor: not-allowed; }
.env-refresh-btn { margin-left: auto; background: none; border: none; color: var(--cc-text-dim); font-size: 14px; cursor: pointer; }
.env-dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.agy-env-guide, .agy-billing-note, .agy-proxy-note, .agy-login-note, .agy-runtime-error { padding: 8px 16px; border-bottom: 1px solid var(--cc-border); font-size: 11px; line-height: 1.55; color: var(--cc-text-dim); }
.agy-env-guide { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.agy-form-row { flex: 1; }
.agy-form-input { width: 100%; min-width: 220px; box-sizing: border-box; }
.agy-check-label { display: flex; align-items: center; gap: 7px; color: var(--cc-text-muted); font-size: 12px; }
.agy-mode-options { flex-wrap: wrap; }
.agy-save-row { gap: 10px; }
.agy-save-hint { font-size: 11px; color: var(--cc-text-dim); }
.agy-login-area { display: flex; align-items: center; gap: 10px; flex: 1; }
.agy-login-badge { display: flex; align-items: center; gap: 5px; padding: 3px 10px; border-radius: 12px; font-size: 12px; font-weight: 600; }
.agy-login-badge.ok { color: var(--cc-success); background: var(--cc-success-bg); }
.agy-login-badge.warn { color: var(--cc-warning); background: var(--cc-warning-bg); }
.agy-login-badge.err { color: var(--cc-error); background: var(--cc-error-bg); }
.agy-runtime-error { color: var(--cc-error); }
</style>
