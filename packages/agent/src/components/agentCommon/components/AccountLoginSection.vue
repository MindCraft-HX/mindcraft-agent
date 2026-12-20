<template>
  <div class="account-login-section" data-testid="account-login">
    <div class="account-row">
      <span class="account-title">{{ title }}</span>
      <div class="account-area">
        <span class="env-item account-badge" :class="badgeClass" data-testid="account-login-badge">
          <span class="env-dot"></span>{{ badgeText }}
        </span>
        <slot name="badge-extra"></slot>
        <span v-if="modelText" class="account-model">{{ modelText }}</span>
        <template v-if="!busy && (!loggedIn || showStartWhenLoggedIn)">
          <button
            type="button"
            class="account-btn"
            :disabled="starting"
            data-testid="account-login-start"
            @click="$emit('start')"
          >{{ $t(starting ? labels.starting : labels.start) }}</button>
        </template>
        <button
          v-if="busy"
          type="button"
          class="account-btn secondary"
          data-testid="account-login-cancel"
          @click="$emit('cancel')"
        >{{ $t(labels.cancel) }}</button>
        <button
          type="button"
          class="env-refresh-btn account-refresh"
          :class="{ spinning: starting || refreshing }"
          :disabled="starting || refreshing"
          :title="$t('settings.redetect')"
          data-testid="account-login-refresh"
          @click="$emit('refresh')"
        >↻</button>
      </div>
    </div>

    <div v-if="busy || loggingOut" class="account-progress" data-testid="account-login-progress" aria-hidden="true">
      <span class="account-progress-bar"></span>
    </div>

    <div
      v-if="loggedIn || accountText"
      class="account-status-card"
      :class="{ 'is-busy': loggingOut }"
      data-testid="account-login-status"
    >
      <div class="account-status-head">
        <span class="account-status-dot" :class="loggedIn ? 'is-on' : 'is-off'"></span>
        <div class="account-status-main">
          <div class="account-status-label">{{ accountLabel || $t(labels.accountInfo) }}</div>
          <div class="account-status-value" data-testid="account-login-account">{{ accountText || badgeText }}</div>
          <div v-if="accountDetail" class="account-status-detail">{{ accountDetail }}</div>
        </div>
        <div v-if="loggedIn" class="account-status-actions">
          <button
            v-if="showSwitch"
            type="button"
            class="account-btn secondary"
            :disabled="loggingOut || starting"
            data-testid="account-login-switch"
            @click="$emit('switch-account')"
          >{{ $t(labels.switchAccount) }}</button>
          <button
            v-if="showLogout"
            type="button"
            class="account-btn subtle"
            :disabled="loggingOut || logoutDisabled || starting"
            data-testid="account-login-logout"
            @click="$emit('logout')"
          >{{ loggingOut ? $t(labels.loggingOut) : $t(labels.logout) }}</button>
        </div>
      </div>
      <div v-if="modelSummary" class="account-status-meta" data-testid="account-login-model">{{ modelSummary }}</div>
      <div
        v-if="loggedIn && accountAction && accountAction.labelKey"
        class="account-status-official"
        data-testid="account-login-official-action"
      >
        <button
          type="button"
          class="account-btn secondary account-status-action-btn"
          :data-testid="accountAction.testId || 'account-login-action'"
          @click="$emit('action', accountAction)"
        >{{ $t(accountAction.labelKey) }}</button>
        <span
          v-if="accountAction.hintKey"
          class="account-status-note"
          data-testid="account-login-action-hint"
        >{{ $t(accountAction.hintKey) }}</span>
      </div>
    </div>

    <div v-if="hint" class="account-hint">{{ hint }}</div>

    <div v-if="url" class="account-url-card" data-testid="account-login-url-card">
      <p v-if="urlHint" class="account-url-hint">{{ urlHint }}</p>
      <div class="account-url" :title="url">{{ url }}</div>
      <div class="account-actions">
        <button type="button" class="env-path-btn save" data-testid="account-login-open" @click="$emit('open')">{{ $t(labels.open) }}</button>
        <button type="button" class="env-path-btn" data-testid="account-login-copy" @click="$emit('copy')">{{ $t(labels.copy) }}</button>
        <button v-if="showOpenSystem" type="button" class="env-path-btn" data-testid="account-login-open-system" @click="$emit('open-system')">{{ $t(labels.openSystem) }}</button>
      </div>
    </div>

    <details v-if="showPaste" class="account-paste" data-testid="account-login-paste" :open="!pasteCollapsed">
      <summary class="account-paste-summary">
        <span class="account-paste-summary-text">{{ pasteLabel || $t(labels.pasteSection) }}</span>
        <span class="account-paste-chevron" aria-hidden="true">›</span>
      </summary>
      <div class="account-paste-body">
        <label v-if="pasteLabel" for="account-login-paste-input" class="account-paste-label">{{ pasteLabel }}</label>
        <div class="account-paste-row">
          <input
            id="account-login-paste-input"
            ref="pasteInputEl"
            class="env-path-input"
            autocomplete="off"
            data-testid="account-login-paste-input"
            :value="pasteValue"
            @input="$emit('update:pasteValue', $event.target.value)"
          />
          <button
            type="button"
            class="env-path-btn save"
            :disabled="submitDisabled || !(pasteValue || '').trim()"
            data-testid="account-login-submit"
            @click="$emit('submit', (pasteValue || '').trim())"
          >{{ $t(labels.submit) }}</button>
        </div>
      </div>
    </details>

    <slot name="error">
      <div v-if="error" class="account-error" data-testid="account-login-error">{{ error }}</div>
    </slot>
    <div v-if="warning" class="account-warning" data-testid="account-login-warning">{{ warning }}</div>
    <slot name="footer"></slot>
  </div>
</template>

<script setup>
import { nextTick, ref, watch } from 'vue'

const props = defineProps({
  title: { type: String, default: '' },
  badgeClass: { type: String, default: '' },
  badgeText: { type: String, default: '' },
  modelText: { type: String, default: '' },
  hint: { type: String, default: '' },
  busy: { type: Boolean, default: false },
  starting: { type: Boolean, default: false },
  refreshing: { type: Boolean, default: false },
  error: { type: String, default: '' },
  warning: { type: String, default: '' },
  url: { type: String, default: '' },
  urlHint: { type: String, default: '' },
  showPaste: { type: Boolean, default: false },
  pasteCollapsed: { type: Boolean, default: false },
  pasteLabel: { type: String, default: '' },
  pasteValue: { type: String, default: '' },
  // 账号登录状态卡片：已登录时展示账号信息与登出 / 切换账号动作。
  loggedIn: { type: Boolean, default: false },
  accountText: { type: String, default: '' },
  accountDetail: { type: String, default: '' },
  accountLabel: { type: String, default: '' },
  modelSummary: { type: String, default: '' },
  loggingOut: { type: Boolean, default: false },
  logoutDisabled: { type: Boolean, default: false },
  showLogout: { type: Boolean, default: true },
  showSwitch: { type: Boolean, default: true },
  showStartWhenLoggedIn: { type: Boolean, default: false },
  showOpenSystem: { type: Boolean, default: true },
  // 提交授权码/回调地址必须由用户显式点击“提交/确认登录”；提交进行中禁用按钮避免重复提交。
  submitDisabled: { type: Boolean, default: false },
  // 账号卡的可配置扩展动作（由 profile/父级传入 labelKey、hintKey、testId 等，公共组件不写死 provider）。
  accountAction: { type: Object, default: null },
  labels: {
    type: Object,
    default: () => ({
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
    }),
  },
})

defineEmits([
  'start', 'cancel', 'refresh', 'submit', 'copy', 'open', 'open-system',
  'logout', 'switch-account', 'action', 'update:pasteValue',
])

const pasteInputEl = ref(null)
function focusPasteInput() {
  if (!props.showPaste) return
  nextTick(() => {
    try { pasteInputEl.value?.focus?.() } catch (_) {}
  })
}
// 只做自动聚焦；粘贴/输入不会自动提交，用户需显式点击“提交/确认登录”。
watch(() => props.showPaste, visible => { if (visible) focusPasteInput() })
watch(() => props.url, url => { if (url && props.showPaste) focusPasteInput() })
</script>

<style lang="scss" scoped>
@use '../styles/settings-env';

.account-login-section {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.account-row {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 28px;
  min-width: 0;
  margin-top: 12px;
  flex-wrap: wrap;
}
.account-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--cc-text);
  white-space: nowrap;
  flex-shrink: 0;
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
.account-refresh {
  transition: border-color 0.15s, color 0.15s, background 0.15s, transform 0.15s;
  &:hover:not(:disabled) { transform: rotate(30deg); }
}
.account-btn {
  height: 28px;
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0 12px;
  border: 1px solid var(--cc-primary);
  border-radius: 6px;
  background: var(--cc-bg-elevated);
  color: var(--cc-primary);
  font-size: 12px;
  font-family: inherit;
  cursor: pointer;
  white-space: nowrap;
  transition: color 0.15s, background 0.15s, border-color 0.15s, box-shadow 0.15s, opacity 0.15s;
  &:hover:not(:disabled) {
    border-color: var(--cc-primary);
    background: var(--cc-primary-bg);
    color: var(--cc-primary);
    box-shadow: 0 1px 4px var(--cc-shadow-light);
  }
  &:active:not(:disabled) { opacity: 0.85; }
  &.secondary {
    border-color: var(--cc-border-strong);
    color: var(--cc-text-secondary);
    &:hover:not(:disabled) {
      border-color: var(--cc-border-focus);
      background: var(--cc-bg-hover);
      color: var(--cc-text);
    }
  }
  &.subtle {
    border-color: var(--cc-border);
    background: transparent;
    color: var(--cc-text-dim);
    &:hover:not(:disabled) {
      border-color: var(--cc-error-border);
      background: var(--cc-error-bg);
      color: var(--cc-error);
    }
  }
  &:disabled { opacity: 0.45; cursor: not-allowed; }
}

.account-progress {
  position: relative;
  height: 2px;
  margin-top: 8px;
  border-radius: 2px;
  background: var(--cc-border);
  overflow: hidden;
}
.account-progress-bar {
  position: absolute;
  inset: 0;
  width: 40%;
  border-radius: 2px;
  background: var(--cc-primary);
  animation: account-progress-slide 1.15s ease-in-out infinite;
}
@keyframes account-progress-slide {
  0% { transform: translateX(-120%); }
  100% { transform: translateX(280%); }
}

.account-status-card {
  margin-top: 10px;
  padding: 10px 12px;
  border: 1px solid var(--cc-border);
  border-radius: 10px;
  background: var(--cc-bg-secondary);
  transition: border-color 0.18s, background 0.18s, opacity 0.18s;
  &.is-busy { opacity: 0.78; }
}
.account-status-head {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  min-width: 0;
}
.account-status-dot {
  width: 8px;
  height: 8px;
  margin-top: 5px;
  border-radius: 50%;
  flex-shrink: 0;
  background: var(--cc-text-dim);
  &.is-on {
    background: var(--cc-success);
    box-shadow: 0 0 0 3px var(--cc-success-bg);
  }
  &.is-off { background: var(--cc-warning); }
}
.account-status-main {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.account-status-label {
  font-size: 11px;
  letter-spacing: 0.02em;
  color: var(--cc-text-dim);
}
.account-status-value {
  font-size: 13px;
  font-weight: 600;
  color: var(--cc-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.account-status-detail {
  font-size: 12px;
  line-height: 1.45;
  color: var(--cc-text-secondary);
  overflow-wrap: anywhere;
}
.account-status-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  justify-content: flex-end;
  flex-shrink: 0;
}
.account-status-meta {
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--cc-border-light);
  font-size: 12px;
  line-height: 1.5;
  color: var(--cc-text-dim);
  overflow-wrap: anywhere;
}
.account-status-official {
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--cc-border-light);
  display: flex;
  align-items: center;
  gap: 8px 10px;
  flex-wrap: wrap;
  min-width: 0;
}
.account-status-action-btn {
  height: 26px;
  padding: 0 10px;
}
.account-status-note {
  min-width: 0;
  flex: 1 1 220px;
  font-size: 12px;
  line-height: 1.45;
  color: var(--cc-text-dim);
  overflow-wrap: anywhere;
}

.account-hint {
  margin-top: 6px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--cc-text-dim);
}
.account-url-card,
.account-paste {
  margin-top: 12px;
  padding: 12px;
  border: 1px solid var(--cc-border);
  border-radius: 10px;
  background: var(--cc-bg-tertiary);
  transition: border-color 0.18s, box-shadow 0.18s;
  &:hover { border-color: var(--cc-border-strong); }
}
.account-url-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.account-url-hint {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--cc-text-dim);
}
.account-url {
  padding: 7px 9px;
  border: 1px solid var(--cc-border);
  border-radius: 6px;
  background: var(--cc-bg-secondary);
  font-size: 12px;
  font-family: 'Cascadia Code', Consolas, monospace;
  color: var(--cc-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  user-select: all;
}
.account-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.account-paste {
  display: block;
  padding: 0;
}
.account-paste-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px;
  font-size: 12px;
  font-weight: 500;
  color: var(--cc-text-secondary);
  cursor: pointer;
  list-style: none;
  user-select: none;
  transition: color 0.15s, background 0.15s;
  &::-webkit-details-marker { display: none; }
  &:hover { color: var(--cc-text); background: var(--cc-bg-hover); }
}
.account-paste-chevron {
  display: inline-block;
  font-size: 15px;
  line-height: 1;
  color: var(--cc-text-dim);
  transition: transform 0.18s ease;
}
.account-paste[open] .account-paste-chevron { transform: rotate(90deg); }
.account-paste-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px 12px;
  border-top: 1px solid var(--cc-border-light);
}
.account-paste-label {
  font-size: 12px;
  font-weight: 500;
  line-height: 1.4;
  color: var(--cc-text-secondary);
}
.account-paste-row {
  display: flex;
  gap: 6px;
  min-width: 0;
}
.account-model {
  min-width: 0;
  font-size: 12px;
  color: var(--cc-text-dim);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.account-error,
.account-warning {
  margin-top: 8px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid transparent;
  font-size: 12px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.account-error {
  color: var(--cc-error);
  background: var(--cc-error-bg);
  border-color: var(--cc-error-border);
}
.account-warning {
  color: var(--cc-warning);
  background: var(--cc-warning-bg);
  border-color: var(--cc-warning-border);
}
</style>
