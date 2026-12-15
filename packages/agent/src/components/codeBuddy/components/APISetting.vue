<template>
  <div>
    <ConfirmDialog ref="confirmDialogRef" />
    <div v-if="embedded || showSettings" class="settings-overlay" :class="{ 'settings-overlay--embedded': embedded }">
      <div class="settings-panel">
        <div v-if="!embedded" class="settings-header">
          <span>{{ $t('nav.settings') }}</span>
          <button class="settings-close" @click="closeSettings">×</button>
        </div>

        <!-- 环境状态栏 -->
        <div class="env-status-bar">
          <template v-if="envChecking">
            <div class="env-row env-row-loading">
              <span class="env-item checking"><span class="env-spinner"></span>{{ $t('settings.nodeCheck') }}</span>
              <span class="env-item checking"><span class="env-spinner"></span>{{ $t('settings.npmCheck') }}</span>
              <span class="env-item checking"><span class="env-spinner"></span>{{ $t('settings.codebuddyCheck') }}</span>
            </div>
          </template>
          <template v-else-if="envStatus">
            <div class="env-row">
              <span class="env-item" :class="envStatus.node?.compatible ? 'ok' : (envStatus.node?.installed ? 'warn' : 'err')">
                <span class="env-dot"></span>
                Node {{ envStatus.node?.installed ? envStatus.node.version : $t('settings.notInstalled') }}
                <span v-if="envStatus.node?.installed && !envStatus.node?.compatible" class="env-tip">{{ $t('settings.needNode') }}</span>
              </span>
              <span v-if="!envStatus.node?.installed || !envStatus.node?.compatible" class="env-divider">|</span>
              <a v-if="!envStatus.node?.installed || !envStatus.node?.compatible"
                class="env-node-link" @click="openNodeJsDownload">{{ $t('settings.downloadNode') }}</a>
              <span class="env-item" :class="envStatus.npm?.installed ? 'ok' : 'warn'">
                <span class="env-dot"></span>
                npm {{ envStatus.npm?.installed ? envStatus.npm.version : $t('settings.notInstalled') }}
              </span>
              <span class="env-item" :class="envStatus.codebuddy?.installed ? 'ok' : 'err'">
                <span class="env-dot"></span>
                CodeBuddy CLI {{ envStatus.codebuddy?.installed ? (envStatus.codebuddy.version ? `v${extractVersion(envStatus.codebuddy.version)}` : $t('settings.installed')) : $t('settings.notInstalled') }}
              </span>
              <button v-if="envStatus.codebuddy?.installed"
                class="env-update-btn" :class="{ updating: envCheckingUpdate }"
                :disabled="envInstalling || envCheckingUpdate"
                @click="checkForUpdate"
                :title="$t('settings.checkUpdate')">{{ envInstalling ? $t('settings.installing') : envCheckingUpdate ? $t('settings.checking') : envUpdateAvailable ? `${$t('settings.updateTo')} v${envLatestVersion}` : $t('settings.checkUpdate') }}</button>
              <span v-if="envUpdateAvailable" class="env-update-badge">{{ $t('settings.newVersion') }}</span>
              <button v-if="!envStatus.codebuddy?.installed"
                class="env-install-btn"
                :disabled="envInstalling || !envStatus.npm?.installed || !envStatus.node?.compatible"
                @click="installCodebuddy"
                :title="!envStatus.node?.compatible ? $t('settings.needNodeHint') : !envStatus.npm?.installed ? $t('settings.needNpmHint') : ''"
              >{{ envInstalling ? $t('settings.installing') : $t('settings.oneClickInstall') }}</button>
              <span v-if="!envStatus.codebuddy?.installed && !envStatus.node?.compatible" class="env-hint-inline">{{ $t('settings.needNodeHint') }}</span>
              <span v-else-if="!envStatus.codebuddy?.installed && !envStatus.npm?.installed" class="env-hint-inline">{{ $t('settings.needNpmHint') }}</span>
              <button class="env-refresh-btn" @click="checkEnvironment(true)" :title="$t('settings.redetect')">↻</button>
            </div>
            <!-- 品牌名是 WorkBuddy；这里检测 / 安装 / 更新的是官方命令行工具，它的名称仍是 CodeBuddy CLI -->
            <div class="env-path-hint cb-cli-note">{{ $t('agent.cbCliNameNote') }}</div>
            <div v-if="envStatus.codebuddy?.path" class="env-path-hint">
              {{ $t('agent.path') }}{{ envStatus.codebuddy.path }}
            </div>
            <div class="env-path-row">
              <input
                class="env-path-input"
                v-model="customExePath"
                :placeholder="envStatus?.codebuddy?.path || $t('settings.codebuddyManualPath')"
                @keyup.enter="saveExecutablePath"
              />
              <button class="env-path-btn" @click="browseExecutable" :title="$t('settings.browse')">{{ $t('settings.browse') }}</button>
              <button class="env-path-btn save" @click="saveExecutablePath" :title="$t('common.save')">{{ $t('common.save') }}</button>
            </div>
          </template>
          <template v-else>
            <span class="env-item err">{{ $t('settings.detectFailed') }}</span>
            <button class="env-refresh-btn" @click="checkEnvironment" :title="$t('settings.redetect')">↻</button>
          </template>
        </div>

        <!-- 登录状态（In-App Login 一等特性） -->
        <div class="theme-row cb-login-row">
          <span class="theme-label">{{ $t('agent.cbLoginTitle') }}</span>
          <div class="cb-login-area">
            <span class="cb-login-badge" :class="loginBadgeClass">
              <span class="env-dot"></span>{{ loginBadgeText }}
            </span>
            <span v-if="loginStatus.model" class="cb-login-model">{{ loginStatus.model }}</span>
            <button
              v-if="!isBusyLoginState(loginState)"
              class="env-path-btn save"
              :disabled="loginStarting"
              @click="startLogin"
            >{{ loginStarting ? $t('agent.cbLoginStarting') : $t('agent.cbLoginStart') }}</button>
            <button
              v-else
              class="env-path-btn"
              @click="cancelLogin"
            >{{ $t('agent.cbLoginCancel') }}</button>
            <button class="env-refresh-btn" @click="refreshLoginStatus" :title="$t('settings.redetect')">↻</button>
          </div>
        </div>
        <div v-if="loginState === 'url-ready' && authorizationUrl" class="cb-login-url-card">
          <div class="cb-login-url-hint">{{ $t('agent.cbLoginUrlHint') }}</div>
          <div class="cb-login-url" :title="authorizationUrl" @click="copyAuthUrl">{{ authorizationUrl }}</div>
          <div class="cb-login-url-actions">
            <button class="env-path-btn" @click="copyAuthUrl">{{ $t('agent.cbLoginCopyUrl') }}</button>
            <button class="env-path-btn save" @click="openAuthUrl">{{ $t('agent.cbLoginOpenUrl') }}</button>
            <button class="env-path-btn" @click="openAuthUrlInSystemBrowser">{{ $t('agent.cbLoginOpenSystem') }}</button>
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

        <!-- 环境变量渠道配置 -->
        <div class="theme-row">
          <span class="theme-label">{{ $t('agent.cbApiKey') }}</span>
          <div class="theme-options cb-form-row">
            <input
              class="mode-select cb-form-input"
              type="password"
              v-model="apiForm.apiKey"
              :placeholder="apiForm.hasApiKey ? $t('agent.cbApiKeyConfigured') : 'CODEBUDDY_API_KEY'"
              autocomplete="new-password"
            />
          </div>
        </div>
        <div class="theme-row">
          <span class="theme-label">{{ $t('agent.cbBaseUrl') }}</span>
          <div class="theme-options cb-form-row">
            <input
              class="mode-select cb-form-input"
              v-model="apiForm.baseUrl"
              :placeholder="$t('agent.cbBaseUrlPlaceholder')"
            />
          </div>
        </div>
        <div class="theme-row">
          <span class="theme-label">{{ $t('agent.model') }}</span>
          <div class="theme-options cb-form-row">
            <select v-if="availableModels.length" class="mode-select" v-model="apiForm.model">
              <option value="">{{ $t('agent.cbModelDefault') }}</option>
              <option v-for="m in availableModels" :key="m" :value="m">{{ m }}</option>
            </select>
            <input
              v-if="isCustomModel"
              class="mode-select cb-form-input cb-form-input-short"
              v-model="apiForm.model"
              :placeholder="$t('agent.cbModelCustom')"
            />
            <button v-if="availableModels.length" class="env-path-btn" @click="isCustomModel = !isCustomModel">
              {{ isCustomModel ? $t('agent.cbModelPickFromList') : $t('agent.cbModelCustomBtn') }}
            </button>
          </div>
        </div>
        <div class="theme-row">
          <span class="theme-label">{{ $t('agent.cbDefaultRunMode') }}</span>
          <div class="theme-options">
            <button
              class="theme-option"
              :class="{ active: apiForm.permissionMode === 'readonly' }"
              @click="apiForm.permissionMode = 'readonly'"
            >{{ $t('agent.runModeReadonly') }}</button>
            <button
              class="theme-option"
              :class="{ active: apiForm.permissionMode === 'auto' }"
              @click="apiForm.permissionMode = 'auto'"
            >{{ $t('agent.runModeAuto') }}</button>
          </div>
        </div>
        <div class="theme-row cb-save-row">
          <button class="env-path-btn save" :disabled="savingApiConfig" @click="saveApiConfig">{{ savingApiConfig ? $t('settings.saving') : $t('common.save') }}</button>
          <span class="cb-save-hint">{{ $t('agent.cbApiKeyHint') }}</span>
        </div>

        <!-- 一键移植（MindCraft 渠道 → CodeBuddy 环境变量渠道） -->
        <div class="theme-row">
          <span class="theme-label">{{ $t('agent.cbPortTitle') }}</span>
          <div class="theme-options cb-form-row">
            <select class="mode-select" v-model="portSourceIdx">
              <option value="-1">{{ $t('agent.cbPortPick') }}</option>
              <option v-for="(p, i) in portSources" :key="p.id || i" :value="i">
                {{ p.name || `${$t('agent.cbPortProvider')} ${i + 1}` }}
              </option>
            </select>
            <button class="env-path-btn" :disabled="portSourceIdx < 0 || portPreviewing" @click="previewPort">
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
              <button class="env-path-btn save" :disabled="portCommitting" @click="commitPort">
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
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus'
import ConfirmDialog from '../../agentCommon/components/ConfirmDialog.vue'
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

defineProps({ embedded: { type: Boolean, default: false } })
const emit = defineEmits(['providerActivated'])

/** e.g. "codebuddy 2.185.0" → "2.185.0" */
function extractVersion(raw) {
  if (!raw) return ''
  const parts = String(raw).trim().split(/\s+/)
  const verToken = parts.find(p => /^v?\d/.test(p)) || parts[0] || ''
  return verToken.replace(/^v/, '').trim()
}

const showSettings = ref(false)
const envStatus = ref(null)
const envChecking = ref(false)
const envInstalling = ref(false)
const envCheckingUpdate = ref(false)
const envUpdateAvailable = ref(false)
const envLatestVersion = ref('')
const customExePath = ref('')
const envInitialized = ref(false)

async function checkEnvironment(force = false) {
  envInitialized.value = true
  envChecking.value = true
  try {
    const res = await window.electronAPI?.codebuddyCheckEnvironment?.(force === true)
    envStatus.value = res || null
    customExePath.value = envStatus.value?.codebuddy?.path || await window.electronAPI?.codebuddyGetExecutablePath?.() || ''
  } catch (_) {
    envStatus.value = { node: { installed: false, version: null, compatible: false }, npm: { installed: false, version: null }, codebuddy: { installed: false, path: null } }
  } finally { envChecking.value = false }
}

async function browseExecutable() {
  const p = await window.electronAPI?.codebuddyBrowseExecutable?.()
  if (p) {
    customExePath.value = p
    await window.electronAPI?.codebuddySetExecutablePath?.(p)
    await checkEnvironment(true)
  }
}

async function saveExecutablePath() {
  await window.electronAPI?.codebuddySetExecutablePath?.(customExePath.value)
  await checkEnvironment(true)
}

async function installCodebuddy() {
  envInstalling.value = true
  try {
    const result = await window.electronAPI?.codebuddyInstallCli?.()
    if (result?.success) {
      await checkEnvironment(true)
      if (result.version && envStatus.value?.codebuddy) {
        envStatus.value.codebuddy.version = result.version
      }
      const ver = envStatus.value?.codebuddy?.version
      const installedPath = result?.path || envStatus.value?.codebuddy?.path || ''
      if (ver && installedPath) {
        ElMessage.success(`${t('settings.codebuddyInstallSuccess', { version: extractVersion(ver) })}\n${t('agent.path')}${installedPath}`)
      } else if (ver) {
        ElMessage.success(t('settings.codebuddyInstallSuccess', { version: extractVersion(ver) }))
      } else {
        ElMessage.success(t('settings.codebuddyInstallSuccessRefresh'))
      }
    } else {
      ElMessage.error(result?.message || t('system.installFail'))
    }
  } catch (e) {
    ElMessage.error(t('settings.installFailed') + (e?.message || e))
  } finally { envInstalling.value = false }
}

async function checkForUpdate() {
  envCheckingUpdate.value = true
  try {
    const env = await window.electronAPI?.codebuddyCheckEnvironment?.(true)
    if (!env?.codebuddy?.installed || !env?.codebuddy?.version) {
      ElMessage.warning(t('agent.cbInstallFirst'))
      return
    }
    const res = await window.electronAPI?.codebuddyCheckLatestVersion?.()
    if (!res?.ok || !res.version) {
      ElMessage.error(t('system.versionCheckFail') + ': ' + (res?.error || ''))
      return
    }
    const localVer = extractVersion(env.codebuddy.version)
    const latestVer = res.version
    if (localVer === latestVer) {
      ElMessage.success(t('system.alreadyLatest', { version: latestVer }))
      envUpdateAvailable.value = false
    } else {
      envUpdateAvailable.value = true
      envLatestVersion.value = latestVer
      const ok = await confirmDialogRef.value?.open({
        message: t('settings.codebuddyNewVersionMsg', { latest: latestVer, local: localVer }),
        okText: t('settings.updateNow'),
        cancelText: t('settings.later'),
      })
      if (ok) {
        envInstalling.value = true
        try {
          const result = await window.electronAPI?.codebuddyInstallCli?.()
          if (result?.success) {
            await checkEnvironment(true)
            if (result.version && envStatus.value?.codebuddy) {
              envStatus.value.codebuddy.version = result.version
            }
            envUpdateAvailable.value = false
            envLatestVersion.value = ''
            const newVer = envStatus.value?.codebuddy?.version
            ElMessage.success(newVer
              ? t('settings.codebuddyUpdatedTo', { version: extractVersion(newVer) })
              : t('settings.codebuddyUpdateCompleteRefresh'))
          } else {
            ElMessage.error(t('settings.updateFailed') + (result?.message || t('system.unknownError')))
          }
        } finally {
          envInstalling.value = false
        }
      }
    }
  } catch (e) {
    ElMessage.error(t('settings.checkUpdateFailed') + (e?.message || e))
  } finally {
    envCheckingUpdate.value = false
  }
}

function openNodeJsDownload() {
  window.electronAPI?.openExternalWindow?.('https://nodejs.org')
}

function openSettings() {
  showSettings.value = true
  if (!envInitialized.value) {
    checkEnvironment()
  }
  void loadApiConfig()
  void loadModels()
  void refreshLoginStatus()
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
  hasApiKey: Boolean(apiForm.value.hasApiKey),
}))
const loginBadgeClass = computed(() => computeLoginBadge({
  official: loginStatus.value.official,
  hasApiKey: Boolean(apiForm.value.hasApiKey),
}).cls)
const loginBadgeText = computed(() => t(computeLoginBadge({
  official: loginStatus.value.official,
  hasApiKey: Boolean(apiForm.value.hasApiKey),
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

// ── 环境变量渠道表单（key 不回传明文，只回传存在性） ──

const apiForm = ref({
  hasApiKey: false,
  apiKey: '',
  baseUrl: '',
  model: '',
  permissionMode: 'readonly',
})
const savingApiConfig = ref(false)
const availableModels = ref([])
const isCustomModel = ref(false)

async function loadApiConfig() {
  try {
    const cfg = await window.electronAPI?.codebuddyGetApiConfig?.()
    if (cfg) {
      apiForm.value.hasApiKey = Boolean(cfg.hasApiKey)
      apiForm.value.baseUrl = cfg.baseUrl || ''
      apiForm.value.model = cfg.model || ''
      apiForm.value.permissionMode = cfg.permissionMode === 'auto' ? 'auto' : 'readonly'
      if (cfg.model && availableModels.value.length && !availableModels.value.includes(cfg.model)) {
        isCustomModel.value = true
      }
    }
  } catch (_) {}
}

async function loadModels() {
  try {
    const res = await window.electronAPI?.codebuddyListAvailableModels?.()
    availableModels.value = Array.isArray(res?.models) ? res.models : []
  } catch (_) {
    availableModels.value = []
  }
}

async function saveApiConfig() {
  savingApiConfig.value = true
  try {
    const payload = {
      baseUrl: apiForm.value.baseUrl || '',
      model: apiForm.value.model || '',
      permissionMode: apiForm.value.permissionMode,
    }
    // 仅在用户输入了新 key 时覆盖（空输入 = 保留已配置 key，避免误清）
    const newKey = String(apiForm.value.apiKey || '').trim()
    if (newKey) payload.apiKey = newKey
    await window.electronAPI?.codebuddySetApiConfig?.(payload)
    if (payload.model) {
      await window.electronAPI?.codebuddySetModel?.(payload.model)
    }
    apiForm.value.apiKey = ''
    await loadApiConfig()
    ElMessage.success(t('settings.saved'))
    emit('providerActivated')
  } catch (e) {
    ElMessage.error(t('settings.saveFailed') + (e?.message || ''))
  } finally {
    savingApiConfig.value = false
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

// 下拉改选 / 渠道列表重载：旧预览卡片不再对应当前选中项，连同卡片里的「写入」按钮一起清掉
watch(portSourceIdx, () => {
  portPreview.value = null
  portPreviewSource.value = null
})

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
    portPreview.value = null
    portPreviewSource.value = null
    await loadApiConfig()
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
.settings-overlay--embedded {
  position: relative; background: transparent; z-index: auto;
}
.settings-panel {
  width: 650px; background: var(--cc-bg-secondary);
  border: 1px solid var(--cc-border);
  border-radius: 12px; display: flex; flex-direction: column;
  box-shadow: 0 20px 60px var(--cc-shadow); overflow: hidden; max-height: 80vh;
  overflow-y: auto;
}
.settings-header {
  display: flex; align-items: center; justify-content: space-between;
  padding: 13px 16px 11px; border-bottom: 1px solid var(--cc-border);
  font-size: 13px; font-weight: 600; color: var(--cc-text); flex-shrink: 0;
}
.env-status-bar {
  display: flex; flex-direction: column; gap: 6px;
  padding: 10px 16px; background: var(--cc-bg-tertiary); border-bottom: 1px solid var(--cc-border);
  font-size: 12px; flex-shrink: 0;
}
.env-row-loading .env-item.checking {
  opacity: 0.7; color: var(--cc-text-dim);
  animation: env-pulse 1.2s ease-in-out infinite;
}
.env-row-loading .env-item.checking:nth-child(2) { animation-delay: 0.15s; }
.env-row-loading .env-item.checking:nth-child(3) { animation-delay: 0.3s; }
@keyframes env-pulse {
  0%, 100% { opacity: 0.45; }
  50% { opacity: 0.85; }
}
.env-spinner {
  display: inline-block; width: 10px; height: 10px; border-radius: 50%;
  border: 1.5px solid currentColor;
  border-top-color: transparent;
  animation: env-spin 0.7s linear infinite;
  flex-shrink: 0; margin-right: 2px;
}
@keyframes env-spin { to { transform: rotate(360deg); } }
.env-row { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.env-path-hint { font-size: 11px; color: var(--cc-text-dim); }
.env-path-row { display: flex; align-items: center; gap: 8px; margin-top: 8px; }
.env-path-input {
  flex: 1;
  min-width: 240px;
  padding: 6px 8px;
  border-radius: 6px;
  border: 1px solid var(--cc-border-strong);
  background: var(--cc-bg-elevated);
  color: var(--cc-text);
  font-size: 12px;
}
.env-path-btn {
  padding: 5px 10px;
  border-radius: 6px;
  border: 1px solid var(--cc-border-strong);
  background: var(--cc-bg-elevated);
  color: var(--cc-text-muted);
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
}
.env-path-btn:hover { color: var(--cc-text); border-color: var(--cc-text-dim); }
.env-path-btn.save { color: var(--cc-info); border-color: var(--cc-info); }
.env-path-btn:disabled { opacity: .45; cursor: not-allowed; }
.env-item {
  display: flex; align-items: center; gap: 4px; padding: 2px 8px; border-radius: 4px;
  &.ok { color: var(--cc-success); background: var(--cc-success-bg); }
  &.warn { color: var(--cc-warning); background: var(--cc-warning-bg); }
  &.err { color: var(--cc-error); background: var(--cc-error-bg); }
}
.env-dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; flex-shrink: 0; }
.env-install-btn {
  padding: 2px 8px; border-radius: 4px; border: 1px solid var(--cc-info);
  background: transparent; color: var(--cc-info); font-size: 11px; cursor: pointer;
  &:disabled { opacity: .45; cursor: not-allowed; }
  &:not(:disabled):hover { background: var(--cc-info-bg); }
}
.env-node-link {
  color: var(--cc-info); font-size: 11px; cursor: pointer; text-decoration: underline;
  white-space: nowrap;
}
.env-tip { color: var(--cc-warning); font-size: 10px; }
.env-hint-inline {
  color: var(--cc-warning); font-size: 11px; white-space: nowrap;
}
.env-divider { color: var(--cc-border-strong); }
.env-update-btn {
  padding: 2px 8px; border-radius: 4px; border: 1px solid var(--cc-success-border);
  background: transparent; color: var(--cc-success); font-size: 11px; cursor: pointer;
  &:hover { background: var(--cc-success-bg); }
  &.updating { opacity: .5; cursor: not-allowed; }
}
.env-update-badge {
  padding: 1px 6px; border-radius: 3px; background: var(--cc-warning-bg);
  color: var(--cc-warning); font-size: 10px; font-weight: 600;
}
.env-refresh-btn {
  margin-left: auto; background: none; border: none; color: var(--cc-text-dim);
  font-size: 14px; cursor: pointer; padding: 0 4px;
  &:hover { color: var(--cc-text-muted); }
}
.settings-close {
  width: 24px; height: 24px; border-radius: 50%; background: none;
  border: none; color: var(--cc-text-dim); font-size: 18px; cursor: pointer;
  display: flex; align-items: center; justify-content: center;
}
.settings-close:hover { background: var(--cc-bg-hover); color: var(--cc-text); }
.theme-row {
  display: flex; align-items: center; gap: 12px;
  padding: 10px 16px; border-bottom: 1px solid var(--cc-border); flex-shrink: 0;
}
.theme-label { font-size: 12px; color: var(--cc-text-dim); font-weight: 500; white-space: nowrap; }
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
.mode-select {
  padding: 5px 8px; border-radius: 6px; border: 1px solid var(--cc-border-strong);
  background: var(--cc-bg-elevated); color: var(--cc-text); font-size: 12px;
  outline: none;
}

/* CodeBuddy 专属：登录卡 / 表单 / 移植卡 */
.cb-login-row { justify-content: flex-start; }
.cb-login-area {
  display: flex; align-items: center; gap: 10px; flex-wrap: wrap; flex: 1;
}
.cb-login-badge {
  display: flex; align-items: center; gap: 5px; padding: 3px 10px; border-radius: 12px;
  font-size: 12px; font-weight: 600;
  &.ok { color: var(--cc-success); background: var(--cc-success-bg); }
  &.warn { color: var(--cc-warning); background: var(--cc-warning-bg); }
  &.err { color: var(--cc-error); background: var(--cc-error-bg); }
}
.cb-login-model {
  font-size: 11px; color: var(--cc-text-dim); font-family: ui-monospace, monospace;
}
.cb-login-url-card {
  padding: 10px 16px; border-bottom: 1px solid var(--cc-border);
  display: flex; flex-direction: column; gap: 8px; flex-shrink: 0;
  background: var(--cc-bg-tertiary);
}
.cb-login-url-hint { font-size: 12px; color: var(--cc-text-dim); }
.cb-login-url {
  font-size: 11px; font-family: ui-monospace, monospace; color: var(--cc-info);
  word-break: break-all; cursor: pointer; line-height: 1.5;
  max-height: 62px; overflow-y: auto;
}
.cb-login-url-actions { display: flex; gap: 8px; }
.cb-login-hint {
  padding: 8px 16px; border-bottom: 1px solid var(--cc-border);
  font-size: 12px; color: var(--cc-text-dim); display: flex; align-items: center; gap: 6px;
  flex-shrink: 0;
  &.cb-login-hint-err { color: var(--cc-error); }
  &.cb-login-hint-warn { color: var(--cc-warning); }
}
.cb-form-row { flex: 1; flex-wrap: wrap; }
.cb-form-input {
  flex: 1; min-width: 220px;
}
.cb-form-input-short { min-width: 160px; max-width: 240px; }
.cb-save-row { gap: 10px; }
.cb-save-hint { font-size: 11px; color: var(--cc-text-dim); }

.cb-port-card {
  margin: 0 16px 12px; padding: 10px 12px; border-radius: 8px;
  border: 1px solid var(--cc-border-strong); background: var(--cc-bg-elevated);
  display: flex; flex-direction: column; gap: 6px; font-size: 12px;
  &.cb-port-card-err { border-color: var(--cc-error-border); }
}
.cb-port-line {
  display: flex; align-items: baseline; gap: 10px;
}
.cb-port-k {
  color: var(--cc-text-dim); min-width: 72px; flex-shrink: 0; font-size: 11px;
}
.cb-port-envvar {
  font-family: ui-monospace, monospace; color: var(--cc-info);
  background: var(--cc-bg-tertiary); padding: 1px 6px; border-radius: 4px;
}
.cb-port-warn {
  color: var(--cc-warning); font-size: 11px; line-height: 1.5;
  white-space: pre-wrap;
}
.cb-port-candidates {
  color: var(--cc-text-dim); font-size: 11px; line-height: 1.6;
}
.cb-port-actions { display: flex; gap: 8px; margin-top: 4px; }
</style>
