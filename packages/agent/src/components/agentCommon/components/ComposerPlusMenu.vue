<template>
  <!-- 加号菜单：插件 / 技能 / 会话指令入口（仅展示与发事件，不做任何 IPC）。entries 为空时不渲染。 -->
  <div v-if="entries && entries.length" ref="rootEl" class="composer-plus-menu">
    <button
      type="button"
      class="composer-plus-trigger"
      data-testid="composer-plus"
      :disabled="disabled"
      :title="$t('agent.moreActions')"
      :aria-label="$t('agent.moreActions')"
      :aria-expanded="menuOpen ? 'true' : 'false'"
      @click="toggleMenu"
    >+</button>
    <div v-if="menuOpen" class="composer-plus-popup" role="menu" data-testid="composer-plus-menu">
      <div v-for="entry in entries" :key="entry.id" class="composer-plus-item">
        <button
          type="button"
          class="composer-plus-item-action"
          role="menuitem"
          :data-entry="entry.id"
          @click="selectEntry(entry.id)"
        >
          <span v-if="entry.icon" class="composer-plus-item-icon">{{ entry.icon }}</span>
          <span class="composer-plus-item-label">{{ $t(entry.labelKey) }}</span>
        </button>
        <button
          v-if="entry.toggle"
          type="button"
          class="composer-plus-switch"
          :class="{ on: Boolean(entry.toggle.checked) }"
          role="switch"
          :aria-checked="entry.toggle.checked ? 'true' : 'false'"
          :data-toggle="entry.id"
          :title="entry.toggle.checked ? $t(entry.toggle.titleOnKey) : $t(entry.toggle.titleOffKey)"
          :disabled="disabled"
          @click.stop="onToggle(entry)"
        >
          <span class="composer-plus-switch-knob"></span>
        </button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'

const props = defineProps({
  disabled: { type: Boolean, default: false },
  entries: { type: Array, default: () => [] },
})

const emit = defineEmits(['action', 'toggle'])

const menuOpen = ref(false)
const rootEl = ref(null)

function toggleMenu() {
  if (props.disabled || !props.entries?.length) return
  menuOpen.value = !menuOpen.value
}
function closeMenu() {
  menuOpen.value = false
}
function selectEntry(id) {
  emit('action', id)
  menuOpen.value = false
}
function onToggle(entry) {
  if (props.disabled || !entry?.toggle) return
  emit('toggle', entry.id, !entry.toggle.checked)
}

watch(() => props.disabled, value => {
  if (value) menuOpen.value = false
})
watch(() => props.entries?.length, length => {
  if (!length) menuOpen.value = false
})

function onDocumentPointerDown(event) {
  if (!menuOpen.value) return
  const root = rootEl.value
  const target = event?.target
  if (root && target && typeof root.contains === 'function' && !root.contains(target)) closeMenu()
}
function onDocumentKeydown(event) {
  if (event?.key === 'Escape') closeMenu()
}

onMounted(() => {
  if (typeof document === 'undefined') return
  document.addEventListener('mousedown', onDocumentPointerDown)
  document.addEventListener('keydown', onDocumentKeydown)
})
onBeforeUnmount(() => {
  if (typeof document === 'undefined') return
  document.removeEventListener('mousedown', onDocumentPointerDown)
  document.removeEventListener('keydown', onDocumentKeydown)
})
</script>

<style scoped>
.composer-plus-menu { position: relative; display: inline-flex; align-items: center; }
.composer-plus-trigger {
  display: inline-flex; align-items: center; justify-content: center;
  width: 26px; height: 26px; border-radius: 6px;
  border: 1px solid transparent; background: transparent;
  color: var(--cc-text-dim); font-size: 18px; line-height: 1; cursor: pointer;
  transition: color 0.12s, background 0.12s, border-color 0.12s;
}
.composer-plus-trigger:hover:not(:disabled) { color: var(--cc-primary); background: var(--cc-border); }
.composer-plus-trigger:disabled { opacity: 0.45; cursor: not-allowed; }
.composer-plus-popup {
  position: absolute; bottom: calc(100% + 6px); left: 0; min-width: 190px;
  background: var(--cc-bg-tertiary); border: 1px solid var(--cc-border-strong); border-radius: 8px;
  padding: 4px; z-index: 52; box-shadow: 0 4px 16px var(--cc-shadow);
}
.composer-plus-item { display: flex; align-items: center; gap: 6px; border-radius: 6px; }
.composer-plus-item:hover { background: var(--cc-border); }
.composer-plus-item-action {
  flex: 1 1 auto; min-width: 0; display: flex; align-items: center; gap: 8px;
  padding: 7px 10px; border: none; background: transparent; cursor: pointer;
  color: var(--cc-text); font-size: 12px; text-align: left;
}
.composer-plus-item-icon { flex-shrink: 0; color: var(--cc-text-muted); }
.composer-plus-item-label { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.composer-plus-switch {
  flex-shrink: 0; width: 30px; height: 17px; border-radius: 9px; border: none;
  background: var(--cc-toggle-off); position: relative; cursor: pointer;
  margin-right: 8px; padding: 0; transition: background 0.2s;
}
.composer-plus-switch.on { background: var(--cc-primary); }
.composer-plus-switch:disabled { opacity: 0.45; cursor: not-allowed; }
.composer-plus-switch-knob {
  width: 13px; height: 13px; border-radius: 50%;
  background: var(--cc-toggle-knob); position: absolute; top: 2px; left: 2px;
  transition: transform 0.2s;
}
.composer-plus-switch.on .composer-plus-switch-knob { transform: translateX(13px); }
</style>
