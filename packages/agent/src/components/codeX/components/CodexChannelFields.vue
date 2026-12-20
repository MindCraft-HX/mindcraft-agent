<template>
  <div class="codex-channel-fields">
    <ChannelFieldSelect
      :label="$t('settings.reasoningEffort')"
      :model-value="draft.reasoningEffort || ''"
      :options="effortLevels"
      :placeholder="$t('agent.followSessionDefault')"
      test-id="channel-reasoning-effort"
      @update:model-value="draft.reasoningEffort = $event"
    />
    <div v-if="!supportsMaxUltra" class="setting-tip" data-testid="channel-effort-version-hint">
      {{ $t('agent.maxUltraVersionHint') }}
    </div>
    <!-- 已存渠道的公开形状把凭据脱敏为空串；提示这里的空值不是 Key 被删，留空保存会保留已存秘密。 -->
    <div v-if="props.draft.hasApiKey === true" class="setting-tip" data-testid="codex-saved-secret-hint">
      {{ $t('agent.keepExistingApiKey') }}
    </div>

    <ChannelFieldCode
      label="auth.json"
      :model-value="draft.authJsonText || ''"
      :rows="6"
      format-label-key="settings.format"
      test-id="channel-auth-json"
      @update:model-value="draft.authJsonText = $event"
      @format="formatAuthJson"
    />

    <ChannelFieldCode
      label="config.toml"
      :model-value="draft.tomlText || ''"
      hint-key="settings.configPreviewHint"
      :rows="8"
      format-label-key="settings.format"
      test-id="channel-config-toml"
      @update:model-value="draft.tomlText = $event"
      @format="formatToml"
    />
  </div>
</template>

<script setup>
import { computed, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus'
import ChannelFieldSelect from '../../agentCommon/components/channelFields/ChannelFieldSelect.vue'
import ChannelFieldCode from '../../agentCommon/components/channelFields/ChannelFieldCode.vue'
import { buildManagedProviderToml, mergeManagedProviderToml } from '../utils/providerToml.mjs'
import { formatCodexTomlText } from '../utils/channelAdapter.mjs'
import {
  getCodexReasoningEfforts,
  supportsCodexMaxUltraReasoningEffort,
} from '../utils/normalizeReasoningEffort.mjs'
import { effortLabelKey } from '../../agentCommon/utils/modelDisplay.mjs'

const props = defineProps({
  draft: { type: Object, required: true },
  cliVersion: { type: String, default: '' },
})

const { t } = useI18n()

// 值保持英文档位（保存/回填/TOML 用英文值），文案复用 ModelPalette 的同一批 i18n 键。
const effortLevels = computed(() => getCodexReasoningEfforts(props.cliVersion)
  .filter(level => level !== 'minimal')
  .map(level => ({ value: level, label: t(effortLabelKey(level, level)) })))
const supportsMaxUltra = computed(() => supportsCodexMaxUltraReasoningEffort(props.cliVersion))

function syncManagedTomlFromForm() {
  const draft = props.draft
  const managedToml = buildManagedProviderToml({
    name: draft.name,
    model: draft.model,
    url: draft.url,
    reasoningEffort: draft.reasoningEffort || draft.effort,
    contextWindow: draft.contextWindow,
    apiFormat: draft.api || draft.apiFormat || 'responses',
    apiKey: draft.key,
  })
  draft.tomlText = mergeManagedProviderToml(draft.tomlText || '', managedToml)
}

watch(
  () => [
    props.draft.name,
    props.draft.url,
    props.draft.model,
    props.draft.otherModels?.[0] || '',
    props.draft.otherModels?.[1] || '',
    props.draft.otherModels?.[2] || '',
    props.draft.reasoningEffort,
    props.draft.api,
  ],
  (next, prev) => {
    if (!prev) return
    if (next.every((value, index) => value === prev[index])) return
    syncManagedTomlFromForm()
  },
)

watch(
  () => props.draft.key,
  (key, prev) => {
    if (prev === undefined) return
    try {
      const parsed = JSON.parse(props.draft.authJsonText || '{}')
      if (parsed.OPENAI_API_KEY !== key) {
        parsed.OPENAI_API_KEY = key
        props.draft.authJsonText = JSON.stringify(parsed, null, 2)
      }
    } catch (_) {}
  },
)

function formatAuthJson() {
  try {
    const parsed = JSON.parse(props.draft.authJsonText || '')
    props.draft.authJsonText = JSON.stringify(parsed, null, 2)
  } catch (_) {
    ElMessage.error(t('settings.authJsonError'))
  }
}

function formatToml() {
  try {
    props.draft.tomlText = formatCodexTomlText(props.draft.tomlText || '')
    syncManagedTomlFromForm()
    ElMessage.success(t('settings.tomlFormatted'))
  } catch (_) {
    ElMessage.error(t('settings.tomlFormatFailed'))
  }
}
</script>

<style scoped>
.codex-channel-fields {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
.setting-tip {
  font-size: 12px;
  color: var(--cc-text-dim);
  line-height: 1.4;
  margin-top: -6px;
}
</style>
