<template>
  <!--
    统一任务条（原型：状态、上下文、输入与停止/确认在底部，与当前任务绑定）。
    左：当前任务 chip（点开抽屉）；中：上下文 chips；右：输入 + 停止/发送。
    V1 虚拟数据：停止仅执行中可用且提示 Phase 4 接入；发送追加 user-input。
  -->
  <footer class="wa-bar">
    <button type="button" class="wa-bar-task" :title="$t('webapp.bar.taskHint')" @click="controller.toggleDrawer()">
      <span class="wa-bar-status" :class="`is-${taskStatus}`" aria-hidden="true"></span>
      <span class="wa-bar-task-main">
        <b>{{ currentTask?.title || $t('webapp.bar.noTask') }}</b>
        <small>{{ statusText }}</small>
      </span>
      <span class="wa-bar-caret" aria-hidden="true">⌄</span>
    </button>

    <div class="wa-bar-context">
      <span v-for="chip in contextChips" :key="chip" class="wa-bar-chip">{{ chip }}</span>
    </div>

    <div class="wa-bar-composer">
      <input
        type="text"
        :value="state.composerDraft"
        :placeholder="$t('webapp.bar.placeholder')"
        @input="onDraft($event)"
        @keydown.enter.prevent="onSubmit()"
      />
      <button
        v-if="taskStatus === 'running'"
        type="button"
        class="wa-bar-stop"
        :title="$t('webapp.bar.stopHint')"
        disabled
      >{{ $t('webapp.bar.stop') }}</button>
      <button
        type="button"
        class="wa-bar-send"
        :disabled="!canSend"
        @click="onSubmit()"
      >{{ $t('webapp.bar.send') }}</button>
    </div>
  </footer>
</template>

<script setup>
/**
 * WebappBottomBar —— 底部统一任务条。发送 = 追加用户输入事件到当前任务
 * （V1 虚拟；Phase 4 接 Runtime Agent）；停止 V1 仅展示态。
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

defineOptions({ name: 'WebappBottomBar' })

const props = defineProps({
  controller: { type: Object, required: true },
})

const { t } = useI18n()

const state = computed(() => props.controller.state.value)
const currentTask = computed(() => props.controller.currentTask.value)
const taskStatus = computed(() => props.controller.taskStatus.value)

const statusText = computed(() => {
  if (!currentTask.value) return t('webapp.bar.noTask')
  return currentTask.value.subtitle || t(`webapp.status.${taskStatus.value}`)
})

/** 上下文 chips：环境 + 能力声明（虚构演示与 manifest 能力拼接）。 */
const contextChips = computed(() => state.value?.modeChips || [])

const canSend = computed(() => Boolean((state.value?.composerDraft || '').trim()) && Boolean(currentTask.value))

function onDraft(event) {
  props.controller.setDraft(event.target.value || '')
}
function onSubmit() {
  if (canSend.value) props.controller.submitInput()
}
</script>

<style scoped>
.wa-bar {
  flex: none;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 12px;
  border-top: 1px solid var(--cc-border-medium, #d4deea);
  background: var(--cc-bg-secondary, rgba(255, 255, 255, 0.92));
}

.wa-bar-task {
  display: flex;
  align-items: center;
  gap: 8px;
  max-width: 320px;
  padding: 5px 10px;
  border: 1px solid var(--cc-border-medium, #d4deea);
  border-radius: 10px;
  background: var(--cc-bg, #ffffff);
  cursor: pointer;
  text-align: left;
}
.wa-bar-task:hover { border-color: var(--cc-primary, #2563eb); }
.wa-bar-status { width: 8px; height: 8px; border-radius: 50%; flex: none; background: var(--cc-text-muted, #94a3b8); }
.wa-bar-status.is-running { background: var(--cc-primary, #2563eb); }
.wa-bar-status.is-awaiting { background: var(--cc-warning, #d97706); }
.wa-bar-status.is-done { background: var(--cc-success, #16a34a); }
.wa-bar-status.is-failed { background: var(--cc-danger, #dc2626); }
.wa-bar-task-main { display: flex; flex-direction: column; min-width: 0; }
.wa-bar-task-main b { font-size: 12.5px; color: var(--cc-text, #334155); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.wa-bar-task-main small { font-size: 11px; color: var(--cc-text-muted, #94a3b8); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.wa-bar-caret { color: var(--cc-text-muted, #94a3b8); font-size: 11px; }

.wa-bar-context { display: flex; gap: 6px; flex: 1; min-width: 0; overflow: hidden; }
.wa-bar-chip {
  flex: none;
  padding: 3px 10px;
  border-radius: 999px;
  border: 1px solid var(--cc-border-medium, #d4deea);
  font-size: 11.5px;
  color: var(--cc-text-dim, #64748b);
  white-space: nowrap;
}

.wa-bar-composer { display: flex; gap: 8px; align-items: center; flex: none; }
.wa-bar-composer input {
  width: 320px;
  padding: 7px 12px;
  border: 1px solid var(--cc-border-medium, #d4deea);
  border-radius: 10px;
  font-size: 12.5px;
  color: var(--cc-text, #334155);
  background: var(--cc-bg, #ffffff);
  outline: none;
}
.wa-bar-composer input:focus { border-color: var(--cc-primary, #2563eb); }
.wa-bar-stop,
.wa-bar-send {
  padding: 7px 16px;
  border-radius: 10px;
  font-size: 12.5px;
  cursor: pointer;
  border: 1px solid var(--cc-border-medium, #d4deea);
  background: transparent;
  color: var(--cc-text-dim, #64748b);
}
.wa-bar-stop:disabled { cursor: not-allowed; opacity: 0.5; }
.wa-bar-send {
  border-color: var(--cc-primary, #2563eb);
  background: var(--cc-primary, #2563eb);
  color: #fff;
}
.wa-bar-send:disabled { opacity: 0.45; cursor: not-allowed; }
</style>
