<template>
  <div v-if="visible" class="session-options-layer">
    <div class="session-options-backdrop" @click="$emit('update:visible', false)"></div>
    <div
      class="session-options-popover"
      role="dialog"
      :aria-label="$t(titleKey)"
      tabindex="-1"
      data-testid="session-options-popover"
      @keydown.esc.prevent="$emit('update:visible', false)"
    >
      <div class="sop-header">
        <span class="sop-title">{{ $t(titleKey) }}</span>
        <button
          type="button"
          class="sop-close"
          :aria-label="$t('common.close')"
          :title="$t('common.close')"
          @click="$emit('update:visible', false)"
        >×</button>
      </div>
      <div
        v-for="control in controls"
        :key="control.id"
        class="sop-row"
        :class="`sop-row--${control.kind}`"
        :data-control-id="control.id"
      >
        <div class="sop-label-wrap">
          <span class="sop-label">{{ $t(control.labelKey) }}</span>
          <span v-if="control.hintKey" class="sop-hint">{{ $t(control.hintKey) }}</span>
        </div>
        <button
          v-if="control.kind === 'toggle'"
          type="button"
          class="mini-toggle sop-toggle"
          :class="{ active: Boolean(control.value) }"
          role="switch"
          :aria-checked="control.value ? 'true' : 'false'"
          :disabled="Boolean(control.disabled)"
          @click="$emit('update:control', { id: control.id, value: !control.value })"
        >
          <span class="mini-toggle-knob"></span>
        </button>
        <select
          v-else-if="control.kind === 'select'"
          class="sop-select"
          :value="control.value"
          :disabled="Boolean(control.disabled)"
          @change="$emit('update:control', { id: control.id, value: $event.target.value })"
        >
          <option
            v-for="option in visibleOptions(control)"
            :key="option.id"
            :value="option.id"
          >{{ $t(option.labelKey) }}</option>
        </select>
        <span v-else class="sop-value">{{ control.valueLabelKey ? $t(control.valueLabelKey) : control.value }}</span>
      </div>
    </div>
  </div>
</template>

<script setup>
defineProps({
  visible: { type: Boolean, default: false },
  titleKey: { type: String, default: 'agent.sessionOptions' },
  controls: { type: Array, default: () => [] },
})

defineEmits(['update:visible', 'update:control'])

function visibleOptions(control) {
  const options = Array.isArray(control?.options) ? control.options : []
  return options.filter(option => option && (option.visible === undefined || option.visible === true))
}
</script>

<style scoped>
.session-options-layer { position: static; }
.session-options-backdrop {
  position: fixed;
  inset: 0;
  z-index: 55;
  background: transparent;
}
.session-options-popover {
  position: absolute;
  right: 0;
  bottom: calc(100% + 6px);
  z-index: 56;
  width: 280px;
  max-width: calc(100vw - 24px);
  padding: 8px 10px 10px;
  background: var(--cc-bg-elevated);
  color: var(--cc-text);
  border: 1px solid var(--cc-border-strong);
  border-radius: 8px;
  box-shadow: 0 8px 24px var(--cc-shadow);
  outline: none;
}
.sop-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--cc-border-light);
}
.sop-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--cc-text);
}
.sop-close {
  border: none;
  background: transparent;
  color: var(--cc-text-muted);
  font-size: 15px;
  line-height: 1;
  cursor: pointer;
  padding: 0 2px;
}
.sop-close:hover { color: var(--cc-text); }
.sop-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 0;
}
.sop-label-wrap {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}
.sop-label {
  font-size: 12px;
  color: var(--cc-text-secondary);
}
.sop-hint {
  font-size: 11px;
  color: var(--cc-text-dim);
  line-height: 1.35;
}
.sop-value {
  font-size: 12px;
  color: var(--cc-text);
  text-align: right;
}
.sop-select {
  height: 24px;
  min-width: 96px;
  border-radius: 5px;
  border: 1px solid var(--cc-border-strong);
  background: var(--cc-bg-secondary);
  color: var(--cc-text-secondary);
  font-size: 11px;
  font-family: inherit;
  padding: 0 6px;
  outline: none;
}
.sop-select:disabled { opacity: 0.45; cursor: not-allowed; }
.mini-toggle {
  width: 30px;
  height: 18px;
  border-radius: 999px;
  border: 1px solid var(--cc-border-strong);
  background: var(--cc-border-strong);
  position: relative;
  padding: 0;
  cursor: pointer;
  flex-shrink: 0;
}
.mini-toggle-knob {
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
.mini-toggle.active {
  background: var(--cc-primary);
  border-color: var(--cc-primary);
}
.mini-toggle.active .mini-toggle-knob {
  transform: translateX(12px);
  background: var(--cc-btn-primary-text);
}
.mini-toggle:disabled { opacity: 0.45; cursor: not-allowed; }
</style>
