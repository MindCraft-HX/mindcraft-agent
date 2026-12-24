<template>
  <div
    ref="bubbleRootRef"
    class="user-msg"
    :class="isOrchestrated ? ['is-orchestrated', `orch-kind-${orchestrationKind}`] : []"
  >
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
      class="user-bubble"
      :class="{
        'not-sent': msg.notSent,
        'is-orchestrated': isOrchestrated,
        [`orch-kind-${orchestrationKind}`]: isOrchestrated,
      }"
      :data-media-only="isMediaOnly ? '1' : null"
    >
      <!-- 自动化信封顶栏：方向语义 + Agent 品牌 + 来源会话；普通人类输入完全不渲染。 -->
      <div v-if="isOrchestrated" class="orch-source-bar">
        <div class="orch-kind-label">
          <svg class="orch-kind-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true" :data-orch-icon="orchestrationKind">
            <template v-if="orchestrationKind === 'report'">
              <path d="M8 2.25v5m0 0 2-2m-2 2-2-2" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" />
              <path d="M2.5 8.5v4.25a1.25 1.25 0 0 0 1.25 1.25h8.5a1.25 1.25 0 0 0 1.25-1.25V8.5M2.5 10h3l1 1.5h3l1-1.5h3" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" />
            </template>
            <template v-else-if="orchestrationKind === 'dispatch'">
              <path d="m2.25 7.25 11.5-5-4 11.5-2.25-4.25-5.25-2.25Z" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" />
              <path d="m7.5 9.5 3.5-3.5" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" />
            </template>
            <template v-else>
              <path d="M2.5 4h11M2.5 8h11M2.5 12h11M5 2.5v3M10 6.5v3M6.5 10.5v3" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" />
            </template>
          </svg>
          <span>{{ sourceBadge }}</span>
        </div>
        <div v-if="sourceChips.length" class="orch-source-list">
          <button
            v-for="(chip, index) in sourceChips"
            :key="`${chip.provider}:${chip.chatKey || chip.chatKeyTail || chip.title}:${index}`"
            type="button"
            class="orch-source-chip"
            :class="{ 'is-static': !canJumpToSource(chip) }"
            :disabled="!canJumpToSource(chip)"
            :style="{ '--orch-provider-color': providerColor(chip.provider) }"
            :title="sourceChipTitle(chip)"
            @click.stop="jumpToSource(chip)"
          >
            <span v-if="chip.isCrossProject && sourceFolderName(chip)" class="orch-folder-tag">
              <svg class="orch-folder-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M2.25 4.5v7.75a1.5 1.5 0 0 0 1.5 1.5h8.5a1.5 1.5 0 0 0 1.5-1.5V5.75a1.5 1.5 0 0 0-1.5-1.5H8.25l-1.5-2h-3a1.5 1.5 0 0 0-1.5 1.5Z" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
              <span class="orch-folder-name">{{ sourceFolderName(chip) }}</span>
            </span>
            <span class="orch-provider-dot" aria-hidden="true"></span>
            <span class="orch-provider-name">{{ providerLabel(chip.provider) }}</span>
            <span class="orch-source-separator" aria-hidden="true">·</span>
            <span class="orch-source-title">{{ sourceSessionTitle(chip) }}</span>
          </button>
          <span
            v-if="remainingSourceCount"
            class="orch-source-more"
            :title="remainingSourceTitle"
          >+{{ remainingSourceCount }}</span>
        </div>
      </div>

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
        <OrchestrationReportContent v-else-if="isOrchestrationReport" :msg="msg" :text="bodyText" source="Agent:UserBubble:report" />
        <div v-else-if="isOrchestrationDispatch" class="orch-dispatch-body">
          <div
            ref="dispatchContentRef"
            class="msg-text agent-markdown orch-dispatch-content"
            :class="{ 'is-collapsed': dispatchCollapsible && !dispatchExpanded }"
            v-html="dispatchRenderedContent"
          ></div>
          <button
            v-if="dispatchCollapsible"
            type="button"
            class="orch-dispatch-toggle"
            :aria-expanded="dispatchExpanded"
            @click="msg.orchestrationPromptExpanded = !msg.orchestrationPromptExpanded"
          >{{ dispatchExpanded ? $t('agent.orchCollapsePrompt') : $t('agent.orchExpandPrompt') }}</button>
        </div>
        <div v-else class="msg-text agent-markdown" v-html="renderContent(bodyText, 'Agent:UserBubble:text')"></div>
      </template>
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { renderContent } from '../../render.js'
import OrchestrationReportContent from './OrchestrationReportContent.vue'
import '../../markdown.css'

const props = defineProps({
  msg: { type: Object, required: true },
  // 正常由 MessageList 的 data-path-context-cwd 读取；显式属性便于宿主复用与 SSR。
  currentProjectCwd: { type: String, default: '' },
})

const emit = defineEmits(['openImage'])

const { t } = useI18n()

const PROVIDER_PRESENTATION = Object.freeze({
  claude: { label: 'Claude Code', agentKey: 'claudeCode', color: '#D97757' },
  claudecode: { label: 'Claude Code', agentKey: 'claudeCode', color: '#D97757' },
  codex: { label: 'Codex', agentKey: 'codex', color: '#74AA9C' },
  antigravity: { label: 'Antigravity', agentKey: 'antigravity', color: '#5B7CFA' },
  codebuddy: { label: 'WorkBuddy', agentKey: 'codeBuddy', color: '#2E90FA' },
})

function providerPresentation(provider) {
  return PROVIDER_PRESENTATION[String(provider || '').trim().toLowerCase()] || null
}

function providerLabel(provider) {
  const raw = String(provider || '').trim()
  return providerPresentation(raw)?.label || raw || t('agent.orchCommanderSession')
}

function providerColor(provider) {
  return providerPresentation(provider)?.color || 'var(--cc-text-muted)'
}

const bubbleRootRef = ref(null)
const contextProjectCwd = ref('')
const currentProjectCwd = computed(() => String(props.currentProjectCwd || contextProjectCwd.value || '').trim())

function refreshCurrentProjectCwd() {
  if (props.currentProjectCwd) return
  const container = bubbleRootRef.value?.closest?.('[data-path-context-cwd]')
  contextProjectCwd.value = String(container?.getAttribute?.('data-path-context-cwd') || '').trim()
}

function normalizeProjectCwd(cwd) {
  const raw = String(cwd || '').trim().replace(/\\/g, '/').replace(/\/+$/, '')
  if (!raw) return ''
  return /^[a-zA-Z]:\//.test(raw) || raw.startsWith('//') ? raw.toLowerCase() : raw
}

function sourceFolderName(source) {
  const raw = String(source?.cwd || '').trim().replace(/[\\/]+$/, '')
  const basename = raw.split(/[\\/]+/).filter(Boolean).pop() || ''
  return basename || String(source?.projectName || '').trim()
}

function sourceIsCrossProject(source) {
  if (source?.isCrossProject === true) return true
  const cwd = String(source?.cwd || '').trim()
  const currentCwd = currentProjectCwd.value
  return Boolean(cwd && currentCwd && normalizeProjectCwd(cwd) !== normalizeProjectCwd(currentCwd))
}

function withSourceProjectContext(source) {
  return {
    ...source,
    ...(sourceFolderName(source) ? { projectName: sourceFolderName(source) } : {}),
    isCrossProject: sourceIsCrossProject(source),
  }
}

function sourceSessionTitle(source) {
  const title = String(source?.title || '').trim()
  if (title) return title
  const tail = String(source?.chatKeyTail || source?.chatKey || '').slice(-8)
  return tail ? `#${tail}` : t('agent.orchSessionFallback')
}

function sourceChipTitle(source) {
  const cross = sourceIsCrossProject(source) ? ` · ${t('agent.orchCrossProject', { project: sourceFolderName(source) })}` : ''
  return `${providerLabel(source?.provider)}${cross} · ${sourceSessionTitle(source)}${source?.cwd ? `\n${source.cwd}` : ''}`
}

function canJumpToSource(source) {
  return Boolean(source && (source.chatKey || source.chatKeyTail || source.title))
}

function jumpToSource(source) {
  if (!canJumpToSource(source) || typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return
  const provider = String(source.provider || '').trim()
  const presentation = providerPresentation(provider)
  const detail = {
    ...(presentation?.agentKey ? { agentKey: presentation.agentKey } : {}),
    ...(provider ? { provider } : {}),
    chatKey: String(source.chatKey || ''),
    chatKeyTail: String(source.chatKeyTail || source.chatKey || '').slice(-8),
    title: String(source.title || ''),
    ...(source.cwd ? { cwd: String(source.cwd) } : {}),
    ...(source.projectName ? { projectName: String(source.projectName) } : {}),
  }
  const EventCtor = typeof CustomEvent === 'function'
    ? CustomEvent
    : class FallbackCustomEvent extends Event {
        constructor(type, init = {}) {
          super(type)
          this.detail = init.detail
        }
      }
  window.dispatchEvent(new EventCtor('mindcraft-jump-to-session', { detail }))
}

/** 官方 transcript 冷加载只有正文：从既有汇报头部行恢复结构化来源，不依赖旁车文件。 */
function parseOrchestrationReportTargets(text) {
  const targets = []
  for (const line of String(text || '').replace(/\r\n/g, '\n').split('\n')) {
    const match = line.match(/^\s*\d+\.\s*\[([^\]]+)]\s*(.*?)（尾号\s*([^）]+)）(已完成|执行失败|已被停止)/)
    if (!match) continue
    const sourceParts = match[1].split('·').map(part => part.trim()).filter(Boolean)
    targets.push({
      provider: sourceParts[0] || match[1].trim(),
      ...(sourceParts[1] ? { projectName: sourceParts[1], isCrossProject: true } : {}),
      title: match[2].trim(),
      chatKey: '',
      chatKeyTail: match[3].trim(),
      reason: match[4] === '执行失败' ? 'failed' : (match[4] === '已被停止' ? 'aborted' : 'completed'),
    })
  }
  return targets
}

function normalizeReportTarget(target) {
  const chatKey = String(target?.chatKey || '')
  return {
    provider: String(target?.provider || ''),
    title: String(target?.title || ''),
    chatKey,
    chatKeyTail: String(target?.chatKeyTail || chatKey.slice(-8)),
    ...(target?.reason ? { reason: String(target.reason) } : {}),
    ...(target?.cwd ? { cwd: String(target.cwd) } : {}),
    ...(target?.projectName ? { projectName: String(target.projectName) } : {}),
    ...(target?.isCrossProject ? { isCrossProject: true } : {}),
  }
}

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

const legacyOrchestratedBy = computed(() => String(
  props.msg?.orchestratedBy || props.msg?._orchestrated?.by || '',
).trim())
const textLooksLikeReport = computed(() => bodyText.value.trimStart().startsWith('【编排汇报】'))
const orchestrationKind = computed(() => {
  const by = legacyOrchestratedBy.value
  const metaKind = String(props.msg?.orchestrationMeta?.kind || props.msg?._orchestrated?.kind || '')
  if (props.msg?.orchestrationReport === true
    || props.msg?._orchestrated?.report === true
    || by === 'orchestration-report' || by === 'n-report' || by === 'report'
    || metaKind === 'report' || textLooksLikeReport.value) return 'report'
  if (by === 'console' || metaKind === 'console') return 'console'
  if (by || metaKind === 'dispatch') return 'dispatch'
  return ''
})
const isOrchestrated = computed(() => Boolean(orchestrationKind.value))
const isOrchestrationReport = computed(() => orchestrationKind.value === 'report')
const isOrchestrationDispatch = computed(() => orchestrationKind.value === 'dispatch')
const sourceBadge = computed(() => t({
  report: 'agent.orchReportBadge',
  dispatch: 'agent.orchDispatchBadge',
  console: 'agent.orchConsoleBadge',
}[orchestrationKind.value] || 'agent.orchestratedBy'))

const reportTargets = computed(() => {
  if (!isOrchestrationReport.value) return []
  const fromMeta = Array.isArray(props.msg?.orchestrationMeta?.targets)
    ? props.msg.orchestrationMeta.targets.map(normalizeReportTarget).filter(target => target.provider || target.title || target.chatKeyTail)
    : []
  return fromMeta.length ? fromMeta : parseOrchestrationReportTargets(bodyText.value)
})
const dispatchSender = computed(() => {
  if (!isOrchestrationDispatch.value) return null
  const raw = props.msg?.orchestrationMeta?.sender || props.msg?._orchestrated?.meta?.sender || {}
  const rawBy = legacyOrchestratedBy.value
  const chatKey = String(raw.chatKey || (rawBy !== 'console' ? rawBy : '') || '')
  return {
    provider: String(raw.provider || ''),
    title: String(raw.title || ''),
    chatKey,
    chatKeyTail: String(raw.chatKeyTail || chatKey.slice(-8)),
    ...(raw.cwd ? { cwd: String(raw.cwd) } : {}),
    ...(raw.projectName ? { projectName: String(raw.projectName) } : {}),
    ...(raw.isCrossProject ? { isCrossProject: true } : {}),
  }
})
const allSourceChips = computed(() => {
  if (isOrchestrationReport.value) return reportTargets.value.map(withSourceProjectContext)
  if (dispatchSender.value && (dispatchSender.value.provider || dispatchSender.value.title || dispatchSender.value.chatKeyTail)) {
    return [withSourceProjectContext(dispatchSender.value)]
  }
  return []
})
const sourceChips = computed(() => allSourceChips.value.slice(0, 2))
const remainingSourceCount = computed(() => Math.max(0, allSourceChips.value.length - sourceChips.value.length))
const remainingSourceTitle = computed(() => allSourceChips.value.slice(2).map(sourceChipTitle).join('\n'))

// 长派发指令只切换 CSS 限高：HTML 始终由同一个 computed 生成，展开/收起不二次解析 Markdown。
const dispatchContentRef = ref(null)
const dispatchCollapsible = ref(false)
const dispatchExpanded = computed(() => props.msg?.orchestrationPromptExpanded === true)
const dispatchRenderedContent = computed(() => renderContent(bodyText.value, 'Agent:UserBubble:dispatch'))
let dispatchResizeObserver = null

function measureDispatchHeight() {
  const el = dispatchContentRef.value
  dispatchCollapsible.value = Boolean(isOrchestrationDispatch.value && el && Number(el.scrollHeight || 0) > 222)
}

async function refreshDispatchMeasurement() {
  await nextTick()
  if (dispatchResizeObserver) {
    dispatchResizeObserver.disconnect()
    dispatchResizeObserver = null
  }
  const el = dispatchContentRef.value
  if (el && typeof ResizeObserver === 'function') {
    dispatchResizeObserver = new ResizeObserver(measureDispatchHeight)
    dispatchResizeObserver.observe(el)
  }
  measureDispatchHeight()
}

watch([bodyText, isOrchestrationDispatch], refreshDispatchMeasurement)
onMounted(() => {
  refreshCurrentProjectCwd()
  void refreshDispatchMeasurement()
})
onBeforeUnmount(() => {
  if (dispatchResizeObserver) dispatchResizeObserver.disconnect()
  dispatchResizeObserver = null
})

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

/* 自动化信封卡片：只作用于程序化编排消息；普通用户气泡保持原有实心主题样式。 */
.user-msg.is-orchestrated {
  max-width: min(88%, 760px);
}
.user-bubble.is-orchestrated {
  width: 100%;
  padding: 0;
  gap: 0;
  overflow: hidden;
  color: var(--cc-text-primary);
  background: color-mix(in srgb, var(--cc-primary) 7%, var(--cc-bg-secondary));
  border: 1px solid color-mix(in srgb, var(--cc-primary) 22%, var(--cc-border));
  border-left: 3px solid var(--cc-primary);
  border-radius: 12px 12px 5px 12px;
  box-shadow: 0 2px 10px color-mix(in srgb, var(--cc-primary) 5%, transparent);
}
.user-bubble.is-orchestrated.orch-kind-report {
  background: color-mix(in srgb, #3b9c9c 6%, var(--cc-bg-secondary));
  border-color: color-mix(in srgb, #3b9c9c 22%, var(--cc-border));
  border-left-color: #3b9c9c;
}
.user-bubble.is-orchestrated.orch-kind-console {
  border-left-color: color-mix(in srgb, var(--cc-text-secondary) 70%, var(--cc-primary));
}
.user-bubble.is-orchestrated > :not(.orch-source-bar) {
  margin-left: 13px;
  margin-right: 12px;
}
.user-bubble.is-orchestrated > :not(.orch-source-bar):last-child {
  margin-bottom: 11px;
}
.user-bubble.is-orchestrated > .user-image-gallery,
.user-bubble.is-orchestrated > .user-file-list,
.user-bubble.is-orchestrated > .orchestration-report-body,
.user-bubble.is-orchestrated > .orch-dispatch-body,
.user-bubble.is-orchestrated > .msg-text {
  margin-top: 10px;
}
.orch-source-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 10px;
  min-width: 0;
  padding: 7px 11px 7px 10px;
  border-bottom: 1px solid color-mix(in srgb, var(--cc-border) 76%, transparent);
  background: color-mix(in srgb, var(--cc-bg-primary) 42%, transparent);
  user-select: none;
}
.orch-kind-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: none;
  color: var(--cc-primary);
  font-size: 11px;
  font-weight: 650;
  letter-spacing: 0.02em;
  line-height: 1.4;
}
.orch-kind-report .orch-kind-label {
  color: #318b8b;
}
.orch-kind-icon {
  width: 14px;
  height: 14px;
  flex: none;
}
.orch-source-list {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 5px;
  min-width: 0;
}
.orch-source-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  max-width: min(100%, 390px);
  box-sizing: border-box;
  padding: 2px 7px;
  border: 1px solid color-mix(in srgb, var(--orch-provider-color) 26%, var(--cc-border));
  border-radius: 999px;
  background: color-mix(in srgb, var(--orch-provider-color) 7%, var(--cc-bg-primary));
  color: var(--cc-text-secondary);
  font: inherit;
  font-size: 10.5px;
  line-height: 1.45;
  cursor: pointer;
  transition: border-color 0.15s ease, background 0.15s ease, color 0.15s ease;
}
.orch-source-chip:hover:not(:disabled),
.orch-source-chip:focus-visible:not(:disabled) {
  color: var(--cc-text-primary);
  border-color: color-mix(in srgb, var(--orch-provider-color) 56%, var(--cc-border));
  background: color-mix(in srgb, var(--orch-provider-color) 12%, var(--cc-bg-primary));
}
.orch-source-chip:focus-visible {
  outline: 2px solid var(--orch-provider-color);
  outline-offset: 1px;
}
.orch-source-chip.is-static {
  cursor: default;
  opacity: 1;
}
.orch-provider-dot {
  width: 6px;
  height: 6px;
  flex: none;
  border-radius: 50%;
  background: var(--orch-provider-color);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--orch-provider-color) 12%, transparent);
}
.orch-folder-tag {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex: none;
  min-width: 0;
  max-width: 180px;
  box-sizing: border-box;
  margin-left: -4px;
  padding: 1px 5px;
  border: 1px solid color-mix(in srgb, var(--cc-primary) 17%, var(--cc-border));
  border-radius: 999px;
  background: color-mix(in srgb, var(--cc-primary) 9%, var(--cc-bg-primary));
  color: var(--cc-primary);
  font-weight: 600;
}
.orch-folder-icon {
  width: 11px;
  height: 11px;
  flex: none;
}
.orch-folder-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.orch-provider-name {
  flex: none;
  color: color-mix(in srgb, var(--orch-provider-color) 82%, var(--cc-text-primary));
  font-weight: 600;
}
.orch-source-separator {
  flex: none;
  color: var(--cc-text-muted);
}
.orch-source-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.orch-source-more {
  flex: none;
  padding: 2px 6px;
  border-radius: 999px;
  background: var(--cc-bg-secondary);
  color: var(--cc-text-muted);
  font-size: 10.5px;
}
.orch-dispatch-body {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  min-width: 0;
  max-width: 100%;
}
.orch-dispatch-content {
  width: 100%;
}
.orch-dispatch-content.is-collapsed {
  max-height: 220px;
  overflow: hidden;
  -webkit-mask-image: linear-gradient(to bottom, #000 76%, transparent 100%);
  mask-image: linear-gradient(to bottom, #000 76%, transparent 100%);
}
.orch-dispatch-toggle {
  border: 0;
  border-top: 1px solid color-mix(in srgb, currentColor 25%, transparent);
  background: transparent;
  color: var(--cc-text-secondary);
  padding: 4px 0 0;
  font: inherit;
  font-size: 12px;
  line-height: 1.5;
  text-decoration: underline;
  text-underline-offset: 2px;
  cursor: pointer;
}
.orch-dispatch-toggle:hover,
.orch-dispatch-toggle:focus-visible {
  color: var(--cc-primary);
}
.orch-dispatch-toggle:focus-visible {
  outline: 2px solid var(--cc-primary);
  outline-offset: 2px;
}
/* 信封表面使用标准前景色，覆盖普通人类气泡的高反差正文变量。 */
.user-bubble.is-orchestrated :deep(.md-h1),
.user-bubble.is-orchestrated :deep(.md-h2),
.user-bubble.is-orchestrated :deep(.md-h3),
.user-bubble.is-orchestrated :deep(.md-h4),
.user-bubble.is-orchestrated :deep(.md-strong-line) {
  color: var(--cc-text-heading, var(--cc-text-primary));
}
.user-bubble.is-orchestrated :deep(.md-link) {
  color: var(--cc-link, var(--cc-primary));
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
  white-space: normal;
  word-break: break-word;
}
.msg-text:deep(.agent-markdown),
.msg-text.agent-markdown {
  color: inherit;
  min-width: 0;
  max-width: 100%;
  white-space: normal;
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
  color: var(--cc-user-link, var(--cc-link, var(--cc-primary)));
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
  border-left-color: color-mix(in srgb, var(--cc-user-text) 35%, transparent);
  color: color-mix(in srgb, var(--cc-user-text) 86%, transparent);
  background: color-mix(in srgb, var(--cc-user-text) 8%, transparent);
}
.user-bubble :deep(.md-hr) {
  border-color: color-mix(in srgb, var(--cc-user-text) 28%, transparent);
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
