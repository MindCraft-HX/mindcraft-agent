<template>
  <div>
    <ConfirmDialog ref="confirmDialogRef" />
    <div v-if="embedded || showSettings" class="settings-overlay" :class="{ 'settings-overlay--embedded': embedded }">
      <div class="settings-panel">
        <div v-if="!embedded" class="settings-header">
          <span>{{ $t('nav.settings') }}</span>
          <button class="settings-close" @click="closeSettings">×</button>
        </div>

        <!-- 运行环境 -->
        <section class="settings-section">
          <div class="settings-section-title">{{ $t('settings.sectionEnvironment') }}</div>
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
        </section>

        <!-- 使用方式：账号登录或 API Key 渠道 -->
        <section class="settings-section">
          <div class="settings-section-title">{{ $t('agent.usageMethod') }}</div>
          <div class="theme-options theme-options--lead">
            <button type="button" class="theme-option" :class="{ active: authMode === 'account' }" @click="switchAuthMode('account')">{{ $t('agent.accountLogin') }}</button>
            <button type="button" class="theme-option" :class="{ active: authMode === 'apiKey' }" @click="switchAuthMode('apiKey')">{{ $t('agent.apiKeyChannels') }}</button>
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
        </section>

        <ProviderChannelsSettings
          v-if="authMode !== 'account'"
          ref="channelManagerRef"
          kind="antigravity"
          :api="channelApi"
          :model-options="modelOptions"
          :session-models="sessionModels"
          :channel-defaults="antigravityPanelProfile.channel.defaults"
          :endpoint-models-read-only="true"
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
  probe: payload => window.electronAPI?.antigravityProbeChannel?.(payload),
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
// 渠道表单里可勾选的型号只来自 CLI 会话实际提供的那份（名称就是 CLI 认的）；拿不到时是空数组，不拿 fallback 冒充。
// 端点返回的清单在表单里只读展示：端点侧的名字（gemini-3.1-pro-preview、带档位后缀的变体名等）在应用的 ACP
// 链路上一个都选不上，CLI 一律回 Unknown model ID（AGY 默认型号查证报告 §2.2），做成可勾选只会让用户踩降级提示。
const sessionModels = computed(() => selectors.value.model.options)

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
@use '../../agentCommon/styles/settings-page' as sp;
@use '../../agentCommon/styles/settings-env';

/* 卡片、分区块、选项行来自公共骨架（agentCommon/styles/settings-page.scss），
   运行环境区块来自 settings-env.scss。这里只放账号登录相关的专有部分。 */

/* “使用方式”的分段按钮紧跟在区块标题下面，靠左。 */
.theme-options--lead { margin-left: 0; }

/* 账号登录：一行设置（标题 + 状态徽标 + 登录 + 刷新），下面一行弱说明。 */
.account-row { margin-top: 12px; }
.account-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--cc-text);
}
.account-area {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
  .env-refresh-btn { margin-left: 0; }
}
.account-btn {
  @include sp.control-button;
  border-color: var(--cc-primary);
  color: var(--cc-primary);
  &:hover:not(:disabled) {
    border-color: var(--cc-primary);
    background: var(--cc-primary-bg);
    color: var(--cc-primary);
  }
  &.secondary {
    border-color: var(--cc-border-strong);
    color: var(--cc-text-secondary);
    &:hover:not(:disabled) {
      border-color: var(--cc-border-focus);
      background: var(--cc-bg-hover);
      color: var(--cc-text);
    }
  }
}
.account-hint {
  margin-top: 6px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--cc-text-dim);
}

/* 登录进行中的内嵌面板：授权链接、粘贴授权码、等待 / 失败提示。 */
.agy-login-url-card,
.agy-login-paste,
.cb-login-url-card {
  margin-top: 12px;
  padding: 12px;
  border: 1px solid var(--cc-border);
  border-radius: 8px;
  background: var(--cc-bg-tertiary);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.agy-login-url-card p,
.cb-login-url-hint {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--cc-text-dim);
}
.agy-login-url,
.cb-login-url {
  font-size: 12px;
  font-family: 'Cascadia Code', Consolas, monospace;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.agy-login-url { color: var(--cc-text-secondary); }
.cb-login-url {
  color: var(--cc-primary);
  cursor: pointer;
  text-decoration: underline;
}
.agy-login-actions,
.cb-login-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.agy-login-paste {
  gap: 6px;
  label {
    font-size: 12px;
    font-weight: 500;
    line-height: 1.4;
    color: var(--cc-text-secondary);
  }
  > div { display: flex; gap: 6px; }
}
.agy-runtime-error,
.cb-login-hint {
  margin-top: 8px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--cc-text-dim);
  display: flex;
  align-items: center;
  gap: 6px;
  overflow-wrap: anywhere;
}
.agy-runtime-error,
.cb-login-hint.cb-login-hint-err { color: var(--cc-error); }
.cb-login-hint.cb-login-hint-warn { color: var(--cc-warning); }

.cb-login-model {
  min-width: 0;
  font-size: 12px;
  color: var(--cc-text-dim);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* Guide link appended to the install hint (slot content of CliEnvironmentSetting). */
.env-guide-link {
  margin-left: 8px;
  color: var(--cc-primary);
  font-size: 12px;
  cursor: pointer;
  text-decoration: none;
  white-space: nowrap;
  &:hover { text-decoration: underline; }
}
</style>
