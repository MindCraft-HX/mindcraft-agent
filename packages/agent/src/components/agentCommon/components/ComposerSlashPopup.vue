<template>
  <!-- 命令清单只来自 CLI 的报告；观感与 Claude Code / Codex 的命令提示一致。 -->
  <div class="composer-slash-popup" role="listbox">
    <div
      v-for="(item, i) in suggestions"
      :key="item.cmd"
      class="composer-slash-item"
      :class="{ active: i === activeIdx }"
      role="option"
      :aria-selected="i === activeIdx"
      :title="item.desc || item.cmd"
      @mousedown.prevent="$emit('apply', item)"
    >
      <span class="composer-slash-cmd">{{ item.cmd }}<span v-if="item.input" class="composer-slash-input"> {{ item.input }}</span></span>
      <span class="composer-slash-desc">{{ item.desc }}</span>
    </div>
  </div>
</template>

<script setup>
defineProps({
  suggestions: { type: Array, default: () => [] },
  activeIdx: { type: Number, default: -1 },
})

defineEmits(['apply'])
</script>

<style scoped>
.composer-slash-popup {
  position: absolute; bottom: 100%; left: 10px; right: 10px; margin-bottom: 4px;
  background: var(--cc-bg-tertiary); border: 1px solid var(--cc-border-strong); border-radius: 7px;
  max-height: min(48vh, 320px);
  overflow-y: auto;
  overflow-x: hidden;
  z-index: 50; box-shadow: 0 4px 16px var(--cc-shadow);
}
.composer-slash-item {
  display: flex; align-items: center; gap: 10px; padding: 7px 12px;
  cursor: pointer; transition: background 0.1s;
}
.composer-slash-item:hover, .composer-slash-item.active { background: var(--cc-border); }
.composer-slash-cmd {
  font-size: 12px; color: var(--cc-primary); font-family: Consolas, monospace;
  min-width: 80px; white-space: nowrap;
}
.composer-slash-input { color: var(--cc-text-dim); }
.composer-slash-desc {
  font-size: 11px; color: var(--cc-text-dim);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
</style>
