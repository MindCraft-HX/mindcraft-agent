<template>
  <div v-if="visible" class="pf-overlay" data-testid="channel-form">
    <div class="pf-panel" @click.stop>
      <div class="pf-header">
        <span class="pf-title">{{ isNew ? $t('settings.addProvider') : $t('settings.editProvider') }}</span>
        <button class="pf-close" @click="onClose">×</button>
      </div>
      <div class="pf-body">
        <div class="avatar-row">
          <div class="pf-avatar">{{ avatarLetter }}</div>
        </div>

        <!-- 字段顺序、间距与 Codex / Claude Code 的添加供应商弹窗一致 -->
        <!-- 名称 | 备注 同一行两列（同 Claude Code），弹窗在默认窗口高度下不出滚动条 -->
        <div class="setting-pair">
          <div class="setting-group">
            <label class="setting-label">{{ $t('settings.providerName') }}</label>
            <input class="setting-input" v-model="form.name" :placeholder="$t('settings.namePlaceholder')" data-testid="channel-name" />
          </div>
          <div class="setting-group">
            <label class="setting-label">{{ $t('settings.remark') }}</label>
            <input class="setting-input" v-model="form.note" :placeholder="$t('settings.remarkOptional')" />
          </div>
        </div>

        <div class="setting-group">
          <label class="setting-label">API Key</label>
          <div class="setting-row">
            <input
              class="setting-input"
              :type="showKey ? 'text' : 'password'"
              v-model="form.key"
              autocomplete="new-password"
              :placeholder="hadApiKey ? $t('agent.keepExistingApiKey') : $t('agent.enterApiKey')"
            />
            <button class="setting-eye" type="button" @click="showKey = !showKey">{{ showKey ? $t('common.hide') : $t('common.show') }}</button>
          </div>
        </div>

        <!-- 地址：预设下拉 + 自定义。两家都存基址，协议路径由 CLI 自己拼。WorkBuddy 的下拉按 API 格式筛选 -->
        <div class="setting-group">
          <div class="setting-label-row">
            <label class="setting-label">
              {{ kind === 'antigravity' ? $t('agent.antigravityBaseUrl') : $t('agent.cbBaseUrl') }}
              <span v-if="kind === 'antigravity'" class="setting-hint">{{ $t('settings.optional') }}</span>
            </label>
            <!-- API 格式：只在调用方给了可选项的那一家出现（WorkBuddy）。选预设时跟着预设的协议走 -->
            <div v-if="apiFormatOptions.length" class="setting-label-actions api-format">
              <label class="api-format-label" for="channel-api-format">{{ $t('agent.apiFormat') }}</label>
              <div class="setting-select-wrap api-format-select">
                <select
                  id="channel-api-format"
                  class="setting-input setting-select"
                  :value="form.api"
                  data-testid="channel-api-format"
                  @change="setApiFormat($event.target.value)"
                >
                  <option v-for="option in apiFormatOptions" :key="option.id" :value="option.id">{{ option.name }}</option>
                </select>
              </div>
            </div>
          </div>
          <ApiBaseInput
            class="setting-base"
            :model-value="form.url"
            :agent-type="kind"
            :api-format="presetApiFormat"
            input-class="setting-input"
            :placeholder="urlPlaceholder"
            @update:model-value="form.url = String($event || '')"
            @preset-selected="applyApiBasePreset"
          />
          <div class="setting-tip">{{ $t(endpointHintKey) }}</div>
        </div>

        <!-- 模型：默认模型 + 其他模型；可以从端点拉取列表后勾选 -->
        <div class="setting-group">
          <div class="setting-label-row">
            <label class="setting-label">{{ $t('settings.modelName') }}</label>
            <div class="setting-label-actions">
              <button type="button" class="setting-link" :disabled="probing" data-testid="channel-fetch-models" @click="fetchModels">
                {{ probing ? $t('settings.checking') : $t('agent.fetchModels') }}
              </button>
              <button type="button" class="setting-link" :disabled="probing" data-testid="channel-test-connection" @click="testConnection">
                {{ $t('agent.testConnection') }}
              </button>
            </div>
          </div>
          <div v-if="probe" class="probe-result" :class="probe.kind" data-testid="channel-probe-result">{{ probe.text }}</div>
          <!-- 可勾选的型号按来源分组：真实来源（CLI 会话实际提供的型号，只有调用方给了才出现）在前，
               端点返回的清单在后。调用方声明端点的名字 CLI 不认时（Antigravity），端点这一组只读
               （只列名字、不可勾选），会话清单拿不到时也一样；两份都没有时什么都不显示（与原来一样）。 -->
          <template v-if="showPicker">
            <div v-for="group in pickerGroups" :key="group.source" class="model-picker-group">
              <div class="setting-tip model-picker-source">{{ $t(pickerHintKey(group.source)) }}</div>
              <div
                class="model-picker"
                :class="{ 'is-read-only': isReadOnlyPickerGroup(group.source) }"
                data-testid="channel-model-picker"
                :data-source="group.source"
                :data-read-only="isReadOnlyPickerGroup(group.source) ? 'true' : null"
              >
                <label v-for="item in group.items" :key="item.id" class="model-picker-item" :class="{ 'is-read-only': isReadOnlyPickerGroup(group.source) }">
                  <input v-if="!isReadOnlyPickerGroup(group.source)" type="checkbox" :checked="selectedIds.includes(item.id)" @change="toggleModel(item.id)" />
                  <span class="model-picker-name">{{ item.name || item.id }}</span>
                  <span v-if="item.name && item.name !== item.id" class="model-picker-id">{{ item.id }}</span>
                </label>
              </div>
            </div>
          </template>
          <div class="setting-sublabel">{{ $t('agent.defaultModel') }}</div>
          <input
            class="setting-input"
            v-model="form.model"
            :list="modelListId"
            :placeholder="kind === 'antigravity' ? $t('agent.modelIdPlaceholder') : $t('settings.modelNamePlaceholder')"
          />
          <datalist :id="modelListId">
            <option v-for="id in suggestions" :key="id" :value="id" />
          </datalist>
          <div class="setting-sublabel">{{ $t('agent.otherModels') }}</div>
          <div class="model-chips">
            <span v-for="id in extraModels" :key="id" class="model-chip" data-testid="channel-extra-model">
              <span class="model-chip-id">{{ id }}</span>
              <button type="button" class="model-chip-remove" :title="$t('settings.delete')" @click="removeExtra(id)">×</button>
            </span>
            <input
              v-model="newModel"
              class="model-add"
              :placeholder="$t('agent.addModelPlaceholder')"
              data-testid="channel-add-model"
              @keydown.enter.prevent="addExtra"
            />
          </div>
        </div>

        <div class="setting-group">
          <label class="setting-label">{{ $t('agent.thinkingEffort') }}</label>
          <!-- 调用方给了说明（这一家的档位在 API Key 渠道下到不了请求）：只说明，不列档位、不可选。
               渠道选了声明档位的 API 格式（WorkBuddy 的 OpenAI Responses）时例外：档位到得了请求，照常可选 -->
          <div v-if="showEffortNote" class="setting-tip" data-testid="channel-effort-note">{{ effortNote }}</div>
          <div v-else class="setting-select-wrap">
            <select class="setting-input setting-select" v-model="form.effort">
              <option value="">{{ $t('agent.followSessionDefault') }}</option>
              <option v-for="option in normalizedEffortOptions" :key="option.id" :value="option.id">{{ option.name }}</option>
            </select>
            <span class="setting-select-arrow">▾</span>
          </div>
        </div>

        <div class="setting-group">
          <label class="setting-label">{{ kind === 'codebuddy' ? $t('agent.cbDefaultRunMode') : $t('agent.antigravityDefaultRunMode') }}</label>
          <div class="setting-select-wrap">
            <select v-if="kind === 'codebuddy'" class="setting-input setting-select" v-model="form.permissionMode">
              <option value="readonly">{{ $t('agent.runModeReadonly') }}</option>
              <option value="auto">{{ $t('agent.runModeAuto') }}</option>
            </select>
            <select v-else class="setting-input setting-select" v-model="form.runMode">
              <option value="default">{{ $t('agent.antigravityRunModeDefault') }}</option>
              <option value="accept-edits">{{ $t('agent.antigravityRunModeAcceptEdits') }}</option>
              <option value="plan">{{ $t('agent.antigravityRunModePlan') }}</option>
            </select>
            <span class="setting-select-arrow">▾</span>
          </div>
        </div>

        <div v-if="kind === 'antigravity'" class="setting-group">
          <label class="setting-checkbox">
            <input type="checkbox" v-model="form.noProxy" />
            <span>{{ $t('agent.antigravityNoProxy') }}</span>
          </label>
        </div>
      </div>
      <div class="pf-footer">
        <button class="settings-btn cancel" @click="onClose">{{ $t('common.cancel') }}</button>
        <button class="settings-btn primary" :disabled="saving" @click="onSave">{{ $t('common.save') }}</button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus'
import ApiBaseInput from './ApiBaseInput.vue'
import { getApiBasePresets } from '../utils/apiBaseCatalog.mjs'
import { buildChannelModels, describeProbe, groupModelChoices, splitChannelModels, toModelIds, toModelItems } from '../utils/channelFormModel.mjs'

const { t } = useI18n()

/**
 * 渠道存的 API 格式（api 字段的取值）。只有 openai-responses 走 OpenAI Responses，其余取值（含没写的）
 * 一律按 Chat Completions——与主进程运行时的判断一致（codebuddy/cliTransport.js 的 isResponsesApi）。
 */
const CHAT_API = 'openai-completions'
const RESPONSES_API = 'openai-responses'
/** 渠道的 API 格式 → 地址预设的协议字段（apiBaseCatalog.mjs 的 apiFormat）；预设的协议 → 渠道的 API 格式。 */
const PRESET_FORMAT_BY_API = { [RESPONSES_API]: 'responses' }
const API_BY_PRESET_FORMAT = { chat: CHAT_API, responses: RESPONSES_API }
const API_FORMAT_LABEL_KEYS = {
  [CHAT_API]: 'agent.apiFormatChatCompletions',
  [RESPONSES_API]: 'agent.apiFormatOpenaiResponses',
}

const props = defineProps({
  visible: { type: Boolean, default: false },
  provider: { type: Object, default: null },
  isNew: { type: Boolean, default: false },
  /** Renderer-facing flag: the stored row already has a key, so a blank input keeps it. */
  hadApiKey: { type: Boolean, default: false },
  kind: { type: String, default: 'antigravity' },
  /**
   * 这一家可选的 API 格式（渠道存的 api 取值），如 ['openai-completions', 'openai-responses']。
   * 非空时表单出现“API 格式”选择、地址下拉按它筛选、保存时带上 api；不传时行为与原来完全一样。
   */
  apiFormats: { type: Array, default: () => [] },
  /** 头像在名称为空时显示的文字（调用方给这一行的序号）。 */
  avatarFallback: { type: String, default: '' },
  /** Suggested model IDs (runtime selectors or the CLI's own list); never treated as the channel's models. */
  modelOptions: { type: Array, default: () => [] },
  /**
   * 型号清单的真实来源（可选）：`[{ id, name }]`。目前只有 Antigravity 传——CLI 会话实际提供的型号。
   * 有的话勾选清单优先列它，端点返回的清单排在后面并标明来源；不传时行为与原来完全一样。
   */
  sessionModels: { type: Array, default: () => [] },
  /**
   * 端点返回的清单只读展示（只列名字、不可勾选），会话清单拿不到时也一样，不退回到可勾选。
   * 这一家端点侧的名字不是 CLI 认的那一套时传 true（Antigravity）；不传时行为与原来完全一样（WorkBuddy）。
   */
  endpointModelsReadOnly: { type: Boolean, default: false },
  effortOptions: { type: Array, default: () => [] },
  /**
   * 非空时用它代替档位下拉（已翻译的说明）：这一家的档位在 API Key 渠道下到不了请求，由模型服务端决定，
   * 所以不列档位。不传时行为与原来完全一样。
   */
  effortNote: { type: String, default: '' },
  saving: { type: Boolean, default: false },
  /** Channel to the main process: `probe({ providerId, url, key })` → `{ ok, elapsed, models, error }`. */
  api: { type: Object, default: () => ({}) },
})
const emit = defineEmits(['save', 'close'])

const GOOGLE_BASE_URL = 'https://generativelanguage.googleapis.com'
const modelListId = computed(() => `channel-model-options-${props.kind}`)
const urlPlaceholder = computed(() => (props.kind === 'antigravity'
  ? GOOGLE_BASE_URL
  : 'https://api.example.com/v1'))

const showKey = ref(false)
const form = reactive({ name: '', note: '', key: '', url: '', model: '', effort: '', runMode: 'default', noProxy: true, permissionMode: 'readonly', api: CHAT_API })
/** Models besides the default one; saved together with `form.model` as the channel's `models`. */
const extraModels = ref([])
const newModel = ref('')
const probing = ref(false)
const probe = ref(null)
const fetched = ref([])
const pickerVisible = ref(false)

const normalizedEffortOptions = computed(() => (Array.isArray(props.effortOptions) ? props.effortOptions : []).map(option => typeof option === 'string'
  ? { id: option, name: option }
  : { id: option.id ?? option.value, name: option.name || option.label || option.id || option.value }
).filter(option => option.id))

const offeredApiFormats = computed(() => (Array.isArray(props.apiFormats) ? props.apiFormats : []).filter(id => API_FORMAT_LABEL_KEYS[id]))
const apiFormatOptions = computed(() => offeredApiFormats.value.map(id => ({ id, name: t(API_FORMAT_LABEL_KEYS[id]) })))
const isResponsesFormat = computed(() => offeredApiFormats.value.includes(RESPONSES_API) && form.api === RESPONSES_API)
/** 地址下拉只列当前格式的那一组预设；不提供格式选择的那一家（Antigravity）不筛，与原来一样。 */
const presetApiFormat = computed(() => (offeredApiFormats.value.length ? (PRESET_FORMAT_BY_API[form.api] || 'chat') : ''))
const endpointHintKey = computed(() => {
  if (props.kind === 'antigravity') return 'agent.geminiEndpointHint'
  return isResponsesFormat.value ? 'agent.cbEndpointHintResponses' : 'agent.cbEndpointHint'
})
// 调用方给了说明（这一家的档位在 API Key 渠道下到不了请求）就只说明；但渠道选了声明档位的格式时档位到得了请求，照常可选。
const showEffortNote = computed(() => Boolean(props.effortNote) && !isResponsesFormat.value)

/** 把存着的 api 归到表单提供的格式里：不是 Responses 的一律按 Chat；不提供格式选择时也没有这个字段。 */
function apiFormatFor(value) {
  const offered = offeredApiFormats.value
  if (!offered.length) return CHAT_API
  const wanted = value === RESPONSES_API ? RESPONSES_API : CHAT_API
  return offered.includes(wanted) ? wanted : offered[0]
}

/** 换了格式，之前那个端点的探测结果和模型清单不再对应：清掉（进行中的探测照常跑完，不发第二个）。 */
function resetProbe() {
  probe.value = null
  fetched.value = []
  pickerVisible.value = false
}

/** 用户改 API 格式：地址是原格式的预设时清掉（两种格式的基址往往不同，例如智谱 Chat 是 /api/paas/v4、Responses 是 /api/v1）；自己填的地址不动。 */
function setApiFormat(value) {
  const next = apiFormatFor(value)
  if (next === form.api) return
  const currentFormat = PRESET_FORMAT_BY_API[form.api] || 'chat'
  const url = String(form.url || '').trim()
  if (getApiBasePresets(props.kind, currentFormat).some(preset => preset.url === url)) form.url = ''
  resetProbe()
  form.api = next
}

/** 选中一条预设：地址填进去，API 格式跟着预设的协议走（下拉按当前格式筛选，这里写明一次）。 */
function applyApiBasePreset(preset) {
  if (!offeredApiFormats.value.length) return
  const next = API_BY_PRESET_FORMAT[preset?.apiFormat]
  if (!next || next === form.api) return
  resetProbe()
  form.api = next
}

const avatarLetter = computed(() => {
  const name = String(form.name || '').trim()
  return name ? name[0].toUpperCase() : (props.avatarFallback || '?')
})

/** Every model this channel declares, the default one first. */
const selectedIds = computed(() => buildChannelModels({ model: form.model, extras: extraModels.value }).models)
const sessionModelItems = computed(() => toModelItems(props.sessionModels))
const pickerGroups = computed(() => groupModelChoices({ sessionModels: sessionModelItems.value, fetched: fetched.value }))
// 点过“获取模型列表”，或者调用方本来就给了真实来源的清单：有东西可列就显示。
const showPicker = computed(() => (pickerVisible.value || sessionModelItems.value.length > 0) && pickerGroups.value.length > 0)
/** 端点返回的那一组是否只读：调用方声明了（这一家端点侧的名字 CLI 不认），且这一组正是端点返回的。 */
function isReadOnlyPickerGroup(source) {
  return props.endpointModelsReadOnly && source === 'endpoint'
}
function pickerHintKey(source) {
  if (source === 'session') return 'agent.sessionModelsHint'
  if (props.endpointModelsReadOnly) return 'agent.fetchedModelsReadOnlyHint'
  return 'agent.fetchedModelsHint'
}
const suggestions = computed(() => {
  const ids = [
    ...selectedIds.value,
    ...sessionModelItems.value.map(item => item.id),
    // 只读的端点清单不能在这里选：默认模型的候选里也不列它的名字
    ...(props.endpointModelsReadOnly ? [] : fetched.value.map(item => item.id)),
    ...toModelIds(props.modelOptions),
  ]
  return [...new Set(ids.filter(Boolean))]
})

watch(() => props.visible, (visible) => {
  if (visible) initFromProps()
}, { immediate: true })

function initFromProps() {
  showKey.value = false
  probing.value = false
  probe.value = null
  fetched.value = []
  pickerVisible.value = false
  newModel.value = ''
  const provider = props.provider || {}
  form.name = provider.name || ''
  form.note = provider.note || ''
  form.key = provider.key || ''
  form.url = provider.url || ''
  form.effort = provider.effort || provider.thoughtLevel || ''
  form.runMode = ['default', 'accept-edits', 'plan'].includes(provider.runMode) ? provider.runMode : 'default'
  form.noProxy = provider.noProxy !== false
  form.permissionMode = provider.permissionMode === 'auto' ? 'auto' : 'readonly'
  form.api = apiFormatFor(provider.api)
  const split = splitChannelModels({ model: provider.model, models: provider.models })
  form.model = split.model
  extraModels.value = split.extras
}

function onClose() {
  emit('close')
}

function toggleModel(id) {
  if (selectedIds.value.includes(id)) {
    extraModels.value = extraModels.value.filter(item => item !== id)
    if (form.model === id) form.model = extraModels.value[0] || ''
    if (form.model) extraModels.value = extraModels.value.filter(item => item !== form.model)
  } else {
    extraModels.value = [...extraModels.value, id]
  }
}

function addExtra() {
  const id = String(newModel.value || '').trim()
  newModel.value = ''
  if (!id || selectedIds.value.includes(id)) return
  extraModels.value = [...extraModels.value, id]
}

function removeExtra(id) {
  extraModels.value = extraModels.value.filter(item => item !== id)
}

/**
 * One real request with what the form currently holds. A blank key on an edited
 * channel means "use the stored key"; the main process resolves it and never
 * returns the key, and the error text it builds is already scrubbed.
 */
async function runProbe() {
  if (probing.value) return null
  if (!String(form.key || '').trim() && !props.hadApiKey) {
    probe.value = { kind: 'error', text: t('agent.probeNeedInput') }
    return null
  }
  probing.value = true
  probe.value = null
  try {
    const result = await props.api.probe?.({
      providerId: props.isNew ? '' : String(props.provider?.id || ''),
      url: String(form.url || '').trim(),
      key: String(form.key || '').trim(),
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

function onSave() {
  if (props.saving) return
  if (!String(form.name || '').trim()) {
    ElMessage.error(t('settings.pleaseSetName'))
    return
  }
  if (!String(form.key || '').trim() && !props.hadApiKey) {
    ElMessage.error(t('settings.pleaseSetApiKey'))
    return
  }
  if (props.kind === 'codebuddy' && !String(form.url || '').trim()) {
    ElMessage.error(t('settings.pleaseSetBaseUrl'))
    return
  }
  const { model, models } = buildChannelModels({ model: form.model, extras: extraModels.value })
  emit('save', {
    ...(props.provider || {}),
    name: form.name.trim(),
    note: form.note,
    key: form.key,
    url: String(form.url || '').trim(),
    model,
    models,
    effort: form.effort,
    // 渠道的 API 格式：只在表单提供了格式选择时带上（其它调用方不写这个字段，行为与原来一样）
    ...(offeredApiFormats.value.length ? { api: form.api } : {}),
    ...(props.kind === 'codebuddy'
      ? { permissionMode: form.permissionMode }
      : { thoughtLevel: form.effort, runMode: form.runMode, noProxy: form.noProxy }),
  })
}
</script>

<style lang="scss" scoped>
@use '../styles/settings-page' as sp;

/* 弹窗骨架、输入框、按钮的尺寸与 Codex / Claude Code 的 ProviderForm 相同；颜色只用 --cc-* 主题变量。 */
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
  display: flex; align-items: center; justify-content: space-between;
  padding: 13px 16px 11px; border-bottom: 1px solid var(--cc-border);
  flex-shrink: 0;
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
/* 名称 | 备注：同一行两列（同 Claude Code 的弹窗） */
.setting-pair { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 12px; }
.setting-label { font-size: 12px; color: var(--cc-text-secondary); font-weight: 500; }
.setting-label-row {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
}
/* “模型名称”是一组字段的标题，下面的“默认模型 / 其他模型”是它的从属标签 */
.setting-label-row .setting-label { font-weight: 600; color: var(--cc-text); }
.setting-label-actions { display: flex; gap: 12px; }
.setting-sublabel {
  margin-top: 4px;
  font-size: 12px; color: var(--cc-text-secondary); font-weight: 400;
}
.setting-hint { color: var(--cc-text-dim); font-weight: 400; }
/* “API 格式”：地址标题行右侧的紧凑下拉，只在这一家提供格式选择时出现 */
.api-format { align-items: center; gap: 8px; }
.api-format-label { font-size: 12px; color: var(--cc-text-dim); font-weight: 400; white-space: nowrap; }
.api-format-select { width: 220px; }
.api-format-select .setting-select { padding-top: 3px; padding-bottom: 3px; font-size: 12px; }
.setting-tip { font-size: 12px; color: var(--cc-text-dim); line-height: 1.4; }
.setting-link {
  padding: 0; border: none; background: none; cursor: pointer;
  font-size: 12px; color: var(--cc-primary); white-space: nowrap;
  &:hover:not(:disabled) { text-decoration: underline; }
  &:disabled { color: var(--cc-text-dim); cursor: default; }
}
.setting-row { display: flex; gap: 6px; }
.setting-input {
  background: var(--cc-bg-tertiary); border: 1px solid var(--cc-border); border-radius: 6px;
  padding: 7px 10px; color: var(--cc-text); font-size: 13px; outline: none;
  font-family: 'Cascadia Code', Consolas, monospace;
  transition: border-color 0.15s; width: 100%; box-sizing: border-box;
}
.setting-input:focus { border-color: var(--cc-primary); background: var(--cc-bg-elevated); }
.setting-input::placeholder { color: var(--cc-text-faint); }
/* 端点输入框：与同一弹窗里其他输入框同一高度、字体和描边。
   ApiBaseInput 自带的内边距比表单的输入框高 2px、字体也不同；只在这张表单里对齐，不改其他家的用法。 */
.setting-base :deep(.api-base-input__field) {
  padding: 7px 36px 7px 10px;
  border-color: var(--cc-border);
  background-color: var(--cc-bg-tertiary);
  font-family: 'Cascadia Code', Consolas, monospace;
}
.setting-base :deep(.api-base-input__field:focus) { border-color: var(--cc-primary); background-color: var(--cc-bg-elevated); }
.setting-base :deep(.api-base-input__toggle) { border-left-color: var(--cc-border); background: var(--cc-bg-tertiary); }
.setting-base :deep(.api-base-input__toggle:hover) { background: var(--cc-bg-hover); }
.setting-select-wrap { position: relative; width: 100%; }
.setting-select {
  @include sp.control-select;
  width: 100%; display: block;
  background-color: var(--cc-bg-tertiary);
  font-family: inherit;
  & option { background: var(--cc-bg-secondary); color: var(--cc-text); }
}
.setting-select:focus { background-color: var(--cc-bg-elevated); }
.setting-select-arrow { display: none; }
.setting-eye {
  min-width: 44px; border-radius: 6px; background: var(--cc-bg-input); border: 1px solid var(--cc-border-strong);
  color: var(--cc-text-dim); cursor: pointer; font-size: 13px; flex-shrink: 0; padding: 0 8px;
}
.setting-eye:hover { background: var(--cc-bg-hover); }
.setting-checkbox {
  display: inline-flex; align-items: center; gap: 8px; min-height: 20px;
  font-size: 12px; color: var(--cc-text-secondary); cursor: pointer; user-select: none;
  input {
    width: 14px; height: 14px; margin: 0; flex-shrink: 0;
    accent-color: var(--cc-primary); cursor: pointer;
  }
}

/* 探测结果：成功绿、失败红；文案由主进程去掉 Key 之后才到这里 */
.probe-result {
  font-size: 12px; line-height: 1.5; overflow-wrap: anywhere;
  &.ok { color: var(--cc-success); }
  &.empty { color: var(--cc-warning); }
  &.error { color: var(--cc-error); }
}

/* 可勾选的模型：按来源分组（CLI 会话提供的在前），勾选加入本渠道；组与组之间留出清楚的间隔 */
.model-picker-group + .model-picker-group { margin-top: 10px; }
.model-picker-group .setting-tip.model-picker-source { margin-bottom: 4px; }
.model-picker {
  max-height: 150px; overflow-y: auto; padding: 4px;
  border: 1px solid var(--cc-border); border-radius: 6px; background: var(--cc-bg-tertiary);
}
.model-picker-item {
  display: flex; align-items: center; gap: 8px;
  padding: 4px 6px; border-radius: 4px; font-size: 12px; cursor: pointer;
  &:hover { background: var(--cc-bg-hover); }
  input { margin: 0; flex-shrink: 0; accent-color: var(--cc-primary); }
  /* 只读的端点清单：只列名字，没有复选框，也不响应点击 */
  &.is-read-only { cursor: default; &:hover { background: none; } }
}
.model-picker-name {
  color: var(--cc-text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.model-picker-id {
  margin-left: auto; color: var(--cc-text-dim); font-size: 11px;
  font-family: 'Cascadia Code', Consolas, monospace;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}

/* 其他模型：标签 + 行内输入；模型很多时框内滚动，最多约四行，不把弹窗撑长 */
.model-chips {
  display: flex; flex-wrap: wrap; gap: 6px; align-items: center; align-content: flex-start;
  min-height: 28px; max-height: 118px; overflow-y: auto;
  padding: 4px 6px; box-sizing: border-box;
  border: 1px solid var(--cc-border); border-radius: 6px; background: var(--cc-bg-tertiary);
}
.model-chip {
  display: inline-flex; align-items: center; gap: 2px; max-width: 100%;
  padding: 0 2px 0 8px; border-radius: 4px; background: var(--cc-bg-hover);
  font-size: 12px; color: var(--cc-text);
}
.model-chip-id {
  font-family: 'Cascadia Code', Consolas, monospace;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 320px;
}
.model-chip-remove {
  width: 18px; height: 18px; border: none; border-radius: 4px; background: none;
  color: var(--cc-text-dim); font-size: 13px; line-height: 1; cursor: pointer;
  display: inline-flex; align-items: center; justify-content: center;
  &:hover { background: var(--cc-bg-elevated); color: var(--cc-error); }
}
.model-add {
  flex: 1; min-width: 160px; height: 22px; border: none; background: none; outline: none;
  color: var(--cc-text); font-size: 12px; font-family: 'Cascadia Code', Consolas, monospace;
  &::placeholder { color: var(--cc-text-faint); font-family: inherit; }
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
