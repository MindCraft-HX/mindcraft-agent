<template>
  <div class="env-status-bar">
    <template v-if="envChecking">
      <div class="env-row env-row-loading">
        <span class="env-item checking"><span class="env-spinner"></span>{{ $t('settings.nodeCheck') }}</span>
        <span v-if="showNpm" class="env-item checking"><span class="env-spinner"></span>{{ $t('settings.npmCheck') }}</span>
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
        <span v-if="showNpm" class="env-item" :class="envStatus.npm?.installed ? 'ok' : 'warn'">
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
          :title="$t('settings.checkUpdate')">{{ installingLabel || (envCheckingUpdate ? $t('settings.checking') : envUpdateAvailable ? `${$t('settings.updateTo')} v${envLatestVersion}` : $t('settings.checkUpdate')) }}</button>
        <span v-if="envUpdateAvailable" class="env-update-badge">{{ $t('settings.newVersion') }}</span>
        <button v-if="profile.supportsInstall && !cli?.installed"
          class="env-install-btn"
          :disabled="envInstalling || (profile.requiresNode !== false && (!envStatus.npm?.installed || !envStatus.node?.compatible))"
          @click="installCli"
          :title="profile.requiresNode !== false && !envStatus.node?.compatible ? $t('settings.needNodeHint') : (profile.requiresNode !== false && !envStatus.npm?.installed ? $t('settings.needNpmHint') : '')"
        >{{ installingLabel || $t('settings.oneClickInstall') }}</button>
        <!-- 安装中且 profile 声明了取消（ipc.cancelInstall）才有；走 npm 的安装没法中途取消，不声明。 -->
        <button v-if="envInstalling && canCancelInstall"
          type="button" class="env-cancel-btn"
          :disabled="cancelRequested"
          @click="cancelInstall"
          :title="$t('settings.cancelInstall')">{{ $t('settings.cancel') }}</button>
        <span v-if="profile.requiresNode !== false && profile.supportsInstall && !cli?.installed && !envStatus.node?.compatible" class="env-hint-inline">{{ $t('settings.needNodeHint') }}</span>
        <span v-else-if="profile.requiresNode !== false && profile.supportsInstall && !cli?.installed && !envStatus.npm?.installed" class="env-hint-inline">{{ $t('settings.needNpmHint') }}</span>
        <button class="env-refresh-btn" @click="refreshEnvironment" :title="$t('settings.redetect')">↻</button>
      </div>
      <!-- 下载型安装的进度：一行小字（已下载 x / y MiB）加一条细进度条；没有字节数可报的安装不显示这一行。 -->
      <div v-if="installProgressLabel" class="env-install-progress" data-testid="cli-install-progress">
        <span v-if="installPercent !== null" class="env-install-bar"><span class="env-install-bar-fill" :style="{ width: `${installPercent}%` }"></span></span>
        <span class="env-install-text">{{ installProgressLabel }}</span>
      </div>
      <!-- 最近一次安装失败的原因，留在环境区直到下一次安装（提示气泡几秒就没了）。 -->
      <div v-if="installError" class="env-install-error" data-testid="cli-install-error">{{ installError }}</div>
      <!-- Provider-specific install hint: one dim 12px line; providers may append a guide link via slot. -->
      <div v-if="profile.i18n.note" class="env-path-hint cli-note">{{ $t(profile.i18n.note) }}<slot name="note-append"></slot></div>
      <template v-if="showPathRow">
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
    </template>
    <template v-else>
      <span class="env-item err">{{ $t('settings.detectFailed') }}</span>
      <button class="env-refresh-btn" @click="refreshEnvironment" :title="$t('settings.redetect')">↻</button>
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
  installPercent, installProgressLabel, installingLabel, installError, canCancelInstall, cancelRequested, cancelInstall,
  checkEnvironment, checkForUpdate, extractVersion, installCli, open,
  openNodeJsDownload, refreshEnvironment, saveExecutablePath, showNpm, showPathRow,
} = useCliEnvironmentSetting({ profile: props.profile, confirm: props.confirm, t, message: ElMessage })

defineExpose({ open, checkEnvironment })
</script>

<style lang="scss" scoped>
/* 环境区块的样式与 Claude Code / Codex 的设置页是同一份：agentCommon/styles/settings-env.scss。 */
@use '../styles/settings-env';

/* 安装进度行与“取消”按钮只有公共环境区有，放在这里，不进四家共用的 settings-env.scss。
   只用 --cc-* 主题变量（四套主题都定义了这几个）。 */
.env-cancel-btn {
  height: 24px;
  padding: 0 10px;
  border-radius: 6px;
  border: 1px solid var(--cc-border-strong);
  background: transparent;
  color: var(--cc-text-secondary);
  font-size: 12px;
  font-family: inherit;
  cursor: pointer;
  white-space: nowrap;
  &:hover:not(:disabled) {
    border-color: var(--cc-border-focus);
    color: var(--cc-text);
    background: var(--cc-bg-hover);
  }
  &:disabled { opacity: 0.45; cursor: not-allowed; }
}
.env-install-progress {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 16px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--cc-text-dim);
}
.env-install-bar {
  flex: 0 0 160px;
  height: 4px;
  border-radius: 2px;
  background: var(--cc-border);
  overflow: hidden;
}
.env-install-bar-fill {
  display: block;
  height: 100%;
  border-radius: 2px;
  background: var(--cc-primary);
  transition: width 0.3s ease;
}
.env-install-text {
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.env-install-error {
  font-size: 12px;
  line-height: 1.5;
  color: var(--cc-error);
  overflow-wrap: anywhere;
}
</style>
