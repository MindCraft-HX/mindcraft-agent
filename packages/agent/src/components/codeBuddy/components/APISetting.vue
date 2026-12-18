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
          />
        </section>

        <!-- 使用方式：账号登录或 API Key 渠道 -->
        <section class="settings-section">
          <div class="settings-section-title">{{ $t('agent.usageMethod') }}</div>
          <div class="theme-options theme-options--lead">
            <button type="button" class="theme-option" :class="{ active: authMode === 'account' }" @click="switchAuthMode('account')">{{ $t('agent.accountLogin') }}</button>
            <button type="button" class="theme-option" :class="{ active: authMode === 'apiKey' }" @click="switchAuthMode('apiKey')">{{ $t('agent.apiKeyChannels') }}</button>
          </div>

          <template v-if="authMode === 'account'">
            <div class="theme-row account-row cb-login-row">
              <span class="theme-label account-title">{{ $t('agent.cbLoginTitle') }}</span>
              <div class="account-area cb-login-area">
                <span class="env-item" :class="loginBadgeClass"><span class="env-dot"></span>{{ loginBadgeText }}</span>
                <!-- Same gate as the "signed in" badge (computeLoginBadge: official): the CLI reports an
                     internal default model even when signed out, so never print it as a bare token. -->
                <span v-if="loginStatus.official && loginStatus.model" class="cb-login-model">{{ $t('agent.cbLoginModel', { model: loginStatus.model }) }}</span>
                <button v-if="!isBusyLoginState(loginState)" type="button" class="account-btn" :disabled="loginStarting" @click="startLogin">{{ loginStarting ? $t('agent.cbLoginStarting') : $t('agent.cbLoginStart') }}</button>
                <button v-else type="button" class="account-btn secondary" @click="cancelLogin">{{ $t('agent.cbLoginCancel') }}</button>
                <button type="button" class="env-refresh-btn" @click="refreshLoginStatus" :title="$t('settings.redetect')">↻</button>
              </div>
            </div>
            <div class="account-hint">{{ $t('agent.cbLoginHint') }}</div>
            <div v-if="loginState === 'url-ready' && authorizationUrl" class="cb-login-url-card">
              <div class="cb-login-url-hint">{{ $t('agent.cbLoginUrlHint') }}</div>
              <div class="cb-login-url" :title="authorizationUrl" @click="copyAuthUrl">{{ authorizationUrl }}</div>
              <div class="cb-login-actions">
                <button type="button" class="env-path-btn save" @click="openAuthUrl">{{ $t('agent.cbLoginOpenUrl') }}</button>
                <button type="button" class="env-path-btn" @click="copyAuthUrl">{{ $t('agent.cbLoginCopyUrl') }}</button>
                <button type="button" class="env-path-btn" @click="openAuthUrlInSystemBrowser">{{ $t('agent.cbLoginOpenSystem') }}</button>
              </div>
            </div>
            <div v-else-if="loginState === 'starting' || loginState === 'negotiating'" class="cb-login-hint">
              <span class="env-spinner"></span>{{ $t('agent.cbLoginWaitingCli') }}
            </div>
            <div v-else-if="loginState === 'failed'" class="cb-login-hint cb-login-hint-err">
              {{ loginError || $t('agent.cbLoginFailed') }}
            </div>
            <div v-else-if="loginNeedsReauth" class="cb-login-hint cb-login-hint-warn">
              {{ $t('agent.cbLoginExpired') }}
            </div>
          </template>
        </section>

        <ProviderChannelsSettings
          v-if="authMode !== 'account'"
          ref="channelManagerRef"
          kind="codebuddy"
          :api="channelApi"
          :model-options="availableModels"
          :api-formats="codeBuddyPanelProfile.channel.apiFormats"
          :effort-options="codeBuddyPanelProfile.effort.options"
          :effort-note="$t(codeBuddyPanelProfile.effort.apiKeyModeNote)"
          @changed="handleProviderChanged"
        />
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, onBeforeUnmount, nextTick } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus'
import ConfirmDialog from '../../agentCommon/components/ConfirmDialog.vue'
import CliEnvironmentSetting from '../../agentCommon/components/CliEnvironmentSetting.vue'
import ProviderChannelsSettings from '../../agentCommon/components/ProviderChannelsSettings.vue'
import { codeBuddyPanelProfile } from '../panelProfile.mjs'
import {
  computeLoginBadge,
  computeLoginFailureText,
  computeLoginNeedsReauth,
  isBusyLoginState,
  normalizeLoginStateEvent,
  resolveAlreadyRunningLoginState,
  resolveLoginStateAfterExit,
} from '../utils/loginStatusModel.mjs'

const { t } = useI18n()
const confirmDialogRef = ref(null)
const environmentSettingRef = ref(null)
const environmentProfile = codeBuddyPanelProfile.settings.environment
const confirmEnvironmentAction = options => confirmDialogRef.value?.open(options)

defineProps({ embedded: { type: Boolean, default: false } })
const emit = defineEmits(['providerActivated'])

const showSettings = ref(false)
const authMode = ref('account')
const channelManagerRef = ref(null)
const channelApi = {
  get: () => window.electronAPI?.codebuddyGetProviders?.(),
  set: payload => window.electronAPI?.codebuddySetProviders?.(payload),
  activate: payload => window.electronAPI?.codebuddyActivateProvider?.(payload),
  probe: payload => window.electronAPI?.codebuddyProbeChannel?.(payload),
}
/** Model names the CLI reports; offered as input suggestions for a channel's default model. */
const availableModels = ref([])

async function loadAuthMode() {
  try {
    const result = await window.electronAPI?.codebuddyGetAuthMode?.()
    authMode.value = result?.authMode === 'apiKey' ? 'apiKey' : 'account'
  } catch (_) { authMode.value = 'account' }
  if (authMode.value === 'apiKey') {
    await nextTick()
    await channelManagerRef.value?.loadProviders?.()
  } else await refreshLoginStatus()
}

async function switchAuthMode(mode) {
  const next = mode === 'apiKey' ? 'apiKey' : 'account'
  if (next === authMode.value) return
  const result = await window.electronAPI?.codebuddySetAuthMode?.({ authMode: next })
  if (result?.ok === false) {
    ElMessage.error(result.error || t('settings.saveFailed'))
    return
  }
  authMode.value = next
  if (next === 'apiKey') {
    await nextTick()
    await channelManagerRef.value?.loadProviders?.()
  } else await refreshLoginStatus()
  emit('providerActivated')
}

function handleProviderChanged() {
  authMode.value = 'apiKey'
  emit('providerActivated')
}

function openSettings() {
  showSettings.value = true
  environmentSettingRef.value?.open()
  void loadAuthMode()
  void loadModels()
}

function closeSettings() {
  showSettings.value = false
}

// ── In-App Login（托管 CLI 登录进程；授权 URL 应用内渲染） ──

// LOGIN_HOST_STATES 同构：idle/starting/negotiating/url-ready/logged-in/cancelled/failed/exited
const loginState = ref('idle')
const authorizationUrl = ref('')
const loginStarting = ref(false)
const loginError = ref('')
const loginStatus = ref({ hasStorage: false, cliFound: false, official: false, apiKeySource: '', model: '' })
const lastTerminalState = ref('')

const loginNeedsReauth = computed(() => computeLoginNeedsReauth({
  lastTerminalState: lastTerminalState.value,
  official: loginStatus.value.official,
  hasApiKey: Boolean(loginStatus.value.hasApiKey),
}))
const loginBadgeClass = computed(() => computeLoginBadge({
  official: loginStatus.value.official,
  hasApiKey: Boolean(loginStatus.value.hasApiKey),
}).cls)
const loginBadgeText = computed(() => t(computeLoginBadge({
  official: loginStatus.value.official,
  hasApiKey: Boolean(loginStatus.value.hasApiKey),
}).textKey))

let _offLoginState = null

/**
 * LOGIN_STATE 推送 → 界面状态。
 * exited 只是终态之后 pty 回收完毕的清理态：失败原因必须留在界面上，直到用户下次操作
 *（修复前：failed 之后紧跟 exited，界面立刻被顶回空闲，用户看不到为什么失败）。
 */
function applyLoginStateEvent(data = {}) {
  const evt = normalizeLoginStateEvent(data)
  if (!evt) return
  const { state, authorizationUrl: url, error, reason } = evt
  if (state === 'exited') {
    loginStarting.value = false
    loginState.value = resolveLoginStateAfterExit(loginState.value)
    return
  }
  loginState.value = state
  if (state === 'url-ready' && url) authorizationUrl.value = url
  if (state === 'logged-in') {
    lastTerminalState.value = 'logged-in'
    authorizationUrl.value = ''
    loginError.value = ''
    loginStarting.value = false
    ElMessage.success(t('agent.cbLoginSuccess'))
    void refreshLoginStatus()
    emit('providerActivated')
  } else if (state === 'failed') {
    lastTerminalState.value = 'failed'
    authorizationUrl.value = ''
    loginError.value = computeLoginFailureText({ reason, error, t })
    loginStarting.value = false
  } else if (state === 'cancelled') {
    loginStarting.value = false
    authorizationUrl.value = ''
  }
}

onMounted(() => {
  _offLoginState = window.electronAPI?.onCodebuddyLoginState?.(applyLoginStateEvent)
})
onBeforeUnmount(() => {
  // preload 返回解绑函数（D9）；旧形态（返回 ipcRenderer 对象）时不是函数，不调用
  if (typeof _offLoginState === 'function') _offLoginState()
  _offLoginState = null
})

async function startLogin() {
  if (loginStarting.value) return
  loginStarting.value = true
  loginError.value = ''
  loginState.value = 'starting'
  authorizationUrl.value = ''
  try {
    const result = await window.electronAPI?.codebuddyLoginStart?.()
    if (!result?.ok) {
      const reason = String(result?.reason || '')
      loginStarting.value = false
      if (reason === 'already_running') {
        // 登录已在进行（登录中重开设置页）：按主进程带回的进度恢复界面，
        // 授权 URL 卡片不丢（上线前审查 P3-7）
        const progress = resolveAlreadyRunningLoginState(result)
        loginState.value = progress.state
        if (progress.state === 'url-ready') authorizationUrl.value = progress.authorizationUrl
        return
      }
      // 主进程如实给出失败原因（pty 拉不起来等）：不再一律显示「登录失败」
      loginState.value = 'failed'
      loginError.value = reason === 'cli_not_found'
        ? t('agent.cbLoginCliNotFound')
        : computeLoginFailureText({ reason: result?.failureReason, error: result?.error, t })
    }
    // ok → 后续状态经 LOGIN_STATE 推送驱动
  } catch (e) {
    loginStarting.value = false
    loginState.value = 'failed'
    loginError.value = computeLoginFailureText({ error: e?.message || String(e), t })
  }
}

async function cancelLogin() {
  try { await window.electronAPI?.codebuddyLoginCancel?.() } catch (_) {}
  loginStarting.value = false
  authorizationUrl.value = ''
  loginState.value = 'idle'
}

async function refreshLoginStatus() {
  try {
    const status = await window.electronAPI?.codebuddyLoginGetStatus?.()
    if (status) loginStatus.value = status
    if (status?.official) lastTerminalState.value = 'logged-in'
    restoreInProgressLogin(status?.loginProgress)
  } catch (_) {}
}

/**
 * 登录进行中关掉又重开设置页（上线前审查 P3-7）：设置页实例是重建的，内存里的登录状态
 * 全丢。按主进程带回的进度恢复界面——授权 URL 卡片不丢，不必取消后重来。
 */
function restoreInProgressLogin(progress) {
  // 本实例已在跟踪这次登录（或用户刚点了登录按钮）：不覆盖
  if (loginStarting.value || isBusyLoginState(loginState.value)) return
  const restored = resolveAlreadyRunningLoginState(progress)
  if (!isBusyLoginState(restored.state)) return
  loginState.value = restored.state
  authorizationUrl.value = restored.authorizationUrl
}

async function copyAuthUrl() {
  try {
    await navigator.clipboard.writeText(authorizationUrl.value || '')
    ElMessage.success(t('agent.cbLoginUrlCopied'))
  } catch (_) {
    ElMessage.error(t('agent.cbLoginUrlCopyFailed'))
  }
}

async function openAuthUrl() {
  if (!authorizationUrl.value) return
  // A.6 定案：优先应用内授权窗口（白名单域）；被拒或不可用时回退系统浏览器
  let result = null
  try {
    result = await window.electronAPI?.codebuddyOpenAuthWindow?.(authorizationUrl.value)
  } catch (_) {}
  if (!result?.ok) {
    window.electronAPI?.openExternalWindow?.(authorizationUrl.value)
  }
}

function openAuthUrlInSystemBrowser() {
  // 应用内窗口页面走不通时的一键改道：直接走系统默认浏览器
  if (authorizationUrl.value) {
    window.electronAPI?.openExternalWindow?.(authorizationUrl.value)
  }
}

async function loadModels() {
  try {
    const res = await window.electronAPI?.codebuddyListAvailableModels?.()
    availableModels.value = Array.isArray(res?.models) ? res.models : []
  } catch (_) {
    availableModels.value = []
  }
}

defineExpose({ openSettings })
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
