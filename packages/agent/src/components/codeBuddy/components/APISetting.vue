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

      <!-- 使用方式：账号登录或 API Key 渠道 -->
      <UsageMethodSection
        :enabled="usageMethodEnabled"
        :model-value="authMode"
        @change="switchAuthMode"
      >
        <template #account>
          <AccountLoginSection
            :title="$t(accountLoginText.titleKey)"
            :badge-class="loginBadgeClass"
            :badge-text="loginBadgeText"
            :model-text="loginModelText"
            :hint="$t(accountLoginText.hintKey)"
            :busy="loginBusy"
            :starting="loginStarting"
            :error="loginErrorText"
            :warning="loginWarningText"
            :url="loginUrl"
            :url-hint="$t(accountLoginText.urlHintKey)"
            :labels="accountLoginLabels"
            :logged-in="loginLoggedIn"
            :account-text="loginAccountText"
            :account-detail="loginAccountDetail"
            :model-summary="loginModelSummary"
            :logging-out="loginLoggingOut"
            :refreshing="loginRefreshing"
            :account-action="accountAction"
            @action="openAccountAction"
            @start="startLogin"
            @cancel="cancelLogin"
            @refresh="refreshLoginStatus"
            @logout="logoutAccount"
            @switch-account="switchAccount"
            @copy="copyAuthUrl"
            @open="openAuthUrl"
            @open-system="openAuthUrlInSystemBrowser"
          >
            <template #footer>
              <div v-if="loginWaiting" class="cb-login-hint">
                <span class="env-spinner"></span>{{ $t('agent.cbLoginWaitingCli') }}
              </div>
            </template>
          </AccountLoginSection>
        </template>
      </UsageMethodSection>

      <!-- 选项：上下文窗口（全局，账号 / API Key 模式共用） -->
      <SettingsOptionsSection>
        <div class="theme-row">
          <span class="theme-label">{{ $t('agent.cbContextWindow') }}</span>
          <div class="theme-options">
            <select
              class="settings-select context-window-mode"
              :value="contextWindowMode"
              data-testid="cb-context-window-mode"
              @change="onContextWindowModeChange($event.target.value)"
            >
              <option value="auto">{{ $t('agent.cbContextWindowModeAuto') }}</option>
              <option value="default">{{ $t('agent.cbContextWindowModeDefault') }}</option>
              <option value="max">{{ $t('agent.cbContextWindowModeMax') }}</option>
              <option value="custom">{{ $t('agent.cbContextWindowModeCustom') }}</option>
            </select>
            <input
              v-if="contextWindowMode === 'custom'"
              class="settings-input context-window-input"
              type="number"
              :min="contextWindowMin"
              :max="contextWindowMax"
              step="1000"
              v-model="contextWindowTokens"
              :placeholder="$t('agent.cbContextWindowPlaceholder')"
              data-testid="cb-context-window-input"
              @input="markContextWindowDirty"
              @keyup.enter="saveContextWindow(true)"
              @blur="saveContextWindow()"
            />
            <button
              type="button"
              class="env-path-btn save cw-save"
              :disabled="contextWindowSaving"
              data-testid="cb-context-window-save"
              :title="$t('common.save')"
              @click="saveContextWindow(true)"
            >{{ $t('common.save') }}</button>
          </div>
        </div>
        <div class="settings-section-note context-window-hint">
          {{ $t('agent.cbContextWindowHint', { min: contextWindowMin, max: contextWindowMax }) }}
        </div>
        <div v-if="contextWindowError" class="context-window-error" data-testid="cb-context-window-error">
          {{ contextWindowError }}
        </div>
      </SettingsOptionsSection>

      <ProviderChannelsSettings
        v-if="authMode !== 'account'"
        ref="channelManagerRef"
        api-base-type="codebuddy"
        :api="channelApi"
        :adapter="codebuddyChannelAdapter"
        :list-policy="codeBuddyPanelProfile.listPolicy"
        :channel-defaults="codeBuddyPanelProfile.channelDefaults"
        :model-options="availableModels"
        :api-formats="codeBuddyPanelProfile.channel.apiFormats"
        :key-apply-url="codeBuddyPanelProfile.keyApplyUrl"
        :copy="channelCopy"
        @changed="handleProviderChanged"
      >
        <template #fields-extra="{ draft }">
          <div class="setting-group">
            <label class="setting-label">{{ $t('agent.thinkingEffort') }}</label>
            <div
              v-if="showsEffortNote(draft.api)"
              class="setting-tip"
              data-testid="channel-effort-note"
            >{{ $t(codeBuddyPanelProfile.effort.apiKeyModeNote) }}</div>
            <ChannelFieldSelect
              v-else
              :model-value="draft.effort"
              :options="effortOptions"
              :placeholder="$t('agent.followSessionDefault')"
              @update:model-value="draft.effort = $event"
            />
          </div>
          <ChannelFieldSelect
            :label="$t('agent.cbDefaultRunMode')"
            :model-value="draft.permissionMode"
            :options="permissionOptions"
            @update:model-value="draft.permissionMode = $event"
          />
        </template>
      </ProviderChannelsSettings>
    </SettingsPageShell>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, onBeforeUnmount, nextTick } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus'
import ConfirmDialog from '../../agentCommon/components/ConfirmDialog.vue'
import SettingsPageShell from '../../agentCommon/components/SettingsPageShell.vue'
import UsageMethodSection from '../../agentCommon/components/UsageMethodSection.vue'
import SettingsOptionsSection from '../../agentCommon/components/SettingsOptionsSection.vue'
import AccountLoginSection from '../../agentCommon/components/AccountLoginSection.vue'
import CliEnvironmentSetting from '../../agentCommon/components/CliEnvironmentSetting.vue'
import ProviderChannelsSettings from '../../agentCommon/components/ProviderChannelsSettings.vue'
import ChannelFieldSelect from '../../agentCommon/components/channelFields/ChannelFieldSelect.vue'
import { effortLabelKey } from '../../agentCommon/utils/modelDisplay.mjs'
import { codeBuddyPanelProfile } from '../panelProfile.mjs'
import { codebuddyChannelAdapter } from '../utils/channelAdapter.mjs'
import {
  computeLoginBadge,
  computeLoginFailureText,
  computeLoginNeedsReauth,
  isBusyLoginState,
  normalizeLoginStateEvent,
  reconcileLoginFromStatus,
  resolveAlreadyRunningLoginState,
  resolveLoginStateAfterExit,
} from '../utils/loginStatusModel.mjs'

const { t } = useI18n()
const confirmDialogRef = ref(null)
const environmentSettingRef = ref(null)
const environmentProfile = codeBuddyPanelProfile.settings.environment
const confirmEnvironmentAction = options => confirmDialogRef.value?.open(options)

const usageMethodSetting = codeBuddyPanelProfile.settings.usageMethod || {}
const usageMethodEnabled = usageMethodSetting.enabled === true
const defaultAuthMode = codeBuddyPanelProfile.channelDefaults?.defaultAuthMode === 'apiKey' ? 'apiKey' : 'account'
const accountLoginSetting = codeBuddyPanelProfile.settings.accountLogin || {}
const accountLoginText = {
  titleKey: accountLoginSetting.i18n?.titleKey || 'agent.cbLoginTitle',
  hintKey: accountLoginSetting.i18n?.hintKey || 'agent.cbLoginHint',
  urlHintKey: accountLoginSetting.i18n?.urlHintKey || 'agent.cbLoginUrlHint',
  successKey: accountLoginSetting.i18n?.successKey || 'agent.cbLoginSuccess',
}
const accountLoginLabels = {
  start: 'agent.cbLoginStart',
  starting: 'agent.cbLoginStarting',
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
// 账号卡的可配置扩展动作（由 profile 声明 labelKey/hintKey/url，组件只负责渲染与转发点击）。
const accountAction = (() => {
  const action = accountLoginSetting.officialAction
  if (!action || typeof action !== 'object') return null
  const url = String(action.url || '').trim()
  const labelKey = String(action.labelKey || '').trim()
  if (!url || !labelKey) return null
  return {
    id: String(action.id || 'official'),
    labelKey,
    hintKey: String(action.hintKey || ''),
    testId: String(action.testId || 'account-login-action'),
    url,
  }
})()

/** 官方积分/套餐入口：仅用系统浏览器打开官方页面；打不开时提示错误，不崩溃。 */
function openAccountAction(action = accountAction) {
  const url = String(action?.url || '').trim()
  if (!url) return
  try {
    if (!/^https?:\/\//i.test(url)) throw new Error('invalid external url')
    const api = window.electronAPI
    const open = api && api.openExternalWindow
    if (typeof open !== 'function') throw new Error('openExternalWindow unavailable')
    const result = open(url)
    if (result && typeof result.then === 'function') {
      Promise.resolve(result).then((res) => {
        if (res && res.ok === false) throw new Error(res.error || 'open_failed')
      }).catch(() => {
        ElMessage.error(t('agent.cbCreditsOpenFailed'))
      })
    } else if (result && result.ok === false) {
      throw new Error(result.error || 'open_failed')
    }
  } catch (_) {
    ElMessage.error(t('agent.cbCreditsOpenFailed'))
  }
}

const channelCopy = {
  urlLabelKey: 'agent.cbBaseUrl',
  requireUrl: true,
}
const effortOptions = codeBuddyPanelProfile.effort.options.map(option => ({
  ...option,
  labelKey: option.labelKey || effortLabelKey(option.id),
}))
const permissionOptions = [
  { id: 'readonly', labelKey: 'agent.runModeReadonly' },
  { id: 'auto', labelKey: 'agent.runModeAuto' },
]

function showsEffortNote(api) {
  if (!codeBuddyPanelProfile.effort.apiKeyModeNote) return false
  const value = String(api || '').trim()
  return value !== 'openai-responses' && value !== 'responses'
}

defineProps({ embedded: { type: Boolean, default: false } })
const emit = defineEmits(['providerActivated'])

const showSettings = ref(false)
const authMode = ref(defaultAuthMode)
const channelManagerRef = ref(null)
const channelApi = {
  // 列表/激活/保存仍用公开行（密钥脱敏）；编辑时按同一读取桥显式要完整行以回显真实 Key 与 settingsConfig。
  get: () => window.electronAPI?.codebuddyGetProviders?.(),
  getFull: () => window.electronAPI?.codebuddyGetProviders?.({ includeSecrets: true }),
  set: payload => window.electronAPI?.codebuddySetProviders?.(payload),
  activate: payload => window.electronAPI?.codebuddyActivateProvider?.(payload),
  probe: payload => window.electronAPI?.codebuddyProbeChannel?.(payload),
}
/** Model names the CLI reports; offered as input suggestions for a channel's default model. */
const availableModels = ref([])

async function loadAuthMode() {
  try {
    const result = await window.electronAPI?.codebuddyGetAuthMode?.()
    authMode.value = result?.authMode === 'apiKey'
      ? 'apiKey'
      : (result?.authMode === 'account' ? 'account' : defaultAuthMode)
  } catch (_) { authMode.value = defaultAuthMode }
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
  void loadContextWindow()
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
const loginStatus = ref({
  hasStorage: false, cliFound: false, official: false, loggedIn: false,
  apiKeySource: '', model: '', account: { name: '', id: '' },
  credentialStatus: '', modelCount: 0, freeModelCount: 0,
})
const lastTerminalState = ref('')
const loginLoggingOut = ref(false)
const loginRefreshing = ref(false)

const loginLoggedIn = computed(() => loginStatus.value.loggedIn === true || loginStatus.value.official === true)
const loginNeedsReauth = computed(() => computeLoginNeedsReauth({
  lastTerminalState: lastTerminalState.value,
  official: loginStatus.value.official || loginLoggedIn.value,
  hasApiKey: Boolean(loginStatus.value.hasApiKey),
}))
const loginBadgeClass = computed(() => computeLoginBadge({
  official: loginStatus.value.official || loginLoggedIn.value,
  hasApiKey: Boolean(loginStatus.value.hasApiKey),
}).cls)
const loginBadgeText = computed(() => t(computeLoginBadge({
  official: loginStatus.value.official || loginLoggedIn.value,
  hasApiKey: Boolean(loginStatus.value.hasApiKey),
}).textKey))
const loginModelText = computed(() => (
  loginLoggedIn.value && loginStatus.value.model
    ? t('agent.cbLoginModel', { model: loginStatus.value.model })
    : ''
))
// 登录状态卡片：账号名拿不到时明确显示“已登录”，脱敏账号 ID 放在详情里（CLI 本地目录不提供昵称/邮箱）。
const loginAccountText = computed(() => {
  if (!loginLoggedIn.value) return ''
  const account = loginStatus.value.account || {}
  return account.name || t('agent.loginAccountSignedIn')
})
const loginAccountDetail = computed(() => {
  if (!loginLoggedIn.value) return ''
  const account = loginStatus.value.account || {}
  if (account.id) return t('agent.loginAccountId', { id: account.id })
  if (loginStatus.value.credentialStatus === 'missing') return t('agent.loginCredentialMissing')
  return ''
})
const loginModelSummary = computed(() => {
  if (!loginLoggedIn.value) return ''
  const count = Number(loginStatus.value.modelCount) || 0
  if (count <= 0) return ''
  const free = Number(loginStatus.value.freeModelCount) || 0
  return free > 0
    ? t('agent.loginModelSummaryFree', { count, free })
    : t('agent.loginModelSummary', { count })
})
const loginBusy = computed(() => isBusyLoginState(loginState.value))
const loginWaiting = computed(() => loginState.value === 'starting' || loginState.value === 'negotiating')
const loginUrl = computed(() => (loginState.value === 'url-ready' ? authorizationUrl.value : ''))
const loginErrorText = computed(() => (
  loginState.value === 'failed' ? (loginError.value || t('agent.cbLoginFailed')) : ''
))
const loginWarningText = computed(() => {
  if (loginState.value === 'failed') return ''
  if (loginNeedsReauth.value) return t('agent.cbLoginExpired')
  if (loginLoggedIn.value && loginStatus.value.credentialStatus === 'missing') return t('agent.loginCredentialMissing')
  return ''
})

let _offLoginState = null
let loginPollTimer = null

function stopLoginStatusPolling() {
  if (loginPollTimer) {
    clearInterval(loginPollTimer)
    loginPollTimer = null
  }
}

/**
 * 登录进行中的兜底同步：主进程 LOGIN_STATE 事件可能丢失/迟到（例如真实 CLI 只写凭据
 * 文件、进程不退出），按只读登录状态周期对账，确认已登录后立刻结束登录中 UI。
 */
function startLoginStatusPolling() {
  if (loginPollTimer) return
  loginPollTimer = setInterval(() => {
    if (!isBusyLoginState(loginState.value) && !loginStarting.value) {
      stopLoginStatusPolling()
      return
    }
    void refreshLoginStatus()
  }, 1500)
}

/** 已确认登录成功：统一清掉登录中 UI（取消按钮/进度/授权链接），显示已登录状态卡。 */
function markLoginCompleted({ notify = false } = {}) {
  const wasBusy = isBusyLoginState(loginState.value) || loginStarting.value
  loginStarting.value = false
  loginState.value = 'logged-in'
  authorizationUrl.value = ''
  loginError.value = ''
  lastTerminalState.value = 'logged-in'
  loginStatus.value = {
    ...loginStatus.value,
    loggedIn: true,
    official: true,
    status: 'logged_in',
  }
  stopLoginStatusPolling()
  if (notify && wasBusy) ElMessage.success(t(accountLoginText.successKey))
}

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
    if (!isBusyLoginState(loginState.value)) stopLoginStatusPolling()
    return
  }
  if (state === 'logged-in') {
    markLoginCompleted({ notify: true })
    void refreshLoginStatus()
    emit('providerActivated')
    return
  }
  loginState.value = state
  if (state === 'url-ready' && url) {
    authorizationUrl.value = url
    startLoginStatusPolling()
  }
  if (state === 'failed') {
    lastTerminalState.value = 'failed'
    authorizationUrl.value = ''
    loginError.value = computeLoginFailureText({ reason, error, t })
    loginStarting.value = false
    stopLoginStatusPolling()
  } else if (state === 'cancelled') {
    loginStarting.value = false
    authorizationUrl.value = ''
    stopLoginStatusPolling()
  }
}

// ── 上下文窗口（全局；auto 省略参数，default/max/自定义 tokens 透传 --context-window） ──

const contextWindowMin = ref(32000)
const contextWindowMax = ref(2000000)
const contextWindowMode = ref('auto')
const contextWindowTokens = ref('')
const contextWindowSaving = ref(false)
const contextWindowError = ref('')
let contextWindowRestoring = false
let contextWindowPristine = true

async function loadContextWindow() {
  try {
    const info = await window.electronAPI?.codebuddyGetContextWindow?.()
    contextWindowRestoring = true
    if (Number.isFinite(info?.min) && info.min > 0) contextWindowMin.value = info.min
    if (Number.isFinite(info?.max) && info.max > 0) contextWindowMax.value = info.max
    const mode = ['auto', 'default', 'max', 'custom'].includes(info?.mode) ? info.mode : 'auto'
    contextWindowMode.value = mode
    contextWindowTokens.value = mode === 'custom'
      ? String(info?.tokens > 0 ? info.tokens : (info?.value || ''))
      : ''
    contextWindowError.value = ''
    contextWindowPristine = true
  } catch (_) {
  } finally {
    contextWindowRestoring = false
  }
}

function markContextWindowDirty() {
  if (!contextWindowRestoring) contextWindowPristine = false
}

function contextWindowInvalidText() {
  return t('agent.cbContextWindowInvalid', { min: contextWindowMin.value, max: contextWindowMax.value })
}

function onContextWindowModeChange(rawMode) {
  const mode = ['auto', 'default', 'max', 'custom'].includes(rawMode) ? rawMode : 'auto'
  contextWindowMode.value = mode
  contextWindowError.value = ''
  if (mode !== 'custom') contextWindowTokens.value = ''
  contextWindowPristine = mode === 'custom'
  if (mode !== 'custom') void saveContextWindow(true)
}

async function saveContextWindow(force = false) {
  if (contextWindowSaving.value || contextWindowRestoring) return
  if (!force && contextWindowPristine) return
  const mode = contextWindowMode.value
  let payload = mode
  if (mode === 'custom') {
    const raw = String(contextWindowTokens.value ?? '').trim()
    const value = /^\d+$/.test(raw) ? Number(raw) : NaN
    if (!Number.isSafeInteger(value) || value < contextWindowMin.value || value > contextWindowMax.value) {
      contextWindowError.value = contextWindowInvalidText()
      ElMessage.warning(contextWindowError.value)
      return
    }
    payload = value
  }
  const setContextWindow = window.electronAPI?.codebuddySetContextWindow
  if (typeof setContextWindow !== 'function') {
    contextWindowError.value = t('agent.cbContextWindowSaveFailed')
    ElMessage.error(contextWindowError.value)
    return
  }
  contextWindowSaving.value = true
  try {
    const result = await setContextWindow(payload)
    if (!result?.ok) {
      contextWindowError.value = result?.error === 'range' || result?.error === 'invalid'
        ? contextWindowInvalidText()
        : t('agent.cbContextWindowSaveFailed')
      ElMessage.error(contextWindowError.value)
      return
    }
    contextWindowError.value = ''
    ElMessage.success(mode === 'auto'
      ? t('agent.cbContextWindowAutoSaved')
      : t('agent.cbContextWindowSaved'))
    await loadContextWindow()
  } catch (_) {
    contextWindowError.value = t('agent.cbContextWindowSaveFailed')
    ElMessage.error(contextWindowError.value)
  } finally {
    contextWindowSaving.value = false
  }
}

onMounted(() => {
  _offLoginState = window.electronAPI?.onCodebuddyLoginState?.(applyLoginStateEvent)
  void loadContextWindow()
})
onBeforeUnmount(() => {
  // preload 返回解绑函数（D9）；旧形态（返回 ipcRenderer 对象）时不是函数，不调用
  if (typeof _offLoginState === 'function') _offLoginState()
  _offLoginState = null
  stopLoginStatusPolling()
})

async function startLogin() {
  if (loginStarting.value) return
  loginStarting.value = true
  loginError.value = ''
  loginState.value = 'starting'
  authorizationUrl.value = ''
  startLoginStatusPolling()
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
        if (isBusyLoginState(progress.state)) startLoginStatusPolling()
        else stopLoginStatusPolling()
        return
      }
      // 主进程如实给出失败原因（pty 拉不起来等）：不再一律显示「登录失败」
      loginState.value = 'failed'
      loginError.value = reason === 'cli_not_found'
        ? t('agent.cbLoginCliNotFound')
        : computeLoginFailureText({ reason: result?.failureReason, error: result?.error, t })
      stopLoginStatusPolling()
    }
    // ok → 后续状态经 LOGIN_STATE 推送驱动
  } catch (e) {
    loginStarting.value = false
    loginState.value = 'failed'
    loginError.value = computeLoginFailureText({ error: e?.message || String(e), t })
    stopLoginStatusPolling()
  }
}

async function cancelLogin() {
  try { await window.electronAPI?.codebuddyLoginCancel?.() } catch (_) {}
  loginStarting.value = false
  authorizationUrl.value = ''
  loginState.value = 'idle'
  stopLoginStatusPolling()
}

async function refreshLoginStatus() {
  loginRefreshing.value = true
  try {
    const status = await window.electronAPI?.codebuddyLoginGetStatus?.()
    if (status) loginStatus.value = status
    const reconciled = reconcileLoginFromStatus(status, loginState.value)
    if (reconciled.loggedIn) {
      // 状态已确认登录成功：结束登录中 UI（即使 LOGIN_STATE 事件还没到/丢了）
      if (loginState.value !== 'logged-in' || authorizationUrl.value || loginStarting.value) {
        markLoginCompleted({ notify: reconciled.completedFromBusy })
      }
      if (reconciled.stopHost && reconciled.completedFromBusy) {
        // 回收可能仍停在 url-ready 的旧登录托管进程；即使随后收到 cancelled 事件，
        // 账号卡仍由已确认的登录状态驱动，不会退回未登录。
        try { await window.electronAPI?.codebuddyLoginCancel?.() } catch (_) {}
      }
      return
    }
    if (loginState.value === 'logged-in') {
      // 主进程确认已退出登录：不要继续显示已登录
      loginState.value = 'idle'
    }
    if (!isBusyLoginState(loginState.value) && !loginStarting.value) {
      restoreInProgressLogin(status?.loginProgress)
    }
  } catch (_) {
  } finally {
    loginRefreshing.value = false
  }
}

/** 退出当前账号：主进程走 CLI TUI /logout 清理凭据。返回是否成功。 */
async function performLogout() {
  if (loginLoggingOut.value) return false
  loginLoggingOut.value = true
  loginError.value = ''
  stopLoginStatusPolling()
  try {
    const result = await window.electronAPI?.codebuddyLogout?.()
    if (result?.ok === false) {
      loginState.value = 'failed'
      loginError.value = result.reason === 'cli_not_found'
        ? t('agent.cbLoginCliNotFound')
        : (result.error || t('agent.loginLogoutFailed'))
      return false
    }
    lastTerminalState.value = ''
    authorizationUrl.value = ''
    loginError.value = ''
    loginState.value = 'idle'
    if (!result?.alreadyLoggedOut) ElMessage.success(t('agent.loginLogoutSuccess'))
    await refreshLoginStatus()
    emit('providerActivated')
    return true
  } catch (error) {
    loginState.value = 'failed'
    loginError.value = error?.message || t('agent.loginLogoutFailed')
    return false
  } finally {
    loginLoggingOut.value = false
  }
}

async function logoutAccount() {
  await performLogout()
}

async function switchAccount() {
  if (loginLoggingOut.value || loginStarting.value) return
  const loggedOut = await performLogout()
  if (loggedOut) await startLogin()
}

/**
 * 登录进行中关掉又重开设置页（上线前审查 P3-7）：设置页实例是重建的，内存里的登录状态
 * 全丢。按主进程带回的进度恢复界面——授权 URL 卡片不丢，不必取消后重来。
 */
function restoreInProgressLogin(progress) {
  // 状态已确认登录：过期进度不能覆盖已登录结果
  if (loginLoggedIn.value) return
  // 本实例已在跟踪这次登录（或用户刚点了登录按钮）：不覆盖
  if (loginStarting.value || isBusyLoginState(loginState.value)) return
  const restored = resolveAlreadyRunningLoginState(progress)
  if (!isBusyLoginState(restored.state)) return
  loginState.value = restored.state
  authorizationUrl.value = restored.authorizationUrl
  startLoginStatusPolling()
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
   运行环境区块来自 settings-env.scss；账号登录区在公共 AccountLoginSection 里。 */
:deep(.usage-method-section .theme-options--lead) { margin-left: 0; }

.setting-group {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.setting-label {
  font-size: 12px;
  color: var(--cc-text-secondary);
  font-weight: 500;
}
.setting-tip {
  font-size: 12px;
  color: var(--cc-text-dim);
  line-height: 1.4;
}

/* 上下文窗口：模式下拉 + 自定义 tokens 输入 */
.settings-select {
  @include sp.control-select;
  min-width: 130px;
}
.settings-input { @include sp.control-input; }
.context-window-input { width: 150px; }
.context-window-hint { margin-top: 6px; }
.context-window-error {
  margin-top: 6px;
  font-size: 12px;
  line-height: 1.45;
  color: var(--cc-error);
  overflow-wrap: anywhere;
}

/* 登录进行中等待提示（AccountLoginSection #footer）：与旧版 .cb-login-hint 一致。 */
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
</style>
