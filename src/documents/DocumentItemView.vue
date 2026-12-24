<template>
  <div
    ref="bodyRef"
    class="doc-body"
    :class="{
      'is-loading': tab.isLoading,
      'is-editor': isEditor,
    }"
  >
    <component
      ref="viewerRef"
      :is="currentViewer"
      :key="currentViewerKey"
      v-bind="currentViewerProps"
      @openExternal="emit('open-external', tab)"
      @update:editorText="emit('editor-change', $event)"
      @update:dirty="emit('update:dirty', $event)"
      @update:modelValue="emit('editor-change', $event)"
    />
    <div v-if="tab.isLoading" class="doc-loading-mask">
      <div class="doc-loading-card">
        <el-icon class="doc-loading-icon"><Loading /></el-icon>
        <div class="doc-loading-title">{{ $t('doc.opening') }}</div>
        <div class="doc-loading-desc">{{ $t('doc.openingDesc') }}</div>
      </div>
    </div>
    <!-- 加载失败错误卡：布局恢复/迁移的文档读取失败时不再静默显示空文档 -->
    <div v-else-if="tab.isLoadError" class="doc-loading-mask">
      <div class="doc-loading-card doc-error-card">
        <el-icon class="doc-error-icon"><WarningFilled /></el-icon>
        <div class="doc-loading-title">{{ $t('doc.loadFailed') }}</div>
        <div class="doc-loading-desc doc-error-path">{{ tab.filePath || tab.name }}</div>
        <el-button size="small" type="primary" @click="emit('retry')">
          {{ $t('common.retry') }}
        </el-button>
      </div>
    </div>
  </div>
</template>

<script setup>
/**
 * DocumentItemView — 单文档视图（设计 docs/workbench-split-and-terminal.md 4.3）。
 *
 * 只负责渲染一个文档 tab 的内容区：viewer 动态组件选择、加载遮罩、
 * 编辑模式下的 is-editor 布局切换。不持有任何文档状态——草稿/脏标志/
 * 编辑模式全部由 compatibility shell（mdViewer/index.vue）以 props 传入，
 * 用户输入经 emits 上抛。不得 import 文档域控制器：状态唯一 owner 在
 * shell/controller 层，本组件是纯视图。
 */
import { computed, ref } from 'vue'

defineOptions({ name: 'DocumentItemView' })
import { Loading, WarningFilled } from '@element-plus/icons-vue'
import MarkdownViewer from '@/components/mdViewer/viewers/MarkdownViewer.vue'
import CodeTextViewer from '@/components/mdViewer/viewers/CodeTextViewer.vue'
import HtmlViewer from '@/components/mdViewer/viewers/HtmlViewer.vue'
import SvgViewer from '@/components/mdViewer/viewers/SvgViewer.vue'
import PdfViewer from '@/components/mdViewer/viewers/PdfViewer.vue'
import ImageViewer from '@/components/mdViewer/viewers/ImageViewer.vue'
import UnsupportedViewer from '@/components/mdViewer/viewers/UnsupportedViewer.vue'
import { isEditableFile, EDIT_MODE } from '@/components/mdViewer/editState.mjs'

const props = defineProps({
  // 当前 tab 对象（id/name/filePath/ext/viewerType/text/binary/isLoading/canonicalDocumentKey…）
  tab: { type: Object, required: true },
  // shell 的编辑状态投影 { text, isDirty }；不可编辑文件为 undefined
  editState: { type: Object, default: undefined },
  // 默认感知（defaultEditMode 回落）的当前编辑模式，用于 viewer props 与分段高亮
  editMode: { type: String, default: '' },
  // tabEditModes 原始值（无 defaultEditMode 回落），用于 is-editor 与 viewer key，
  // 与拆分前 index.vue 的表达式逐项对齐
  editModeRaw: { type: String, default: '' },
  // 外部变更静默重载时的自增序号，迫使 viewer 重建
  reloadRevision: { type: Number, default: 0 },
})

const emit = defineEmits(['open-external', 'editor-change', 'update:dirty', 'retry'])

const VIEWER_MAP = {
  markdown: MarkdownViewer,
  code: CodeTextViewer,
  html: HtmlViewer,
  svg: SvgViewer,
  pdf: PdfViewer,
  image: ImageViewer,
  unsupported: UnsupportedViewer,
}

const bodyRef = ref(null)
const viewerRef = ref(null)

const currentViewer = computed(() => VIEWER_MAP[props.tab?.viewerType || 'unsupported'] || UnsupportedViewer)

// 编辑器模式：撑满 + 隐藏外层滚动（编辑器自行管理滚动）。
// 与拆分前一致使用 raw 模式值（无 defaultEditMode 回落）。
const isEditor = computed(() => {
  const tab = props.tab
  if (!tab || !isEditableFile(tab)) return false
  return tab.viewerType === 'code'
    || (props.editModeRaw || EDIT_MODE.PREVIEW_ONLY) !== EDIT_MODE.PREVIEW_ONLY
})

const currentViewerKey = computed(() => {
  const tab = props.tab
  if (!tab) return ''
  const mode = props.editModeRaw || ''
  const editable = props.editState ? 'edit' : ''
  const reload = props.reloadRevision || 0
  return `${tab.id}:${tab.viewerType}:${tab.filePath || tab.name}:${editable}:${mode}:${reload}`
})

const currentViewerProps = computed(() => {
  const tab = props.tab
  if (!tab) return {}
  const editable = isEditableFile(tab)
  const mode = editable && (tab.viewerType === 'markdown' || tab.viewerType === 'html' || tab.viewerType === 'svg')
    ? props.editMode
    : EDIT_MODE.PREVIEW_ONLY
  const state = props.editState
  return {
    text: tab.text,
    binary: tab.binary,
    filePath: tab.filePath,
    name: tab.name,
    ext: tab.ext,
    size: tab.size || 0,
    mimeType: tab.mimeType || '',
    isLoading: tab.isLoading,
    // 编辑相关
    editMode: mode,
    isEditable: editable,
    editorText: state?.text ?? tab.text,
    dirty: Boolean(state?.isDirty),
  }
})

// 滚动访问器：shell 的滚动记忆（saveCurrentTabScroll/restoreDocTabScroll）
// 需要触达 code viewer 内部滚动与 body 滚动容器，统一经 expose 转发，
// 视图 DOM 细节不外泄。
defineExpose({
  getViewerScrollTop: () => viewerRef.value?.getScrollTop?.(),
  setViewerScrollTop: (top) => viewerRef.value?.setScrollTop?.(top),
  getBodyElement: () => bodyRef.value,
  // 行号定位（app.js:42）：转发给当前 viewer；viewer 未实现时为 undefined = 不支持
  revealLine: (line) => viewerRef.value?.revealLine?.(line),
})
</script>

<style scoped>
.doc-body {
  position: relative;
  flex: 1;
  min-width: 0;
  overflow-y: auto;
  /* 滚动容器始终铺满工作区；仅用内边距约束宽屏阅读行宽，
     让纸张底色连续、滚动条贴右缘，左右留白处也能直接滚轮滚动。 */
  padding: 28px max(28px, calc((100% - 1160px) / 2)) 40px;
  width: 100%;
  max-width: none;
  margin: 0;
  box-sizing: border-box;
  color: var(--doc-text);
  background: var(--doc-paper);
}

/* 编辑器模式：撑满 + 隐藏外层滚动（编辑器自行管理滚动） */
.doc-body.is-editor {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 0;
  max-width: none;
}

.doc-body.is-editor > :deep(*) {
  flex: 1;
  min-height: 0;
}

.doc-loading-mask {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: var(--cc-bg-overlay, rgba(255, 255, 255, 0.78));
  backdrop-filter: blur(4px);
}

.doc-loading-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  min-width: 280px;
  padding: 22px 24px;
  border: 1px solid var(--cc-border-light, #dbe4f0);
  border-radius: 18px;
  background: var(--cc-bg-elevated, rgba(255, 255, 255, 0.94));
  box-shadow: 0 24px 40px var(--cc-bg-overlay, rgba(15, 23, 42, 0.08));
}

.doc-loading-icon {
  font-size: 22px;
  color: var(--cc-primary, #2563eb);
  animation: doc-spin 0.9s linear infinite;
}

.doc-loading-title {
  font-size: 15px;
  font-weight: 700;
  color: var(--cc-text, #0f172a);
}

.doc-loading-desc {
  font-size: 12px;
  color: var(--cc-text-dim, #64748b);
}

.doc-error-card {
  border-color: var(--cc-danger-border, #f3c2c2);
}

.doc-error-icon {
  font-size: 22px;
  color: var(--cc-danger, #dc2626);
}

.doc-error-path {
  max-width: 360px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  direction: rtl;
}

@media (max-width: 768px) {
  .doc-body {
    margin: 0;
    padding: 18px 14px 28px;
  }
}

@keyframes doc-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
