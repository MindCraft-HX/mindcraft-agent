<template>
  <details class="tier-mapping" :open="expanded" @toggle="expanded = $event.target.open">
    <summary class="tier-mapping-summary">{{ $t('settings.tierMappingAdvanced') }}</summary>
    <div class="tier-mapping-body">
      <div class="tier-mapping-hint">{{ $t('settings.tierModelHintExtended') }}</div>
      <div class="tier-mapping-hint tier-mapping-hint-composer" data-testid="tier-mapping-composer-hint">{{ composerHint }}</div>
      <div v-for="tier in TIER_KEYS" :key="tier" class="tier-row" :data-testid="`tier-row-${tier}`">
        <label class="tier-row-label">{{ $t(labelKeyFor(tier)) }}</label>
        <div class="tier-row-control">
          <input
            class="tier-row-input"
            :value="tierValue(tier)"
            :placeholder="placeholderFor(tier)"
            :data-testid="`tier-input-${tier}`"
            @input="updateTier(tier, $event.target.value)"
          />
          <span
            v-if="resolvedFor(tier)"
            class="tier-row-resolved"
            :title="descriptionFor(tier)"
          >→ {{ resolvedFor(tier) }}</span>
          <span v-else-if="loading" class="tier-row-resolved is-loading">…</span>
        </div>
      </div>

      <div class="tier-main-row">
        <label class="tier-row-label">{{ $t('settings.mainTier') }}</label>
        <div class="tier-row-control">
          <select
            class="tier-main-select"
            :value="selectedTier"
            data-testid="tier-main-select"
            @change="updateSelectedTier($event.target.value)"
          >
            <option v-for="tier in TIER_KEYS" :key="tier" :value="tier">{{ mainTierLabel(tier) }}</option>
          </select>
          <span class="tier-main-hint">{{ $t('settings.mainTierHint') }}</span>
        </div>
      </div>
      <div v-if="errorText" class="tier-mapping-error">{{ errorText }}</div>
    </div>
  </details>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'

const TIER_KEYS = ['haiku', 'sonnet', 'opus', 'fable']
const STATIC_TIERS = [
  { value: 'haiku', resolvedModel: '', displayName: 'Haiku', description: '', supportedEffortLevels: [] },
  { value: 'sonnet', resolvedModel: '', displayName: 'Sonnet', description: '', supportedEffortLevels: [] },
  { value: 'opus', resolvedModel: '', displayName: 'Opus', description: '', supportedEffortLevels: [] },
  { value: 'fable', resolvedModel: '', displayName: 'Fable', description: '', supportedEffortLevels: [] },
]
const LABEL_KEYS = {
  haiku: 'settings.tierHaikuModel',
  sonnet: 'settings.tierSonnetModel',
  opus: 'settings.tierOpusModel',
  fable: 'settings.tierFableModel',
}
const PLACEHOLDERS = {
  haiku: 'settings.haikuPlaceholder',
  sonnet: 'settings.sonnetPlaceholder',
  opus: 'settings.opusPlaceholder',
  fable: 'settings.fablePlaceholder',
}

const props = defineProps({
  modelValue: { type: Object, default: () => ({ haiku: '', sonnet: '', opus: '', fable: '' }) },
  supportedTiers: { type: Array, default: () => [] },
  loading: { type: Boolean, default: false },
})
const emit = defineEmits(['update:modelValue'])
const { t, te, locale } = useI18n()
// 缺 locales key 时的双语兜底（禁止在本分支改 src/locales/**）。
const composerHint = computed(() => {
  const key = 'settings.tierMappingComposerHint'
  if (te(key)) return t(key)
  const isEn = String(locale?.value || '').toLowerCase().startsWith('en')
  return isEn
    ? 'Tier mappings are also used for CLI subtasks/background work and appear as selectable models in the composer. Mapped models are merged into "Other models" when saved.'
    : '这些档位映射用于 CLI 子任务 / 后台用途，也会作为可选模型出现在输入框中；保存时会自动并入“其他模型”。'
})

const expanded = ref(false)
const internalTiers = ref([])
const internalLoading = ref(false)
const errorText = ref('')

const tiers = computed(() => {
  const list = Array.isArray(props.supportedTiers) && props.supportedTiers.length
    ? props.supportedTiers
    : (internalTiers.value.length ? internalTiers.value : STATIC_TIERS)
  return list
})
const loading = computed(() => props.loading || internalLoading.value)

function tierValue(tier) {
  return String(props.modelValue?.[tier] || '')
}
function labelKeyFor(tier) {
  return LABEL_KEYS[tier] || 'settings.tierHaikuModel'
}
function placeholderFor(tier) {
  const key = PLACEHOLDERS[tier]
  if (!key) return ''
  return te(key) ? t(key) : ''
}
function findTierInfo(tier) {
  return tiers.value.find(item => item?.value === tier) || null
}
function resolvedFor(tier) {
  return findTierInfo(tier)?.resolvedModel || ''
}
function descriptionFor(tier) {
  const info = findTierInfo(tier)
  if (!info) return ''
  const efforts = Array.isArray(info.supportedEffortLevels) && info.supportedEffortLevels.length
    ? ` · Effort: ${info.supportedEffortLevels.join('/')}`
    : ''
  return `${info.displayName || ''}${info.description ? ` — ${info.description}` : ''}${efforts}`.trim()
}
function mainTierLabel(tier) {
  if (tier === 'fable') return t('settings.tierFableModel')
  return t(`settings.tier${tier[0].toUpperCase()}${tier.slice(1)}`)
}
const selectedTier = computed(() => {
  const value = String(props.modelValue?.selectedTier || '').toLowerCase()
  return TIER_KEYS.includes(value) ? value : 'sonnet'
})

function emitNext(patch) {
  const next = {
    haiku: tierValue('haiku'),
    sonnet: tierValue('sonnet'),
    opus: tierValue('opus'),
    fable: tierValue('fable'),
    selectedTier: selectedTier.value,
    ...patch,
  }
  emit('update:modelValue', next)
}
function updateTier(tier, value) {
  emitNext({ [tier]: String(value || '') })
}
function updateSelectedTier(value) {
  if (!TIER_KEYS.includes(value)) return
  emitNext({ selectedTier: value })
}

async function loadSupported() {
  if (Array.isArray(props.supportedTiers) && props.supportedTiers.length) return
  const api = typeof window !== 'undefined' ? window.electronAPI : null
  if (typeof api?.claudeGetSupportedModels !== 'function') return
  internalLoading.value = true
  errorText.value = ''
  try {
    const result = await api.claudeGetSupportedModels()
    if (result && Array.isArray(result.tiers) && result.tiers.length) {
      internalTiers.value = result.tiers
    } else if (result?.error) {
      errorText.value = String(result.error)
    }
  } catch (e) {
    errorText.value = e?.message || String(e)
  } finally {
    internalLoading.value = false
  }
}

onMounted(() => {
  void loadSupported()
})
</script>

<style scoped>
.tier-mapping {
  border: 1px solid var(--cc-border);
  border-radius: 6px;
  padding: 8px 10px;
  background: var(--cc-bg-tertiary);
}
.tier-mapping-summary {
  cursor: pointer;
  font-size: 12px;
  color: var(--cc-text-secondary);
  font-weight: 500;
  user-select: none;
}
.tier-mapping-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 10px;
}
.tier-mapping-hint { font-size: 12px; color: var(--cc-text-dim); line-height: 1.4; }
.tier-row, .tier-main-row {
  display: grid;
  grid-template-columns: 130px minmax(0, 1fr);
  align-items: center;
  gap: 10px;
}
.tier-row-label { font-size: 12px; color: var(--cc-text-secondary); }
.tier-row-control { display: flex; align-items: center; gap: 8px; min-width: 0; flex-wrap: wrap; }
.tier-row-input, .tier-main-select {
  flex: 1;
  min-width: 120px;
  height: 28px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid var(--cc-border-strong);
  background: var(--cc-bg-secondary);
  color: var(--cc-text);
  font-size: 12px;
  outline: none;
}
.tier-row-input:focus, .tier-main-select:focus { border-color: var(--cc-primary); }
.tier-row-resolved { font-size: 12px; color: var(--cc-text-dim); }
.tier-row-resolved.is-loading { opacity: 0.6; }
.tier-main-hint { font-size: 12px; color: var(--cc-text-dim); }
.tier-mapping-error { font-size: 12px; color: var(--cc-error); }
</style>
