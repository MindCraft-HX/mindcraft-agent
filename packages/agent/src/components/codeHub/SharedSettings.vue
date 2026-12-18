<template>
  <div v-if="visible" class="shared-settings-overlay" @click.self="close">
    <div class="shared-settings-card">
      <div class="shared-settings-tabs">
        <div class="shared-settings-tabs-scroll">
          <button
            v-for="t in tabs"
            :key="t.key"
            class="shared-settings-tab"
            :class="{ active: active === t.key }"
            @click="activateTab(t.key)"
          >
            <span :class="t.iconClass" :style="t.iconStyle"></span>
            <span class="shared-settings-tab-label">{{ t.label }}</span>
          </button>
        </div>
        <button class="shared-settings-close" @click="close" :title="$t('common.close')">✕</button>
      </div>
      <div class="shared-settings-body">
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
</template>

<script setup>
import { ref, computed, reactive, nextTick } from 'vue'
import { useI18n } from 'vue-i18n'
import { useAgentRegistry } from '../../registry/useAgentRegistry.js'
import { getRegisteredProviders } from '../../registry/agentRegistry.js'
import SystemSettings from '../agentCommon/components/SystemSettings.vue'
import ShortcutSettings from '../agentCommon/components/ShortcutSettings.vue'
import ImportConfig from '../agentCommon/components/ImportConfig.vue'

const { agents } = useAgentRegistry()
const { t } = useI18n()

const visible = ref(false)
const active = ref(agents.value[0]?.key || '')
const settingsRefs = reactive({})

const tabs = computed(() => {
  const agentTabs = agents.value.map(a => ({
    key: a.key,
    label: a.name,
    iconClass: a.iconClass,
    iconStyle: { ...a.iconStyle, fontSize: a.key === 'codex' ? '18px' : '16px' },
    providerType: a.runtime?.provider || '',
    settingsComponent: a.settingsComponent,
  }))
  // 快捷键设置 Tab
  agentTabs.push({
    key: 'shortcuts',
    label: t('shortcuts.title', '快捷键'),
    iconClass: 'ss-icon-shortcuts',
    iconStyle: { color: '#c6613f', fontSize: '16px' },
    settingsComponent: ShortcutSettings,
  })
  // 追加系统设置 Tab
  agentTabs.push({
    key: 'system',
    label: t('settings.systemSettings'),
    iconClass: 'ss-icon-system',
    iconStyle: { color: '#7e8ba3', fontSize: '16px' },
    settingsComponent: SystemSettings,
  })
  // 导入/导出配置 Tab
  agentTabs.push({
    key: 'import',
    label: t('settings.importExportConfig'),
    iconClass: 'ss-icon-import',
    iconStyle: { color: '#7e8ba3', fontSize: '16px' },
    settingsComponent: ImportConfig,
  })
  return agentTabs
})

const activeTab = computed(() => tabs.value.find(t => t.key === active.value) || null)

function open(tabKey = '') {
  // 可选的标签页：从某一家输入框的“去配置”进来时直接落到那一页。不传、或没有这一页时，
  // 保持原来的当前页（Claude Code / Codex 现有的调用不传参数）。
  if (tabKey && tabs.value.some(t => t.key === tabKey)) active.value = tabKey
  visible.value = true
  nextTick(() => loadCurrentTab())
}

function close() {
  visible.value = false
}

function activateTab(key) {
  active.value = key
  nextTick(() => loadCurrentTab())
}

function loadCurrentTab() {
  const ref = settingsRefs[active.value]
  ref?.openSettings?.()
}

function notifyProviderActivated(agentType) {
  // 合法通知域由注册表派生；未知或空 provider 仍拒绝，新增 provider 无需改这里。
  if (!getRegisteredProviders().includes(agentType)) return
  window.dispatchEvent(new CustomEvent('mindcraft-provider-activated', {
    detail: { agentType },
  }))
}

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
  width: 1080px; max-width: 100%; height: 85vh; max-height: calc(100vh - 32px);
  min-width: 0; min-height: 0;
  background: var(--cc-bg-secondary);
  border: 1px solid var(--cc-border);
  border-radius: 12px; overflow: hidden;
  display: flex; flex-direction: column;
  box-shadow: 0 16px 48px var(--cc-shadow);
}
.shared-settings-tabs {
  display: flex; align-items: center; min-width: 0;
  border-bottom: 1px solid var(--cc-border);
  padding: 0 8px; gap: 0;
  flex-shrink: 0;
}
.shared-settings-tabs-scroll {
  display: flex; align-items: center; flex: 1; min-width: 0;
  overflow-x: auto; overflow-y: hidden; scrollbar-width: thin;
}
.shared-settings-tab {
  display: inline-flex; align-items: center; gap: 6px; flex: 0 0 auto;
  padding: 10px 16px; border: none; background: transparent;
  color: var(--cc-text-dim); font-size: 13px; font-weight: 500;
  cursor: pointer; border-bottom: 2px solid transparent;
  transition: color 0.12s, border-color 0.12s;
}
.shared-settings-tab:hover { color: var(--cc-text); }
.shared-settings-tab.active {
  color: var(--cc-primary); border-bottom-color: var(--cc-primary);
}
.shared-settings-tab-label { white-space: nowrap; }
.shared-settings-close {
  flex: 0 0 28px; margin-left: 8px; width: 28px; height: 28px;
  border: none; background: var(--cc-bg-secondary); color: var(--cc-text-dim);
  cursor: pointer; font-size: 14px; display: flex; align-items: center;
  justify-content: center; border-radius: 6px;
}
.shared-settings-close:hover { background: var(--cc-menu-hover); color: var(--cc-text); }
.ss-icon-system::before { content: '⚙'; }
.ss-icon-shortcuts::before { content: '⌨'; }
.ss-icon-import::before { content: '⬇'; }
.shared-settings-body {
  flex: 1; overflow: auto; min-width: 0; min-height: 0;
  background: var(--cc-bg-secondary);
}
.shared-settings-body :deep(.settings-overlay--embedded) { min-width: 0; }
.shared-settings-body :deep(.settings-panel) {
  max-width: 100%; box-sizing: border-box;
}
</style>
