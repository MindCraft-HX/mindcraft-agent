<template>
  <ChannelFieldText
    :label="t('settings.websiteUrl')"
    :model-value="draft.website || ''"
    placeholder="https://example.com"
    test-id="claude-website"
    @update:model-value="draft.website = $event"
  />

  <ChannelFieldSelect
    :label="t('settings.defaultLang')"
    :model-value="draft.language || 'zh-CN'"
    :options="LANGUAGE_OPTIONS"
    test-id="claude-language"
    @update:model-value="draft.language = $event"
  />

  <div class="setting-group">
    <label class="setting-label">
      {{ t('settings.reasoningEffort') }}
      <span class="setting-tip-inline">{{ t('settings.reasoningEffortHint') }}</span>
    </label>
    <ChannelFieldSelect
      :model-value="draft.effortLevel ?? 'medium'"
      :options="EFFORT_OPTIONS"
      test-id="claude-effort-level"
      @update:model-value="draft.effortLevel = $event"
    />
  </div>

  <ChannelFieldCode
    :label="t('settings.configJson')"
    :model-value="configText"
    :rows="10"
    format-label-key="settings.format"
    test-id="claude-config-json"
    @update:model-value="onConfigInput"
    @format="formatConfig"
  >
    <div class="config-json-toggles">
      <label class="config-json-toggle-label">
        <input
          type="checkbox"
          class="config-json-toggle"
          :checked="toggleHideAttribution"
          @change="handleToggle('hideAttribution', $event.target.checked)"
        />
        <span>{{ t('settings.hideAiSignature') }}</span>
      </label>
      <label class="config-json-toggle-label">
        <input
          type="checkbox"
          class="config-json-toggle"
          :checked="toggleTeammates"
          @change="handleToggle('teammates', $event.target.checked)"
        />
        <span>{{ t('settings.teammatesMode') }}</span>
      </label>
      <label class="config-json-toggle-label">
        <input
          type="checkbox"
          class="config-json-toggle"
          :checked="toggleToolSearch"
          @change="handleToggle('toolSearch', $event.target.checked)"
        />
        <span>{{ t('settings.enableToolSearch') }}</span>
      </label>
      <label class="config-json-toggle-label">
        <input
          type="checkbox"
          class="config-json-toggle"
          :checked="toggleDisableAutoUpgrade"
          @change="handleToggle('disableAutoUpgrade', $event.target.checked)"
        />
        <span>{{ t('settings.disableAutoUpgrade') }}</span>
      </label>
    </div>
  </ChannelFieldCode>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus'
import ChannelFieldText from '../../agentCommon/components/channelFields/ChannelFieldText.vue'
import ChannelFieldSelect from '../../agentCommon/components/channelFields/ChannelFieldSelect.vue'
import ChannelFieldCode from '../../agentCommon/components/channelFields/ChannelFieldCode.vue'
import { sanitizeClaudeSettingsConfig, syncClaudeConfigFromDraft } from '../utils/channelAdapter.mjs'

const props = defineProps({
  draft: { type: Object, required: true },
})
const { t } = useI18n()

const LANGUAGE_OPTIONS = [
  { id: 'zh-CN', labelKey: 'settings.simplifiedChinese' },
  { id: 'en-US', label: 'English' },
]

const EFFORT_OPTIONS = [
  { id: '', labelKey: 'settings.reasoningNotSet' },
  { id: 'low', labelKey: 'settings.reasoningLow' },
  { id: 'medium', labelKey: 'settings.reasoningMid' },
  { id: 'high', labelKey: 'settings.reasoningHigh' },
  { id: 'xhigh', labelKey: 'settings.reasoningXHigh' },
  { id: 'max', labelKey: 'settings.reasoningMax' },
]

const configText = ref('{}')
let editingConfig = false
let syncingFromDraft = false

function writeConfig(config) {
  const parsed = sanitizeClaudeSettingsConfig(config)
  props.draft.config = parsed
  props.draft._configError = ''
  configText.value = JSON.stringify(parsed, null, 2)
}

function syncFromDraftFields() {
  if (syncingFromDraft) return
  syncingFromDraft = true
  try {
    writeConfig(syncClaudeConfigFromDraft(props.draft))
  } finally {
    syncingFromDraft = false
  }
}

function onConfigInput(value) {
  editingConfig = true
  configText.value = value
  try {
    const parsed = JSON.parse(value || '{}')
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Config must be a JSON object')
    }
    props.draft.config = parsed
    props.draft._configError = ''
  } catch (e) {
    props.draft._configError = e?.message || String(e)
  } finally {
    editingConfig = false
  }
}

function formatConfig() {
  try {
    const parsed = JSON.parse(configText.value || '{}')
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid JSON object')
    configText.value = JSON.stringify(parsed, null, 2)
    props.draft.config = parsed
    props.draft._configError = ''
  } catch (_) {
    ElMessage.error(t('settings.jsonFormatError'))
  }
}

function readConfig() {
  try {
    const parsed = JSON.parse(configText.value || '{}')
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return sanitizeClaudeSettingsConfig(parsed)
  } catch (_) {}
  return props.draft.config && typeof props.draft.config === 'object' ? sanitizeClaudeSettingsConfig(props.draft.config) : {}
}

function ensureEnv(config) {
  if (!config.env || typeof config.env !== 'object') config.env = {}
  return config.env
}

function handleToggle(key, checked) {
  const config = readConfig()
  if (key === 'hideAttribution') {
    if (checked) config.attribution = { commit: '', pr: '' }
    else delete config.attribution
  } else {
    const env = ensureEnv(config)
    if (key === 'teammates') {
      if (checked) env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS = '1'
      else delete env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS
    } else if (key === 'toolSearch') {
      if (checked) env.ENABLE_TOOL_SEARCH = 'true'
      else delete env.ENABLE_TOOL_SEARCH
    } else if (key === 'disableAutoUpgrade') {
      if (checked) env.DISABLE_AUTOUPDATER = '1'
      else delete env.DISABLE_AUTOUPDATER
    }
  }
  syncingFromDraft = true
  try {
    writeConfig(config)
  } finally {
    syncingFromDraft = false
  }
}

const toggleHideAttribution = computed(() => {
  const c = readConfig()
  return c?.attribution?.commit === '' && c?.attribution?.pr === ''
})
const toggleTeammates = computed(() => {
  const env = readConfig().env || {}
  return env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS === '1' || env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS === 1
})
const toggleToolSearch = computed(() => {
  const env = readConfig().env || {}
  return env.ENABLE_TOOL_SEARCH === 'true' || env.ENABLE_TOOL_SEARCH === '1'
})
const toggleDisableAutoUpgrade = computed(() => {
  const env = readConfig().env || {}
  return env.DISABLE_AUTOUPDATER === '1' || env.DISABLE_AUTOUPDATER === 1
})

watch(
  () => [
    props.draft.key,
    props.draft.url,
    props.draft.model,
    props.draft.effortLevel,
    props.draft.selectedTier,
    JSON.stringify(props.draft.tierModels || {}),
  ].join('\u0001'),
  () => {
    if (!editingConfig) syncFromDraftFields()
  },
  { immediate: true },
)

// 表单复用时 draft 被替换：同步配置文本。
watch(
  () => props.draft,
  () => {
    configText.value = JSON.stringify(syncClaudeConfigFromDraft(props.draft), null, 2)
  },
)
</script>

<style scoped>
.setting-group { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.setting-label { font-size: 12px; color: var(--cc-text-secondary); font-weight: 500; }
.setting-tip-inline { font-size: 12px; color: var(--cc-text-dim); font-weight: 400; margin-left: 6px; }
.config-json-toggles {
  display: flex;
  flex-wrap: wrap;
  gap: 10px 16px;
  margin-bottom: 6px;
}
.config-json-toggle-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--cc-text-secondary);
  cursor: pointer;
}
.config-json-toggle { margin: 0; }
</style>
