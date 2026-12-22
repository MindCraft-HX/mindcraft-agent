<template>
  <div class="user-msg">
    <!-- 会话编排：来自指挥会话/控制台的程序化指令标识 -->
    <div v-if="msg.orchestratedBy" class="orchestrated-tag">
      <span class="orchestrated-dot"></span>{{ orchestratedLabel }}
    </div>

    <!-- 发送被拦截的消息：气泡保留，但标明“未发送” -->
    <div v-if="msg.notSent" class="not-sent-tag">{{ $t('agent.messageNotSent') }}</div>

    <!-- 仅剥离 IDE 注入的上下文标签块（<ide_*>），不再剥离用户正文代码块 -->
    <div v-if="ideBlocks.length" class="user-extras">
      <div v-for="(ide, i) in ideBlocks" :key="'ide-' + i" class="extra-card ide-card">
        <div class="ide-title">IDE</div>
        <pre class="ide-pre">{{ ide }}</pre>
      </div>
    </div>

    <div
      v-if="hasBubbleContent"
      class="user-bubble" :class="{ 'not-sent': msg.notSent }"
      :data-media-only="isMediaOnly ? '1' : null"
    >
      <!-- 气泡内部顶层：紧凑自适应图片画廊（1 张保比例限高，2 张并排，3 张三宫格，4 张 2×2，5+ 紧凑网格） -->
      <div v-if="imageSources.length" class="user-image-gallery" :class="galleryClass">
        <button
          v-for="(src, i) in imageSources"
          :key="'img-' + i"
          type="button"
          class="user-gallery-item"
          :title="$t('agent.clickViewLarge')"
          :aria-label="$t('agent.clickViewLarge')"
          @click="onOpenImage(i)"
        >
          <img :src="src" class="msg-img" loading="lazy" alt="" />
        </button>
      </div>

      <!-- 气泡内部非图片文件胶囊 -->
      <div v-if="fileBlocks.length" class="user-file-list">
        <div v-for="(f, i) in fileBlocks" :key="'file-' + i" class="file-pill" :title="getFileName(f)">
          <span class="file-icon" aria-hidden="true">📄</span>
          <span class="file-name">{{ getFileName(f) }}</span>
        </div>
      </div>

      <!-- 正文与代码块按原文位置流式一体渲染 -->
      <template v-if="hasTextContent">
        <OrchestrationReportContent v-if="msg.orchestrationReport" :msg="msg" :text="bodyText" source="Agent:UserBubble:report" />
        <div v-else class="msg-text" v-html="renderContent(bodyText, 'Agent:UserBubble:text')"></div>
      </template>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { renderContent } from '../../render.js'
import OrchestrationReportContent from './OrchestrationReportContent.vue'
import '../../markdown.css'

const props = defineProps({
  msg: { type: Object, required: true },
})

const emit = defineEmits(['openImage'])

const { t } = useI18n()
// 会话编排来源标识：'console' = 指挥控制台面板分派；其他 = 指挥会话 chatKey 尾号
const orchestratedLabel = computed(() => props.msg.orchestratedBy === 'console'
  ? t('agent.orchestratorConsoleTag')
  : `${t('agent.orchestratedBy')} · ${props.msg.orchestratedBy}`)

function extractIdeBlocks(raw = '') {
  const s = String(raw || '').replace(/\r\n/g, '\n')
  const ideBlocks = []
  const body = s.replace(/<ide_[^>]*>[\s\S]*?<\/ide_[^>]*>/g, (m) => {
    ideBlocks.push(m)
    return '\n'
  })
  return { body, ideBlocks }
}

const contentBlocks = computed(() => {
  const m = props.msg || {}
  if (Array.isArray(m.content)) return m.content
  if (typeof m.text === 'string' && m.text.trim()) return [{ type: 'text', text: m.text }]
  return []
})

const imageBlocks = computed(() => contentBlocks.value.filter(b =>
  (b?.type === 'image' && b.source) || (b?.type === 'input_image' && b.image_url)
))

const imageSources = computed(() => {
  const fromBlocks = imageBlocks.value.map(getImageSrc).filter(Boolean)
  if (fromBlocks.length) return fromBlocks
  const fallback = Array.isArray(props.msg?.images) ? props.msg.images : []
  return fallback.map((img) => {
    if (!img) return ''
    if (typeof img === 'string') return img
    if (img.dataUrl) return img.dataUrl
    if (img.url) return img.url
    if (img.base64) return `data:${img.mediaType || 'image/png'};base64,${img.base64}`
    return ''
  }).filter(Boolean)
})

const galleryClass = computed(() => {
  const n = imageSources.value.length
  if (n <= 1) return 'is-single'
  if (n === 2) return 'is-double'
  if (n === 3) return 'is-triple'
  if (n === 4) return 'is-quad'
  return 'is-grid'
})

const fileBlocks = computed(() => {
  const fromContent = contentBlocks.value.filter(b =>
    (b?.type === 'file' && b.source) || (b?.type === 'input_file' && (b.file_url || b.filename || b.source))
  )
  if (fromContent.length) return fromContent
  const fallback = Array.isArray(props.msg?.files) ? props.msg.files : []
  return fallback.filter(f => f && (f.name || f.filename || f.path))
})

const rawText = computed(() => {
  const blocks = contentBlocks.value
  const textParts = blocks
    .filter(b => (b?.type === 'text' || b?.type === 'input_text' || b?.type === 'output_text') && typeof b.text === 'string')
    .map(b => b.text)
    .join('')
    // 过滤 Codex 的 <image> 包裹标签
    .replace(/<image\s[^>]*>/g, '')
    .replace(/<\/image>/g, '')
  if (textParts) return textParts
  if (typeof props.msg?.text === 'string' && props.msg.text.trim()) return props.msg.text
  return ''
})

const parsed = computed(() => extractIdeBlocks(rawText.value || ''))
const ideBlocks = computed(() => parsed.value.ideBlocks)
const bodyText = computed(() => parsed.value.body)
const hasTextContent = computed(() => Boolean(bodyText.value && bodyText.value.trim()))
const hasBubbleContent = computed(() => Boolean(hasTextContent.value || imageSources.value.length || fileBlocks.value.length))
const isMediaOnly = computed(() => Boolean(imageSources.value.length && !hasTextContent.value && !fileBlocks.value.length))

function getImageSrc(block) {
  if (!block) return ''
  // Codex 格式：image_url 是完整的 data URL 或字符串/对象
  if (block.image_url) {
    return typeof block.image_url === 'string' ? block.image_url : (block.image_url.url || '')
  }
  // Claude/Anthropic/通用格式：source 对象
  if (block.source) {
    if (block.source.type === 'base64') {
      const mediaType = block.source.media_type || 'image/png'
      return `data:${mediaType};base64,${block.source.data}`
    }
    return block.source.uri || block.source.url || ''
  }
  return ''
}

function getFileName(block) {
  if (!block) return t('agent.file')
  return block.source?.filename || block.filename || block.name || t('agent.file')
}

function onOpenImage(index) {
  const list = imageSources.value
  const src = list[index]
  if (!src) return
  emit('openImage', { src, images: list, index })
}
</script>

<style scoped>
.user-msg {
  margin-left: auto;
  max-width: 78%;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;
}

/* 指挥指令标识（会话编排程序化下发的 user 消息） */
.orchestrated-tag {
  align-self: flex-end;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: var(--cc-text-secondary);
  background: var(--cc-bg-secondary);
  border: 1px solid var(--cc-border);
  border-radius: 10px;
  padding: 2px 8px;
  user-select: none;
}
.orchestrated-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--cc-accent, #e8a23d);
  flex: none;
}

/* “未发送”标记：发送被拦截时这条消息从没到过 CLI */
.not-sent-tag {
  align-self: flex-end;
  font-size: 11px;
  color: var(--cc-error-text);
  background: var(--cc-error-bg);
  border: 1px dashed var(--cc-error-border);
  border-radius: 10px;
  padding: 2px 8px;
  user-select: none;
}

.user-bubble.not-sent {
  opacity: 0.78;
}

.user-bubble {
  max-width: 100%;
  min-width: 0;
  box-sizing: border-box;
  background: var(--cc-user-bg);
  color: var(--cc-user-text);
  padding: 8px 12px;
  border-radius: 12px 12px 3px 12px;
  line-height: 1.55;
  word-break: break-word;
  font-size: var(--mc-chat-font-size, 13px);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.user-bubble[data-media-only="1"] {
  padding: 6px;
}

/* ── 气泡内部顶层紧凑自适应图片画廊 ── */
.user-image-gallery {
  display: grid;
  gap: 6px;
  max-width: 100%;
  align-self: flex-start;
}
.user-image-gallery.is-single {
  display: inline-flex;
}
.user-image-gallery.is-double {
  grid-template-columns: repeat(2, minmax(0, 124px));
}
.user-image-gallery.is-triple {
  grid-template-columns: repeat(3, minmax(0, 90px));
}
.user-image-gallery.is-quad {
  grid-template-columns: repeat(2, minmax(0, 106px));
}
.user-image-gallery.is-grid {
  grid-template-columns: repeat(3, minmax(0, 86px));
}

.user-gallery-item {
  position: relative;
  display: block;
  padding: 0;
  margin: 0;
  border: 1px solid rgba(255, 255, 255, 0.22);
  border-radius: 8px;
  overflow: hidden;
  background: rgba(0, 0, 0, 0.16);
  cursor: zoom-in;
  line-height: 0;
  transition: transform 0.15s ease, border-color 0.15s ease, box-shadow 0.15s ease;
}
.user-gallery-item:hover {
  border-color: rgba(255, 255, 255, 0.48);
  box-shadow: 0 3px 10px rgba(0, 0, 0, 0.2);
}
.user-gallery-item:focus-visible {
  outline: 2px solid #fff;
  outline-offset: 2px;
}

.msg-img {
  display: block;
  transition: transform 0.18s ease;
}
.user-gallery-item:hover .msg-img {
  transform: scale(1.02);
}

/* 单图保持自然比例，同时限高防长竖屏截图撑爆一屏 */
.user-image-gallery.is-single .msg-img {
  min-width: 88px;
  min-height: 56px;
  max-width: min(260px, 100%);
  max-height: 220px;
  width: auto;
  height: auto;
  object-fit: cover;
  object-position: center top;
}
.user-image-gallery.is-double .msg-img {
  width: 124px;
  max-width: 100%;
  height: 96px;
  object-fit: cover;
}
.user-image-gallery.is-triple .msg-img {
  width: 90px;
  max-width: 100%;
  height: 90px;
  object-fit: cover;
}
.user-image-gallery.is-quad .msg-img {
  width: 106px;
  max-width: 100%;
  height: 88px;
  object-fit: cover;
}
.user-image-gallery.is-grid .msg-img {
  width: 86px;
  max-width: 100%;
  height: 86px;
  object-fit: cover;
}

/* ── 气泡内文件胶囊 ── */
.user-file-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.file-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 220px;
  padding: 3px 9px;
  border-radius: 6px;
  background: var(--cc-user-code-bg);
  border: 1px solid var(--cc-user-code-border);
  font-size: 12px;
  color: var(--cc-user-code-text);
}
.file-icon {
  font-size: 12px;
  flex-shrink: 0;
}
.file-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ── IDE 上下文附加卡 ── */
.user-extras {
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;
}
.extra-card {
  max-width: 100%;
  border-radius: 8px;
  border: 1px solid var(--cc-border);
  background: var(--cc-bg-secondary);
  padding: 8px 10px;
  box-sizing: border-box;
}
.ide-card {
  padding: 8px 10px;
}
.ide-title {
  font-size: 10px;
  color: var(--cc-text-muted);
  font-family: 'Cascadia Code', Consolas, monospace;
  margin-bottom: 6px;
}
.ide-pre {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
  font-size: 11px;
  line-height: 1.5;
  color: var(--cc-text-secondary);
  font-family: 'Cascadia Code', Consolas, monospace;
  background: var(--cc-bg-secondary);
  border-radius: 6px;
  padding: 8px 10px;
  max-height: 320px;
  overflow: auto;
}

/* ── 正文与原位代码块（四套主题实心高对比面板 + >20 行折叠） ── */
.msg-text {
  min-width: 0;
  max-width: 100%;
  white-space: pre-wrap;
  word-break: break-word;
}
.msg-text:deep(.agent-markdown),
.msg-text.agent-markdown {
  color: inherit;
  min-width: 0;
  max-width: 100%;
}
.user-bubble :deep(.agent-markdown > :first-child) {
  margin-top: 0;
}
.user-bubble :deep(.agent-markdown > :last-child) {
  margin-bottom: 0;
}

.user-bubble :deep(.code-block) {
  width: 100%;
  max-width: 100%;
  margin: 8px 0;
  background: var(--cc-user-code-panel-bg, var(--cc-assistant-code-bg)) !important;
  border: 1px solid var(--cc-user-code-panel-border, var(--cc-border));
  border-radius: 8px;
  box-sizing: border-box;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.1);
}
.user-bubble :deep(.code-block .code-header) {
  padding: 5px 10px;
  color: var(--cc-text-muted);
  background: var(--cc-user-code-panel-header-bg, var(--cc-bg-secondary));
  border-bottom: 1px solid var(--cc-user-code-panel-border, var(--cc-border));
  white-space: normal;
}
.user-bubble :deep(.code-block .hljs) {
  background: transparent !important;
  padding: 0;
  color: var(--cc-hljs-text);
}
.user-bubble :deep(.code-block pre),
.user-bubble :deep(.code-block code) {
  color: var(--cc-hljs-text);
}

/* 用户气泡内超长代码块（>20 行）默认折叠 + 展开/收起交互 */
.user-bubble :deep(.code-block.is-long:not(.is-expanded) pre) {
  max-height: 280px;
  overflow-y: hidden;
  -webkit-mask-image: linear-gradient(to bottom, #000 76%, rgba(0, 0, 0, 0.12) 100%);
  mask-image: linear-gradient(to bottom, #000 76%, rgba(0, 0, 0, 0.12) 100%);
}
.user-bubble :deep(.code-block.is-long.is-expanded pre) {
  max-height: none;
  -webkit-mask-image: none;
  mask-image: none;
}
.user-bubble :deep(.code-block.is-long .code-collapse-btn) {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  padding: 6px 10px;
  border: 0;
  border-top: 1px solid var(--cc-user-code-panel-border, var(--cc-border));
  background: var(--cc-user-code-panel-header-bg, var(--cc-bg-secondary));
  color: var(--cc-text-secondary);
  font-size: 11.5px;
  line-height: 1.4;
  font-family: inherit;
  white-space: normal;
  cursor: pointer;
  user-select: none;
  transition: background 0.14s ease, color 0.14s ease;
}
.user-bubble :deep(.code-block.is-long .code-collapse-btn:hover),
.user-bubble :deep(.code-block.is-long .code-collapse-btn:focus-visible) {
  color: var(--cc-primary);
  background: color-mix(in srgb, var(--cc-user-code-panel-header-bg, var(--cc-bg-secondary)) 86%, var(--cc-primary) 14%);
}
.user-bubble :deep(.code-block.is-long .code-collapse-btn:focus-visible) {
  outline: 2px solid var(--cc-primary);
  outline-offset: -2px;
}

/* 实心代码面板内部使用各主题标准高对比 hljs 语法高亮色，不与彩色气泡底色混叠 */
.user-bubble :deep(.code-block .hljs-keyword)     { color: var(--cc-hljs-keyword) !important; }
.user-bubble :deep(.code-block .hljs-built_in)    { color: var(--cc-hljs-built-in) !important; }
.user-bubble :deep(.code-block .hljs-string)      { color: var(--cc-hljs-string) !important; }
.user-bubble :deep(.code-block .hljs-number)      { color: var(--cc-hljs-number) !important; }
.user-bubble :deep(.code-block .hljs-comment)     { color: var(--cc-hljs-comment) !important; font-style: italic; }
.user-bubble :deep(.code-block .hljs-function)    { color: var(--cc-hljs-function) !important; }
.user-bubble :deep(.code-block .hljs-title)       { color: var(--cc-hljs-function) !important; }
.user-bubble :deep(.code-block .hljs-params)      { color: var(--cc-hljs-params) !important; }
.user-bubble :deep(.code-block .hljs-variable)    { color: var(--cc-hljs-params) !important; }
.user-bubble :deep(.code-block .hljs-attr)        { color: var(--cc-hljs-params) !important; }
.user-bubble :deep(.code-block .hljs-name)        { color: var(--cc-hljs-type) !important; }
.user-bubble :deep(.code-block .hljs-tag)         { color: var(--cc-hljs-tag) !important; }
.user-bubble :deep(.code-block .hljs-type)        { color: var(--cc-hljs-type) !important; }
.user-bubble :deep(.code-block .hljs-literal)     { color: var(--cc-hljs-tag) !important; }
.user-bubble :deep(.code-block .hljs-operator)    { color: var(--cc-hljs-operator) !important; }
.user-bubble :deep(.code-block .hljs-punctuation) { color: var(--cc-hljs-operator) !important; }
.user-bubble :deep(.code-block a.md-file-link) {
  color: var(--cc-link, var(--cc-primary));
  border-bottom-color: currentColor;
}

/* 行内代码与表格仍保持与彩色气泡融合的配色 */
.user-bubble :deep(.inline-code) {
  background: var(--cc-user-code-bg);
  border-radius: 3px;
  padding: 1px 5px;
  font-size: var(--mc-code-font-size, 12px);
  color: var(--cc-user-code-text);
  font-family: var(--mc-code-font-family, 'Cascadia Code', Consolas, monospace);
}
.user-bubble :deep(.md-h1),
.user-bubble :deep(.md-h2),
.user-bubble :deep(.md-h3),
.user-bubble :deep(.md-h4),
.user-bubble :deep(.md-strong-line) {
  color: var(--cc-user-heading);
}
.user-bubble :deep(.md-link) {
  color: var(--cc-user-link, #fff3b0);
}
.user-bubble :deep(a.inline-code.md-file-link) {
  color: var(--cc-user-code-text);
  border-bottom-color: currentColor;
}
.user-bubble :deep(.md-blockquote) {
  border-left-color: rgba(255, 255, 255, 0.35);
  color: rgba(255, 255, 255, 0.86);
  background: rgba(255, 255, 255, 0.08);
}
.user-bubble :deep(.md-table-scroll) {
  max-width: 100%;
  overflow-x: auto;
}
.user-bubble :deep(.md-table-wrap) {
  display: inline-block;
  margin: 8px 0;
  border: 1px solid var(--cc-user-code-border);
  border-radius: 6px;
  background: var(--cc-user-code-bg);
}
.user-bubble :deep(.md-table) {
  border-collapse: collapse;
  font-size: 11px;
}
.user-bubble :deep(.md-table th),
.user-bubble :deep(.md-table td) {
  border-right: 1px solid var(--cc-user-code-border);
  border-bottom: 1px solid var(--cc-user-code-border);
  text-align: left;
}
.user-bubble :deep(.md-table th) {
  color: var(--cc-user-heading);
  background: var(--cc-user-code-bg);
  font-weight: 700;
  position: sticky;
  top: 0;
}
.user-bubble :deep(.md-table td) {
  color: var(--cc-user-code-text);
}
.user-bubble :deep(.md-table th:last-child),
.user-bubble :deep(.md-table td:last-child) {
  border-right: none;
}
</style>
