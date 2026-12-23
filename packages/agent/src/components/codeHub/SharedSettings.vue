<template>
  <div v-if="visible" class="shared-settings-overlay" @click.self="close">
    <div class="shared-settings-card" role="dialog" aria-modal="true" :aria-label="$t('settings.title')">
      <!-- 左侧垂直树形导航栏 -->
      <aside class="shared-settings-sidebar">
        <div class="shared-settings-sidebar-header">
          <span class="shared-settings-sidebar-title">{{ $t('settings.title') }}</span>
        </div>

        <nav class="shared-settings-nav-scroll" data-testid="shared-settings-nav">
          <!-- 1. 智能体分组（排第 1 位，默认展开，动态由 useAgentRegistry 派生） -->
          <div class="shared-settings-group" data-testid="settings-nav-group-agents">
            <button
              type="button"
              class="shared-settings-group-header"
              :class="{ 'has-active-child': isAgentActive && !agentsExpanded }"
              :aria-expanded="agentsExpanded ? 'true' : 'false'"
              data-testid="settings-nav-agents-toggle"
              @click="toggleAgentsGroup"
            >
              <svg
                class="shared-settings-chevron"
                :class="{ expanded: agentsExpanded }"
                width="12"
                height="12"
                viewBox="0 0 12 12"
                fill="none"
                stroke="currentColor"
                stroke-width="1.6"
                stroke-linecap="round"
                stroke-linejoin="round"
              >
                <polyline points="4 2.5 8 6 4 9.5" />
              </svg>
              <svg class="shared-settings-nav-svg" width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round">
                <rect x="2.5" y="4" width="11" height="9" rx="2.2" />
                <line x1="8" y1="1.8" x2="8" y2="4" />
                <circle cx="8" cy="1.5" r="0.8" fill="currentColor" />
                <circle cx="6" cy="8.2" r="1" fill="currentColor" stroke="none" />
                <circle cx="10" cy="8.2" r="1" fill="currentColor" stroke="none" />
              </svg>
              <span class="shared-settings-nav-label">{{ $t('settings.navAgentsGroup') }}</span>
              <span class="shared-settings-group-count">{{ agentTabs.length }}</span>
            </button>

            <div v-show="agentsExpanded" class="shared-settings-sublist" data-testid="settings-nav-agents-children">
              <button
                v-for="item in agentTabs"
                :key="item.key"
                type="button"
                class="shared-settings-nav-item shared-settings-nav-item--child"
                :class="{ active: active === item.key }"
                :data-tab-key="item.key"
                @click="activateTab(item.key)"
              >
                <span class="shared-settings-agent-icon" :class="item.iconClass" :style="item.iconStyle"></span>
                <span class="shared-settings-nav-label">{{ item.label }}</span>
              </button>
            </div>
          </div>

          <div class="shared-settings-nav-divider"></div>

          <!-- 2~7. 平台与系统分类 -->
          <button
            v-for="item in platformTabs"
            :key="item.key"
            type="button"
            class="shared-settings-nav-item"
            :class="{ active: active === item.key }"
            :data-tab-key="item.key"
            @click="activateTab(item.key)"
          >
            <svg v-if="item.iconId === 'general'" class="shared-settings-nav-svg" width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round">
              <line x1="2.5" y1="4.5" x2="13.5" y2="4.5" />
              <circle cx="5.5" cy="4.5" r="1.5" fill="var(--cc-bg-secondary)" />
              <line x1="2.5" y1="8" x2="13.5" y2="8" />
              <circle cx="10.5" cy="8" r="1.5" fill="var(--cc-bg-secondary)" />
              <line x1="2.5" y1="11.5" x2="13.5" y2="11.5" />
              <circle cx="7" cy="11.5" r="1.5" fill="var(--cc-bg-secondary)" />
            </svg>
            <svg v-else-if="item.iconId === 'notifications'" class="shared-settings-nav-svg" width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round">
              <path d="M4 6.5a4 4 0 0 1 8 0c0 3 1.3 4.2 1.3 4.2H2.7S4 9.5 4 6.5Z" />
              <path d="M6.6 12.6a1.6 1.6 0 0 0 2.8 0" />
            </svg>
            <svg v-else-if="item.iconId === 'workspace'" class="shared-settings-nav-svg" width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round">
              <rect x="2" y="2.5" width="5.2" height="5" rx="1.2" />
              <rect x="8.8" y="2.5" width="5.2" height="5" rx="1.2" />
              <rect x="2" y="8.8" width="12" height="4.7" rx="1.2" />
            </svg>
            <svg v-else-if="item.iconId === 'voice'" class="shared-settings-nav-svg" width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round">
              <rect x="5.5" y="1.8" width="5" height="7.4" rx="2.5" />
              <path d="M3.3 7.2a4.7 4.7 0 0 0 9.4 0" />
              <line x1="8" y1="11.9" x2="8" y2="14.2" />
              <line x1="5.6" y1="14.2" x2="10.4" y2="14.2" />
            </svg>
            <svg v-else-if="item.iconId === 'shortcuts'" class="shared-settings-nav-svg" width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round">
              <rect x="1.8" y="3.5" width="12.4" height="9" rx="1.8" />
              <line x1="4.5" y1="6.5" x2="5.5" y2="6.5" />
              <line x1="7.5" y1="6.5" x2="8.5" y2="6.5" />
              <line x1="10.5" y1="6.5" x2="11.5" y2="6.5" />
              <line x1="5" y1="9.8" x2="11" y2="9.8" />
            </svg>
            <svg v-else-if="item.iconId === 'import'" class="shared-settings-nav-svg" width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round">
              <path d="M8 2.5v7.5" />
              <polyline points="5.2 7.5 8 10.3 10.8 7.5" />
              <path d="M3 12.8h10" />
            </svg>
            <svg v-else class="shared-settings-nav-svg" width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="8" cy="8" r="5.8" />
              <line x1="8" y1="7.3" x2="8" y2="11" />
              <circle cx="8" cy="5" r="0.65" fill="currentColor" stroke="none" />
            </svg>
            <span class="shared-settings-nav-label">{{ item.label }}</span>
          </button>
        </nav>
      </aside>

      <!-- 右侧内容区 -->
      <div class="shared-settings-main">
        <header class="shared-settings-content-header">
          <div class="shared-settings-breadcrumb">
            <template v-if="activeTab?.group === 'agents'">
              <span class="shared-settings-breadcrumb-parent">{{ $t('settings.navAgentsGroup') }}</span>
              <span class="shared-settings-breadcrumb-sep">/</span>
              <span class="shared-settings-breadcrumb-current">{{ activeTab.label }}</span>
            </template>
            <span v-else class="shared-settings-breadcrumb-current">{{ activeTab?.label || $t('settings.title') }}</span>
          </div>
          <button type="button" class="shared-settings-close" @click="close" :title="$t('common.close')">✕</button>
        </header>

        <div ref="bodyRef" class="shared-settings-body">
          <component
            v-if="activeTab"
            :is="activeTab.settingsComponent"
            :key="activeTab.key"
            :ref="(el) => { if (el) settingsRefs[activeTab.key] = el }"
            embedded
            @providerActivated="notifyProviderActivated(activeTab.providerType)"
          />
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, reactive, nextTick, onMounted, onUnmounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { useAgentRegistry } from '../../registry/useAgentRegistry.js'
import { getRegisteredProviders } from '../../registry/agentRegistry.js'
import GeneralAppearanceSettings from '../agentCommon/components/GeneralAppearanceSettings.vue'
import NotificationSoundSettings from '../agentCommon/components/NotificationSoundSettings.vue'
import WorkspaceSettings from '../agentCommon/components/WorkspaceSettings.vue'
import VoiceInputSettings from '../agentCommon/components/VoiceInputSettings.vue'
import ShortcutSettings from '../agentCommon/components/ShortcutSettings.vue'
import ImportConfig from '../agentCommon/components/ImportConfig.vue'
import SystemSettings from '../agentCommon/components/SystemSettings.vue'

const AGENTS_GROUP_STORAGE_KEY = 'mindcraft_settings_agents_expanded'

const { agents } = useAgentRegistry()
const { t } = useI18n()

const visible = ref(false)
const active = ref(agents.value[0]?.key || 'general')
const agentsExpanded = ref(readInitialAgentsExpanded())
const bodyRef = ref(null)
const settingsRefs = reactive({})

function readInitialAgentsExpanded() {
  try {
    const saved = localStorage.getItem(AGENTS_GROUP_STORAGE_KEY)
    if (saved === '0') return false
  } catch (_) {}
  return true
}

const agentTabs = computed(() =>
  agents.value.map(a => ({
    key: a.key,
    group: 'agents',
    label: a.name,
    iconClass: a.iconClass,
    iconStyle: { ...a.iconStyle },
    providerType: a.runtime?.provider || '',
    settingsComponent: a.settingsComponent,
  })),
)

const platformTabs = computed(() => [
  {
    key: 'general',
    group: 'platform',
    iconId: 'general',
    label: t('settings.navGeneralAppearance'),
    settingsComponent: GeneralAppearanceSettings,
  },
  {
    key: 'notifications',
    group: 'platform',
    iconId: 'notifications',
    label: t('settings.navNotificationsSounds'),
    settingsComponent: NotificationSoundSettings,
  },
  {
    key: 'workspace',
    group: 'platform',
    iconId: 'workspace',
    label: t('settings.navWorkspaceOrchestration'),
    settingsComponent: WorkspaceSettings,
  },
  {
    key: 'voice',
    group: 'platform',
    iconId: 'voice',
    label: t('settings.navVoiceInput'),
    settingsComponent: VoiceInputSettings,
  },
  {
    key: 'shortcuts',
    group: 'platform',
    iconId: 'shortcuts',
    label: t('shortcuts.title', '快捷键'),
    settingsComponent: ShortcutSettings,
  },
  {
    key: 'import',
    group: 'platform',
    iconId: 'import',
    label: t('settings.navImportBackup'),
    settingsComponent: ImportConfig,
  },
  {
    key: 'system',
    group: 'platform',
    iconId: 'about',
    label: t('settings.navAboutUpdates'),
    settingsComponent: SystemSettings,
  },
])

const tabs = computed(() => [...agentTabs.value, ...platformTabs.value])

const activeTab = computed(() => tabs.value.find(item => item.key === active.value) || tabs.value[0] || null)
const isAgentActive = computed(() => activeTab.value?.group === 'agents')

function toggleAgentsGroup() {
  agentsExpanded.value = !agentsExpanded.value
  try {
    localStorage.setItem(AGENTS_GROUP_STORAGE_KEY, agentsExpanded.value ? '1' : '0')
  } catch (_) {}
}

function open(tabKey = '') {
  // 传入具体 tabKey（如面板“去配置”或当前活跃智能体 key）时直接切到该页；
  // 若目标属于智能体子项，自动展开「智能体」分组。不传或不存在时保留当前页。
  if (tabKey && tabs.value.some(t => t.key === tabKey)) {
    active.value = tabKey
    const matched = tabs.value.find(t => t.key === tabKey)
    if (matched?.group === 'agents' && typeof agentsExpanded !== 'undefined' && agentsExpanded) {
      agentsExpanded.value = true
    }
  }
  visible.value = true
  nextTick(() => loadCurrentTab())
}

function close() {
  const wasVisible = visible.value
  visible.value = false
  if (wasVisible && typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent('mindcraft-settings-closed'))
  }
}

function activateTab(key) {
  active.value = key
  if (bodyRef.value) bodyRef.value.scrollTop = 0
  nextTick(() => loadCurrentTab())
}

function loadCurrentTab() {
  const refEl = settingsRefs[active.value]
  refEl?.openSettings?.()
}

function notifyProviderActivated(agentType) {
  // 合法通知域由注册表派生；未知或空 provider 仍拒绝，新增 provider 无需改这里。
  if (!getRegisteredProviders().includes(agentType)) return
  window.dispatchEvent(new CustomEvent('mindcraft-provider-activated', {
    detail: { agentType },
  }))
}

function onGlobalKeydown(event) {
  if (!visible.value) return
  if (event.key === 'Escape' && !window.__mc_recording_shortcut) {
    // 若上层有渠道表单或导入预览弹窗（.settings-overlay 子弹层），交给上层处理
    if (document.querySelector('.sp-modal-overlay, .import-preview-dialog')) return
    event.stopPropagation()
    close()
  }
}

function onJumpToSessionClose(event) {
  if (!visible.value) return
  const detail = event?.detail || {}
  if (detail.chatKey || detail.projectId || detail.chatId) {
    close()
  }
}

onMounted(() => {
  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', onGlobalKeydown)
    window.addEventListener('mindcraft-jump-to-session', onJumpToSessionClose)
  }
})

onUnmounted(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', onGlobalKeydown)
    window.removeEventListener('mindcraft-jump-to-session', onJumpToSessionClose)
  }
})

defineExpose({ open, close })
</script>

<style scoped>
.shared-settings-overlay {
  position: fixed; inset: 0;
  box-sizing: border-box; padding: 16px;
  background: var(--cc-overlay-bg); z-index: 300;
  display: flex; align-items: center; justify-content: center;
}
.shared-settings-card {
  width: 1100px; max-width: 100%; height: 85vh; max-height: calc(100vh - 32px);
  min-width: 0; min-height: 0;
  background: var(--cc-bg-secondary);
  border: 1px solid var(--cc-border);
  border-radius: 12px; overflow: hidden;
  display: flex; flex-direction: row;
  box-shadow: 0 18px 52px var(--cc-shadow);
}
.shared-settings-sidebar {
  width: 224px; flex: 0 0 224px; min-height: 0;
  display: flex; flex-direction: column;
  background: var(--cc-bg-deep, var(--cc-panel-bg));
  border-right: 1px solid var(--cc-border);
  user-select: none;
}
.shared-settings-sidebar-header {
  height: 48px; flex-shrink: 0;
  display: flex; align-items: center;
  padding: 0 16px;
  border-bottom: 1px solid var(--cc-border-light, var(--cc-border));
}
.shared-settings-sidebar-title {
  font-size: 14px; font-weight: 600;
  color: var(--cc-text);
  letter-spacing: 0.01em;
}
.shared-settings-nav-scroll {
  flex: 1; min-height: 0;
  overflow-y: auto; overflow-x: hidden;
  padding: 10px 8px 14px;
  display: flex; flex-direction: column; gap: 2px;
  scrollbar-width: thin;
}
.shared-settings-group {
  display: flex; flex-direction: column; gap: 2px;
}
.shared-settings-group-header {
  display: flex; align-items: center; gap: 7px;
  width: 100%; height: 34px; padding: 0 10px 0 8px;
  border: none; border-radius: 7px;
  background: transparent; color: var(--cc-text-secondary);
  font-size: 13px; font-weight: 600; font-family: inherit;
  cursor: pointer; text-align: left;
  transition: background 0.12s, color 0.12s;
}
.shared-settings-group-header:hover {
  background: var(--cc-bg-hover);
  color: var(--cc-text);
}
.shared-settings-group-header.has-active-child {
  color: var(--cc-primary);
  background: var(--cc-primary-bg);
}
.shared-settings-chevron {
  flex-shrink: 0;
  color: var(--cc-text-muted);
  transition: transform 0.16s ease;
}
.shared-settings-chevron.expanded {
  transform: rotate(90deg);
}
.shared-settings-group-count {
  margin-left: auto;
  padding: 1px 6px;
  border-radius: 10px;
  font-size: 11px;
  font-weight: 500;
  color: var(--cc-text-muted);
  background: var(--cc-bg-elevated);
}
.shared-settings-sublist {
  display: flex; flex-direction: column; gap: 2px;
  padding-left: 14px;
  margin-top: 1px;
}
.shared-settings-nav-divider {
  height: 1px;
  margin: 6px 10px;
  background: var(--cc-border-light, var(--cc-border));
  flex-shrink: 0;
}
.shared-settings-nav-item {
  display: flex; align-items: center; gap: 9px;
  width: 100%; height: 34px; padding: 0 10px 0 12px;
  border: none; border-radius: 7px;
  background: transparent; color: var(--cc-text-dim);
  font-size: 13px; font-weight: 500; font-family: inherit;
  cursor: pointer; text-align: left;
  transition: background 0.12s, color 0.12s;
}
.shared-settings-nav-item--child {
  height: 33px;
  padding-left: 12px;
}
.shared-settings-nav-item:hover {
  background: var(--cc-bg-hover);
  color: var(--cc-text);
}
.shared-settings-nav-item.active {
  background: var(--cc-primary-bg, var(--cc-bg-elevated));
  color: var(--cc-primary);
  font-weight: 600;
}
.shared-settings-nav-svg {
  flex-shrink: 0;
  opacity: 0.88;
}
.shared-settings-agent-icon {
  flex-shrink: 0;
  width: 18px;
  display: inline-flex; align-items: center; justify-content: center;
}
.shared-settings-nav-label {
  min-width: 0;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.shared-settings-main {
  flex: 1; min-width: 0; min-height: 0;
  display: flex; flex-direction: column;
  background: var(--cc-bg-secondary);
}
.shared-settings-content-header {
  height: 48px; flex-shrink: 0;
  display: flex; align-items: center; justify-content: space-between;
  padding: 0 16px 0 28px;
  border-bottom: 1px solid var(--cc-border-light, var(--cc-border));
}
.shared-settings-breadcrumb {
  display: flex; align-items: center; gap: 7px;
  min-width: 0;
  font-size: 14px; font-weight: 600;
  color: var(--cc-text);
}
.shared-settings-breadcrumb-parent {
  color: var(--cc-text-muted);
  font-weight: 500;
}
.shared-settings-breadcrumb-sep {
  color: var(--cc-text-muted);
  font-weight: 400;
}
.shared-settings-breadcrumb-current {
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.shared-settings-close {
  flex: 0 0 28px; margin-left: 8px; width: 28px; height: 28px;
  border: none; background: transparent; color: var(--cc-text-dim);
  cursor: pointer; font-size: 14px; display: flex; align-items: center;
  justify-content: center; border-radius: 6px;
  transition: background 0.12s, color 0.12s;
}
.shared-settings-close:hover { background: var(--cc-menu-hover, var(--cc-bg-hover)); color: var(--cc-text); }
.shared-settings-body {
  flex: 1; overflow: auto; min-width: 0; min-height: 0;
  background: var(--cc-bg-secondary);
}
.shared-settings-body :deep(.settings-overlay--embedded) { min-width: 0; }
.shared-settings-body :deep(.settings-panel) {
  max-width: 100%; box-sizing: border-box;
}
</style>
