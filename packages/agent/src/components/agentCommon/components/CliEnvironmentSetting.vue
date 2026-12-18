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
/* 环境区块的样式与 Claude Code / Codex 的设置页是同一份：agentCommon/styles/settings-env.scss。 */
@use '../styles/settings-env';
</style>
