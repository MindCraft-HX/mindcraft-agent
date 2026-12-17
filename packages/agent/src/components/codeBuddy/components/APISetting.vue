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

        <div class="theme-row">
          <span class="theme-label">{{ $t('agent.usageMethod') }}</span>
          <div class="theme-options">
            <button type="button" class="theme-option" :class="{ active: authMode === 'account' }" @click="switchAuthMode('account')">{{ $t('agent.accountLogin') }}</button>
            <button type="button" class="theme-option" :class="{ active: authMode === 'apiKey' }" @click="switchAuthMode('apiKey')">{{ $t('agent.apiKeyChannels') }}</button>
          </div>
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

        <ProviderChannelsSettings
          v-else
          ref="channelManagerRef"
          kind="codebuddy"
          :api="channelApi"
          :model-options="availableModels"
          :effort-options="codeBuddyPanelProfile.effort.options"
          @changed="handleProviderChanged"
        />

        <template v-if="authMode === 'apiKey'">
          <!-- 一键移植（MindCraft 渠道 → WorkBuddy 激活渠道） -->
          <div class="theme-row">
            <span class="theme-label">{{ $t('agent.cbPortTitle') }}</span>
            <div class="theme-options cb-port-row">
              <div class="setting-select-wrap cb-port-select">
                <select class="setting-select" v-model="portSourceIdx">
                  <option :value="-1">{{ $t('agent.cbPortPick') }}</option>
                  <option v-for="(p, i) in portSources" :key="p.id || i" :value="i">
                    {{ p.name || `${$t('settings.defaultProvider')} ${i + 1}` }}
                  </option>
                </select>
                <span class="setting-select-arrow">▾</span>
              </div>
              <button type="button" class="env-path-btn" :disabled="portSourceIdx < 0 || portPreviewing" @click="previewPort">
                {{ portPreviewing ? $t('settings.checking') : $t('agent.cbPortPreview') }}
              </button>
            </div>
          </div>
          <div v-if="portPreview" class="cb-port-card" :class="{ 'cb-port-card-err': !portPreview.ok }">
            <template v-if="portPreview.ok">
              <div class="cb-port-line"><span class="cb-port-k">{{ $t('agent.cbPortProtocol') }}</span><span>{{ portPreview.protocol }}</span></div>
              <div class="cb-port-line"><span class="cb-port-k">Base URL</span><span>{{ portPreview.baseUrl || '—' }}</span></div>
              <div class="cb-port-line"><span class="cb-port-k">API Key</span><span>{{ portPreview.hasApiKey ? $t('agent.cbPortKeyReady') : '—' }}</span></div>
              <div v-if="portPreview.model" class="cb-port-line"><span class="cb-port-k">{{ $t('agent.model') }}</span><span>{{ portPreview.model }}</span></div>
              <div v-if="portPreview.envVarName" class="cb-port-line">
                <span class="cb-port-k">{{ $t('agent.cbPortEnvVar') }}</span>
                <span class="cb-port-envvar">${{ '{' }}{{ portPreview.envVarName }}{{ '}' }}</span>
              </div>
              <div v-if="(portPreview.warnings || []).length" class="cb-port-warn">
                <div v-for="(w, i) in portPreview.warnings" :key="i">⚠ {{ w }}</div>
              </div>
              <div class="cb-port-actions">
                <button type="button" class="env-path-btn save" :disabled="portCommitting" @click="commitPort">
                  {{ portCommitting ? $t('settings.saving') : $t('agent.cbPortCommit') }}
                </button>
              </div>
            </template>
            <template v-else>
              <div class="cb-port-warn">{{ $t('agent.cbPortFailReason', { reason: portPreview.reason || '' }) }}</div>
              <div v-if="(portPreview.candidates || []).length" class="cb-port-candidates">
                <div v-for="(c, i) in portPreview.candidates" :key="i">· {{ c.vendor }}：{{ c.note }}</div>
              </div>
            </template>
          </div>
        </template>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, watch, onMounted, onBeforeUnmount, nextTick } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus'
import ConfirmDialog from '../../agentCommon/components/ConfirmDialog.vue'
import CliEnvironmentSetting from '../../agentCommon/components/CliEnvironmentSetting.vue'
import ProviderChannelsSettings from '../../agentCommon/components/ProviderChannelsSettings.vue'
import { codeBuddyPanelProfile } from '../panelProfile.mjs'
import {
  isPortPreviewCurrent,
  resolvePortCommitSource,
} from '../utils/channelPortModel.mjs'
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
  void loadPortSources()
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

// ── 一键移植（渠道整体可移植；apiKey 走 ${VAR} 注入不落明文） ──

const portSources = ref([])
const portSourceIdx = ref(-1)
const portPreview = ref(null)
/** 预览所针对的渠道（发起预览时的快照）：「写入」必须落在它身上，不能用当前选中项 */
const portPreviewSource = ref(null)
const portPreviewing = ref(false)
const portCommitting = ref(false)

function clearPortPreview() {
  portPreview.value = null
  portPreviewSource.value = null
}

// 下拉改选 / 渠道列表重载：旧预览卡片不再对应当前选中项，连同卡片里的「写入」按钮一起清掉
watch(portSourceIdx, clearPortPreview)

async function loadPortSources() {
  try {
    const stored = await window.electronAPI?.codexGetProviders?.()
    portSources.value = Array.isArray(stored?.providers) ? stored.providers : []
    // 默认选中 in-use 渠道
    if (portSources.value.length) {
      portSourceIdx.value = stored.activeIdx >= 0 && stored.activeIdx < portSources.value.length
        ? stored.activeIdx
        : 0
    } else {
      portSourceIdx.value = -1
    }
  } catch (_) {
    portSources.value = []
  }
}

/** 前端 provider 形态 → channelPort providerRow（config 包装） */
function toProviderRow(p) {
  return {
    name: p?.name || '',
    config: {
      key: p?.key || p?.apiKey || '',
      url: p?.url || p?.baseUrl || '',
      model: p?.model || '',
      apiFormat: p?.apiFormat || '',
      models: Array.isArray(p?.models) ? p.models : [],
    },
  }
}

async function previewPort() {
  const src = portSources.value[portSourceIdx.value]
  if (!src) return
  portPreviewing.value = true
  portPreview.value = null
  portPreviewSource.value = null
  try {
    const result = await window.electronAPI?.codebuddyPortChannelPreview?.({ provider: toProviderRow(src) })
    // 预览在途期间下拉改选 / 渠道列表重载：结果不属于当前选中项，作废
    if (!isPortPreviewCurrent({ sources: portSources.value, selectedIndex: portSourceIdx.value, requestedSource: src })) return
    portPreview.value = result || { ok: false, reason: 'empty' }
    portPreviewSource.value = src
  } catch (e) {
    if (!isPortPreviewCurrent({ sources: portSources.value, selectedIndex: portSourceIdx.value, requestedSource: src })) return
    portPreview.value = { ok: false, reason: e?.message || String(e), warnings: [], candidates: [] }
    portPreviewSource.value = src
  } finally {
    portPreviewing.value = false
  }
}

async function commitPort() {
  // 写入的是「预览卡片对应的那个渠道」，不是点击写入那一刻下拉里的选中项（上线前审查 D8）
  const src = resolvePortCommitSource({
    sources: portSources.value,
    selectedIndex: portSourceIdx.value,
    previewSource: portPreviewSource.value,
  })
  if (!src || !portPreview.value?.ok) return
  const ok = await confirmDialogRef.value?.open({
    message: t('agent.cbPortCommitConfirm', { name: src.name || '' }),
    okText: t('agent.cbPortCommit'),
    cancelText: t('common.cancel'),
  })
  if (!ok) return
  portCommitting.value = true
  try {
    const result = await window.electronAPI?.codebuddyPortChannelCommit?.({ provider: toProviderRow(src) })
    if (!result?.ok) {
      ElMessage.error(t('agent.cbPortCommitFailed') + (result?.reason || ''))
      return
    }
    for (const w of (result.warnings || [])) {
      ElMessage.warning({ message: w, duration: 5000, showClose: true })
    }
    ElMessage.success(t('agent.cbPortCommitDone'))
    clearPortPreview()
    authMode.value = 'apiKey'
    await channelManagerRef.value?.loadProviders?.()
    emit('providerActivated')
  } catch (e) {
    ElMessage.error(t('agent.cbPortCommitFailed') + (e?.message || ''))
  } finally {
    portCommitting.value = false
  }
}

defineExpose({ openSettings })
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
.theme-options { display: flex; gap: 6px; align-items: center; }
.theme-option {
  display: flex; align-items: center; gap: 6px; padding: 5px 12px; border-radius: 6px;
  border: 1px solid var(--cc-border-strong); background: var(--cc-bg-elevated);
  color: var(--cc-text-muted); font-size: 12px; cursor: pointer; transition: all 0.15s;
  &:hover {
    border-color: var(--cc-border-hover); color: var(--cc-text-secondary);
    background: var(--cc-bg-hover);
  }
  &.active {
    border-color: var(--cc-primary); color: var(--cc-text);
    background: var(--cc-primary-bg); box-shadow: 0 0 0 1px var(--cc-primary-border);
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
.cb-login-model {
  min-width: 0; font-size: 12px; color: var(--cc-text-dim);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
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
.env-spinner {
  display: inline-block; width: 10px; height: 10px; border-radius: 50%;
  border: 1.5px solid currentColor; border-top-color: transparent;
  animation: cb-login-spin 0.7s linear infinite; flex-shrink: 0;
}
@keyframes cb-login-spin { to { transform: rotate(360deg); } }
.cb-login-url-card {
  padding: 10px 16px; border-bottom: 1px solid var(--cc-border); flex-shrink: 0;
  display: flex; flex-direction: column; gap: 8px; background: var(--cc-bg-tertiary);
}
.cb-login-url-hint { font-size: 12px; color: var(--cc-text-dim); line-height: 1.5; }
.cb-login-url {
  font-size: 12px; font-family: 'Cascadia Code', Consolas, monospace; color: var(--cc-primary);
  cursor: pointer; text-decoration: underline;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.cb-login-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.cb-login-hint {
  padding: 10px 16px; border-bottom: 1px solid var(--cc-border);
  font-size: 12px; line-height: 1.5; color: var(--cc-text-dim);
  display: flex; align-items: center; gap: 6px; flex-shrink: 0;
  &.cb-login-hint-err { color: var(--cc-error); }
  &.cb-login-hint-warn { color: var(--cc-warning); }
}

/* 渠道一键移植：与其余设置行同一节奏（10px 16px、发丝分隔线、28px 控件） */
.cb-port-row { flex: 1; flex-wrap: wrap; min-width: 0; }
.cb-port-select { position: relative; width: 280px; max-width: 100%; }
.setting-select {
  width: 100%; display: block; appearance: none; -webkit-appearance: none; -moz-appearance: none;
  height: 28px; box-sizing: border-box; padding: 0 30px 0 10px; cursor: pointer; outline: none;
  background: var(--cc-bg-elevated); color: var(--cc-text); font-size: 12px;
  border: 1px solid var(--cc-border-strong); border-radius: 6px; font-family: inherit;
}
.setting-select:hover { border-color: var(--cc-border-focus); }
.setting-select:focus { border-color: var(--cc-primary); }
.setting-select option { background: var(--cc-bg-secondary); color: var(--cc-text); }
.setting-select-arrow {
  position: absolute; right: 10px; top: 50%; transform: translateY(-50%);
  color: var(--cc-text-muted); font-size: 12px; line-height: 1; font-weight: 700; pointer-events: none;
}
.cb-port-card {
  padding: 10px 16px; border-bottom: 1px solid var(--cc-border); background: var(--cc-bg-tertiary);
  display: flex; flex-direction: column; gap: 6px; font-size: 12px; flex-shrink: 0;
  &.cb-port-card-err { box-shadow: inset 2px 0 0 var(--cc-error); }
}
.cb-port-line { display: flex; align-items: baseline; gap: 10px; min-width: 0; }
.cb-port-k { color: var(--cc-text-dim); min-width: 72px; flex-shrink: 0; font-size: 12px; }
.cb-port-line > span:last-child { color: var(--cc-text-secondary); overflow-wrap: anywhere; }
.cb-port-line > span.cb-port-envvar {
  font-family: 'Cascadia Code', Consolas, monospace; color: var(--cc-primary);
  background: var(--cc-bg-elevated); padding: 1px 6px; border-radius: 4px;
}
.cb-port-warn { color: var(--cc-warning); font-size: 12px; line-height: 1.5; white-space: pre-wrap; }
.cb-port-candidates { color: var(--cc-text-dim); font-size: 12px; line-height: 1.6; }
.cb-port-actions { display: flex; gap: 8px; margin-top: 4px; }
</style>
