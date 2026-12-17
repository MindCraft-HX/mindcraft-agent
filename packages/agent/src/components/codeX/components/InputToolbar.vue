<template>
  <div class="mode-row">
    <div class="toolbar-left">
      <button
        type="button"
        class="toolbar-btn"
        :disabled="disabled"
        :title="$t('agent.selectFile')"
        @click="$emit('addFile')"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M21.44 11.05l-9.19 9.19a6 6 0 01-8.49-8.49l9.19-9.19a4 4 0 015.66 5.66l-9.2 9.19a2 2 0 01-2.83-2.83l8.49-8.48"/>
        </svg>
      </button>
      <button
        type="button"
        class="toolbar-btn"
        :disabled="disabled"
        :title="$t('agent.refFile')"
        @click="$emit('triggerMention')"
      >
        <span class="toolbar-char">@</span>
      </button>
      <button
        type="button"
        class="toolbar-btn"
        :disabled="disabled"
        :title="$t('agent.command')"
        @click="$emit('triggerSlash')"
      >
        <span class="toolbar-char">/</span>
      </button>
      <button
        type="button"
        class="toolbar-btn plugins-btn"
        :disabled="disabled"
        :title="$t('agent.plugins')"
        @click="$emit('openPlugins')"
      >
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
          <rect x="1.5" y="1.5" width="5" height="5" rx="1"/>
          <rect x="9.5" y="1.5" width="5" height="5" rx="1"/>
          <rect x="1.5" y="9.5" width="5" height="5" rx="1"/>
          <rect x="9.5" y="9.5" width="5" height="5" rx="1"/>
        </svg>
      </button>
      <button
        type="button"
        class="toolbar-btn skills-btn"
        :disabled="disabled"
        :title="$t('agent.skills')"
        @click="$emit('openSkills')"
      >
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
          <polygon points="8,1.5 10.5,6.5 16,7.5 12,11.5 13,17 8,14.5 3,17 4,11.5 0,7.5 5.5,6.5"/>
        </svg>
      </button>
      <div class="instruction-control">
        <button
          type="button"
          class="toolbar-btn instruction-edit-btn"
          :disabled="disabled"
          :title="$t('agent.sessionInstruction')"
          @click="$emit('openInstruction')"
        >
          <span class="instruction-label">{{ $t('agent.sessionInstructionShort') }}</span>
        </button>
        <button
          type="button"
          class="instruction-toggle"
          :class="{ active: instructionEnabled }"
          :disabled="disabled"
          role="switch"
          :aria-checked="instructionEnabled ? 'true' : 'false'"
          :title="instructionEnabled ? $t('agent.sessionInstructionActive') : $t('agent.sessionInstructionInactive')"
          @click.stop="$emit('toggleInstruction', !instructionEnabled)"
        >
          <span class="instruction-knob"></span>
        </button>
      </div>
    </div>
    <div class="toolbar-right">
      <!-- 网络访问开关 -->
      <label class="toggle-row" :title="$t('settings.allowNetwork')">
        <span class="toggle-label">🌐</span>
        <span class="toggle-text">{{ $t('agent.networkAccess') }}</span>
        <button
          type="button"
          class="mini-toggle"
          :class="{ active: networkAccess }"
          :disabled="disabled"
          @click="$emit('update:networkAccess', !networkAccess)"
        >
          <span class="mini-toggle-knob"></span>
        </button>
      </label>
      <!-- sandbox 文件权限：设置里只开放两档；workspace-write 仍可能来自旧值迁移（ask）或主进程兜底，
           此时如实显示当前生效的真实档位，切到其它档后不再出现在可选项里 -->
      <select
        :value="sandboxMode"
        class="mode-select"
        :title="$t('agent.fileAccess')"
        :aria-label="$t('agent.fileAccess')"
        :disabled="disabled"
        @change="$emit('update:sandboxMode', $event.target.value)"
      >
        <option value="read-only">{{ $t('settings.sandbox.readOnlyShort') }}</option>
        <option v-if="sandboxMode === 'workspace-write'" value="workspace-write">{{ $t('settings.sandbox.workspaceWriteShort') }}</option>
        <option value="danger-full-access">{{ $t('settings.sandbox.fullAccessShort') }}</option>
      </select>
      <!-- 网页搜索模式 -->
      <select
        :value="webSearch"
        class="mode-select"
        :title="$t('agent.webSearchMode')"
        :aria-label="$t('agent.webSearchMode')"
        :disabled="disabled"
        @change="$emit('update:webSearch', $event.target.value)"
      >
        <option value="disabled">{{ $t('settings.disable') }}</option>
        <option value="cached">{{ $t('settings.cacheSearch') }}</option>
        <option value="live">{{ $t('settings.liveSearch') }}</option>
      </select>
    </div>
  </div>
</template>

<script setup>
defineProps({
  disabled: { type: Boolean, default: false },
  networkAccess: { type: Boolean, default: true },
  webSearch: { type: String, default: 'disabled' },
  sandboxMode: { type: String, default: 'danger-full-access' },
  instructionEnabled: { type: Boolean, default: false },
})

defineEmits(['addFile', 'triggerMention', 'triggerSlash', 'update:networkAccess', 'update:webSearch', 'update:sandboxMode', 'openPlugins', 'openSkills', 'openInstruction', 'toggleInstruction'])
</script>

<style scoped>
.mode-row {
  margin-top: 6px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.toolbar-left {
  display: flex;
  align-items: center;
  gap: 4px;
}

.toolbar-right {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  min-width: 0;
  flex-wrap: wrap;
}

.toolbar-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  position: relative;
  width: 28px;
  height: 24px;
  border: 1px solid var(--cc-border-strong);
  background: var(--cc-bg-tertiary);
  color: var(--cc-text-muted);
  border-radius: 5px;
  cursor: pointer;
  padding: 0;
  transition: color 0.15s, background 0.15s, border-color 0.15s;
}

.toolbar-btn:hover:not(:disabled) {
  color: var(--cc-primary);
  background: var(--cc-border);
  border-color: var(--cc-primary);
}
.toolbar-btn.active {
  color: var(--cc-dialog-confirm-text);
  background: var(--cc-primary);
  border-color: var(--cc-primary);
}

.toolbar-btn:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}

.toolbar-btn svg { display: block; }

.toolbar-char {
  font-size: 14px;
  font-weight: 700;
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', monospace;
  line-height: 1;
  display: block;
}

/* 网络开关 */
.instruction-control {
  display: inline-flex;
  align-items: center;
  height: 24px;
  border: 1px solid var(--cc-border-strong);
  border-radius: 5px;
  background: var(--cc-bg-tertiary);
  overflow: hidden;
}
.instruction-edit-btn {
  width: auto;
  min-width: 36px;
  height: 22px;
  border: 0;
  border-radius: 0;
  padding: 0 6px;
  background: transparent;
}
.instruction-label {
  font-size: 11px;
  font-weight: 600;
  line-height: 1;
}
.instruction-toggle {
  width: 30px;
  height: 18px;
  margin-right: 3px;
  border-radius: 999px;
  border: 1px solid var(--cc-border-strong);
  background: var(--cc-border-strong);
  position: relative;
  flex-shrink: 0;
  padding: 0;
  cursor: pointer;
  transition: background 0.15s, border-color 0.15s;
}
.instruction-knob {
  position: absolute;
  width: 14px;
  height: 14px;
  top: 1px;
  left: 1px;
  border-radius: 50%;
  background: var(--cc-bg-tertiary);
  transition: transform 0.15s;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.18);
}
.instruction-toggle.active {
  background: var(--cc-primary);
  border-color: var(--cc-primary);
}
.instruction-toggle.active .instruction-knob {
  transform: translateX(12px);
  background: var(--cc-dialog-confirm-text, #fff);
}
.instruction-toggle:disabled,
.instruction-edit-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

/* 网络开关：图标、文字、开关在同一条 24px 高的中线上 */
.toggle-row {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  cursor: pointer;
  user-select: none;
  flex-shrink: 0;
}
.toggle-label {
  display: inline-flex;
  align-items: center;
  font-size: 11px;
  line-height: 1;
}
.toggle-text {
  display: inline-flex;
  align-items: center;
  font-size: 11px;
  color: var(--cc-text-secondary);
  line-height: 1;
  white-space: nowrap;
}

.mini-toggle {
  width: 28px;
  height: 16px;
  border-radius: 8px;
  border: 1px solid var(--cc-border-strong);
  background: var(--cc-bg-tertiary);
  cursor: pointer;
  padding: 0;
  position: relative;
  transition: background 0.15s, border-color 0.15s;
  flex-shrink: 0;
}
.mini-toggle.active {
  background: var(--cc-primary);
  border-color: var(--cc-primary);
}
.mini-toggle:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}
.mini-toggle-knob {
  position: absolute;
  top: 1px;
  left: 1px;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: #fff;
  transition: transform 0.15s;
  box-shadow: 0 1px 2px rgba(0,0,0,0.15);
}
.mini-toggle.active .mini-toggle-knob {
  transform: translateX(12px);
}

/* sandbox / 搜索模式下拉：与 Claude Code 工具栏同规格（高 24、圆角 5、11px、自绘箭头） */
.mode-select {
  height: 24px;
  min-width: 96px;
  max-width: 220px;
  border-radius: 5px;
  border: 1px solid var(--cc-border-strong);
  background: var(--cc-bg-secondary);
  color: var(--cc-text-secondary);
  font-size: 11px;
  font-family: inherit;
  padding: 0 24px 0 8px;
  outline: none;
  cursor: pointer;
  appearance: none;
  -webkit-appearance: none;
  -moz-appearance: none;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  background-image: linear-gradient(45deg, transparent 50%, var(--cc-text-dim) 50%), linear-gradient(135deg, var(--cc-text-dim) 50%, transparent 50%);
  background-position: calc(100% - 11px) calc(50% - 1px), calc(100% - 7px) calc(50% - 1px);
  background-size: 4px 4px, 4px 4px;
  background-repeat: no-repeat;
  flex-shrink: 0;
}
.mode-select:hover:not(:disabled) { border-color: var(--cc-border-strong); }
.mode-select:focus { border-color: var(--cc-border-focus); }
.mode-select:disabled { opacity: 0.45; cursor: not-allowed; }
</style>
