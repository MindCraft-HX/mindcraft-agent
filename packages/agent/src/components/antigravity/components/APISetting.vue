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
        >
          <!-- Appends the guide link to the single dim install hint under the badges. -->
          <template #note-append>
            <a class="env-guide-link" @click="openCliGuide">{{ $t('agent.antigravityOpenCliGuide') }}</a>
          </template>
        </CliEnvironmentSetting>
      </section>

      <!-- 使用方式：账号登录或 API Key 渠道 -->
      <UsageMethodSection
        :enabled="usageMethodEnabled"
        :model-value="authMode"
        @change="switchAuthMode"
      >
        <template #account>
          <AccountLoginSection
            :title="$t(accountLoginText.titleKey)"
            :badge-class="loginBadge.className"
            :badge-text="$t(loginBadge.key)"
            :hint="$t(accountLoginText.hintKey)"
            :busy="loginBusy"
            :starting="loginStarting"
            :refreshing="loginChecking"
            :error="loginError"
            :warning="loginWarning"
            :url="authorizationUrl"
            :url-hint="$t(accountLoginText.urlHintKey)"
            :show-paste="loginBusy"
            :paste-label="$t(accountLoginText.pasteLabelKey)"
            :paste-value="authorizationCode"
            :submit-disabled="loginSubmitting || loginState === 'completing'"
            :labels="accountLoginLabels"
            :logged-in="loginLoggedIn"
            :account-text="loginAccountText"
            :account-detail="loginAccountDetail"
            :model-summary="loginModelSummary"
            :logging-out="loginLoggingOut"
            @start="startLogin"
            @cancel="cancelLogin"
            @refresh="refreshLoginStatus"
            @logout="logoutAccount"
            @switch-account="switchAccount"
            @submit="submitAuthorizationCode"
            @copy="copyAuthorizationUrl"
            :show-open-system="false"
            @open="openAuthorizationUrl"
            @open-system="openAuthorizationUrlInSystemBrowser"
            @update:pasteValue="authorizationCode = $event"
          />
        </template>
      </UsageMethodSection>

      <ProviderChannelsSettings
        v-if="authMode !== 'account'"
        ref="channelManagerRef"
        api-base-type="antigravity"
        :api="channelApi"
        :adapter="antigravityChannelAdapter"
        :list-policy="antigravityPanelProfile.listPolicy"
        :channel-defaults="antigravityPanelProfile.channelDefaults"
        :model-options="modelOptions"
        :session-models="sessionModels"
        :endpoint-models-read-only="true"
        :effort-options="effortOptions"
        :copy="channelCopy"
        :key-apply-url="antigravityPanelProfile.keyApplyUrl"
        @changed="handleProviderChanged"
      >
        <template #fields-extra="{ draft }">
          <ChannelFieldSelect
            :label="$t('agent.thinkingEffort')"
            :model-value="draft.effort"
            :options="effortOptionsForDraft(draft)"
            :placeholder="$t('agent.followSessionDefault')"
            @update:model-value="draft.effort = $event"
          />
          <ChannelFieldSelect
            :label="$t('agent.antigravityDefaultRunMode')"
            :model-value="draft.runMode"
            :options="antigravityPanelProfile.runModes"
            @update:model-value="draft.runMode = $event"
          />
          <div class="setting-group">
            <label class="setting-checkbox">
              <input
                type="checkbox"
                :checked="draft.noProxy !== false"
                @change="draft.noProxy = $event.target.checked"
              />
              <span>{{ $t('agent.antigravityNoProxy') }}</span>
            </label>
          </div>
        </template>
        <template #after-fields="{ draft }">
          <div
            v-if="claudeModelsInChannelDraft(draft).length"
            class="claude-unsupported-hint"
            data-testid="antigravity-claude-unsupported-hint"
          >{{ $t('agent.antigravityClaudeAcpUnsupported', { models: claudeModelsInChannelDraft(draft).join(', ') }) }}</div>
        </template>
      </ProviderChannelsSettings>
    </SettingsPageShell>
  </div>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus'
import ConfirmDialog from '../../agentCommon/components/ConfirmDialog.vue'
import SettingsPageShell from '../../agentCommon/components/SettingsPageShell.vue'
import UsageMethodSection from '../../agentCommon/components/UsageMethodSection.vue'
import AccountLoginSection from '../../agentCommon/components/AccountLoginSection.vue'
import CliEnvironmentSetting from '../../agentCommon/components/CliEnvironmentSetting.vue'
import ProviderChannelsSettings from '../../agentCommon/components/ProviderChannelsSettings.vue'
import ChannelFieldSelect from '../../agentCommon/components/channelFields/ChannelFieldSelect.vue'
import { effortLabelKey } from '../../agentCommon/utils/modelDisplay.mjs'
import { antigravityPanelProfile } from '../panelProfile.mjs'
import { deriveAcpThoughtLevels, getAcpRuntimeSelectors } from '../utils/acpRuntime.mjs'
import { claudeModelsInChannelDraft } from '../utils/modelHints.mjs'
import { antigravityLoginBadge } from '../utils/settingsModel.mjs'
import { antigravityChannelAdapter } from '../utils/channelAdapter.mjs'

const { t } = useI18n()
const confirmDialogRef = ref(null)
const environmentSettingRef = ref(null)
const environmentProfile = antigravityPanelProfile.settings.environment
const confirmEnvironmentAction = options => confirmDialogRef.value?.open(options)
defineProps({ embedded: { type: Boolean, default: false } })
const emit = defineEmits(['providerActivated'])

const usageMethodSetting = antigravityPanelProfile.settings.usageMethod || {}
const usageMethodEnabled = usageMethodSetting.enabled !== false
const defaultAuthMode = usageMethodSetting.defaultAuthMode === 'account' ? 'account' : 'apiKey'
const accountLoginSetting = antigravityPanelProfile.settings.accountLogin || {}
const accountLoginText = {
  titleKey: accountLoginSetting.i18n?.titleKey || 'agent.antigravitySubscriptionLogin',
  hintKey: accountLoginSetting.i18n?.hintKey || 'agent.antigravitySubscriptionHint',
  urlHintKey: accountLoginSetting.i18n?.urlHintKey || 'agent.antigravityLoginUrlHint',
  pasteLabelKey: accountLoginSetting.i18n?.pasteLabelKey || 'agent.antigravityLoginPasteHint',
  successKey: accountLoginSetting.i18n?.successKey || 'agent.antigravityLoginSuccess',
}
const accountLoginLabels = {
  start: 'agent.accountLogin',
  starting: 'agent.loginStarting',
  cancel: 'agent.cbLoginCancel',
  submit: 'agent.submitAuthorization',
  openSystem: 'agent.cbLoginOpenSystem',
  copy: 'agent.cbLoginCopyUrl',
  open: 'agent.cbLoginOpenUrl',
  copyOk: 'agent.cbLoginUrlCopied',
  copyFail: 'agent.cbLoginUrlCopyFailed',
  accountInfo: 'agent.loginAccountInfo',
  logout: 'agent.loginLogout',
  loggingOut: 'agent.loginLoggingOut',
  switchAccount: 'agent.loginSwitchAccount',
  pasteSection: 'agent.loginPasteSection',
  ...(accountLoginSetting.i18n?.labels || {}),
}
const channelCopy = {
  urlLabelKey: 'agent.antigravityBaseUrl',
  urlPlaceholder: 'https://generativelanguage.googleapis.com',
  endpointHintKey: 'agent.geminiEndpointHint',
  urlOptional: true,
  defaultModelPlaceholder: 'agent.modelIdPlaceholder',
}

const showSettings = ref(false)
const authMode = ref(defaultAuthMode)
const channelManagerRef = ref(null)
const channelApi = {
  // 列表/激活/保存仍用公开行（密钥脱敏）；编辑时按同一读取桥显式要完整行以回显真实 Key 与 settingsConfig。
  get: () => window.electronAPI?.antigravityGetProviders?.(),
  getFull: () => window.electronAPI?.antigravityGetProviders?.({ includeSecrets: true }),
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
function localizeEffortOption(option) {
  const id = String(option?.id ?? '').trim()
  return {
    ...option,
    id,
    labelKey: effortLabelKey(id, option?.labelKey || ''),
  }
}
const effortOptions = computed(() => (selectors.value.effort.options.length
  ? selectors.value.effort.options
  : antigravityPanelProfile.fallbackEffortOptions).map(localizeEffortOption))
function effortOptionsForDraft(draft) {
  const targetModel = String(draft?.model || antigravityPanelProfile.channelDefaults.model || '').trim()
  if (targetModel && runtimeCapabilities.value) {
    const perModel = deriveAcpThoughtLevels(runtimeCapabilities.value, targetModel, { url: draft?.url })
    if (perModel.length) return perModel.map(localizeEffortOption)
  }
  return effortOptions.value
}
// 渠道表单里可勾选的型号只来自 CLI 会话实际提供的那份（名称就是 CLI 认的）；拿不到时是空数组，不拿 fallback 冒充。
// 端点返回的清单在表单里只读展示：端点侧的名字（gemini-3.1-pro-preview、带档位后缀的变体名等）在应用的 ACP
// 链路上一个都选不上，CLI 一律回 Unknown model ID（AGY 默认型号查证报告 §2.2），做成可勾选只会让用户踩降级提示。
const sessionModels = computed(() => selectors.value.model.options)

const loginChecking = ref(false)
const loginStarting = ref(false)
const loginSubmitting = ref(false)
const loginLoggingOut = ref(false)
const loginStatus = ref({ status: 'logged_out', loggedIn: false, account: '' })
const loginState = ref('idle')
const loginError = ref('')
const authorizationUrl = ref('')
const authorizationCode = ref('')
const lastLoggedIn = ref(false)
const loginLoggedIn = computed(() => loginStatus.value.loggedIn === true)
const loginBadge = computed(() => antigravityLoginBadge(loginStatus.value))
const loginBusy = computed(() => ['starting', 'url-ready', 'awaiting-code', 'completing'].includes(loginState.value))
const loginAccountText = computed(() => {
  if (!loginLoggedIn.value) return ''
  const account = String(loginStatus.value.account || '').trim()
  return account || t('agent.loginAccountSignedIn')
})
const loginAccountDetail = computed(() => {
  if (!loginLoggedIn.value) return ''
  return t('agent.antigravitySubscriptionLogin')
})
const loginModelSummary = computed(() => {
  if (!loginLoggedIn.value || !loginStatus.value.model) return ''
  return t('agent.cbLoginModel', { model: loginStatus.value.model })
})
const loginWarning = computed(() => {
  if (loginState.value === 'failed' || loginBusy.value) return ''
  if (lastLoggedIn.value && !loginLoggedIn.value) return t('agent.cbLoginExpired')
  return ''
})
let offLoginState = null
let loginPollTimer = null

function stopLoginStatusPolling() {
  if (loginPollTimer) {
    clearInterval(loginPollTimer)
    loginPollTimer = null
  }
}

/** 把主进程带回的 CLI 错误转成可读提示（原始 CLI 原因已脱敏，未知情况原样显示）。 */
function formatLoginError(rawError, fallbackKey = 'agent.loginFailed') {
  const message = String(rawError || '').trim()
  if (/invalid_grant|malformed auth code|token exchange failed|invalid[^\n]*authorization code|authorization code[^\n]*(?:invalid|expired)/i.test(message)) {
    return t('agent.antigravityLoginInvalidCode')
  }
  if (/no authorization code was entered|login cancelled/i.test(message)) {
    return t('agent.antigravityLoginCancelledNoCode')
  }
  return message || t(fallbackKey)
}

function startLoginStatusPolling() {
  if (loginPollTimer) return
  loginPollTimer = setInterval(() => {
    if (!loginBusy.value && !loginStarting.value) {
      stopLoginStatusPolling()
      return
    }
    void refreshLoginStatus()
  }, 2000)
}

/** 登录已确认：结束登录中 UI，清授权链接/授权码并展示已登录状态卡。 */
function markLoginCompleted({ notify = false, stopHost = false } = {}) {
  const wasBusy = loginBusy.value || loginStarting.value
  loginStarting.value = false
  loginState.value = 'logged-in'
  authorizationUrl.value = ''
  authorizationCode.value = ''
  loginError.value = ''
  lastLoggedIn.value = true
  loginStatus.value = { ...loginStatus.value, loggedIn: true, status: 'logged_in' }
  stopLoginStatusPolling()
  if (stopHost && wasBusy) {
    Promise.resolve(window.electronAPI?.antigravityLoginCancel?.()).catch(() => {})
  }
  if (notify && wasBusy) ElMessage.success(t(accountLoginText.successKey))
}

async function loadAuthMode() {
  try {
    const result = await window.electronAPI?.antigravityGetAuthMode?.()
    authMode.value = result?.authMode === 'account' ? 'account' : 'apiKey'
  } catch (_) { authMode.value = defaultAuthMode }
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
    const status = await window.electronAPI?.antigravityGetLoginStatus?.() || { status: 'error', loggedIn: false }
    const wasLoggedIn = loginLoggedIn.value
    loginStatus.value = status
    if (status.loggedIn) {
      if (loginState.value !== 'logged-in' || authorizationUrl.value || authorizationCode.value || loginBusy.value || loginStarting.value) {
        markLoginCompleted({ notify: loginBusy.value || loginStarting.value, stopHost: loginBusy.value })
        if (!wasLoggedIn) emit('providerActivated')
      } else {
        lastLoggedIn.value = true
        stopLoginStatusPolling()
      }
    } else if (loginState.value === 'logged-in') {
      // 主进程确认已登出：回到空闲，由过期/未登录徽标如实展示
      loginState.value = 'idle'
    } else if (!loginBusy.value && status.loginProgress?.state) {
      loginState.value = status.loginProgress.state
      authorizationUrl.value = status.loginProgress.authorizationUrl || ''
      if (loginBusy.value) startLoginStatusPolling()
    }
  } catch (_) {
    loginStatus.value = { status: 'error', loggedIn: false }
  } finally {
    loginChecking.value = false
  }
}

async function performLogout() {
  if (loginLoggingOut.value) return false
  loginLoggingOut.value = true
  loginError.value = ''
  stopLoginStatusPolling()
  try {
    const result = await window.electronAPI?.antigravityLogout?.()
    if (result?.ok === false) {
      loginState.value = 'failed'
      loginError.value = result.reason === 'cli_not_found'
        ? t('agent.antigravityLoginCliNotFound')
        : (result.error || t('agent.loginLogoutFailed'))
      return false
    }
    lastLoggedIn.value = false
    loginState.value = 'idle'
    authorizationUrl.value = ''
    authorizationCode.value = ''
    if (!result?.alreadyLoggedOut) ElMessage.success(t('agent.loginLogoutSuccess'))
    await refreshLoginStatus()
    emit('providerActivated')
    return true
  } catch (error) {
    loginState.value = 'failed'
    loginError.value = String(error?.message || error || t('agent.loginLogoutFailed'))
    return false
  } finally {
    loginLoggingOut.value = false
  }
}

async function logoutAccount() {
  await performLogout()
}

async function switchAccount() {
  if (loginLoggingOut.value || loginStarting.value || loginBusy.value) return
  const loggedOut = await performLogout()
  if (loggedOut) await startLogin()
}

async function startLogin() {
  if (loginBusy.value || loginStarting.value) return
  loginStarting.value = true
  loginError.value = ''
  authorizationCode.value = ''
  authorizationUrl.value = ''
  loginState.value = 'starting'
  startLoginStatusPolling()
  try {
    const result = await window.electronAPI?.antigravityLoginStart?.()
    if (!result?.ok && result?.reason !== 'already_running') {
      loginState.value = 'failed'
      loginError.value = formatLoginError(result?.error || result?.reason)
      stopLoginStatusPolling()
    }
    if (result?.authorizationUrl) authorizationUrl.value = result.authorizationUrl
    if (result?.state) loginState.value = result.state
    if (loginBusy.value) startLoginStatusPolling()
    else if (loginState.value !== 'starting') stopLoginStatusPolling()
  } catch (error) {
    loginState.value = 'failed'
    loginError.value = formatLoginError(error?.message || error)
    stopLoginStatusPolling()
  } finally {
    loginStarting.value = false
  }
}

async function cancelLogin() {
  await window.electronAPI?.antigravityLoginCancel?.().catch?.(() => {})
  loginState.value = 'cancelled'
  authorizationUrl.value = ''
  authorizationCode.value = ''
  stopLoginStatusPolling()
}

async function submitAuthorizationCode(value) {
  const code = String(value ?? authorizationCode.value).trim()
  if (!code || loginSubmitting.value) return
  loginSubmitting.value = true
  loginError.value = ''
  try {
    const result = await window.electronAPI?.antigravityLoginSubmit?.({ value: code })
    if (!result?.ok) throw new Error(result?.error || result?.reason || 'submit failed')
    authorizationCode.value = ''
    loginState.value = 'completing'
  } catch (error) {
    loginError.value = formatLoginError(error?.message || error)
  } finally {
    loginSubmitting.value = false
  }
}

function applyLoginState(data = {}) {
  if (data.state) loginState.value = data.state
  if (data.authorizationUrl) authorizationUrl.value = data.authorizationUrl
  if (data.state === 'logged-in') {
    markLoginCompleted({ notify: true })
    void refreshLoginStatus()
    emit('providerActivated')
  } else if (data.state === 'failed') {
    authorizationUrl.value = ''
    authorizationCode.value = ''
    loginError.value = formatLoginError(data.error || data.reason)
    stopLoginStatusPolling()
  } else if (data.state === 'cancelled') {
    authorizationUrl.value = ''
    authorizationCode.value = ''
    stopLoginStatusPolling()
  } else if (data.authorizationUrl) {
    startLoginStatusPolling()
  }
}

function openCliGuide() {
  window.electronAPI?.openExternalWindow?.('https://antigravity.google/docs/cli/reference')
}

// 默认走系统浏览器：Google 会拒绝 Electron 内置浏览器 UA（"Your browser is not supported anymore"），
// 系统浏览器既能正常完成 OAuth，也直接复用用户已登录的 Google 账号（由浏览器自身记住登录态）。
// 不自动弹任何窗口：登录开始后由用户点击“打开授权页（系统浏览器，推荐）”。
function openAuthorizationUrl(urlOverride = '') {
  const url = typeof urlOverride === 'string' && urlOverride ? urlOverride : authorizationUrl.value
  if (!url) return
  window.electronAPI?.openExternalWindow?.(url)
}

function openAuthorizationUrlInSystemBrowser() {
  if (authorizationUrl.value) window.electronAPI?.openExternalWindow?.(authorizationUrl.value)
}

let lastCopyFeedbackAt = 0
async function copyAuthorizationUrl() {
  const now = Date.now()
  if (now - lastCopyFeedbackAt < 600) return
  lastCopyFeedbackAt = now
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
onBeforeUnmount(() => {
  if (typeof offLoginState === 'function') offLoginState()
  stopLoginStatusPolling()
})
defineExpose({ openSettings, loadRuntimeCapabilities })
</script>

<style lang="scss" scoped>
@use '../../agentCommon/styles/settings-page' as sp;
@use '../../agentCommon/styles/settings-env';

/* 卡片、分区块、账号登录行、渠道列表/表单都来自公共件；这里只放 AGY 专属字段与指南链接。 */
:deep(.usage-method-section .theme-options--lead) { margin-left: 0; }

.setting-group {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.setting-checkbox {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 20px;
  font-size: 12px;
  color: var(--cc-text-secondary);
  cursor: pointer;
  user-select: none;
}
.setting-checkbox input {
  width: 14px;
  height: 14px;
  margin: 0;
  flex-shrink: 0;
  accent-color: var(--cc-primary);
  cursor: pointer;
}

.claude-unsupported-hint {
  margin-top: 6px;
  padding: 6px 8px;
  border: 1px solid var(--cc-warning-border);
  border-radius: 6px;
  background: var(--cc-warning-bg);
  color: var(--cc-warning);
  font-size: 12px;
  line-height: 1.45;
  overflow-wrap: anywhere;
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
