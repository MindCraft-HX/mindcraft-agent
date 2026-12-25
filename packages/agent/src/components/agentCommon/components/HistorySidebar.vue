<template>
  <div class="cc-sidebar" :class="{ collapsed: !sidebarOpen }" data-testid="agent-history-sidebar" :data-collapsed="sidebarOpen ? 'false' : 'true'">
    <div class="sidebar-header">
      <button
        v-if="sidebarOpen"
        class="sidebar-refresh-btn"
        :disabled="refreshing"
        @click="onRefreshClick"
        :title="$t('chat.refreshList')"
      >{{ $t('chat.history') }}<svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor" :class="{ 'spinning': refreshing }">
          <path d="M8 3a5 5 0 104.546 2.914.5.5 0 11.908-.418A6 6 0 118 2v1z"/>
          <path d="M8 1a.5.5 0 01.5.5v4a.5.5 0 01-1 0v-4A.5.5 0 018 1z"/>
          <path d="M8 5.5L5.5 3H10.5L8 5.5z"/>
        </svg>
      </button>
      <div class="sidebar-header-actions">

        <button
          class="sidebar-toggle"
          type="button"
          data-testid="agent-history-sidebar-toggle"
          @click="emit('update:sidebarOpen', !sidebarOpen)"
          :title="sidebarOpen ? $t('agent.collapse') : $t('agent.expand')"
          :aria-label="sidebarOpen ? $t('agent.collapse') : $t('agent.expand')"
          :aria-expanded="sidebarOpen ? 'true' : 'false'"
        >
          <svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor">
            <path v-if="sidebarOpen" d="M11.354 1.646a.5.5 0 010 .708L5.707 8l5.647 5.646a.5.5 0 01-.708.708l-6-6a.5.5 0 010-.708l6-6a.5.5 0 01.708 0z"/>
            <path v-else d="M4.646 1.646a.5.5 0 01.708 0l6 6a.5.5 0 010 .708l-6 6a.5.5 0 01-.708-.708L10.293 8 4.646 2.354a.5.5 0 010-.708z"/>
          </svg>
        </button>
      </div>
      <div
        v-if="!sidebarOpen && runningCount > 0"
        class="sidebar-running-badge"
        data-testid="agent-history-running-badge"
        :data-running-count="runningCount"
        role="status"
        :title="$t('codehub.sessionsRunning', { n: runningCount })"
        :aria-label="$t('codehub.sessionsRunning', { n: runningCount })"
      >
        <span class="sidebar-running-dot" aria-hidden="true"></span>
        <span>{{ runningCount }}</span>
      </div>
    </div>

    <button
      v-if="sidebarOpen"
      type="button"
      class="sidebar-new-chat"
      :disabled="newChatDisabled"
      :title="newChatDisabled ? $t('chat.selectFolderHint') : $t('chat.newChat')"
      @click="emit('newChat')"
    >
      <span class="new-chat-icon">
        <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
          <path d="M8 4a.5.5 0 01.5.5v3h3a.5.5 0 010 1h-3v3a.5.5 0 01-1 0v-3h-3a.5.5 0 010-1h3v-3A.5.5 0 018 4z"/>
        </svg>
      </span>
      <span>{{ $t('chat.newChat') }}</span>
    </button>

    <!-- 搜索框 -->
    <div v-if="sidebarOpen" class="sidebar-search">
      <svg class="search-icon" width="12" height="12" viewBox="0 0 16 16" fill="currentColor">
        <path d="M11.742 10.344a6.5 6.5 0 10-1.397 1.398h-.001l3.85 3.85a1 1 0 001.415-1.414l-3.85-3.85zm-5.242.156a5 5 0 110-10 5 5 0 010 10z"/>
      </svg>
      <input
        type="text"
        v-model="searchQuery"
        :placeholder="$t('chat.searchHistory')"
        class="search-input"
      />
    </div>

    <!-- 项目设置 -->
    <div v-if="showProjectSettings && sidebarOpen && projectCwd" class="project-settings">
      <div class="ps-header" @click="psExpanded = !psExpanded">
        <span class="ps-title">{{ $t('agent.projectSettings') }}</span>
        <svg width="10" height="10" viewBox="0 0 16 16" fill="currentColor" :class="{ rotated: !psExpanded }">
          <path d="M4.646 1.646a.5.5 0 01.708 0l6 6a.5.5 0 010 .708l-6 6a.5.5 0 01-.708-.708L10.293 8 4.646 2.354a.5.5 0 010-.708z"/>
        </svg>
      </div>
      <template v-if="psExpanded">
        <div class="ps-section">
          <div class="ps-label">{{ $t('agent.extraDirs') }}</div>
          <div v-if="projectAdditionalDirs?.length" class="ps-dir-list">
            <div v-for="(dir, i) in projectAdditionalDirs" :key="i" class="ps-dir-item">
              <span class="ps-dir-path" :title="dir">{{ dir }}</span>
              <button class="ps-dir-remove" @click="removeDir(i)" :title="$t('common.remove')">×</button>
            </div>
          </div>
          <div v-else class="ps-dir-empty">{{ $t('agent.extraDirsHint') }}</div>
          <button class="ps-add-dir-btn" @click="$emit('addDirectory')">{{ $t('agent.addDir') }}</button>
        </div>
      </template>
    </div>

    <template v-if="sidebarOpen">
      <div
        class="sidebar-list"
        @scroll="onScroll"
        @pointerenter="onListPointerEnter"
        @pointerleave="onListPointerLeave"
      >
        <div v-if="loading" class="loading-state">
          <div class="loading-dot"></div>
          <span>{{ $t('chat.loading') }}</span>
        </div>

        <div
          v-if="draggingSession && draggingIsChild"
          class="sidebar-detach-dropzone"
          data-testid="sidebar-detach-dropzone"
          @dragover.prevent
          @drop.prevent="onDetachDrop"
        >{{ tWithFallback('chat.groupDetachStandalone', '移出为独立会话', 'Move out as a standalone session') }}</div>

        <div
          v-for="g in visibleDateGroups"
          :key="g.key"
          v-show="g.items.length"
          class="date-group"
        >
          <div class="date-header">{{ g.label }}</div>
          <div
            v-for="session in g.items"
            :key="session.id"
            class="sidebar-item"
            :class="{
              active: session.id === activeId,
              'keyboard-highlighted': session.id === keyboardHighlightedId,
              'is-child-session': Boolean(session._hierarchy?.isChild),
              'is-last-child-session': Boolean(session._hierarchy?.isLastChild),
              'has-child-sessions': session._hierarchy?.childCount > 0,
              'is-drop-parent-target': dropParentId === session.id,
              'is-hierarchy-open': hierarchyMenu?.session?.id === session.id,
            }"
            :data-kb-sid="session.id"
            :data-parent-id="session._hierarchy?.parentId || ''"
            :title="dropParentId === session.id
              ? tWithFallback('chat.groupDropHint', '松手归为该会话的子会话', 'Drop to group under this session')
              : null"
            :draggable="renamingId !== session.id"
            @click="!loading && emit('switchTab', session.id); clearKeyboardHighlight()"
            @dragstart="onSessionDragStart(session, $event)"
            @dragend="onSessionDragEnd"
            @dragover="onSessionDragOver(session, $event)"
            @dragleave="onSessionDragLeave(session)"
            @drop="onSessionDrop(session, $event)"
          >
            <template v-if="renamingId === session.id">
              <input
                class="rename-input"
                v-model="renameText"
                ref="renameInputRef"
                @keydown.enter="confirmRename(session)"
                @keydown.esc="cancelRename"
                @blur="confirmRename(session)"
                @click.stop
              />
            </template>
            <template v-else>
              <span class="sidebar-item-title" :title="formatSessionName(session)">
                <span v-if="session.thinking" class="thinking-dot"></span>
                <span class="sidebar-item-title-text">{{ formatSessionTitle(session) }}</span>
                <button
                  v-if="session._hierarchy?.childCount > 0"
                  class="sidebar-children-toggle"
                  type="button"
                  data-testid="sidebar-children-toggle"
                  :aria-expanded="session._hierarchy.collapsed ? 'false' : 'true'"
                  :aria-label="hierarchyChildrenCountLabel(session._hierarchy.childCount)"
                  :title="session._hierarchy.collapsed
                    ? tWithFallback('chat.groupExpandChildren', '展开子会话', 'Expand child sessions')
                    : tWithFallback('chat.groupCollapseChildren', '收起子会话', 'Collapse child sessions')"
                  @click.stop="toggleParentCollapse(session)"
                >
                  <span aria-hidden="true">{{ session._hierarchy.collapsed ? '▸' : '▾' }}</span>
                  <span v-if="session._hierarchy.collapsed && session._hierarchy.hasRunningChildren" class="hierarchy-running-dot" data-testid="hierarchy-running-dot" aria-hidden="true"></span>
                  <span>{{ session._hierarchy.childCount }}</span>
                </button>
              </span>
              <span class="sidebar-item-meta">{{ formatSessionMeta(session) }}</span>
              <div class="sidebar-item-actions">
                <button
                  class="sib-btn hierarchy"
                  type="button"
                  data-testid="sidebar-hierarchy-btn"
                  :title="tWithFallback('chat.groupAssignTitle', '层级归属', 'Session grouping')"
                  :aria-label="tWithFallback('chat.groupAssignTitle', '层级归属', 'Session grouping')"
                  @click.stop="openHierarchyMenu(session, $event)"
                >
                  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M4 2.5v3M4 8v5.5M4 5.5h5.5M9.5 5.5V10M9.5 10H13"/>
                    <circle cx="4" cy="2" r="1.25"/><circle cx="4" cy="14" r="1.25"/><circle cx="10" cy="4" r="1.25"/><circle cx="13.5" cy="10" r="1.25"/>
                  </svg>
                </button>
                <button class="sib-btn edit" type="button" @click.stop="startRename(session)" :title="$t('chat.rename')">✎</button>
                <button class="sib-btn del" type="button" @click.stop="emit('requestDelete', session)" :title="$t('settings.delete')">×</button>
              </div>
            </template>
          </div>
        </div>

        <!-- 加载更多 -->
        <div v-if="hasMore && !loading" class="load-more">
          <button @click="loadMore" :disabled="loadingMore">
            {{ loadingMore ? $t('chat.loading') : $t('chat.loadMore', { current: loadedCount, total: totalFiltered }) }}
          </button>
        </div>

        <!-- 空状态 -->
        <div v-if="!hasAnyVisible&&!loading" class="empty-state">
          <svg width="32" height="32" viewBox="0 0 16 16" fill="currentColor" style="color:var(--cc-text-dim)">
            <path d="M8 1a7 7 0 110 14A7 7 0 018 1zm0 1a6 6 0 100 12A6 6 0 008 2z"/>
            <path d="M8 4a.5.5 0 01.5.5v3h3a.5.5 0 010 1h-3v3a.5.5 0 01-1 0v-3h-3a.5.5 0 010-1h3v-3A.5.5 0 018 4z"/>
          </svg>
          <span>{{ searchQuery ? $t('chat.noMatch') : $t('chat.noHistory') }}</span>
        </div>
      </div>
    </template>

    <Teleport to="body">
      <div
        v-if="hierarchyMenu"
        ref="hierarchyMenuRef"
        class="sidebar-hierarchy-menu"
        :class="[hierarchyMenu.themeClass]"
        :style="{ left: `${hierarchyMenu.x}px`, top: `${hierarchyMenu.y}px` }"
        role="menu"
        data-testid="sidebar-hierarchy-menu"
        @click.stop
      >
        <div class="sidebar-hierarchy-menu-header">
          <div class="sidebar-hierarchy-menu-heading">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M4 2.5v3M4 8v5.5M4 5.5h5.5M9.5 5.5V10M9.5 10H13"/>
              <circle cx="4" cy="2" r="1.25"/><circle cx="4" cy="14" r="1.25"/><circle cx="10" cy="4" r="1.25"/><circle cx="13.5" cy="10" r="1.25"/>
            </svg>
            <span class="sidebar-hierarchy-menu-title" :title="formatSessionTitle(hierarchyMenu.session)">{{ formatSessionTitle(hierarchyMenu.session) }}</span>
          </div>
          <span class="sidebar-hierarchy-role">{{ hierarchyRoleLabel(hierarchyMenu.session) }}</span>
          <button
            class="sidebar-hierarchy-close"
            type="button"
            :title="tWithFallback('chat.groupCloseMenu', '关闭会话归属浮层', 'Close session grouping menu')"
            :aria-label="tWithFallback('chat.groupCloseMenu', '关闭会话归属浮层', 'Close session grouping menu')"
            @click="closeHierarchyMenu"
          >×</button>
        </div>

        <div
          v-if="hierarchyMenu.session._hierarchy?.isChild || hierarchyMenu.session._hierarchy?.childCount > 0"
          class="sidebar-hierarchy-current"
        >
          <template v-if="hierarchyMenu.session._hierarchy?.isChild">
            <div class="sidebar-hierarchy-current-parent" :title="hierarchyCurrentParentLabel">{{ hierarchyCurrentParentLabel }}</div>
            <button
              class="sidebar-hierarchy-relation-action"
              type="button"
              role="menuitem"
              data-testid="sidebar-detach-menu-item"
              @click="detachFromHierarchy"
            >↖ {{ tWithFallback('chat.groupDetachStandalone', '移出为独立会话', 'Move out as standalone') }}</button>
          </template>
          <template v-if="hierarchyMenu.session._hierarchy?.childCount > 0">
            <div class="sidebar-hierarchy-current-parent">{{ hierarchyChildrenCountLabel(hierarchyMenu.session._hierarchy.childCount) }}</div>
            <button
              class="sidebar-hierarchy-relation-action"
              type="button"
              role="menuitem"
              data-testid="sidebar-ungroup-menu-item"
              @click="ungroupChildren"
            >{{ tWithFallback('chat.groupUngroupAll', '解散子会话分组', 'Ungroup all child sessions') }}</button>
          </template>
        </div>

        <div class="sidebar-hierarchy-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            data-testid="sidebar-group-parent-tab"
            :class="{ 'is-active': hierarchyMenu.mode === 'parent' }"
            :aria-selected="hierarchyMenu.mode === 'parent' ? 'true' : 'false'"
            @click="setHierarchyMode('parent')"
          >{{ hierarchyParentTabLabel }}</button>
          <button
            v-if="!hierarchyMenu.session._hierarchy?.isChild"
            type="button"
            role="tab"
            data-testid="sidebar-group-children-tab"
            :class="{ 'is-active': hierarchyMenu.mode === 'children' }"
            :aria-selected="hierarchyMenu.mode === 'children' ? 'true' : 'false'"
            @click="setHierarchyMode('children')"
          >{{ tWithFallback('chat.groupManageChildren', '纳管子会话', 'Manage child sessions') }}</button>
        </div>

        <div v-if="showHierarchySearch" class="sidebar-hierarchy-search">
          <input
            v-model="hierarchyMenu.query"
            type="text"
            data-testid="sidebar-hierarchy-search"
            :placeholder="tWithFallback('chat.groupSearchPlaceholder', '搜索会话…', 'Search sessions…')"
            :aria-label="tWithFallback('chat.groupSearchPlaceholder', '搜索会话…', 'Search sessions…')"
          />
          <button
            v-if="hierarchyMenu.query"
            type="button"
            :title="tWithFallback('chat.groupClearSearch', '清空搜索', 'Clear search')"
            :aria-label="tWithFallback('chat.groupClearSearch', '清空搜索', 'Clear search')"
            @click="hierarchyMenu.query = ''"
          >×</button>
        </div>

        <div class="sidebar-hierarchy-candidates">
          <template v-if="hierarchyMenu.mode === 'parent'">
            <button
              v-for="candidate in hierarchyVisibleParentCandidates"
              :key="candidate.id"
              class="sidebar-hierarchy-candidate"
              type="button"
              role="menuitem"
              :title="formatSessionTitle(candidate)"
              @click="moveToParent(candidate)"
            >
              <span class="sidebar-hierarchy-parent-dot" aria-hidden="true"></span>
              <span class="sidebar-hierarchy-candidate-title">{{ formatSessionTitle(candidate) }}</span>
              <span class="sidebar-hierarchy-candidate-time">{{ formatHierarchyCandidateTime(candidate.updatedAt || candidate.createdAt) }}</span>
            </button>
          </template>
          <template v-else>
            <button
              v-for="candidate in hierarchyVisibleChildCandidates"
              :key="candidate.id"
              class="sidebar-hierarchy-candidate"
              :class="{ 'is-managed': candidate._hierarchyManaged }"
              type="button"
              role="menuitemcheckbox"
              data-testid="sidebar-managed-child"
              :aria-checked="candidate._hierarchyManaged ? 'true' : 'false'"
              :title="formatSessionTitle(candidate)"
              @click="toggleManagedChild(candidate)"
            >
              <span class="sidebar-hierarchy-checkbox" aria-hidden="true">{{ candidate._hierarchyManaged ? '✓' : '' }}</span>
              <span class="sidebar-hierarchy-candidate-title">{{ formatSessionTitle(candidate) }}</span>
              <span class="sidebar-hierarchy-candidate-time">{{ formatHierarchyCandidateTime(candidate.updatedAt || candidate.createdAt) }}</span>
            </button>
          </template>
          <div v-if="!hierarchyVisibleCandidates.length" class="sidebar-hierarchy-empty">
            {{ hierarchyEmptyLabel }}
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<script setup>
import { findFirstVisibleUserMessage } from '../utils/visibleUserMessages.mjs'
import { ref, computed, watch, nextTick, onMounted, onUnmounted, inject } from 'vue'
import { useI18n } from 'vue-i18n'
import { useKeyboardShortcuts } from '../../../composables/useKeyboardShortcuts.js'

const { t, locale } = useI18n()

function tWithFallback(key, zhFallback, enFallback = zhFallback, params = undefined) {
  const translated = params === undefined ? t(key) : t(key, params)
  if (translated && translated !== key) return translated
  return String(locale?.value || 'zh').toLowerCase().startsWith('zh') ? zhFallback : enFallback
}

function hierarchyChildrenCountLabel(count) {
  return tWithFallback(
    'chat.groupChildrenCount',
    `${count} 个子会话`,
    `${count} child sessions`,
    { n: count },
  )
}

const PAGE_SIZE = 100

const props = defineProps({
  sessions: {
    type: Array,
    default: () => []
  },
  activeId: {
    type: String,
    default: null
  },
  loading: {
    type: Boolean,
    default: false
  },
  sidebarOpen: {
    type: Boolean,
    default: true
  },
  runningCount: {
    type: Number,
    default: 0
  },
  newChatDisabled: {
    type: Boolean,
    default: false
  },
  refreshing: {
    type: Boolean,
    default: false
  },
  locked: {
    type: Boolean,
    default: false
  },
  // 项目设置
  projectCwd: {
    type: String,
    default: ''
  },
  projectAdditionalDirs: {
    type: Array,
    default: () => []
  },
  // 隐藏「项目设置/额外目录」区块（CodeBuddy 无额外目录能力，传 false）
  showProjectSettings: {
    type: Boolean,
    default: true
  },
  // 历史会话快捷键启用门禁比对的 agent key（与 codehubActiveAgent 同一命名空间）。
  // codeX 面板不传 → 'codex'；复用本组件的其它面板（codeBuddy）必须传自己的 key，
  // 否则门禁恒等于「当前 agent 是 codex」，隐藏实例会抢走 codex 的快捷键。
  agentKey: {
    type: String,
    default: 'codex'
  },
  // 会话标题格式化钩子（profile.history.formatTitle）；抛错回退本组件原实现。
  formatTitle: {
    type: Function,
    default: null
  },
  // 纯视觉子母关系与其纯函数模型由面板壳注入；未注入时保持原平铺行为。
  sessionHierarchy: {
    type: Object,
    default: () => ({ version: 1, relations: [], collapsedKeys: [] })
  },
  hierarchyModel: {
    type: Object,
    default: null
  },
})

const emit = defineEmits([
  'update:sidebarOpen',
  'switchTab',
  'requestDelete',
  'openSettings',
  'newChat',
  'refresh',
  'rename',
  'addDirectory',
  'removeDirectory',
  'update:sessionHierarchy',
])

// ── 键盘导航快捷键 ──
const { register } = useKeyboardShortcuts()
const _shortcutUnregisters = []

const codehubActiveAgent = inject('codehubActiveAgent', null)
const codehubSurfaceState = inject('codehubSurfaceState', null)

function isPanelActive() {
  if (codehubSurfaceState?.value?.active === false) return false
  if (!codehubActiveAgent) return true
  return codehubActiveAgent.value === props.agentKey
}

/** visibleDateGroups 展平为线性列表 */
const flatSessionList = computed(() => {
  const result = []
  for (const g of visibleDateGroups.value) {
    if (!g || !g.items) continue
    for (const s of g.items) {
      if (s && s.id) result.push(s)
    }
  }
  return result
})

const keyboardHighlightedId = ref(null)

async function scrollToHighlighted() {
  await nextTick()
  const el = document.querySelector(`.sidebar-item[data-kb-sid="${keyboardHighlightedId.value}"]`)
  if (el) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
}

function openHighlightedSession() {
  if (!keyboardHighlightedId.value) return
  if (!props.sidebarOpen) emit('update:sidebarOpen', true)
  if (flatSessionList.value.some(s => s.id === keyboardHighlightedId.value)) {
    emit('switchTab', keyboardHighlightedId.value)
  }
}

function clearKeyboardHighlight() {
  keyboardHighlightedId.value = null
}

function registerHistoryShortcuts() {
  _shortcutUnregisters.push(register('history.nextSession', async () => {
    if (!flatSessionList.value.length) return
    if (!props.sidebarOpen) {
      emit('update:sidebarOpen', true)
      await nextTick()
    }
    // 基准线：当前 keyboard 高亮 → 当前激活 session → 第一个
    const idx = keyboardHighlightedId.value
      ? flatSessionList.value.findIndex(s => s.id === keyboardHighlightedId.value)
      : (() => {
          const activeIdx = flatSessionList.value.findIndex(s => s.id === props.activeId)
          return activeIdx >= 0 ? activeIdx : 0
      })()
    // 循环下移：到底后回顶
    const nextIdx = (idx + 1) % flatSessionList.value.length
    keyboardHighlightedId.value = flatSessionList.value[nextIdx].id
    await scrollToHighlighted()
  }, { priority: 100, enabled: isPanelActive }))

  _shortcutUnregisters.push(register('history.prevSession', async () => {
    if (!flatSessionList.value.length) return
    if (!props.sidebarOpen) {
      emit('update:sidebarOpen', true)
      await nextTick()
    }
    // 基准线：当前 keyboard 高亮 → 当前激活 session → 第一个
    const idx = keyboardHighlightedId.value
      ? flatSessionList.value.findIndex(s => s.id === keyboardHighlightedId.value)
      : (() => {
          const activeIdx = flatSessionList.value.findIndex(s => s.id === props.activeId)
          return activeIdx >= 0 ? activeIdx : 0
      })()
    // 循环上移：到顶后回底
    const prevIdx = (idx - 1 + flatSessionList.value.length) % flatSessionList.value.length
    keyboardHighlightedId.value = flatSessionList.value[prevIdx].id
    await scrollToHighlighted()
  }, { priority: 100, enabled: isPanelActive }))

  _shortcutUnregisters.push(register('history.openSession', () => {
    openHighlightedSession()
  }, { priority: 100, enabled: isPanelActive }))
}

onMounted(() => {
  registerHistoryShortcuts()
})

onUnmounted(() => {
  _shortcutUnregisters.forEach(fn => fn())
  _shortcutUnregisters.length = 0
})

const psExpanded = ref(!!(props.projectAdditionalDirs?.length))

// 额外目录从无到有时自动展开，从有到无时自动收起
watch(() => props.projectAdditionalDirs?.length || 0, (len, prev) => {
  if (prev === 0 && len > 0) psExpanded.value = true
  else if (prev > 0 && len === 0) psExpanded.value = false
})

function removeDir(index) {
  emit('removeDirectory', index)
}

// 当前日期标签
const todayLabel = ref(t('dateGroup.today'))
const yesterdayLabel = ref(t('dateGroup.yesterday'))
const pastWeekLabel = ref(t('dateGroup.pastWeek'))
const olderLabel = ref(t('dateGroup.older'))

// 搜索
const searchQuery = ref('')

// 分页
const loadedCount = ref(PAGE_SIZE)
const loadingMore = ref(false)

// 同一会话（同一 CLI sessionId / transcript / chatKey 映射）只显示一行：
// 扫描摘要（时间/大小/标题）与运行态（蓝点/状态/消息）合并到同一代表项。
function normalizeSidebarPath(value) {
  return typeof value === 'string' ? value.replace(/\\/g, '/').trim().toLowerCase() : ''
}

function sidebarSessionKeyVariants(rawKey) {
  const variants = []
  let key = String(rawKey || '').trim()
  if (!key) return variants
  const add = (value) => { if (value && !variants.includes(value)) variants.push(value) }
  add(key)
  for (let guard = 0; guard < 8; guard++) {
    let next = ''
    if (key.startsWith('session-')) {
      next = key.slice('session-'.length)
    } else {
      const prefixed = key.match(/^[a-z0-9][a-z0-9_-]*?-session-(.+)$/i)
      if (prefixed) next = prefixed[1]
    }
    if (!next || next === key) break
    key = next
    add(key)
  }
  return variants
}

function sidebarIsPlaceholderCliId(session) {
  const cli = String(session?.cliSessionId || '').trim()
  if (!cli) return true
  const sessionId = String(session?.sessionId || '').trim()
  if (!sessionId) return false
  if (cli === sessionId) return true
  const sessionVariants = sidebarSessionKeyVariants(sessionId)
  const looksOrchestrated = sessionVariants.some(
    variant => variant.startsWith('session-orch-') || variant.startsWith('orch-'),
  )
  if (!looksOrchestrated) return false
  const cliVariants = sidebarSessionKeyVariants(cli)
  return cliVariants.some(variant => sessionVariants.includes(variant))
}

function sidebarSessionIdentityKeys(session) {
  const keys = []
  const add = (key) => { if (key && !keys.includes(key)) keys.push(key) }
  for (const variant of sidebarSessionKeyVariants(session?.sessionId)) add(`session:${variant}`)
  for (const variant of sidebarSessionKeyVariants(session?.chatKey)) add(`session:${variant}`)
  const id = String(session?.id || '').trim()
  if (id) {
    add(`id:${id}`)
    if (id.startsWith('chat-')) {
      for (const variant of sidebarSessionKeyVariants(id.slice('chat-'.length))) add(`session:${variant}`)
    }
  }
  const cli = String(session?.cliSessionId || '').trim()
  if (cli && !sidebarIsPlaceholderCliId(session)) add(`sid:${cli}`)
  const expected = String(session?._expectedCliSessionId || '').trim()
  if (expected) add(`sid:${expected}`)
  const filePath = normalizeSidebarPath(session?.filePath)
  if (filePath) add(`path:${filePath}`)
  return keys
}

function sidebarTimeValue(value) {
  if (!value) return 0
  const time = new Date(value).getTime()
  return Number.isFinite(time) ? time : 0
}

function mergeSidebarSessionGroup(group, activeId) {
  if (!Array.isArray(group) || group.length <= 1) return group?.[0] || null
  const primary = group.find(session => session.id === activeId)
    || group.find(session => session.thinking)
    || group.find(session => Array.isArray(session.messages) && session.messages.length > 0)
    || group[0]
  const merged = { ...primary }
  for (const other of group) {
    if (!other || other === primary) continue
    if (!merged.filePath && other.filePath) merged.filePath = other.filePath
    if (!merged.cwd && other.cwd) merged.cwd = other.cwd
    if (!merged.createdAt && other.createdAt) merged.createdAt = other.createdAt
    if (!merged.cliSessionId && other.cliSessionId) merged.cliSessionId = other.cliSessionId
    if (sidebarIsPlaceholderCliId(merged) && other.cliSessionId && !sidebarIsPlaceholderCliId(other)) {
      merged.cliSessionId = other.cliSessionId
    }
    if (!merged._expectedCliSessionId && other._expectedCliSessionId) {
      merged._expectedCliSessionId = other._expectedCliSessionId
    }
    const timeA = sidebarTimeValue(merged.updatedAt)
    const timeB = sidebarTimeValue(other.updatedAt)
    if (timeB > timeA) merged.updatedAt = other.updatedAt
    const sizeA = Number(merged.fileSize) || 0
    const sizeB = Number(other.fileSize) || 0
    if (sizeB > sizeA) merged.fileSize = other.fileSize
    const currentUserTitle = Boolean(merged._userRenamed || merged.titleSource === 'user')
    const otherUserTitle = Boolean(other._userRenamed || other.titleSource === 'user')
    if (otherUserTitle && !currentUserTitle && other.name) {
      merged.name = other.name
      merged.titleSource = 'user'
      merged._userRenamed = true
    } else if (!currentUserTitle && !merged.name && other.name) {
      merged.name = other.name
      if (other.titleSource) merged.titleSource = other.titleSource
    }
  }
  merged.thinking = group.some(session => Boolean(session?.thinking))
  return merged
}

function mergeSidebarSessions(sessions, activeId) {
  const list = Array.isArray(sessions) ? sessions : []
  const groups = []
  const indexByKey = new Map()
  for (const session of list) {
    if (!session) continue
    const keys = sidebarSessionIdentityKeys(session)
    let groupIndex = null
    for (const key of keys) {
      if (indexByKey.has(key)) { groupIndex = indexByKey.get(key); break }
    }
    if (groupIndex == null) {
      groupIndex = groups.length
      groups.push([session])
    } else {
      groups[groupIndex].push(session)
    }
    for (const key of keys) indexByKey.set(key, groupIndex)
  }
  return groups.map(group => mergeSidebarSessionGroup(group, activeId)).filter(Boolean)
}

const mergedSessions = computed(() => mergeSidebarSessions(props.sessions, props.activeId))

// 子母聚合投影：整组参与搜索、日期分组与排序；渲染行仍保留原 session 字段。
const hierarchyProjection = computed(() => {
  const query = searchQuery.value.trim()
  const matches = session => formatSessionTitle(session).toLowerCase().includes(query.toLowerCase())
  if (props.hierarchyModel?.buildSessionHierarchyProjection) {
    return props.hierarchyModel.buildSessionHierarchyProjection(
      mergedSessions.value,
      props.sessionHierarchy,
      { activeId: props.activeId, searchQuery: query, matches },
    )
  }
  const units = mergedSessions.value
    .filter(session => !query || matches(session))
    .map((session, parentIndex) => ({
      parent: session,
      children: [],
      visibleChildren: [],
      collapsed: false,
      hasRunningChildren: false,
      groupTime: sidebarTimeValue(session.updatedAt || session.createdAt),
      groupUpdatedAt: session.updatedAt || session.createdAt || null,
      parentIndex,
    }))
    .sort((a, b) => b.groupTime - a.groupTime || a.parentIndex - b.parentIndex)
  return { units, parentByChild: new Map() }
})
const hierarchyUnits = computed(() => hierarchyProjection.value.units || [])

// 按整组最新活跃时间归入日期分组，组内同样倒序，杜绝无关会话插入母子之间。
const groupedByDate = computed(() => {
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const yesterday = new Date(today)
  yesterday.setDate(yesterday.getDate() - 1)
  const lastWeek = new Date(today)
  lastWeek.setDate(lastWeek.getDate() - 7)
  const result = { today: [], yesterday: [], pastWeek: [], older: [] }

  for (const unit of hierarchyUnits.value) {
    if (!unit.groupUpdatedAt) {
      result.today.push(unit)
      continue
    }
    const sessionDate = new Date(unit.groupUpdatedAt)
    if (sessionDate >= today) result.today.push(unit)
    else if (sessionDate >= yesterday) result.yesterday.push(unit)
    else if (sessionDate >= lastWeek) result.pastWeek.push(unit)
    else result.older.push(unit)
  }
  return result
})

function parentHierarchyRow(unit) {
  return {
    ...unit.parent,
    _hierarchy: {
      isChild: false,
      parentId: '',
      childCount: unit.children.length,
      collapsed: unit.collapsed,
      hasRunningChildren: unit.hasRunningChildren,
    },
  }
}

function childHierarchyRow(child, unit, index) {
  return {
    ...child,
    _hierarchy: {
      isChild: true,
      parentId: unit.parent.id,
      childCount: 0,
      collapsed: false,
      hasRunningChildren: false,
      isLastChild: index === unit.visibleChildren.length - 1,
    },
  }
}

// 分页以顶层会话组为单位，不会在母子之间截断。flatSessionList 因而只含可见行。
// 这是不含悬停冻结的「最新真实」分组；对外渲染一律经下面的 visibleDateGroups。
const liveDateGroups = computed(() => {
  const limit = loadedCount.value
  const groups = [
    { key: 'today', label: todayLabel.value, items: [] },
    { key: 'yesterday', label: yesterdayLabel.value, items: [] },
    { key: 'pastWeek', label: pastWeekLabel.value, items: [] },
    { key: 'older', label: olderLabel.value, items: [] },
  ]
  let count = 0
  for (const g of groups) {
    const allUnits = groupedByDate.value[g.key] || []
    for (const unit of allUnits) {
      if (count >= limit) break
      g.items.push(parentHierarchyRow(unit))
      if (!unit.collapsed) {
        unit.visibleChildren.forEach((child, index) => {
          g.items.push(childHierarchyRow(child, unit, index))
        })
      }
      count++
    }
    if (count >= limit) break
  }
  return groups
})

// ── 鼠标悬停防跳保护 ──
// 鼠标停在会话列表上时冻结各行的相对次序：后台会话完工置顶只会实时改变状态点 / 标题 /
// 时间文字与高亮，不会让伸手正要点的那一行在落指前被顶走。行内容始终取最新数据，只有顺序被冻结。
// 「解除」= 立即回到最新真实排序。触发边界：鼠标移出列表、会话总数增减、搜索词变化、
// 子母分组的展开 / 折叠 / 归属变化、点击顶栏刷新。指针仍停在列表内时解除后立即以最新
// 结构重新冻结（用户刚点了折叠按钮，手还在列表上，保护不能就此失效）。
const isListPointerHovering = ref(false)
// 冻结快照：各日期分组当时可见行的 id 序列。只存 id，不持有任何 session 对象
const frozenRowOrder = ref(null)

function snapshotRowOrder(groups) {
  return groups.map(group => ({ key: group.key, ids: group.items.map(row => row.id) }))
}

function onListPointerEnter() {
  isListPointerHovering.value = true
  frozenRowOrder.value = snapshotRowOrder(liveDateGroups.value)
}

function onListPointerLeave() {
  isListPointerHovering.value = false
  frozenRowOrder.value = null
}

function refreshRowOrderFreeze() {
  frozenRowOrder.value = isListPointerHovering.value ? snapshotRowOrder(liveDateGroups.value) : null
}

function onRefreshClick() {
  // 用户主动刷新列表：即便指针仍算作悬停（触摸 / 手写笔），也直接回到最新真实排序
  refreshRowOrderFreeze()
  emit('refresh')
}

// 只描述「谁挂在谁下面、谁折叠了」的结构签名，不含任何时间排序：后台会话完工只改顺序，
// 不会改它；而归属变化 / 折叠展开 / 同一会话的扫描行与运行行合并成一行都会改它。
// 不能直接 watch props.sessionHierarchy——面板壳每次会话身份字段变化（如完工时绑定
// cliSessionId）都会换一个内容等价的新对象，按引用解除会让保护恰好在完工瞬间失效。
// 注意 units 本身就是按时间排好序的，签名必须先按分组排序再拼接，否则顺序一变签名就变。
const hierarchyStructureSignature = computed(() => hierarchyUnits.value
  .map(unit => `${unit.parent.id}:${unit.collapsed ? '1' : '0'}:${unit.children.map(child => child.id).sort().join(',')}`)
  .sort()
  .join('|'))

watch(() => props.sessions.length, refreshRowOrderFreeze)
watch(searchQuery, refreshRowOrderFreeze)
watch(hierarchyStructureSignature, refreshRowOrderFreeze)
// 列表随侧栏收起而卸载时浏览器不会再派发 pointerleave：不能留下一份没有鼠标的冻结
watch(() => props.sidebarOpen, (open) => {
  if (!open) onListPointerLeave()
})

// 真正渲染的分组：未悬停即最新结果；悬停期间分组归属与行次序沿用冻结快照，行对象换成
// 最新（标题 / 状态点 / 时间 / 高亮实时）。快照里没有的可见行（如悬停时点了「加载更多」）
// 按最新顺序补在其所在分组末尾；快照里已不可见的行直接跳过。
const visibleDateGroups = computed(() => {
  const live = liveDateGroups.value
  const frozen = isListPointerHovering.value ? frozenRowOrder.value : null
  if (!frozen) return live
  const liveRows = new Map()
  for (const group of live) {
    for (const row of group.items) liveRows.set(row.id, row)
  }
  const placed = new Set()
  return live.map(group => {
    const snapshot = frozen.find(entry => entry.key === group.key)
    const items = []
    for (const id of snapshot ? snapshot.ids : []) {
      const row = liveRows.get(id)
      if (row && !placed.has(id)) {
        placed.add(id)
        items.push(row)
      }
    }
    for (const row of group.items) {
      if (!placed.has(row.id)) {
        placed.add(row.id)
        items.push(row)
      }
    }
    return { ...group, items }
  })
})

const hasMore = computed(() => loadedCount.value < hierarchyUnits.value.length)
const totalFiltered = computed(() => hierarchyUnits.value.length)

const hasAnyVisible = computed(() => {
  return visibleDateGroups.value.some(g => g.items.length > 0)
})

function loadMore() {
  loadingMore.value = true
  setTimeout(() => {
    loadedCount.value += PAGE_SIZE
    loadingMore.value = false
  }, 200)
}

function onScroll(e) {
  closeHierarchyMenu()
  const el = e.target
  if (el.scrollTop + el.clientHeight >= el.scrollHeight - 10 && hasMore.value && !loadingMore.value) {
    loadMore()
  }
}

// 搜索/数据变化时重置分页
watch([searchQuery, () => props.sessions], () => {
  loadedCount.value = PAGE_SIZE
})

// ── 键盘高亮清除：搜索变化 / activeId 变化 ──
watch(() => props.activeId, clearKeyboardHighlight)
watch(searchQuery, clearKeyboardHighlight)

// ── 子母归属、折叠记忆与原生拖拽 ──
const hierarchyMenu = ref(null)
const hierarchyMenuRef = ref(null)
const draggingSession = ref(null)
const dropParentId = ref(null)

const draggingIsChild = computed(() => Boolean(draggingSession.value?._hierarchy?.isChild))

function emitHierarchy(next) {
  if (!next || !props.hierarchyModel) return
  // 面板壳更新 props 前也保留最新快照，连续勾选不会基于旧关系覆盖前一次操作。
  if (hierarchyMenu.value) hierarchyMenu.value.hierarchy = next
  emit('update:sessionHierarchy', next)
}

function menuHierarchyState() {
  return hierarchyMenu.value?.hierarchy || props.sessionHierarchy
}

function buildHierarchyMenuProjection() {
  const model = props.hierarchyModel
  if (!hierarchyMenu.value?.session || !model?.buildSessionHierarchyProjection) return null
  return model.buildSessionHierarchyProjection(
    mergedSessions.value,
    menuHierarchyState(),
    { activeId: props.activeId, searchQuery: '' },
  )
}

function toggleParentCollapse(parent) {
  const model = props.hierarchyModel
  if (!model?.setSessionCollapsed) return
  const collapsed = model.isSessionCollapsed(props.sessionHierarchy, parent, mergedSessions.value)
  emitHierarchy(model.setSessionCollapsed(
    props.sessionHierarchy,
    parent,
    !collapsed,
    mergedSessions.value,
  ))
}

const hierarchyParentCandidates = computed(() => {
  const source = hierarchyMenu.value?.session
  const model = props.hierarchyModel
  const projection = buildHierarchyMenuProjection()
  if (!source || !projection || !model?.sameSessionIdentity) return []
  const currentParentId = source._hierarchy?.parentId || ''
  return projection.units
    .map(unit => unit.parent)
    .filter(candidate => candidate.id !== source.id && candidate.id !== currentParentId)
    .filter(candidate => !model.sameSessionIdentity(candidate, source))
})

const hierarchyChildCandidates = computed(() => {
  const source = hierarchyMenu.value?.session
  const model = props.hierarchyModel
  const projection = buildHierarchyMenuProjection()
  if (!source || source._hierarchy?.isChild || !projection || !model?.sameSessionIdentity) return []
  const currentUnit = projection.units.find(unit => model.sameSessionIdentity(unit.parent, source))
  if (!currentUnit) return []
  const managed = currentUnit.children.map(child => ({ ...child, _hierarchyManaged: true }))
  const standalone = projection.units
    .filter(unit => unit !== currentUnit && unit.children.length === 0)
    .map(unit => unit.parent)
    .filter(candidate => !model.sameSessionIdentity(candidate, source))
    .map(candidate => ({ ...candidate, _hierarchyManaged: false }))
  return [...managed, ...standalone]
})

function hierarchyMatchesMenuQuery(candidate, query) {
  const normalized = String(query || '').trim().toLowerCase()
  return !normalized || formatSessionTitle(candidate).toLowerCase().includes(normalized)
}

const hierarchyVisibleParentCandidates = computed(() => (
  hierarchyParentCandidates.value.filter(candidate => (
    hierarchyMatchesMenuQuery(candidate, hierarchyMenu.value?.query)
  ))
))

const hierarchyVisibleChildCandidates = computed(() => (
  hierarchyChildCandidates.value.filter(candidate => (
    hierarchyMatchesMenuQuery(candidate, hierarchyMenu.value?.query)
  ))
))

const hierarchyVisibleCandidates = computed(() => (
  hierarchyMenu.value?.mode === 'children'
    ? hierarchyVisibleChildCandidates.value
    : hierarchyVisibleParentCandidates.value
))

const hierarchyCandidateTotal = computed(() => (
  hierarchyMenu.value?.mode === 'children'
    ? hierarchyChildCandidates.value.length
    : hierarchyParentCandidates.value.length
))

const showHierarchySearch = computed(() => (
  hierarchyCandidateTotal.value > 4 || Boolean(hierarchyMenu.value?.query?.trim())
))

const hierarchyEmptyLabel = computed(() => {
  if (hierarchyMenu.value?.query?.trim()) {
    return tWithFallback('chat.groupNoSearchResults', '没有匹配的会话', 'No matching sessions')
  }
  return hierarchyMenu.value?.mode === 'children'
    ? tWithFallback('chat.groupNoChildCandidates', '暂无可纳管的独立会话', 'No standalone sessions available to manage')
    : tWithFallback('chat.groupNoParentCandidates', '暂无可归属的母会话', 'No available parent sessions')
})

const hierarchyParentTabLabel = computed(() => (
  hierarchyMenu.value?.session?._hierarchy?.isChild
    ? tWithFallback('chat.groupMoveToOtherParent', '归入其他母会话', 'Move under another parent')
    : tWithFallback('chat.groupMoveToParent', '归入母会话', 'Move under parent')
))

const hierarchyCurrentParent = computed(() => {
  const source = hierarchyMenu.value?.session
  const model = props.hierarchyModel
  const projection = buildHierarchyMenuProjection()
  if (!source || !projection || !model?.sameSessionIdentity) return null
  return projection.units.find(unit => (
    unit.children.some(child => model.sameSessionIdentity(child, source))
  ))?.parent || null
})

const hierarchyCurrentParentLabel = computed(() => {
  const name = hierarchyCurrentParent.value ? formatSessionTitle(hierarchyCurrentParent.value) : '—'
  return tWithFallback(
    'chat.groupCurrentParent',
    `当前母会话：${name}`,
    `Current parent: ${name}`,
    { name },
  )
})

function hierarchyRoleLabel(session) {
  if (session?._hierarchy?.isChild) {
    return tWithFallback('chat.groupRoleChild', '子会话', 'Child')
  }
  const count = Number(session?._hierarchy?.childCount) || 0
  if (count > 0) {
    return tWithFallback('chat.groupRoleParent', `母会话 · ${count}`, `Parent · ${count}`, { n: count })
  }
  return tWithFallback('chat.groupRoleStandalone', '独立', 'Standalone')
}

function formatHierarchyCandidateTime(timestamp) {
  if (!timestamp) return ''
  const date = new Date(timestamp)
  if (!Number.isFinite(date.getTime())) return ''
  const now = new Date()
  const sameDay = date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  if (!sameDay) return `${month}-${day}`
  const hours = String(date.getHours()).padStart(2, '0')
  const minutes = String(date.getMinutes()).padStart(2, '0')
  return `${hours}:${minutes}`
}

function refreshHierarchyMenuSession() {
  const menu = hierarchyMenu.value
  const model = props.hierarchyModel
  const projection = buildHierarchyMenuProjection()
  if (!menu || !projection || !model?.sameSessionIdentity) return
  const source = menu.session
  for (const unit of projection.units) {
    if (model.sameSessionIdentity(unit.parent, source)) {
      menu.session = parentHierarchyRow(unit)
      return
    }
    const childIndex = unit.children.findIndex(child => model.sameSessionIdentity(child, source))
    if (childIndex >= 0) {
      menu.session = {
        ...unit.children[childIndex],
        _hierarchy: {
          isChild: true,
          parentId: unit.parent.id,
          childCount: 0,
          collapsed: false,
          hasRunningChildren: false,
          isLastChild: childIndex === unit.children.length - 1,
        },
      }
      return
    }
  }
}

function adjustHierarchyMenuPosition() {
  const menu = hierarchyMenu.value
  const rect = hierarchyMenuRef.value?.getBoundingClientRect?.()
  if (!menu || !rect || typeof window === 'undefined') return
  const viewportWidth = window.innerWidth || 1024
  const viewportHeight = window.innerHeight || 768
  let x = menu.x
  let y = menu.y
  if (rect.right > viewportWidth - 10) x -= rect.right - (viewportWidth - 10)
  if (rect.bottom > viewportHeight - 10) y -= rect.bottom - (viewportHeight - 10)
  if (rect.left < 10 || x < 10) x = 10
  if (rect.top < 10 || y < 10) y = 10
  menu.x = x
  menu.y = y
}

function closeHierarchyMenu() {
  hierarchyMenu.value = null
}

function openHierarchyMenu(session, event) {
  if (!props.hierarchyModel) return
  closeHierarchyMenu()
  const rect = event?.currentTarget?.getBoundingClientRect?.()
  if (!rect) return
  const themeOwner = event?.currentTarget?.closest?.('[class*="cc-theme-"]') || document.body
  const themeClass = String(themeOwner?.className || '').match(/\bcc-theme-(dark|light|blue|brown)\b/)?.[0]
    || 'cc-theme-dark'
  const width = 268
  const viewportWidth = window.innerWidth || 1024
  const viewportHeight = window.innerHeight || 768
  let x = rect.right + 6
  if (x + width > viewportWidth - 10) x = rect.left - width - 6
  x = Math.max(10, Math.min(x, viewportWidth - width - 10))
  const y = Math.max(10, Math.min(rect.bottom + 4, viewportHeight - 320))
  const hasChildren = !session._hierarchy?.isChild && session._hierarchy?.childCount > 0
  hierarchyMenu.value = {
    session,
    x,
    y,
    themeClass,
    mode: hasChildren ? 'children' : 'parent',
    query: '',
    hierarchy: props.sessionHierarchy,
  }
  refreshHierarchyMenuSession()
  nextTick(adjustHierarchyMenuPosition)
}

function setHierarchyMode(mode) {
  const menu = hierarchyMenu.value
  if (!menu || !['parent', 'children'].includes(mode)) return
  if (mode === 'children' && menu.session?._hierarchy?.isChild) return
  if (menu.mode !== mode) {
    menu.mode = mode
    menu.query = ''
    nextTick(adjustHierarchyMenuPosition)
  }
}

function moveToParent(parent) {
  const source = hierarchyMenu.value?.session
  const model = props.hierarchyModel
  if (!source || !parent || !model?.setSessionParent) return
  emitHierarchy(model.setSessionParent(
    menuHierarchyState(),
    source,
    parent,
    mergedSessions.value,
    { expandParent: true },
  ))
  closeHierarchyMenu()
}

function toggleManagedChild(candidate) {
  const source = hierarchyMenu.value?.session
  const model = props.hierarchyModel
  if (!source || source._hierarchy?.isChild || !candidate || !model) return
  const next = candidate._hierarchyManaged
    ? model.detachSessionToStandalone?.(menuHierarchyState(), candidate, mergedSessions.value)
    : model.setSessionParent?.(
      menuHierarchyState(),
      candidate,
      source,
      mergedSessions.value,
      { expandParent: true },
    )
  if (!next) return
  emitHierarchy(next)
  refreshHierarchyMenuSession()
  nextTick(adjustHierarchyMenuPosition)
}

function detachFromHierarchy() {
  const source = hierarchyMenu.value?.session
  const model = props.hierarchyModel
  if (!source || !model?.detachSessionToStandalone) return
  emitHierarchy(model.detachSessionToStandalone(menuHierarchyState(), source, mergedSessions.value))
  closeHierarchyMenu()
}

function ungroupChildren() {
  const source = hierarchyMenu.value?.session
  const model = props.hierarchyModel
  if (!source || !model?.ungroupSessionChildren) return
  emitHierarchy(model.ungroupSessionChildren(menuHierarchyState(), source, mergedSessions.value))
  closeHierarchyMenu()
}

watch(() => props.sessionHierarchy, next => {
  if (!hierarchyMenu.value) return
  hierarchyMenu.value.hierarchy = next
  refreshHierarchyMenuSession()
})

function onHierarchyDocumentPointerdown(event) {
  if (!hierarchyMenu.value) return
  const target = event.target
  if (hierarchyMenuRef.value?.contains?.(target)) return
  if (target?.closest?.('[data-testid="sidebar-hierarchy-btn"]')) return
  closeHierarchyMenu()
}

function onHierarchyDocumentKeydown(event) {
  if (event.key === 'Escape') {
    closeHierarchyMenu()
    onSessionDragEnd()
  }
}

function onHierarchyGlobalScroll(event) {
  if (hierarchyMenuRef.value?.contains?.(event.target)) return
  closeHierarchyMenu()
}

onMounted(() => {
  document.addEventListener('pointerdown', onHierarchyDocumentPointerdown, true)
  document.addEventListener('keydown', onHierarchyDocumentKeydown, true)
  document.addEventListener('scroll', onHierarchyGlobalScroll, true)
  window.addEventListener('resize', closeHierarchyMenu)
})

onUnmounted(() => {
  document.removeEventListener('pointerdown', onHierarchyDocumentPointerdown, true)
  document.removeEventListener('keydown', onHierarchyDocumentKeydown, true)
  document.removeEventListener('scroll', onHierarchyGlobalScroll, true)
  window.removeEventListener('resize', closeHierarchyMenu)
})

function onSessionDragStart(session, event) {
  if (renamingId.value === session.id || !props.hierarchyModel) {
    event.preventDefault()
    return
  }
  closeHierarchyMenu()
  draggingSession.value = session
  dropParentId.value = null
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('application/x-mindcraft-session', String(session.id || ''))
    event.dataTransfer.setData('text/plain', String(session.id || ''))
  }
}

function canDropOnParent(target) {
  const source = draggingSession.value
  const model = props.hierarchyModel
  if (!source || !target || target._hierarchy?.isChild || !model?.sameSessionIdentity) return false
  if (target.id === source.id || target.id === source._hierarchy?.parentId) return false
  return !model.sameSessionIdentity(source, target)
}

function onSessionDragOver(target, event) {
  if (!canDropOnParent(target)) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  dropParentId.value = target.id
}

function onSessionDragLeave(target) {
  if (dropParentId.value === target.id) dropParentId.value = null
}

function onSessionDragEnd() {
  draggingSession.value = null
  dropParentId.value = null
}

function onSessionDrop(parent, event) {
  if (!canDropOnParent(parent)) return
  event.preventDefault()
  event.stopPropagation()
  const source = draggingSession.value
  const model = props.hierarchyModel
  emitHierarchy(model.setSessionParent(
    props.sessionHierarchy,
    source,
    parent,
    mergedSessions.value,
    { expandParent: true },
  ))
  onSessionDragEnd()
}

function onDetachDrop(event) {
  event.preventDefault()
  const source = draggingSession.value
  const model = props.hierarchyModel
  if (source?._hierarchy?.isChild && model?.detachSessionToStandalone) {
    emitHierarchy(model.detachSessionToStandalone(props.sessionHierarchy, source, mergedSessions.value))
  }
  onSessionDragEnd()
}

// 重命名
const renamingId = ref(null)
const renameText = ref('')
const renameInputRef = ref(null)

function focusRenameInput() {
  const raw = Array.isArray(renameInputRef.value) ? renameInputRef.value[0] : renameInputRef.value
  const el = raw?.$el || raw
  if (typeof el?.focus === 'function') el.focus()
  if (typeof el?.select === 'function') el.select()
}

function startRename(session) {
  closeHierarchyMenu()
  onSessionDragEnd()
  renamingId.value = session.id
  renameText.value = formatSessionTitle(session)
  nextTick(focusRenameInput)
}

function confirmRename(session) {
  const newName = renameText.value.trim()
  if (newName && newName !== formatSessionTitle(session)) {
    emit('rename', session, newName)
  }
  renamingId.value = null
  renameText.value = ''
}

function cancelRename() {
  renamingId.value = null
  renameText.value = ''
}

// 格式化会话标题
function formatSessionTitle(session) {
  if (typeof props.formatTitle === 'function') {
    try {
      const formatted = props.formatTitle(session, { t, agentKey: props.agentKey })
      if (typeof formatted === 'string' && formatted.trim()) return formatted
    } catch (_) { /* fall back to the shared implementation */ }
  }
  if (session.name && !session.name.includes('会话 ') && session.name !== `会话 ${session.id.slice(0, 8)}`) {
    return session.name.slice(0, 35)
  }
  const idPrefix = `会话 ${session.id.slice(0, 8)}`
  if (session.messages && session.messages.length > 0) {
    const firstUserMsg = findFirstVisibleUserMessage(session.messages)
    if (firstUserMsg) {
      let content = ''
      if (typeof firstUserMsg.content === 'string') {
        content = firstUserMsg.content
      } else if (Array.isArray(firstUserMsg.content)) {
        content = firstUserMsg.content
          .filter(c => c.type === 'text' && c.text && !c.text.trim().startsWith('<ide_'))
          .map(c => c.text)
          .join('\n')
      }
      if (content && content.trim()) {
        return content.slice(0, 25).trim() + (content.length > 25 ? '...' : '')
      }
    }
  }
  return idPrefix
}

// 格式化文件大小
function formatFileSize(bytes) {
  if (!bytes || bytes === 0) return '?'
  const k = 1024
  const sizes = ['B', 'KB', 'MB', 'GB']
  const i = Math.floor(Math.log(bytes) / Math.log(k))
  return `${(bytes / Math.pow(k, i)).toFixed(1)} ${sizes[i]}`
}

function formatSessionName(session) {
  return formatSessionTitle(session)
}

/** 侧栏副标题：有会话文件的显示「时间 · 大小」；还没有会话文件的新会话只显示「草稿」，
 *  不再出现「时间 · ?」这种缺一半的元信息 */
function formatSessionMeta(session) {
  const size = Number(session.fileSize)
  if (size > 0) {
    const time = formatSessionTime(session.updatedAt)
    return time ? `${time} · ${formatFileSize(size)}` : formatFileSize(size)
  }
  // 运行中或已绑定 CLI 会话必已发出消息，直接短路避免把侧栏模板绑定到后台会话的 messages 数组
  if (session.thinking || session._awaitingDone || session.cliSessionId) {
    return formatSessionTime(session.updatedAt)
  }
  // 没有文件大小：尚未发送的新会话是草稿；已经发过消息但大小未知的只显示时间。
  // 只看用户消息——切换 API 配置时产品会往新对话里插一条 role 为 system 的提示，那不算发送过。
  const sent = Array.isArray(session.messages) && session.messages.some(message => message && message.role === 'user')
  return sent ? formatSessionTime(session.updatedAt) : t('chat.draft')
}

function formatSessionTime(timestamp) {
  if (!timestamp) return ''
  const date = new Date(timestamp)
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const sessionDate = new Date(date.getFullYear(), date.getMonth(), date.getDate())
  if (sessionDate.getTime() === today.getTime()) {
    const hours = date.getHours().toString().padStart(2, '0')
    const minutes = date.getMinutes().toString().padStart(2, '0')
    return `${hours}:${minutes}`
  }
  const yesterday = new Date(today)
  yesterday.setDate(yesterday.getDate() - 1)
  if (sessionDate.getTime() === yesterday.getTime()) {
    const hours = date.getHours().toString().padStart(2, '0')
    const minutes = date.getMinutes().toString().padStart(2, '0')
    return `${t('time.yesterday')} ${hours}:${minutes}`
  }
  const year = date.getFullYear()
  const month = (date.getMonth() + 1).toString().padStart(2, '0')
  const day = date.getDate().toString().padStart(2, '0')
  const hours = date.getHours().toString().padStart(2, '0')
  const minutes = date.getMinutes().toString().padStart(2, '0')
  return `${year}-${month}-${day} ${hours}:${minutes}`
}
</script>

<style scoped>
.cc-sidebar {
  box-sizing: border-box;
  width: 220px;
  height: 100%;
  min-height: 0;
  flex-shrink: 0;
  background: var(--cc-panel-bg);
  border-right: 1px solid var(--cc-panel-border);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  transition: width 0.2s;
}
.cc-sidebar.collapsed {
  width: 28px;
}
.cc-sidebar.collapsed .sidebar-header {
  height: auto;
  min-height: 30px;
  flex-direction: column;
  justify-content: flex-start;
  gap: 6px;
  padding: 4px 1px 6px;
}
.cc-sidebar.collapsed .sidebar-header-actions {
  justify-content: center;
}
.sidebar-running-badge {
  box-sizing: border-box;
  min-width: 22px;
  height: 16px;
  padding: 0 3px;
  border-radius: 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 2px;
  background: var(--cc-panel-item-active);
  color: var(--cc-primary);
  font-size: 9px;
  line-height: 1;
  font-variant-numeric: tabular-nums;
  user-select: none;
  flex-shrink: 0;
}
.sidebar-running-dot {
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: currentColor;
  animation: thinking-pulse 1.2s ease-in-out infinite;
  flex-shrink: 0;
}

.sidebar-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 30px;
  padding: 0 8px;
  flex-shrink: 0;
  border-bottom: 1px solid var(--cc-border);
}
.sidebar-refresh-btn {
  font-size: 11px;
  color: var(--cc-panel-title);
  font-weight: 600;
  letter-spacing: 0.05em;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  line-height: 1;
  cursor: pointer;
  user-select: none;
  background: none;
  border: none;
  padding: 2px 6px;
  border-radius: 4px;
  font-family: inherit;
}
.sidebar-refresh-btn:hover:not(:disabled) {
  background: var(--cc-panel-item-hover);
  color: var(--cc-primary);
}
.sidebar-refresh-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
  pointer-events: none;
}
.sidebar-header-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}
.sidebar-toggle {
  width: 22px;
  height: 22px;
  border-radius: 4px;
  background: none;
  border: none;
  color: var(--cc-panel-text);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
}
.sidebar-toggle:hover {
  background: var(--cc-panel-item-hover);
  color: var(--cc-primary);
}
.sidebar-refresh-btn svg.spinning {
  animation: spin 1s linear infinite;
}
@keyframes spin {
  from { transform: rotate(0deg) }
  to { transform: rotate(360deg) }
}

.sidebar-new-chat {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  margin: 8px 8px 4px;
  padding: 6px 10px;
  border-radius: 6px;
  border: 1px solid var(--cc-border);
  background: var(--cc-bg-secondary);
  color: var(--cc-text-tertiary);
  font-size: 12px;
  cursor: pointer;
  flex-shrink: 0;
  transition: background 0.12s, color 0.12s, border-color 0.12s;
}
.new-chat-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  line-height: 1;
}
.sidebar-new-chat span {
  line-height: 1;
}
.sidebar-new-chat:hover:not(:disabled) {
  background: var(--cc-bg-elevated);
  color: var(--cc-primary);
  border-color: var(--cc-primary);
}
.sidebar-new-chat:disabled {
  opacity: 0.45;
  cursor: not-allowed;
  pointer-events: none;
}

/* 搜索框 */
.sidebar-search {
  position: relative;
  padding: 4px 8px;
  flex-shrink: 0;
}
.search-icon {
  position: absolute;
  left: 14px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--cc-text-muted);
  pointer-events: none;
}
.search-input {
  width: 100%;
  padding: 5px 8px 5px 28px;
  border-radius: 6px;
  border: 1px solid var(--cc-border);
  background: var(--cc-bg-secondary);
  color: var(--cc-text);
  font-size: 12px;
  outline: none;
  box-sizing: border-box;
}
.search-input:focus {
  border-color: var(--cc-primary);
}
.search-input::placeholder {
  color: var(--cc-text-muted);
}

.sidebar-list {
  flex: 1;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 8px 6px;
}
.sidebar-detach-dropzone {
  margin: 0 2px 8px;
  padding: 7px 8px;
  border: 1px dashed var(--cc-primary);
  border-radius: 6px;
  color: var(--cc-primary);
  background: var(--cc-panel-item-active);
  font-size: 10px;
  line-height: 1.35;
  text-align: center;
  user-select: none;
}
.sidebar-list::-webkit-scrollbar {
  width: 6px;
}
.sidebar-list::-webkit-scrollbar-thumb {
  background: var(--cc-border);
  border-radius: 3px;
}

.date-group {
  margin-bottom: 12px;
}
.date-header {
  font-size: 10px;
  color: var(--cc-panel-text);
  padding: 4px 8px;
  text-transform: uppercase;
  letter-spacing: 0.05em;
}

.sidebar-item {
  box-sizing: border-box;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 6px;
  padding: 8px 8px;
  border-radius: 6px;
  cursor: pointer;
  min-height: 38px;
  transition: background 0.1s;
  margin-bottom: 2px;
  position: relative;
}
.sidebar-item:hover {
  background: var(--cc-panel-item-hover);
}
.sidebar-item.active {
  background: var(--cc-panel-item-active);
  border-left: 2px solid var(--cc-primary);
}
.sidebar-item.is-hierarchy-open {
  background: var(--cc-panel-item-hover);
}
.sidebar-item.active.is-hierarchy-open {
  background: var(--cc-panel-item-active);
}
.sidebar-item.is-drop-parent-target {
  outline: 1.5px solid var(--cc-primary);
  outline-offset: -1.5px;
  background: var(--cc-panel-item-active);
}
.sidebar-item.is-child-session {
  width: calc(100% - 14px);
  margin-left: 14px;
  padding-top: 6px;
  padding-bottom: 6px;
  min-height: 34px;
}
.sidebar-item.is-child-session::before {
  content: '';
  position: absolute;
  left: -7px;
  top: -3px;
  bottom: -3px;
  border-left: 1.5px solid var(--cc-border);
  pointer-events: none;
}
.sidebar-item.is-child-session::after {
  content: '';
  position: absolute;
  left: -7px;
  top: 50%;
  width: 6px;
  border-top: 1.5px solid var(--cc-border);
  pointer-events: none;
}
.sidebar-item.is-child-session.is-last-child-session::before {
  bottom: 50%;
}
.sidebar-item.is-child-session .sidebar-item-title {
  font-size: 12px;
}
.sidebar-item.is-child-session .sidebar-item-meta {
  font-size: 9px;
}
.sidebar-item-title {
  width: 100%;
  font-size: 13px;
  color: var(--cc-panel-title);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  line-height: 1.4;
  display: flex;
  align-items: center;
}
.sidebar-item-title-text {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sidebar-item.has-child-sessions .sidebar-item-title {
  padding-right: 2px;
}
.sidebar-children-toggle {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  flex-shrink: 0;
  min-width: 29px;
  height: 18px;
  margin-left: 5px;
  padding: 0 5px;
  border: 1px solid var(--cc-border);
  border-radius: 9px;
  background: var(--cc-bg-secondary);
  color: var(--cc-text-muted);
  font: inherit;
  font-size: 9px;
  line-height: 1;
  cursor: pointer;
  font-variant-numeric: tabular-nums;
}
.sidebar-children-toggle:hover {
  color: var(--cc-primary);
  border-color: var(--cc-primary);
  background: var(--cc-panel-item-active);
}
.hierarchy-running-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--cc-success, #22c55e);
  flex-shrink: 0;
}
.thinking-dot {
  display: inline-block;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--cc-primary);
  margin-right: 6px;
  flex-shrink: 0;
  animation: thinking-pulse 1.2s ease-in-out infinite;
}
@keyframes thinking-pulse {
  0%, 100% { opacity: 0.4; transform: scale(0.8); }
  50% { opacity: 1; transform: scale(1.1); }
}
.sidebar-item.active .sidebar-item-title {
  color: var(--cc-panel-active-text);
}
.sidebar-item-meta {
  font-size: 10px;
  color: var(--cc-text-dim);
  white-space: nowrap;
}
.sidebar-item.active .sidebar-item-meta {
  color: var(--cc-text-muted);
}
.sidebar-item-actions {
  display: none;
  gap: 2px;
  position: absolute;
  right: 4px;
  bottom: 3px;
  padding-left: 8px;
}
.sidebar-item:hover .sidebar-item-actions,
.sidebar-item.is-hierarchy-open .sidebar-item-actions {
  display: flex;
  background: var(--cc-panel-item-hover);
  border-radius: 4px;
}
.sidebar-item.active:hover .sidebar-item-actions,
.sidebar-item.active.is-hierarchy-open .sidebar-item-actions {
  background: var(--cc-panel-item-active);
}

.sib-btn {
  width: 18px;
  height: 18px;
  border-radius: 3px;
  background: none;
  border: none;
  color: var(--cc-panel-text);
  cursor: pointer;
  font-size: 11px;
  display: flex;
  align-items: center;
  justify-content: center;
}
.sib-btn:hover {
  background: var(--cc-btn-bg);
  color: var(--cc-btn-text);
}
.sib-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
  pointer-events: none;
}
.sib-btn.del:hover {
  background: var(--cc-error-bg);
  color: var(--cc-error);
}
.sib-btn.edit:hover {
  background: var(--cc-btn-bg);
  color: var(--cc-primary);
}
.sib-btn.hierarchy {
  padding: 0;
}
.sib-btn.hierarchy:hover {
  background: var(--cc-btn-bg);
  color: var(--cc-primary);
}

/* Teleport 归属浮层：主题类与所有实底兜底色共同保证脱离 #app 后仍清晰可读。 */
.sidebar-hierarchy-menu {
  position: fixed;
  z-index: 10000;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  width: 268px;
  max-height: min(430px, calc(100vh - 20px));
  padding: 0;
  overflow: hidden;
  border: 1px solid var(--cc-border-strong, #254a70);
  border-radius: 10px;
  background: var(--cc-dialog-bg, #112240);
  color: var(--cc-text, #e2ecf5);
  box-shadow: 0 16px 40px rgba(0, 0, 0, 0.45), 0 2px 10px rgba(0, 0, 0, 0.22);
  font-size: 12.5px;
}
.sidebar-hierarchy-menu button,
.sidebar-hierarchy-menu input {
  font: inherit;
}
.sidebar-hierarchy-menu button {
  cursor: pointer;
}
.sidebar-hierarchy-menu-header {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 42px;
  padding: 8px 9px;
  flex-shrink: 0;
  border-bottom: 1px solid var(--cc-border-strong, #254a70);
  background: var(--cc-bg-secondary, #0c1826);
}
.sidebar-hierarchy-menu-heading {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1 1 auto;
  color: var(--cc-text-secondary, #c0d4e8);
}
.sidebar-hierarchy-menu-heading svg {
  flex-shrink: 0;
  color: var(--cc-primary, #5b9bd5);
}
.sidebar-hierarchy-menu-title {
  min-width: 0;
  overflow: hidden;
  color: var(--cc-text, #e2ecf5);
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.35;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sidebar-hierarchy-role {
  flex-shrink: 0;
  max-width: 82px;
  padding: 2px 6px;
  overflow: hidden;
  border: 1px solid var(--cc-border-strong, #254a70);
  border-radius: 999px;
  background: var(--cc-primary-bg, #0f2640);
  color: var(--cc-primary, #5b9bd5);
  font-size: 12px;
  line-height: 1.25;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sidebar-hierarchy-close {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  flex: 0 0 22px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--cc-text-secondary, #c0d4e8);
  font-size: 18px;
  line-height: 1;
}
.sidebar-hierarchy-close:hover {
  background: var(--cc-panel-item-hover, #1a3355);
  color: var(--cc-text, #e2ecf5);
}
.sidebar-hierarchy-current {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 7px;
  padding: 8px 9px;
  flex-shrink: 0;
  border-bottom: 1px solid var(--cc-border-strong, #254a70);
  background: var(--cc-primary-bg, #0f2640);
}
.sidebar-hierarchy-current-parent {
  min-width: 0;
  overflow: hidden;
  color: var(--cc-text-secondary, #c0d4e8);
  font-size: 12px;
  line-height: 1.35;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sidebar-hierarchy-relation-action {
  padding: 5px 7px;
  border: 1px solid var(--cc-border-strong, #254a70);
  border-radius: 6px;
  background: var(--cc-dialog-bg, #112240);
  color: var(--cc-primary, #5b9bd5);
  font-size: 12px;
  line-height: 1.25;
  white-space: nowrap;
}
.sidebar-hierarchy-relation-action:hover {
  border-color: var(--cc-primary, #5b9bd5);
  background: var(--cc-panel-item-hover, #1a3355);
}
.sidebar-hierarchy-tabs {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: minmax(0, 1fr);
  gap: 3px;
  margin: 7px 8px 5px;
  padding: 3px;
  flex-shrink: 0;
  border-radius: 7px;
  background: var(--cc-bg-secondary, #0c1826);
}
.sidebar-hierarchy-tabs button {
  min-width: 0;
  padding: 6px 5px;
  overflow: hidden;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--cc-text-secondary, #c0d4e8);
  font-size: 12.5px;
  line-height: 1.25;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sidebar-hierarchy-tabs button:hover {
  color: var(--cc-text, #e2ecf5);
}
.sidebar-hierarchy-tabs button.is-active {
  background: var(--cc-dialog-bg, #112240);
  color: var(--cc-primary, #5b9bd5);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.22);
  font-weight: 600;
}
.sidebar-hierarchy-search {
  position: relative;
  margin: 0 8px 5px;
  flex-shrink: 0;
}
.sidebar-hierarchy-search input {
  box-sizing: border-box;
  width: 100%;
  height: 28px;
  padding: 0 27px 0 9px;
  border: 1px solid var(--cc-border-strong, #254a70);
  border-radius: 6px;
  outline: none;
  background: var(--cc-bg-secondary, #0c1826);
  color: var(--cc-text, #e2ecf5);
  font-size: 12px;
}
.sidebar-hierarchy-search input:focus {
  border-color: var(--cc-primary, #5b9bd5);
}
.sidebar-hierarchy-search input::placeholder {
  color: var(--cc-text-dim, #8ba3ba);
}
.sidebar-hierarchy-search button {
  position: absolute;
  top: 3px;
  right: 3px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--cc-text-secondary, #c0d4e8);
  font-size: 16px;
}
.sidebar-hierarchy-search button:hover {
  background: var(--cc-panel-item-hover, #1a3355);
}
.sidebar-hierarchy-candidates {
  min-height: 36px;
  max-height: 224px;
  padding: 0 6px 7px;
  overflow-y: auto;
  flex: 0 1 auto;
}
.sidebar-hierarchy-candidate {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  padding: 7px 9px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--cc-text-secondary, #c0d4e8);
  font-size: 12.5px;
  line-height: 1.3;
  text-align: left;
}
.sidebar-hierarchy-candidate:hover {
  background: var(--cc-panel-item-hover, #1a3355);
  color: var(--cc-text, #e2ecf5);
}
.sidebar-hierarchy-candidate.is-managed {
  color: var(--cc-text, #e2ecf5);
}
.sidebar-hierarchy-parent-dot {
  width: 6px;
  height: 6px;
  margin: 0 4px;
  flex: 0 0 6px;
  border-radius: 50%;
  background: var(--cc-primary, #5b9bd5);
}
.sidebar-hierarchy-checkbox {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  flex: 0 0 14px;
  border: 1px solid var(--cc-border-strong, #254a70);
  border-radius: 4px;
  background: var(--cc-bg-secondary, #0c1826);
  color: var(--cc-primary, #5b9bd5);
  font-size: 12px;
  font-weight: 700;
  line-height: 1;
}
.sidebar-hierarchy-candidate.is-managed .sidebar-hierarchy-checkbox {
  border-color: var(--cc-primary, #5b9bd5);
  background: var(--cc-primary-bg, #0f2640);
}
.sidebar-hierarchy-candidate-title {
  min-width: 0;
  flex: 1 1 auto;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sidebar-hierarchy-candidate-time {
  flex-shrink: 0;
  color: var(--cc-text-dim, #8ba3ba);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.sidebar-hierarchy-empty {
  padding: 14px 9px;
  color: var(--cc-text-dim, #8ba3ba);
  font-size: 12px;
  line-height: 1.4;
  text-align: center;
}

/* 键盘导航高亮 */
.sidebar-item.keyboard-highlighted {
  outline: 2px solid var(--cc-primary);
  outline-offset: -2px;
}

/* 内联重命名输入框 */
.rename-input {
  width: 100%;
  padding: 2px 6px;
  border-radius: 4px;
  border: 1px solid var(--cc-primary);
  background: var(--cc-bg-secondary);
  color: var(--cc-text);
  font-size: 13px;
  line-height: 1.4;
  outline: none;
  box-sizing: border-box;
}

.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 40px 12px;
  color: var(--cc-panel-text);
  gap: 8px;
}
.empty-state span {
  font-size: 11px;
}

.loading-state {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 18px 12px;
  color: var(--cc-text-dim);
  font-size: 11px;
  user-select: none;
}
.loading-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--cc-text-dim);
  animation: hs-pulse 1.6s ease-in-out infinite;
}
@keyframes hs-pulse {
  0%, 100% { opacity: 0.3; }
  50% { opacity: 0.55; }
}

/* 加载更多按钮 */
.load-more {
  padding: 8px 0;
  text-align: center;
}
.load-more button {
  padding: 4px 12px;
  border-radius: 6px;
  border: 1px solid var(--cc-border);
  background: var(--cc-bg-secondary);
  color: var(--cc-text-tertiary);
  font-size: 11px;
  cursor: pointer;
  transition: background 0.12s, color 0.12s;
}
.load-more button:hover:not(:disabled) {
  background: var(--cc-bg-elevated);
  color: var(--cc-primary);
}
.load-more button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* 项目设置 */
.project-settings {
  border-top: 1px solid var(--cc-border);
  border-bottom: 1px solid var(--cc-border);
  padding: 6px 8px;
  flex-shrink: 0;
}
.ps-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  cursor: pointer;
  padding: 2px 0;
}
.ps-header:hover .ps-title {
  color: var(--cc-primary);
}
.ps-title {
  font-size: 10px;
  font-weight: 600;
  color: var(--cc-panel-title);
  text-transform: uppercase;
  letter-spacing: 0.05em;
}
.ps-header svg {
  color: var(--cc-text-dim);
  transition: transform 0.15s;
}
.ps-header svg.rotated {
  transform: rotate(-90deg);
}

.ps-section {
  margin-top: 6px;
}
.ps-label {
  font-size: 10px;
  color: var(--cc-text-dim);
  margin-bottom: 4px;
}

.ps-dir-list {
  max-height: 80px;
  overflow-y: auto;
  margin-bottom: 4px;
}
.ps-dir-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 2px 4px;
  border-radius: 3px;
  font-size: 10px;
}
.ps-dir-item:hover {
  background: var(--cc-panel-item-hover);
}
.ps-dir-path {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--cc-text-secondary);
  flex: 1;
}
.ps-dir-remove {
  width: 14px;
  height: 14px;
  border: none;
  background: none;
  color: var(--cc-text-dim);
  cursor: pointer;
  font-size: 12px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 2px;
  flex-shrink: 0;
}
.ps-dir-remove:hover {
  background: var(--cc-error-bg);
  color: var(--cc-error);
}
.ps-dir-empty {
  font-size: 9px;
  color: var(--cc-text-dim);
  padding: 2px 4px;
}
.ps-add-dir-btn {
  width: 100%;
  padding: 3px 6px;
  border: 1px dashed var(--cc-border);
  border-radius: 4px;
  background: none;
  color: var(--cc-text-dim);
  font-size: 10px;
  cursor: pointer;
  transition: border-color 0.15s, color 0.15s;
}
.ps-add-dir-btn:hover {
  border-color: var(--cc-primary);
  color: var(--cc-primary);
}
</style>
