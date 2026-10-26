<template>
  <div class="viewer-svg" :class="`viewer-svg--${editMode}`">
    <!-- 图形预览：img 上下文渲染 SVG——脚本不执行、外部引用不加载，
         比 iframe 更安全（SVG 是常见脚本/外链载体）。透明底用棋盘格衬托。 -->
    <div v-if="isPreview" class="svg-stage">
      <img
        v-if="svgDataUri"
        class="svg-image"
        :src="svgDataUri"
        alt=""
        draggable="false"
        @error="renderFailed = true"
        @load="renderFailed = false"
      />
      <div v-else class="svg-empty">{{ t('doc.svgEmpty') }}</div>
      <div v-if="renderFailed && svgDataUri" class="svg-empty">{{ t('doc.svgBroken') }}</div>
    </div>

    <!-- 源码（svg 无分屏；edit-only/split 一律编辑器） -->
    <CodeMirrorEditor
      v-else
      ref="editorRef"
      :model-value="draft"
      :ext="ext || 'svg'"
      :file-path="filePath"
      @update:model-value="onEditorInput"
    />
  </div>
</template>

<script setup>
import { computed, defineAsyncComponent, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'

const CodeMirrorEditor = defineAsyncComponent(() => import('../editors/CodeMirrorEditor.vue'))

const props = defineProps({
  text: { type: String, default: '' },
  ext: { type: String, default: 'svg' },
  filePath: { type: String, default: '' },
  editMode: { type: String, default: 'preview-only' },
  editorText: { type: String, default: '' },
  dirty: { type: Boolean, default: false },
})

const emit = defineEmits(['update:editorText', 'update:dirty'])

const { t } = useI18n()

const editorRef = ref(null)
const renderFailed = ref(false)
// dirty 时 editorText 是权威草稿（用户可能已删空，空串必须原样保留）；
// 非 dirty 时草稿等于原文，空 editorText 表示尚未初始化，回退原文。
const draft = ref(props.dirty ? props.editorText : (props.editorText || props.text || ''))

// 异步文件加载完成后同步 draft（否则编辑器显示空白）；dirty 草稿不回填。
watch(() => props.text, (newText) => {
  if (!props.dirty && draft.value === '' && newText) {
    draft.value = newText
  }
}, { immediate: true })

function onEditorInput(newText) {
  draft.value = newText
  emit('update:editorText', newText)
  emit('update:dirty', newText !== (props.text || ''))
}

const isPreview = computed(() => props.editMode === 'preview-only')

// data URI 内联：img 上下文脚本免疫；encodeURIComponent 保证 UTF-8 文本
// （含中文/特殊字符）在 data URI 里百分号编码保真
const svgDataUri = computed(() => {
  const source = props.dirty ? props.editorText : props.text
  const value = String(source || '').trim()
  if (!value) return ''
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(value)}`
})

function focus() {
  editorRef.value?.focus()
}

defineExpose({ focus })
</script>

<style scoped>
.viewer-svg {
  height: 100%;
  min-height: 320px;
}

/* ── 预览舞台：棋盘格透明底 + 居中 contain ── */
.svg-stage {
  height: 100%;
  min-height: 320px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--doc-line, #dbe4f0);
  border-radius: 14px;
  overflow: auto;
  background-color: var(--doc-paper, #fff);
  /* 16px 棋盘格：衬托 SVG 透明区域（半透明灰，适配明暗主题） */
  background-image:
    linear-gradient(45deg, var(--doc-line, #e2e8f0) 25%, transparent 25%),
    linear-gradient(-45deg, var(--doc-line, #e2e8f0) 25%, transparent 25%),
    linear-gradient(45deg, transparent 75%, var(--doc-line, #e2e8f0) 75%),
    linear-gradient(-45deg, transparent 75%, var(--doc-line, #e2e8f0) 75%);
  background-size: 16px 16px;
  background-position: 0 0, 0 8px, 8px -8px, -8px 0;
}

.svg-image {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
  /* 图片自带白色底时也别和棋盘格糊在一起 */
  filter: drop-shadow(0 0 1px rgba(0, 0, 0, 0.12));
  user-select: none;
}

.svg-empty {
  padding: 32px 24px;
  font-size: 13px;
  color: var(--doc-text-dim, #94a3b8);
  background: var(--doc-paper, #fff);
  border-radius: 8px;
}

/* ── 源码态：编辑器撑满（doc-body.is-editor 布局配合） ── */
.viewer-svg--edit-only,
.viewer-svg--split {
  min-height: 480px;
}
</style>
