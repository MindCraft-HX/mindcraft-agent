<template>
  <!-- 命令清单：本地命令（公共 /model + profile 声明的本地命令）与 CLI 报告的命令按并入顺序列出。 -->
  <div class="composer-slash-popup" role="listbox">
    <div v-if="suggestions.length" class="composer-slash-group">
      <div class="composer-slash-group-label">{{ $t('slashCmd.groupCommands') }}</div>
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
        <!-- 命令名与说明各占一列，超长都用省略号收住、完整文字放在 title 里；两列不会叠在一起。
             参数提示跟在命令名后面，用弱化颜色；间隔由样式给出（模板里元素开头的空白会被编译器去掉）。 -->
        <span class="composer-slash-cmd" :title="item.cmd">{{ item.cmd }}<span v-if="item.input" class="composer-slash-input">{{ item.input }}</span></span>
        <span class="composer-slash-desc" :title="item.desc">{{ item.desc }}</span>
      </div>
    </div>
    <div v-if="loading" class="composer-slash-loading-bar">
      <span class="composer-slash-loading-dot"></span>
      <span class="composer-slash-loading-text">{{ $t('agent.loadingSlash') }}</span>
    </div>
  </div>
</template>

<script setup>
defineProps({
  suggestions: { type: Array, default: () => [] },
  activeIdx: { type: Number, default: -1 },
  loading: { type: Boolean, default: false },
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
.composer-slash-group { padding: 4px 0; }
.composer-slash-group-label {
  font-size: 11px; color: var(--cc-text-dim); padding: 4px 12px 2px; font-weight: 500;
  user-select: none;
}
.composer-slash-item {
  display: flex; align-items: center; gap: 10px; padding: 7px 12px;
  cursor: pointer; transition: background 0.1s;
}
.composer-slash-item:hover, .composer-slash-item.active { background: var(--cc-border); }
/* 命令列：短命令对齐在同一宽度；长命令最多占行宽的六成，超出用省略号（不换行、不压到说明列上）。 */
.composer-slash-cmd {
  font-size: 12px; color: var(--cc-primary); font-family: Consolas, monospace;
  flex: 0 1 auto; min-width: 80px; max-width: 60%;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
/* 参数提示：弱化颜色，并与命令名留出清楚的间隔。间隔只能用样式给——模板里元素开头的空白会被编译器
   去掉，写成「空格 + 参数」在等宽字体里会读成与命令名连在一起的一个词（/goalobjective）。 */
.composer-slash-input { color: var(--cc-text-dim); margin-left: 8px; }
/* 说明列：占满剩余宽度，可以收缩到小于文字宽度，省略号才会生效（flex 项默认的 min-width:auto 不会）。 */
.composer-slash-desc {
  font-size: 11px; color: var(--cc-text-dim);
  flex: 1 1 0; min-width: 0;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.composer-slash-loading-bar {
  display: flex; align-items: center; gap: 7px;
  padding: 6px 12px; border-top: 1px solid var(--cc-border);
}
.composer-slash-loading-text { font-size: 11px; color: var(--cc-text-dim); }
.composer-slash-loading-dot {
  width: 8px; height: 8px; border-radius: 50%;
  background: var(--cc-primary);
  animation: composer-slash-pulse 1s ease-in-out infinite;
  flex-shrink: 0;
}
@keyframes composer-slash-pulse {
  0%, 100% { opacity: 0.3; transform: scale(0.8); }
  50% { opacity: 1; transform: scale(1.1); }
}
</style>
