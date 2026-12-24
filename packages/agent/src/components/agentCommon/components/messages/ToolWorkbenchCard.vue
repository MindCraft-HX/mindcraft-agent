<template>
  <section
    class="tool-workbench"
    :class="{
      'is-live': block.isGroupLive,
      'is-pending': Boolean(block.pendingStep),
      'has-stage': view.stageVisible,
      'has-error': !block.isGroupLive && block.hasUnresolvedError,
    }"
    :data-workbench-id="block.id"
    :data-active-step-id="view.activeStep?.id || ''"
    data-testid="tool-workbench-card"
  >
    <div class="wb-head" data-testid="workbench-summary" @click="handleHeaderClick">
      <div class="wb-head-left">
        <span
          class="wb-status-dot"
          :class="statusDotClass"
          aria-hidden="true"
        ></span>
        <ToolIcon
          v-if="isSingleStepSummary"
          class="wb-summary-tool-icon"
          :icon="block.latestStep.meta.icon"
          :size="14"
        />
        <span
          class="wb-summary-title"
          :class="{ 'is-single': isSingleStepSummary }"
          :title="isSingleStepSummary ? block.latestStep.fullLabel : undefined"
        >{{ summaryTitle }}</span>
        <div v-if="!isSingleStepSummary" class="wb-cat-pills" @click.stop>
          <button
            v-for="category in visibleCategories"
            :key="category"
            type="button"
            class="wb-cat-pill"
            :class="{ active: view.directoryVisible && view.category === category }"
            :data-testid="`workbench-category-${category}`"
            :aria-pressed="view.directoryVisible && view.category === category ? 'true' : 'false'"
            :disabled="Boolean(block.pendingStep) && category !== 'all' && category !== block.pendingStep.cat"
            @click="toggleCategory(category)"
          >
            <span>{{ categoryPillLabel(category) }}</span>
            <span v-if="category === 'edit'" class="wb-diff-total">+{{ block.totalAdded }}/-{{ block.totalDeleted }}</span>
          </button>
        </div>
      </div>

      <div class="wb-head-right" @click.stop>
        <button
          v-if="view.showBackToLatest"
          type="button"
          class="wb-mini-btn wb-follow-live"
          data-testid="workbench-back-to-latest"
          @click="resumeLatest"
        >{{ $t('agent.workbenchBackToLatest', { n: block.latestStep.stepNumber }) }}</button>
        <button
          v-if="!view.directoryVisible"
          type="button"
          class="wb-mini-btn"
          data-testid="workbench-expand"
          @click="openDirectory"
        >{{ block.isGroupLive || block.pendingStep
          ? $t('agent.workbenchShowDirectory')
          : isSingleStepSummary
            ? tWithFallback('agent.workbenchExpand', '展开', 'Expand')
            : $t('agent.workbenchExpandSteps') }}</button>
        <button
          v-if="view.stageVisible && (!block.pendingStep || view.directoryVisible)"
          type="button"
          class="wb-mini-btn"
          data-testid="workbench-collapse"
          @click="closeWorkbench"
        >{{ $t('agent.workbenchCollapse') }}</button>
      </div>
    </div>

    <div v-if="view.stageVisible && !view.directoryVisible" class="wb-single-stage">
      <div class="wb-stage-meta">
        <span class="wb-stage-number">#{{ view.activeStep.stepNumber }}</span>
        <span class="wb-stage-tool">{{ toolDisplayLabel(view.activeStep.meta) }}</span>
        <span class="wb-stage-path" :title="view.activeStep.fullLabel">{{ view.activeStep.fullLabel }}</span>
        <button
          v-if="view.activeStep.openPath"
          type="button"
          class="wb-open-doc"
          @click="openInDocument(view.activeStep)"
        >{{ $t('agent.workbenchOpenDocument') }}</button>
      </div>
      <div class="wb-stage-content" :aria-label="$t('agent.workbenchStageLabel')">
        <component
          :is="messageItemComponent"
          :key="view.activeStep.id"
          :msg="view.activeStep.msg"
          :toolIcon="toolIcon"
          :toolLabel="toolLabel"
          :isWriteTool="isWriteTool"
          :isEditTool="isEditTool"
          :isBashTool="isBashTool"
          :isReadTool="isReadTool"
          :avatar-class="avatarClass"
          :stage-mode="true"
          @openImage="(src) => emit('openImage', src)"
          @respondPermission="(message, allow) => emit('respondPermission', message, allow)"
        />
      </div>
    </div>

    <div v-else-if="view.stageVisible && view.directoryVisible" class="wb-split-drawer" data-testid="workbench-split-drawer">
      <aside class="wb-split-nav" :aria-label="$t('agent.workbenchStepDirectory')">
        <div class="wb-nav-toolbar">
          <span class="wb-nav-count">{{ directoryCountLabel }}</span>
          <button
            type="button"
            class="wb-sort-toggle"
            data-testid="workbench-sort-toggle"
            :title="$t(appPrefs.toolWorkbenchSortOrder === 'desc' ? 'agent.workbenchSortSwitchAsc' : 'agent.workbenchSortSwitchDesc')"
            @click="toggleSortOrder"
          >{{ $t(appPrefs.toolWorkbenchSortOrder === 'desc' ? 'agent.workbenchSortDesc' : 'agent.workbenchSortAsc') }}</button>
        </div>
        <div ref="stepListRef" class="wb-step-list">
          <button
            v-for="step in view.orderedSteps"
            :key="step.id"
            type="button"
            class="wb-step-item"
            :class="{ active: view.activeStep?.id === step.id }"
            :data-step-id="step.id"
            :data-step-number="step.stepNumber"
            :title="`#${step.stepNumber} · ${step.fullLabel}`"
            @click="selectStep(step)"
          >
            <span class="wb-step-number">#{{ step.stepNumber }}</span>
            <ToolIcon :icon="step.meta.icon" :size="14" />
            <span class="wb-step-label">{{ step.shortLabel }}</span>
            <span v-if="step.diffStat" class="wb-step-diff" :class="{ 'has-deleted': step.diffStat.deleted > 0 }">
              +{{ step.diffStat.added }}/-{{ step.diffStat.deleted }}
            </span>
            <span class="wb-step-status" :class="`is-${step.status}`" aria-hidden="true"></span>
          </button>
        </div>
      </aside>

      <div class="wb-split-main">
        <div class="wb-stage-meta">
          <span class="wb-stage-number">#{{ view.activeStep.stepNumber }}</span>
          <span class="wb-stage-tool">{{ toolDisplayLabel(view.activeStep.meta) }}</span>
          <span class="wb-stage-path" :title="view.activeStep.fullLabel">{{ view.activeStep.fullLabel }}</span>
          <button
            v-if="view.activeStep.openPath"
            type="button"
            class="wb-open-doc"
            @click="openInDocument(view.activeStep)"
          >{{ $t('agent.workbenchOpenDocument') }}</button>
        </div>
        <div class="wb-stage-content" :aria-label="$t('agent.workbenchStageLabel')">
          <component
            :is="messageItemComponent"
            :key="view.activeStep.id"
            :msg="view.activeStep.msg"
            :toolIcon="toolIcon"
            :toolLabel="toolLabel"
            :isWriteTool="isWriteTool"
            :isEditTool="isEditTool"
            :isBashTool="isBashTool"
            :isReadTool="isReadTool"
            :avatar-class="avatarClass"
            :stage-mode="true"
            @openImage="(src) => emit('openImage', src)"
            @respondPermission="(message, allow) => emit('respondPermission', message, allow)"
          />
        </div>
      </div>
    </div>
  </section>
</template>

<script setup>
import { computed, getCurrentInstance, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import ToolIcon from '../ToolIcon.vue'
import { useAppPreferencesStore } from '../../../../stores/useAppPreferencesStore.js'
import {
  WORKBENCH_CATEGORIES,
  resolveWorkbenchViewState,
} from '../../utils/toolWorkbenchModel.mjs'

const props = defineProps({
  block: { type: Object, required: true },
  messageItemComponent: { type: [Object, Function], required: true },
  toolIcon: { type: Function, required: true },
  toolLabel: { type: Function, required: true },
  isWriteTool: { type: Function, required: true },
  isEditTool: { type: Function, required: true },
  isBashTool: { type: Function, required: true },
  isReadTool: { type: Function, required: true },
  avatarClass: { type: String, default: '' },
})

const emit = defineEmits(['openImage', 'respondPermission'])
const { t } = useI18n()
const globalProperties = getCurrentInstance()?.appContext?.config?.globalProperties || {}
const translate = (key, params = {}) => (
  typeof globalProperties.$t === 'function' ? globalProperties.$t(key, params) : t(key, params)
)
const te = key => (typeof globalProperties.$te === 'function' ? globalProperties.$te(key) : false)
const isZhLocale = computed(() => {
  const localeValue = globalProperties.$i18n?.locale?.value ?? globalProperties.$i18n?.locale
  const rawLocale = typeof localeValue === 'string' ? localeValue.toLowerCase() : ''
  if (rawLocale) return rawLocale.startsWith('zh')
  return /[一-鿿]/.test(String(translate('agent.thinkingEffort') || ''))
})
function interpolateFallback(template, params) {
  return Object.entries(params).reduce(
    (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
    template,
  )
}
function tWithFallback(key, zhFallback, enFallback = zhFallback, params = {}) {
  if (te(key)) return translate(key, params)
  const resolved = translate(key, params)
  if (resolved && resolved !== key) return resolved
  return interpolateFallback(isZhLocale.value ? zhFallback : enFallback, params)
}

const appPrefs = useAppPreferencesStore()
const stepListRef = ref(null)
const drawerOpen = ref(false)
const manuallyCollapsed = ref(false)
const selectedStepId = ref(null)
const userPinnedStepId = ref(null)
const category = ref('all')

const interaction = computed(() => ({
  drawerOpen: drawerOpen.value,
  manuallyCollapsed: manuallyCollapsed.value,
  selectedStepId: selectedStepId.value,
  userPinnedStepId: userPinnedStepId.value,
  category: category.value,
}))
const view = computed(() => resolveWorkbenchViewState(
  props.block,
  interaction.value,
  appPrefs.toolWorkbenchSortOrder,
))

const visibleCategories = computed(() => WORKBENCH_CATEGORIES.filter(cat => (
  cat === 'all' || (props.block.counts?.[cat] || 0) > 0
)))

const isSingleStepSummary = computed(() => (
  props.block.steps.length === 1
  && props.block.actionCount === 1
  && props.block.thinkCount === 0
  && !props.block.isGroupLive
  && !props.block.pendingStep
))

const summaryTitle = computed(() => {
  const count = props.block.steps.length
  const actionCount = props.block.actionCount ?? props.block.steps.filter(step => step.cat !== 'think').length
  const thinkCount = props.block.thinkCount ?? count - actionCount
  const latestStep = props.block.latestStep
  if (props.block.pendingStep) return t('agent.workbenchPending', { n: props.block.pendingStep.stepNumber })
  if (props.block.isGroupLive) {
    if (latestStep?.cat === 'think' && thinkCount > 0) {
      if (actionCount > 0) {
        return tWithFallback(
          'agent.workbenchThinkingLive',
          `正在思考 · 已执行 ${actionCount} 项操作`,
          `Thinking · ${actionCount} actions`,
          { actions: actionCount },
        )
      }
      return tWithFallback('agent.workbenchThinking', '正在思考', 'Thinking')
    }
    return tWithFallback(
      'agent.workbenchRunningStep',
      `正在执行第 ${latestStep.stepNumber} 步 · ${latestStep.shortLabel}`,
      `Running step ${latestStep.stepNumber} · ${latestStep.shortLabel}`,
      { n: latestStep.stepNumber, label: latestStep.shortLabel },
    )
  }
  if (isSingleStepSummary.value) {
    const toolName = toolDisplayLabel(latestStep.meta)
    return latestStep.shortLabel ? `${toolName} · ${latestStep.shortLabel}` : toolName
  }
  if (actionCount > 0 && thinkCount > 0) {
    return tWithFallback(
      'agent.workbenchDoneWithThink',
      `已完成 ${actionCount} 项操作 · ${thinkCount} 段思考`,
      `Completed ${actionCount} actions · ${thinkCount} thoughts`,
      { actions: actionCount, thoughts: thinkCount },
    )
  }
  if (actionCount === 0) {
    return tWithFallback(
      'agent.workbenchThinkDone',
      `已完成 ${thinkCount} 段思考`,
      `Completed ${thinkCount} thoughts`,
      { n: thinkCount },
    )
  }
  return t('agent.workbenchDone', { n: actionCount })
})

const statusDotClass = computed(() => {
  if (props.block.pendingStep) return 'is-pending'
  if (props.block.isGroupLive) return 'is-running'
  if (props.block.hasUnresolvedError) return 'is-warning'
  return 'is-done'
})

const directoryCountLabel = computed(() => {
  if (view.value.category === 'all') return t('agent.workbenchStepCountAll', { n: view.value.filteredSteps.length })
  return t('agent.workbenchStepCountCategory', {
    category: categoryName(view.value.category),
    n: view.value.filteredSteps.length,
  })
})

function categoryName(cat) {
  if (cat === 'think') return tWithFallback('agent.workbenchCategoryThink', '思考', 'Think')
  const key = cat.charAt(0).toUpperCase() + cat.slice(1)
  return t(`agent.workbenchCategory${key}`)
}

function categoryPillLabel(cat) {
  if (cat === 'think') {
    const n = props.block.counts?.think || 0
    return tWithFallback('agent.workbenchThink', `思考 ${n}`, `Think ${n}`, { n })
  }
  const keys = {
    all: 'agent.workbenchAll',
    read: 'agent.workbenchRead',
    edit: 'agent.workbenchEdit',
    cmd: 'agent.workbenchCmd',
    other: 'agent.workbenchOther',
  }
  return t(keys[cat], { n: props.block.counts?.[cat] || 0 })
}

function toolDisplayLabel(meta) {
  if (meta?.overrideLabel) return meta.overrideLabel
  if (meta?.labelKey) return t(meta.labelKey)
  return meta?.label || ''
}

function openDirectory() {
  drawerOpen.value = true
  manuallyCollapsed.value = false
  selectedStepId.value = null
  userPinnedStepId.value = null
  scrollActiveStepIntoView()
}

function closeWorkbench() {
  const returnToLiveStage = Boolean((props.block.isGroupLive || props.block.pendingStep) && drawerOpen.value)
  drawerOpen.value = false
  manuallyCollapsed.value = !returnToLiveStage
  selectedStepId.value = null
  userPinnedStepId.value = null
  category.value = 'all'
}

function handleHeaderClick() {
  if (props.block.isGroupLive || props.block.pendingStep) {
    if (drawerOpen.value) closeWorkbench()
    else openDirectory()
    return
  }
  if (view.value.directoryVisible) closeWorkbench()
  else openDirectory()
}

function toggleCategory(nextCategory) {
  if (drawerOpen.value && category.value === nextCategory) {
    closeWorkbench()
    return
  }
  category.value = nextCategory
  drawerOpen.value = true
  manuallyCollapsed.value = false
  selectedStepId.value = null
  userPinnedStepId.value = null
  scrollActiveStepIntoView()
}

function selectStep(step) {
  if (props.block.pendingStep && step.id !== props.block.pendingStep.id) return
  selectedStepId.value = step.id
  if (props.block.isGroupLive && step.id !== props.block.latestStep.id) {
    userPinnedStepId.value = step.id
  } else {
    userPinnedStepId.value = null
  }
}

function resumeLatest() {
  userPinnedStepId.value = null
  selectedStepId.value = null
  category.value = 'all'
  manuallyCollapsed.value = false
  scrollActiveStepIntoView()
}

function toggleSortOrder() {
  const toolWorkbenchSortOrder = appPrefs.toolWorkbenchSortOrder === 'desc' ? 'asc' : 'desc'
  void appPrefs.updatePreferences({ toolWorkbenchSortOrder })
  scrollActiveStepIntoView()
}

function openInDocument(step) {
  if (!step?.openPath) return
  window.electronAPI?.openMdWin?.({
    filePath: step.openPath,
    content: step.msg?.readContent || '',
    source: 'agent-file-link',
  })
}

function revealStep(messageId) {
  const normalizedId = String(messageId ?? '')
  const step = props.block.steps.find(candidate => candidate.id === normalizedId)
  if (!step) return false
  drawerOpen.value = true
  manuallyCollapsed.value = false
  category.value = 'all'
  selectedStepId.value = step.id
  userPinnedStepId.value = props.block.isGroupLive && step.id !== props.block.latestStep.id ? step.id : null
  scrollActiveStepIntoView()
  return true
}

defineExpose({ revealStep })

async function scrollActiveStepIntoView() {
  await nextTick()
  const list = stepListRef.value
  const activeId = view.value.activeStep?.id
  if (!list || !activeId) return
  const active = [...list.querySelectorAll('[data-step-id]')].find(el => el.dataset.stepId === activeId)
  if (!active) return
  const top = active.offsetTop - list.offsetTop
  const bottom = top + active.offsetHeight
  if (top < list.scrollTop) list.scrollTop = top
  else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight
}

watch(() => props.block.pendingStep?.id, (pendingId) => {
  if (!pendingId) return
  manuallyCollapsed.value = false
  selectedStepId.value = null
  userPinnedStepId.value = null
  category.value = 'all'
  scrollActiveStepIntoView()
})

watch(() => view.value.activeStep?.id, () => {
  if (drawerOpen.value) scrollActiveStepIntoView()
})
</script>

<style scoped>
.tool-workbench {
  --wb-border: var(--cc-tool-border, var(--cc-border));
  position: relative;
  box-sizing: border-box;
  margin: 2px 0 2px 31px;
  width: calc(100% - 31px);
  max-width: 960px;
  overflow: hidden;
  border: 1px solid var(--wb-border);
  border-radius: 7px;
  background: var(--cc-bg-tertiary);
  color: var(--cc-text);
  transition: border-color 0.16s ease;
}
.tool-workbench::before {
  content: '';
  position: absolute;
  z-index: 2;
  left: 0;
  top: 0;
  bottom: 0;
  width: 3px;
  background: var(--cc-tool-done, var(--cc-success));
  pointer-events: none;
}
.tool-workbench.is-live { border-color: color-mix(in srgb, var(--cc-primary) 58%, var(--cc-border)); }
.tool-workbench.is-live::before { background: var(--cc-primary); }
.tool-workbench.is-pending { border-color: var(--cc-attention); }
.tool-workbench.is-pending::before,
.tool-workbench.has-error::before { background: var(--cc-attention); }
.tool-workbench.has-error { border-color: color-mix(in srgb, var(--cc-attention) 58%, var(--cc-border)); }

.wb-head {
  min-height: 30px;
  padding: 4px 10px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  background: color-mix(in srgb, var(--cc-bg-code-deep) 48%, var(--cc-bg-tertiary));
  border-bottom: 1px solid transparent;
  font-size: 11.5px;
  cursor: pointer;
}
.has-stage .wb-head { border-bottom-color: var(--cc-border); }
.wb-head-left,
.wb-head-right,
.wb-cat-pills {
  display: flex;
  align-items: center;
  gap: 6px;
}
.wb-head-left { min-width: 0; overflow-x: auto; scrollbar-width: none; }
.wb-head-left::-webkit-scrollbar { display: none; }
.wb-head-right { flex-shrink: 0; margin-left: auto; }
.wb-cat-pills { flex-wrap: nowrap; }
.wb-summary-title { flex-shrink: 0; font-size: 11.5px; font-weight: 600; white-space: nowrap; }
.wb-summary-title.is-single {
  flex-shrink: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.wb-summary-tool-icon { flex-shrink: 0; color: var(--cc-tool-label); }
.wb-status-dot {
  width: 8px;
  height: 8px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--cc-success);
}
.wb-status-dot.is-running,
.wb-status-dot.is-pending { animation: wb-opacity-pulse 1.2s ease-in-out infinite; }
.wb-status-dot.is-running { background: var(--cc-primary); }
.wb-status-dot.is-pending,
.wb-status-dot.is-warning { background: var(--cc-attention); }
@keyframes wb-opacity-pulse {
  0%, 100% { opacity: 0.35; }
  50% { opacity: 1; }
}

.wb-cat-pill,
.wb-mini-btn,
.wb-sort-toggle,
.wb-open-doc {
  border: 1px solid transparent;
  font: inherit;
  cursor: pointer;
  white-space: nowrap;
}
.wb-cat-pill {
  min-height: 20px;
  padding: 0 7px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border-color: var(--cc-border);
  border-radius: 999px;
  background: var(--cc-bg-tertiary);
  color: var(--cc-text-muted);
  font-size: 10.5px;
}
.wb-cat-pill:hover,
.wb-cat-pill.active {
  border-color: var(--cc-primary);
  background: color-mix(in srgb, var(--cc-primary) 13%, var(--cc-bg-tertiary));
  color: var(--cc-primary);
}
.wb-cat-pill:disabled { cursor: default; opacity: 0.45; }
.wb-cat-pill:disabled:hover {
  border-color: var(--cc-border);
  background: var(--cc-bg-tertiary);
  color: var(--cc-text-muted);
}
.wb-diff-total,
.wb-step-diff {
  color: var(--cc-success);
  font-family: var(--mc-code-font-family, 'Cascadia Code', Consolas, monospace);
  font-size: 10px;
}
.wb-mini-btn {
  padding: 3px 6px;
  border-radius: 5px;
  background: transparent;
  color: var(--cc-text-muted);
  font-size: 10.5px;
}
.wb-mini-btn:hover,
.wb-mini-btn.wb-follow-live {
  border-color: var(--cc-border);
  background: var(--cc-bg-hover);
  color: var(--cc-primary);
}

.wb-single-stage { max-height: 300px; overflow: auto; background: var(--cc-bg-code-deep); }
.wb-split-drawer { display: flex; height: 260px; min-height: 210px; max-height: 300px; background: var(--cc-bg-code-deep); }
.wb-split-nav {
  width: 225px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--cc-border);
  background: var(--cc-bg-tertiary);
  overflow: hidden;
}
.wb-nav-toolbar {
  position: sticky;
  top: 0;
  z-index: 1;
  height: 28px;
  flex-shrink: 0;
  padding: 0 6px 0 9px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 5px;
  border-bottom: 1px solid var(--cc-border);
  background: var(--cc-bg-tertiary);
}
.wb-nav-count { color: var(--cc-text-dim); font-size: 10px; white-space: nowrap; }
.wb-sort-toggle {
  padding: 2px 5px;
  border-radius: 4px;
  background: transparent;
  color: var(--cc-primary);
  font-size: 10px;
}
.wb-sort-toggle:hover,
.wb-open-doc:hover { background: var(--cc-bg-hover); }
.wb-step-list { flex: 1; min-height: 0; overflow-y: auto; padding: 4px; }
.wb-step-item {
  width: 100%;
  min-height: 29px;
  padding: 4px 6px;
  display: flex;
  align-items: center;
  gap: 5px;
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: var(--cc-text-muted);
  font: inherit;
  font-size: 10.5px;
  text-align: left;
  cursor: pointer;
}
.wb-step-item:hover { background: var(--cc-bg-hover); color: var(--cc-text); }
.wb-step-item.active {
  border-color: var(--cc-primary);
  background: color-mix(in srgb, var(--cc-primary) 14%, var(--cc-bg-tertiary));
  color: var(--cc-text);
}
.wb-step-number,
.wb-stage-number {
  flex-shrink: 0;
  color: var(--cc-text-dim);
  font-family: var(--mc-code-font-family, 'Cascadia Code', Consolas, monospace);
  font-size: 10px;
}
.wb-step-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wb-step-diff { flex-shrink: 0; }
.wb-step-diff.has-deleted { color: var(--cc-tool-color-edit, #a78bfa); }
.wb-step-status { width: 6px; height: 6px; flex-shrink: 0; border-radius: 50%; background: var(--cc-success); }
.wb-step-status.is-running,
.wb-step-status.is-pending { animation: wb-opacity-pulse 1s ease-in-out infinite; }
.wb-step-status.is-running { background: var(--cc-primary); }
.wb-step-status.is-pending { background: var(--cc-attention); }
.wb-step-status.is-error,
.wb-step-status.is-denied { background: var(--cc-error, var(--cc-attention)); }

.wb-split-main { flex: 1; min-width: 0; overflow-y: auto; }
.wb-stage-meta {
  min-height: 31px;
  padding: 5px 10px;
  display: flex;
  align-items: center;
  gap: 6px;
  border-bottom: 1px solid var(--cc-border);
  color: var(--cc-text-muted);
  font-size: 10.5px;
}
.wb-stage-tool { flex-shrink: 0; color: var(--cc-text); }
.wb-stage-path {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--cc-tool-label);
  font-family: var(--mc-code-font-family, 'Cascadia Code', Consolas, monospace);
}
.wb-open-doc {
  flex-shrink: 0;
  padding: 2px 5px;
  border-radius: 4px;
  background: transparent;
  color: var(--cc-link, var(--cc-primary));
  font-size: 10px;
}
.wb-stage-content { min-width: 0; }
.wb-single-stage .wb-stage-content { padding: 0 10px 10px; }
.wb-split-main .wb-stage-content { padding: 0 10px 10px; }

.wb-cat-pill:focus-visible,
.wb-mini-btn:focus-visible,
.wb-sort-toggle:focus-visible,
.wb-open-doc:focus-visible,
.wb-step-item:focus-visible {
  outline: 2px solid var(--cc-primary);
  outline-offset: -1px;
}

@media (max-width: 640px) {
  .wb-split-nav { width: 205px; }
  .wb-summary-title { max-width: 180px; overflow: hidden; text-overflow: ellipsis; }
}

@media (prefers-reduced-motion: reduce) {
  .wb-status-dot,
  .wb-step-status { animation: none !important; }
}
</style>
