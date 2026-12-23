<template>
  <section class="settings-section">
    <div class="settings-section-title">
      <span>{{ $t('settings.sectionChannels') }}</span>
      <div v-if="$slots['title-actions']" class="settings-section-action">
        <slot name="title-actions" />
      </div>
    </div>
    <div v-if="error" class="channel-error">{{ error }}</div>
    <div class="sp-list">
      <div v-if="!rows.length" class="sp-empty">{{ $t('settings.channelsEmpty') }}</div>
      <div
        v-for="(provider, index) in rows"
        :key="provider.id || index"
        class="sp-item"
        :class="{ active: selectedIdx === index, inuse: activeIdx === index }"
        data-testid="channel-row"
        @click="selectProvider(index)"
      >
        <div class="sp-item-avatar">{{ avatarFor(provider) }}</div>
        <div class="sp-item-info">
          <div class="sp-item-name">{{ nameFor(provider) }}</div>
          <div class="sp-item-url" :title="detailFor(provider)">{{ detailFor(provider) }}</div>
        </div>
        <div class="sp-item-actions">
          <span v-if="activeIdx === index" class="sp-inuse-badge" :title="$t('settings.currentInUse')">{{ $t('settings.inUse') }}</span>
          <button v-else class="sp-item-btn use" :disabled="saving" :title="$t('settings.useThisConfig')" @click.stop="activate(index)">
            <svg width="14" height="14" viewBox="0 0 12 12"><polygon points="3,2 10,6 3,10" fill="currentColor"/></svg>{{ $t('settings.enable') }}
          </button>
          <button class="sp-item-btn icon edit" :disabled="saving" @click.stop="openEdit(index)" :title="$t('settings.edit')">
            <svg width="14" height="14" viewBox="0 0 12 12"><path d="M2 10 L2 8 L8 2 L10 4 L4 10 Z" stroke="currentColor" stroke-width="1" fill="none"/></svg>
          </button>
          <button class="sp-item-btn icon copy" :disabled="saving" @click.stop="copyProvider(index)" :title="$t('settings.copy')">
            <svg width="14" height="14" viewBox="0 0 12 12"><rect x="4" y="4" width="6" height="6" stroke="currentColor" stroke-width="1" fill="none" rx="1"/><path d="M2 8 L2 2 L8 2" stroke="currentColor" stroke-width="1" fill="none"/></svg>
          </button>
          <template v-if="$slots['row-actions']">
            <span class="sp-row-actions"><slot name="row-actions" :provider="provider" :index="index" /></span>
          </template>
          <button
            v-if="canValidate"
            class="sp-item-btn validate"
            :class="validatingIdx === index ? 'is-validating' : 'icon'"
            :disabled="validatingIdx === index"
            @click.stop="validateProvider(index)"
            :title="$t('settings.validateKey')"
          >
            <template v-if="validatingIdx === index">
              <span class="sp-validating-dot"></span>
              <span class="sp-validating-text">{{ $t('settings.validating') }}</span>
            </template>
            <svg v-else width="14" height="14" viewBox="0 0 12 12"><path d="M2 6 L5 9 L10 3" stroke="currentColor" stroke-width="1.5" fill="none"/></svg>
          </button>
          <button class="sp-item-btn icon del" :disabled="saving" @click.stop="removeProvider(index)" :title="$t('settings.delete')">
            <svg width="14" height="14" viewBox="0 0 12 12"><path d="M3 3 L9 9 M9 3 L3 9" stroke="currentColor" stroke-width="1.5"/></svg>
          </button>
        </div>
      </div>
    </div>
    <button class="sp-add-btn" :disabled="saving" @click="addProvider">{{ $t('agent.addChannel') }}</button>

    <ProviderChannelForm
      :visible="formVisible"
      :provider="draft"
      :is-new="isNew"
      :had-api-key="draftHadApiKey"
      :api="api"
      :adapter="resolvedAdapter"
      :copy="formCopy"
      :key-apply-url="keyApplyUrl"
      :api-base-type="resolvedApiBaseType"
      :avatar-letter="avatarLetter"
      :model-options="normalizedModelOptions"
      :session-models="sessionModels"
      :endpoint-models-read-only="endpointModelsReadOnly"
      :api-formats="apiFormats"
      :effort-options="normalizedEffortOptions"
      :effort-note="effortNote"
      :channel-defaults="channelDefaults"
      :saving="saving"
      @save="handleFormSave"
      @close="formVisible = false"
    >
      <template v-if="$slots['before-fields']" #before-fields="slotProps">
        <slot name="before-fields" v-bind="slotProps" />
      </template>
      <template v-if="$slots.fields" #fields="slotProps">
        <slot name="fields" v-bind="slotProps" />
      </template>
      <template #fields-extra="slotProps">
        <slot name="fields-extra" v-bind="slotProps" />
        <template v-if="legacyKind && !$slots['fields-extra']">
          <div class="setting-group">
            <label class="setting-label">{{ $t('agent.thinkingEffort') }}</label>
            <div v-if="legacyShowsEffortNote(slotProps.draft.api)" class="setting-tip" data-testid="channel-effort-note">{{ effortNote }}</div>
            <ChannelFieldSelect
              v-else
              :model-value="slotProps.draft.effort"
              :options="normalizedEffortOptions"
              :placeholder="$t('agent.followSessionDefault')"
              @update:model-value="slotProps.draft.effort = $event"
            />
          </div>
          <template v-if="legacyKind === 'antigravity'">
            <ChannelFieldSelect
              :label="$t('agent.antigravityDefaultRunMode')"
              :model-value="slotProps.draft.runMode"
              :options="legacyRunModeOptions"
              @update:model-value="slotProps.draft.runMode = $event"
            />
            <div class="setting-group">
              <label class="setting-checkbox">
                <input
                  type="checkbox"
                  :checked="slotProps.draft.noProxy !== false"
                  @change="slotProps.draft.noProxy = $event.target.checked"
                />
                <span>{{ $t('agent.antigravityNoProxy') }}</span>
              </label>
            </div>
          </template>
          <ChannelFieldSelect
            v-if="legacyKind === 'codebuddy'"
            :label="$t('agent.cbDefaultRunMode')"
            :model-value="slotProps.draft.permissionMode"
            :options="legacyPermissionOptions"
            @update:model-value="slotProps.draft.permissionMode = $event"
          />
        </template>
      </template>
      <template v-if="$slots['model-slots']" #model-slots="slotProps">
        <slot name="model-slots" v-bind="slotProps" />
      </template>
      <template v-if="$slots['model-advanced']" #model-advanced="slotProps">
        <slot name="model-advanced" v-bind="slotProps" />
      </template>
      <template v-if="$slots['model-actions']" #model-actions="slotProps">
        <slot name="model-actions" v-bind="slotProps" />
      </template>
      <template v-if="$slots.permissions" #permissions="slotProps">
        <slot name="permissions" v-bind="slotProps" />
      </template>
      <template v-if="$slots['after-fields']" #after-fields="slotProps">
        <slot name="after-fields" v-bind="slotProps" />
      </template>
    </ProviderChannelForm>
    <ConfirmDialog ref="confirmRef" />
  </section>
</template>

<script setup>
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus'
import ConfirmDialog from './ConfirmDialog.vue'
import ProviderChannelForm from './ProviderChannelForm.vue'
import ChannelFieldSelect from './channelFields/ChannelFieldSelect.vue'
import { describeProbe, keepModelEntries, toModelIds } from '../utils/channelFormModel.mjs'
import { genericRead, genericWrite, validateChannelDraft } from '../utils/channelFormDraft.mjs'
import {
  buildCopyRow,
  channelDisplayName,
  channelRowDetail,
  nextActiveIndexAfterDelete,
  resolveAvatarLetter,
} from '../utils/channelListModel.mjs'

const props = defineProps({
  /** 已废弃：旧调用方传入的地址预设类型。新契约使用 `apiBaseType`；这里只作兼容。 */
  kind: { type: String, default: '' },
  apiBaseType: { type: String, default: '' },
  /** `get / set / activate` 读写渠道列表；`getFull` 取含真实 Key/配置的完整行供编辑（可选）；`probe({ providerId, url, key })` 是真实验证（可选）。 */
  api: { type: Object, required: true },
  /** 数据适配：read / write / validate / cleanProvider / rowDetail / name / mirrorModels；缺省走公共实现。 */
  adapter: { type: Object, default: () => ({}) },
  /** 删除当前渠道后的 active 策略：`activate-adjacent` | `none`。 */
  listPolicy: { type: Object, default: () => ({ onDeleteActive: 'none' }) },
  /** 头像字母回退（profile 覆写）；空则回退 '?'。 */
  avatarLetter: { type: String, default: '' },
  /** 新渠道初始值 `{ defaultAuthMode?, model?, models? }`。 */
  channelDefaults: { type: Object, default: () => ({}) },
  modelOptions: { type: Array, default: () => [] },
  sessionModels: { type: Array, default: () => [] },
  endpointModelsReadOnly: { type: Boolean, default: false },
  /** 这一家可选的 API 格式（渠道存的 api 取值）；非空时表单出现“API 格式”选择。 */
  apiFormats: { type: Array, default: () => [] },
  effortOptions: { type: Array, default: () => [] },
  /** 非空时表单用它代替档位下拉（已翻译的说明）。 */
  effortNote: { type: String, default: '' },
  keyApplyUrl: { type: String, default: 'https://www.mindcraft.com.cn/#/apiKeys' },
  /** 文案覆盖键（标题 / 字段标签 / 提示等）。 */
  copy: { type: Object, default: () => ({}) },
})
const emit = defineEmits(['changed'])
const { t } = useI18n()

const rows = ref([])
const activeIdx = ref(-1)
const selectedIdx = ref(-1)
const saving = ref(false)
const error = ref('')
const confirmRef = ref(null)
const validatingIdx = ref(-1)
const canValidate = computed(() => typeof props.api?.probe === 'function')

const formVisible = ref(false)
const isNew = ref(false)
const editingIndex = ref(-1)
const draft = ref({})
const draftHadApiKey = ref(false)
// 快速切换编辑/新增时，只让最后一次打开请求落地。
let formOpenSeq = 0

function normalizeOptions(options) {
  return (Array.isArray(options) ? options : []).map(option => typeof option === 'string'
    ? { id: option, name: option, labelKey: '' }
    : { id: option.id ?? option.value, name: option.name || option.label || option.id || option.value, labelKey: option.labelKey || '' })
    .filter(option => option.id)
}
const normalizedModelOptions = computed(() => normalizeOptions(props.modelOptions))
const normalizedEffortOptions = computed(() => normalizeOptions(props.effortOptions))
const legacyRunModeOptions = [
  { id: 'auto', semantic: 'auto', labelKey: 'agent.runModeAuto' },
  { id: 'default', semantic: 'ask', labelKey: 'agent.runModeAskBeforeEdits' },
  { id: 'plan', semantic: 'plan', labelKey: 'agent.runModePlanMode' },
]
const legacyPermissionOptions = [
  { id: 'auto', semantic: 'auto', labelKey: 'agent.runModeAuto' },
  { id: 'readonly', semantic: 'readOnly', labelKey: 'agent.runModeReadonly' },
]

// ── 旧调用方兼容（C 块接入 adapter/copy 后移除） ─────────────────────────────────────
// 现有 Antigravity / WorkBuddy 的 APISetting 只传了 `kind`，没有传 adapter / copy。
// 这里为它们补齐与迁移前相同的缺省行为；一旦调用方传入新的 adapter 声明，这层兼容不生效。
const legacyKind = computed(() => {
  const custom = props.adapter || {}
  if (typeof custom.read === 'function' || typeof custom.write === 'function' || typeof custom.cleanProvider === 'function') return ''
  return props.kind === 'antigravity' || props.kind === 'codebuddy' ? props.kind : ''
})
const resolvedApiBaseType = computed(() => props.apiBaseType || props.kind || '')

function cleanProvider(provider) {
  if (typeof props.adapter?.cleanProvider === 'function') return props.adapter.cleanProvider(provider)
  const kind = props.adapter && (typeof props.adapter.read === 'function' || typeof props.adapter.write === 'function')
    ? ''
    : (props.kind === 'antigravity' || props.kind === 'codebuddy' ? props.kind : '')
  const clone = JSON.parse(JSON.stringify(provider || {}))
  // 渲染层临时字段不落盘：clearApiKey 是旧删除指令，hasApiKey 只是公开行的“已存 Key”标记。
  delete clone.clearApiKey
  delete clone.hasApiKey
  // 渠道声明的全部模型：默认模型在前，字符串或 { id } 条目都归一成 ID。
  clone.models = toModelIds(clone.models, clone.model)
  mirrorDeclaredModels(clone, kind)
  applyLegacyProviderDefaults(clone, kind)
  return clone
}

/**
 * 存储以 settingsConfig 里的模型清单为准（gateway.models / models），所以表单改了 `models` 时同步进去。
 */
function mirrorDeclaredModels(provider, kind) {
  if (typeof props.adapter?.mirrorModels === 'function') { props.adapter.mirrorModels(provider); return }
  const settings = provider.settingsConfig
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return
  if (kind === 'antigravity') {
    provider.settingsConfig = { ...settings, gateway: { ...(settings.gateway || {}), models: [...provider.models] } }
  } else if (kind === 'codebuddy') {
    provider.settingsConfig = { ...settings, models: keepModelEntries(settings.models, provider.models) }
  } else if (settings.gateway && typeof settings.gateway === 'object' && !Array.isArray(settings.gateway)) {
    provider.settingsConfig = { ...settings, gateway: { ...settings.gateway, models: [...provider.models] } }
  } else {
    provider.settingsConfig = { ...settings, models: keepModelEntries(settings.models, provider.models) }
  }
}

function applyLegacyProviderDefaults(provider, kind) {
  if (kind === 'antigravity') {
    provider.thoughtLevel = provider.effort !== undefined ? provider.effort : (provider.thoughtLevel || '')
    provider.runMode = ['default', 'auto', 'plan'].includes(provider.runMode) ? provider.runMode : 'auto'
    provider.noProxy = provider.noProxy !== false
  } else if (kind === 'codebuddy') {
    provider.permissionMode = provider.permissionMode === 'readonly' ? 'readonly' : 'auto'
  }
}

function legacyRead(provider, kind) {
  const read = genericRead(provider)
  if (kind === 'antigravity') {
    read.effort = read.effort || read.thoughtLevel || ''
    read.runMode = ['default', 'auto', 'plan'].includes(read.runMode) ? read.runMode : 'auto'
    read.noProxy = read.noProxy !== false
  } else if (kind === 'codebuddy') {
    read.effort = read.effort || ''
    read.permissionMode = read.permissionMode === 'readonly' ? 'readonly' : 'auto'
  }
  return read
}

function legacyWrite(currentDraft, ctx, kind) {
  const row = genericWrite(currentDraft, ctx)
  if (kind === 'antigravity') {
    row.effort = currentDraft.effort !== undefined ? currentDraft.effort : ''
    row.thoughtLevel = row.effort
    row.runMode = ['default', 'auto', 'plan'].includes(currentDraft.runMode) ? currentDraft.runMode : 'auto'
    row.noProxy = currentDraft.noProxy !== false
  } else if (kind === 'codebuddy') {
    row.effort = currentDraft.effort !== undefined ? currentDraft.effort : ''
    row.permissionMode = currentDraft.permissionMode === 'readonly' ? 'readonly' : 'auto'
  }
  return row
}

const legacyAdapter = computed(() => {
  const kind = legacyKind.value
  if (!kind) return null
  return {
    read: provider => legacyRead(provider, kind),
    write: (currentDraft, ctx) => legacyWrite(currentDraft, ctx, kind),
    validate: (currentDraft, ctx) => validateChannelDraft(currentDraft, { ...ctx, requireUrl: kind === 'codebuddy' }),
  }
})

const resolvedAdapter = computed(() => {
  const custom = props.adapter && typeof props.adapter === 'object' ? props.adapter : {}
  const legacy = legacyAdapter.value
  if (!legacy) return custom
  return {
    ...custom,
    read: typeof custom.read === 'function' ? custom.read : legacy.read,
    write: typeof custom.write === 'function' ? custom.write : legacy.write,
    validate: typeof custom.validate === 'function' ? custom.validate : legacy.validate,
  }
})

const formCopy = computed(() => {
  const custom = props.copy && typeof props.copy === 'object' ? props.copy : {}
  const kind = legacyKind.value
  if (kind === 'antigravity') {
    return {
      urlLabelKey: 'agent.antigravityBaseUrl',
      urlPlaceholder: 'https://generativelanguage.googleapis.com',
      endpointHintKey: 'agent.geminiEndpointHint',
      urlOptional: true,
      defaultModelPlaceholder: 'agent.modelIdPlaceholder',
      ...custom,
    }
  }
  if (kind === 'codebuddy') {
    return { urlLabelKey: 'agent.cbBaseUrl', requireUrl: true, ...custom }
  }
  return custom
})

function legacyShowsEffortNote(apiValue) {
  const ids = (Array.isArray(props.apiFormats) ? props.apiFormats : [])
    .map(item => (typeof item === 'string' ? item : item?.id))
    .filter(Boolean)
  const responses = ids.length > 0 && (apiValue === 'openai-responses' || apiValue === 'responses')
  return Boolean(props.effortNote) && !responses
}

async function loadProviders() {
  if (typeof props.api.get !== 'function') return
  error.value = ''
  try {
    const result = await props.api.get()
    rows.value = Array.isArray(result?.providers) ? result.providers : []
    activeIdx.value = Number.isInteger(result?.activeIdx) ? result.activeIdx : -1
    if (selectedIdx.value >= rows.value.length) selectedIdx.value = rows.value.length - 1
    if (selectedIdx.value < 0) selectedIdx.value = activeIdx.value
  } catch (err) {
    error.value = String(err?.message || err)
  }
}

function avatarFor(provider) {
  return resolveAvatarLetter(provider, { fallback: props.avatarLetter })
}

function nameFor(provider) {
  if (typeof resolvedAdapter.value.name === 'function') {
    const custom = resolvedAdapter.value.name(provider, { t })
    if (custom) return custom
  }
  return channelDisplayName(provider, { defaultName: t('settings.defaultProvider') })
}

function detailFor(provider) {
  if (typeof resolvedAdapter.value.rowDetail === 'function') {
    const custom = resolvedAdapter.value.rowDetail(provider, { t })
    if (custom) return custom
  }
  return channelRowDetail(provider, { fallbackLabel: t('settings.defaultAddress') })
}

function selectProvider(index) {
  selectedIdx.value = index
}

/**
 * Persist the list. A row opened for edit comes from the full provider row and carries
 * its original key; an untouched save writes that same value back. Public/fallback rows
 * leave `key` blank, and the main process restores blank secrets by row identity.
 * ACTIVATE is the only call that changes activeIdx.
 */
async function persist(providers, { activateIndex = -1 } = {}) {
  saving.value = true
  error.value = ''
  try {
    const payload = { providers: providers.map(cleanProvider) }
    const result = activateIndex >= 0
      ? await props.api.activate({ ...payload, activeIdx: activateIndex })
      : await props.api.set(payload)
    if (result?.ok === false) throw new Error(result.error || result.reason || 'save failed')
    await loadProviders()
    emit('changed')
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent('mindcraft-channels-changed'))
    }
    return true
  } catch (err) {
    error.value = String(err?.message || err)
    return false
  } finally {
    saving.value = false
  }
}

function addProvider() {
  formOpenSeq += 1
  isNew.value = true
  editingIndex.value = -1
  const defaults = props.channelDefaults && typeof props.channelDefaults === 'object' ? props.channelDefaults : {}
  const kind = props.adapter && (typeof props.adapter.read === 'function' || typeof props.adapter.write === 'function')
    ? ''
    : props.kind
  draft.value = cleanProvider({
    name: '', note: '', url: '', key: '', effort: '',
    model: String(defaults.model || ''),
    models: Array.isArray(defaults.models) ? [...defaults.models] : [],
    ...(kind === 'antigravity' ? { runMode: 'auto', noProxy: true } : kind === 'codebuddy' ? { permissionMode: 'auto' } : {}),
  })
  draftHadApiKey.value = false
  draft.value.hasApiKey = false
  formVisible.value = true
}

async function openEdit(index) {
  const provider = rows.value[index]
  if (!provider) return
  const seq = ++formOpenSeq
  isNew.value = false
  editingIndex.value = index
  selectedIdx.value = index
  // 列表是公开行（key 为空 + hasApiKey 标记）；编辑时向声明了 getFull 的调用方取完整行，
  // 让 Key / authJson / tomlText 等字段照旧版直接进入草稿（password 掩码显示，可点“显示”）。
  let source = provider
  if (typeof props.api?.getFull === 'function') {
    try {
      const result = await props.api.getFull()
      const list = Array.isArray(result?.providers) ? result.providers : (Array.isArray(result) ? result : [])
      const match = provider.id != null
        ? list.find(item => item && item.id != null && String(item.id) === String(provider.id))
        : null
      if (match && typeof match === 'object') source = match
    } catch (_) {
      // 完整行读取失败：回退当前公开行；Key 留空时由主进程按原行保留。
    }
  }
  if (seq !== formOpenSeq) return
  const hasKey = source.hasApiKey === true || provider.hasApiKey === true || Boolean(String(source.key || '').trim())
  draft.value = cleanProvider({ ...source, key: source.key || '' })
  draftHadApiKey.value = hasKey
  draft.value.hasApiKey = hasKey
  formVisible.value = true
}

async function handleFormSave(provider) {
  const stored = cleanProvider(provider)
  const providers = rows.value.map(cleanProvider)
  if (isNew.value) providers.push(stored)
  else providers.splice(editingIndex.value, 1, stored)
  // SET keeps the channel in use; only a first-ever channel is activated on creation.
  const activateIndex = isNew.value && activeIdx.value < 0 ? providers.length - 1 : -1
  if (await persist(providers, { activateIndex })) {
    formVisible.value = false
    ElMessage.success(t('settings.saved'))
  }
}

/** Duplicate a channel in place. The stored key is copied by the main process. */
async function copyProvider(index) {
  const source = rows.value[index]
  if (!source) return
  const copy = buildCopyRow(cleanProvider(source), index, {
    copySuffix: t('settings.copySuffix'),
    unnamedLabel: t('settings.unnamed'),
  })
  const providers = rows.value.map(cleanProvider)
  providers.splice(index + 1, 0, copy)
  if (await persist(providers)) selectedIdx.value = index + 1
}

async function activate(index) {
  selectedIdx.value = index
  await persist(rows.value.map(cleanProvider), { activateIndex: index })
}

/** 真实验证：主进程用这一行已保存的 Key 向端点请求一次模型列表；Key 不回传渲染端。 */
async function validateProvider(index) {
  const provider = rows.value[index]
  if (!provider || validatingIdx.value >= 0) return
  validatingIdx.value = index
  const name = provider.name || t('settings.unnamed')
  try {
    const result = await props.api.probe({ providerId: provider.id || '', url: provider.url || '' })
    if (result?.ok) {
      const count = Array.isArray(result.models) ? result.models.length : 0
      ElMessage.success(t('settings.validOk', { name, elapsed: result.elapsed }) + (count ? ` · ${t('agent.modelCount', { count })}` : ''))
    } else {
      ElMessage.error(describeProbe(result, t)?.text || t('settings.apiKeyInvalidShort'))
    }
  } catch (err) {
    ElMessage.error(t('settings.validFailedSimple', { error: err?.message || String(err) }))
  } finally {
    validatingIdx.value = -1
  }
}

async function removeProvider(index) {
  const provider = rows.value[index]
  if (!provider) return
  const confirmed = await confirmRef.value?.open({
    message: t('agent.deleteChannelConfirm', { name: provider.name || '' }),
    okText: t('settings.delete'),
    cancelText: t('common.cancel'),
  })
  if (!confirmed) return
  const wasActive = activeIdx.value === index
  const remaining = rows.value.filter((_, itemIndex) => itemIndex !== index)
  const policy = props.listPolicy?.onDeleteActive === 'activate-adjacent' ? 'activate-adjacent' : 'none'
  const nextIdx = nextActiveIndexAfterDelete(index, remaining.length, policy)
  const cleaned = remaining.map(cleanProvider)
  if (wasActive && policy === 'activate-adjacent' && remaining.length > 0) {
    if (!(await persist(cleaned, { activateIndex: nextIdx }))) return
    return
  }
  if (!(await persist(cleaned))) return
  // Deleting the channel in use leaves no channel in use on purpose unless the caller declared adjacency.
  if (wasActive && policy === 'none') ElMessage.info(t('agent.activeChannelDeleted'))
}

defineExpose({ loadProviders })
</script>

<style lang="scss" scoped>
/* 卡片内的区块、渠道行、图标按钮、添加按钮都来自公共骨架（agentCommon/styles/settings-page.scss）。 */
@use '../styles/settings-page';

.channel-error {
  margin-bottom: 8px; padding: 8px 10px; border-radius: 6px;
  color: var(--cc-error); background: var(--cc-error-bg); font-size: 12px; line-height: 1.5;
  overflow-wrap: anywhere;
}
.setting-group { display: flex; flex-direction: column; gap: 5px; }
.setting-label { font-size: 12px; color: var(--cc-text-secondary); font-weight: 500; }
.setting-tip { font-size: 12px; color: var(--cc-text-dim); line-height: 1.4; }
.setting-checkbox {
  display: inline-flex; align-items: center; gap: 8px; min-height: 20px;
  font-size: 12px; color: var(--cc-text-secondary); cursor: pointer; user-select: none;
}
.setting-checkbox input {
  width: 14px; height: 14px; margin: 0; flex-shrink: 0;
  accent-color: var(--cc-primary); cursor: pointer;
}
</style>
