<template>
  <Teleport to="body">
    <Transition name="copy-btn-fade">
      <!-- Dual-action pill when allowSideAsk is enabled (project agent panels) -->
      <div
        v-if="show && allowSideAsk"
        class="selection-copy-btn selection-pill"
        :style="{ top: style.top, left: style.left }"
        @mousedown.prevent.stop
      >
        <button
          type="button"
          class="selection-pill-btn"
          :class="{ copied }"
          @click.stop="$emit('copy')"
        >
          <el-icon v-if="!copied" :size="13"><CopyDocument /></el-icon>
          <el-icon v-else :size="13"><CircleCheckFilled /></el-icon>
          <span>{{ copied ? $t('agent.copied') : $t('common.copy') }}</span>
        </button>
        <span class="selection-pill-divider"></span>
        <button
          type="button"
          class="selection-pill-btn selection-pill-side-ask"
          @click.stop="$emit('side-ask')"
        >
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="4" cy="4" r="1.5" />
            <circle cx="4" cy="12" r="1.5" />
            <circle cx="12" cy="5.5" r="1.5" />
            <path d="M4 5.5v5" />
            <path d="M4 10c0-2.5 2-4.5 6.5-4.5" />
          </svg>
          <span>{{ $t('terminal.modeSideAsk') }}</span>
        </button>
      </div>

      <!-- Classic single copy button when allowSideAsk is false (e.g. lightweight Chat) -->
      <div
        v-else-if="show"
        class="selection-copy-btn"
        :class="{ copied }"
        :style="{ top: style.top, left: style.left }"
        @mousedown.prevent.stop
        @click.stop="$emit('copy')"
      >
        <el-icon v-if="!copied" :size="15"><CopyDocument /></el-icon>
        <el-icon v-else :size="15"><CircleCheckFilled /></el-icon>
        <span v-if="copied" class="copy-tooltip">{{ $t('agent.copied') }}</span>
      </div>
    </Transition>
  </Teleport>
</template>

<script setup>
import { CopyDocument, CircleCheckFilled } from '@element-plus/icons-vue'

defineProps({
  show: { type: Boolean, default: false },
  style: { type: Object, default: () => ({ top: '0px', left: '0px' }) },
  copied: { type: Boolean, default: false },
  allowSideAsk: { type: Boolean, default: false },
})

defineEmits(['copy', 'side-ask'])
</script>

<style scoped>
.selection-copy-btn {
  position: fixed;
  z-index: 9999;
  width: 30px;
  height: 30px;
  border-radius: 50%;
  background: rgba(40, 40, 48, 0.9);
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
  border: 1px solid rgba(255, 255, 255, 0.14);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  color: #e8e8ed;
  transition: background 0.18s, transform 0.18s, width 0.25s, border-radius 0.25s, border-color 0.18s;
  transform: translateY(0);
  box-shadow: 0 2px 12px rgba(0, 0, 0, 0.35);
  pointer-events: auto;
}

.selection-copy-btn:not(.selection-pill):hover {
  background: rgba(55, 55, 68, 0.94);
  border-color: rgba(255, 255, 255, 0.22);
  transform: translateY(-1px);
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.45);
}

.selection-copy-btn.copied:not(.selection-pill) {
  width: 82px;
  border-radius: 15px;
  background: rgba(34, 140, 80, 0.92);
  border-color: rgba(255, 255, 255, 0.18);
  gap: 4px;
  padding: 0 12px;
  justify-content: flex-start;
  cursor: default;
}

.selection-pill {
  width: auto;
  height: 30px;
  border-radius: 15px;
  padding: 0 4px;
  gap: 2px;
  cursor: default;
}

.selection-pill-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 8px;
  border: none;
  border-radius: 12px;
  background: transparent;
  color: #e8e8ed;
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.14s, color 0.14s;
}

.selection-pill-btn:hover {
  background: rgba(255, 255, 255, 0.12);
  color: #fff;
}

.selection-pill-btn.copied {
  background: rgba(34, 140, 80, 0.92);
  color: #fff;
}

.selection-pill-divider {
  width: 1px;
  height: 13px;
  background: rgba(255, 255, 255, 0.16);
  flex-shrink: 0;
}

.copy-tooltip {
  font-size: 11px;
  font-weight: 500;
  color: #fff;
  white-space: nowrap;
  letter-spacing: 0.01em;
}

/* Transition */
.copy-btn-fade-enter-active {
  transition: opacity 0.12s ease, transform 0.15s cubic-bezier(0.22, 0.61, 0.36, 1);
}
.copy-btn-fade-leave-active {
  transition: opacity 0.12s ease, transform 0.1s ease;
}
.copy-btn-fade-enter-from {
  opacity: 0;
  transform: scale(0.7);
}
.copy-btn-fade-leave-to {
  opacity: 0;
  transform: scale(0.85);
}
</style>
