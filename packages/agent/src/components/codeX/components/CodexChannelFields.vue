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
    <!-- 已存渠道的公开形状把凭据脱敏为空串；用明确徽标说明密钥仍已保存且不回显，
         编辑器里对应密文用“已保存（不回显）”占位，保存时还原为空串由主进程按源行保留。 -->
    <div v-if="savedSecretConfigured" class="codex-secret-status" data-testid="codex-saved-secret-hint">
      <div class="codex-secret-badge" data-testid="codex-saved-secret-badge">
        <span class="codex-secret-key">OPENAI_API_KEY</span>
        <span>{{ $t('agent.antigravityApiKeyConfigured') }}</span>
      </div>
      <div class="setting-tip">{{ $t('agent.antigravityApiKeyHint') }}</div>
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
import {
  buildManagedProviderToml,
  extractProviderDraftFromToml,
  mergeManagedProviderToml,
} from '../utils/providerToml.mjs'
import {
  SAVED_SECRET_SENTINEL,
  formatCodexTomlText,
  maskAllTomlSecretsForDisplay,
} from '../utils/channelAdapter.mjs'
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
const savedSecretConfigured = computed(() => props.draft.hasApiKey === true)

function syncManagedTomlFromForm() {
  const draft = props.draft
  // 编辑其它字段时保留当前编辑器里的密钥值（已存提示占位，或用户刚填/改的新值），
  // 不能因为 Key 输入框为空就把已存密钥行丢掉。
  const existingTomlKey = draft.key ? '' : extractProviderDraftFromToml(draft.tomlText || '').apiKey
  const managedToml = buildManagedProviderToml({
    name: draft.name,
    model: draft.model,
    url: draft.url,
    reasoningEffort: draft.reasoningEffort || draft.effort,
    contextWindow: draft.contextWindow,
    apiFormat: draft.api || draft.apiFormat || 'responses',
    apiKey: draft.key || existingTomlKey || '',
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
    const nextKey = String(key || '')
    const restoringSavedKey = !nextKey && Boolean(prev) && props.draft.hasApiKey === true
    try {
      const parsed = JSON.parse(props.draft.authJsonText || '{}')
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        if (nextKey) {
          if (parsed.OPENAI_API_KEY !== nextKey) {
            parsed.OPENAI_API_KEY = nextKey
            props.draft.authJsonText = JSON.stringify(parsed, null, 2)
          }
        } else if (props.draft.hasApiKey === true && Object.prototype.hasOwnProperty.call(parsed, 'OPENAI_API_KEY')) {
          if (parsed.OPENAI_API_KEY !== SAVED_SECRET_SENTINEL) {
            parsed.OPENAI_API_KEY = SAVED_SECRET_SENTINEL
            props.draft.authJsonText = JSON.stringify(parsed, null, 2)
          }
        } else if (parsed.OPENAI_API_KEY !== '') {
          parsed.OPENAI_API_KEY = ''
          props.draft.authJsonText = JSON.stringify(parsed, null, 2)
        }
      }
    } catch (_) {}
    if (restoringSavedKey) {
      props.draft.tomlText = maskAllTomlSecretsForDisplay(props.draft.tomlText || '')
    }
    if (nextKey || restoringSavedKey) syncManagedTomlFromForm()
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
.codex-secret-status {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 10px;
  border-radius: 6px;
  border: 1px solid var(--cc-border);
  background: var(--cc-bg-tertiary);
}
.codex-secret-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 12px;
  font-weight: 500;
  color: var(--cc-text);
}
.codex-secret-key {
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--cc-bg-elevated);
  border: 1px solid var(--cc-border-strong);
  font-family: 'Cascadia Code', Consolas, monospace;
  font-size: 11px;
  color: var(--cc-text-secondary);
}
.codex-secret-status .setting-tip {
  margin-top: 0;
}
</style>
