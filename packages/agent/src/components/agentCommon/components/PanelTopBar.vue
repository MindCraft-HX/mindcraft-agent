<template>
  <div class="cc-toolbar" data-testid="panel-top-bar">
    <svg width="11" height="11" viewBox="0 0 16 16" fill="currentColor" style="color:var(--cc-text-muted);flex-shrink:0">
      <path d="M1 3.5A1.5 1.5 0 012.5 2h2.764c.958 0 1.76.56 2.311 1.184C7.985 3.648 8.48 4 9 4h4.5A1.5 1.5 0 0115 5.5v7a1.5 1.5 0 01-1.5 1.5h-11A1.5 1.5 0 011 12.5v-9z"/>
    </svg>
    <span
      class="cwd-text"
      :class="{ placeholder: !cwd, clickable: !!cwd }"
      :title="cwd"
      @click="handleCwdClick"
    >
      {{ cwd || $t(placeholderKey) }}
    </span>
  </div>
</template>

<script setup>
const props = defineProps({
  cwd: { type: String, default: '' },
  locked: { type: Boolean, default: false },
  placeholderKey: { type: String, default: 'agent.clickSelectFolder' },
})

const emit = defineEmits(['select-dir', 'open-dir'])

function handleCwdClick() {
  if (props.cwd) {
    emit('open-dir', props.cwd)
  } else if (!props.locked) {
    emit('select-dir')
  }
}
</script>

<style scoped>
.cc-toolbar {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 10px;
  flex-shrink: 0;
  background: var(--cc-bg-secondary);
  border-bottom: 1px solid var(--cc-border-light);
}
.cwd-text {
  flex: 1;
  font-size: 12px;
  color: var(--cc-panel-title);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}
.cwd-text:empty { color: var(--cc-text-dim); }
.cwd-text.placeholder:hover { color: var(--cc-primary); }
.cwd-text.clickable:hover {
  text-decoration: underline;
  color: var(--cc-primary);
}
</style>
