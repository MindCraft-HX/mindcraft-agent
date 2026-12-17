<template>
  <div v-if="visible" class="pf-overlay" data-testid="channel-form">
    <div class="pf-panel">
      <div class="pf-header">
        <span class="pf-title">{{ isNew ? $t('settings.addConfig') : $t('settings.editConfig') }}</span>
        <button class="pf-close" @click="onClose">×</button>
      </div>
      <div class="pf-body">
        <div class="avatar-row">
          <div class="pf-avatar">{{ avatarLetter }}</div>
        </div>

        <div class="setting-group">
          <div class="provider-name-row">
            <div class="provider-name-field">
              <label class="setting-label">{{ $t('settings.name') }}</label>
              <input class="setting-input" v-model="form.name" :placeholder="$t('settings.namePlaceholder')" />
            </div>
            <div class="provider-name-field">
              <label class="setting-label">{{ $t('settings.remark') }}</label>
              <input class="setting-input" v-model="form.note" :placeholder="$t('settings.remarkOptional')" />
            </div>
          </div>
        </div>

        <div class="setting-group">
          <label class="setting-label">API Key</label>
          <div class="setting-row">
            <input
              class="setting-input"
              :type="showKey ? 'text' : 'password'"
              v-model="form.key"
              autocomplete="new-password"
              :placeholder="hadApiKey ? $t('agent.keepExistingApiKey') : $t('agent.enterApiKey')"
            />
            <button class="setting-eye" @click="showKey = !showKey">{{ showKey ? $t('common.hide') : $t('common.show') }}</button>
          </div>
        </div>

        <div class="setting-group">
          <label class="setting-label">
            {{ kind === 'antigravity' ? $t('agent.antigravityBaseUrl') : $t('agent.cbBaseUrl') }}
            <span v-if="kind === 'antigravity'" class="setting-hint">{{ $t('settings.optional') }}</span>
          </label>
          <input class="setting-input" v-model="form.url" :placeholder="urlPlaceholder" />
          <div v-if="kind === 'antigravity'" class="setting-tip">{{ $t('agent.geminiEndpointHint') }}</div>
        </div>

        <div class="setting-group">
          <label class="setting-label">{{ $t('settings.modelName') }}</label>
          <input
            class="setting-input"
            v-model="form.model"
            :list="modelListId"
            :placeholder="kind === 'antigravity' ? $t('agent.modelIdPlaceholder') : $t('settings.modelNamePlaceholder')"
          />
          <datalist :id="modelListId">
            <option v-for="option in modelOptions" :key="option.id" :value="option.id">{{ option.name }}</option>
          </datalist>
        </div>

        <div class="setting-group">
          <label class="setting-label">{{ $t('agent.thinkingEffort') }}</label>
          <div class="setting-select-wrap">
            <select class="setting-input setting-select" v-model="form.effort">
              <option value="">{{ $t('agent.followSessionDefault') }}</option>
              <option v-for="option in effortOptions" :key="option.id" :value="option.id">{{ option.name }}</option>
            </select>
            <span class="setting-select-arrow">▾</span>
          </div>
        </div>

        <div class="setting-group">
          <label class="setting-label">{{ kind === 'codebuddy' ? $t('agent.cbDefaultRunMode') : $t('agent.antigravityDefaultRunMode') }}</label>
          <div class="setting-select-wrap">
            <select v-if="kind === 'codebuddy'" class="setting-input setting-select" v-model="form.permissionMode">
              <option value="readonly">{{ $t('agent.runModeReadonly') }}</option>
              <option value="auto">{{ $t('agent.runModeAuto') }}</option>
            </select>
            <select v-else class="setting-input setting-select" v-model="form.runMode">
              <option value="default">{{ $t('agent.antigravityRunModeDefault') }}</option>
              <option value="accept-edits">{{ $t('agent.antigravityRunModeAcceptEdits') }}</option>
              <option value="plan">{{ $t('agent.antigravityRunModePlan') }}</option>
            </select>
            <span class="setting-select-arrow">▾</span>
          </div>
        </div>

        <div v-if="kind === 'antigravity'" class="setting-group">
          <label class="setting-checkbox">
            <input type="checkbox" v-model="form.noProxy" />
            <span>{{ $t('agent.antigravityNoProxy') }}</span>
          </label>
        </div>
      </div>
      <div class="pf-footer">
        <button class="settings-btn cancel" @click="onClose">{{ $t('common.cancel') }}</button>
        <button class="settings-btn primary" :disabled="saving" @click="onSave">{{ $t('common.save') }}</button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus'

const { t } = useI18n()

const props = defineProps({
  visible: { type: Boolean, default: false },
  provider: { type: Object, default: null },
  isNew: { type: Boolean, default: false },
  /** Renderer-facing flag: the stored row already has a key, so a blank input keeps it. */
  hadApiKey: { type: Boolean, default: false },
  kind: { type: String, default: 'antigravity' },
  modelOptions: { type: Array, default: () => [] },
  effortOptions: { type: Array, default: () => [] },
  saving: { type: Boolean, default: false },
})
const emit = defineEmits(['save', 'close'])

const GOOGLE_BASE_URL = 'https://generativelanguage.googleapis.com'
const modelListId = computed(() => `channel-model-options-${props.kind}`)
const urlPlaceholder = computed(() => (props.kind === 'antigravity'
  ? GOOGLE_BASE_URL
  : 'https://api.example.com/v1/chat/completions'))

const showKey = ref(false)
const form = reactive({ name: '', note: '', key: '', url: '', model: '', effort: '', runMode: 'default', noProxy: true, permissionMode: 'readonly' })

const avatarLetter = computed(() => {
  const name = String(form.name || '').trim()
  return name ? name[0].toUpperCase() : 'D'
})

watch(() => props.visible, (visible) => {
  if (visible) initFromProps()
}, { immediate: true })

function initFromProps() {
  showKey.value = false
  const provider = props.provider || {}
  form.name = provider.name || ''
  form.note = provider.note || ''
  form.key = provider.key || ''
  form.url = provider.url || ''
  form.model = provider.model || ''
  form.effort = provider.effort || provider.thoughtLevel || ''
  form.runMode = ['default', 'accept-edits', 'plan'].includes(provider.runMode) ? provider.runMode : 'default'
  form.noProxy = provider.noProxy !== false
  form.permissionMode = provider.permissionMode === 'auto' ? 'auto' : 'readonly'
}

function onClose() {
  emit('close')
}

function onSave() {
  if (props.saving) return
  if (!String(form.name || '').trim()) {
    ElMessage.error(t('settings.pleaseSetName'))
    return
  }
  if (!String(form.key || '').trim() && !props.hadApiKey) {
    ElMessage.error(t('settings.pleaseSetApiKey'))
    return
  }
  if (props.kind === 'codebuddy' && !String(form.url || '').trim()) {
    ElMessage.error(t('settings.pleaseSetBaseUrl'))
    return
  }
  emit('save', {
    ...(props.provider || {}),
    name: form.name.trim(),
    note: form.note,
    key: form.key,
    url: String(form.url || '').trim(),
    model: String(form.model || '').trim(),
    effort: form.effort,
    ...(props.kind === 'codebuddy'
      ? { permissionMode: form.permissionMode }
      : { thoughtLevel: form.effort, runMode: form.runMode, noProxy: form.noProxy }),
  })
}
</script>

<style lang="scss" scoped>
.pf-overlay {
  position: fixed; inset: 0; background: var(--cc-overlay-bg);
  z-index: 250; display: flex; align-items: center; justify-content: center;
}
.pf-panel {
  width: 640px; max-width: 100%; max-height: 85vh; background: var(--cc-bg-secondary);
  border: 1px solid var(--cc-border); border-radius: 10px;
  box-shadow: 0 20px 60px var(--cc-shadow);
  display: flex; flex-direction: column; overflow: hidden;
}
.pf-header {
  display: flex; align-items: center; justify-content: space-between;
  padding: 13px 16px 11px; border-bottom: 1px solid var(--cc-border);
  flex-shrink: 0;
}
.pf-title { font-size: 13px; font-weight: 600; color: var(--cc-text); }
.pf-close {
  width: 24px; height: 24px; border-radius: 5px; background: none;
  border: none; color: var(--cc-text-dim); font-size: 16px; cursor: pointer;
  display: flex; align-items: center; justify-content: center;
}
.pf-close:hover { background: var(--cc-bg-hover); color: var(--cc-text); }
.pf-body {
  flex: 1; padding: 14px 16px; display: flex; flex-direction: column;
  gap: 14px; overflow-y: auto;
}
.pf-footer {
  display: flex; gap: 8px; justify-content: flex-end;
  padding: 10px 16px; border-top: 1px solid var(--cc-border); flex-shrink: 0;
}
.avatar-row { display: flex; justify-content: center; }
.pf-avatar {
  width: 48px; height: 48px; border-radius: 12px;
  background: var(--cc-primary-bg); color: var(--cc-primary);
  font-size: 20px; font-weight: 700;
  display: flex; align-items: center; justify-content: center;
}
.setting-group { display: flex; flex-direction: column; gap: 5px; }
.setting-label { font-size: 12px; color: var(--cc-text-secondary); font-weight: 500; }
.setting-hint { color: var(--cc-text-dim); font-weight: 400; }
.setting-tip { font-size: 12px; color: var(--cc-text-dim); line-height: 1.4; }
.setting-row { display: flex; gap: 6px; }
.provider-name-row { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.provider-name-field { display: flex; flex-direction: column; gap: 4px; }
.setting-input {
  flex: 1; width: 100%; box-sizing: border-box;
  background: var(--cc-bg-tertiary); border: 1px solid var(--cc-border); border-radius: 6px;
  padding: 7px 10px; color: var(--cc-text); font-size: 13px; outline: none;
  font-family: 'Cascadia Code', Consolas, monospace; transition: border-color 0.15s;
}
.setting-input:focus { border-color: var(--cc-primary); }
.setting-input::placeholder { color: var(--cc-border-strong); }
.setting-select-wrap { position: relative; width: 100%; }
.setting-select {
  width: 100%; display: block; appearance: none;
  -webkit-appearance: none; -moz-appearance: none;
  padding-right: 36px; cursor: pointer;
  background: var(--cc-bg-tertiary); font-family: inherit;
}
.setting-select:hover { border-color: var(--cc-border-strong); }
.setting-select-arrow {
  position: absolute; right: 12px; top: 50%;
  transform: translateY(-50%);
  color: var(--cc-text-muted); font-size: 14px; line-height: 1;
  font-weight: 700; pointer-events: none;
}
.setting-select:focus + .setting-select-arrow { color: var(--cc-primary); }
.setting-select option { background: var(--cc-bg-tertiary); color: var(--cc-text); }
.setting-eye {
  width: 44px; border-radius: 6px; background: var(--cc-bg-elevated); border: 1px solid var(--cc-border);
  color: var(--cc-text-dim); cursor: pointer; font-size: 12px; flex-shrink: 0;
}
.setting-eye:hover { background: var(--cc-bg-hover); }
.setting-checkbox {
  display: flex; align-items: center; gap: 7px;
  font-size: 12px; color: var(--cc-text-muted); cursor: pointer; user-select: none;
}
.settings-btn {
  height: 30px; padding: 0 16px; border-radius: 6px;
  font-size: 13px; cursor: pointer; border: 1px solid transparent;
  transition: background 0.15s;
}
.settings-btn.primary { background: var(--cc-primary); color: var(--cc-btn-primary-text); }
.settings-btn.primary:hover:not(:disabled) { background: var(--cc-primary-hover); }
.settings-btn.primary:disabled { opacity: .55; cursor: not-allowed; }
.settings-btn.cancel {
  background: var(--cc-bg-hover); border-color: var(--cc-border-strong); color: var(--cc-text-muted);
}
.settings-btn.cancel:hover { background: var(--cc-border-strong); color: var(--cc-text); }
</style>
