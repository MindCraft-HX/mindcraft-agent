<template>
  <div ref="rootRef" class="codehub-wrap" :class="themeClass" tabindex="-1">
    <!-- ===== 统一 Tab 栏 ===== -->
    <div class="codehub-unified-tabs" v-if="tabPresentation === 'internal' && indexRestored && unifiedTabs.length > 0">
      <div class="codehub-tab-strip">
        <div class="codehub-tab-track">
          <div
            v-for="(tab, idx) in unifiedTabs"
            :key="tab.id"
            class="codehub-tab"
            :class="{
              active: tab.id === activeTabId,
              'task-done': tab.hasDoneNotification && tab.id !== activeTabId,
              'session-running': tab.runningCount > 0,
              'session-pending': tab.hasPendingTool,
              'drag-over': dragOverTabIdx === idx,
              dragging: dragTabIdx === idx,
            }"
            draggable="true"
            @click="activateTab(tab)"
            @contextmenu.prevent="openContextMenu($event, tab)"
            @dragstart="onDragStart($event, idx)"
            @dragover.prevent="onDragOver($event, idx)"
            @dragleave="onDragLeave"
            @dragend="onDragEnd($event)"
            @drop="onDrop($event, idx)"
            :title="tab.cwd || $t('codehub.noFolder')"
          >
            <span class="codehub-tab-agent-icon" :class="tab.iconClass" :style="tab.iconStyle"></span>
            <span class="codehub-tab-name">
              <span v-if="tab.runningCount === 1" class="running-dot" :title="$t('codehub.running')"></span>
              <span v-else-if="tab.runningCount >= 2" class="running-badge" :title="$t('codehub.sessionsRunning', { n: tab.runningCount })">{{ tab.runningCount }}</span>
              <span v-else-if="tab.hasPendingTool" class="pending-dot" :title="$t('codehub.waitingUser')"></span>
              <span v-else-if="tab.hasDoneNotification && tab.id !== activeTabId" class="done-dot"></span>
              {{ tab.name }}
            </span>
            <button class="codehub-tab-close" type="button" @click.stop="closeTab(tab)" :title="$t('codehub.close')">×</button>
          </div>
        </div>
        <button class="codehub-tab-add" type="button" @click="openAgentPicker('user')" :title="$t('codehub.newTab')">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M8 2a.5.5 0 01.5.5v5h5a.5.5 0 010 1h-5v5a.5.5 0 01-1 0v-5h-5a.5.5 0 010-1h5v-5A.5.5 0 018 2z"/></svg>
        </button>
      </div>
      <div class="codehub-window-spacer" aria-hidden="true"></div>
    </div>

    <!-- ===== Context Menu ===== -->
    <div
      v-if="ctxMenu.visible"
      class="codehub-ctx-menu"
      :style="{ top: ctxMenu.y + 'px', left: ctxMenu.x + 'px' }"
    >
      <div class="codehub-ctx-item" @click="ctxCloseThis">
        <span class="codehub-ctx-icon">✕</span> {{ $t('codehub.closeTab') }}
      </div>
      <div class="codehub-ctx-item" @click="ctxCloseAll">
        <span class="codehub-ctx-icon">✖</span> {{ $t('codehub.closeAllTabs') }}
      </div>
    </div>

    <!-- ===== 内容区：始终渲染 Agent 组件 ===== -->
    <div class="codehub-content">
      <div v-if="!indexRestored" class="codehub-init-overlay">
        <div class="codehub-init-card">
          <div class="codehub-init-spinner"></div>
          <div class="codehub-init-title">{{ $t('agent.restoringSession') }}</div>
          <div class="codehub-init-sub">{{ $t('agent.restoringSessionHint') }}</div>
        </div>
      </div>
      <template v-for="agent in agents" :key="agent.key">
        <component
          v-if="mountedMap[agent.key]"
          v-show="activeAgent === agent.key"
          :is="agent.component"
          :ref="(el) => { if (el) panelRefs[agent.key] = el }"
        />
      </template>

      <!-- 局部空状态：只在内容区显示 -->
      <div v-if="showEmptyOverlay" class="codehub-empty-overlay">
        <div class="codehub-empty">
          <div class="codehub-empty-icon mindcraft-flow-win-iconfont icon-mindcraft-claude1"></div>
          <div class="codehub-empty-title">{{ $t('codehub.title') }}</div>
          <div class="codehub-empty-sub">{{ $t('codehub.selectHint') }}</div>
          <button class="codehub-empty-btn" @click="openAgentPicker('user')">{{ $t('codehub.selectAgentBtn') }}</button>
        </div>
      </div>
    </div>

    <!-- ===== 项目启动器：最近与常用项目（按目录秒开）+ 打开新文件夹 / 新建项目 ===== -->
    <div v-if="showAgentPicker" class="codehub-picker-local" @click.self="closeAgentPicker">
      <div
        class="codehub-picker-card"
        :class="themeClass"
        role="dialog"
        aria-modal="true"
        :aria-label="$t('codehub.selectAgent')"
        tabindex="-1"
        @click.stop
        @keydown.esc.stop="closeAgentPicker"
      >
        <div class="codehub-picker-head">
          <div class="codehub-picker-title">{{ $t('codehub.selectAgent') }}</div>
          <button v-if="unifiedTabs.length > 0" class="codehub-picker-close" type="button" @click="closeAgentPicker">×</button>
        </div>
        <div class="codehub-picker-body">
          <!-- 上半区：最近与常用项目（置顶优先；每行右侧 4 家智能体一键直达 / 免选目录直开） -->
          <section
            v-if="recentWorkspaces.length > 0"
            class="codehub-picker-recent"
            data-testid="codehub-recent-projects"
          >
            <div class="codehub-picker-section-head">
              <span class="codehub-picker-section-title">{{ recentProjectsTitle }}</span>
              <div class="codehub-picker-search">
                <svg class="codehub-picker-search-icon" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5 14 14"/></svg>
                <input
                  ref="recentSearchRef"
                  v-model="recentQuery"
                  class="codehub-picker-search-input"
                  type="text"
                  data-testid="codehub-recent-search"
                  :placeholder="searchRecentProjectsPlaceholder"
                  autocomplete="off"
                  spellcheck="false"
                  @keydown.esc.stop="onRecentSearchEsc"
                >
                <button
                  v-if="recentQuery"
                  class="codehub-picker-search-clear"
                  type="button"
                  :title="$t('chat.clearShort')"
                  :aria-label="$t('chat.clearShort')"
                  @click="recentQuery = ''"
                >×</button>
              </div>
            </div>
            <div class="codehub-picker-recent-list">
              <div
                v-for="item in filteredRecentProjects"
                :key="item.key"
                class="codehub-recent-item"
                :class="{ 'is-pinned': item.pinned, 'is-open': item.open }"
                :title="item.cwd"
                @click="openRecentProject(item, defaultAgentForRecent(item))"
              >
                <button
                  class="codehub-recent-pin"
                  :class="{ 'is-pinned': item.pinned }"
                  type="button"
                  :title="item.pinned ? unpinProjectLabel : pinProjectLabel"
                  :aria-pressed="item.pinned ? 'true' : 'false'"
                  @click.stop="toggleRecentPin(item)"
                >📌</button>
                <div class="codehub-recent-info">
                  <div class="codehub-recent-name">{{ item.name }}</div>
                  <div class="codehub-recent-path">{{ compactParentDir(item.cwd) }}</div>
                </div>
                <div class="codehub-recent-agents">
                  <button
                    v-for="agent in agents"
                    :key="agent.key"
                    class="codehub-recent-agent"
                    :class="{ 'is-open': Boolean(item.openByAgent[agent.key]) }"
                    type="button"
                    data-testid="recent-project-agent-btn"
                    :data-agent="agent.key"
                    :title="recentAgentTitle(item, agent)"
                    @click.stop="openRecentProject(item, agent.key)"
                  >
                    <span :class="agent.iconClass" :style="agent.iconStyle" aria-hidden="true"></span>
                    <span v-if="item.openByAgent[agent.key]" class="codehub-recent-agent-dot" aria-hidden="true"></span>
                  </button>
                </div>
                <button
                  class="codehub-recent-remove"
                  type="button"
                  :title="removeRecentProjectLabel"
                  @click.stop="removeRecentProject(item)"
                >×</button>
              </div>
              <div v-if="!filteredRecentProjects.length" class="codehub-recent-empty">{{ noMatchingProjectsLabel }}</div>
            </div>
          </section>
          <!-- 下半区：打开新文件夹 / 新建项目（2 × 2 智能体网格，沿用原新建项目链路） -->
          <section class="codehub-picker-new">
            <div class="codehub-picker-section-title">{{ newFolderSectionLabel }}</div>
            <div class="codehub-picker-grid">
              <div
                v-for="agent in agents"
                :key="agent.key"
                class="codehub-picker-option"
                role="button"
                tabindex="0"
                @click="onAgentSelected(agent.key)"
                @keydown.enter="onAgentSelected(agent.key)"
              >
                <div class="picker-option-icon">
                  <div :class="agent.iconClass" :style="agent.iconStyle"></div>
                </div>
                <div class="picker-option-info">
                  <div class="picker-option-name">{{ agent.name }}</div>
                  <div class="picker-option-desc">{{ $t(agent.descriptionKey) }}</div>
                </div>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
    <SharedSettings v-if="!hostOpenSharedSettings" ref="sharedSettingsRef" />
  </div>
</template>

<script setup>
defineOptions({ name: 'codeHub' })

const props = defineProps({
  tabPresentation: {
    type: String,
    default: 'internal',
    validator: value => value === 'internal' || value === 'external',
  },
  surfaceState: {
    type: Object,
    default: () => ({ visible: true, active: true, groupId: 'route' }),
  },
})

import { ref, shallowRef, computed, watch, watchEffect, onMounted, onUnmounted, nextTick, reactive, provide, inject } from 'vue'
import { useRoute } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { useClaudeThemeStore } from '../../stores/claudeTheme.js'
import SharedSettings from './SharedSettings.vue'
import { normalizeRequestedAgent, pickInitialCodeHubTab } from './agentRoutePreference.mjs'
import { readCodeHubPanelActiveProjectId, resolveCodeHubSyncedTabId } from './activeTabSync.mjs'
import { orderCodeHubTabs, reconcileCodeHubTabOrder } from './tabOrder.mjs'
import {
  filterRecentWorkspaces,
  mergeRecentWorkspaceLists,
  mergeRecentWorkspacesFromHomeProjects,
  mergeRecentWorkspacesFromTabs,
  normalizeRecentWorkspaces,
  normalizeWorkspaceCwdKey,
  projectRecentWorkspacesWithOpenState,
  removeRecentWorkspace,
  togglePinRecentWorkspace,
  upsertRecentWorkspace,
} from './recentWorkspaces.mjs'
import { useSessionIndex } from './useSessionIndex.mjs'
import { computeCodeHubRunningCount, createOrchestrationWakeTracker } from './runningState.mjs'
import { shouldAutoShowAgentPicker } from './agentPickerPrompt.mjs'
import { useAgentRegistry } from '../../registry/useAgentRegistry.js'
import {
  getActiveProjectApi,
  getOrchestrateEnsureSessionApi,
  getActiveRunsApi,
} from '../agentCommon/runtime/providerCapabilities.mjs'
import { useKeyboardShortcuts } from '../../composables/useKeyboardShortcuts.js'
import { perfStart } from '../agentCommon/utils/rendererPerfProbe.mjs'
import { startActivation, getActivationId } from '../agentCommon/utils/activationContext.js'
import { createAgentWorkbenchAdapter } from '../../workbench/agentAdapter.mjs'
import { normalizeSurfaceState } from '../../workbench/surfaceState.mjs'
import { createInputDockShell, inputDockAnchorId } from '../../workbench/inputDockShell.mjs'

const emit = defineEmits(['update-agent-sidebar-mode'])

const claudeTheme = useClaudeThemeStore()
const route = useRoute()
const themeClass = computed(() => `cc-theme-${claudeTheme.theme}`)
const tabPresentation = computed(() => props.tabPresentation)
const normalizedSurfaceState = computed(() => normalizeSurfaceState(props.surfaceState))
const isSurfaceActive = computed(() => normalizedSurfaceState.value.active)
const rootRef = ref(null)
let workbenchAdapter = null

const { agents, agentKeys, getAgentMeta, isRegistered, createMountedMap } = useAgentRegistry()

const panelRefs = reactive({})
const sharedSettingsRef = ref(null)
const hostOpenSharedSettings = inject('hostOpenSharedSettings', null)
const showAgentPicker = ref(false)
const agentPickerOpenReason = ref(null)
const activeTabId = ref(null)
const tabOrder = ref(loadTabOrder())
const { register } = useKeyboardShortcuts()
const _shortcutUnregisters = []
import { log as debugLog } from '../agentCommon/utils/rendererDebug.mjs'
const CODEHUB_TAB_DEBUG = (() => {
  if (typeof window !== 'undefined' && window.__MCPF_DEBUG__?.codehubTabs) return true
  if (typeof localStorage !== 'undefined' && localStorage.getItem('mcpf_debug')?.includes('codehubTabs')) return true
  return false
})()
let lastTabDebugSignature = ''

function tabDebugSnapshot(extra = {}) {
  const mounted = Object.fromEntries(Object.keys(mountedMap).map(key => [key, Boolean(mountedMap[key])]))
  const panelState = Object.fromEntries(agentKeys.value.map(key => {
    const panel = panelRefs[key]
    return [key, {
      hasPanel: Boolean(panel),
      ready: isPanelReady(panel),
      activeProjectId: readCodeHubPanelActiveProjectId(panel),
      projectTabs: Array.isArray(panel?.projectTabData) ? panel.projectTabData.length : null,
    }]
  }))
  return {
    indexRestored: indexRestored.value,
    indexReady: sessionIndex.indexReady.value,
    indexWarnings: sessionIndex.loadWarnings.value,
    activeTabId: activeTabId.value,
    activeAgent: activeAgent.value,
    tabIds: unifiedTabs.value.map(t => t.id),
    tabOrder: [...tabOrder.value],
    mounted,
    panelState,
    ...extra,
  }
}

function debugCodeHubTabs(event, extra = {}, { force = false } = {}) {
  if (!CODEHUB_TAB_DEBUG) return
  const snapshot = tabDebugSnapshot(extra)
  const signature = JSON.stringify({
    event,
    indexRestored: snapshot.indexRestored,
    activeTabId: snapshot.activeTabId,
    tabIds: snapshot.tabIds,
    tabOrder: snapshot.tabOrder,
    mounted: snapshot.mounted,
    panelState: snapshot.panelState,
  })
  if (!force && signature === lastTabDebugSignature) return
  lastTabDebugSignature = signature
  debugLog('codehubTabs', event, snapshot)
}

function loadTabOrder() {
  try {
    const raw = localStorage.getItem('codehub_tab_order')
    return raw ? JSON.parse(raw) : []
  } catch { return [] }
}

function saveTabOrder() {
  localStorage.setItem('codehub_tab_order', JSON.stringify(tabOrder.value))
}

function openAgentPicker(reason = 'user') {
  agentPickerOpenReason.value = reason
  // 每次打开都从空搜索开始；顺带把已打开项目与首页磁盘会话历史并入「最近与常用项目」，
  // 升级后第一次点 "+" 就能看到本机近期跑过的全部项目
  recentQuery.value = ''
  showAgentPicker.value = true
  syncRecentWorkspacesFromTabs()
  void mergeRecentWorkspacesFromDiskHistory()
  nextTick(() => recentSearchRef.value?.focus?.())
}

function closeAgentPicker() {
  agentPickerOpenReason.value = null
  showAgentPicker.value = false
}

function restoreHints() {
  return {
    savedTabId: localStorage.getItem('codehub_active_tab') || '',
    requestedAgent: normalizeRequestedAgent(route.query?.agent),
    requestedProjectId: route.query?.projectId || '',
    tabOrder: tabOrder.value,
  }
}

function maybeAutoOpenAgentPicker() {
  if (shouldAutoShowAgentPicker({
    tabs: unifiedTabs.value,
    ...restoreHints(),
  })) {
    openAgentPicker('auto-empty')
    return
  }
  if (agentPickerOpenReason.value === 'auto-empty') closeAgentPicker()
}

// SessionIndex owns tab discovery; provider panels mount only for the active agent.
const mountedMap = reactive(createMountedMap([]))

// T184: SessionIndex — passive lightweight index from panel-state + session-registry.
// Decouples tab existence from provider panel readiness.
// projectTabData from mounted panels is pushed as runtime patches only.
const sessionIndex = useSessionIndex({
  agentKeys,
  getAgentMeta,
  tabOrder,
})

const ctxMenu = reactive({ visible: false, x: 0, y: 0, tab: null })

// ── TAB 拖拽排序 ──
const dragTabIdx = ref(-1)
const dragOverTabIdx = ref(-1)

function onDragStart(e, index) {
  dragTabIdx.value = index
  e.dataTransfer.effectAllowed = 'move'
  e.dataTransfer.setData('text/plain', String(index))
  if (e.target) e.target.style.opacity = '0.45'
}

function onDragOver(e, index) {
  e.preventDefault()
  e.dataTransfer.dropEffect = 'move'
  dragOverTabIdx.value = index
}

function onDragLeave() {
  dragOverTabIdx.value = -1
}

function onDragEnd(e) {
  if (e.target) e.target.style.opacity = ''
  dragTabIdx.value = -1
  dragOverTabIdx.value = -1
}

function onDrop(e, toIndex) {
  e.preventDefault()
  const fromIndex = dragTabIdx.value
  if (e.target) e.target.style.opacity = ''
  dragTabIdx.value = -1
  dragOverTabIdx.value = -1
  if (fromIndex < 0 || fromIndex === toIndex) return
  reorderUnifiedTab(fromIndex, toIndex)
}

// SessionIndex is the sole tab-set authority. Provider panels only patch
// runtime fields after mount; localStorage may order/select but never add tabs.
const unifiedTabs = computed(() => sessionIndex.orderedTabs.value)

const activeAgent = computed(() => {
  const tab = unifiedTabs.value.find(t => t.id === activeTabId.value)
  return tab?.agentType || 'claudeCode'
})

const showEmptyOverlay = computed(() => {
  return indexRestored.value && unifiedTabs.value.length === 0
})

// ── 激活 Tab（核心：同步 activeTabId + 调用 switchProject）──
function activateTab(tab, preferredChat = null) {
  const stop = perfStart('codehub.activateTab')
  const activationId = startActivation(
    tab?.agentType || '?',
    tab?.projectId || '?',
    preferredChat?.id ?? preferredChat?.chatId ?? ''
  )
  debugCodeHubTabs('activateTab:start', { tabId: tab?.id, preferredChat, activationId }, { force: true })

  // Phase 2: 取消上一 panel 的 scheduled refresh（跨 agent 快速切换）
  const prevAgent = activeAgent.value
  if (prevAgent) {
    getPanel(prevAgent)?.cancelScheduledRefresh?.()
  }

  activeTabId.value = tab.id
  sessionIndex.clearTabDoneNotification(tab.id)
  localStorage.setItem('codehub_active_tab', tab.id)
  // 编排路由登记必须跟随实际激活动作同步发生；仅 watch 派生 key 时，
  // Codex 目标窗口在恢复/切换时序下可能一直没有登记，程序化事件便落回旧兜底窗口。
  noteActiveOrchestratorProject(tab)

  // 如果 Agent 尚未挂载，先挂载，下一帧再切换
  if (!mountedMap[tab.agentType]) {
    mountedMap[tab.agentType] = true
    nextTick(() => { doSwitchProject(tab, preferredChat); stop({ activationId }) })
    return
  }
  doSwitchProject(tab, preferredChat)
  stop({ activationId })
}

function createWorkbenchAdapter() {
  if (workbenchAdapter) return workbenchAdapter
  workbenchAdapter = createAgentWorkbenchAdapter({
    // adapter 快照只投影轻量字段；这里补上智能体显示名（agentName），供顶栏收纳浮层提示
    getTabs: () => unifiedTabs.value.map(tab => ({
      ...tab,
      agentName: getAgentMeta(tab.agentType)?.name || '',
    })),
    getActiveProject: () => activeTabId.value,
    activateProject(projectId, target) {
      const tab = unifiedTabs.value.find(item => item.id === projectId || String(item.projectId) === String(projectId))
      if (tab) activateTab(tab, target?.chatId || target?.sessionId ? target : null)
    },
    closeProject(projectId) {
      const tab = unifiedTabs.value.find(item => item.id === projectId || String(item.projectId) === String(projectId))
      if (!tab) return false
      return closeTab(tab)
    },
    reorderProjects: reorderUnifiedTab,
    createProject: createProjectForAgent,
    showAgentPicker: () => openAgentPicker('user'),
    // 顶栏右键菜单的可选端口：按目录秒开 / 收起闲置项目 / 已注册智能体轻量清单
    openProjectInAgent: openWorkspaceInAgent,
    closeIdleProjects: closeIdleTabs,
    getRegisteredAgents: () => agents.value.map(({ key, name, iconClass, iconStyle }) => ({ key, name, iconClass, iconStyle })),
    getSurfaceState: () => normalizedSurfaceState.value,
    getInputDock: () => ({
      mode: inputDock.getMode(),
      activeAnchorId: inputDock.getActiveAnchor()?.anchorId || null,
    }),
    setInputDockMode: mode => inputDock.setMode(mode),
    getPickerOpen: () => showAgentPicker.value,
    focus: () => rootRef.value?.focus?.(),
  })
  return workbenchAdapter
}

defineExpose({ createWorkbenchAdapter })

// 边界19：项目 tab 的后台状态（审批等待 hasPendingTool/任务完成
// hasDoneNotification/运行数/激活项目）变化必须实时发布到组合 strip——
// 此前只有 adapter.activate() 内 publish，后台变化永不发布，strip 快照
// 停在订阅时的初始值（审批等待的琥珀提示在 workbench strip 上失效，
// 模块内 Ctrl+Tab 切项目后 strip 高亮也不跟随）。useSessionIndex.orderedTabs
// 在任一摘要字段变更时已返回新数组引用，无需 deep 遍历；adapter 内部 shallowEqual 去重
watch(
  [() => unifiedTabs.value, activeTabId],
  () => workbenchAdapter?.publish(),
)
// T4：picker 开合进入 adapter 快照（host 终端 dock 的 occlusion 因子）
watch(showAgentPicker, () => workbenchAdapter?.publish())

function doSwitchProject(tab, preferredChat = null) {
  const stop = perfStart('codehub.doSwitchProject')
  const activationId = getActivationId()
  const panel = getPanel(tab.agentType)
  if (!panel || !isPanelReady(panel)) {
    pendingSwitch = { tab, preferredChat }
    debugCodeHubTabs('switchProject:panel-not-ready', {
      tabId: tab?.id,
      agentType: tab?.agentType,
      hasPanel: Boolean(panel),
    }, { force: true })
    stop({ activationId })
    return
  }
  debugCodeHubTabs('switchProject:start', {
    tabId: tab?.id,
    projectId: tab?.projectId,
    agentType: tab?.agentType,
    preferredChat,
    activationId,
  }, { force: true })
  panel.switchProject(tab.projectId, preferredChat)
  // T182: 切 tab 不再触发自动扫描。排序由发送即时排序 + agent done 排序驱动。
  stop({ activationId })
}

// 从 route query 提取期望激活的会话（来自首页项目条目点击）
function preferredChatFromQuery() {
  const chatId = route.query?.chatId
  const sessionId = route.query?.sessionId
  if (chatId == null && !sessionId) return null
  return { chatId: chatId ?? null, sessionId: sessionId || null }
}

// ── 恢复上次激活的 Tab ──
function restoreActiveTab() {
  const tabs = unifiedTabs.value
  if (!tabs.length) {
    debugCodeHubTabs('restoreActiveTab:empty', {}, { force: true })
    maybeAutoOpenAgentPicker()
    return
  }

  const saved = localStorage.getItem('codehub_active_tab')
  const requestedAgent = normalizeRequestedAgent(route.query?.agent)
  const requestedProjectId = route.query?.projectId || ''

  // 优先匹配 query 指定的 projectId + agent 组合
  if (requestedProjectId && requestedAgent) {
    const exact = tabs.find(t => t.agentType === requestedAgent && String(t.projectId) === String(requestedProjectId))
    if (exact) {
      debugCodeHubTabs('restoreActiveTab:query-exact', { tabId: exact.id }, { force: true })
      activateTab(exact, preferredChatFromQuery())
      return
    }
  }
  if (requestedProjectId) {
    const byProject = tabs.find(t => String(t.projectId) === String(requestedProjectId))
    if (byProject) {
      debugCodeHubTabs('restoreActiveTab:query-project', { tabId: byProject.id }, { force: true })
      activateTab(byProject, preferredChatFromQuery())
      return
    }
  }

  const match = pickInitialCodeHubTab({
    tabs,
    savedTabId: saved,
    requestedAgent,
  })

  if (match) {
    debugCodeHubTabs('restoreActiveTab:matched', { tabId: match.id, saved, requestedAgent }, { force: true })
    activateTab(match)
  } else {
    debugCodeHubTabs('restoreActiveTab:fallback-last', { tabId: tabs[tabs.length - 1]?.id, saved, requestedAgent }, { force: true })
    activateTab(tabs[tabs.length - 1])
  }
}

// 获取已挂载 Agent 的 panel ref（通过 Registry 动态查找）
function getPanel(agentType) {
  return panelRefs[agentType] || null
}

// ── 初始化：T184 SessionIndex — load index first, then wait for panels to patch runtime ──
const indexRestored = ref(false)

// 编排目标窗口只认用户实际激活的 agent 项目；后台恢复/扫描不登记，避免另一个
// 窗口的同名项目抢走路由。watch 的 key 只含 agent+cwd，运行状态变化不会重复 IPC。
const activeOrchestratorProjectKey = computed(() => {
  if (!indexRestored.value) return ''
  const tab = unifiedTabs.value.find(item => item.id === activeTabId.value)
  return tab?.cwd ? `${tab.agentType}\n${tab.cwd}` : ''
})
function noteActiveOrchestratorProject(tab) {
  if (!indexRestored.value || !tab?.cwd) return
  const api = window.electronAPI
  // 是否登记、登记到哪个 API 均由注册项声明；显式 false 与未知 agent 都不调用。
  const apiName = getActiveProjectApi(tab.agentType)
  const notify = apiName ? api?.[apiName] : null
  try {
    const pending = notify?.(tab.cwd)
    pending?.catch?.(() => {})
  } catch (_) { /* 路由登记失败不影响项目切换 */ }
}
watch(activeOrchestratorProjectKey, () => {
  const tab = unifiedTabs.value.find(item => item.id === activeTabId.value)
  noteActiveOrchestratorProject(tab)
})
let _panelWatchCleanups = []
let _orchestrationWakeCleanups = []
let pendingSwitch = null
let pendingCreateAgent = null
let pendingOpenWorkspace = null // { agentKey, cwd }：速开启动器在面板未就绪时挂起，就绪瞬间自动直开

function isPanelReady(panel) {
  const ready = panel?.ready
  return Boolean(ready?.value ?? ready)
}

const orchestrationWake = createOrchestrationWakeTracker({
  canMountAgent: (agentKey) => Boolean(agents.value.find(item => item.key === agentKey)?.component),
  isPanelListening: (agentKey) => isPanelReady(panelRefs[agentKey]),
  mountAgent: (agentKey) => {
    if (!mountedMap[agentKey]) mountedMap[agentKey] = true
  },
})

function setupBackgroundOrchestrationWake() {
  _orchestrationWakeCleanups.forEach(fn => fn())
  _orchestrationWakeCleanups = []
  const api = window.electronAPI
  if (!api) return
  for (const key of agentKeys.value) {
    const ensureApi = getOrchestrateEnsureSessionApi(key)
    const subscribeEnsure = ensureApi ? api[ensureApi] : null
    if (typeof subscribeEnsure === 'function') {
      const off = subscribeEnsure((payload) => {
        orchestrationWake.onEnsureSession(key, payload)
      })
      if (typeof off === 'function') _orchestrationWakeCleanups.push(off)
    }
  }
}

function probeUnmountedActiveRuns() {
  const api = window.electronAPI
  if (!api) return
  for (const key of agentKeys.value) {
    if (mountedMap[key]) continue
    const activeRunsApi = getActiveRunsApi(key)
    const fetchActiveRuns = activeRunsApi ? api[activeRunsApi] : null
    if (typeof fetchActiveRuns === 'function') {
      Promise.resolve(fetchActiveRuns())
        .then((runs) => { orchestrationWake.onActiveRunsDetected(key, runs) })
        .catch(() => {})
    }
  }
}

function setupPanelRuntimeWatchers() {
  // Clean up previous watchers
  _panelWatchCleanups.forEach(fn => fn())
  _panelWatchCleanups = []

  for (const key of agentKeys.value) {
    const stopWatch = watch(
      () => panelRefs[key]?.projectTabData,
      (data) => {
        if (data != null) {
          sessionIndex.patchRuntimeProjects(key, data)
          if (isPanelReady(panelRefs[key])) {
            orchestrationWake.markAgentRuntimeSynced(key)
          }
        }
      },
      { flush: 'post' }
    )
    _panelWatchCleanups.push(stopWatch)

    const stopReadyWatch = watch(
      () => isPanelReady(panelRefs[key]),
      (ready) => {
        if (!ready) return
        if (panelRefs[key]?.projectTabData != null) {
          sessionIndex.patchRuntimeProjects(key, panelRefs[key].projectTabData)
        }
        orchestrationWake.markAgentRuntimeSynced(key)
        if (pendingCreateAgent === key) {
          pendingCreateAgent = null
          nextTick(() => createProjectForAgent(key))
          return
        }
        // 速开启动器：面板就绪瞬间自动执行挂起的「按目录直开」并激活对应页签
        const pendingOpen = pendingOpenWorkspace
        if (pendingOpen && pendingOpen.agentKey === key) {
          pendingOpenWorkspace = null
          nextTick(() => openWorkspaceInAgent(pendingOpen.agentKey, pendingOpen.cwd))
          return
        }
        const pending = pendingSwitch
        if (!pending || pending.tab?.agentType !== key || pending.tab?.id !== activeTabId.value) return
        pendingSwitch = null
        nextTick(() => doSwitchProject(pending.tab, pending.preferredChat))
      },
      { flush: 'post' }
    )
    _panelWatchCleanups.push(stopReadyWatch)
  }
}

onMounted(async () => {
  // T184: Load session index first — tabs appear before all panels are ready
  await sessionIndex.reloadIndex()
  debugCodeHubTabs('init:index-loaded', {
    indexReady: sessionIndex.indexReady.value,
    tabCount: sessionIndex.tabs.value.length,
  }, { force: true })

  // Set up watchers for provider panel projectTabData → runtime patches
  setupPanelRuntimeWatchers()
  setupBackgroundOrchestrationWake()

  // Restore tabs immediately after the lightweight index is ready.
  indexRestored.value = true
  debugCodeHubTabs('index:restored', {}, { force: true })
  if (unifiedTabs.value.length > 0) {
    nextTick(() => {
      restoreActiveTab()
      probeUnmountedActiveRuns()
    })
  } else {
    maybeAutoOpenAgentPicker()
    probeUnmountedActiveRuns()
  }

  // ── 快捷键：Tab 切换 ──
  // 模块内 wrap 循环（边界18：回退到底跨界——跨模块由壳的 Ctrl+←/→ 显式承担）
  _shortcutUnregisters.push(register('codehub.nextTab', () => {
    if (!unifiedTabs.value.length) return
    const idx = unifiedTabs.value.findIndex(t => t.id === activeTabId.value)
    const nextIdx = idx < 0 ? 0 : (idx + 1) % unifiedTabs.value.length
    activateTab(unifiedTabs.value[nextIdx])
  }, { priority: 10, enabled: () => isSurfaceActive.value }))

  _shortcutUnregisters.push(register('codehub.prevTab', () => {
    if (!unifiedTabs.value.length) return
    const idx = unifiedTabs.value.findIndex(t => t.id === activeTabId.value)
    const prevIdx = idx < 0
      ? unifiedTabs.value.length - 1
      : (idx - 1 + unifiedTabs.value.length) % unifiedTabs.value.length
    activateTab(unifiedTabs.value[prevIdx])
  }, { priority: 10, enabled: () => isSurfaceActive.value }))

  for (let i = 1; i <= 9; i++) {
    _shortcutUnregisters.push(register(`codehub.tab${i}`, () => {
      const index = i - 1
      if (index < unifiedTabs.value.length) {
        activateTab(unifiedTabs.value[index])
      }
    }, { priority: 10, enabled: () => isSurfaceActive.value }))
  }
})

onUnmounted(() => {
  workbenchAdapter?.dispose?.()
  workbenchAdapter = null
  _shortcutUnregisters.forEach(fn => fn())
  _shortcutUnregisters.length = 0
  _panelWatchCleanups.forEach(fn => fn())
  _panelWatchCleanups.length = 0
  _orchestrationWakeCleanups.forEach(fn => fn())
  _orchestrationWakeCleanups.length = 0
  orchestrationWake.reset()
})

// ── 监听 route query 变化（keep-alive 下 onMounted 不会重新触发） ──
watch(() => [route.query?.agent, route.query?.projectId, route.query?.chatId, route.query?.sessionId], ([agent, projectId]) => {
  if (!indexRestored.value) return
  if (!agent && !projectId) return
  const tab = unifiedTabs.value.find(t => {
    if (agent && projectId) {
      return t.agentType === normalizeRequestedAgent(agent) && String(t.projectId) === String(projectId)
    }
    if (projectId) return String(t.projectId) === String(projectId)
    return false
  })
  if (!tab) return
  const preferredChat = preferredChatFromQuery()
  if (tab.id !== activeTabId.value) {
    activateTab(tab, preferredChat)
  } else if (preferredChat) {
    // Tab 已激活但 query 指定了具体会话：仍需切到该会话
    doSwitchProject(tab, preferredChat)
  }
})

// ── watch tabs 变化：自动 fallback（仅在初始化完成后） ──
watch(() => unifiedTabs.value.length, (len) => {
  if (!indexRestored.value) return
  debugCodeHubTabs('tabs:length-change', { len })
  if (len === 0) {
    debugCodeHubTabs('tabs:empty-after-init', {}, { force: true })
    activeTabId.value = null
    maybeAutoOpenAgentPicker()
    return
  }
  if (agentPickerOpenReason.value === 'auto-empty') closeAgentPicker()
  // 当前激活的 tab 被删了，fallback 到最后一个
  if (!unifiedTabs.value.find(t => t.id === activeTabId.value)) {
    const last = unifiedTabs.value[unifiedTabs.value.length - 1]
    if (last) activateTab(last)
  }
})

watch(
  () => unifiedTabs.value.map(t => t.id),
  (ids) => {
    if (!indexRestored.value) return
    const next = reconcileCodeHubTabOrder({
      currentOrder: tabOrder.value,
      visibleTabIds: ids,
      pruneMissing: true,
    })
    if (JSON.stringify(next) === JSON.stringify(tabOrder.value)) return
    debugCodeHubTabs('tabOrder:reconcile', { ids, next }, { force: true })
    tabOrder.value = next
    saveTabOrder()
  },
  { flush: 'post' }
)

watchEffect(() => {
  if (!indexRestored.value) return

  const agentType = activeAgent.value
  const panel = getPanel(agentType)
  const activeProjectId = readCodeHubPanelActiveProjectId(panel)
  const syncedTabId = resolveCodeHubSyncedTabId({
    tabs: unifiedTabs.value,
    agentType,
    activeProjectId,
    currentActiveTabId: activeTabId.value,
  })

  if (!syncedTabId || syncedTabId === activeTabId.value) return
  debugCodeHubTabs('activeTab:sync', {
    from: activeTabId.value,
    to: syncedTabId,
    agentType,
    activeProjectId,
  }, { force: true })
  activeTabId.value = syncedTabId
  localStorage.setItem('codehub_active_tab', syncedTabId)
})

// ── Tab 操作 ──
function closeTab(tab) {
  const panel = getPanel(tab.agentType)
  if (!isPanelReady(panel)) {
    // Panel not ready — project not yet recovered from disk.
    // Deleting now would only hide from memory; tab would resurrect on restart.
    debugCodeHubTabs('closeTab:panel-not-ready', { tabId: tab.id, agentType: tab.agentType }, { force: true })
    return false
  }
  // 关闭即留痕：有真实目录的项目 100% 进入「最近与常用项目」顶部，之后从 "+" 秒开不必再选目录
  rememberClosedWorkspace(tab)
  sessionIndex.deleteProjectTab(tab.agentType, tab.projectId)
  panel.deleteProject(tab.projectId)
  return true
}

function reorderUnifiedTab(fromIndex, toIndex) {
  const tabs = unifiedTabs.value
  if (fromIndex < 0 || toIndex < 0 || fromIndex >= tabs.length || toIndex >= tabs.length) return false
  const ids = [...tabOrder.value]
  // 确保当前所有 tab ID 都在 order 中
  const validIds = new Set(tabs.map(t => t.id))
  const order = ids.filter(id => validIds.has(id))
  for (const t of tabs) { if (!order.includes(t.id)) order.push(t.id) }
  const item = order.splice(fromIndex, 1)[0]
  order.splice(toIndex, 0, item)
  tabOrder.value = order
  saveTabOrder()
  return true
}

function createProjectForAgent(agentKey) {
  if (!isRegistered(agentKey)) return false
  const panel = getPanel(agentKey)
  if (!isPanelReady(panel)) {
    pendingCreateAgent = agentKey
    if (!mountedMap[agentKey]) mountedMap[agentKey] = true
    return true
  }
  const projectId = panel.createProject?.()
  if (projectId == null) return false
  nextTick(() => {
    const tabId = `${agentKey}:${projectId}`
    const tab = unifiedTabs.value.find(t => t.id === tabId)
    if (tab) activateTab(tab)
  })
  return true
}

function onAgentSelected(agentKey) {
  closeAgentPicker()
  createProjectForAgent(agentKey)
}

// ── 历史与常用项目（顶栏「+」号速开启动器）──
// 记录只存 localStorage 与主进程 userData setting（codehubRecentWorkspaces），绝不写入
// .claude / .codex 等 provider 目录；归一 / 排序 / 合并的纯逻辑见 ./recentWorkspaces.mjs。
const RECENT_WORKSPACES_STORAGE_KEY = 'codehub_recent_workspaces_v1'
const RECENT_WORKSPACES_SETTING_KEY = 'codehubRecentWorkspaces'
const RECENT_WORKSPACES_PERSIST_DELAY_MS = 600

const { t: translateMessage, locale } = useI18n()

// 词条兜底：语言包缺键时回落到内置中英文（保证运行态零裸键），支持 {name} 形式的参数
function tWithFallback(key, zhFallback, enFallback = zhFallback, params = undefined) {
  let translated = ''
  try {
    translated = params === undefined ? translateMessage(key) : translateMessage(key, params)
  } catch (_) {
    translated = ''
  }
  if (translated && translated !== key) return translated
  const raw = String(locale?.value || 'zh').toLowerCase().startsWith('zh') ? zhFallback : enFallback
  if (params === undefined || params === null) return raw
  return raw.replace(/\{(\w+)\}/g, (match, name) => (params[name] ?? match))
}

const recentProjectsTitle = computed(() => tWithFallback('codehub.recentProjectsTitle', '最近与常用项目', 'Recent & Pinned Projects'))
const searchRecentProjectsPlaceholder = computed(() => tWithFallback('codehub.searchRecentProjects', '搜索项目名称或路径...', 'Search project name or path...'))
const noMatchingProjectsLabel = computed(() => tWithFallback('codehub.noMatchingProjects', '未找到匹配的历史项目', 'No matching recent projects'))
const newFolderSectionLabel = computed(() => tWithFallback('codehub.newFolderSection', '打开新文件夹 / 新建项目', 'Open New Folder / New Project'))
const pinProjectLabel = computed(() => tWithFallback('codehub.pinProject', '置顶常用项目', 'Pin project'))
const unpinProjectLabel = computed(() => tWithFallback('codehub.unpinProject', '取消置顶', 'Unpin project'))
const removeRecentProjectLabel = computed(() => tWithFallback('codehub.removeRecentProject', '从最近列表移除', 'Remove from recent list'))

function readStoredRecentWorkspaces() {
  try {
    return normalizeRecentWorkspaces(localStorage.getItem(RECENT_WORKSPACES_STORAGE_KEY))
  } catch (_) {
    return []
  }
}

// 初始化同步水合 localStorage；挂载后异步与主进程 userData setting 合并
const recentWorkspaces = shallowRef(readStoredRecentWorkspaces())
const recentQuery = ref('')
const recentSearchRef = ref(null)
// 本会话内被用户手动移除、但项目仍处于打开状态的目录：后台同步不再把它补回来；
// 关闭该页签时必定重新记录（关闭即留在最近列表顶部）
const dismissedRecentKeys = new Set()
let recentPersistTimer = null

const recentProjectItems = computed(() => projectRecentWorkspacesWithOpenState(recentWorkspaces.value, unifiedTabs.value))
const filteredRecentProjects = computed(() => filterRecentWorkspaces(recentProjectItems.value, recentQuery.value))

function flushRecentWorkspacesToSetting() {
  const api = typeof window !== 'undefined' ? window.electronAPI : null
  if (typeof api?.setSetting !== 'function') return
  try {
    api.setSetting(RECENT_WORKSPACES_SETTING_KEY, recentWorkspaces.value)?.catch?.(() => {})
  } catch (_) { /* setting 落盘失败不影响本地列表 */ }
}

function persistRecentWorkspaces() {
  try {
    localStorage.setItem(RECENT_WORKSPACES_STORAGE_KEY, JSON.stringify(recentWorkspaces.value))
  } catch (_) { /* 配额 / 隐私模式：列表仍在内存 */ }
  if (recentPersistTimer) clearTimeout(recentPersistTimer)
  recentPersistTimer = setTimeout(() => {
    recentPersistTimer = null
    flushRecentWorkspacesToSetting()
  }, RECENT_WORKSPACES_PERSIST_DELAY_MS)
}

// 纯函数无变化时返回同一引用 → 不写盘
function setRecentWorkspaces(next) {
  if (next === recentWorkspaces.value) return
  recentWorkspaces.value = next
  persistRecentWorkspaces()
}

async function hydrateRecentWorkspacesFromSetting() {
  const api = typeof window !== 'undefined' ? window.electronAPI : null
  if (typeof api?.getSetting !== 'function') return
  try {
    const incoming = normalizeRecentWorkspaces(await api.getSetting(RECENT_WORKSPACES_SETTING_KEY))
    if (incoming.length) setRecentWorkspaces(mergeRecentWorkspaceLists(recentWorkspaces.value, incoming))
  } catch (_) { /* 读取失败保持 localStorage 水合结果 */ }
}

function recentWorkspaceSignature(tabs) {
  return tabs
    .filter(tab => normalizeWorkspaceCwdKey(tab?.cwd))
    .map(tab => `${tab.agentType}\n${normalizeWorkspaceCwdKey(tab.cwd)}`)
    .join('\n')
}

function syncRecentWorkspacesFromTabs() {
  if (!indexRestored.value) return
  const dismissed = dismissedRecentKeys
  const tabs = dismissed.size
    ? unifiedTabs.value.filter(tab => !dismissed.has(normalizeWorkspaceCwdKey(tab?.cwd)))
    : unifiedTabs.value
  setRecentWorkspaces(mergeRecentWorkspacesFromTabs(recentWorkspaces.value, tabs, Date.now()))
}

// 首页磁盘会话历史（四家 provider 近期跑过的项目目录）并入最近列表
let recentDiskMergeInFlight = false
async function mergeRecentWorkspacesFromDiskHistory() {
  const api = typeof window !== 'undefined' ? window.electronAPI : null
  if (recentDiskMergeInFlight || typeof api?.loadRecentProject !== 'function') return
  recentDiskMergeInFlight = true
  try {
    const result = await api.loadRecentProject()
    if (Array.isArray(result?.projects) && result.projects.length) {
      setRecentWorkspaces(mergeRecentWorkspacesFromHomeProjects(recentWorkspaces.value, result.projects))
    }
  } catch (_) { /* 磁盘历史读取失败不影响本地列表 */ } finally {
    recentDiskMergeInFlight = false
  }
}

function rememberClosedWorkspace(tab) {
  if (!normalizeWorkspaceCwdKey(tab?.cwd)) return
  dismissedRecentKeys.delete(normalizeWorkspaceCwdKey(tab.cwd))
  setRecentWorkspaces(upsertRecentWorkspace(recentWorkspaces.value, {
    cwd: tab.cwd,
    name: tab.name,
    agentType: tab.agentType,
    usedAt: Date.now(),
  }))
}

// 任何有真实目录的项目变化（新增 / 锁定目录 / 关闭）都静默同步入库；运行态字段变化不触发
watch(
  [() => indexRestored.value, () => recentWorkspaceSignature(unifiedTabs.value)],
  ([restored]) => {
    if (restored) syncRecentWorkspacesFromTabs()
  },
  { flush: 'post' },
)

function defaultAgentForRecent(item) {
  if (item?.lastAgentType && isRegistered(item.lastAgentType)) return item.lastAgentType
  return agents.value[0]?.key || ''
}

function recentAgentTitle(item, agent) {
  return item.openByAgent[agent.key]
    ? tWithFallback('codehub.alreadyOpenWithAgent', '已在 {name} 中打开（点击切换）', 'Already open in {name} (click to switch)', { name: agent.name })
    : tWithFallback('codehub.openWithAgent', '用 {name} 打开', 'Open with {name}', { name: agent.name })
}

// 行主体 / 智能体图标：已打开 → 直接切过去；未打开 → 免选目录直开
function openRecentProject(item, agentKey) {
  if (!item?.cwd || !agentKey) return
  const openTab = item.openTabsByAgent?.[agentKey]
  if (openTab) {
    activateTab(openTab)
    closeAgentPicker()
    return
  }
  openWorkspaceInAgent(agentKey, item.cwd)
}

function toggleRecentPin(item) {
  if (item?.cwd) setRecentWorkspaces(togglePinRecentWorkspace(recentWorkspaces.value, item.cwd))
}

function removeRecentProject(item) {
  if (!item?.cwd) return
  if (item.open) dismissedRecentKeys.add(normalizeWorkspaceCwdKey(item.cwd))
  setRecentWorkspaces(removeRecentWorkspace(recentWorkspaces.value, item.cwd))
}

function onRecentSearchEsc(event) {
  event.stopPropagation()
  if (recentQuery.value) recentQuery.value = ''
  else closeAgentPicker()
}

// 紧凑父目录：过长时保留盘符头部与最贴近项目的尾部（title 给完整路径）
function compactParentDir(cwd) {
  const normalized = String(cwd || '').replace(/\\/g, '/')
  const cut = normalized.lastIndexOf('/')
  const parent = cut > 0 ? normalized.slice(0, cut) : ''
  if (parent.length <= 38) return parent
  return `${parent.slice(0, 6)}…${parent.slice(-30)}`
}

function onOpenProjectPickerEvent() {
  openAgentPicker('user')
}

// ── 按目录秒开：已打开同目录页签直接切换；否则面板 openProjectByCwd 免弹窗直开并激活页签 ──
function openWorkspaceInAgent(agentKey, cwd) {
  const target = typeof cwd === 'string' ? cwd.trim() : ''
  const key = normalizeWorkspaceCwdKey(target)
  if (!key || !isRegistered(agentKey)) return false
  const existing = unifiedTabs.value.find(
    tab => tab.agentType === agentKey && normalizeWorkspaceCwdKey(tab.cwd) === key,
  )
  if (existing) {
    activateTab(existing)
    closeAgentPicker()
    return true
  }
  closeAgentPicker()
  const panel = getPanel(agentKey)
  if (!isPanelReady(panel)) {
    pendingOpenWorkspace = { agentKey, cwd: target }
    if (!mountedMap[agentKey]) mountedMap[agentKey] = true
    return true
  }
  const projectId = panel.openProjectByCwd?.(target)
  if (projectId == null) return false
  activateAgentProjectTab(agentKey, projectId)
  return true
}

// 新项目经 projectTabData 运行时补丁进入 unifiedTabs（post-flush watch），下一帧即可查到
function activateAgentProjectTab(agentKey, projectId, attempts = 3) {
  nextTick(() => {
    const tab = unifiedTabs.value.find(
      item => item.agentType === agentKey && String(item.projectId) === String(projectId),
    )
    if (tab) {
      activateTab(tab)
      return
    }
    if (attempts > 1) activateAgentProjectTab(agentKey, projectId, attempts - 1)
  })
}

// ── 收起闲置项目：运行中 / 等待用户确认的页签自动保留 ──
function closeIdleTabs({ exceptTabId = '', exceptProjectId = '' } = {}) {
  const isExcepted = tab => Boolean(
    (exceptTabId && tab.id === exceptTabId)
    || (exceptProjectId && (String(tab.projectId) === String(exceptProjectId) || tab.id === exceptProjectId))
  )
  let closed = 0
  for (const tab of [...unifiedTabs.value]) {
    if (isExcepted(tab)) continue
    if (Number(tab.runningCount || 0) > 0 || tab.hasPendingTool) continue
    if (closeTab(tab)) closed += 1
  }
  // 激活页签被收起后切到首个剩余页签（保留的运行 / 待确认页签不会失焦无主）
  const remaining = unifiedTabs.value
  if (remaining.length && !remaining.some(tab => tab.id === activeTabId.value)) activateTab(remaining[0])
  return closed
}

onMounted(() => {
  // 首页快捷按钮直达项目启动器（宿主只派发事件，不自建选择器）
  if (typeof window !== 'undefined') {
    window.addEventListener('mindcraft-open-project-picker', onOpenProjectPickerEvent)
  }
  void hydrateRecentWorkspacesFromSetting()
})
onUnmounted(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('mindcraft-open-project-picker', onOpenProjectPickerEvent)
  }
  if (recentPersistTimer) {
    clearTimeout(recentPersistTimer)
    recentPersistTimer = null
  }
  flushRecentWorkspacesToSetting() // 卸载前把防抖中的列表落盘（不等待）
})

// ── 右键菜单 ──
function openContextMenu(e, tab) {
  ctxMenu.tab = tab
  ctxMenu.x = e.clientX
  ctxMenu.y = e.clientY + 30
  ctxMenu.visible = true
  const hide = () => {
    ctxMenu.visible = false
    document.removeEventListener('click', hide)
  }
  setTimeout(() => document.addEventListener('click', hide), 0)
}

function ctxCloseThis() {
  if (ctxMenu.tab) closeTab(ctxMenu.tab)
  ctxMenu.visible = false
}

function ctxCloseAll() {
  ctxMenu.visible = false
  for (const tab of [...unifiedTabs.value]) {
    closeTab(tab)
  }
}

function openSharedSettings(tabKey) {
  if (typeof hostOpenSharedSettings === 'function') return hostOpenSharedSettings(tabKey)
  sharedSettingsRef.value?.open(tabKey)
}

provide('codehubEmbedded', true)
provide('codehubActiveAgent', activeAgent)
provide('codehubSurfaceState', normalizedSurfaceState)
// 会话侧栏折叠偏好回传 host（Workbench 持久化到 layout.ui；provider 不持有状态）
provide('codehubSetAgentSidebarMode', mode => {
  if (mode === 'auto' || mode === 'collapsed' || mode === 'expanded') {
    emit('update-agent-sidebar-mode', mode)
  }
})
provide('codehubSwitchAgent', activateTab)
provide('codehubSwitchToAgent', (agentKey, navigation = null) => {
  if (navigation) navigateToAgentSession(agentKey, navigation)
  else {
    const existingTab = unifiedTabs.value.find(t => t.agentType === agentKey)
    if (existingTab) activateTab(existingTab)
    else onAgentSelected(agentKey)
  }
})
provide('codehubOpenSharedSettings', openSharedSettings)
provide('codehubDrainPendingOrchestrateEnsures', orchestrationWake.drainPendingEnsures)

// ── 输入 dock shell（T4，设计 6.1/7.2）──
// CodeHub 是 AgentInputDockShell 的唯一 owner：provider 面板挂载时经
// provide 的 registerAnchor 登记各自输入区锚点（anchorId === DOM id），
// active agent 切换时同步激活锚点；mode 是运行时状态（永不持久化）。
// host 经 adapter 快照读 mode/activeAnchorId，经 setInputDockMode 切模式。
const inputDock = createInputDockShell()
const inputDockMode = ref(inputDock.getMode())
inputDock.subscribe(snapshot => {
  inputDockMode.value = snapshot.mode
  workbenchAdapter?.publish()
})
watch(activeAgent, agentKey => {
  if (typeof window !== 'undefined') window.__mindcraftActiveAgentKey = agentKey || ''
  if (agentKey) inputDock.activateAnchor(inputDockAnchorId(agentKey))
}, { immediate: true })

let pendingSessionNavigation = null

function preferredSessionChat(detail = {}) {
  return (detail.chatId || detail.chatKey || detail.chatKeyTail || detail.title)
    ? {
        id: detail.chatId || '',
        chatId: detail.chatId || '',
        sessionId: detail.chatKey || '',
        chatKeyTail: detail.chatKeyTail || '',
        title: detail.title || '',
      }
    : null
}

function flushPendingSessionNavigation() {
  const pending = pendingSessionNavigation
  if (!pending || activeAgent.value !== pending.agentKey) return
  if (!isPanelReady(panelRefs[pending.agentKey])) return
  pendingSessionNavigation = null
  nextTick(() => {
    if (typeof window === 'undefined') return
    window.dispatchEvent(new CustomEvent('mindcraft-jump-to-session', {
      detail: { ...pending.detail, agentKey: pending.agentKey, _codehubShellReplay: true },
    }))
  })
}

function navigateToAgentSession(agentKey, detail = {}) {
  if (!agentKey) return
  const normCwd = value => String(value || '').replace(/\\/g, '/').replace(/[\\/]+$/, '').toLowerCase()
  const desiredCwd = normCwd(detail.cwd || '')
  const exactTab = unifiedTabs.value.find(item => {
    if (item.agentType !== agentKey) return false
    if (detail.projectId) return String(item.projectId) === String(detail.projectId)
    return !desiredCwd || normCwd(item.cwd) === desiredCwd
  })
  const targetTab = exactTab || unifiedTabs.value.find(item => item.agentType === agentKey)
  pendingSessionNavigation = { agentKey, detail }
  if (targetTab) activateTab(targetTab, preferredSessionChat(detail))
  else createProjectForAgent(agentKey)
  nextTick(flushPendingSessionNavigation)
}

watch([activeTabId, () => unifiedTabs.value], flushPendingSessionNavigation, { flush: 'post' })

function onJumpToSessionEvent(event) {
  const detail = event?.detail || {}
  if (detail._codehubShellReplay === true) return
  const resolvedAgentKey = detail.agentKey || activeAgent.value || ''
  if (!resolvedAgentKey && !detail.projectId) return
  navigateToAgentSession(resolvedAgentKey, detail)
}
onMounted(() => {
  if (typeof window !== 'undefined') {
    window.addEventListener('mindcraft-jump-to-session', onJumpToSessionEvent)
  }
})
onUnmounted(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('mindcraft-jump-to-session', onJumpToSessionEvent)
  }
})
provide('codehubInputDock', {
  mode: inputDockMode,
  setMode: mode => inputDock.setMode(mode),
  registerAnchor(anchorId, agentType) {
    const result = inputDock.registerAnchor({ anchorId, agentType })
    // 面板可能晚于 activeAgent watch 挂载：注册时若自己就是当前 agent，补激活
    if (result.ok && agentType === activeAgent.value) inputDock.activateAnchor(anchorId)
    return result
  },
  unregisterAnchor: anchorId => inputDock.unregisterAnchor(anchorId),
})

// ── 侧边栏「项目」通知指示器 ──
// Main.vue 提供这些 ref，codeHub 根据 unifiedTabs 状态来更新它们
// runningCount > 0：侧边栏图标快速闪烁提醒（比 done 更紧急）
// hasPendingTool：侧边栏图标红点提醒（工具审批等待用户，比 done 更紧急）
// hasDoneNotification：侧边栏图标脉冲提醒（任务完成）
const codehubHasNotification = inject('codehubHasNotification', null)
const codehubHasRunning = inject('codehubHasRunning', null)
const codehubRunningCount = inject('codehubRunningCount', null)
const codehubHasPending = inject('codehubHasPending', null)
// 单一事实源：只写轻量的运行会话总数（跨全部项目 Tab / 全部 Provider，编排唤醒中未计入的至少计 1）；
// 宿主的 codehubHasRunning 由该数字派生。旧宿主未提供 codehubRunningCount 时回退写布尔。
watch(
  () => computeCodeHubRunningCount(unifiedTabs.value, orchestrationWake.wakingAgents.value),
  (count) => {
    if (codehubRunningCount) codehubRunningCount.value = count
    else if (codehubHasRunning) codehubHasRunning.value = count > 0
  },
  { immediate: true }
)
watch(
  () => unifiedTabs.value.some(t => t.hasPendingTool),
  (has) => {
    if (codehubHasPending) codehubHasPending.value = has
  },
  { immediate: true }
)
watch(
  () => unifiedTabs.value.some(t => t.hasDoneNotification && t.id !== activeTabId.value),
  (has) => {
    if (codehubHasNotification) codehubHasNotification.value = has
  },
  { immediate: true }
)
</script>

<style>
.codehub-wrap {
  width: 100%; height: 100%; display: flex; flex-direction: column; overflow: hidden;
}

.codehub-content {
  position: relative;
  flex: 1;
  min-height: 0;
}

.codehub-init-overlay {
  position: absolute;
  inset: 0;
  z-index: 20;
  display: flex;
  align-items: center;
  justify-content: center;
  background: color-mix(in srgb, var(--cc-bg, #1a1a1a) 86%, transparent);
  backdrop-filter: blur(2px);
}

.codehub-init-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 18px 22px;
  border-radius: 12px;
  border: 1px solid var(--cc-border, #2a2a2a);
  background: var(--cc-bg, #1a1a1a);
  box-shadow: 0 12px 36px rgba(0, 0, 0, 0.22);
}

.codehub-init-spinner {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  border: 2px solid rgba(198, 97, 63, 0.22);
  border-top-color: var(--cc-primary, #c6613f);
  animation: codehub-init-spin var(--mc-loading-spinner-duration) linear infinite;
}

.codehub-init-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--cc-text, #e0e0e0);
}

.codehub-init-sub {
  font-size: 12px;
  color: var(--cc-text-dim, #888);
}

@keyframes codehub-init-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

/* ===== 统一 Tab 栏（匹配原 claudeCode ProjectTabs 风格） ===== */
.codehub-unified-tabs {
  display: flex;
  align-items: center;
  background: var(--cc-bg-tertiary);
  border-bottom: 1px solid var(--cc-border);
  min-height: 40px; height: 40px;
  overflow: hidden;
  gap: 0;
  flex-shrink: 0; user-select: none;
  -webkit-app-region: drag;
}
.codehub-tab-strip {
  display: flex;
  align-items: center;
  align-self: stretch;
  flex: 0 1 max-content;
  min-width: 0;
  max-width: calc(100% - var(--mc-window-controls-width, 138px));
}
.codehub-tab-track {
  display: flex;
  align-items: center;
  align-self: stretch;
  min-width: 0;
  flex: 0 1 auto;
  overflow-x: auto;
  overflow-y: hidden;
  padding: 0 4px;
  scrollbar-gutter: stable;
  -webkit-app-region: drag;
}
.codehub-tab-track::-webkit-scrollbar { height: 8px; }
.codehub-tab-track::-webkit-scrollbar-track { background: var(--cc-bg-tertiary); }
.codehub-tab-track::-webkit-scrollbar-thumb {
  background: var(--cc-border-strong, #64748b);
  border-radius: 999px;
}
.codehub-tab-track::-webkit-scrollbar-thumb:hover { background: var(--cc-primary); }
.codehub-tab,
.codehub-tab-close,
.codehub-tab-add {
  -webkit-app-region: no-drag;
}
.codehub-tab {
  display: inline-flex; align-items: center; gap: 6px;
  height: 30px; padding: 0 8px 0 10px;
  border-radius: 0; border: 0;
  border-right: 1px solid var(--cc-border);
  background: var(--cc-bg-secondary);
  color: var(--cc-text-secondary);
  cursor: pointer; white-space: nowrap;
  width: 220px; min-width: 120px; max-width: 220px;
  transition: background 0.12s, color 0.12s;
  position: relative; flex: 0 1 220px;
  box-sizing: border-box;
}
.codehub-tab:hover {
  background: var(--cc-border);
  color: var(--cc-text);
}
.codehub-tab.active {
  background: var(--cc-bg);
  color: var(--cc-btn-text-hover);
  font-weight: 600;
  border-bottom: 2px solid var(--cc-primary);
  box-shadow: 0 -2px 10px var(--cc-shadow);
  z-index: 1;
}
.codehub-tab.session-pending {
  color: var(--cc-attention-text, var(--cc-attention, #38bdf8));
  border-bottom: 2px solid var(--cc-attention, #38bdf8);
  background: var(--cc-attention-bg, rgba(56, 189, 248, 0.1));
}
.codehub-tab.task-done {
  color: var(--cc-success, #16a34a);
  border-bottom: 2px solid var(--cc-success, #16a34a);
  background: color-mix(in srgb, var(--cc-success, #16a34a) 12%, var(--cc-bg-secondary));
}
.codehub-tab.task-done:hover {
  background: color-mix(in srgb, var(--cc-success, #16a34a) 18%, var(--cc-border));
}
.codehub-tab.task-done .codehub-tab-name {
  font-weight: 600;
}
.codehub-tab.session-pending.task-done {
  color: var(--cc-attention-text, var(--cc-attention, #38bdf8));
  border-bottom-color: var(--cc-attention, #38bdf8);
  background: var(--cc-attention-bg, rgba(56, 189, 248, 0.1));
}
.codehub-tab-agent-icon {
  font-size: 16px; line-height: 1; flex-shrink: 0;
}
/* Tab 名称区域：与 ProjectTabs 一致使用 inline-flex */
.codehub-tab-name {
  flex: 1; min-width: 0;
  overflow: hidden; text-overflow: ellipsis;
  font-size: 12px;
  display: inline-flex; align-items: center;
}

/* 运行中小圆点 */
.codehub-tab-name .running-dot {
  display: inline-block; width: 6px; height: 6px; border-radius: 50%;
  background: var(--cc-warning); margin-right: 6px; flex-shrink: 0;
  animation: running-pulse 1.2s ease-in-out infinite;
}
@keyframes running-pulse {
  0%, 100% { opacity: 0.4; transform: scale(0.8); }
  50% { opacity: 1; transform: scale(1.1); }
}

/* 多个会话运行中数字徽章 */
.codehub-tab-name .running-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 16px;
  height: 14px;
  padding: 0 4px;
  border-radius: 7px;
  background: var(--cc-warning);
  color: #fff;
  font-size: 9px;
  font-weight: 700;
  line-height: 1;
  margin-right: 6px;
  flex-shrink: 0;
}

/* 等待用户响应小圆点 */
.codehub-tab-name .pending-dot {
  display: inline-block; width: 6px; height: 6px; border-radius: 50%;
  background: var(--cc-attention, #38bdf8); margin-right: 6px; flex-shrink: 0;
  animation: pending-pulse 1.4s ease-in-out infinite;
}
/* 后台任务已完成静态绿点指示（0 GPU 重绘开销） */
.codehub-tab-name .done-dot {
  display: inline-block; width: 6px; height: 6px; border-radius: 50%;
  background: var(--cc-success, #16a34a); margin-right: 6px; flex-shrink: 0;
}
@keyframes pending-pulse {
  0%, 100% { opacity: 0.5; transform: scale(0.85); }
  50% { opacity: 1; transform: scale(1.15); }
}

/* 关闭按钮（hover 时显示） */
.codehub-tab-close {
  width: 18px; height: 18px; border-radius: 0;
  border: none; background: transparent;
  color: var(--cc-text-dim); cursor: pointer;
  display: inline-flex; align-items: center; justify-content: center;
  flex: 0 0 auto; font-size: 12px;
  transition: background 0.12s, color 0.12s;
  opacity: 0;
}
.codehub-tab:hover .codehub-tab-close {
  opacity: 1;
  color: var(--cc-text-tertiary);
}
.codehub-tab-close:hover {
  background: var(--cc-bg); color: var(--cc-btn-text-hover);
}

.codehub-tab.dragging {
  opacity: 0.35;
}
.codehub-tab.drag-over {
  border-left: 2px solid var(--cc-primary);
  background: var(--cc-menu-hover);
}

/* 新建 Tab 按钮 */
.codehub-tab-add {
  width: 28px; height: 28px; border-radius: 4px;
  border: none; background: var(--cc-border); color: var(--cc-text-dim);
  cursor: pointer; display: flex; align-items: center;
  justify-content: center; margin: 0 4px;
  flex-shrink: 0; transition: all 0.1s;
}
.codehub-tab-add:hover {
  background: var(--cc-menu-hover); color: var(--cc-primary);
}
.codehub-window-spacer {
  align-self: stretch;
  flex: 1 0 var(--mc-window-controls-width, 138px);
  min-width: var(--mc-window-controls-width, 138px);
  -webkit-app-region: no-drag;
}

/* ===== Context Menu ===== */
.codehub-ctx-menu {
  position: fixed; z-index: 1000;
  background: var(--cc-menu-bg);
  border: 1px solid var(--cc-menu-border);
  border-radius: 6px; padding: 4px 0; min-width: 140px;
  box-shadow: 0 4px 16px var(--cc-shadow);
}
.codehub-ctx-item {
  padding: 8px 16px; font-size: 12px; color: var(--cc-menu-text);
  cursor: pointer; white-space: nowrap;
  display: flex; align-items: center; gap: 8px;
  transition: background 0.1s;
}
.codehub-ctx-item:hover {
  background: var(--cc-menu-hover);
}
.codehub-ctx-icon {
  color: var(--cc-text-dim);
}

/* ===== 内容区 ===== */
.codehub-content {
  flex: 1; min-height: 0; overflow: hidden;
  position: relative;
}

/* ===== 局部空状态 ===== */
.codehub-empty-overlay {
  position: absolute; inset: 0;
  background: var(--cc-bg);
  display: flex; flex-direction: column; align-items: center;
  justify-content: center; gap: 10px; color: var(--cc-text-dim);
  z-index: 10;
}
.codehub-empty-icon { font-size: 48px; color: var(--cc-text-muted); opacity: 0.4; }
.codehub-empty-title { font-size: 18px; font-weight: 600; color: var(--cc-text); }
.codehub-empty-sub { font-size: 13px; color: var(--cc-text-muted); }
.codehub-empty-btn {
  margin-top: 8px; padding: 8px 20px; border: 1px solid var(--cc-primary);
  border-radius: 6px; background: var(--cc-primary);
  color: var(--cc-btn-primary-text); font-size: 13px; cursor: pointer;
  transition: opacity 0.15s;
}
.codehub-empty-btn:hover { opacity: 0.85; }

/* ===== 项目启动器：最近与常用项目（速开）+ 打开新文件夹 / 新建项目 =====
 * 四套主题（dark / light / blue / brown）共用 --cc-* 主题 token：卡片、行、输入框
 * 全部取各主题的实底色（--cc-menu-bg / --cc-bg-secondary / --cc-bg），不叠半透明层；
 * 回落值取 dark 主题同色，token 缺失时仍是实底高对比。 */
.codehub-picker-local {
  position: absolute; inset: 0;
  background: rgba(0,0,0,0.45);
  display: flex; align-items: center; justify-content: center;
  z-index: 20;
}
.codehub-picker-card {
  width: min(580px, 92%);
  max-height: min(560px, 86%);
  display: flex; flex-direction: column;
  background: var(--cc-menu-bg, #252525); color: var(--cc-text, #e0e0e0);
  border-radius: 14px; overflow: hidden;
  box-shadow: 0 16px 48px rgba(0,0,0,0.45);
  border: 1px solid var(--cc-menu-border, #3a3a3a);
}
.codehub-picker-head {
  display: flex; align-items: center; justify-content: space-between;
  padding: 14px 16px 10px;
  border-bottom: 1px solid var(--cc-menu-border, #3a3a3a);
  flex-shrink: 0;
}
.codehub-picker-title {
  font-size: 15px; font-weight: 600; color: var(--cc-text, #e0e0e0);
}
.codehub-picker-close {
  width: 24px; height: 24px; border: none; background: transparent;
  color: var(--cc-text-muted, #bbb); cursor: pointer; font-size: 16px;
  display: flex; align-items: center; justify-content: center; border-radius: 4px;
}
.codehub-picker-close:hover {
  background: var(--cc-menu-hover, #3a3a3a); color: var(--cc-text, #e0e0e0);
}
.codehub-picker-body {
  flex: 1 1 auto; min-height: 0;
  display: flex; flex-direction: column;
  overflow-y: auto;
}
.codehub-picker-section-head {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  padding: 10px 12px 6px 16px;
}
.codehub-picker-section-title {
  font-size: 12px; font-weight: 600; color: var(--cc-text-muted, #bbb);
  white-space: nowrap;
}
/* 紧凑搜索框（一键清空；Esc 先清空、再关闭启动器） */
.codehub-picker-search {
  position: relative; display: flex; align-items: center;
  width: min(260px, 56%);
}
.codehub-picker-search-icon {
  position: absolute; left: 8px;
  color: var(--cc-text-muted, #bbb); pointer-events: none;
}
.codehub-picker-search-input {
  width: 100%; height: 26px; box-sizing: border-box;
  padding: 0 24px 0 24px;
  border: 1px solid var(--cc-border, #2a2a2a); border-radius: 6px;
  background: var(--cc-bg, #1a1a1a); color: var(--cc-text, #e0e0e0);
  font-size: 12px; outline: none;
}
.codehub-picker-search-input::placeholder { color: var(--cc-text-muted, #bbb); }
.codehub-picker-search-input:focus { border-color: var(--cc-primary, #c6613f); }
.codehub-picker-search-clear {
  position: absolute; right: 2px; width: 20px; height: 20px;
  border: none; background: transparent; color: var(--cc-text-muted, #bbb);
  cursor: pointer; font-size: 13px; line-height: 1; border-radius: 4px;
}
.codehub-picker-search-clear:hover {
  background: var(--cc-bg-hover, #2e2e2e); color: var(--cc-text, #e0e0e0);
}
/* 最近项目列表（可滚动，上限 240px）：置顶 / 名称 + 父目录 / 4 家智能体直达 / 移除 */
.codehub-picker-recent-list {
  max-height: 240px; overflow-y: auto;
  padding: 2px 10px 8px 12px;
  display: flex; flex-direction: column; gap: 2px;
}
.codehub-recent-item {
  display: flex; align-items: center; gap: 8px;
  height: 40px; padding: 0 4px 0 2px; box-sizing: border-box;
  border-radius: 8px;
  cursor: pointer;
}
.codehub-recent-item:hover {
  background: var(--cc-bg-hover, #2e2e2e);
}
.codehub-recent-item.is-open {
  background: var(--cc-primary-bg, #1c1408);
}
.codehub-recent-item.is-open:hover {
  background: var(--cc-bg-hover, #2e2e2e);
}
.codehub-recent-pin {
  width: 22px; height: 22px; padding: 0; flex-shrink: 0;
  border: none; background: transparent; border-radius: 4px;
  cursor: pointer; font-size: 12px; line-height: 1;
  opacity: 0.3; filter: grayscale(1);
}
.codehub-recent-item:hover .codehub-recent-pin { opacity: 0.75; }
.codehub-recent-pin.is-pinned { opacity: 1; filter: none; }
.codehub-recent-pin:hover { background: var(--cc-bg, #1a1a1a); }
.codehub-recent-info { flex: 1; min-width: 0; }
.codehub-recent-name {
  font-size: 12px; font-weight: 600; color: var(--cc-text, #e0e0e0);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.codehub-recent-path {
  font-size: 11px; color: var(--cc-text-muted, #bbb);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
/* 每行右侧的智能体快捷图标：已打开 = 主题色描边 + 底部小圆点；未打开 = 一键免选目录直开 */
.codehub-recent-agents {
  display: flex; align-items: center; gap: 2px; flex-shrink: 0;
}
.codehub-recent-agent {
  position: relative; width: 26px; height: 26px; padding: 0;
  display: inline-flex; align-items: center; justify-content: center;
  border: 1px solid transparent; border-radius: 6px; box-sizing: border-box;
  background: transparent; color: var(--cc-text-muted, #bbb);
  cursor: pointer; font-size: 15px; line-height: 1;
}
.codehub-recent-agent:hover {
  background: var(--cc-bg, #1a1a1a);
  border-color: var(--cc-border-medium, #3a3a3a);
  color: var(--cc-text, #e0e0e0);
}
.codehub-recent-agent.is-open {
  border-color: var(--cc-primary, #c6613f);
  color: var(--cc-primary, #c6613f);
  background: var(--cc-primary-bg, #1c1408);
}
.codehub-recent-agent-dot {
  position: absolute; left: 50%; bottom: 1px;
  width: 4px; height: 4px; margin-left: -2px; border-radius: 50%;
  background: var(--cc-primary, #c6613f);
}
.codehub-recent-remove {
  width: 20px; height: 20px; padding: 0; flex-shrink: 0;
  border: none; background: transparent; border-radius: 4px;
  color: var(--cc-text-muted, #bbb); cursor: pointer; font-size: 13px; line-height: 1;
  opacity: 0;
}
.codehub-recent-item:hover .codehub-recent-remove { opacity: 1; }
.codehub-recent-remove:hover {
  background: var(--cc-bg, #1a1a1a); color: var(--cc-text, #e0e0e0);
}
.codehub-recent-empty {
  padding: 14px 12px; text-align: center;
  font-size: 12px; color: var(--cc-text-muted, #bbb);
}
/* 下半区：2 × 2 智能体网格（flex 双列，不用 grid，避免影响 legacy tab 栏断言） */
.codehub-picker-new {
  padding: 6px 14px 14px; flex-shrink: 0;
}
.codehub-picker-new .codehub-picker-section-title {
  padding: 4px 2px 8px;
}
.codehub-picker-grid {
  display: flex; flex-wrap: wrap; gap: 8px;
}
.codehub-picker-option {
  display: flex; align-items: center; gap: 10px;
  padding: 10px 12px; box-sizing: border-box; border-radius: 10px; cursor: pointer;
  flex: 1 1 calc(50% - 4px); min-width: 0; max-width: calc(50% - 4px);
  border: 1px solid var(--cc-menu-border, #3a3a3a); background: var(--cc-panel-bg, #141414);
  transition: border-color 0.15s ease, background 0.15s ease;
}
.codehub-picker-option:hover,
.codehub-picker-option:focus-visible {
  border-color: var(--cc-primary, #c6613f); background: var(--cc-menu-hover, #3a3a3a);
  outline: none;
}
.picker-option-icon {
  width: 32px; height: 32px; border-radius: 8px;
  display: flex; align-items: center; justify-content: center;
  background: var(--cc-accent-bg, #1c1408); flex-shrink: 0;
  font-size: 18px;
}
.picker-option-info { flex: 1; min-width: 0; }
.picker-option-name { font-size: 13px; font-weight: 600; color: var(--cc-text, #e0e0e0); }
.picker-option-desc {
  font-size: 11px; color: var(--cc-text-muted, #bbb);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
</style>
