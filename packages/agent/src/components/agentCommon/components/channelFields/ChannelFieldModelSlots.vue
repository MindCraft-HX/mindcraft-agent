<template>
  <div class="setting-group model-group">
    <div class="setting-label-row">
      <label class="setting-label">{{ $t('settings.modelName') }}</label>
      <div class="setting-label-actions">
        <slot v-if="$slots.actions" name="actions" />
        <template v-else>
          <button
            type="button"
            class="setting-link"
            :disabled="probing"
            data-testid="channel-fetch-models"
            @click="$emit('fetch-models')"
          >{{ probing ? $t('settings.checking') : $t('agent.fetchModels') }}</button>
          <button
            type="button"
            class="setting-link"
            :disabled="probing"
            data-testid="channel-test-connection"
            @click="$emit('test-connection')"
          >{{ $t('agent.testConnection') }}</button>
        </template>
      </div>
    </div>
    <div v-if="probe" class="probe-result" :class="probe.kind" data-testid="channel-probe-result">{{ probe.text }}</div>
    <!-- 可勾选的型号按来源分组：真实来源（CLI 会话实际提供的型号）在前，端点返回的清单在后；
         调用方声明端点这一组只读时只列名字、不可勾选。 -->
    <template v-if="showPickerVisible">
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
            <input
              v-if="!isReadOnlyPickerGroup(group.source)"
              type="checkbox"
              :checked="selectedIds.includes(item.id)"
              @change="$emit('toggle-model', item.id)"
            />
            <span class="model-picker-name">{{ item.name || item.id }}</span>
            <span v-if="item.name && item.name !== item.id" class="model-picker-id">{{ item.id }}</span>
          </label>
        </div>
      </div>
    </template>
    <div class="setting-sublabel">{{ $t('agent.defaultModel') }}</div>
    <input
      class="setting-input"
      :value="defaultModel"
      :list="modelListId"
      :placeholder="defaultPlaceholder || $t('settings.modelNamePlaceholder')"
      data-testid="channel-default-model"
      @input="$emit('update:defaultModel', $event.target.value)"
    />
    <datalist :id="modelListId">
      <option v-for="id in suggestions" :key="id" :value="id" />
    </datalist>
    <div class="setting-sublabel">{{ $t('agent.otherModels') }}</div>
    <div class="model-chips">
      <span v-for="id in otherModels" :key="id" class="model-chip" data-testid="channel-extra-model">
        <span class="model-chip-id">{{ id }}</span>
        <button type="button" class="model-chip-remove" :title="$t('settings.delete')" @click="$emit('remove-extra', id)">×</button>
      </span>
      <input
        v-model="newModel"
        class="model-add"
        :placeholder="$t('agent.addModelPlaceholder')"
        data-testid="channel-add-model"
        @keydown.enter.prevent="addExtra"
      />
    </div>
    <slot name="advanced" />
  </div>
</template>

<script setup>
import { computed, ref } from 'vue'
import { buildChannelModels, groupModelChoices, toModelItems } from '../../utils/channelFormModel.mjs'

const props = defineProps({
  defaultModel: { type: String, default: '' },
  otherModels: { type: Array, default: () => [] },
  suggestions: { type: Array, default: () => [] },
  sessionModels: { type: Array, default: () => [] },
  fetchedModels: { type: Array, default: () => [] },
  endpointModelsReadOnly: { type: Boolean, default: false },
  probing: { type: Boolean, default: false },
  probe: { type: Object, default: null },
  showPicker: { type: Boolean, default: false },
  defaultPlaceholder: { type: String, default: '' },
})
const emit = defineEmits([
  'update:defaultModel',
  'update:otherModels',
  'fetch-models',
  'test-connection',
  'toggle-model',
  'remove-extra',
])

const modelListId = 'channel-model-options'
const newModel = ref('')
const selectedIds = computed(() => buildChannelModels({ model: props.defaultModel, extras: props.otherModels }).models)
const sessionModelItems = computed(() => toModelItems(props.sessionModels))
const pickerGroups = computed(() => groupModelChoices({ sessionModels: sessionModelItems.value, fetched: props.fetchedModels }))
const showPickerVisible = computed(() => (props.showPicker || sessionModelItems.value.length > 0) && pickerGroups.value.length > 0)

function isReadOnlyPickerGroup(source) {
  return props.endpointModelsReadOnly && source === 'endpoint'
}

function pickerHintKey(source) {
  if (source === 'session') return 'agent.sessionModelsHint'
  if (props.endpointModelsReadOnly) return 'agent.fetchedModelsReadOnlyHint'
  return 'agent.fetchedModelsHint'
}

function addExtra() {
  const id = String(newModel.value || '').trim()
  newModel.value = ''
  if (!id || selectedIds.value.includes(id)) return
  emit('update:otherModels', [...props.otherModels, id])
}
</script>

<style scoped>
.setting-group { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.setting-label-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.setting-label { font-size: 12px; color: var(--cc-text); font-weight: 600; }
.setting-label-actions { display: flex; gap: 12px; }
.setting-sublabel { margin-top: 4px; font-size: 12px; color: var(--cc-text-secondary); font-weight: 400; }
.setting-tip { font-size: 12px; color: var(--cc-text-dim); line-height: 1.4; }
.setting-link {
  padding: 0; border: none; background: none; cursor: pointer;
  font-size: 12px; color: var(--cc-primary); white-space: nowrap;
}
.setting-link:hover:not(:disabled) { text-decoration: underline; }
.setting-link:disabled { color: var(--cc-text-dim); cursor: default; }
.setting-input {
  width: 100%; box-sizing: border-box;
  background: var(--cc-bg-tertiary); border: 1px solid var(--cc-border); border-radius: 6px;
  padding: 7px 10px; color: var(--cc-text); font-size: 13px; outline: none;
  font-family: 'Cascadia Code', Consolas, monospace;
  transition: border-color 0.15s;
}
.setting-input:focus { border-color: var(--cc-primary); background: var(--cc-bg-elevated); }
.setting-input::placeholder { color: var(--cc-text-faint); }
.probe-result {
  font-size: 12px; line-height: 1.5; overflow-wrap: anywhere;
}
.probe-result.ok { color: var(--cc-success); }
.probe-result.empty { color: var(--cc-warning); }
.probe-result.error { color: var(--cc-error); }
.model-picker-group + .model-picker-group { margin-top: 10px; }
.model-picker-group .setting-tip.model-picker-source { margin-bottom: 4px; }
.model-picker {
  max-height: 150px; overflow-y: auto; padding: 4px;
  border: 1px solid var(--cc-border); border-radius: 6px; background: var(--cc-bg-tertiary);
}
.model-picker-item {
  display: flex; align-items: center; gap: 8px;
  padding: 4px 6px; border-radius: 4px; font-size: 12px; cursor: pointer;
}
.model-picker-item:hover { background: var(--cc-bg-hover); }
.model-picker-item input { margin: 0; flex-shrink: 0; accent-color: var(--cc-primary); }
.model-picker-item.is-read-only { cursor: default; }
.model-picker-item.is-read-only:hover { background: none; }
.model-picker-name { color: var(--cc-text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.model-picker-id {
  margin-left: auto; color: var(--cc-text-dim); font-size: 11px;
  font-family: 'Cascadia Code', Consolas, monospace;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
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
}
.model-chip-remove:hover { background: var(--cc-bg-elevated); color: var(--cc-error); }
.model-add {
  flex: 1; min-width: 160px; height: 22px; border: none; background: none; outline: none;
  color: var(--cc-text); font-size: 12px; font-family: 'Cascadia Code', Consolas, monospace;
}
.model-add::placeholder { color: var(--cc-text-faint); font-family: inherit; }
</style>
