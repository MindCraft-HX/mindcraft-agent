<template>
  <div class="chat-sidebar" :class="{ collapsed }" :data-collapsed="collapsed ? 'true' : 'false'">
    <!-- Header -->
    <div class="sidebar-header">
      <button v-if="!collapsed" type="button" class="new-chat-btn" @click="$emit('create')">
        <span class="plus">+</span> {{ $t('chat.newChat') }}
      </button>
      <button
        v-if="collapsed"
        type="button"
        class="collapsed-new-btn"
        data-testid="chat-sidebar-collapsed-new"
        :title="$t('chat.newChat')"
        :aria-label="$t('chat.newChat')"
        @click="$emit('create')"
      >
        <svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true">
          <path d="M7 2v10M2 7h10" />
        </svg>
      </button>
      <button
        type="button"
        class="collapse-btn"
        data-testid="chat-sidebar-toggle"
        :aria-expanded="!collapsed"
        :title="collapsed ? $t('chat.expand') : $t('chat.collapse')"
        @click="$emit('toggle-collapse')"
      >
        <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor">
          <path v-if="collapsed" d="M6 3l5 5-5 5V3z" />
          <path v-else d="M10 3L5 8l5 5V3z" />
        </svg>
      </button>
    </div>

    <!-- Compact Search -->
    <div v-if="!collapsed" class="sidebar-search">
      <input
        v-model="searchQuery"
        type="text"
        class="sidebar-search-input"
        :placeholder="$t('chat.searchSessions')"
        @keydown.escape="searchQuery = ''"
      />
      <button
        v-if="searchQuery"
        type="button"
        class="sidebar-search-clear"
        :title="$t('chat.clearShort')"
        @click="searchQuery = ''"
      >×</button>
    </div>

    <!-- Grouped Session List -->
    <div v-if="!collapsed" class="session-items">
      <div v-if="!filteredSessions.length" class="empty-tip">
        {{ searchQuery ? $t('chat.noMatch') : $t('chat.noSessions') }}
      </div>

      <template v-for="group in sessionGroups" :key="group.key">
        <div v-if="group.items.length" class="session-group">
          <div class="session-group-label">{{ $t(group.labelKey) }}</div>
          <div
            v-for="s in group.items"
            :key="s.id"
            class="session-item"
            :class="{ active: s.id === currentId, pinned: !!s.pinned, streaming: isStreamingSession(s.id) }"
            @click="$emit('select', s.id)"
          >
            <input
              v-if="editingId === s.id"
              ref="renameInputRef"
              v-model="editTitle"
              class="rename-input"
              @blur="commitRename(s.id)"
              @keyup.enter="commitRename(s.id)"
              @keyup.escape="editingId = null"
              @click.stop
            />
            <template v-else>
              <span
                v-if="isStreamingSession(s.id)"
                class="session-streaming-dot"
                :title="$t('chat.waiting')"
                aria-hidden="true"
              ></span>
              <span v-if="s.pinned" class="pin-indicator" :title="$t('chat.pinned')">📌</span>
              <span class="session-title" @dblclick.stop="startRename(s)">
                {{ s.title || $t('chat.newChat') }}
              </span>
              <span class="session-actions">
                <button
                  type="button"
                  class="action-btn"
                  :class="{ active: s.pinned }"
                  :title="s.pinned ? $t('chat.unpin') : $t('chat.pin')"
                  @click.stop="$emit('pin', s.id)"
                >📌</button>
                <button
                  type="button"
                  class="action-btn"
                  :title="$t('chat.rename')"
                  @click.stop="startRename(s)"
                >✎</button>
                <button
                  type="button"
                  class="action-btn"
                  :title="$t('chat.exportMarkdown')"
                  @click.stop="$emit('export-session', s.id)"
                >↓</button>
                <button
                  type="button"
                  class="action-btn del"
                  :title="$t('common.delete')"
                  @click.stop="$emit('delete', s.id)"
                >×</button>
              </span>
            </template>
          </div>
        </div>
      </template>
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick, ref } from 'vue'
import { groupSessionsByDate } from './chatPresets.mjs'

const props = defineProps({
  sessions: { type: Array, default: () => [] },
  currentId: { type: String, default: null },
  streamingIds: { type: Array, default: () => [] },
  collapsed: { type: Boolean, default: false },
})

const emit = defineEmits(['create', 'select', 'delete', 'rename', 'pin', 'export-session', 'toggle-collapse'])

const searchQuery = ref('')
const editingId = ref(null)
const editTitle = ref('')
const renameInputRef = ref(null)

const streamingIdSet = computed(() => new Set(props.streamingIds || []))
function isStreamingSession(id) {
  return Boolean(id && streamingIdSet.value.has(id))
}

const filteredSessions = computed(() => {
  const q = searchQuery.value.trim().toLowerCase()
  if (!q) return props.sessions
  return props.sessions.filter(s => String(s?.title || '').toLowerCase().includes(q))
})

const sessionGroups = computed(() => {
  const g = groupSessionsByDate(filteredSessions.value)
  return [
    { key: 'pinned', labelKey: 'chat.groupPinned', items: g.pinned },
    { key: 'today', labelKey: 'dateGroup.today', items: g.today },
    { key: 'last7Days', labelKey: 'dateGroup.pastWeek', items: g.last7Days },
    { key: 'earlier', labelKey: 'dateGroup.older', items: g.earlier },
  ]
})

function startRename(s) {
  editingId.value = s.id
  editTitle.value = s.title || ''
  nextTick(() => {
    const el = Array.isArray(renameInputRef.value) ? renameInputRef.value[0] : renameInputRef.value
    el?.focus()
    el?.select()
  })
}

function commitRename(id) {
  if (editingId.value !== id) return
  editingId.value = null
  const t = editTitle.value.trim()
  if (t) emit('rename', id, t)
}
</script>

<style scoped>
.chat-sidebar {
  width: 244px;
  min-width: 244px;
  height: 100%;
  display: flex;
  flex-direction: column;
  background: var(--cc-bg-panel);
  border-right: 1px solid var(--cc-border);
  transition: width 0.2s, min-width 0.2s;
  overflow: hidden;
  user-select: none;
}
.chat-sidebar.collapsed {
  width: 40px;
  min-width: 40px;
}

.sidebar-header {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 10px 8px 8px;
  flex-shrink: 0;
}
.chat-sidebar.collapsed .sidebar-header {
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 10px 0 8px;
}
.new-chat-btn {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 32px;
  border: 1px solid var(--cc-border);
  border-radius: 6px;
  background: transparent;
  color: var(--cc-text-primary);
  font-size: 13px;
  cursor: pointer;
  transition: background 0.15s, border-color 0.15s;
}
.new-chat-btn:hover {
  background: var(--cc-bg-hover);
  border-color: var(--cc-accent);
}
.new-chat-btn .plus { font-size: 16px; font-weight: 500; }

.collapse-btn {
  width: 26px;
  height: 26px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--cc-text-secondary);
  cursor: pointer;
  flex-shrink: 0;
}
.collapse-btn:hover {
  background: var(--cc-bg-hover);
  color: var(--cc-text-primary);
}
.collapsed-new-btn {
  width: 28px;
  height: 28px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--cc-text-secondary);
  cursor: pointer;
  flex-shrink: 0;
}
.collapsed-new-btn:hover {
  background: var(--cc-bg-hover);
  color: var(--cc-text-primary);
}

.sidebar-search {
  position: relative;
  padding: 0 8px 8px;
  flex-shrink: 0;
}
.sidebar-search-input {
  width: 100%;
  height: 28px;
  padding: 0 24px 0 9px;
  border: 1px solid var(--cc-border-light);
  border-radius: 6px;
  background: var(--cc-bg-surface);
  color: var(--cc-text-primary);
  font-size: 12px;
  outline: none;
  box-sizing: border-box;
}
.sidebar-search-input:focus {
  border-color: var(--cc-accent);
}
.sidebar-search-input::placeholder {
  color: var(--cc-text-dim);
}
.sidebar-search-clear {
  position: absolute;
  right: 12px;
  top: 4px;
  width: 20px;
  height: 20px;
  border: none;
  background: transparent;
  color: var(--cc-text-dim);
  cursor: pointer;
  font-size: 14px;
  line-height: 1;
}
.sidebar-search-clear:hover { color: var(--cc-text-primary); }

.session-items {
  flex: 1;
  overflow-y: auto;
  padding: 2px 6px 10px;
}
.empty-tip {
  text-align: center;
  color: var(--cc-text-dim);
  font-size: 12px;
  padding: 24px 8px;
}

.session-group {
  margin-bottom: 10px;
}
.session-group-label {
  padding: 4px 10px 3px;
  font-size: 11px;
  font-weight: 500;
  color: var(--cc-text-dim);
  letter-spacing: 0.2px;
}

.session-item {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 7px 9px;
  border-radius: 6px;
  cursor: pointer;
  color: var(--cc-text-secondary);
  font-size: 13px;
  transition: background 0.12s;
  position: relative;
}
.session-item:hover {
  background: var(--cc-bg-hover);
  color: var(--cc-text-primary);
}
.session-item.active {
  background: var(--cc-accent-bg);
  color: var(--cc-accent);
  font-weight: 500;
}

.session-streaming-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--cc-accent, #c6613f);
  flex-shrink: 0;
}

.pin-indicator {
  font-size: 11px;
  flex-shrink: 0;
  opacity: 0.75;
}
.session-title {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.session-actions {
  display: none;
  align-items: center;
  gap: 1px;
  flex-shrink: 0;
}
.session-item:hover .session-actions { display: flex; }

.action-btn {
  width: 20px;
  height: 20px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--cc-text-dim);
  font-size: 12px;
  cursor: pointer;
}
.action-btn:hover { background: var(--cc-bg-active); color: var(--cc-text-primary); }
.action-btn.active { color: var(--cc-accent); }
.action-btn.del:hover { color: #f56c6c; }

.rename-input {
  flex: 1;
  height: 22px;
  padding: 0 6px;
  border: 1px solid var(--cc-accent);
  border-radius: 4px;
  background: var(--cc-bg-input);
  color: var(--cc-text-primary);
  font-size: 13px;
  outline: none;
}
</style>
