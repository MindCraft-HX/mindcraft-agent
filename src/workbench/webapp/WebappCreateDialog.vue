<template>
  <!--
    受管应用创建对话框（W6）：应用名称 + 起始 URL → manifest 入目录
    （settings KV）→ 打开 webapp:<id> 工作区。不新增左侧栏目——入口挂
    tab strip 右端工具区（WorkbenchTabs webappAdd 按钮）。
    V1 契约：allowedOrigins = [startUrl origin]；SSO/多 origin/连接器
    声明走后续受管应用声明导入（Phase 4）。
  -->
  <el-dialog
    :model-value="modelValue"
    :title="$t('webapp.create.title')"
    width="460px"
    :close-on-click-modal="false"
    append-to-body
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="wa-create">
      <label class="wa-create-field">
        <span>{{ $t('webapp.create.nameLabel') }}</span>
        <input
          v-model.trim="displayName"
          type="text"
          maxlength="40"
          :placeholder="$t('webapp.create.namePlaceholder')"
          @keydown.enter="onConfirm"
        />
      </label>
      <label class="wa-create-field">
        <span>{{ $t('webapp.create.urlLabel') }}</span>
        <input
          v-model.trim="startUrl"
          type="text"
          :placeholder="$t('webapp.create.urlPlaceholder')"
          @keydown.enter="onConfirm"
        />
      </label>
      <p v-if="suggestedId" class="wa-create-id">{{ $t('webapp.create.idHint') }}<code>{{ suggestedId }}</code></p>
      <p v-if="error" class="wa-create-error">{{ error }}</p>
      <p class="wa-create-note">{{ $t('webapp.create.note') }}</p>
    </div>
    <template #footer>
      <button type="button" class="wa-create-btn" @click="emit('update:modelValue', false)">{{ $t('webapp.create.cancel') }}</button>
      <button type="button" class="wa-create-btn is-primary" @click="onConfirm">{{ $t('webapp.create.confirm') }}</button>
    </template>
  </el-dialog>
</template>

<script setup>
/**
 * WebappCreateDialog —— 受管应用创建入口（W6）。
 * 提交路径：用户输入 → buildWebappManifestFromUserInput（协议归一化，
 * 非法输入不部分构造）→ upsert 目录 → api.setSetting 持久化 →
 * 刷新目录缓存 → emit created(manifest)（shell 负责 store.open）。
 */
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  buildFictionalWebappDataset,
} from './fictionalDataset.mjs'
import {
  buildWebappManifestFromUserInput,
  serializeWebappCatalog,
  suggestWebappWorkspaceId,
  upsertWebappManifest,
  WEBAPP_CATALOG_STORE_KEY,
} from './webappWorkspaceCatalog.mjs'
import { refreshWebappCatalogCache, webappCatalogManifests } from './useWebappWorkspaceController.js'

defineOptions({ name: 'WebappCreateDialog' })

defineProps({
  modelValue: { type: Boolean, default: false },
})
const emit = defineEmits(['update:modelValue', 'created'])

const { t } = useI18n()
const displayName = ref('')
const startUrl = ref('')
const error = ref('')

let fictionalIdsCache = null
function fictionalIds() {
  if (!fictionalIdsCache) {
    fictionalIdsCache = buildFictionalWebappDataset().workspaces.map(entry => entry.manifest.workspaceId)
  }
  return fictionalIdsCache
}

/** 建议的 workspaceId（名称 slug 化 + 对照虚拟/目录去重；实时预览）。 */
const suggestedId = computed(() => (
  displayName.value
    ? suggestWebappWorkspaceId(displayName.value, [...fictionalIds(), ...webappCatalogManifests().map(item => item.workspaceId)])
    : ''
))

async function onConfirm() {
  error.value = ''
  const api = typeof window !== 'undefined' ? window.electronAPI : null
  if (!api?.setSetting) {
    error.value = t('webapp.create.bridgeMissing')
    return
  }
  const manifests = webappCatalogManifests()
  const candidate = buildWebappManifestFromUserInput({
    displayName: displayName.value,
    startUrl: startUrl.value,
    existingIds: [...fictionalIds(), ...manifests.map(item => item.workspaceId)],
  })
  if (!candidate) {
    error.value = !displayName.value
      ? t('webapp.create.invalidName')
      : t('webapp.create.invalidUrl')
    return
  }
  try {
    await api.setSetting(WEBAPP_CATALOG_STORE_KEY, serializeWebappCatalog({
      manifests: upsertWebappManifest(manifests, candidate),
    }))
  } catch {
    error.value = t('webapp.create.persistFailed')
    return
  }
  await refreshWebappCatalogCache(api)
  emit('created', candidate)
  displayName.value = ''
  startUrl.value = ''
  emit('update:modelValue', false)
}
</script>

<style scoped>
.wa-create { display: flex; flex-direction: column; gap: 12px; }
.wa-create-field { display: flex; flex-direction: column; gap: 4px; }
.wa-create-field span { font-size: 12px; color: var(--cc-text-dim, #64748b); }
.wa-create-field input {
  padding: 7px 10px;
  border: 1px solid var(--cc-border-medium, #d4deea);
  border-radius: 8px;
  font-size: 13px;
  color: var(--cc-text, #334155);
  background: var(--cc-bg, #ffffff);
  outline: none;
}
.wa-create-field input:focus { border-color: var(--cc-primary, #2563eb); }
.wa-create-id {
  margin: 0;
  font-size: 12px;
  color: var(--cc-text-muted, #94a3b8);
  display: flex;
  align-items: center;
  gap: 6px;
}
.wa-create-id code {
  padding: 1px 8px;
  border-radius: 999px;
  background: var(--cc-bg-hover, rgba(0, 0, 0, 0.05));
  color: var(--cc-primary, #2563eb);
}
.wa-create-error { margin: 0; font-size: 12px; color: #dc2626; }
.wa-create-note { margin: 0; font-size: 11.5px; line-height: 1.6; color: var(--cc-text-muted, #94a3b8); }
.wa-create-btn {
  padding: 6px 16px;
  border-radius: 8px;
  border: 1px solid var(--cc-border-medium, #d4deea);
  background: transparent;
  font-size: 12.5px;
  color: var(--cc-text-dim, #64748b);
  cursor: pointer;
  margin-left: 8px;
}
.wa-create-btn.is-primary {
  border-color: var(--cc-primary, #2563eb);
  background: var(--cc-primary, #2563eb);
  color: #ffffff;
}
</style>
