<template>
  <div
    ref="listRef"
    :data-path-context-cwd="tab.cwd || projectCwd || ''"
    :data-path-context-workspace-root="tab.cwd || projectCwd || ''"
    data-path-context-source="agent-message"
  >
    <div class="history-top-sentinel" :ref="setHistoryTopSentinelRef"></div>

    <!-- 滚动顶部加载更多：加载动画 -->
    <div v-if="tab.loadingMore" class="load-more-indicator">
      <div class="loading-spinner">
        <span></span><span></span><span></span>
      </div>
    </div>

    <div v-if="tab.messages.length === 0" class="cc-empty">
      <div class="empty-icon" :class="emptyIconClass"></div>
      <div class="empty-title">{{ emptyTitle }}</div>
      <div class="empty-sub">{{ $t('agent.startChatHint') }}</div>
    </div>

    <div
      v-for="block in displayBlocks"
      :key="block.key"
      v-memo="block.kind === 'workbench' ? [block.memoKey, appPrefs.toolWorkbenchSortOrder] : [(block.msg.role === 'tool' && !block.msg.expanded && block.msg.toolName === 'thinking' ? (block.msg.text || '').slice(0, 96) : block.msg.text), block.msg.status, block.msg.toolError, block.msg.expanded, block.msg._turnTokens, block.msg.notSent, block.msg.requestId, block.msg.permDesc, block.msg._loadingOlder, block.msg._loadOlderAction]"
      class="msg-row"
      :class="[block.kind === 'workbench' ? 'tool' : block.msg.role, { 'msg-row--workbench': block.kind === 'workbench' }]"
      :data-msg-id="block.firstMsgId"
      :data-msg-ids="block.kind === 'workbench' ? block.messageIds.join(' ') : undefined"
    >
      <ToolWorkbenchCard
        v-if="block.kind === 'workbench'"
        :ref="instance => setWorkbenchCardRef(block.id, instance)"
        :block="block"
        :message-item-component="messageItemComponent"
        :toolIcon="toolIcon"
        :toolLabel="toolLabel"
        :isWriteTool="isWriteTool"
        :isEditTool="isEditTool"
        :isBashTool="isBashTool"
        :isReadTool="isReadTool"
        :avatar-class="assistantAvatarClass"
        @openImage="(src) => emit('openImage', src)"
        @respondPermission="(message, allow) => emit('respondPermission', message, allow)"
      />
      <component v-else :is="messageItemComponent"
        :msg="block.msg"
        :toolIcon="toolIcon"
        :toolLabel="toolLabel"
        :isWriteTool="isWriteTool"
        :isEditTool="isEditTool"
        :isBashTool="isBashTool"
        :isReadTool="isReadTool"
        :avatar-class="assistantAvatarClass"
        @openImage="(src) => emit('openImage', src)"
        @respondPermission="(message, allow) => emit('respondPermission', message, allow)"
      />
    </div>

    <div v-if="tab.thinking" class="msg-assistant thinking-row">
      <div class="assistant-avatar" :class="thinkingAvatarClass"></div>
      <div class="thinking-wrap">
        <div class="thinking-dots"><span></span><span></span><span></span></div>
        <span class="thinking-label" :class="{ 'first-awaiting': firstAwaitingAssistant }">{{ firstAwaitingAssistant ? $t('agent.firstRequest') : $t('agent.responding') }}</span>
      </div>
    </div>

    <!-- 划词复制 / 单独问浮条 -->
    <SelectionCopyBtn
      :show="showBtn"
      :style="btnStyle"
      :copied="copied"
      :allow-side-ask="true"
      @copy="copySelection"
      @side-ask="onSideAskSelection"
    />
  </div>
</template>

<script setup>
import { computed, ref } from 'vue'
import MessageItem from './MessageItem.vue'
import ToolWorkbenchCard from './ToolWorkbenchCard.vue'
import SelectionCopyBtn from '../SelectionCopyBtn.vue'
import { useSelectionCopy } from '../../composables/useSelectionCopy.js'
import { useAppPreferencesStore } from '../../../../stores/useAppPreferencesStore.js'
import { buildWorkbenchDisplayBlocks } from '../../utils/toolWorkbenchModel.mjs'

const props = defineProps({
  tab: { type: Object, required: true },
  projectCwd: { type: String, default: '' },
  currentPlanOverview: { type: Object, default: null },
  firstAwaitingAssistant: { type: Boolean, default: false },
  setHistoryTopSentinelRef: { type: Function, required: true },
  toolIcon: { type: Function, required: true },
  toolLabel: { type: Function, required: true },
  isWriteTool: { type: Function, required: true },
  isEditTool: { type: Function, required: true },
  isBashTool: { type: Function, required: true },
  isReadTool: { type: Function, required: true },
  messageItemComponent: { type: [Object, Function], default: MessageItem },
  // 品牌外观（可选；默认值 = codeX 原样，不传时渲染结果不变）：空态图标 / 空态标题、
  // 思考行头像。codeBuddy 面板复用本组件时传入自己的，不再显示 Codex / ChatGPT 字样
  emptyIconClass: { type: String, default: 'mindcraft-flow-win-iconfont icon-mindcraft-codex1' },
  emptyTitle: { type: String, default: 'Codex' },
  thinkingAvatarClass: { type: String, default: 'gpt-avatar icon iconfont icon-ChatGPT' },
  // 助手消息头像的图标类（由外壳传 profile.iconClass；不传时由 AssistantMessageBubble 用通用回退）
  assistantAvatarClass: { type: String, default: '' },
})

const emit = defineEmits(['openImage', 'jumpToMessage', 'dismissPlanOverview', 'respondPermission', 'sideAsk'])
const appPrefs = useAppPreferencesStore()
const displayBlocks = computed(() => buildWorkbenchDisplayBlocks(props.tab.messages, {
  toolDisplayMode: appPrefs.toolDisplayMode,
  thinking: props.tab.thinking,
  awaitingDone: props.tab._awaitingDone,
}))

const listRef = ref(null)
const workbenchCardRefs = new Map()

function setWorkbenchCardRef(blockId, instance) {
  if (instance) workbenchCardRefs.set(blockId, instance)
  else workbenchCardRefs.delete(blockId)
}

function revealMessage(messageId) {
  const normalizedId = String(messageId ?? '')
  const block = displayBlocks.value.find(candidate => (
    candidate.kind === 'workbench' && candidate.messageIds.includes(normalizedId)
  ))
  if (!block) return false
  return Boolean(workbenchCardRefs.get(block.id)?.revealStep?.(normalizedId))
}

defineExpose({ revealMessage })

const { showBtn, btnStyle, copied, copySelection, dismiss, getSelectedText } = useSelectionCopy(listRef)

function onSideAskSelection() {
  const selected = getSelectedText()
  dismiss()
  if (selected) emit('sideAsk', selected)
}
</script>

<style scoped>
.history-top-sentinel {
  height: 1px;
  margin-top: -1px;
}

.cc-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  height: 100%;
  gap: 12px;
  animation: empty-fade-in 0.15s ease-out;
}
.empty-icon { font-size: 30px; color: var(--cc-primary); opacity: 0.45; }

@keyframes empty-fade-in { from { opacity: 0; } to { opacity: 1; } }
.empty-title { font-size: 14px; font-weight: 600; color: var(--cc-ph-title); }
.empty-sub { font-size: 12px; color: var(--cc-text-dim); }

.msg-row {
  padding: 3px 14px; scroll-margin-top: 31px;
}
.msg-row:hover { background: color-mix(in srgb, var(--cc-bg-hover) 35%, transparent); }

.thinking-row {
  display: flex;
  gap: 9px;
  align-items: flex-start;
  padding: 4px 14px;
}
.thinking-row .assistant-avatar {
  width: 22px;
  height: 22px;
  border-radius: 5px;
  flex-shrink: 0;
  margin-top: 2px;
  background: var(--cc-bg-tertiary);
  border: 1px solid var(--cc-border-strong);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 10px;
  color: var(--cc-primary);
}

.thinking-dots { display: flex; align-items: center; gap: 4px; padding: 0; }
.thinking-dots span {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--cc-primary);
  animation: tdot 1.5s infinite cubic-bezier(0.45, 0, 0.45, 1);
}
.thinking-dots span:nth-child(2) { animation-delay: 0.5s; }
.thinking-dots span:nth-child(3) { animation-delay: 1.0s; }
@keyframes tdot { 0%,100%{transform:scale(0.5);opacity:0.3} 50%{transform:scale(1);opacity:1} }
.thinking-wrap { min-height: 22px; display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.thinking-label { font-size: 13px; line-height: 1.65; color: var(--cc-text-muted); }

/* Pure GPU-composited opacity pulse for first-awaiting thinking label */
.thinking-label.first-awaiting {
  color: color-mix(in srgb, var(--cc-text-muted) 72%, var(--cc-primary) 28%);
  will-change: opacity;
  animation: text-shimmer 2.2s ease-in-out infinite;
}
@keyframes text-shimmer {
  0%, 100% { opacity: 0.55; }
  50%      { opacity: 1; }
}

/* 滚动顶部加载更多：绝对定位，不推动已有内容 */
.load-more-indicator {
  position: absolute;
  top: 8px;
  left: 50%;
  transform: translateX(-50%);
  height: 32px;
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
  z-index: 1;
}
.loading-spinner { display: flex; gap: 6px; align-items: center; }
.loading-spinner span {
  width: 6px; height: 6px; border-radius: 50%; background: var(--cc-primary); opacity: 0.4;
  animation: loadMoreDot 1.6s infinite cubic-bezier(0.45, 0, 0.45, 1);
}
.loading-spinner span:nth-child(2) { animation-delay: 0.533s; }
.loading-spinner span:nth-child(3) { animation-delay: 1.067s; }
@keyframes loadMoreDot {
  0%, 100% { transform: scale(0.6); opacity: 0.4; }
  50% { transform: scale(1); opacity: 1; }
}

/* Reduced motion: disable all loading & entry animations */
@media (prefers-reduced-motion: reduce) {
  .thinking-dots span,
  .loading-spinner span,
  .thinking-label.first-awaiting {
    animation: none !important;
  }
  .thinking-label.first-awaiting {
    opacity: 1;
  }
  .msg-row { animation: none !important; }
  .cc-empty { animation: none !important; }
}
</style>
