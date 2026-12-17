<template>
  <section class="channel-manager">
    <div class="settings-main">
      <div class="sp-left">
        <div class="sp-list-header">{{ $t('settings.configList') }}</div>
        <div v-if="error" class="channel-error">{{ error }}</div>
        <div class="sp-list">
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
                <svg width="10" height="10" viewBox="0 0 12 12"><polygon points="3,2 10,6 3,10" fill="currentColor"/></svg>{{ $t('settings.enable') }}
              </button>
              <button class="sp-item-btn edit" :disabled="saving" @click.stop="openEdit(index)">
                <svg width="10" height="10" viewBox="0 0 12 12"><path d="M2 10 L2 8 L8 2 L10 4 L4 10 Z" stroke="currentColor" stroke-width="1" fill="none"/></svg>{{ $t('settings.edit') }}
              </button>
              <button class="sp-item-btn copy" :disabled="saving" @click.stop="copyProvider(index)">
                <svg width="10" height="10" viewBox="0 0 12 12"><rect x="4" y="4" width="6" height="6" stroke="currentColor" stroke-width="1" fill="none" rx="1"/><path d="M2 8 L2 2 L8 2" stroke="currentColor" stroke-width="1" fill="none"/></svg>{{ $t('settings.copy') }}
              </button>
              <button class="sp-item-btn del" :disabled="saving" @click.stop="removeProvider(index)">
                <svg width="10" height="10" viewBox="0 0 12 12"><path d="M3 3 L9 9 M9 3 L3 9" stroke="currentColor" stroke-width="1.5"/></svg>{{ $t('settings.delete') }}
              </button>
            </div>
          </div>
        </div>
        <button class="sp-add-btn" :disabled="saving" @click="addProvider">{{ $t('agent.addProvider') }}</button>
      </div>
    </div>

    <ProviderChannelForm
      :visible="formVisible"
      :provider="draft"
      :is-new="isNew"
      :had-api-key="draftHadApiKey"
      :kind="kind"
      :model-options="normalizedModelOptions"
      :effort-options="normalizedEffortOptions"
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

const props = defineProps({
  kind: { type: String, required: true },
  api: { type: Object, required: true },
  modelOptions: { type: Array, default: () => [] },
  effortOptions: { type: Array, default: () => [] },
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
  if (props.kind === 'antigravity') {
    clone.thoughtLevel = clone.effort !== undefined ? clone.effort : (clone.thoughtLevel || '')
    clone.runMode = ['default', 'accept-edits', 'plan'].includes(clone.runMode) ? clone.runMode : 'default'
    clone.noProxy = clone.noProxy !== false
  } else {
    clone.permissionMode = clone.permissionMode === 'auto' ? 'auto' : 'readonly'
  }
  return clone
}

async function loadProviders() {
  if (typeof props.api.get !== 'function') return
  error.value = ''
  try {
    const result = await props.api.get()
    rows.value = Array.isArray(result?.providers) ? result.providers : []
    activeIdx.value = Number.isInteger(result?.activeIdx) ? result.activeIdx : -1
    if (selectedIdx.value >= rows.value.length) selectedIdx.value = rows.value.length - 1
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
  draft.value = cleanProvider({
    name: '', note: '', url: '', key: '', model: '', effort: '',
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
  await persist(rows.value.map(cleanProvider), { activateIndex: index })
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
.channel-manager { display: flex; flex-direction: column; min-width: 0; }
.settings-main { display: flex; flex: 1; overflow: hidden; min-height: 0; }
.settings-main .sp-left {
  width: 100%; flex-shrink: 0;
  display: flex; flex-direction: column; overflow: hidden;
}
.sp-list-header {
  padding: 12px 12px 6px; font-size: 12px; color: var(--cc-text-dim); font-weight: 600;
  flex-shrink: 0; display: flex; align-items: center; gap: 6px;
  border-top: 1px solid var(--cc-border-light);
}
.sp-list {
  flex: 1; overflow-y: auto; padding: 6px;
  display: flex; flex-direction: column; gap: 3px;
}
.sp-item {
  display: flex; align-items: center; gap: 8px; padding: 7px 8px;
  border-radius: 6px; cursor: pointer; border: 1px solid transparent;
  transition: background 0.12s;
}
.sp-item:hover { background: var(--cc-bg-elevated); }
.sp-item.active { background: var(--cc-bg-elevated); border-color: var(--cc-primary); }
.sp-item.inuse:not(.active) { border-color: transparent; }
.sp-item-avatar {
  width: 26px; height: 26px; border-radius: 6px; background: var(--cc-bg-hover);
  color: var(--cc-text-muted); font-size: 12px; font-weight: 600; flex-shrink: 0;
  display: flex; align-items: center; justify-content: center;
}
.sp-item.inuse .sp-item-avatar { background: var(--cc-primary-bg); color: var(--cc-primary); }
.sp-item-info { flex: 1; min-width: 0; }
.sp-item-name { font-size: 12px; color: var(--cc-text-secondary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sp-item-url { font-size: 10px; color: var(--cc-text-dim); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-top: 1px; }
.sp-inuse-badge {
  font-size: 10px; color: var(--cc-primary); flex-shrink: 0;
  display: flex; align-items: center; gap: 2px;
  height: 20px; padding: 0 4px; border-radius: 3px;
  background: var(--cc-primary-bg); border: 1px solid var(--cc-primary-border);
}
.sp-item-actions {
  display: flex; flex-wrap: wrap; justify-content: flex-end;
  gap: 2px; flex-shrink: 0;
}
/* 渠道行操作：四家统一的“芯片”按钮（与 Claude Code / Codex 的同名规则保持一致） */
.sp-item-btn {
  height: 24px; border-radius: 5px; border: 1px solid transparent;
  background: transparent; color: var(--cc-text-secondary); cursor: pointer;
  display: inline-flex; align-items: center; gap: 4px;
  padding: 0 8px; font-size: 12px; line-height: 1; white-space: nowrap;
  transition: background 0.12s, color 0.12s, border-color 0.12s;
}
.sp-item-btn:hover:not(:disabled) { background: var(--cc-bg-hover); border-color: var(--cc-border); color: var(--cc-text); }
.sp-item-btn.edit:hover:not(:disabled) { color: var(--cc-primary); }
.sp-item-btn.use:hover:not(:disabled) { color: var(--cc-info); }
.sp-item-btn.copy:hover:not(:disabled) { color: var(--cc-hljs-keyword); }
.sp-item-btn.del:hover:not(:disabled) { color: var(--cc-error); }
.sp-item-btn:disabled { opacity: 0.4; cursor: not-allowed; }
.sp-add-btn {
  margin: 6px; padding: 6px; border-radius: 6px; background: none;
  border: 1px dashed var(--cc-border); color: var(--cc-text-dim); cursor: pointer; font-size: 11px;
  transition: border-color 0.12s, color 0.12s;
}
.sp-add-btn:hover:not(:disabled) { border-color: var(--cc-primary); color: var(--cc-primary); }
.sp-add-btn:disabled { opacity: 0.5; cursor: not-allowed; }
.channel-error {
  margin: 6px 12px 0; padding: 6px 8px; border-radius: 6px;
  color: var(--cc-error); background: var(--cc-error-bg); font-size: 11px; line-height: 1.5;
  overflow-wrap: anywhere;
}
</style>
