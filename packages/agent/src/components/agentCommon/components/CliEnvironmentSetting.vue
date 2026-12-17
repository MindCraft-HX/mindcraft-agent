<template>
  <div class="env-status-bar">
    <template v-if="envChecking">
      <div class="env-row env-row-loading">
        <span class="env-item checking"><span class="env-spinner"></span>{{ $t('settings.nodeCheck') }}</span>
        <span class="env-item checking"><span class="env-spinner"></span>{{ $t('settings.npmCheck') }}</span>
        <span class="env-item checking"><span class="env-spinner"></span>{{ $t(profile.i18n.cliCheck) }}</span>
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
        <span class="env-item" :class="cli?.installed ? 'ok' : 'err'">
          <span class="env-dot"></span>
          {{ profile.cliName }} {{ cli?.installed ? (cli.version ? `v${extractVersion(cli.version)}` : $t('settings.installed')) : $t('settings.notInstalled') }}
        </span>
        <button v-if="profile.supportsUpdates && cli?.installed"
          class="env-update-btn" :class="{ updating: envCheckingUpdate }"
          :disabled="envInstalling || envCheckingUpdate"
          @click="checkForUpdate"
          :title="$t('settings.checkUpdate')">{{ envInstalling ? $t('settings.installing') : envCheckingUpdate ? $t('settings.checking') : envUpdateAvailable ? `${$t('settings.updateTo')} v${envLatestVersion}` : $t('settings.checkUpdate') }}</button>
        <span v-if="envUpdateAvailable" class="env-update-badge">{{ $t('settings.newVersion') }}</span>
        <button v-if="profile.supportsInstall && !cli?.installed"
          class="env-install-btn"
          :disabled="envInstalling || (profile.requiresNode !== false && (!envStatus.npm?.installed || !envStatus.node?.compatible))"
          @click="installCli"
          :title="profile.requiresNode !== false && !envStatus.node?.compatible ? $t('settings.needNodeHint') : (profile.requiresNode !== false && !envStatus.npm?.installed ? $t('settings.needNpmHint') : '')"
        >{{ envInstalling ? $t('settings.installing') : $t('settings.oneClickInstall') }}</button>
        <span v-if="profile.requiresNode !== false && profile.supportsInstall && !cli?.installed && !envStatus.node?.compatible" class="env-hint-inline">{{ $t('settings.needNodeHint') }}</span>
        <span v-else-if="profile.requiresNode !== false && profile.supportsInstall && !cli?.installed && !envStatus.npm?.installed" class="env-hint-inline">{{ $t('settings.needNpmHint') }}</span>
        <button class="env-refresh-btn" @click="checkEnvironment(true)" :title="$t('settings.redetect')">↻</button>
      </div>
      <!-- Provider-specific install hint: one dim 12px line; providers may append a guide link via slot. -->
      <div v-if="profile.i18n.note" class="env-path-hint cli-note">{{ $t(profile.i18n.note) }}<slot name="note-append"></slot></div>
      <div v-if="cli?.path" class="env-path-hint" :title="cli.path">{{ $t('agent.path') }}{{ cli.path }}</div>
      <div class="env-path-row">
        <input
          class="env-path-input"
          v-model="customExePath"
          :placeholder="cli?.path || $t(profile.i18n.manualPath)"
          @keyup.enter="saveExecutablePath"
        />
        <button type="button" class="env-path-btn" @click="browseExecutable" :title="$t('settings.browse')">{{ $t('settings.browse') }}</button>
        <button type="button" class="env-path-btn save" @click="saveExecutablePath" :title="$t('common.save')">{{ $t('common.save') }}</button>
      </div>
    </template>
    <template v-else>
      <span class="env-item err">{{ $t('settings.detectFailed') }}</span>
      <button class="env-refresh-btn" @click="checkEnvironment" :title="$t('settings.redetect')">↻</button>
    </template>
  </div>
</template>

<script setup>
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus'
import { useCliEnvironmentSetting } from '../composables/useCliEnvironmentSetting.js'

const props = defineProps({
  profile: { type: Object, required: true },
  confirm: { type: Function, default: null },
})
const { t } = useI18n()
const {
  cli, customExePath, envChecking, envCheckingUpdate, envInstalling,
  envLatestVersion, envStatus, envUpdateAvailable, browseExecutable,
  checkEnvironment, checkForUpdate, extractVersion, installCli, open,
  openNodeJsDownload, saveExecutablePath,
} = useCliEnvironmentSetting({ profile: props.profile, confirm: props.confirm, t, message: ElMessage })

defineExpose({ open, checkEnvironment })
</script>

<style lang="scss" scoped>
/* Same structure and metrics as the Claude Code / Codex environment block (APISetting.vue):
   badges + [检查更新] + refresh on one row, dim helper lines, always-visible path row. */
.env-status-bar {
  display: flex; flex-direction: column; gap: 8px;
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
.env-row {
  display: flex; align-items: center; gap: 14px; flex-wrap: wrap;
}
.env-path-hint {
  font-size: 12px; color: var(--cc-text-dim); line-height: 1.5; overflow-wrap: anywhere;
}
.env-path-row {
  display: flex; align-items: center; gap: 6px; width: 100%;
}
.env-path-input {
  flex: 1; min-width: 100px; height: 28px; box-sizing: border-box;
  background: var(--cc-bg-elevated); border: 1px solid var(--cc-border-strong); border-radius: 6px;
  color: var(--cc-text); font-size: 12px; padding: 0 8px; outline: none;
  &:focus { border-color: var(--cc-primary); }
  &::placeholder { color: var(--cc-text-dim); }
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
.env-item {
  display: flex; align-items: center; gap: 5px; padding: 2px 8px; border-radius: 4px;
  &.ok { color: var(--cc-success); background: var(--cc-success-bg); }
  &.warn { color: var(--cc-warning); background: var(--cc-warning-bg); }
  &.err { color: var(--cc-error); background: var(--cc-error-bg); }
}
.env-dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; flex-shrink: 0; }
.env-install-btn {
  padding: 2px 8px; border-radius: 4px; border: 1px solid var(--cc-primary);
  background: transparent; color: var(--cc-primary); font-size: 11px; cursor: pointer;
  &:disabled { opacity: .45; cursor: not-allowed; }
  &:not(:disabled):hover { background: var(--cc-primary-bg); }
}
.env-node-link {
  color: var(--cc-primary); font-size: 11px; cursor: pointer; text-decoration: underline; white-space: nowrap;
}
.env-tip { color: var(--cc-warning); font-size: 10px; }
.env-hint-inline { color: var(--cc-warning); font-size: 11px; white-space: nowrap; }
.env-divider { color: var(--cc-border-strong); }
.env-update-btn {
  padding: 2px 8px; border-radius: 4px; border: 1px solid var(--cc-success-border);
  background: transparent; color: var(--cc-success); font-size: 11px; cursor: pointer;
  &:hover:not(:disabled) { background: var(--cc-success-bg); }
  &.updating { opacity: 0.5; cursor: not-allowed; }
}
.env-update-badge {
  padding: 1px 6px; border-radius: 3px; background: var(--cc-warning-bg);
  color: var(--cc-warning); font-size: 10px; font-weight: 600;
}
.env-refresh-btn {
  margin-left: auto; background: none; border: none; color: var(--cc-text-dim);
  font-size: 13px; cursor: pointer; padding: 0 2px;
  &:hover { color: var(--cc-text-muted); }
}
</style>
