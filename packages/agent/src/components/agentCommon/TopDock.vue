<template>
  <section v-if="tabs.length" class="top-dock">
    <!-- 整行可点击伸缩：tab 按钮与动作按钮各自 stop，其余空白（含单 tab 标题）
         冒泡到 header 触发伸缩——beta.25 曾因 tab 区 flex:1 占满整行 + 容器级
         stop 导致只有箭头可点 -->
    <header class="top-dock__header" @click="toggleCollapsed">
      <span class="top-dock__chevron" :class="{ 'is-open': !collapsed }">▸</span>

      <!-- 多 tab：按钮组（自然宽度，不占满整行）；单 tab：纯标题（同样可点伸缩） -->
      <div v-if="tabs.length > 1" class="top-dock__tabs">
        <button
          v-for="tab in tabs"
          :key="tab.key"
          type="button"
          class="top-dock__tab"
          :class="{ 'is-active': tab.key === activeKey }"
          @click.stop="selectTab(tab.key)"
        >
          <span>{{ tab.label }}</span>
          <span v-if="tab.badge" class="top-dock__badge" :class="{ 'is-accent': tab.accent }">{{ tab.badge }}</span>
        </button>
      </div>
      <div v-else class="top-dock__single">
        <span class="top-dock__tab is-active">
          <span>{{ tabs[0].label }}</span>
          <span v-if="tabs[0].badge" class="top-dock__badge" :class="{ 'is-accent': tabs[0].accent }">{{ tabs[0].badge }}</span>
        </span>
      </div>

      <div class="top-dock__actions" @click.stop>
        <slot name="actions"></slot>
      </div>
    </header>

    <div v-if="!collapsed" class="top-dock__body">
      <slot></slot>
    </div>
  </section>
</template>

<script setup>
// 顶部信息坞：把「任务进度」与「会话监控（指挥控制台）」合并为一条 Tab 栏，
// 视觉风格对齐 ClaudeTaskBar（beta.24 起替代两栏上下堆叠的拥挤布局）。
// 折叠/伸缩由本组件持有（整行 header 可点）；tab 内容与右侧动作由父级注入。
// 单 tab 时自动退化为单栏标题形态（如 CodeX 视图只有会话面板）。
import { ref, watch } from 'vue'

const props = defineProps({
  tabs: { type: Array, default: () => [] }, // [{ key, label, badge?, accent? }]
  activeKey: { type: String, default: '' },
  collapsed: { type: Boolean, default: true },
})

const emit = defineEmits(['update:activeKey', 'update:collapsed'])

const localActiveKey = ref(props.tabs[0]?.key || '')
const localCollapsed = ref(props.collapsed)

// 双向绑定兼容：父级可用 v-model 也可不绑（本地自治）；immediate 保证
// 首帧与父级对齐（否则初始高亮 tabs[0] 而父级内容区渲染的是父级 activeKey）
watch(() => props.activeKey, (v) => { if (v) localActiveKey.value = v }, { immediate: true })
watch(() => props.collapsed, (v) => { localCollapsed.value = v })
watch(() => props.tabs, (list) => {
  // 当前 tab 消失（如任务完成隐藏任务 tab）→ 落到最后一个 tab
  if (!list.some(t => t.key === localActiveKey.value)) {
    localActiveKey.value = list[list.length - 1]?.key || ''
  }
})

const activeKey = ref(localActiveKey.value)
watch(localActiveKey, (v) => { activeKey.value = v; emit('update:activeKey', v) })

function selectTab(key) {
  localActiveKey.value = key
  // 切 tab 时保持展开（用户点 tab 的意图是看内容）
  if (localCollapsed.value) {
    localCollapsed.value = false
    emit('update:collapsed', false)
  }
}

function toggleCollapsed() {
  localCollapsed.value = !localCollapsed.value
  emit('update:collapsed', localCollapsed.value)
}
</script>

<style scoped>
.top-dock {
  border: 1px solid var(--cc-border);
  border-radius: 10px;
  background: var(--cc-bg-secondary);
  margin: 8px 12px 0;
  overflow: hidden;
  flex: none;
}
.top-dock__header {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 12px;
  cursor: pointer;
  user-select: none;
}
.top-dock__chevron {
  display: inline-block;
  transition: transform 0.15s ease;
  color: var(--cc-text-muted);
  font-size: 12px;
}
.top-dock__chevron.is-open { transform: rotate(90deg); }

/* 自然宽度：tab 区不占满整行，行内空白冒泡到 header 触发伸缩 */
.top-dock__tabs,
.top-dock__single {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}
.top-dock__tab {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  background: none;
  border: none;
  cursor: pointer;
  color: var(--cc-text-muted);
  font-size: 13px;
  font-weight: 600;
  padding: 5px 12px;
  border-radius: 7px;
}
.top-dock__tab:hover { background: var(--cc-bg-tertiary); color: var(--cc-text); }
.top-dock__tab.is-active {
  background: var(--cc-bg-tertiary);
  color: var(--cc-text);
}
.top-dock__badge {
  background: rgba(148, 163, 184, 0.16);
  color: var(--cc-text-muted);
  border-radius: 999px;
  padding: 0 8px;
  font-size: 11px;
  font-weight: 700;
  line-height: 17px;
}
.top-dock__badge.is-accent {
  background: rgba(232, 162, 61, 0.16);
  color: var(--cc-accent, #e8a23d);
}
.top-dock__actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
  margin-left: auto;
  padding-left: 8px;
}
.top-dock__actions:empty { display: none; }
.top-dock__body {
  border-top: 1px solid var(--cc-border-light);
  padding: 10px 12px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  /* 限高 + 滚动（beta.26 实测：18 个会话卡片全部铺开占掉大半屏，
     对话区被挤没；恢复"固定可见高度 + 滚动条"的原面板形态） */
  max-height: 280px;
  overflow-y: auto;
}
</style>

<style>
/* 动作按钮统一视觉：slot 内容属父作用域，:slotted() 在当前构建链下未生效
   （beta.25 实测按钮白底难看）——改为全局类，各视图动作按钮显式挂
   .top-dock-action（作用域限定在 .top-dock 内，泄漏面可控） */
.top-dock .top-dock-action {
  border: none;
  background: transparent;
  color: var(--cc-text-muted);
  font-size: 12px;
  cursor: pointer;
  padding: 5px 10px;
  border-radius: 6px;
  line-height: 1;
}
.top-dock .top-dock-action:hover {
  background: var(--cc-bg-tertiary);
  color: var(--cc-text);
}
</style>
