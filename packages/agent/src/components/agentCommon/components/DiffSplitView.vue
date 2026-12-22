<template>
  <div class="diff-view split">
    <div class="diff-split-container" :class="{ 'is-scrollable': scrollable }">
      <div class="diff-split-side left">
        <template v-for="(h, i) in visibleDiffLines" :key="'l'+i">
          <div v-if="h.type === 'ctx'" class="diff-line ctx" v-html="highlight(h.text, filePath)"></div>
          <template v-else>
            <div v-for="(t, j) in (h.del || [])" :key="'d'+j" class="diff-line del">
              <span v-html="highlight(t, filePath)"></span>
            </div>
            <div v-for="n in Math.max(0, (h.add?.length || 0) - (h.del?.length || 0))" :key="'ep'+n" class="diff-line empty"></div>
          </template>
        </template>
      </div>
      <div class="diff-split-side right">
        <template v-for="(h, i) in visibleDiffLines" :key="'r'+i">
          <div v-if="h.type === 'ctx'" class="diff-line ctx" v-html="highlight(h.text, filePath)"></div>
          <template v-else>
            <div v-for="n in Math.max(0, (h.del?.length || 0) - (h.add?.length || 0))" :key="'ep'+n" class="diff-line empty"></div>
            <div v-for="(t, j) in (h.add || [])" :key="'a'+j" class="diff-line add">
              <span v-html="highlight(t, filePath)"></span>
            </div>
          </template>
        </template>
      </div>
    </div>
    <div v-if="isTruncated" class="diff-more-bar">
      <button type="button" class="diff-more-btn" @click.stop="emit('expand')">{{ moreLabel }}</button>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import { highlight } from '../render.js'

const props = defineProps({
  diffLines: { type: Array, required: true },
  filePath: { type: String, default: '' },
  maxLines: { type: Number, default: 150 },
  scrollable: { type: Boolean, default: true },
  formatMoreLabel: { type: Function, default: null },
})

const emit = defineEmits(['expand'])

function countEntryRows(entry) {
  if (!entry) return 0
  if (entry.type === 'ctx') {
    return typeof entry.text === 'string' && entry.text.includes('\n')
      ? entry.text.split('\n').length
      : 1
  }
  return Math.max(entry.del?.length || 0, entry.add?.length || 0)
}

const diffDisplay = computed(() => {
  const list = Array.isArray(props.diffLines) ? props.diffLines : []
  let totalRows = 0
  for (const entry of list) totalRows += countEntryRows(entry)

  if (!props.maxLines || props.maxLines <= 0 || totalRows <= props.maxLines) {
    return { lines: list, totalRows, truncated: false }
  }

  const sliced = []
  let remaining = props.maxLines
  for (const entry of list) {
    if (remaining <= 0) break
    const rows = countEntryRows(entry)
    if (rows <= remaining) {
      sliced.push(entry)
      remaining -= rows
      continue
    }
    if (entry.type === 'ctx') {
      const parts = String(entry.text || '').split('\n')
      sliced.push({ type: 'ctx', text: parts.slice(0, remaining).join('\n') })
    } else {
      sliced.push({
        type: 'hunk',
        del: (entry.del || []).slice(0, remaining),
        add: (entry.add || []).slice(0, remaining),
      })
    }
    remaining = 0
  }
  return { lines: sliced, totalRows, truncated: true }
})

const visibleDiffLines = computed(() => diffDisplay.value.lines)
const isTruncated = computed(() => diffDisplay.value.truncated)
const moreLabel = computed(() => {
  const n = diffDisplay.value.totalRows
  return typeof props.formatMoreLabel === 'function'
    ? props.formatMoreLabel(n)
    : `View full diff (${n} lines)`
})
</script>

<style scoped>
.diff-view { padding: 6px 0; }
.diff-split-container { display: flex; width: 100%; }
.diff-split-container.is-scrollable {
  max-height: 360px;
  overflow-y: auto;
}
.diff-split-side {
  flex: 1; min-width: 0; overflow-x: auto;
  font-family: var(--mc-code-font-family, 'Cascadia Code', Consolas, monospace);
  font-size: var(--mc-code-font-size, 12px); line-height: 1.6;
  background: var(--cc-bg-deepest);
}
.diff-split-side::-webkit-scrollbar { height: 4px; }
.diff-split-side.left { border-right: 1px solid var(--cc-border-strong); }
.diff-line {
  display: flex;
  width: max-content;
  min-width: 100%;
  padding: 0 10px;
  min-height: 19.2px;
  white-space: pre;
}
.diff-line.add { background: var(--cc-diff-add-bg); }
.diff-line.del { background: var(--cc-diff-del-bg); }
.diff-line.ctx { color: var(--cc-diff-ctx); }
.diff-line.empty { background: var(--cc-diff-empty-bg); }
.diff-line > span { display: block; min-width: max-content; }
.diff-line :deep(.hljs) {
  display: block;
  min-width: max-content;
  white-space: pre;
  background: transparent !important;
}
.diff-more-bar {
  display: flex;
  justify-content: center;
  padding: 6px 10px 2px;
  border-top: 1px solid var(--cc-border, rgba(128, 128, 128, 0.2));
  background: var(--cc-bg-deepest);
}
.diff-more-btn {
  padding: 3px 10px;
  font-size: 11px;
  border-radius: 4px;
  cursor: pointer;
  color: var(--cc-text-muted, #9aa0a6);
  background: var(--cc-bg-tertiary);
  border: 1px solid var(--cc-border, rgba(128, 128, 128, 0.25));
}
.diff-more-btn:hover {
  color: var(--cc-text);
  border-color: var(--cc-border-hover, var(--cc-primary));
}
</style>
