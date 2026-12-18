<template>
  <div>
    <ConfirmDialog ref="confirmDialogRef" />
    <ProviderForm
      :visible="showProviderForm"
      :provider="currentProvider"
      :is-new="editingNewProvider"
      :cli-version="envStatus?.codex?.version || ''"
      @save="handleProviderFormSave"
      @close="handleProviderFormClose"
    />
    <div v-if="embedded || showSettings" class="settings-overlay" :class="{ 'settings-overlay--embedded': embedded }">
      <div class="settings-panel">
        <div v-if="!embedded" class="settings-header">
          <span>{{ $t('nav.settings') }}</span>
          <button class="settings-close" @click="closeSettings">×</button>
        </div>

        <!-- 运行环境 -->
        <section class="settings-section">
          <div class="settings-section-title">{{ $t('settings.sectionEnvironment') }}</div>
          <div class="env-status-bar">
            <template v-if="envChecking">
              <div class="env-row env-row-loading">
                <span class="env-item checking"><span class="env-spinner"></span>{{ $t('settings.nodeCheck') }}</span>
                <span class="env-item checking"><span class="env-spinner"></span>{{ $t('settings.npmCheck') }}</span>
                <span class="env-item checking"><span class="env-spinner"></span>{{ $t('settings.codexCheck') }}</span>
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
                <span class="env-item" :class="envStatus.codex?.installed ? 'ok' : 'err'">
                  <span class="env-dot"></span>
                  Codex {{ envStatus.codex?.installed ? (envStatus.codex.version ? `v${extractVersion(envStatus.codex.version)}` : $t('settings.installed')) : $t('settings.notInstalled') }}
                </span>
                <button v-if="envStatus.codex?.installed"
                  class="env-update-btn" :class="{ updating: envCheckingUpdate }"
                  :disabled="envInstalling || envCheckingUpdate"
                  @click="checkForUpdate"
                  :title="$t('settings.checkUpdate')">{{ envInstalling ? $t('settings.installing') : envCheckingUpdate ? $t('settings.checking') : envUpdateAvailable ? `${$t('settings.updateTo')} v${envLatestVersion}` : $t('settings.checkUpdate') }}</button>
                <span v-if="envUpdateAvailable" class="env-update-badge">{{ $t('settings.newVersion') }}</span>
                <button v-if="!envStatus.codex?.installed"
                  class="env-install-btn"
                  :disabled="envInstalling || !envStatus.npm?.installed || !envStatus.node?.compatible"
                  @click="installCodex"
                  :title="!envStatus.node?.compatible ? $t('settings.needNodeHint') : !envStatus.npm?.installed ? $t('settings.needNpmHint') : ''"
                >{{ envInstalling ? $t('settings.installing') : $t('settings.oneClickInstall') }}</button>
                <span v-if="!envStatus.codex?.installed && !envStatus.node?.compatible" class="env-hint-inline">{{ $t('settings.needNodeHint') }}</span>
                <span v-else-if="!envStatus.codex?.installed && !envStatus.npm?.installed" class="env-hint-inline">{{ $t('settings.needNpmHint') }}</span>
                <button class="env-refresh-btn" @click="checkEnvironment(true)" :title="$t('settings.redetect')">↻</button>
              </div>
              <div v-if="envStatus.codex?.path" class="env-path-hint" :title="envStatus.codex.path">
                {{ $t('agent.path') }}{{ envStatus.codex.path }}
              </div>
              <div class="env-path-row">
                <input
                  class="env-path-input"
                  v-model="customExePath"
                  :placeholder="envStatus?.codex?.path || $t('settings.manualPath')"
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
        </section>

        <!-- 选项 -->
        <section class="settings-section">
          <div class="settings-section-title">{{ $t('settings.sectionOptions') }}</div>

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
                @click="codexConfigStore.setSandboxMode(s.value); showSandboxToast(s)"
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
                @click="codexConfigStore.setDefaultNetworkAccess(!codexConfigStore.defaultNetworkAccess)"
                :title="$t('settings.networkAccessHint')"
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
                @change="codexConfigStore.setDefaultWebSearch($event.target.value)"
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
        </section>

        <!-- API 渠道 -->
        <section class="settings-section">
          <div class="settings-section-title">{{ $t('settings.sectionChannels') }}
            <button class="import-legacy-btn repair settings-section-action" @click="repairCodexCliConfig" :title="$t('settings.codexRepairConfigHint')">
              <svg width="12" height="12" viewBox="0 0 12 12"><path d="M2 7 A4 4 0 1 0 4 2" stroke="currentColor" stroke-width="1.4" fill="none" stroke-linecap="round"/><path d="M4 2 H1 V5" stroke="currentColor" stroke-width="1.4" fill="none" stroke-linecap="round" stroke-linejoin="round"/><path d="M4 7 L5.5 8.5 L8.5 5" stroke="currentColor" stroke-width="1.4" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>{{ $t('settings.codexRepairConfig') }}</button>
          </div>
          <div class="sp-list">
            <div v-if="!(settingsForm.providers || []).length" class="sp-empty">{{ $t('settings.channelsEmpty') }}</div>
            <div v-for="(p, i) in settingsForm.providers" :key="i"
              class="sp-item" :class="{ active: settingsForm.selectedIdx === i, inuse: settingsForm.activeIdx === i }"
              @click="selectProvider(i)">
              <div class="sp-item-avatar">{{ providerAvatar(p) }}</div>
              <div class="sp-item-info">
                <div class="sp-item-name">{{ p.name || 'default' }}</div>
                <div class="sp-item-url" :title="p.model || ''">{{ p.model || '' }}</div>
              </div>
              <div class="sp-item-actions">
                <span v-if="settingsForm.activeIdx === i" class="sp-inuse-badge" :title="$t('settings.currentInUse')">{{ $t('settings.inUse') }}</span>
                <button v-else class="sp-item-btn use" @click.stop="activateProviderByIdx(i)" :title="$t('settings.useThisConfig')">
                  <svg viewBox="0 0 12 12"><polygon points="3,2 10,6 3,10" fill="currentColor"/></svg>{{ $t('settings.enable') }}</button>
                <button class="sp-item-btn icon edit" @click.stop="editProviderByIdx(i)" :title="$t('settings.edit')">
                  <svg viewBox="0 0 12 12"><path d="M2 10 L2 8 L8 2 L10 4 L4 10 Z" stroke="currentColor" stroke-width="1" fill="none"/></svg>
                </button>
                <button class="sp-item-btn icon copy" @click.stop="copyProvider(i)" :title="$t('settings.copy')">
                  <svg viewBox="0 0 12 12"><rect x="4" y="4" width="6" height="6" stroke="currentColor" stroke-width="1" fill="none" rx="1"/><path d="M2 8 L2 2 L8 2" stroke="currentColor" stroke-width="1" fill="none"/></svg>
                </button>
                <button class="sp-item-btn icon import" @click.stop="importFromFile(i)" :title="$t('settings.overwriteFromLocalConfig')">
                  <svg viewBox="0 0 12 12"><path d="M6 1 L6 9 M3 6 L6 9 L9 6" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/><path d="M1 9 L1 11 L11 11 L11 9" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round"/></svg>
                </button>
                <button class="sp-item-btn validate" :class="{ icon: validatingIdx !== i }" @click.stop="validateProviderByIdx(i)" :disabled="validatingIdx === i" :title="$t('settings.validateKey')">
                  <svg v-if="validatingIdx !== i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
                  <span v-else class="sp-validating-dot"></span>
                  <template v-if="validatingIdx === i">{{ $t('settings.validating') }}</template>
                </button>
                <button class="sp-item-btn icon del" @click.stop="removeProvider(i)" :title="$t('settings.delete')">
                  <svg viewBox="0 0 12 12"><path d="M3 3 L9 9 M9 3 L3 9" stroke="currentColor" stroke-width="1.5"/></svg>
                </button>
              </div>
            </div>
          </div>
          <button class="sp-add-btn" @click="addProvider">{{ $t('agent.addProvider') }}</button>
        </section>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus'
import { useCodexConfigStore } from '../../../stores/codexConfig.js'
import ProviderForm from './ProviderForm.vue'
import ConfirmDialog from '../../agentCommon/components/ConfirmDialog.vue'
import {
  CODEX_CONTEXT_WINDOW_MIN as contextWindowMin,
  CODEX_CONTEXT_WINDOW_MAX as contextWindowMax,
  buildManagedProviderToml,
  extractProviderDraftFromToml,
  mergeManagedProviderToml,
  normalizeCodexContextWindow,
  normalizeCodexReasoningEffort,
} from '../utils/providerToml.mjs'

const { t, locale } = useI18n()

const confirmDialogRef = ref(null)
const codexConfigStore = useCodexConfigStore()

function localText(zh, en) {
  return String(locale.value || '').toLowerCase().startsWith('zh') ? zh : en
}

/**
 * Extract a version number from raw CLI output.
 * e.g. "codex-cli 0.144.4" → "0.144.4", "v1.2.3" → "1.2.3"
 */
function extractVersion(raw) {
  if (!raw) return ''
  const parts = String(raw).trim().split(/\s+/)
  // Prefer the first token that looks like a version number (starts with digit or v+digit)
  const verToken = parts.find(p => /^v?\d/.test(p)) || parts[0] || ''
  return verToken.replace(/^v/, '').trim()
}

const showSettings = ref(false)
const showProviderForm = ref(false)
const editingNewProvider = ref(false)
const envStatus = ref(null)
const envChecking = ref(false)
const envInstalling = ref(false)
const envCheckingUpdate = ref(false)
const envUpdateAvailable = ref(false)
const envLatestVersion = ref('')
const customExePath = ref('')
const validatingIdx = ref(-1)
const settingsForm = ref({ providers: [], selectedIdx: -1, activeIdx: -1 })
const currentProvider = ref(null)
const envInitialized = ref(false)

// Import dialog state (local CLI only — CC Switch moved to SystemSettings)

defineProps({ embedded: { type: Boolean, default: false } })
const emit = defineEmits(['providerActivated'])

async function checkEnvironment() {
  envInitialized.value = true
  envChecking.value = true
  try {
    const res = await window.electronAPI?.codexCheckEnvironment?.()
    envStatus.value = res || null
    customExePath.value = envStatus.value?.codex?.path || await window.electronAPI?.codexGetExecutablePath?.() || ''
  } catch (e) {
    envStatus.value = { node: { installed: false, version: null, compatible: false }, npm: { installed: false, version: null }, codex: { installed: false, path: null } }
  } finally { envChecking.value = false }
}

async function browseExecutable() {
  const p = await window.electronAPI?.codexBrowseExecutable?.()
  if (p) {
    customExePath.value = p
    await window.electronAPI?.codexSetExecutablePath?.(p)
    await checkEnvironment()
  }
}

async function saveExecutablePath() {
  await window.electronAPI?.codexSetExecutablePath?.(customExePath.value)
  await checkEnvironment()
}

async function installCodex() {
  envInstalling.value = true
  try {
    const result = await window.electronAPI?.codexInstallCodex?.()
    if (result?.success) {
      await checkEnvironment()
      // 优先使用安装接口返回的确切版本
      if (result.version && envStatus.value?.codex) {
        envStatus.value.codex.version = result.version
      }
      const ver = envStatus.value?.codex?.version
      const installedPath = result?.path || envStatus.value?.codex?.path || ''
      if (ver && installedPath) {
        ElMessage.success(`${t('settings.codexInstallSuccess', { version: ver.replace(/^v/, '').split(/\s/)[0] })}\n${t('agent.path')}${installedPath}`)
      } else if (ver) {
        ElMessage.success(t('settings.codexInstallSuccess', { version: ver.replace(/^v/, '').split(/\s/)[0] }))
      } else if (installedPath) {
        ElMessage.success(`${t('settings.codexInstallSuccessRefresh')}\n${t('agent.path')}${installedPath}`)
      } else {
        ElMessage.success(t('settings.codexInstallSuccessRefresh'))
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
    const env = await window.electronAPI?.codexCheckEnvironment?.()
    if (!env?.codex?.installed || !env?.codex?.version) {
      ElMessage.warning(t('system.installCodexFirst'))
      return
    }
    const res = await window.electronAPI?.codexCheckLatestVersion?.()
    if (!res?.ok || !res.version) {
      ElMessage.error(t('system.versionCheckFail') + ': ' + (res?.error || ''))
      return
    }
    const localVer = extractVersion(env.codex.version)
    const latestVer = res.version
    if (localVer === latestVer) {
      ElMessage.success(t('system.alreadyLatest', { version: latestVer }))
      envUpdateAvailable.value = false
    } else {
      envUpdateAvailable.value = true
      envLatestVersion.value = latestVer
      const ok = await confirmDialogRef.value?.open({
        message: t('settings.codexNewVersionMsg', { latest: latestVer, local: localVer }),
        okText: t('settings.updateNow'),
        cancelText: t('settings.later'),
      })
      if (ok) {
        envInstalling.value = true
        try {
          const result = await window.electronAPI?.codexInstallCodex?.()
          if (result?.success) {
            await checkEnvironment()
            // 优先使用安装接口返回的确切版本（兜底 checkEnvironment 可能仍读到旧版本）
            if (result.version && envStatus.value?.codex) {
              envStatus.value.codex.version = result.version
            }
            envUpdateAvailable.value = false
            envLatestVersion.value = ''
            const newVer = envStatus.value?.codex?.version
            const installedPath = result?.path || envStatus.value?.codex?.path || ''
            if (newVer && installedPath) {
              const shortVer = extractVersion(newVer)
              ElMessage.success(`${t('settings.codexUpdatedTo', { version: shortVer })}\n${t('agent.path')}${installedPath}`)
            } else if (newVer) {
              const shortVer = extractVersion(newVer)
              ElMessage.success(t('settings.codexUpdatedTo', { version: shortVer }))
            } else if (installedPath) {
              ElMessage.success(`${t('settings.codexUpdateCompleteRefresh')}\n${t('agent.path')}${installedPath}`)
            } else {
              ElMessage.success(t('settings.codexUpdateCompleteRefresh'))
            }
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
  editingNewProvider.value = false
  showSettings.value = true
  loadProviders()
  codexConfigStore.loadSandboxMode()
  codexConfigStore.loadDefaultNetworkAccess()
  codexConfigStore.loadDefaultWebSearch()
  if (!envInitialized.value) {
    checkEnvironment()
  }
}

function showSandboxToast(s) {
  ElMessage.success(t('settings.sandbox.modeChanged', { label: t(s.labelKey) }))
}

// ---- 全局上下文窗口（所有 Codex 渠道生效；渠道级不再单独配置） ----
// 输入框直接显示当前生效值（saved 优先，否则 Codex/TOML 决定的 effective），
// 用户修改后保存为显式覆盖；清空则回到自动。未修改时 blur 不触发保存。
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

async function saveGlobalContextWindow() {
  if (contextWindowRestoring || contextWindowPristine) return
  const raw = String(globalContextWindow.value ?? '').trim()
  if (!raw) {
    const res = await window.electronAPI?.codexSetContextWindow?.(0)
    if (res?.ok) {
      ElMessage.success(t('agent.contextWindowAutoSaved'))
      await loadGlobalContextWindow()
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
  }
}

loadGlobalContextWindow()

defineExpose({ openSettings })

async function loadProviders() {
  try {
    const stored = await window.electronAPI?.codexGetProviders?.()
    if (stored && stored.providers?.length) {
      settingsForm.value.providers = stored.providers
      settingsForm.value.activeIdx = stored.activeIdx >= 0 ? stored.activeIdx : 0
      settingsForm.value.selectedIdx = settingsForm.value.activeIdx
    } else {
      // 默认从 runtime config 读取
      const key = await window.electronAPI?.codexGetKey?.() || ''
      const url = await window.electronAPI?.codexGetBaseURL?.() || ''
      const model = await window.electronAPI?.codexGetModel?.() || ''
      const reasoningEffort = await window.electronAPI?.codexGetReasoningEffort?.() || ''
      const apiFormat = await window.electronAPI?.codexGetApiFormat?.() || 'responses'
      const localToml = await window.electronAPI?.codexReadConfigToml?.() || ''
      settingsForm.value.providers = [{
        id: crypto.randomUUID(),
        name: 'default',
        key, url, model, reasoningEffort: normalizeCodexReasoningEffort(reasoningEffort),
        apiFormat,
        authJson: key ? { OPENAI_API_KEY: key } : {},
        tomlText: localToml || buildManagedProviderToml({ name: 'default', model, url, reasoningEffort, apiFormat, apiKey: key }),
      }]
      settingsForm.value.activeIdx = 0
      settingsForm.value.selectedIdx = 0
    }
  } catch (e) {
    settingsForm.value.providers = []
    settingsForm.value.activeIdx = -1
    settingsForm.value.selectedIdx = -1
  }
}

function selectProvider(i) {
  if (settingsForm.value.selectedIdx === i) return
  settingsForm.value.selectedIdx = i
  editingNewProvider.value = false
}

function providerAvatar(p) {
  return (p?.name || 'D')[0].toUpperCase()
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
    apiFormat: provider.apiFormat || draft.apiFormat || 'responses',
    alternativeModels: Array.isArray(provider.alternativeModels) ? provider.alternativeModels.map(s => (s || '').trim()) : [],
    authJson: provider.authJson || (key ? { OPENAI_API_KEY: key } : {}),
  }
}

async function repairCodexCliConfig() {
  const idx = settingsForm.value.activeIdx >= 0 ? settingsForm.value.activeIdx : settingsForm.value.selectedIdx
  if (idx < 0 || idx >= settingsForm.value.providers.length) {
    ElMessage.warning(t('settings.codexRepairNoKey'))
    return
  }
  const p = normalizeProviderRecord(settingsForm.value.providers[idx] || {})
  if (!p.key) {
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
      name: p.name,
      model: p.model,
      url: p.url,
      reasoningEffort: p.reasoningEffort,
      contextWindow: p.contextWindow,
      apiFormat: p.apiFormat || 'responses',
      apiKey: p.key,
    })
    const mergedToml = mergeManagedProviderToml(currentToml, freshToml)
    const res = await window.electronAPI?.codexRepairConfigToml?.(mergedToml)
    if (!res?.ok) {
      ElMessage.error(t('settings.codexRepairFailed') + (res?.message || t('system.unknownError')))
      return
    }
    p.tomlText = mergedToml
    settingsForm.value.providers.splice(idx, 1, p)
    await persistProviders()
    ElMessage.success(res.changed ? t('settings.codexRepairDone') : t('settings.codexRepairNoChange'))
  } catch (e) {
    ElMessage.error(t('settings.codexRepairFailed') + (e?.message || e || t('system.unknownError')))
  }
}

async function applyProvider(idx) {
  const provider = settingsForm.value.providers[idx]
  if (!provider) return false
  const p = normalizeProviderRecord(provider)
  try {
    // 仅写入 config.toml（不再写 auth.json — 第三方 provider 认证通过
    // experimental_bearer_token 内嵌于 toml，参照 cc-switch 标准做法）
    // 注意：必须从 provider 字段重新生成 TOML，而非使用存储的 tomlText
    // （存储的 tomlText 可能仍是旧 env_key 格式，直接写入会污染 CLI 配置）
    const freshToml = buildManagedProviderToml({
      name: p.name,
      model: p.model,
      url: p.url,
      reasoningEffort: normalizeCodexReasoningEffort(p.reasoningEffort),
      contextWindow: p.contextWindow,
      apiFormat: p.apiFormat || 'responses',
      apiKey: p.key,
    })
    const currentToml = await window.electronAPI?.codexReadConfigToml?.() || ''
    const mergedToml = mergeManagedProviderToml(currentToml, freshToml)
    await window.electronAPI?.codexWriteConfigToml?.(mergedToml)
    // 同步更新内存中的 tomlText，确保后续 persistProviders 存入正确格式
    p.tomlText = mergedToml
    // 更新 runtime config
    await window.electronAPI?.codexSetKey?.(p.key || '')
    await window.electronAPI?.codexSetBaseURL?.(p.url || '')
    await window.electronAPI?.codexSetModel?.(p.model || '')
    await window.electronAPI?.codexSetReasoningEffort?.(normalizeCodexReasoningEffort(p.reasoningEffort))
    await window.electronAPI?.codexSetApiFormat?.(p.apiFormat || 'responses')
    return true
  } catch (e) {
    ElMessage.error(t('settings.saveConfigFailed') + (e?.message || t('system.unknownError')))
    return false
  }
}

async function activateProviderByIdx(i) {
  selectProvider(i)
  settingsForm.value.activeIdx = i
  const ok = await applyProvider(i)
  if (ok) {
    await persistProviders()
    emit('providerActivated')
    ElMessage.success(t('settings.switchedConfig'))
  }
}

async function validateProviderByIdx(i) {
  selectProvider(i)
  const p = settingsForm.value.providers[i]
  if (!p) return
  validatingIdx.value = i
  const start = Date.now()
  try {
    const res = await window.electronAPI?.codexValidateKey?.(p.key || '', p.url || '', p.model || '')
    const elapsed = Date.now() - start
    if (res?.valid) {
      ElMessage.success(t('settings.validOk', { name: p.name || t('settings.unnamed'), elapsed }))
    } else {
      ElMessage.error(res?.error || t('settings.validationFailed'))
    }
  } catch (e) {
    ElMessage.error(t('settings.validFailedSimple', { error: e?.message || t('system.unknownError') }))
  } finally {
    validatingIdx.value = -1
  }
}

async function persistProviders() {
  try {
    const res = await window.electronAPI?.codexSetProviders?.({
      providers: JSON.parse(JSON.stringify(settingsForm.value.providers)),
      activeIdx: settingsForm.value.activeIdx,
    })
    if (res && res.ok === false) {
      throw new Error(res.error || 'DB write failed')
    }
  } catch (e) {
    console.warn('[codexSetProviders]', e)
    throw e
  }
}

async function editProviderByIdx(i) {
  selectProvider(i)
  editingNewProvider.value = false
  const p = settingsForm.value.providers[i]
  // 从磁盘读取最新 config.toml，避免覆盖 CLI/SDK 写入的 trust 等条目
  if (p) {
    try {
      const latest = await window.electronAPI?.codexReadConfigToml?.()
      if (latest) p.tomlText = latest
    } catch (_) {}
  }
  currentProvider.value = p ?? null
  showProviderForm.value = true
}

function addProvider() {
  const p = { name: '', key: '', url: '', model: '', reasoningEffort: '', contextWindow: 0, apiFormat: 'responses', authJson: {}, tomlText: '' }
  settingsForm.value.providers.push(p)
  settingsForm.value.selectedIdx = settingsForm.value.providers.length - 1
  editingNewProvider.value = true
  currentProvider.value = p
  showProviderForm.value = true
}

async function copyProvider(i) {
  const src = settingsForm.value.providers[i]
  const copy = JSON.parse(JSON.stringify(src))
  delete copy.id
  copy.name = (copy.name || t('settings.unnamed')) + t('settings.copySuffix')
  settingsForm.value.providers.splice(i + 1, 0, copy)
  await persistProviders()
}

/** 简易 TOML key=value 提取（仅解析 CodeX config.toml 所需字段） */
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
      else if ((key === 'model_reasoning_effort' || key === 'reasoning_effort') && !result.reasoning_effort) result.reasoning_effort = normalizeCodexReasoningEffort(val)
    }
    if (key === 'base_url' && !result.base_url) result.base_url = val
  }
  return result
}

async function importFromLegacy() {
  try {
    const result = await window.electronAPI?.codexImportLegacyConfig?.()
    if (!result) { ElMessage.error(t('settings.importFailedNoConn')); return }
    if (result.notFound) {
      ElMessage.warning(t('settings.importNoDataDir'))
      return
    }
    if (!result.success) { ElMessage.error(t('settings.importFailedGeneric') + (result.error || t('system.unknownError'))); return }
    const { imported } = result
    const parts = []
    if (imported.key) parts.push('API Key')
    if (imported.url) parts.push('Base URL')
    if (imported.model) parts.push('Model')
    if (imported.reasoningEffort) parts.push('Reasoning Effort')
    await loadProviders()
    if (parts.length) {
      ElMessage.success(t('settings.importedResult', { items: parts.join('、') }))
    } else {
      ElMessage.warning(t('settings.importNoConfigCodex'))
    }
  } catch (e) {
    ElMessage.error(t('settings.importFailedGeneric') + (e?.message || e))
  }
}

async function importFromFile(i) {
  const name = settingsForm.value.providers[i]?.name || t('settings.unnamed')
  const ok = await confirmDialogRef.value?.open({
    message: t('settings.codexImportOverwriteMsg', { name }),
  })
  if (!ok) return
  try {
    const tomlText = await window.electronAPI?.codexReadConfigToml?.()
    if (!tomlText) { ElMessage.warning(t('settings.importNoConfigToml')); return }
    const fields = extractTomlFields(tomlText)
    if (!fields.auth_token && !fields.base_url) { ElMessage.warning(t('settings.importNoAuthToken')); return }
    const p = settingsForm.value.providers[i]
    p.key = fields.auth_token
    p.url = fields.base_url
    p.model = fields.model
    p.reasoningEffort = normalizeCodexReasoningEffort(fields.reasoning_effort)
    p.contextWindow = normalizeCodexContextWindow(fields.context_window)
    p.apiFormat = fields.api_format || 'responses'
    p.authJson = fields.auth_token ? { OPENAI_API_KEY: fields.auth_token } : {}
    p.tomlText = tomlText
    await persistProviders()
    ElMessage.success(t('settings.importOverwritten', { name: p.name || t('settings.unnamed') }))
  } catch (e) {
    ElMessage.error(t('settings.importFailedGeneric') + (e?.message || e))
  }
}

async function removeProvider(i) {
  if (i < 0 || i >= settingsForm.value.providers.length) return
  const name = settingsForm.value.providers[i]?.name || t('settings.unnamed')
  const ok = await confirmDialogRef.value?.open({
    message: localText(`确定删除配置 "${name}" 吗？`, `Delete provider "${name}"?`),
    okText: t('common.delete'),
    cancelText: t('common.cancel'),
  })
  if (!ok) return
  settingsForm.value.providers.splice(i, 1)
  const last = settingsForm.value.providers.length - 1
  if (!settingsForm.value.providers.length) {
    settingsForm.value.activeIdx = -1
    settingsForm.value.selectedIdx = -1
  } else {
    settingsForm.value.selectedIdx = Math.min(i, last)
    if (settingsForm.value.activeIdx === i) {
      settingsForm.value.activeIdx = Math.min(i, last)
      await applyProvider(settingsForm.value.activeIdx)
    } else if (settingsForm.value.activeIdx > i) {
      settingsForm.value.activeIdx -= 1
    }
  }
  await persistProviders()
}

async function handleProviderFormSave(payload) {
  const p = payload.provider
  const idx = settingsForm.value.selectedIdx
  if (editingNewProvider.value) {
    if (idx >= 0 && idx < settingsForm.value.providers.length) {
      settingsForm.value.providers.splice(idx, 1, p)
    } else {
      settingsForm.value.providers.push(p)
      settingsForm.value.selectedIdx = settingsForm.value.providers.length - 1
    }
    if (settingsForm.value.activeIdx < 0) settingsForm.value.activeIdx = settingsForm.value.selectedIdx
    editingNewProvider.value = false
  } else if (idx >= 0 && idx < settingsForm.value.providers.length) {
    settingsForm.value.providers.splice(idx, 1, p)
  }
  const isEditingActive = settingsForm.value.selectedIdx === settingsForm.value.activeIdx
  if (isEditingActive) {
    const ok = await applyProvider(settingsForm.value.activeIdx)
    if (!ok) return
  }
  await persistProviders()
  // Consumers refresh from SQLite after this event, so emit only after the
  // edited active provider (including inline model slots) is durable.
  if (isEditingActive) emit('providerActivated')
  showProviderForm.value = false
  currentProvider.value = null
  ElMessage.success(t('settings.saved'))
}

function handleProviderFormClose() {
  if (editingNewProvider.value) {
    const idx = settingsForm.value.selectedIdx
    if (idx >= 0 && idx < settingsForm.value.providers.length) {
      const target = settingsForm.value.providers[idx]
      if (!target?.key && !target?.url && !target?.name) {
        settingsForm.value.providers.splice(idx, 1)
        const last = settingsForm.value.providers.length - 1
        settingsForm.value.selectedIdx = Math.min(idx, last)
        if (settingsForm.value.activeIdx > last) settingsForm.value.activeIdx = last
      }
    }
    editingNewProvider.value = false
  }
  showProviderForm.value = false
  currentProvider.value = null
}

function closeSettings() {
  editingNewProvider.value = false
  currentProvider.value = null
  showProviderForm.value = false
  showSettings.value = false
}


</script>

<style lang="scss" scoped>
@use '../../agentCommon/styles/settings-page' as sp;
@use '../../agentCommon/styles/settings-env';

/* 卡片、分区块、选项行、渠道列表来自公共骨架（agentCommon/styles/settings-page.scss），
   运行环境区块来自 settings-env.scss。这里只放 Codex 专有的部分。 */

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
.context-window-input { width: 150px; }
</style>
