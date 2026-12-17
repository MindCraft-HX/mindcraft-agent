<template>
  <div v-if="visible" class="pf-overlay">
    <div class="pf-panel" @click.stop>
      <div class="pf-header">
        <span class="pf-title">{{ isNew ? $t('settings.addProvider') : $t('settings.editProvider') }}</span>
        <button class="pf-close" @click="onClose">×</button>
      </div>
      <div class="pf-body">
        <div class="avatar-row">
          <div class="pf-avatar">{{ avatarLetter }}</div>
        </div>

        <div class="setting-group">
          <label class="setting-label">{{ $t('settings.providerName') }}</label>
          <input class="setting-input" v-model="form.name" placeholder="default" />
        </div>

        <div class="setting-group">
          <label class="setting-label">API Key</label>
          <div class="setting-tip">{{ $t('settings.apiKeyHintOpenAI') }}<a class="setting-link" @click="openKeyApply">{{ $t('settings.applyApiKeyShort') }}</a>
          </div>
          <div class="setting-row">
            <input
              class="setting-input"
              :type="showKey ? 'text' : 'password'"
              v-model="form.key"
              placeholder="sk-..."
            />
            <button class="setting-eye" @click="showKey = !showKey">{{ showKey ? $t('common.hide') : $t('common.show') }}</button>
          </div>
        </div>

        <div class="setting-group">
          <label class="setting-label">{{ $t('settings.apiUrl') }}</label>
          <ApiBaseInput
            :model-value="form.url"
            agent-type="codex"
            input-class="setting-input"
            placeholder="https://api.mindcraft.com.cn/v1"
            @update:model-value="updateBaseUrl"
            @preset-selected="applyApiBasePreset"
          />
        </div>

        <div class="setting-group">
          <label class="setting-label">{{ $t('settings.modelName') }}</label>
          <input class="setting-input" v-model="form.model" :placeholder="$t('settings.modelNamePlaceholder')" />
        </div>

        <div class="setting-group">
          <label class="setting-label">{{ $t('agent.altModel1') }}</label>
          <input class="setting-input" v-model="altModels[0]" :placeholder="$t('agent.altModelPlaceholder')" />
        </div>
        <div class="setting-group">
          <label class="setting-label">{{ $t('agent.altModel2') }}</label>
          <input class="setting-input" v-model="altModels[1]" :placeholder="$t('agent.altModelPlaceholder')" />
        </div>
        <div class="setting-group">
          <label class="setting-label">{{ $t('agent.altModel3') }}</label>
          <input class="setting-input" v-model="altModels[2]" :placeholder="$t('agent.altModelPlaceholder')" />
        </div>

        <div class="setting-group">
          <label class="setting-label">Reasoning Effort</label>
          <select class="setting-input" v-model="reasoningEffort">
            <option v-for="level in effortLevels" :key="level" :value="level">{{ level }}</option>
          </select>
          <div v-if="!supportsMaxUltra" class="setting-tip">{{ $t('agent.maxUltraVersionHint') }}</div>
        </div>

        <div class="setting-group">
          <label class="setting-label">{{ $t('agent.apiFormat') }}</label>
          <div class="setting-tip">{{ $t('agent.proxyHint') }}</div>
          <select class="setting-input" v-model="apiFormat">
            <option value="responses">{{ $t('agent.apiFormatResponses') }}</option>
            <option value="chat">{{ $t('agent.apiFormatChat') }}</option>
          </select>
        </div>

        <div class="setting-group">
          <label class="setting-label">auth.json <span class="required">*</span></label>
          <textarea class="json-editor" v-model="authJsonText" spellcheck="false"></textarea>
          <button class="fmt-btn" @click="formatAuthJson">{{ $t('settings.format') }}</button>
        </div>

        <div class="setting-group">
          <label class="setting-label">config.toml</label>
          <div class="setting-tip">{{ $t('settings.configPreviewHint') }}</div>
          <textarea class="json-editor toml-editor" v-model="tomlText" spellcheck="false"></textarea>
          <button class="fmt-btn" @click="formatToml">{{ $t('settings.format') }}</button>
        </div>
      </div>
      <div class="pf-footer">
        <button class="settings-btn cancel" @click="onClose">{{ $t('common.cancel') }}</button>
        <button class="settings-btn primary" @click="onSave">{{ $t('common.save') }}</button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, reactive, computed, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus'
import ApiBaseInput from '../../agentCommon/components/ApiBaseInput.vue'

const { t } = useI18n()
import {
  buildManagedProviderToml,
  extractProviderDraftFromToml,
  mergeManagedProviderToml,
  normalizeCodexReasoningEffort,
} from '../utils/providerToml.mjs'

import {
  getCodexReasoningEfforts,
  supportsCodexMaxUltraReasoningEffort,
} from '../utils/normalizeReasoningEffort.mjs'

const props = defineProps({
  visible: { type: Boolean, default: false },
  provider: { type: Object, default: null },
  isNew: { type: Boolean, default: false },
  cliVersion: { type: String, default: '' },
})

const emit = defineEmits(['save', 'close'])

const showKey = ref(false)
const hydratingFromProps = ref(false)
const form = reactive({ name: '', key: '', url: '', model: '' })
const reasoningEffort = ref('')
const apiFormat = ref('responses')
const altModels = ref(['', '', ''])
const authJsonText = ref('')
const tomlText = ref('')
const effortLevels = computed(() => getCodexReasoningEfforts(props.cliVersion).filter(level => level !== 'minimal'))
const supportsMaxUltra = computed(() => supportsCodexMaxUltraReasoningEffort(props.cliVersion))

const avatarLetter = computed(() => {
  const n = form.name.trim()
  return n ? n[0].toUpperCase() : 'D'
})

watch(() => props.visible, (visible) => {
  if (visible) initFromProps()
}, { immediate: true })

watch(() => props.cliVersion, (version) => {
  if (!version) return
  const normalized = normalizeCodexReasoningEffort(reasoningEffort.value, { cliVersion: version })
  if (normalized !== reasoningEffort.value) reasoningEffort.value = normalized
})

watch(() => form.key, (key) => {
  try {
    const parsed = JSON.parse(authJsonText.value)
    if (parsed.OPENAI_API_KEY !== key) {
      parsed.OPENAI_API_KEY = key
      authJsonText.value = JSON.stringify(parsed, null, 2)
    }
  } catch {}
})

watch(
  () => [form.name, form.url, form.model, reasoningEffort.value, apiFormat.value, altModels.value[0], altModels.value[1], altModels.value[2]],
  () => {
    if (hydratingFromProps.value) return
    syncManagedTomlFromForm()
  },
)

function initFromProps() {
  hydratingFromProps.value = true
  showKey.value = false

  const provider = props.provider || {}
  const draft = extractProviderDraftFromToml(provider.tomlText || '')

  form.name = provider.name || draft.name || ''
  form.key = provider.key || draft.apiKey || ''
  form.url = provider.url || draft.url || ''
  form.model = provider.model || draft.model || ''
  reasoningEffort.value = normalizeCodexReasoningEffort(
    provider.reasoningEffort || draft.reasoningEffort,
    props.cliVersion ? { cliVersion: props.cliVersion } : undefined,
  )
  apiFormat.value = provider.apiFormat || draft.apiFormat || 'responses'
  const alt = provider.alternativeModels || []
  altModels.value = [
    alt[0] || '',
    alt[1] || '',
    alt[2] || '',
  ]
  authJsonText.value = provider.authJson
    ? JSON.stringify(provider.authJson, null, 2)
    : buildDefaultAuthJson()
  tomlText.value = provider.tomlText || buildDefaultToml()

  hydratingFromProps.value = false
  syncManagedTomlFromForm()
}

function buildDefaultAuthJson() {
  return JSON.stringify({ OPENAI_API_KEY: form.key || '' }, null, 2)
}

function buildDefaultToml() {
  return `${buildManagedProviderToml({
    name: form.name,
    model: form.model,
    url: form.url,
    reasoningEffort: reasoningEffort.value,
    apiFormat: apiFormat.value,
    apiKey: form.key,
  })}# [projects.'/absolute/path/to/project']
# trust_level = "trusted"
`
}

function syncManagedTomlFromForm() {
  const managedToml = buildManagedProviderToml({
    name: form.name,
    model: form.model,
    url: form.url,
    reasoningEffort: reasoningEffort.value,
    apiFormat: apiFormat.value,
    apiKey: form.key,
  })
  tomlText.value = mergeManagedProviderToml(tomlText.value, managedToml)
}

function updateBaseUrl(value) {
  form.url = String(value || '')
}

function applyApiBasePreset(preset) {
  if (preset?.apiFormat === 'chat' || preset?.apiFormat === 'responses') {
    apiFormat.value = preset.apiFormat
  }
}

function formatAuthJson() {
  try {
    const parsed = JSON.parse(authJsonText.value)
    authJsonText.value = JSON.stringify(parsed, null, 2)
  } catch {
    ElMessage.error(t('settings.authJsonError'))
  }
}

function formatToml() {
  try {
    const lines = tomlText.value.split(/\r?\n/)
    const sections = []
    let current = { header: null, keys: [], comments: [] }

    for (const raw of lines) {
      const line = raw.replace(/\r$/, '')
      const trimmed = line.trim()
      if (/^\[[^\]]+\]$/.test(trimmed)) {
        if (current.header || current.keys.length || current.comments.length) sections.push(current)
        current = { header: line, keys: [], comments: [] }
        continue
      }
      if (!trimmed || trimmed.startsWith('#')) {
        current.comments.push(line)
        continue
      }
      current.keys.push(line)
    }
    sections.push(current)

    const out = []
    for (let index = 0; index < sections.length; index += 1) {
      const section = sections[index]
      if (section.header) {
        if (index > 0 || out.length > 0) out.push('')
        out.push(section.header)
      }

      const topComments = []
      const restComments = []
      let seenKey = false
      for (const comment of section.comments) {
        if (!seenKey && (!comment.trim() || comment.trim().startsWith('#'))) topComments.push(comment)
        else {
          seenKey = true
          restComments.push(comment)
        }
      }

      for (const comment of topComments) out.push(comment)

      const KEY_ORDER = ['model_reasoning_effort', 'model', 'model_provider', 'model_context_window', 'wire_api', 'api_format', 'name', 'base_url', 'experimental_bearer_token', 'trust_level']
      section.keys.sort((a, b) => {
        const ka = (a.match(/^([a-z_]+)/)?.[1] || '').toLowerCase()
        const kb = (b.match(/^([a-z_]+)/)?.[1] || '').toLowerCase()
        const oa = KEY_ORDER.indexOf(ka)
        const ob = KEY_ORDER.indexOf(kb)
        if (oa >= 0 && ob >= 0) return oa - ob
        if (oa >= 0) return -1
        if (ob >= 0) return 1
        return ka.localeCompare(kb)
      })

      for (const keyLine of section.keys) out.push(keyLine)
      for (const comment of restComments) out.push(comment)
    }

    tomlText.value = out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n'
    syncManagedTomlFromForm()
    ElMessage.success(t('settings.tomlFormatted'))
  } catch {
    ElMessage.error(t('settings.tomlFormatFailed'))
  }
}

function onSave() {
  let authJson
  try {
    authJson = JSON.parse(authJsonText.value)
  } catch {
    ElMessage.error(t('settings.authJsonSyntaxError'))
    return
  }

  if (!form.url) {
    ElMessage.warning(t('settings.pleaseFillApiUrl'))
    return
  }
  if (!form.key) {
    ElMessage.warning(t('settings.pleaseFillApiKey'))
    return
  }
  syncManagedTomlFromForm()
  emit('save', {
    provider: {
      ...(props.provider || {}),
      name: form.name,
      key: form.key,
      url: form.url,
      model: form.model,
      reasoningEffort: normalizeCodexReasoningEffort(reasoningEffort.value),
      apiFormat: apiFormat.value,
      alternativeModels: altModels.value.map(s => (s || '').trim()),
      authJson,
      tomlText: tomlText.value,
    },
  })
}

function onClose() {
  emit('close')
}

function openKeyApply() {
  window.electronAPI?.openExternalWindow?.('https://www.mindcraft.com.cn/#/apiKeys')
}
</script>

<style lang="scss" scoped>
.pf-overlay {
  position: fixed; inset: 0; background: var(--cc-overlay-bg);
  z-index: 250; display: flex; align-items: center; justify-content: center;
}
.pf-panel {
  width: 640px; max-height: 85vh; background: var(--cc-bg-secondary);
  border: 1px solid var(--cc-border); border-radius: 10px;
  box-shadow: 0 20px 60px var(--cc-shadow);
  display: flex; flex-direction: column; overflow: hidden;
}
.pf-header {
  display: flex; align-items: center; justify-content: space-between;
  padding: 13px 16px 11px; border-bottom: 1px solid var(--cc-border); flex-shrink: 0;
}
.pf-title { font-size: 13px; font-weight: 600; color: var(--cc-text); }
.pf-close {
  width: 28px; height: 28px; border-radius: 50%; background: none;
  border: none; color: var(--cc-text-dim); font-size: 18px; cursor: pointer;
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
.avatar-row { display: flex; justify-content: center; margin-bottom: 4px; }
.pf-avatar {
  width: 56px; height: 56px; border-radius: 12px; background: var(--cc-bg-hover);
  color: var(--cc-text-muted); font-size: 22px; font-weight: 600;
  display: flex; align-items: center; justify-content: center;
}
.setting-group { display: flex; flex-direction: column; gap: 5px; }
.setting-label { font-size: 12px; color: var(--cc-text-secondary); font-weight: 500; }
.setting-tip { font-size: 12px; color: var(--cc-text-dim); line-height: 1.4; }
.setting-link { color: var(--cc-primary); cursor: pointer; text-decoration: none; font-size: 12px; white-space: nowrap; }
.setting-link:hover { text-decoration: underline; }
.required { color: var(--cc-error); }
.setting-row { display: flex; gap: 6px; }
.setting-input {
  background: var(--cc-bg-tertiary); border: 1px solid var(--cc-border); border-radius: 6px;
  padding: 7px 10px; color: var(--cc-text); font-size: 13px; outline: none;
  font-family: 'Cascadia Code', Consolas, monospace;
  transition: border-color 0.15s; width: 100%; box-sizing: border-box;
}
.setting-input:focus { border-color: var(--cc-primary); background: var(--cc-bg-elevated); }
.setting-input::placeholder { color: var(--cc-text-faint); }
/* 原生下拉：与 Claude Code 表单一致的外观（自绘箭头、界面字体），不需要改模板 */
select.setting-input {
  appearance: none; -webkit-appearance: none; -moz-appearance: none;
  padding-right: 30px; cursor: pointer; font-family: inherit;
  background-image: linear-gradient(45deg, transparent 50%, var(--cc-text-muted) 50%), linear-gradient(135deg, var(--cc-text-muted) 50%, transparent 50%);
  background-position: calc(100% - 15px) calc(50% - 2px), calc(100% - 10px) calc(50% - 2px);
  background-size: 5px 5px, 5px 5px; background-repeat: no-repeat;
}
.setting-eye {
  min-width: 44px; border-radius: 6px; background: var(--cc-bg-input); border: 1px solid var(--cc-border-strong);
  color: var(--cc-text-dim); cursor: pointer; font-size: 13px; flex-shrink: 0; padding: 0 8px;
}
.setting-eye:hover { background: var(--cc-bg-hover); }
.json-editor {
  width: 100%; min-height: 80px; background: var(--cc-bg-deep); border: 1px solid var(--cc-border-medium);
  border-radius: 6px; color: var(--cc-hljs-string); font-family: 'Consolas', 'Cascadia Code', monospace;
  font-size: 12px; line-height: 1.6; padding: 10px; resize: vertical; outline: none;
  box-sizing: border-box;
}
.toml-editor {
  min-height: 160px; background: var(--cc-bg-input); border-color: var(--cc-border-strong);
  color: var(--cc-text);
}
.json-editor:focus { border-color: var(--cc-primary); }
.fmt-btn {
  font-size: 11px; color: var(--cc-text-soft); background: none; border: none; cursor: pointer;
  display: flex; align-items: center; gap: 4px; align-self: flex-end;
}
.fmt-btn:hover { color: var(--cc-primary); }
.settings-btn {
  height: 30px; padding: 0 16px; border-radius: 6px;
  font-size: 13px; cursor: pointer; border: none;
  transition: background 0.15s;
}
.settings-btn.primary { background: var(--cc-primary); color: var(--cc-btn-primary-text); }
.settings-btn.primary:hover { background: var(--cc-primary-hover); }
.settings-btn.cancel { background: var(--cc-bg-elevated); border: 1px solid var(--cc-border-strong); color: var(--cc-text-muted); }
.settings-btn.cancel:hover { background: var(--cc-bg-hover); }
</style>
