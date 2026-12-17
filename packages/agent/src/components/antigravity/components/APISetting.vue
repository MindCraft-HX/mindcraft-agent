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
        >
          <!-- Appends the guide link to the single dim install hint under the badges. -->
          <template #note-append>
            <a class="env-guide-link" @click="openCliGuide">{{ $t('agent.antigravityOpenCliGuide') }}</a>
          </template>
        </CliEnvironmentSetting>

        <div class="theme-row">
          <span class="theme-label">{{ $t('agent.usageMethod') }}</span>
          <div class="theme-options">
            <button type="button" class="theme-option" :class="{ active: authMode === 'account' }" @click="switchAuthMode('account')">{{ $t('agent.accountLogin') }}</button>
            <button type="button" class="theme-option" :class="{ active: authMode === 'apiKey' }" @click="switchAuthMode('apiKey')">{{ $t('agent.apiKeyChannels') }}</button>
          </div>
        </div>

        <template v-if="authMode === 'account'">
          <div class="theme-row account-row" data-testid="antigravity-account-login">
            <span class="theme-label account-title">{{ $t('agent.antigravitySubscriptionLogin') }}</span>
            <div class="account-area">
              <span class="env-item" :class="loginBadge.className"><span class="env-dot"></span>{{ $t(loginBadge.key) }}</span>
              <button v-if="!loginBusy" type="button" class="account-btn" :disabled="loginStarting" @click="startLogin">{{ loginStarting ? $t('agent.loginStarting') : $t('agent.accountLogin') }}</button>
              <button v-else type="button" class="account-btn secondary" @click="cancelLogin">{{ $t('agent.cbLoginCancel') }}</button>
              <button type="button" class="env-refresh-btn" :disabled="loginChecking" @click="refreshLoginStatus" :title="$t('settings.redetect')">↻</button>
            </div>
          </div>
          <div class="account-hint">{{ $t('agent.antigravitySubscriptionHint') }}</div>
          <div v-if="authorizationUrl" class="agy-login-url-card">
            <p>{{ $t('agent.antigravityLoginUrlHint') }}</p>
            <div class="agy-login-url" :title="authorizationUrl">{{ authorizationUrl }}</div>
            <div class="agy-login-actions">
              <button type="button" class="env-path-btn save" @click="openAuthorizationUrl">{{ $t('agent.cbLoginOpenSystem') }}</button>
              <button type="button" class="env-path-btn" @click="copyAuthorizationUrl">{{ $t('agent.cbLoginCopyUrl') }}</button>
            </div>
          </div>
          <div v-if="loginBusy" class="agy-login-paste">
            <label for="agy-auth-code">{{ $t('agent.antigravityLoginPasteHint') }}</label>
            <div>
              <input id="agy-auth-code" v-model="authorizationCode" class="env-path-input" autocomplete="off" @keyup.enter="submitAuthorizationCode" />
              <button type="button" class="env-path-btn save" :disabled="!authorizationCode.trim() || loginSubmitting" @click="submitAuthorizationCode">{{ $t('agent.submitAuthorization') }}</button>
            </div>
          </div>
          <div v-if="loginError" class="agy-runtime-error">{{ loginError }}</div>
        </template>

        <ProviderChannelsSettings
          v-else
          ref="channelManagerRef"
          kind="antigravity"
          :api="channelApi"
          :model-options="modelOptions"
          :effort-options="effortOptions"
          @changed="handleProviderChanged"
        />
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus'
import ConfirmDialog from '../../agentCommon/components/ConfirmDialog.vue'
import CliEnvironmentSetting from '../../agentCommon/components/CliEnvironmentSetting.vue'
import ProviderChannelsSettings from '../../agentCommon/components/ProviderChannelsSettings.vue'
import { antigravityPanelProfile } from '../panelProfile.mjs'
import { getAcpRuntimeSelectors } from '../utils/acpRuntime.mjs'
import { antigravityLoginBadge } from '../utils/settingsModel.mjs'

const { t } = useI18n()
const confirmDialogRef = ref(null)
const environmentSettingRef = ref(null)
const environmentProfile = antigravityPanelProfile.settings.environment
const confirmEnvironmentAction = options => confirmDialogRef.value?.open(options)
defineProps({ embedded: { type: Boolean, default: false } })
const emit = defineEmits(['providerActivated'])

const showSettings = ref(false)
const authMode = ref('apiKey')
const channelManagerRef = ref(null)
const channelApi = {
  get: () => window.electronAPI?.antigravityGetProviders?.(),
  set: payload => window.electronAPI?.antigravitySetProviders?.(payload),
  activate: payload => window.electronAPI?.antigravityActivateProvider?.(payload),
}
const runtimeCapabilities = ref(null)
const runtimeLoading = ref(false)
const runtimeError = ref('')
const runtimeModel = ref('')
const selectors = computed(() => getAcpRuntimeSelectors(runtimeCapabilities.value, runtimeModel.value))
// Suggested values for a channel's defaults; the composer never treats these as runtime choices.
const modelOptions = computed(() => selectors.value.model.options.length
  ? selectors.value.model.options
  : antigravityPanelProfile.fallbackModelOptions)
const effortOptions = computed(() => selectors.value.effort.options.length
  ? selectors.value.effort.options
  : antigravityPanelProfile.fallbackEffortOptions)

const loginChecking = ref(false)
const loginStarting = ref(false)
const loginSubmitting = ref(false)
const loginStatus = ref({ status: 'logged_out', loggedIn: false })
const loginState = ref('idle')
const loginError = ref('')
const authorizationUrl = ref('')
const authorizationCode = ref('')
const loginBadge = computed(() => antigravityLoginBadge(loginStatus.value))
const loginBusy = computed(() => ['starting', 'url-ready', 'awaiting-code', 'completing'].includes(loginState.value))
let offLoginState = null

async function loadAuthMode() {
  try {
    const result = await window.electronAPI?.antigravityGetAuthMode?.()
    authMode.value = result?.authMode === 'account' ? 'account' : 'apiKey'
  } catch (_) { authMode.value = 'apiKey' }
  if (authMode.value === 'apiKey') {
    await nextTick()
    await channelManagerRef.value?.loadProviders?.()
  } else await refreshLoginStatus()
}

async function switchAuthMode(mode) {
  const next = mode === 'account' ? 'account' : 'apiKey'
  if (next === authMode.value) return
  const result = await window.electronAPI?.antigravitySetAuthMode?.({ authMode: next })
  if (result?.ok === false) {
    ElMessage.error(result.error || t('settings.saveFailed'))
    return
  }
  authMode.value = next
  loginError.value = ''
  if (next === 'apiKey') {
    await nextTick()
    await channelManagerRef.value?.loadProviders?.()
  } else await refreshLoginStatus()
  emit('providerActivated')
}

async function handleProviderChanged() {
  authMode.value = 'apiKey'
  emit('providerActivated')
  await loadRuntimeCapabilities()
}

async function loadRuntimeCapabilities() {
  runtimeLoading.value = true
  runtimeError.value = ''
  try {
    const result = await window.electronAPI?.antigravityGetSessionCapabilities?.({})
    if (!result?.ok) throw new Error(result?.reason || result?.error || 'unavailable')
    runtimeCapabilities.value = result
    return result
  } catch (error) {
    runtimeCapabilities.value = null
    runtimeError.value = String(error?.message || error)
    return null
  } finally {
    runtimeLoading.value = false
  }
}

async function refreshLoginStatus() {
  loginChecking.value = true
  try {
    loginStatus.value = await window.electronAPI?.antigravityGetLoginStatus?.() || { status: 'error', loggedIn: false }
    if (loginStatus.value.loggedIn && !loginBusy.value) {
      loginState.value = 'logged-in'
    } else if (!loginBusy.value && loginStatus.value.loginProgress?.state) {
      loginState.value = loginStatus.value.loginProgress.state
      authorizationUrl.value = loginStatus.value.loginProgress.authorizationUrl || ''
    }
  } catch (_) {
    loginStatus.value = { status: 'error', loggedIn: false }
  } finally {
    loginChecking.value = false
  }
}

async function startLogin() {
  if (loginBusy.value || loginStarting.value) return
  loginStarting.value = true
  loginError.value = ''
  authorizationCode.value = ''
  authorizationUrl.value = ''
  loginState.value = 'starting'
  try {
    const result = await window.electronAPI?.antigravityLoginStart?.()
    if (!result?.ok && result?.reason !== 'already_running') {
      loginState.value = 'failed'
      loginError.value = result?.error || result?.reason || t('agent.loginFailed')
    }
    if (result?.authorizationUrl) authorizationUrl.value = result.authorizationUrl
    if (result?.state) loginState.value = result.state
  } catch (error) {
    loginState.value = 'failed'
    loginError.value = String(error?.message || error)
  } finally {
    loginStarting.value = false
  }
}

async function cancelLogin() {
  await window.electronAPI?.antigravityLoginCancel?.().catch?.(() => {})
  loginState.value = 'cancelled'
  authorizationUrl.value = ''
  authorizationCode.value = ''
}

async function submitAuthorizationCode() {
  const value = authorizationCode.value.trim()
  if (!value || loginSubmitting.value) return
  loginSubmitting.value = true
  loginError.value = ''
  try {
    const result = await window.electronAPI?.antigravityLoginSubmit?.({ value })
    if (!result?.ok) throw new Error(result?.error || result?.reason || 'submit failed')
    authorizationCode.value = ''
    loginState.value = 'completing'
  } catch (error) {
    loginError.value = String(error?.message || error)
  } finally {
    loginSubmitting.value = false
  }
}

function applyLoginState(data = {}) {
  if (data.state) loginState.value = data.state
  if (data.authorizationUrl) authorizationUrl.value = data.authorizationUrl
  if (data.state === 'logged-in') {
    authorizationUrl.value = ''
    authorizationCode.value = ''
    loginError.value = ''
    ElMessage.success(t('agent.antigravityLoginSuccess'))
    void refreshLoginStatus()
    emit('providerActivated')
  } else if (data.state === 'failed') {
    loginError.value = data.error || data.reason || t('agent.loginFailed')
  } else if (data.state === 'cancelled') {
    authorizationUrl.value = ''
    authorizationCode.value = ''
  }
}

function openCliGuide() {
  window.electronAPI?.openExternalWindow?.('https://antigravity.google/docs/cli/reference')
}

function openAuthorizationUrl() {
  if (authorizationUrl.value) window.electronAPI?.openExternalWindow?.(authorizationUrl.value)
}

async function copyAuthorizationUrl() {
  try {
    await navigator.clipboard.writeText(authorizationUrl.value)
    ElMessage.success(t('agent.cbLoginUrlCopied'))
  } catch (_) { ElMessage.error(t('agent.cbLoginUrlCopyFailed')) }
}

function openSettings() {
  showSettings.value = true
  environmentSettingRef.value?.open()
  void loadAuthMode().then(() => {
    if (authMode.value === 'apiKey') return loadRuntimeCapabilities()
    return null
  })
}
function closeSettings() { showSettings.value = false }

onMounted(() => { offLoginState = window.electronAPI?.onAntigravityLoginState?.(applyLoginState) || null })
onBeforeUnmount(() => { if (typeof offLoginState === 'function') offLoginState() })
defineExpose({ openSettings, loadRuntimeCapabilities })
</script>

<style lang="scss" scoped>
.settings-overlay {
  position: fixed; inset: 0; background: var(--cc-overlay-bg);
  z-index: 200; display: flex; align-items: center; justify-content: center;
}
.settings-overlay--embedded { position: relative; background: transparent; z-index: auto; }
/* Same centered card as Claude Code / Codex (650px, radius 10, scrolls internally). */
.settings-panel {
  width: 650px; background: var(--cc-bg-secondary);
  border: 1px solid var(--cc-border); border-radius: 10px; display: flex; flex-direction: column;
  box-shadow: 0 20px 60px var(--cc-shadow); overflow: hidden; max-height: 80vh;
}
.settings-header {
  display: flex; align-items: center; justify-content: space-between;
  padding: 13px 16px 11px; border-bottom: 1px solid var(--cc-border);
  font-size: 13px; font-weight: 600; color: var(--cc-text); flex-shrink: 0;
}
.settings-close {
  width: 24px; height: 24px; border-radius: 5px; background: none;
  border: none; color: var(--cc-text-dim); font-size: 16px; cursor: pointer;
  display: flex; align-items: center; justify-content: center;
}
.settings-close:hover { background: var(--cc-bg-hover); color: var(--cc-text); }
.theme-row {
  display: flex; align-items: center; gap: 12px;
  padding: 10px 16px; border-bottom: 1px solid var(--cc-border); flex-shrink: 0;
}
.theme-label { font-size: 12px; color: var(--cc-text-dim); font-weight: 500; white-space: nowrap; flex-shrink: 0; }
.theme-options { display: flex; gap: 6px; }
.theme-option {
  display: flex; align-items: center; gap: 6px;
  padding: 5px 12px; border-radius: 6px;
  border: 1px solid var(--cc-border-strong);
  background: var(--cc-bg-elevated);
  color: var(--cc-text-muted);
  font-size: 12px; cursor: pointer;
  transition: all 0.15s ease;
  &:hover {
    border-color: var(--cc-border-hover);
    color: var(--cc-text-secondary);
    background: var(--cc-bg-hover);
  }
  &.active {
    border-color: var(--cc-primary);
    color: var(--cc-text);
    background: var(--cc-primary-bg);
    box-shadow: 0 0 0 1px var(--cc-primary-border);
  }
}

/* 账号登录：一行设置（标题 + 状态徽标 + 登录 + 刷新），下面一行 12px 弱说明 */
.account-row { border-bottom: none; }
.account-title { font-size: 13px; font-weight: 600; color: var(--cc-text); }
.account-area { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0; }
.account-btn {
  flex-shrink: 0; height: 28px; padding: 0 12px; border-radius: 6px;
  border: 1px solid var(--cc-primary); background: transparent; color: var(--cc-primary);
  font-size: 12px; cursor: pointer; white-space: nowrap;
  &:hover:not(:disabled) { background: var(--cc-primary-bg); }
  &:disabled { opacity: .45; cursor: not-allowed; }
  &.secondary {
    border-color: var(--cc-border-strong); background: var(--cc-bg-elevated); color: var(--cc-text-dim);
  }
  &.secondary:hover:not(:disabled) {
    border-color: var(--cc-border-focus); background: var(--cc-bg-hover); color: var(--cc-text);
  }
}
.account-hint {
  padding: 0 16px 10px; font-size: 12px; line-height: 1.5; color: var(--cc-text-dim);
  border-bottom: 1px solid var(--cc-border); flex-shrink: 0;
}
.env-item {
  display: flex; align-items: center; gap: 5px; padding: 2px 8px; border-radius: 4px;
  &.ok { color: var(--cc-success); background: var(--cc-success-bg); }
  &.warn { color: var(--cc-warning); background: var(--cc-warning-bg); }
  &.err { color: var(--cc-error); background: var(--cc-error-bg); }
}
.env-dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; flex-shrink: 0; }
.env-path-btn {
  flex-shrink: 0; height: 28px; padding: 0 10px; border-radius: 6px; border: 1px solid var(--cc-border-strong);
  background: var(--cc-bg-elevated); color: var(--cc-text-dim); font-size: 12px; cursor: pointer; white-space: nowrap;
  &:hover:not(:disabled) { border-color: var(--cc-border-focus); color: var(--cc-text); }
  &.save { border-color: var(--cc-primary); background: var(--cc-primary); color: var(--cc-btn-primary-text); }
  &.save:hover:not(:disabled) {
    border-color: var(--cc-primary-hover); background: var(--cc-primary-hover); color: var(--cc-btn-primary-text);
  }
  &:disabled { opacity: .45; cursor: not-allowed; }
}
.env-refresh-btn {
  background: none; border: none; color: var(--cc-text-dim);
  font-size: 13px; cursor: pointer; padding: 0 2px;
  &:hover:not(:disabled) { color: var(--cc-text-muted); }
  &:disabled { opacity: .45; cursor: not-allowed; }
}
.env-path-input {
  flex: 1; min-width: 100px; height: 28px; box-sizing: border-box;
  background: var(--cc-bg-elevated); border: 1px solid var(--cc-border-strong); border-radius: 6px;
  color: var(--cc-text); font-size: 12px; padding: 0 8px; outline: none;
  &:focus { border-color: var(--cc-primary); }
  &::placeholder { color: var(--cc-text-dim); }
}
.agy-login-url-card {
  padding: 10px 16px; border-bottom: 1px solid var(--cc-border); flex-shrink: 0;
  display: flex; flex-direction: column; gap: 8px; background: var(--cc-bg-tertiary);
}
.agy-login-url-card p { margin: 0; color: var(--cc-text-dim); font-size: 12px; line-height: 1.5; }
.agy-login-url {
  color: var(--cc-text-secondary); font-size: 12px;
  font-family: 'Cascadia Code', Consolas, monospace;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.agy-login-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.agy-login-paste {
  padding: 10px 16px; border-bottom: 1px solid var(--cc-border); flex-shrink: 0;
  display: flex; flex-direction: column; gap: 6px;
}
.agy-login-paste label { font-size: 12px; font-weight: 500; line-height: 1.4; color: var(--cc-text-secondary); }
.agy-login-paste > div { display: flex; gap: 6px; }
.agy-runtime-error {
  padding: 0 16px 10px; font-size: 12px; line-height: 1.5; color: var(--cc-error); overflow-wrap: anywhere;
}
/* Guide link appended to the install hint (slot content of CliEnvironmentSetting). */
.env-guide-link {
  margin-left: 8px; color: var(--cc-primary); font-size: 12px;
  cursor: pointer; text-decoration: none; white-space: nowrap;
}
.env-guide-link:hover { text-decoration: underline; }
</style>
