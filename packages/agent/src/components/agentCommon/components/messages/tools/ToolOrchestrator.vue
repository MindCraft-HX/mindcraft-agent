<template>
  <!-- ═══ HEADER PART: Single-line command-center summary inside ToolMessageCard header ═══ -->
  <div
    v-if="part === 'header' && resolvedCard"
    class="orch-header-bar"
    :class="[`is-kind-${resolvedCard.kind}`, { 'is-error': resolvedCard.isError }]"
  >
    <!-- 1. Exclusive orchestration action badge -->
    <span class="orch-action-badge" :class="`is-${resolvedCard.kind}`">
      {{ $t(resolvedCard.badgeKey) }}
    </span>

    <!-- 2. Dynamic target Provider brand icon + name capsule (derived from agentRegistry) -->
    <span
      v-if="resolvedCard.providerMeta"
      class="orch-provider-pill"
      :style="providerPillStyle(resolvedCard.providerMeta)"
      :title="resolvedCard.providerMeta.fullName"
    >
      <span
        v-if="resolvedCard.providerMeta.iconClass"
        class="orch-provider-icon"
        :class="resolvedCard.providerMeta.iconClass"
        :style="resolvedCard.providerMeta.iconStyle"
        aria-hidden="true"
      />
      <span class="orch-provider-name">{{ resolvedCard.providerMeta.label }}</span>
    </span>

    <!-- 3A. orchestrate_send header: clickable target session pill + lightweight tags -->
    <template v-if="resolvedCard.kind === 'send'">
      <button
        v-if="resolvedCard.target"
        type="button"
        class="orch-target-pill"
        :title="$t('orchestratorCard.jumpTitle')"
        @click.stop="handleJump(resolvedCard.target)"
      >
        <span v-if="resolvedCard.target.title" class="orch-target-title">{{ resolvedCard.target.title }}</span>
        <span v-if="resolvedCard.target.chatKeyTail" class="orch-target-tail">#{{ resolvedCard.target.chatKeyTail }}</span>
        <span class="orch-jump-arrow" aria-hidden="true">↗</span>
      </button>

      <span
        v-if="resolvedCard.modelInfo"
        class="orch-model-pill"
        :class="{ 'is-ignored': resolvedCard.modelInfo.ignored }"
        :title="formatModelTooltip(resolvedCard.modelInfo, k => $t(k))"
      >
        <svg
          class="orch-model-icon"
          width="12"
          height="12"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          stroke-width="1.35"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <rect x="4" y="4" width="8" height="8" rx="1.5" />
          <path d="M6.5 6.5h3v3h-3z" />
          <path d="M6 1.75V4M10 1.75V4M6 12v2.25M10 12v2.25M1.75 6H4M1.75 10H4M12 6h2.25M12 10h2.25" />
        </svg>
        <span v-if="resolvedCard.modelInfo.shortModel" class="orch-model-name">{{ resolvedCard.modelInfo.shortModel }}</span>
        <span v-if="resolvedCard.modelInfo.shortModel && resolvedCard.modelInfo.effort" class="orch-model-sep">·</span>
        <span v-if="resolvedCard.modelInfo.effort" class="orch-model-effort">{{ formatEffortText(resolvedCard.modelInfo, k => $t(k)) }}</span>
      </span>

      <!-- 预期时间胶囊：主进程按 AI 先验 + 同模型近期实测融合出的宽松区间（仅界面参考） -->
      <span
        v-if="resolvedCard.etaInfo"
        class="orch-eta-pill"
        :class="{ 'is-calibrated': resolvedCard.etaInfo.calibrated }"
        :title="resolvedCard.etaInfo.calibrated
          ? tWithFallback('orchestratorCard.etaTitleCalibrated', '已结合近期同模型实测耗时校准', 'Calibrated with recent measured runs of the same model')
          : tWithFallback('orchestratorCard.etaTitle', '预期作业时间参考', 'Estimated job time, for reference')"
      >
        <svg
          class="orch-eta-icon"
          width="11"
          height="11"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          stroke-width="1.5"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <circle cx="8" cy="8" r="6.1" />
          <path d="M8 4.6V8l2.3 1.5" />
        </svg>
        <span class="orch-eta-label">{{ resolvedCard.etaInfo.label }}</span>
      </span>

      <span v-if="resolvedCard.isAutoCreated" class="orch-tag is-accent">{{ $t('orchestratorCard.tagAutoNew') }}</span>
      <span v-else-if="resolvedCard.isCreated" class="orch-tag is-accent">{{ $t('orchestratorCard.tagNew') }}</span>
      <span v-if="resolvedCard.isQueued && resolvedCard.queuePosition" class="orch-tag is-warn">
        {{ $t('orchestratorCard.tagQueuePos', { n: resolvedCard.queuePosition }) }}
      </span>
      <span v-if="resolvedCard.isInterrupted" class="orch-tag is-accent">{{ $t('orchestratorCard.tagInterrupt') }}</span>
      <span v-if="resolvedCard.waitRequested" class="orch-tag">{{ $t('orchestratorCard.tagSyncWait') }}</span>
      <span v-else-if="resolvedCard.autoNotify" class="orch-tag">{{ $t('orchestratorCard.tagAutoReport') }}</span>
      <span v-if="resolvedCard.imageCount > 0" class="orch-tag">
        {{ $t('orchestratorCard.tagImages', { n: resolvedCard.imageCount }) }}
      </span>
      <span v-if="resolvedCard.runModeInfo" class="orch-tag is-mode">
        {{ resolvedCard.runModeInfo.labelKey ? $t(resolvedCard.runModeInfo.labelKey) : resolvedCard.runModeInfo.raw }}
      </span>

      <span
        v-if="!expanded && !resolvedCard.isError && resolvedCard.singleLinePrompt"
        class="orch-inline-preview"
        :title="resolvedCard.singleLinePrompt"
      >{{ resolvedCard.singleLinePrompt }}</span>
    </template>

    <!-- 3B. orchestrate_status / orchestrate_list_sessions header: inline mini radar -->
    <template v-else-if="resolvedCard.kind === 'status' || resolvedCard.kind === 'list'">
      <template v-if="resolvedCard.isError">
        <span v-if="resolvedCard.pendingTarget" class="orch-muted-target">
          {{ resolvedCard.pendingTarget.title || `#${resolvedCard.pendingTarget.chatKeyTail}` }}
        </span>
      </template>
      <template v-else-if="resolvedCard.isRunning && !resolvedCard.sessions.length">
        <span v-if="resolvedCard.pendingTarget" class="orch-muted-target">
          {{ resolvedCard.pendingTarget.title || `#${resolvedCard.pendingTarget.chatKeyTail}` }}
        </span>
        <span class="orch-inline-preview">{{ $t('orchestratorCard.probing') }}</span>
      </template>
      <template v-else-if="resolvedCard.isSingleSessionStatus && resolvedCard.singleSession">
        <button
          type="button"
          class="orch-target-pill"
          :title="$t('orchestratorCard.jumpTitle')"
          @click.stop="handleJump(resolvedCard.singleSession)"
        >
          <span class="orch-target-title">{{ resolvedCard.singleSession.title }}</span>
          <span v-if="resolvedCard.singleSession.chatKeyTail" class="orch-target-tail">#{{ resolvedCard.singleSession.chatKeyTail }}</span>
          <span class="orch-jump-arrow" aria-hidden="true">↗</span>
        </button>
        <span class="orch-radar-state" :class="resolvedCard.singleSession.running ? 'is-running' : 'is-idle'">
          <span class="orch-radar-dot" />
          {{ resolvedCard.singleSession.running ? $t('orchestratorCard.running') : $t('orchestratorCard.idle') }}
        </span>
        <span v-if="resolvedCard.singleSession.queuedDispatches > 0" class="orch-tag is-warn">
          {{ $t('orchestratorCard.queuedCount', { n: resolvedCard.singleSession.queuedDispatches }) }}
        </span>
        <span
          v-if="resolvedCard.singleSession.model || resolvedCard.singleSession.effort"
          class="orch-meta-chip orch-model-chip"
          :title="formatModelTooltip(resolvedCard.singleSession, k => $t(k))"
        >
          <span v-if="resolvedCard.singleSession.shortModel" class="orch-model-name">{{ resolvedCard.singleSession.shortModel }}</span>
          <span v-if="resolvedCard.singleSession.shortModel && resolvedCard.singleSession.effort" class="orch-model-sep">·</span>
          <span v-if="resolvedCard.singleSession.effort" class="orch-model-effort">{{ formatEffortText(resolvedCard.singleSession, k => $t(k)) }}</span>
        </span>
        <span v-if="resolvedCard.singleSession.sizeText" class="orch-meta-text">{{ resolvedCard.singleSession.sizeText }}</span>
      </template>
      <template v-else>
        <span v-if="resolvedCard.totalCount === 0" class="orch-meta-text">
          {{ $t('orchestratorCard.emptySessions') }}
        </span>
        <span v-else-if="resolvedCard.runningCount > 0" class="orch-radar-summary">
          <span class="orch-radar-dot is-running" />
          {{ $t('orchestratorCard.sessionCountWithRunning', { total: resolvedCard.totalCount, running: resolvedCard.runningCount }) }}
        </span>
        <span v-else class="orch-meta-text">
          {{ $t('orchestratorCard.sessionCountAllIdle', { total: resolvedCard.totalCount }) }}
        </span>
      </template>
    </template>

    <!-- 3C. orchestrate_rename_session header: oldTitle → newTitle (#tail) -->
    <template v-else-if="resolvedCard.kind === 'rename'">
      <span v-if="resolvedCard.previousTitle" class="orch-old-title" :title="resolvedCard.previousTitle">
        {{ resolvedCard.previousTitle }}
      </span>
      <span v-if="resolvedCard.previousTitle && resolvedCard.newTitle" class="orch-rename-arrow" aria-hidden="true">→</span>
      <button
        v-if="resolvedCard.target && !resolvedCard.isError"
        type="button"
        class="orch-target-pill is-prominent"
        :title="$t('orchestratorCard.jumpTitle')"
        @click.stop="handleJump(resolvedCard.target)"
      >
        <span class="orch-target-title">{{ resolvedCard.newTitle || resolvedCard.target.title }}</span>
        <span v-if="resolvedCard.target.chatKeyTail" class="orch-target-tail">#{{ resolvedCard.target.chatKeyTail }}</span>
        <span class="orch-jump-arrow" aria-hidden="true">↗</span>
      </button>
      <span v-else-if="resolvedCard.newTitle" class="orch-new-title-plain">{{ resolvedCard.newTitle }}</span>
      <span v-if="resolvedCard.isRunning" class="orch-meta-text">{{ $t('orchestratorCard.renaming') }}</span>
      <span v-else-if="resolvedCard.degraded" class="orch-tag is-warn">{{ $t('orchestratorCard.renameDegraded') }}</span>
    </template>

    <!-- 3D. orchestrate_delete_session header: ~~deletedTitle~~ (#tail) + cleanup badge -->
    <template v-else-if="resolvedCard.kind === 'delete'">
      <span class="orch-deleted-wrap">
        <span v-if="resolvedCard.deletedTitle" class="orch-deleted-title" :title="resolvedCard.deletedTitle">
          {{ resolvedCard.deletedTitle }}
        </span>
        <span v-if="resolvedCard.chatKeyTail" class="orch-target-tail">#{{ resolvedCard.chatKeyTail }}</span>
      </span>
      <span v-if="resolvedCard.isRunning" class="orch-meta-text">{{ $t('orchestratorCard.deleting') }}</span>
      <span v-else-if="!resolvedCard.isError && resolvedCard.degraded" class="orch-tag is-warn">
        {{ $t('orchestratorCard.deletedDegradedBadge') }}
      </span>
      <span v-else-if="!resolvedCard.isError && resolvedCard.deleted" class="orch-tag is-ok">
        ✓ {{ resolvedCard.transcriptFileDeleted ? $t('orchestratorCard.deletedAllBadge') : $t('orchestratorCard.deletedRegistryBadge') }}
      </span>
    </template>

    <!-- 3E. orchestrate_stop header: targetTitle (#tail) + stopped/not-running badge -->
    <template v-else-if="resolvedCard.kind === 'stop'">
      <button
        v-if="resolvedCard.target"
        type="button"
        class="orch-target-pill"
        :title="$t('orchestratorCard.jumpTitle')"
        @click.stop="handleJump(resolvedCard.target)"
      >
        <span v-if="resolvedCard.target.title" class="orch-target-title">{{ resolvedCard.target.title }}</span>
        <span v-if="resolvedCard.target.chatKeyTail" class="orch-target-tail">#{{ resolvedCard.target.chatKeyTail }}</span>
        <span class="orch-jump-arrow" aria-hidden="true">↗</span>
      </button>
      <span v-if="resolvedCard.stopVerdict === 'stopping'" class="orch-meta-text">{{ $t('orchestratorCard.stopping') }}</span>
      <span v-else-if="!resolvedCard.isError && resolvedCard.stopVerdict === 'stopped'" class="orch-tag is-stop">
        ■ {{ $t('orchestratorCard.stoppedBadge') }}
      </span>
      <span v-else-if="!resolvedCard.isError && resolvedCard.stopVerdict === 'notRunning'" class="orch-tag">
        {{ $t('orchestratorCard.notRunningBadge') }}
      </span>
      <span v-else-if="!resolvedCard.isError && resolvedCard.stopVerdict === 'rejected'" class="orch-tag is-warn">
        {{ $t('orchestratorCard.stopRejectedBadge') }}
      </span>
      <span v-if="!resolvedCard.isError && resolvedCard.clearedQueue > 0" class="orch-tag">
        {{ $t('orchestratorCard.clearedQueueTag', { n: resolvedCard.clearedQueue }) }}
      </span>
    </template>

    <!-- Collapsed error summary preview -->
    <span
      v-if="resolvedCard.isError && !expanded && resolvedCard.errorMessage"
      class="orch-header-error"
      :title="resolvedCard.errorMessage"
    >{{ resolvedCard.errorMessage }}</span>
  </div>

  <!-- ═══ DETAIL PART: Expanded body inside ToolMessageCard detail ═══ -->
  <div v-else-if="resolvedCard" class="orch-detail-body">
    <!-- Highlighted Error Banner (clean human-readable reason + candidates) -->
    <div v-if="resolvedCard.isError" class="orch-error-banner" role="alert">
      <div class="orch-error-reason">{{ resolvedCard.errorMessage || $t('common.unknownError') }}</div>
      <div v-if="resolvedCard.errorHint" class="orch-error-hint">{{ resolvedCard.errorHint }}</div>
      <div v-if="resolvedCard.errorCandidates.length" class="orch-error-candidates">
        <span class="orch-candidates-label">{{ $t('orchestratorCard.candidatesLabel') }}</span>
        <button
          v-for="(cand, idx) in resolvedCard.errorCandidates"
          :key="cand.chatKeyTail || idx"
          type="button"
          class="orch-target-pill is-candidate"
          :title="$t('orchestratorCard.jumpTitle')"
          @click.stop="handleJump(cand)"
        >
          <span class="orch-radar-dot" :class="cand.running ? 'is-running' : 'is-idle'" />
          <span class="orch-target-title">{{ cand.title }}</span>
          <span v-if="cand.chatKeyTail" class="orch-target-tail">#{{ cand.chatKeyTail }}</span>
        </button>
      </div>
    </div>

    <!-- 1. orchestrate_send: Task Briefing Box + lightweight status footer -->
    <template v-if="resolvedCard.kind === 'send'">
      <div v-if="resolvedCard.promptPreview.fullText" class="orch-briefing-box">
        <div
          ref="promptContentRef"
          class="orch-briefing-content agent-markdown"
          :class="{ 'is-collapsed': resolvedCard.promptPreview.truncated && !promptExpanded }"
          v-html="renderedPrompt"
        ></div>
        <button
          v-if="resolvedCard.promptPreview.truncated"
          type="button"
          class="orch-briefing-toggle"
          :aria-expanded="promptExpanded ? 'true' : 'false'"
          @click.stop="promptExpanded = !promptExpanded"
        >
          {{ promptExpanded
            ? $t('orchestratorCard.collapsePrompt')
            : $t('orchestratorCard.expandPrompt', { lines: resolvedCard.promptPreview.totalLines }) }}
        </button>
      </div>

      <div v-if="!resolvedCard.isError" class="orch-status-footer">
        <div class="orch-status-main" :class="`is-${resolvedCard.footerKind}`">
          <span class="orch-status-glyph" aria-hidden="true">{{ sendFooterGlyph }}</span>
          <span>{{ sendFooterText(k => $t(k), (k, p) => $t(k, p)) }}</span>
          <span v-if="resolvedCard.crossProviderNote" class="orch-cross-note">
            · {{ resolvedCard.crossProviderNote }}
          </span>
        </div>
        <button
          v-if="hasRawDebug"
          type="button"
          class="orch-raw-btn"
          :aria-expanded="showRaw ? 'true' : 'false'"
          @click.stop="showRaw = !showRaw"
        >{{ $t('orchestratorCard.rawData') }} {{ showRaw ? '▴' : '▾' }}</button>
      </div>
    </template>

    <!-- 2. orchestrate_status / orchestrate_list_sessions: Structured Radar Table -->
    <template v-else-if="(resolvedCard.kind === 'status' || resolvedCard.kind === 'list') && !resolvedCard.isError">
      <div v-if="resolvedCard.sessions.length" class="orch-radar-list">
        <button
          v-for="(row, idx) in resolvedCard.sessions"
          :key="(row.provider || '') + ':' + (row.chatKey || row.chatKeyTail || idx)"
          type="button"
          class="orch-radar-row"
          :class="{ 'is-running': row.running }"
          :title="$t('orchestratorCard.jumpTitle')"
          @click.stop="handleJump(row)"
        >
          <span class="orch-radar-state" :class="row.running ? 'is-running' : 'is-idle'">
            <span class="orch-radar-dot" />
            <span class="orch-radar-state-label">
              {{ row.running ? $t('orchestratorCard.running') : $t('orchestratorCard.idle') }}
            </span>
          </span>

          <span
            v-if="resolvedCard.isRecentScope && row.providerMeta"
            class="orch-provider-pill is-mini"
            :style="providerPillStyle(row.providerMeta)"
          >
            <span
              v-if="row.providerMeta.iconClass"
              class="orch-provider-icon"
              :class="row.providerMeta.iconClass"
              :style="row.providerMeta.iconStyle"
              aria-hidden="true"
            />
            <span class="orch-provider-name">{{ row.providerMeta.label }}</span>
          </span>

          <span class="orch-radar-title" :title="row.title">{{ row.title }}</span>
          <span v-if="row.chatKeyTail" class="orch-target-tail">#{{ row.chatKeyTail }}</span>
          <span v-if="row.project" class="orch-project-chip" :title="row.cwd || row.project">{{ row.project }}</span>
          <span v-if="row.queuedDispatches > 0" class="orch-tag is-warn">
            {{ $t('orchestratorCard.queuedCount', { n: row.queuedDispatches }) }}
          </span>
          <span v-if="!row.resumeAllowed" class="orch-tag">{{ $t('orchestratorCard.notResumable') }}</span>

          <span class="orch-radar-spacer" />

          <span
            v-if="row.model || row.effort"
            class="orch-meta-chip orch-model-chip"
            :title="formatModelTooltip(row, k => $t(k))"
          >
            <span v-if="row.shortModel" class="orch-model-name">{{ row.shortModel }}</span>
            <span v-if="row.shortModel && row.effort" class="orch-model-sep">·</span>
            <span v-if="row.effort" class="orch-model-effort">{{ formatEffortText(row, k => $t(k)) }}</span>
          </span>
          <span v-if="row.sizeText" class="orch-radar-metric">{{ row.sizeText }}</span>
          <span v-if="row.relativeTime" class="orch-radar-time">
            {{ formatRelativeTimeDisplay(row.relativeTime, (k, p) => $t(k, p)) }}
          </span>
          <span class="orch-jump-arrow" aria-hidden="true">↗</span>
        </button>
      </div>
      <div v-else class="orch-empty-row">
        {{ resolvedCard.isRunning ? $t('orchestratorCard.probing') : $t('orchestratorCard.emptySessions') }}
      </div>

      <div
        v-if="resolvedCard.kind === 'list' && resolvedCard.modelControl?.models?.length"
        class="orch-mc-footer"
      >
        <span class="orch-mc-label">{{ $t('orchestratorCard.availableModels') }}</span>
        <div class="orch-mc-chips">
          <span
            v-for="m in resolvedCard.modelControl.models"
            :key="m.id"
            class="orch-mc-chip"
            :class="{ 'is-default': m.isDefault }"
            :title="formatCatalogModelTitle(m, k => $t(k))"
          >
            <span class="orch-mc-chip-name">{{ m.shortName }}</span>
            <span v-if="m.isDefault" class="orch-mc-default-tag">{{ $t('orchestratorCard.defaultModelTag') }}</span>
          </span>
        </div>
      </div>
    </template>

    <!-- 3. orchestrate_rename / delete / stop expanded note line -->
    <template v-else-if="!resolvedCard.isError">
      <div v-if="resolvedCard.kind === 'delete' && resolvedCard.deleted" class="orch-compact-note">
        <span>✓ {{ $t('orchestratorCard.deleteSummaryRegistry') }}</span>
        <span v-if="resolvedCard.transcriptFileDeleted">· {{ $t('orchestratorCard.deleteSummaryTranscript') }}</span>
      </div>
      <div v-else-if="resolvedCard.note" class="orch-compact-note">
        {{ resolvedCard.note }}
      </div>
    </template>

    <!-- Low-key Raw Data debug disclosure bar (for non-send or error cards) -->
    <div v-if="hasRawDebug && (resolvedCard.kind !== 'send' || resolvedCard.isError)" class="orch-debug-bar">
      <button
        type="button"
        class="orch-raw-btn"
        :aria-expanded="showRaw ? 'true' : 'false'"
        @click.stop="showRaw = !showRaw"
      >{{ $t('orchestratorCard.rawData') }} {{ showRaw ? '▴' : '▾' }}</button>
    </div>

    <div v-if="showRaw && hasRawDebug" class="orch-raw-panel">
      <div v-if="resolvedCard.rawInputDebug" class="orch-raw-section">
        <div class="orch-raw-label">{{ $t('orchestratorCard.rawInput') }}</div>
        <pre class="orch-raw-pre">{{ resolvedCard.rawInputDebug }}</pre>
      </div>
      <div v-if="resolvedCard.rawOutputDebug" class="orch-raw-section">
        <div class="orch-raw-label">{{ $t('orchestratorCard.rawOutput') }}</div>
        <pre class="orch-raw-pre">{{ resolvedCard.rawOutputDebug }}</pre>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, getCurrentInstance, ref } from 'vue'
import {
  dispatchOrchestratorSessionJump,
  normalizeOrchestratorCard,
} from './orchestratorCard.mjs'
import { renderContent, sliceMarkdownAtSafeBoundary } from '../../../render.js'
import { useRichMarkdownEnhancer } from '../../../composables/useRichMarkdownEnhancer.js'

const props = defineProps({
  msg: { type: Object, required: true },
  card: { type: Object, default: null },
  part: { type: String, default: 'detail' }, // 'header' | 'detail'
  expanded: { type: Boolean, default: true },
})

const promptExpanded = ref(false)
const showRaw = ref(false)
const promptContentRef = ref(null)
const FULL_RENDER_CHAR_LIMIT = 12000

// 文案兜底：语言包词条晚于组件合入时也不显示裸 key（沿用 ToolAgent 的全局 $t 探测方式，
// 不直接依赖 useI18n，SSR / 裸挂载测试只注入 $t 也能渲染）
const i18nGlobal = getCurrentInstance()?.appContext?.config?.globalProperties || {}
function tWithFallback(key, zhFallback, enFallback = zhFallback) {
  const translate = typeof i18nGlobal.$t === 'function' ? i18nGlobal.$t : null
  // 先 $te 再 $t：词条尚未合入语言包时不触发 vue-i18n 的「key 缺失」告警
  const exists = typeof i18nGlobal.$te === 'function' ? i18nGlobal.$te(key) : Boolean(translate)
  const resolved = translate && exists ? translate(key) : ''
  if (resolved && resolved !== key) return resolved
  const rawLocale = i18nGlobal.$i18n?.locale
  const locale = typeof rawLocale === 'string' ? rawLocale : rawLocale?.value
  if (typeof locale === 'string' && locale) return locale.toLowerCase().startsWith('zh') ? zhFallback : enFallback
  return translate && /[一-鿿]/.test(String(translate('agent.thinkingEffort') || '')) ? zhFallback : enFallback
}

const resolvedCard = computed(() => props.card || normalizeOrchestratorCard(props.msg))

// 父级 ToolMessageCard 仅在真正展开时挂载 detail；这里的 part/expanded 双守卫同时
// 覆盖独立使用与 SSR，保证单行 Header 对长 Prompt 的 Markdown 解析开销恒为 0。
const promptRenderText = computed(() => {
  if (props.part !== 'detail' || !props.expanded) return ''
  const fullText = resolvedCard.value?.promptPreview?.fullText || ''
  if (!fullText || fullText.length <= FULL_RENDER_CHAR_LIMIT || promptExpanded.value) return fullText
  return sliceMarkdownAtSafeBoundary(fullText, FULL_RENDER_CHAR_LIMIT)
})
const renderedPrompt = computed(() => (
  promptRenderText.value
    ? renderContent(promptRenderText.value, 'Agent:ToolOrchestrator:prompt')
    : ''
))
useRichMarkdownEnhancer(promptContentRef, [promptRenderText])

const hasRawDebug = computed(() => Boolean(
  resolvedCard.value?.rawInputDebug || resolvedCard.value?.rawOutputDebug,
))

const sendFooterGlyph = computed(() => {
  const kind = resolvedCard.value?.footerKind
  if (kind === 'sending' || kind === 'waiting') return '⟳'
  if (kind === 'waitAborted') return '⚠'
  if (kind === 'waitTimeout') return '⏱'
  return '✓'
})

function sendFooterText(tSimple, tParams) {
  const card = resolvedCard.value
  if (!card) return ''
  switch (card.footerKind) {
    case 'sending': return tSimple('orchestratorCard.footerSending')
    case 'waiting': return tSimple('orchestratorCard.footerWaiting')
    case 'createdAndSent': return tSimple('orchestratorCard.footerCreatedAndSent')
    case 'queued': return tParams('orchestratorCard.footerQueued', { n: card.queuePosition || 1 })
    case 'interrupted': return tSimple('orchestratorCard.footerInterrupted')
    case 'waitCompleted': return tSimple('orchestratorCard.footerWaitCompleted')
    case 'waitAborted': return tSimple('orchestratorCard.footerWaitAborted')
    case 'waitTimeout': return tSimple('orchestratorCard.footerWaitTimeout')
    default: return tSimple('orchestratorCard.footerDispatched')
  }
}

function formatRelativeTimeDisplay(rel, tParams) {
  if (!rel) return ''
  if (rel.kind === 'justNow') return tParams('orchestratorCard.timeJustNow', {})
  if (rel.kind === 'minutesAgo') return tParams('orchestratorCard.timeMinutesAgo', { n: rel.count })
  if (rel.kind === 'hoursAgo') return tParams('orchestratorCard.timeHoursAgo', { n: rel.count })
  if (rel.kind === 'daysAgo') return tParams('orchestratorCard.timeDaysAgo', { n: rel.count })
  return rel.text || ''
}

function formatEffortText(info, tSimple) {
  if (!info?.effort) return ''
  if (info.effortLabelKey) return tSimple(info.effortLabelKey)
  return info.effort
}

function formatModelTooltip(info, tSimple) {
  if (!info) return ''
  const parts = []
  if (info.model) parts.push(info.model)
  if (info.effort) parts.push(formatEffortText(info, tSimple))
  const main = parts.join(' · ')
  if (info.note) return main ? `${main} — ${info.note}` : info.note
  return main
}

function formatCatalogModelTitle(item, tSimple) {
  if (!item) return ''
  const parts = [item.id]
  if (item.isDefault) parts.push(`(${tSimple('orchestratorCard.defaultModelTag')})`)
  if (Array.isArray(item.effortKeys) && item.effortKeys.length) {
    const levels = item.effortKeys.map(e => (e.labelKey ? tSimple(e.labelKey) : e.id)).join('/')
    parts.push(`[${levels}]`)
  }
  return parts.join(' ')
}

function providerPillStyle(meta) {
  if (!meta?.accentColor) return undefined
  return { '--orch-brand-color': meta.accentColor }
}

function handleJump(target) {
  dispatchOrchestratorSessionJump(target)
}
</script>

<style scoped>
/* ═══ Header Single-Line Bar ═══ */
.orch-header-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  width: 100%;
  overflow: hidden;
}

.orch-action-badge {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  height: 19px;
  padding: 0 7px;
  border-radius: 5px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.2px;
  color: var(--cc-tool-color-agent, var(--cc-primary));
  background: color-mix(in srgb, var(--cc-tool-color-agent, var(--cc-primary)) 13%, transparent);
  border: 1px solid color-mix(in srgb, var(--cc-tool-color-agent, var(--cc-primary)) 32%, transparent);
}
.orch-action-badge.is-delete {
  color: var(--cc-text-secondary);
  background: color-mix(in srgb, var(--cc-text-muted) 12%, transparent);
  border-color: var(--cc-border);
}
.orch-action-badge.is-stop {
  color: var(--cc-warning-text, var(--cc-warning));
  background: color-mix(in srgb, var(--cc-warning) 13%, transparent);
  border-color: color-mix(in srgb, var(--cc-warning) 35%, transparent);
}

/* Dynamic Provider Capsule */
.orch-provider-pill {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 19px;
  padding: 0 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  color: var(--orch-brand-color, var(--cc-text-secondary));
  background: color-mix(in srgb, var(--orch-brand-color, var(--cc-text-muted)) 10%, var(--cc-bg-elevated));
  border: 1px solid color-mix(in srgb, var(--orch-brand-color, var(--cc-border-strong)) 34%, var(--cc-border));
}
.orch-provider-pill.is-mini {
  height: 17px;
  padding: 0 6px;
  font-size: 10.5px;
}
.orch-provider-icon {
  font-size: 12px;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.orch-provider-name {
  line-height: 1;
  white-space: nowrap;
}

/* Clickable Target Session Capsule */
.orch-target-pill {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 280px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 20px;
  padding: 0 8px;
  border-radius: 5px;
  border: 1px solid var(--cc-border-strong, var(--cc-border));
  background: var(--cc-bg-secondary);
  color: var(--cc-text);
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  transition: border-color 0.14s ease, background-color 0.14s ease, color 0.14s ease;
}
.orch-target-pill:hover {
  border-color: var(--cc-tool-color-agent, var(--cc-primary));
  background: color-mix(in srgb, var(--cc-tool-color-agent, var(--cc-primary)) 10%, var(--cc-bg-secondary));
  color: var(--cc-text);
}
.orch-target-pill.is-prominent {
  border-color: color-mix(in srgb, var(--cc-tool-color-agent, var(--cc-primary)) 45%, var(--cc-border));
}
.orch-target-pill.is-candidate {
  max-width: 240px;
  font-weight: 500;
}
.orch-target-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.orch-target-tail {
  flex-shrink: 0;
  font-size: 10.5px;
  font-weight: 500;
  font-family: var(--mc-code-font-family, 'Cascadia Code', Consolas, monospace);
  color: var(--cc-text-dim);
}
.orch-jump-arrow {
  flex-shrink: 0;
  font-size: 10px;
  color: var(--cc-text-dim);
  opacity: 0.65;
  transition: opacity 0.14s ease, transform 0.14s ease;
}
.orch-target-pill:hover .orch-jump-arrow,
.orch-radar-row:hover .orch-jump-arrow {
  opacity: 1;
  color: var(--cc-tool-color-agent, var(--cc-primary));
  transform: translate(1px, -1px);
}

/* Lightweight Tags */
.orch-tag {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 18px;
  padding: 0 6px;
  border-radius: 4px;
  font-size: 10.5px;
  font-weight: 500;
  color: var(--cc-text-muted);
  background: var(--cc-bg-elevated);
  border: 1px solid var(--cc-border);
  white-space: nowrap;
}
.orch-tag.is-accent {
  color: var(--cc-tool-color-agent, var(--cc-primary));
  background: color-mix(in srgb, var(--cc-tool-color-agent, var(--cc-primary)) 10%, transparent);
  border-color: color-mix(in srgb, var(--cc-tool-color-agent, var(--cc-primary)) 28%, transparent);
}
.orch-tag.is-ok {
  color: var(--cc-success-text, var(--cc-success));
  background: var(--cc-success-bg);
  border-color: var(--cc-success-border);
}
.orch-tag.is-warn {
  color: var(--cc-warning-text, var(--cc-warning));
  background: var(--cc-warning-bg);
  border-color: var(--cc-warning-border);
}
.orch-tag.is-stop {
  color: var(--cc-error-text);
  background: var(--cc-error-bg);
  border-color: var(--cc-error-border);
}
.orch-tag.is-mode {
  color: var(--cc-text-secondary);
}

/* Rename & Delete single-line elements */
.orch-old-title {
  flex: 0 1 auto;
  max-width: 180px;
  font-size: 11.5px;
  color: var(--cc-text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.orch-rename-arrow {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--cc-text-dim);
}
.orch-new-title-plain {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--cc-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.orch-deleted-wrap {
  flex: 0 1 auto;
  min-width: 0;
  display: inline-flex;
  align-items: baseline;
  gap: 5px;
  overflow: hidden;
}
.orch-deleted-title {
  font-size: 11.5px;
  color: var(--cc-text-muted);
  text-decoration: line-through;
  text-decoration-color: var(--cc-text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.orch-muted-target {
  font-size: 11.5px;
  color: var(--cc-text-secondary);
  font-weight: 500;
}

/* Inline Radar Indicators */
.orch-radar-state {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  font-weight: 500;
}
.orch-radar-state.is-running {
  color: var(--cc-success-text, var(--cc-success));
}
.orch-radar-state.is-idle {
  color: var(--cc-text-dim);
}
.orch-radar-summary {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  font-weight: 500;
  color: var(--cc-text-secondary);
}
.orch-radar-dot {
  width: 6.5px;
  height: 6.5px;
  border-radius: 50%;
  background: currentColor;
  flex-shrink: 0;
}
.orch-radar-dot.is-running,
.orch-radar-state.is-running .orch-radar-dot {
  background: var(--cc-success);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--cc-success) 22%, transparent);
  animation: orch-radar-pulse 1.5s ease-in-out infinite;
}
.orch-radar-dot.is-idle {
  background: var(--cc-text-dim);
}
@keyframes orch-radar-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.35; }
}

.orch-meta-chip {
  flex-shrink: 0;
  font-size: 10.5px;
  font-family: var(--mc-code-font-family, 'Cascadia Code', Consolas, monospace);
  color: var(--cc-text-secondary);
  background: var(--cc-bg-elevated);
  border: 1px solid var(--cc-border);
  border-radius: 4px;
  padding: 1px 6px;
}
.orch-model-pill {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 220px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 20px;
  padding: 0 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  color: var(--cc-tool-color-agent, var(--cc-primary));
  background: color-mix(in srgb, var(--cc-tool-color-agent, var(--cc-primary)) 12%, var(--cc-bg-elevated));
  border: 1px solid color-mix(in srgb, var(--cc-tool-color-agent, var(--cc-primary)) 36%, var(--cc-border));
  white-space: nowrap;
}
.orch-model-pill.is-ignored {
  color: var(--cc-text-dim);
  background: var(--cc-bg-elevated);
  border-style: dashed;
  border-color: var(--cc-border);
  text-decoration: line-through;
  opacity: 0.78;
}
.orch-model-icon {
  flex-shrink: 0;
  opacity: 0.9;
}
.orch-model-chip {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  max-width: 190px;
  white-space: nowrap;
}
.orch-model-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--mc-code-font-family, 'Cascadia Code', Consolas, monospace);
}
.orch-model-sep {
  flex-shrink: 0;
  opacity: 0.6;
}
.orch-model-effort {
  flex-shrink: 0;
  font-family: inherit;
  font-weight: 600;
}
/* Expected-time capsule (linear clock + friendly range; no pulsing, no countdown) */
.orch-eta-pill {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 20px;
  padding: 0 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  color: var(--cc-text-secondary);
  background: color-mix(in srgb, var(--cc-text-muted) 9%, var(--cc-bg-elevated));
  border: 1px solid var(--cc-border);
}
.orch-eta-pill.is-calibrated {
  color: var(--cc-tool-color-agent, var(--cc-primary));
  background: color-mix(in srgb, var(--cc-tool-color-agent, var(--cc-primary)) 10%, var(--cc-bg-elevated));
  border-color: color-mix(in srgb, var(--cc-tool-color-agent, var(--cc-primary)) 30%, var(--cc-border));
}
.orch-eta-icon {
  flex-shrink: 0;
  opacity: 0.85;
}

/* Orchestratable model catalog footer (orchestrate_list_sessions) */
.orch-mc-footer {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding-top: 6px;
  border-top: 1px dashed var(--cc-border);
}
.orch-mc-label {
  flex-shrink: 0;
  font-size: 10.5px;
  font-weight: 600;
  line-height: 19px;
  color: var(--cc-text-dim);
}
.orch-mc-chips {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  min-width: 0;
}
.orch-mc-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 19px;
  padding: 0 6px;
  border-radius: 4px;
  font-size: 10.5px;
  font-family: var(--mc-code-font-family, 'Cascadia Code', Consolas, monospace);
  color: var(--cc-text-secondary);
  background: var(--cc-bg-secondary);
  border: 1px solid var(--cc-border);
}
.orch-mc-chip.is-default {
  color: var(--cc-tool-color-agent, var(--cc-primary));
  background: color-mix(in srgb, var(--cc-tool-color-agent, var(--cc-primary)) 10%, var(--cc-bg-secondary));
  border-color: color-mix(in srgb, var(--cc-tool-color-agent, var(--cc-primary)) 36%, var(--cc-border));
}
.orch-mc-default-tag {
  font-family: inherit;
  font-size: 9.5px;
  font-weight: 600;
  padding: 0 4px;
  border-radius: 3px;
  background: color-mix(in srgb, var(--cc-tool-color-agent, var(--cc-primary)) 16%, transparent);
}
.orch-meta-text {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--cc-text-muted);
  font-variant-numeric: tabular-nums;
}
.orch-inline-preview {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 11px;
  color: var(--cc-text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.orch-header-error {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 11px;
  color: var(--cc-error-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ═══ Detail Body ═══ */
.orch-detail-body {
  border-top: 1px solid var(--cc-border);
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 7px;
  background: var(--cc-bg-tertiary);
}

/* Task Briefing Box (orchestrate_send) */
.orch-briefing-box {
  position: relative;
  border-radius: 6px;
  border: 1px solid var(--cc-border);
  border-left: 2.5px solid color-mix(in srgb, var(--cc-tool-color-agent, var(--cc-primary)) 65%, var(--cc-border));
  background: var(--cc-bg-secondary);
  overflow: hidden;
}
.orch-briefing-content {
  position: relative;
  box-sizing: border-box;
  padding: 8px 11px;
  font-size: 12px;
  line-height: 1.58;
  color: var(--cc-text);
  white-space: normal;
  word-break: break-word;
}
.orch-briefing-content.is-collapsed {
  max-height: 120px;
  overflow: hidden;
  -webkit-mask-image: linear-gradient(to bottom, #000 72%, transparent 100%);
  mask-image: linear-gradient(to bottom, #000 72%, transparent 100%);
}
.orch-briefing-content :deep(.agent-markdown > :first-child) {
  margin-top: 0;
}
.orch-briefing-content :deep(.agent-markdown > :last-child) {
  margin-bottom: 0;
}
.orch-briefing-content :deep(.code-block) {
  max-width: 100%;
  margin: 6px 0;
}
.orch-briefing-toggle {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 4px 10px;
  border: 0;
  border-top: 1px dashed var(--cc-border);
  background: color-mix(in srgb, var(--cc-bg-elevated) 60%, var(--cc-bg-secondary));
  color: var(--cc-tool-color-agent, var(--cc-primary));
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 0.14s ease;
}
.orch-briefing-toggle:hover {
  background: var(--cc-bg-hover);
}

/* Send Bottom Status Footer */
.orch-status-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 18px;
}
.orch-status-main {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: var(--cc-text-muted);
  min-width: 0;
}
.orch-status-main.is-dispatched,
.orch-status-main.is-createdAndSent,
.orch-status-main.is-waitCompleted,
.orch-status-main.is-interrupted {
  color: var(--cc-success-text, var(--cc-success));
}
.orch-status-main.is-queued,
.orch-status-main.is-waitTimeout {
  color: var(--cc-warning-text, var(--cc-warning));
}
.orch-status-main.is-waitAborted {
  color: var(--cc-error-text);
}
.orch-status-glyph {
  font-weight: 700;
  flex-shrink: 0;
}
.orch-cross-note {
  color: var(--cc-text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Radar Table / Session Rows (orchestrate_status & orchestrate_list_sessions) */
.orch-radar-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.orch-radar-row {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 5px 8px;
  border-radius: 6px;
  border: 1px solid var(--cc-border);
  background: var(--cc-bg-secondary);
  color: var(--cc-text);
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  transition: border-color 0.14s ease, background-color 0.14s ease;
}
.orch-radar-row:hover {
  border-color: var(--cc-border-hover);
  background: var(--cc-bg-hover);
}
.orch-radar-row.is-running {
  border-color: color-mix(in srgb, var(--cc-success) 38%, var(--cc-border));
}
.orch-radar-state-label {
  min-width: 34px;
}
.orch-radar-title {
  flex: 0 1 auto;
  min-width: 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--cc-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.orch-project-chip {
  flex-shrink: 0;
  max-width: 130px;
  font-size: 10.5px;
  color: var(--cc-text-muted);
  border: 1px dashed var(--cc-border-strong, var(--cc-border));
  border-radius: 4px;
  padding: 0 5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.orch-radar-spacer {
  flex: 1 1 auto;
}
.orch-radar-metric,
.orch-radar-time {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--cc-text-dim);
  font-variant-numeric: tabular-nums;
}
.orch-empty-row,
.orch-compact-note {
  font-size: 11.5px;
  color: var(--cc-text-muted);
  display: flex;
  align-items: center;
  gap: 6px;
}

/* Error Banner */
.orch-error-banner {
  padding: 7px 10px;
  border-radius: 6px;
  border: 1px solid var(--cc-error-border);
  background: var(--cc-error-bg);
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.orch-error-reason {
  font-size: 12px;
  font-weight: 600;
  color: var(--cc-error-text);
  line-height: 1.5;
  word-break: break-word;
}
.orch-error-hint {
  font-size: 11px;
  color: var(--cc-text-secondary);
  line-height: 1.45;
}
.orch-error-candidates {
  margin-top: 3px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
}
.orch-candidates-label {
  font-size: 11px;
  color: var(--cc-text-muted);
}

/* Ultra-low-key Raw Data Debug Toggle */
.orch-debug-bar {
  display: flex;
  justify-content: flex-end;
}
.orch-raw-btn {
  flex-shrink: 0;
  border: 0;
  background: transparent;
  color: var(--cc-text-faint, var(--cc-text-dim));
  font-family: inherit;
  font-size: 10.5px;
  padding: 1px 4px;
  border-radius: 4px;
  cursor: pointer;
  opacity: 0.72;
  transition: opacity 0.14s ease, color 0.14s ease;
}
.orch-raw-btn:hover {
  opacity: 1;
  color: var(--cc-text-secondary);
}
.orch-raw-panel {
  border-top: 1px dashed var(--cc-border);
  padding-top: 6px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.orch-raw-section {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.orch-raw-label {
  font-size: 10px;
  font-weight: 600;
  color: var(--cc-text-dim);
  text-transform: uppercase;
  letter-spacing: 0.3px;
}
.orch-raw-pre {
  margin: 0;
  padding: 6px 8px;
  border-radius: 5px;
  background: var(--cc-bg-code-deep, var(--cc-bg-secondary));
  border: 1px solid var(--cc-border);
  color: var(--cc-text-dim);
  font-family: var(--mc-code-font-family, 'Cascadia Code', Consolas, monospace);
  font-size: 11px;
  line-height: 1.45;
  max-height: 160px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
}
</style>
