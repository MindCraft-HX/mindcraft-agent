<template>
  <!--
    任务抽屉（原型：当前任务收进底部状态条，点击从左侧弹出，选择后立即收起）。
    分组：当前与进行中 / 最近完成；页脚固定授权摘要（授权范围/写入边界）。
    搜索只过滤本工作区任务列表；"新建"V1 为入口占位（Phase 4 接任务创建）。
  -->
  <Transition name="wa-drawer">
    <aside v-if="open" class="wa-drawer" :aria-label="$t('webapp.drawer.title')">
      <header class="wa-drawer-head">
        <b>{{ $t('webapp.drawer.title') }}</b>
        <button type="button" class="wa-drawer-new" :title="$t('webapp.drawer.newHint')" disabled>＋</button>
      </header>

      <div class="wa-drawer-search">
        <input
          v-model="keyword"
          type="text"
          :placeholder="$t('webapp.drawer.searchPlaceholder')"
        />
      </div>

      <div class="wa-drawer-body">
        <section v-if="activeTasks.length">
          <h4>{{ $t('webapp.drawer.groupActive') }}</h4>
          <button
            v-for="task in activeTasks"
            :key="task.id"
            type="button"
            class="wa-drawer-item"
            :class="{ 'is-current': task.id === state.activeTaskId }"
            @click="controller.selectTask(task.id)"
          >
            <span class="wa-drawer-status" :class="`is-${taskStatusOf(task)}`" aria-hidden="true"></span>
            <span class="wa-drawer-item-main">
              <b>{{ task.title }}</b>
              <small>{{ task.subtitle }}</small>
            </span>
          </button>
        </section>

        <section v-if="doneTasks.length">
          <h4>{{ $t('webapp.drawer.groupDone') }}</h4>
          <button
            v-for="task in doneTasks"
            :key="task.id"
            type="button"
            class="wa-drawer-item"
            :class="{ 'is-current': task.id === state.activeTaskId }"
            @click="controller.selectTask(task.id)"
          >
            <span class="wa-drawer-status is-done" aria-hidden="true"></span>
            <span class="wa-drawer-item-main">
              <b>{{ task.title }}</b>
              <small>{{ task.subtitle }}</small>
            </span>
          </button>
        </section>

        <p v-if="!activeTasks.length && !doneTasks.length" class="wa-drawer-empty">
          {{ $t('webapp.drawer.empty') }}
        </p>
      </div>

      <footer v-if="state.authSummary" class="wa-drawer-foot">
        <p><span>{{ $t('webapp.drawer.authRead') }}</span>{{ state.authSummary.read }}</p>
        <p><span>{{ $t('webapp.drawer.authWrite') }}</span>{{ state.authSummary.write }}</p>
        <button type="button" disabled :title="$t('webapp.drawer.auditHint')">
          {{ $t('webapp.drawer.audit') }} →
        </button>
      </footer>
    </aside>
  </Transition>
</template>

<script setup>
/**
 * WebappTaskDrawer —— 左侧任务抽屉。选择任务即收起（stageSelectTask
 * 语义）；分组投影与状态点由模型推导，不在此另存状态。
 */
import { computed, ref } from 'vue'
import { taskStatusOf } from './webappStageModel.mjs'

defineOptions({ name: 'WebappTaskDrawer' })

const props = defineProps({
  controller: { type: Object, required: true },
  open: { type: Boolean, default: false },
})

const keyword = ref('')

const state = computed(() => props.controller.state.value)

const filtered = computed(() => {
  const query = keyword.value.trim().toLowerCase()
  const tasks = state.value?.tasks || []
  if (!query) return tasks
  return tasks.filter(task =>
    task.title.toLowerCase().includes(query) || task.subtitle.toLowerCase().includes(query),
  )
})

/** 当前与进行中：非终态；最近完成：done/failed/cancelled。 */
const activeTasks = computed(() => filtered.value.filter(task => !['done', 'failed', 'cancelled'].includes(taskStatusOf(task))))
const doneTasks = computed(() => filtered.value.filter(task => ['done', 'failed', 'cancelled'].includes(taskStatusOf(task))))
</script>

<style scoped>
.wa-drawer {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  width: 296px;
  z-index: 30;
  display: flex;
  flex-direction: column;
  background: var(--cc-bg-secondary, rgba(255, 255, 255, 0.97));
  border-right: 1px solid var(--cc-border-medium, #d4deea);
  box-shadow: 8px 0 24px rgba(15, 23, 42, 0.08);
  backdrop-filter: blur(4px);
}

.wa-drawer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 14px;
  border-bottom: 1px solid var(--cc-border-light, #e8eef5);
  font-size: 13px;
  color: var(--cc-text, #334155);
}
.wa-drawer-new {
  width: 24px;
  height: 24px;
  border-radius: 6px;
  border: 1px solid var(--cc-border-medium, #d4deea);
  background: transparent;
  color: var(--cc-text-dim, #64748b);
  cursor: not-allowed;
  opacity: 0.6;
}

.wa-drawer-search { padding: 10px 12px 4px; }
.wa-drawer-search input {
  width: 100%;
  box-sizing: border-box;
  padding: 6px 10px;
  border: 1px solid var(--cc-border-medium, #d4deea);
  border-radius: 8px;
  font-size: 12px;
  color: var(--cc-text, #334155);
  background: var(--cc-bg, #ffffff);
  outline: none;
}
.wa-drawer-search input:focus { border-color: var(--cc-primary, #2563eb); }

.wa-drawer-body { flex: 1; min-height: 0; overflow: auto; padding: 8px 10px; display: flex; flex-direction: column; gap: 14px; }
.wa-drawer-body h4 { margin: 0 0 6px; font-size: 11px; font-weight: 600; letter-spacing: 0.04em; color: var(--cc-text-muted, #94a3b8); }
.wa-drawer-item {
  width: 100%;
  display: flex;
  gap: 10px;
  align-items: flex-start;
  padding: 8px 10px;
  margin-bottom: 4px;
  border: 1px solid transparent;
  border-radius: 10px;
  background: transparent;
  text-align: left;
  cursor: pointer;
}
.wa-drawer-item:hover { background: var(--cc-bg-hover, rgba(0, 0, 0, 0.05)); }
.wa-drawer-item.is-current { border-color: var(--cc-primary, #2563eb); background: var(--cc-primary-soft, rgba(37, 99, 235, 0.06)); }
.wa-drawer-status { width: 8px; height: 8px; margin-top: 6px; border-radius: 50%; flex: none; background: var(--cc-text-muted, #94a3b8); }
.wa-drawer-status.is-running { background: var(--cc-primary, #2563eb); }
.wa-drawer-status.is-awaiting { background: var(--cc-warning, #d97706); }
.wa-drawer-status.is-done { background: var(--cc-success, #16a34a); }
.wa-drawer-status.is-failed { background: var(--cc-danger, #dc2626); }
.wa-drawer-item-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.wa-drawer-item-main b { font-size: 12.5px; color: var(--cc-text, #334155); }
.wa-drawer-item-main small { font-size: 11px; color: var(--cc-text-muted, #94a3b8); }
.wa-drawer-empty { margin: 12px 4px; font-size: 12px; color: var(--cc-text-muted, #94a3b8); }

.wa-drawer-foot {
  padding: 10px 14px;
  border-top: 1px solid var(--cc-border-light, #e8eef5);
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.wa-drawer-foot p { margin: 0; font-size: 11.5px; color: var(--cc-text-dim, #64748b); display: flex; gap: 8px; }
.wa-drawer-foot p span { flex: none; color: var(--cc-text-muted, #94a3b8); }
.wa-drawer-foot button {
  margin-top: 6px;
  align-self: flex-start;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--cc-primary, #2563eb);
  font-size: 11.5px;
  cursor: not-allowed;
  opacity: 0.6;
}

.wa-drawer-enter-active,
.wa-drawer-leave-active { transition: transform 0.18s ease, opacity 0.18s ease; }
.wa-drawer-enter-from,
.wa-drawer-leave-to { transform: translateX(-12px); opacity: 0; }
</style>
