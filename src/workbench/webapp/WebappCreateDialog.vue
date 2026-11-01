<template>
  <!--
    受管应用启动器 + 创建对话框（W6 创建，W7 增加已有应用列表）：
    - 已有应用：目录（settings KV）中持久保存的 manifest 列表，一键重开
      同一 workspaceId —— persist:webapp-<id> 分区与登录态因此保留；
      关掉 tab 不再意味着"重新创建、重新登录"。
    - 新建：名称 + 起始 URL + 附加允许源（SSO 等，可选）→ manifest 入
      目录 → 打开 webapp:<id> 工作区。同一 startUrl 查重命中时直接打开
      既有工作区，避免生成新 id/新分区。
    入口挂 tab strip 右端工具区（WorkbenchTabs webappAdd 按钮）。
  -->
  <el-dialog
    :model-value="modelValue"
    :title="$t('webapp.create.title')"
    width="520px"
    :close-on-click-modal="false"
    append-to-body
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="wa-create">
      <!-- 已有应用（启动器）：重开同一 workspaceId，保留登录态 -->
      <section v-if="existingManifests.length" class="wa-create-existing">
        <p class="wa-create-section-title">{{ $t('webapp.create.existingTitle') }}</p>
        <ul class="wa-create-list">
          <li v-for="item in existingManifests" :key="item.workspaceId" class="wa-create-list-item">
            <div class="wa-create-list-meta">
              <b>{{ item.displayName }}</b>
              <small>{{ hostOf(item) }}</small>
            </div>
            <button type="button" class="wa-create-btn is-primary" @click="openExisting(item)">
              {{ $t('webapp.create.open') }}
            </button>
          </li>
        </ul>
      </section>

      <p class="wa-create-section-title">{{ $t('webapp.create.newTitle') }}</p>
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
      <label class="wa-create-field">
        <span>{{ $t('webapp.create.extraOriginsLabel') }}</span>
        <input
          v-model.trim="extraOrigins"
          type="text"
          :placeholder="$t('webapp.create.extraOriginsPlaceholder')"
          @keydown.enter="onConfirm"
        />
        <small class="wa-create-field-hint">{{ $t('webapp.create.extraOriginsHint') }}</small>
      </label>
      <p v-if="suggestedId" class="wa-create-id">{{ $t('webapp.create.idHint') }}<code>{{ suggestedId }}</code></p>
      <p v-if="error" class="wa-create-error">{{ error }}</p>
      <p class="wa-create-note">{{ $t('webapp.create.note') }}</p>
    </div>
    <template #footer>
      <button type="button" class="wa-create-btn" @click="emit('update:modelValue', false)">{{ $t('webapp.create.cancel') }}</button>
      <button type="button" class="wa-create-btn is-primary" :disabled="!catalogReady" @click="onConfirm">{{ $t('webapp.create.confirm') }}</button>
    </template>
  </el-dialog>
</template>

<script setup>
/**
 * WebappCreateDialog —— 受管应用启动器 + 创建入口（W6/W7）。
 * 新建提交路径：用户输入 → buildWebappManifestFromUserInput（协议归一化，
 * 非法输入不部分构造）→ upsert 目录 → api.setSetting 持久化 → 刷新目录
 * 缓存 → emit created(manifest)（shell 负责 store.open）。
 * 已有应用 / startUrl 查重命中 → emit open(manifest)：同一 workspaceId
 * 重开，分区会话与登录态保留。
 */
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  buildFictionalWebappDataset,
} from './fictionalDataset.mjs'
import {
  buildWebappManifestFromUserInput,
  findWebappManifestByStartUrl,
  mergeWebappExtraOrigins,
  serializeWebappCatalog,
  suggestWebappWorkspaceId,
  upsertWebappManifest,
  WEBAPP_CATALOG_STORE_KEY,
} from './webappWorkspaceCatalog.mjs'
import { refreshWebappCatalogCache } from './useWebappWorkspaceController.js'

defineOptions({ name: 'WebappCreateDialog' })

const props = defineProps({
  modelValue: { type: Boolean, default: false },
})
const emit = defineEmits(['update:modelValue', 'created', 'open'])

const { t } = useI18n()
const displayName = ref('')
const startUrl = ref('')
const extraOrigins = ref('')
const error = ref('')

// 目录本地响应式副本：webappCatalogManifests() 是模块级普通缓存，computed
// 直接读它不会响应水合完成；且打开对话框时必须先从 settings KV 重读——
// 否则重启后首开对话框会拿到空目录，查重失效、upsert 在空列表上整体覆盖
// 存储（"已创建的应用记录消失"的根因，W7）。
const manifests = ref([])
const catalogReady = ref(false)
watch(() => props.modelValue, async open => {
  if (!open) return
  catalogReady.value = false
  error.value = ''
  const api = typeof window !== 'undefined' ? window.electronAPI : null
  manifests.value = await refreshWebappCatalogCache(api)
  catalogReady.value = true
}, { immediate: true })

let fictionalIdsCache = null
function fictionalIds() {
  if (!fictionalIdsCache) {
    fictionalIdsCache = buildFictionalWebappDataset().workspaces.map(entry => entry.manifest.workspaceId)
  }
  return fictionalIdsCache
}

/** 已有应用列表（启动器）：目录水合完成后的响应式副本。 */
const existingManifests = computed(() => manifests.value)

function hostOf(manifest) {
  try {
    return new URL(manifest.startUrl).host
  } catch {
    return ''
  }
}

/** 重开既有工作区：同一 workspaceId → 同一 persist 分区（登录态保留）。 */
function openExisting(manifest) {
  emit('open', manifest)
  emit('update:modelValue', false)
}

/** 建议的 workspaceId（名称 slug 化 + 对照虚拟/目录去重；实时预览）。 */
const suggestedId = computed(() => (
  displayName.value
    ? suggestWebappWorkspaceId(displayName.value, [...fictionalIds(), ...manifests.value.map(item => item.workspaceId)])
    : ''
))

/** 附加允许源输入（逗号/分号/空白分隔）→ 字符串数组（解析在协议层）。 */
function parseExtraOriginsInput() {
  return extraOrigins.value.split(/[\s,;，；]+/).map(item => item.trim()).filter(Boolean)
}

async function onConfirm() {
  error.value = ''
  if (!catalogReady.value) return // 目录未水合完成前禁止提交（防空目录覆盖）
  const api = typeof window !== 'undefined' ? window.electronAPI : null
  if (!api?.setSetting) {
    error.value = t('webapp.create.bridgeMissing')
    return
  }
  const catalog = manifests.value
  // 同一 startUrl 查重：重复"创建"会生成新 workspaceId/新分区，登录态
  // 看似丢失——命中直接打开既有工作区（W7）；若填了附加允许源则合并进
  // 既有 manifest（同 id，分区/登录态不变），这是已创建应用补 SSO 白
  // 名单的通路。shell 会对已打开的工作区发 revealed open 更新 main 侧
  // 策略（startUrl 不变，不导航、不重置当前页面）。
  const existing = findWebappManifestByStartUrl(catalog, startUrl.value)
  if (existing) {
    let target = existing
    const additions = parseExtraOriginsInput()
    if (additions.length) {
      const merged = mergeWebappExtraOrigins(existing, additions)
      if (merged && merged.ssoOrigins.join('|') !== (existing.ssoOrigins || []).join('|')) {
        try {
          await api.setSetting(WEBAPP_CATALOG_STORE_KEY, serializeWebappCatalog({
            manifests: upsertWebappManifest(catalog, merged),
          }))
        } catch {
          error.value = t('webapp.create.persistFailed')
          return
        }
        await refreshWebappCatalogCache(api)
        target = merged
      }
    }
    openExisting(target)
    displayName.value = ''
    startUrl.value = ''
    extraOrigins.value = ''
    return
  }
  const candidate = buildWebappManifestFromUserInput({
    displayName: displayName.value,
    startUrl: startUrl.value,
    existingIds: [...fictionalIds(), ...catalog.map(item => item.workspaceId)],
    extraOrigins: parseExtraOriginsInput(),
  })
  if (!candidate) {
    error.value = !displayName.value
      ? t('webapp.create.invalidName')
      : t('webapp.create.invalidUrl')
    return
  }
  try {
    await api.setSetting(WEBAPP_CATALOG_STORE_KEY, serializeWebappCatalog({
      manifests: upsertWebappManifest(catalog, candidate),
    }))
  } catch {
    error.value = t('webapp.create.persistFailed')
    return
  }
  await refreshWebappCatalogCache(api)
  emit('created', candidate)
  displayName.value = ''
  startUrl.value = ''
  extraOrigins.value = ''
  emit('update:modelValue', false)
}
</script>

<style scoped>
.wa-create { display: flex; flex-direction: column; gap: 12px; }
.wa-create-section-title {
  margin: 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--cc-text-dim, #64748b);
}
.wa-create-existing {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--cc-border-light, #e8eef5);
}
.wa-create-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 220px;
  overflow: auto;
}
.wa-create-list-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 12px;
  border: 1px solid var(--cc-border-medium, #d4deea);
  border-radius: 10px;
}
.wa-create-list-meta { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.wa-create-list-meta b { font-size: 13px; color: var(--cc-text, #334155); }
.wa-create-list-meta small {
  font-size: 11.5px;
  color: var(--cc-text-muted, #94a3b8);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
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
.wa-create-field-hint { font-size: 11px; line-height: 1.5; color: var(--cc-text-muted, #94a3b8); }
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
.wa-create-btn:disabled { opacity: 0.5; cursor: default; }
</style>
