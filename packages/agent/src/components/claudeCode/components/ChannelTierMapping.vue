<template>
  <div class="claude-model-slots" data-testid="claude-model-slots">
    <div class="setting-group">
      <div class="tier-model-header">
        <label class="setting-label">{{ $t('settings.tierModel') }}</label>
      </div>
      <div class="setting-tip">{{ $t('settings.tierModelHintExtended') }}</div>
      <div class="tier-model-grid">
        <div v-for="tier in TIER_KEYS" :key="tier" class="tier-model-card" :data-testid="`tier-row-${tier}`">
          <label class="tier-model-card-label" :for="`claude-tier-${tier}`">{{ labelKeyFor(tier) }}</label>
          <input
            :id="`claude-tier-${tier}`"
            class="tier-model-card-input"
            :value="tierValue(tier)"
            :placeholder="placeholderFor(tier)"
            :data-testid="`tier-input-${tier}`"
            @input="updateTier(tier, $event.target.value)"
          />
        </div>
      </div>
    </div>

    <div class="setting-group">
      <label class="setting-label" for="claude-main-tier">
        {{ $t('settings.mainTier') }}
        <span class="setting-hint">{{ $t('settings.mainTierHint') }}</span>
      </label>
      <div class="setting-select-wrap">
        <select
          id="claude-main-tier"
          class="setting-input setting-select"
          :value="selectedTier"
          data-testid="tier-main-select"
          @change="updateSelectedTier($event.target.value)"
        >
          <option v-for="tier in TIER_KEYS" :key="tier" :value="tier">{{ mainTierOptionLabel(tier) }}</option>
        </select>
        <span class="setting-select-arrow">▾</span>
      </div>
      <div class="setting-tip" data-testid="tier-main-model-hint">{{ mainModelHint }}</div>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

const TIER_KEYS = ['haiku', 'sonnet', 'opus', 'fable']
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
  modelValue: { type: Object, default: () => ({ haiku: '', sonnet: '', opus: '', fable: '', selectedTier: 'sonnet' }) },
})
const emit = defineEmits(['update:modelValue'])
const { t, te, locale } = useI18n()

const isEnglish = computed(() => String(locale?.value || '').toLowerCase().startsWith('en'))

function tierValue(tier) {
  return String(props.modelValue?.[tier] || '')
}
function labelKeyFor(tier) {
  const key = LABEL_KEYS[tier] || 'settings.tierHaikuModel'
  return te(key) ? t(key) : tier
}
function placeholderFor(tier) {
  const key = PLACEHOLDERS[tier]
  if (!key || !te(key)) {
    if (tier === 'fable') return isEnglish.value ? 'Enter Fable model ID' : '输入 Fable 模型 ID'
    return ''
  }
  return t(key)
}
const selectedTier = computed(() => {
  const value = String(props.modelValue?.selectedTier || '').toLowerCase()
  return TIER_KEYS.includes(value) ? value : 'sonnet'
})
function mainTierOptionLabel(tier) {
  const base = tier === 'fable'
    ? (te('settings.tierFableModel') ? t('settings.tierFableModel') : 'Fable')
    : (te(`settings.tier${tier[0].toUpperCase()}${tier.slice(1)}`)
        ? t(`settings.tier${tier[0].toUpperCase()}${tier.slice(1)}`)
        : tier)
  const mapped = tierValue(tier)
  return mapped ? `${base} · ${mapped}` : base
}
const mainModelHint = computed(() => {
  const primary = tierValue(selectedTier.value)
  if (primary) {
    return isEnglish.value
      ? `Main model: ${primary} (written to config JSON model / ANTHROPIC_MODEL)`
      : `主模型：${primary}（写入配置 JSON 的 model 与 ANTHROPIC_MODEL）`
  }
  return isEnglish.value
    ? 'Fill the selected tier slot; its model ID becomes this channel\'s main model.'
    : '请填写主档位对应的模型 ID，它将作为该渠道的主模型。'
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
</script>

<style scoped>
.claude-model-slots { display: flex; flex-direction: column; gap: 14px; min-width: 0; }
.setting-group { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.setting-label { font-size: 12px; color: var(--cc-text-secondary); font-weight: 500; }
.setting-hint { color: var(--cc-text-dim); font-weight: 400; margin-left: 6px; }
.setting-tip { font-size: 12px; color: var(--cc-text-dim); line-height: 1.4; }
.tier-model-grid {
  display: grid; grid-template-columns: 1fr 1fr; gap: 12px 16px;
}
.tier-model-card { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.tier-model-card-label { font-size: 12px; color: var(--cc-text-muted); font-weight: 500; }
.tier-model-card-input {
  width: 100%;
  box-sizing: border-box;
  background: var(--cc-bg-tertiary);
  border: 1px solid var(--cc-border);
  border-radius: 6px;
  padding: 6px 10px;
  color: var(--cc-text);
  font-size: 13px;
  outline: none;
  font-family: 'Cascadia Code', Consolas, monospace;
}
.tier-model-card-input:focus { border-color: var(--cc-primary); }
.tier-model-card-input::placeholder { color: var(--cc-text-faint); font-family: inherit; }
.setting-input {
  flex: 1; background: var(--cc-bg-tertiary); border: 1px solid var(--cc-border); border-radius: 6px;
  padding: 7px 10px; color: var(--cc-text); font-size: 13px; outline: none;
  font-family: 'Cascadia Code', Consolas, monospace; transition: border-color 0.15s;
}
.setting-input:focus { border-color: var(--cc-primary); }
.setting-select-wrap { position: relative; width: 100%; }
.setting-select {
  width: 100%; display: block; appearance: none;
  -webkit-appearance: none; -moz-appearance: none;
  padding-right: 36px; cursor: pointer;
  background: var(--cc-bg-tertiary); font-family: inherit;
}
.setting-select-arrow {
  position: absolute; right: 12px; top: 50%;
  transform: translateY(-50%);
  color: var(--cc-text-muted); font-size: 14px; line-height: 1;
  font-weight: 700; pointer-events: none;
}
.setting-select option { background: var(--cc-bg-tertiary); color: var(--cc-text); }
</style>
