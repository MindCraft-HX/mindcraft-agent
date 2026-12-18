<template>
  <section class="settings-section">
    <div class="settings-section-title">{{ $t('settings.sectionChannels') }}</div>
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
        <div class="sp-item-avatar">{{ providerAvatar(provider, index) }}</div>
        <div class="sp-item-info">
          <div class="sp-item-name">{{ provider.name || $t('settings.defaultProvider') }}</div>
          <div class="sp-item-url" :title="rowDetail(provider)">{{ rowDetail(provider) }}</div>
        </div>
        <div class="sp-item-actions">
          <span v-if="activeIdx === index" class="sp-inuse-badge">{{ $t('settings.inUse') }}</span>
          <button v-else class="sp-item-btn use" :disabled="saving" @click.stop="activate(index)">
            <svg width="14" height="14" viewBox="0 0 12 12"><polygon points="3,2 10,6 3,10" fill="currentColor"/></svg>{{ $t('settings.enable') }}
          </button>
          <button class="sp-item-btn icon edit" :disabled="saving" @click.stop="openEdit(index)" :title="$t('settings.edit')">
            <svg width="14" height="14" viewBox="0 0 12 12"><path d="M2 10 L2 8 L8 2 L10 4 L4 10 Z" stroke="currentColor" stroke-width="1" fill="none"/></svg>
          </button>
          <button class="sp-item-btn icon copy" :disabled="saving" @click.stop="copyProvider(index)" :title="$t('settings.copy')">
            <svg width="14" height="14" viewBox="0 0 12 12"><rect x="4" y="4" width="6" height="6" stroke="currentColor" stroke-width="1" fill="none" rx="1"/><path d="M2 8 L2 2 L8 2" stroke="currentColor" stroke-width="1" fill="none"/></svg>
          </button>
          <button v-if="canValidate" class="sp-item-btn validate" :class="{ icon: validatingIdx !== index }" :disabled="validatingIdx >= 0" @click.stop="validateProvider(index)" :title="$t('settings.validateKey')">
            <svg v-if="validatingIdx !== index" width="14" height="14" viewBox="0 0 12 12"><path d="M2 6 L5 9 L10 3" stroke="currentColor" stroke-width="1.5" fill="none"/></svg>
            <span v-else class="sp-validating-dot"></span>
          </button>
          <button class="sp-item-btn icon del" :disabled="saving" @click.stop="removeProvider(index)" :title="$t('settings.delete')">
            <svg width="14" height="14" viewBox="0 0 12 12"><path d="M3 3 L9 9 M9 3 L3 9" stroke="currentColor" stroke-width="1.5"/></svg>
          </button>
        </div>
      </div>
    </div>
    <button class="sp-add-btn" :disabled="saving" @click="addProvider">{{ $t('agent.addProvider') }}</button>

    <ProviderChannelForm
      :visible="formVisible"
      :provider="draft"
      :is-new="isNew"
      :had-api-key="draftHadApiKey"
      :kind="kind"
      :api="api"
      :model-options="normalizedModelOptions"
      :session-models="sessionModels"
      :endpoint-models-read-only="endpointModelsReadOnly"
      :channel-defaults="channelDefaults"
      :api-formats="apiFormats"
      :effort-options="normalizedEffortOptions"
      :effort-note="effortNote"
      :avatar-fallback="avatarFallback"
      :saving="saving"
      @save="handleFormSave"
      @close="formVisible = false"
    />
    <ConfirmDialog ref="confirmRef" />
  </section>
</template>

<script setup>
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus'
import ConfirmDialog from './ConfirmDialog.vue'
import ProviderChannelForm from './ProviderChannelForm.vue'
import { describeProbe, keepModelEntries, toModelIds } from '../utils/channelFormModel.mjs'

const props = defineProps({
  kind: { type: String, required: true },
  /** `get / set / activate` 读写渠道列表；`probe({ providerId, url, key })` 是真实验证（可选）。 */
  api: { type: Object, required: true },
  modelOptions: { type: Array, default: () => [] },
  /**
   * 型号清单的真实来源（可选，`[{ id, name }]`），直接透传给表单：有的话表单的勾选清单优先列它。
   * 目前只有 Antigravity 传（CLI 会话实际提供的型号）；不传的调用方行为与原来完全一样。
   */
  sessionModels: { type: Array, default: () => [] },
  /**
   * 端点返回的型号清单在表单里只读展示（只列名字、不可勾选），直接透传给表单。
   * 这一家会话清单里的名字与端点侧的不是一套时传 true（目前只有 Antigravity）；不传时行为与原来完全一样。
   */
  endpointModelsReadOnly: { type: Boolean, default: false },
  /**
   * 新渠道的初始值 `{ model, models }`，可选：默认模型与其他模型一开始就填好，用户仍可改。
   * 不传时新渠道是空白的（与原来一样）。
   */
  channelDefaults: { type: Object, default: () => ({}) },
  /**
   * 这一家可选的 API 格式（渠道存的 api 取值），直接透传给表单：非空时表单出现“API 格式”选择、
   * 地址下拉按格式筛选、保存时带上 api。目前只有 WorkBuddy 传；不传时行为与原来完全一样。
   */
  apiFormats: { type: Array, default: () => [] },
  effortOptions: { type: Array, default: () => [] },
  /** 非空时表单用它代替档位下拉（已翻译的说明），不传时行为与原来完全一样。 */
  effortNote: { type: String, default: '' },
})
const emit = defineEmits(['changed'])
const { t } = useI18n()
const GOOGLE_BASE_URL = 'https://generativelanguage.googleapis.com'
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

function normalizeOptions(options) {
  return (Array.isArray(options) ? options : []).map(option => typeof option === 'string'
    ? { id: option, name: option }
    : { id: option.id ?? option.value, name: option.name || option.label || option.id || option.value })
    .filter(option => option.id)
}
const normalizedModelOptions = computed(() => normalizeOptions(props.modelOptions))
const normalizedEffortOptions = computed(() => normalizeOptions(props.effortOptions))

function cleanProvider(provider) {
  const clone = JSON.parse(JSON.stringify(provider || {}))
  delete clone.clearApiKey
  // 渠道声明的全部模型：默认模型在前，字符串或 { id } 条目都归一成 ID。
  clone.models = toModelIds(clone.models, clone.model)
  mirrorDeclaredModels(clone)
  if (props.kind === 'antigravity') {
    clone.thoughtLevel = clone.effort !== undefined ? clone.effort : (clone.thoughtLevel || '')
    clone.runMode = ['default', 'accept-edits', 'plan'].includes(clone.runMode) ? clone.runMode : 'default'
    clone.noProxy = clone.noProxy !== false
  } else {
    clone.permissionMode = clone.permissionMode === 'auto' ? 'auto' : 'readonly'
  }
  return clone
}

/**
 * 两家的存储都以 settingsConfig 里的模型清单为准（Antigravity 的 gateway.models、
 * WorkBuddy 的 models），所以表单改了 `models` 时同步进去；WorkBuddy 保留条目上的其它字段。
 */
function mirrorDeclaredModels(provider) {
  const settings = provider.settingsConfig
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return
  provider.settingsConfig = props.kind === 'antigravity'
    ? { ...settings, gateway: { ...(settings.gateway || {}), models: [...provider.models] } }
    : { ...settings, models: keepModelEntries(settings.models, provider.models) }
}

async function loadProviders() {
  if (typeof props.api.get !== 'function') return
  error.value = ''
  try {
    const result = await props.api.get()
    rows.value = Array.isArray(result?.providers) ? result.providers : []
    activeIdx.value = Number.isInteger(result?.activeIdx) ? result.activeIdx : -1
    if (selectedIdx.value >= rows.value.length) selectedIdx.value = rows.value.length - 1
    // 与 Claude Code / Codex 相同：刚打开时“使用中”的渠道就是带底色的选中行。
    if (selectedIdx.value < 0) selectedIdx.value = activeIdx.value
  } catch (err) {
    error.value = String(err?.message || err)
  }
}

function providerAvatar(provider, index) {
  const name = String(provider?.name || '').trim()
  return name ? name[0].toUpperCase() : String(index + 1)
}

function rowDetail(provider) {
  const url = String(provider?.url || '').trim()
  return url || (props.kind === 'antigravity' ? GOOGLE_BASE_URL : provider?.model || '')
}

function selectProvider(index) {
  selectedIdx.value = index
}

/**
 * Persist the list. The main process restores blank secrets by row identity, so the
 * renderer never sends a stored key back; ACTIVATE is the only call that changes activeIdx.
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
    return true
  } catch (err) {
    error.value = String(err?.message || err)
    return false
  } finally {
    saving.value = false
  }
}

function addProvider() {
  isNew.value = true
  editingIndex.value = -1
  // 调用方给了新渠道的初始值就用它（Antigravity：默认型号与其他型号一开始就填好）
  const defaults = props.channelDefaults && typeof props.channelDefaults === 'object' ? props.channelDefaults : {}
  draft.value = cleanProvider({
    name: '', note: '', url: '', key: '', effort: '',
    model: String(defaults.model || ''),
    models: Array.isArray(defaults.models) ? [...defaults.models] : [],
    ...(props.kind === 'antigravity' ? { runMode: 'default', noProxy: true } : { permissionMode: 'readonly' }),
  })
  draftHadApiKey.value = false
  formVisible.value = true
}

function openEdit(index) {
  const provider = rows.value[index]
  if (!provider) return
  isNew.value = false
  editingIndex.value = index
  selectedIdx.value = index
  draft.value = cleanProvider({ ...provider, key: '' })
  draftHadApiKey.value = provider.hasApiKey === true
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
  const copy = cleanProvider(source)
  delete copy.id
  copy.name = `${source.name || t('settings.unnamed')}${t('settings.copySuffix')}`
  if (source.id) copy.copyFromId = source.id
  else copy.copyFromIndex = index
  const providers = rows.value.map(cleanProvider)
  providers.splice(index + 1, 0, copy)
  if (await persist(providers)) selectedIdx.value = index + 1
}

async function activate(index) {
  // 与 Claude Code / Codex 相同：点“启用”的这一行同时成为带底色的选中行。
  selectedIdx.value = index
  await persist(rows.value.map(cleanProvider), { activateIndex: index })
}

/** 弹窗头像在名称为空时显示这一行在列表里的序号（与列表行的头像同一规则）。 */
const avatarFallback = computed(() => String((isNew.value ? rows.value.length : editingIndex.value) + 1))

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
  const providers = rows.value.filter((_, itemIndex) => itemIndex !== index).map(cleanProvider)
  if (!(await persist(providers))) return
  // Deleting the channel in use leaves no channel in use on purpose; nothing else lends its key.
  if (wasActive) ElMessage.info(t('agent.activeChannelDeleted'))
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
</style>
