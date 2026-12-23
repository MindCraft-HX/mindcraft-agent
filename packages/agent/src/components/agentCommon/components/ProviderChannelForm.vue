<template>
  <div v-if="visible" class="pf-overlay" data-testid="channel-form">
    <div class="pf-panel" @click.stop>
      <div class="pf-header">
        <div class="pf-avatar">{{ avatarText }}</div>
        <span class="pf-title">{{ titleText }}</span>
        <button class="pf-close" @click="onClose">×</button>
      </div>
      <div class="pf-body">
        <slot name="before-fields" :draft="draft" :t="t" />

        <slot v-if="$slots.fields" name="fields" :draft="draft" :t="t" />
        <template v-else>
          <!-- 名称 | 备注 同一行两列 -->
          <div class="setting-pair">
            <ChannelFieldText
              :label="$t(copyKey('nameLabel', 'settings.name'))"
              :model-value="draft.name"
              :placeholder="$t(copyKey('namePlaceholder', 'settings.namePlaceholder'))"
              test-id="channel-name"
              @update:model-value="draft.name = $event"
            />
            <ChannelFieldText
              :label="$t(copyKey('remarkLabel', 'settings.remark'))"
              :model-value="draft.note"
              :placeholder="$t(copyKey('remarkPlaceholder', 'settings.remarkOptional'))"
              @update:model-value="draft.note = $event"
            />
          </div>

          <ChannelFieldSecret
            :label="copyKey('keyLabel', 'API Key')"
            :model-value="draft.key"
            :hint-key="copyKey('keyHintKey', 'settings.apiKeyHintUnified')"
            :apply-url="keyApplyUrl"
            :apply-label-key="copyKey('applyLabelKey', 'settings.applyApiKey')"
            :placeholder="$t('agent.enterApiKey')"
            :disabled="saving"
            @update:model-value="draft.key = $event"
          />

          <!-- 地址：预设下拉 + 自定义；API 格式放在地址标题行右侧（仅在调用方给了可选项时出现） -->
          <ChannelFieldUrl
            :label="$t(copyKey('urlLabelKey', 'settings.apiUrl'))"
            :model-value="draft.url"
            :api-base-type="baseType"
            :api-format="presetApiFormat"
            :placeholder="urlPlaceholder"
            :hint-key="endpointHintKey"
            :optional="urlOptional"
            :disabled="saving"
            @update:model-value="draft.url = $event"
            @preset-selected="applyApiBasePreset"
          >
            <template v-if="apiFormatOptions.length" #action>
              <ChannelFieldSelect
                inline
                :label="$t(copyKey('apiFormatLabelKey', 'agent.apiFormat'))"
                :model-value="draft.api"
                :options="apiFormatOptions"
                :disabled="saving"
                test-id="channel-api-format"
                @update:model-value="setApiFormat"
              />
            </template>
          </ChannelFieldUrl>

          <!-- 模型区：统一的有序已启用模型列表（标星默认 + 拖拽排序）；获取模型列表 / 测试连接。
               调用方传入 #model-slots 时整块接管（例如旧的 haiku/sonnet/opus/fable 分档槽位 UI），
               否则渲染通用模型区。 -->
          <slot
            name="model-slots"
            :draft="draft"
            :t="t"
            :suggestions="suggestions"
            :session-models="sessionModels"
            :model-options="modelOptions"
            :fetched-models="fetched"
            :probing="probing"
            :probe="probe"
            :picker-visible="pickerVisible"
            :endpoint-models-read-only="endpointModelsReadOnly"
            :default-placeholder="defaultModelPlaceholder"
            :fetch-models="fetchModels"
            :test-connection="testConnection"
            :toggle-model="toggleModel"
            :set-default-model="setDefaultModel"
            :remove-model="removeModel"
            :reorder-models="reorderModels"
            :remove-extra="removeModel"
          >
            <ChannelFieldModelSlots
              :default-model="draft.model"
              :models="draft.models || []"
              :suggestions="suggestions"
              :session-models="sessionModels"
              :fetched-models="fetched"
              :endpoint-models-read-only="endpointModelsReadOnly"
              :probing="probing"
              :probe="probe"
              :show-picker="pickerVisible"
              :default-placeholder="defaultModelPlaceholder"
              @update:default-model="setDefaultModel"
              @update:models="updateModels"
              @fetch-models="fetchModels"
              @test-connection="testConnection"
              @toggle-model="toggleModel"
              @set-default="setDefaultModel"
              @remove-model="removeModel"
              @reorder-models="reorderModels"
            >
              <template v-if="hasModelAdvanced" #advanced>
                <slot name="model-advanced" :draft="draft" :t="t" />
              </template>
              <template v-if="hasModelActions" #actions>
                <slot name="model-actions" :draft="draft" :t="t" />
              </template>
            </ChannelFieldModelSlots>
          </slot>

          <!-- 各家专属选项（由调用方用 ChannelField* 组件在插槽里拼装） -->
          <slot name="fields-extra" :draft="draft" :t="t" />

          <!-- 权限区（可选） -->
          <slot name="permissions" :draft="draft" :t="t" />
        </template>

        <slot name="after-fields" :draft="draft" :t="t" />

        <div v-if="formError" class="channel-form-error" data-testid="channel-form-error">{{ formError }}</div>
      </div>
      <div class="pf-footer">
        <button class="settings-btn cancel" @click="onClose">{{ $t('common.cancel') }}</button>
        <button class="settings-btn primary" :disabled="saving" @click="onSave">{{ $t('common.save') }}</button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, reactive, ref, useSlots, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus'
import ChannelFieldText from './channelFields/ChannelFieldText.vue'
import ChannelFieldSecret from './channelFields/ChannelFieldSecret.vue'
import ChannelFieldUrl from './channelFields/ChannelFieldUrl.vue'
import ChannelFieldSelect from './channelFields/ChannelFieldSelect.vue'
import ChannelFieldModelSlots from './channelFields/ChannelFieldModelSlots.vue'
import { getApiBasePresets } from '../utils/apiBaseCatalog.mjs'
import {
  apiFormatLabelKey,
  buildChannelModels,
  buildModelSuggestions,
  describeProbe,
  normalizeApiFormat,
  presetFormatForApi,
  presetFormatToApi,
  removeChannelModel,
  setDefaultChannelModel,
  toggleChannelModel,
} from '../utils/channelFormModel.mjs'
import { genericRead, genericWrite, splitModelDraft, validateChannelDraft } from '../utils/channelFormDraft.mjs'
import { resolveAvatarLetter } from '../utils/channelListModel.mjs'

const { t } = useI18n()
const slots = useSlots()

const props = defineProps({
  visible: { type: Boolean, default: false },
  provider: { type: Object, default: null },
  isNew: { type: Boolean, default: false },
  hadApiKey: { type: Boolean, default: false },
  saving: { type: Boolean, default: false },
  api: { type: Object, default: () => ({}) },
  adapter: { type: Object, default: () => ({}) },
  copy: { type: Object, default: () => ({}) },
  keyApplyUrl: { type: String, default: 'https://www.mindcraft.com.cn/#/apiKeys' },
  /** 地址预设类型（ApiBaseInput 的 agent-type）。旧 `kind` 已废弃，仅作 apiBaseType 的兼容别名。 */
  apiBaseType: { type: String, default: '' },
  kind: { type: String, default: '' },
  avatarLetter: { type: String, default: '' },
  modelOptions: { type: Array, default: () => [] },
  sessionModels: { type: Array, default: () => [] },
  endpointModelsReadOnly: { type: Boolean, default: false },
  apiFormats: { type: Array, default: () => [] },
  effortOptions: { type: Array, default: () => [] },
  effortNote: { type: String, default: '' },
  channelDefaults: { type: Object, default: () => ({}) },
})
const emit = defineEmits(['save', 'close'])

const draft = reactive({})
const formError = ref('')
const probing = ref(false)
const probe = ref(null)
const fetched = ref([])
const pickerVisible = ref(false)

const hasModelAdvanced = computed(() => Boolean(slots['model-advanced']))
const hasModelActions = computed(() => Boolean(slots['model-actions']))
const baseType = computed(() => props.apiBaseType || props.kind || '')
const copy = computed(() => (props.copy && typeof props.copy === 'object' ? props.copy : {}))

function copyKey(name, fallback) {
  const value = copy.value[name]
  return typeof value === 'string' && value ? value : fallback
}

const titleText = computed(() => t(copyKey(props.isNew ? 'addTitle' : 'editTitle', props.isNew ? 'settings.addChannel' : 'settings.editChannel')))
const urlPlaceholder = computed(() => copyKey('urlPlaceholder', 'https://api.example.com/v1'))
const urlOptional = computed(() => copy.value.urlOptional === true)
const defaultModelPlaceholder = computed(() => t(copyKey('defaultModelPlaceholder', 'settings.modelNamePlaceholder')))
const avatarText = computed(() => resolveAvatarLetter(draft, { fallback: props.avatarLetter }))

const offeredApiFormats = computed(() => (Array.isArray(props.apiFormats) ? props.apiFormats : [])
  .map(item => (typeof item === 'string' ? { id: item } : (item && typeof item === 'object' ? item : null)))
  .filter(item => item && item.id))
const offeredApiFormatIds = computed(() => offeredApiFormats.value.map(item => item.id))
const apiFormatOptions = computed(() => offeredApiFormats.value.map(item => ({
  id: item.id,
  labelKey: item.labelKey || apiFormatLabelKey(item.id),
  name: item.name || '',
})))
const presetApiFormat = computed(() => presetFormatForApi(draft.api, offeredApiFormatIds.value))
const endpointHintKey = computed(() => {
  if (Object.prototype.hasOwnProperty.call(copy.value, 'endpointHintKey')) return copy.value.endpointHintKey || ''
  if (!offeredApiFormatIds.value.length) return ''
  return presetApiFormat.value === 'responses' ? 'agent.cbEndpointHintResponses' : 'agent.cbEndpointHint'
})

const selectedIds = computed(() => buildChannelModels({ model: draft.model, models: draft.models || [] }).models)
const suggestions = computed(() => buildModelSuggestions({
  selectedIds: selectedIds.value,
  sessionModels: props.sessionModels,
  fetched: fetched.value,
  modelOptions: props.modelOptions,
  endpointModelsReadOnly: props.endpointModelsReadOnly,
}))

watch(() => props.visible, (visible) => {
  if (visible) initFromProps()
}, { immediate: true })

function replaceDraft(next) {
  for (const key of Object.keys(draft)) delete draft[key]
  Object.assign(draft, next)
}

function initFromProps() {
  formError.value = ''
  probing.value = false
  probe.value = null
  fetched.value = []
  pickerVisible.value = false
  const source = props.provider && typeof props.provider === 'object' ? props.provider : {}
  const reader = typeof props.adapter?.read === 'function' ? props.adapter.read : genericRead
  const raw = reader(source)
  const next = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const hasExplicitModels = Array.isArray(next.models)
  const hasLegacyExtras = Array.isArray(next.otherModels)
  if (hasExplicitModels && !hasLegacyExtras) {
    const normalized = buildChannelModels({ model: next.model, models: next.models })
    next.model = normalized.model
    next.models = normalized.models
  } else {
    const split = splitModelDraft({ model: next.model, models: hasExplicitModels ? next.models : next.otherModels })
    next.model = split.model
    next.models = split.models
  }
  delete next.otherModels
  if (next.name == null) next.name = ''
  if (next.note == null) next.note = ''
  if (next.url == null) next.url = ''
  if (next.key == null) next.key = ''
  if (next.effort == null) next.effort = ''
  // 已存 Key 状态来自编辑行（hasApiKey），供各家专属字段与校验使用；公共 Key 输入框直接显示草稿里的值。
  next.hasApiKey = props.hadApiKey === true
  if (offeredApiFormatIds.value.length) next.api = normalizeApiFormat(next.api, offeredApiFormatIds.value)
  replaceDraft(next)
}

function resetProbe() {
  probe.value = null
  fetched.value = []
  pickerVisible.value = false
}

/** 用户改 API 格式：地址是原格式的预设时清掉；自己填的地址不动。 */
function setApiFormat(value) {
  if (!offeredApiFormatIds.value.length) return
  const next = normalizeApiFormat(value, offeredApiFormatIds.value)
  if (!next || next === draft.api) return
  const currentFormat = presetFormatForApi(draft.api, offeredApiFormatIds.value)
  const url = String(draft.url || '').trim()
  if (url && getApiBasePresets(baseType.value, currentFormat).some(preset => preset.url === url)) draft.url = ''
  resetProbe()
  draft.api = next
}

/** 选中一条预设：地址由子组件回填，这里只让 API 格式跟着预设的协议走。 */
function applyApiBasePreset(preset) {
  if (!offeredApiFormatIds.value.length) return
  const next = presetFormatToApi(preset?.apiFormat, offeredApiFormatIds.value)
  if (!next || next === draft.api) return
  resetProbe()
  draft.api = next
}

function toggleModel(id) {
  const next = toggleChannelModel(draft.models || [], draft.model, id)
  draft.model = next.model
  draft.models = next.models
}

function setDefaultModel(id) {
  const next = setDefaultChannelModel(draft.models || [], id)
  draft.model = next.model
  draft.models = next.models
}

function removeModel(id) {
  const next = removeChannelModel(draft.models || [], draft.model, id)
  draft.model = next.model
  draft.models = next.models
}

function updateModels(nextModels) {
  const normalized = buildChannelModels({ model: draft.model, models: Array.isArray(nextModels) ? nextModels : [] })
  draft.model = normalized.model
  draft.models = normalized.models
}

function reorderModels(nextModels) {
  updateModels(nextModels)
}

/**
 * One real request with what the form currently holds. A blank key on an edited
 * channel means "use the stored key"; the main process resolves it and never
 * returns the key, and the error text it builds is already scrubbed.
 */
async function runProbe() {
  if (probing.value) return null
  if (!String(draft.key || '').trim() && !props.hadApiKey) {
    probe.value = { kind: 'error', text: t('agent.probeNeedInput') }
    return null
  }
  probing.value = true
  probe.value = null
  try {
    const result = await props.api.probe?.({
      providerId: props.isNew ? '' : String(props.provider?.id || ''),
      url: String(draft.url || '').trim(),
      key: String(draft.key || '').trim(),
    }) || null
    if (!result) {
      probe.value = { kind: 'error', text: t('agent.probeUnavailable') }
      return null
    }
    if (result.ok) {
      fetched.value = (Array.isArray(result.models) ? result.models : [])
        .map(item => ({ id: String(item.id || '').trim(), name: String(item.name || '').trim() }))
        .filter(item => item.id)
    }
    probe.value = describeProbe(result, t)
    return result
  } catch (error) {
    probe.value = { kind: 'error', text: t('agent.connectionFailed', { reason: error?.message || String(error) }) }
    return null
  } finally {
    probing.value = false
  }
}

function fetchModels() {
  pickerVisible.value = true
  void runProbe()
}

function testConnection() {
  pickerVisible.value = false
  void runProbe()
}

function onClose() {
  emit('close')
}

function resolveErrorMessage(error) {
  if (error && typeof error === 'object') return t(error.key, error.params || {})
  const text = String(error ?? '')
  return /^[a-zA-Z][\w]*\.[\w.]+$/.test(text) ? t(text) : text
}

function onSave() {
  if (props.saving) return
  formError.value = ''
  const ctx = {
    t,
    hadApiKey: props.hadApiKey,
    requireUrl: copy.value.requireUrl === true,
    provider: props.provider,
    isNew: props.isNew,
  }
  const error = typeof props.adapter?.validate === 'function'
    ? props.adapter.validate(draft, ctx)
    : validateChannelDraft(draft, ctx)
  if (error) {
    const text = resolveErrorMessage(error)
    formError.value = text
    ElMessage.error(text)
    return
  }
  const preparedDraft = JSON.parse(JSON.stringify(draft))
  const prepared = slots['model-slots']
    ? preparedDraft
    : { ...preparedDraft, ...buildChannelModels({ model: draft.model, models: draft.models || [] }) }
  const write = typeof props.adapter?.write === 'function'
    ? props.adapter.write
    : genericWrite
  const row = write(prepared, { provider: props.provider, isNew: props.isNew, hadApiKey: props.hadApiKey })
  if (row) emit('save', row)
}
</script>

<style scoped>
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
  display: flex; align-items: center; gap: 10px;
  padding: 12px 16px 11px; border-bottom: 1px solid var(--cc-border);
  flex-shrink: 0;
}
.pf-avatar {
  width: 28px; height: 28px; border-radius: 50%; background: var(--cc-bg-hover);
  color: var(--cc-text-muted); font-size: 13px; font-weight: 600;
  display: flex; align-items: center; justify-content: center; flex-shrink: 0;
}
.pf-title { flex: 1; font-size: 13px; font-weight: 600; color: var(--cc-text); }
.pf-close {
  width: 28px; height: 28px; border-radius: 50%; background: none;
  border: none; color: var(--cc-text-dim); font-size: 18px; cursor: pointer;
  display: flex; align-items: center; justify-content: center;
}
.pf-close:hover { background: var(--cc-bg-hover); color: var(--cc-text); }
.pf-body {
  flex: 1; padding: 14px 16px; display: flex; flex-direction: column;
  gap: 14px; overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: var(--cc-scrollbar-thumb) transparent;
}
.pf-body::-webkit-scrollbar { width: 6px; height: 6px; }
.pf-body::-webkit-scrollbar-track { background: transparent; }
.pf-body::-webkit-scrollbar-thumb { background: var(--cc-scrollbar-thumb); border-radius: 3px; }
.pf-body::-webkit-scrollbar-thumb:hover { background: var(--cc-scrollbar-thumb-hover); }
.pf-footer {
  display: flex; gap: 8px; justify-content: flex-end;
  padding: 10px 16px; border-top: 1px solid var(--cc-border); flex-shrink: 0;
}
.setting-pair { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 12px; }
.channel-form-error {
  padding: 8px 10px; border-radius: 6px;
  color: var(--cc-error); background: var(--cc-error-bg); font-size: 12px; line-height: 1.5;
  overflow-wrap: anywhere;
}
.settings-btn {
  height: 30px; padding: 0 16px; border-radius: 6px;
  font-size: 13px; cursor: pointer; border: none;
  transition: background 0.15s;
}
.settings-btn.primary { background: var(--cc-primary); color: var(--cc-btn-primary-text); }
.settings-btn.primary:hover:not(:disabled) { background: var(--cc-primary-hover); }
.settings-btn.primary:disabled { opacity: .55; cursor: not-allowed; }
.settings-btn.cancel { background: var(--cc-bg-elevated); border: 1px solid var(--cc-border-strong); color: var(--cc-text-muted); }
.settings-btn.cancel:hover { background: var(--cc-bg-hover); }
</style>
