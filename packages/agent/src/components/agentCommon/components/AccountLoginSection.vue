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
        <button
          v-if="!busy"
          type="button"
          class="account-btn"
          :disabled="starting"
          data-testid="account-login-start"
          @click="$emit('start')"
        >{{ $t(starting ? labels.starting : labels.start) }}</button>
        <button
          v-else
          type="button"
          class="account-btn secondary"
          data-testid="account-login-cancel"
          @click="$emit('cancel')"
        >{{ $t(labels.cancel) }}</button>
        <button
          type="button"
          class="env-refresh-btn account-refresh"
          :disabled="starting"
          :title="$t('settings.redetect')"
          data-testid="account-login-refresh"
          @click="$emit('refresh')"
        >↻</button>
      </div>
    </div>
    <div v-if="hint" class="account-hint">{{ hint }}</div>
    <div v-if="url" class="account-url-card" data-testid="account-login-url-card">
      <p v-if="urlHint" class="account-url-hint">{{ urlHint }}</p>
      <div class="account-url" :title="url">{{ url }}</div>
      <div class="account-actions">
        <button type="button" class="env-path-btn save" data-testid="account-login-open" @click="$emit('open')">{{ $t(labels.open) }}</button>
        <button type="button" class="env-path-btn" data-testid="account-login-copy" @click="$emit('copy')">{{ $t(labels.copy) }}</button>
        <button type="button" class="env-path-btn" data-testid="account-login-open-system" @click="$emit('open-system')">{{ $t(labels.openSystem) }}</button>
      </div>
    </div>
    <div v-if="showPaste" class="account-paste" data-testid="account-login-paste">
      <label v-if="pasteLabel" for="account-login-paste-input" class="account-paste-label">{{ pasteLabel }}</label>
      <div class="account-paste-row">
        <input
          id="account-login-paste-input"
          class="env-path-input"
          autocomplete="off"
          :value="pasteValue"
          @input="$emit('update:pasteValue', $event.target.value)"
          @keyup.enter="$emit('submit', (pasteValue || '').trim())"
        />
        <button
          type="button"
          class="env-path-btn save"
          :disabled="!(pasteValue || '').trim()"
          data-testid="account-login-submit"
          @click="$emit('submit', (pasteValue || '').trim())"
        >{{ $t(labels.submit) }}</button>
      </div>
    </div>
    <slot name="error">
      <div v-if="error" class="account-error" data-testid="account-login-error">{{ error }}</div>
    </slot>
    <div v-if="warning" class="account-warning" data-testid="account-login-warning">{{ warning }}</div>
    <slot name="footer"></slot>
  </div>
</template>

<script setup>
defineProps({
  title: { type: String, default: '' },
  badgeClass: { type: String, default: '' },
  badgeText: { type: String, default: '' },
  modelText: { type: String, default: '' },
  hint: { type: String, default: '' },
  busy: { type: Boolean, default: false },
  starting: { type: Boolean, default: false },
  error: { type: String, default: '' },
  warning: { type: String, default: '' },
  url: { type: String, default: '' },
  urlHint: { type: String, default: '' },
  showPaste: { type: Boolean, default: false },
  pasteLabel: { type: String, default: '' },
  pasteValue: { type: String, default: '' },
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
    }),
  },
})

defineEmits(['start', 'cancel', 'refresh', 'submit', 'copy', 'open', 'open-system', 'update:pasteValue'])
</script>

<style lang="scss" scoped>
@use '../styles/settings-env';

.account-login-section {
  min-width: 0;
}

.account-row {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 28px;
  min-width: 0;
  margin-top: 12px;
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
  transition: color 0.12s, background 0.12s, border-color 0.12s;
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
  &:disabled { opacity: 0.45; cursor: not-allowed; }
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
  border-radius: 8px;
  background: var(--cc-bg-tertiary);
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
  font-size: 12px;
  font-family: 'Cascadia Code', Consolas, monospace;
  color: var(--cc-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.account-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.account-paste {
  gap: 6px;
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
  font-size: 12px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.account-error { color: var(--cc-error); }
.account-warning { color: var(--cc-warning); }
</style>
