<template>
  <!--
    TerminalDockChrome（T4，设计 6.1/7.2）——输入 dock 的可信 host chrome。
    经 Teleport 落入 provider 输入区的 dock anchor；模式标签/终端 tab/动作
    按钮全部是 host DOM，位于 native terminal view 覆盖区之外（view 只覆盖
    下方 viewport 矩形），不会被原生层吞掉点击。
  -->
  <div class="terminal-dock" :class="{ 'is-terminal': dock.terminalMode.value }">
    <div class="terminal-dock-bar">
      <button
        type="button"
        class="terminal-dock-mode"
        data-dock-mode="chat"
        :class="{ active: dock.mode.value === 'chat' }"
        @click="dock.exitTerminalMode()"
      >
        <svg class="terminal-dock-mode-icon" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M2.5 3.5h11a1 1 0 0 1 1 1v6.2a1 1 0 0 1-1 1H6.2L3 14v-2.3h-.5a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1z" />
          <path d="M5.2 6.8h5.6M5.2 9.2h3.4" />
        </svg>
        <span>{{ $t('terminal.modeChat') }}</span>
      </button>
      <button
        type="button"
        class="terminal-dock-mode"
        data-dock-mode="side_ask"
        :class="{ active: dock.mode.value === 'side_ask' }"
        @click="dock.enterSideAskMode()"
      >
        <svg class="terminal-dock-mode-icon" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="4" cy="4" r="1.5" />
          <circle cx="4" cy="12" r="1.5" />
          <circle cx="12" cy="5.5" r="1.5" />
          <path d="M4 5.5v5" />
          <path d="M4 10c0-2.5 2-4.5 6.5-4.5" />
        </svg>
        <span>{{ $t('terminal.modeSideAsk') }}</span>
      </button>
      <button
        type="button"
        class="terminal-dock-mode"
        data-dock-mode="terminal"
        :class="{ active: dock.terminalMode.value }"
        @click="onEnterTerminal"
      >
        <svg class="terminal-dock-mode-icon" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="1.8" y="2.5" width="12.4" height="11" rx="2" />
          <path d="M4.8 6.2L7 8.1l-2.2 1.9M8.5 10h2.7" />
        </svg>
        <span>{{ $t('terminal.modeTerminal') }}</span>
      </button>

      <template v-if="dock.terminalMode.value">
        <span class="terminal-dock-divider"></span>
        <div class="terminal-dock-tabs" role="tablist">
          <button
            v-for="tab in dock.terminalTabs.value"
            :key="tab.terminalId"
            type="button"
            role="tab"
            class="terminal-dock-tab"
            :class="{ active: tab.active, exited: tab.status === 'exited' || tab.status === 'crashed' }"
            :title="tab.title"
            @click="dock.selectTerminal(tab.terminalId)"
          >{{ tab.title }}</button>
        </div>
        <div class="terminal-dock-actions">
          <button type="button" class="terminal-dock-action" :title="$t('terminal.new')" @click="dock.newTerminal()">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M8 2a.5.5 0 01.5.5v5h5a.5.5 0 010 1h-5v5a.5.5 0 01-1 0v-5h-5a.5.5 0 010-1h5v-5A.5.5 0 018 2z"/></svg>
          </button>
          <button
            type="button"
            class="terminal-dock-action"
            :disabled="dock.terminalTabs.value.length === 0"
            :title="$t('terminal.kill')"
            @click="dock.killActiveTerminal()"
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 4h11M6 4V2.5h4V4M4 4l.7 9.5h6.6L12 4M6.8 6.5v4.5M9.2 6.5v4.5"/></svg>
          </button>
          <button
            type="button"
            class="terminal-dock-action"
            :title="dock.expanded.value ? $t('terminal.restore') : $t('terminal.expand')"
            @click="dock.toggleExpanded()"
          >
            <svg v-if="!dock.expanded.value" width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M8 4.5l4.5 5h-9z"/></svg>
            <svg v-else width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M8 11.5l-4.5-5h9z"/></svg>
          </button>
          <button type="button" class="terminal-dock-action" :title="$t('terminal.closeTerminal')" @click="dock.exitTerminalMode()">×</button>
        </div>
      </template>
    </div>

    <div
      v-show="dock.terminalMode.value"
      ref="viewportRef"
      class="terminal-dock-viewport"
      :style="{ height: dock.viewportHeight.value + 'px' }"
    >
      <!-- T5：顶边拖拽改展开高度（expandedSizePx 偏好，pointerup 持久化） -->
      <div
        class="terminal-dock-resize"
        :title="$t('terminal.resize')"
        @pointerdown="onResizeStart"
      ></div>
      <!-- native terminal view 只覆盖此矩形；控制条永远在其外 -->
      <div v-if="dock.dockError.value" class="terminal-dock-error">
        <span class="terminal-dock-error-text">{{ $t(errorText) }}</span>
        <button type="button" class="terminal-dock-error-retry" @click="dock.retry()">{{ $t('terminal.retry') }}</button>
      </div>
      <div v-else-if="dock.phase.value === 'ensuring'" class="terminal-dock-hint">{{ $t('terminal.loading') }}</div>
      <div v-else-if="dock.phase.value !== 'ready'" class="terminal-dock-hint">{{ $t('terminal.preparing') }}</div>
    </div>
  </div>
</template>

<script setup>
import { computed, ref } from 'vue'
import { useTerminalDockController } from './useTerminalDockController.js'

defineOptions({ name: 'TerminalDockChrome' })

const props = defineProps({
  adapter: { type: Object, required: true },
  surfaceState: { type: Object, required: true },
})

const viewportRef = ref(null)
const dock = useTerminalDockController({
  adapter: props.adapter,
  // T5e（W3）：模板绑定会解包 computed，setup 期捕获到的 plain object 会
  // 冻结在初始值——传 getter 让 controller 每次读取当前渲染值（可见性
  // 因子/快捷键门控/visibility watcher 全部拿到最新 surfaceState）。
  surfaceState: () => props.surfaceState,
  viewportRef,
})

const errorText = computed(() => {
  const code = dock.dockError.value?.code || ''
  const known = [
    'no-workspace', 'workspace-not-authorized', 'cwd-invalid', 'limit',
    'ensure-timeout', 'view-crashed', 'spawn-failed', 'ipc-failed', 'no-response',
  ]
  return known.includes(code) ? `terminal.error.${code}` : 'terminal.error.unknown'
})

function onEnterTerminal() {
  if (!dock.terminalMode.value) dock.enterTerminalMode()
  else dock.focusView()
}

// T5：顶边拖拽——拖过折叠高度即视为展开；运行态即时生效，pointerup
// 一次性持久化（布局 store 自带 300ms debounce）
function onResizeStart(event) {
  event.preventDefault()
  const startY = event.clientY
  const startHeight = dock.viewportHeight.value
  const onMove = e => {
    if (!dock.expanded.value) dock.expanded.value = true
    dock.applyExpandedHeight(startHeight + (startY - e.clientY))
  }
  const onUp = e => {
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    dock.applyExpandedHeight(startHeight + (startY - e.clientY), { persist: true })
  }
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
}
</script>

<style scoped>
/* T5b：对齐 docs/workbench-ui-demo.html 的 dock 视觉语言——
 * 终端模式是整个 dock 一个圆角描边容器：tab 条是带下边框的头部，
 * active 用主色内嵌下划线，viewport 内嵌其中（不再是悬浮黑框）。 */
.terminal-dock {
  display: flex;
  flex-direction: column;
  width: 100%;
}
.terminal-dock.is-terminal {
  margin: 2px 8px 8px;
  width: auto;
  border: 1px solid var(--cc-border, rgba(128, 128, 128, 0.35));
  border-radius: 10px;
  overflow: hidden;
  background: var(--cc-bg-input, #1e1e1e);
}
.terminal-dock-bar {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px 8px 0;
  min-height: 26px;
  box-sizing: content-box;
}
.is-terminal .terminal-dock-bar {
  padding: 4px 10px;
  min-height: 30px;
  border-bottom: 1px solid var(--cc-border, rgba(128, 128, 128, 0.3));
  background: var(--cc-bg-hover, rgba(128, 128, 128, 0.08));
}
.terminal-dock-mode {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border: none;
  background: transparent;
  color: var(--cc-text-secondary, #888);
  font-size: 12px;
  line-height: 1.4;
  padding: 4px 8px;
  border-radius: 5px;
  cursor: pointer;
  white-space: nowrap;
}
.terminal-dock-mode-icon {
  flex-shrink: 0;
  opacity: 0.85;
}
.terminal-dock-mode:hover {
  color: var(--cc-text-primary, #ccc);
  background: var(--cc-bg-hover, rgba(128, 128, 128, 0.12));
}
.terminal-dock-mode:hover .terminal-dock-mode-icon,
.terminal-dock-mode.active .terminal-dock-mode-icon {
  opacity: 1;
}
.terminal-dock-mode.active {
  color: var(--cc-text-primary, #ddd);
  font-weight: 500;
  box-shadow: inset 0 -2px var(--cc-primary, #2563eb);
  border-radius: 5px 5px 0 0;
}
/* T5d：两层导航视觉分层——mode 切换（对话/终端）用主色下划线，
 * 终端实例 tab 用底色药丸；中间细分隔线，避免双下划线误读 */
.terminal-dock-divider {
  align-self: center;
  width: 1px;
  height: 14px;
  margin: 0 3px;
  background: var(--cc-border, rgba(128, 128, 128, 0.35));
}
.terminal-dock-tabs {
  display: flex;
  align-items: center;
  gap: 2px;
  flex: 1;
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: thin;
}
.terminal-dock-tab {
  border: none;
  background: transparent;
  color: var(--cc-text-secondary, #888);
  font-size: 12px;
  padding: 3px 10px;
  border-radius: 5px;
  cursor: pointer;
  white-space: nowrap;
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.terminal-dock-tab:hover {
  color: var(--cc-text-primary, #ccc);
  background: var(--cc-bg-hover, rgba(128, 128, 128, 0.12));
}
.terminal-dock-tab.active {
  color: var(--cc-text-primary, #ddd);
  background: var(--cc-bg-active, rgba(128, 128, 128, 0.18));
}
.terminal-dock-tab.exited {
  opacity: 0.55;
  text-decoration: line-through;
}
.terminal-dock-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  margin-left: auto;
}
.terminal-dock-action {
  border: none;
  background: transparent;
  color: var(--cc-text-secondary, #888);
  font-size: 15px;
  width: 27px;
  height: 27px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 5px;
  cursor: pointer;
}
.terminal-dock-action:hover:not(:disabled) {
  color: var(--cc-text-primary, #ddd);
  background: var(--cc-bg-hover, rgba(128, 128, 128, 0.12));
}
.terminal-dock-action:disabled {
  opacity: 0.4;
  cursor: default;
}
.terminal-dock-viewport {
  position: relative;
  background: var(--cc-bg-input, #1e1e1e);
  overflow: hidden;
  max-height: 70vh;
}
.terminal-dock-resize {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 5px;
  cursor: row-resize;
  z-index: 2;
}
.terminal-dock-resize:hover {
  background: var(--cc-primary, #2563eb);
  opacity: 0.5;
}
.terminal-dock-error,
.terminal-dock-hint {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  color: var(--cc-text-secondary, #999);
  font-size: 12px;
  background: var(--cc-bg-input, #1e1e1e);
  z-index: 1;
}
.terminal-dock-error-retry {
  border: 1px solid var(--cc-border, #555);
  background: transparent;
  color: var(--cc-text-primary, #ccc);
  font-size: 12px;
  padding: 2px 10px;
  border-radius: 4px;
  cursor: pointer;
}
.terminal-dock-error-retry:hover {
  background: var(--cc-bg-hover, rgba(128, 128, 128, 0.15));
}
</style>
