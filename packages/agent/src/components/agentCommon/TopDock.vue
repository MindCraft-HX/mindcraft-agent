<template>
  <section v-if="tabs.length" class="top-dock">
    <!-- 整行可点击伸缩：tab 按钮与动作按钮各自 stop，其余空白（含单 tab 标题）
         冒泡到 header 触发伸缩——beta.25 曾因 tab 区 flex:1 占满整行 + 容器级
         stop 导致只有箭头可点 -->
    <header class="top-dock__header" @click="toggleCollapsed">
      <span class="top-dock__chevron" :class="{ 'is-open': !collapsed }">▸</span>

      <!-- 多 tab：按钮组（自然宽度，不占满整行）；单 tab：纯标题（同样可点伸缩）
           tab.subLabel：可选副标签胶囊（如「预计还需 ~3m」），由父级经 tabs 传入，
           或由插槽内组件经 provide('topDockSetTabMeta') 联动更新（折叠态下面板已卸载仍可见） -->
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
          <span v-if="subLabelOf(tab)" class="top-dock__eta" :title="subLabelOf(tab)">
            <svg class="top-dock__eta-icon" width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="8" cy="8" r="6.1" />
              <path d="M8 4.6V8l2.3 1.5" />
            </svg>
            <span>{{ subLabelOf(tab) }}</span>
          </span>
        </button>
      </div>
      <div v-else class="top-dock__single">
        <span class="top-dock__tab is-active">
          <span>{{ tabs[0].label }}</span>
          <span v-if="tabs[0].badge" class="top-dock__badge" :class="{ 'is-accent': tabs[0].accent }">{{ tabs[0].badge }}</span>
          <span v-if="subLabelOf(tabs[0])" class="top-dock__eta" :title="subLabelOf(tabs[0])">
            <svg class="top-dock__eta-icon" width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="8" cy="8" r="6.1" />
              <path d="M8 4.6V8l2.3 1.5" />
            </svg>
            <span>{{ subLabelOf(tabs[0]) }}</span>
          </span>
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
// 顶部信息坞：把「任务进度」与「会话监控（编排指挥舱）」合并为一条 Tab 栏，
// 视觉风格对齐 ClaudeTaskBar（beta.24 起替代两栏上下堆叠的拥挤布局）。
// 折叠/伸缩由本组件持有（整行 header 可点）；tab 内容与右侧动作由父级注入。
// 单 tab 时自动退化为单栏标题形态（如 CodeX 视图只有会话面板）。
import { computed, onBeforeUnmount, provide, ref, watch } from 'vue'

const props = defineProps({
  // [{ key, label, badge?, accent?, subLabel? }]；subLabel 为可选副标签胶囊（如「预计还需 ~3m」），
  // 可传字符串或 (nowMs) => string 的按秒求值函数（父级在面板未挂载时据此续算）
  tabs: { type: Array, default: () => [] },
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

// ── Tab 元信息联动（Mission Control：零壳层改动的折叠态预期时间胶囊）──
// 插槽内组件（如 OrchestratorPanel）经 inject('topDockSetTabMeta')(tabKey, meta) 更新某个
// tab 的 subLabel：meta = { subLabel } 或 null（清除）。面板只在所属 tab 展开时挂载，
// 折叠 / 切 tab 即卸载——所以副标签由本组件持有，不随面板生命周期丢失。
const tabMeta = ref({}) // tabKey -> string | (nowMs) => string
const nowTick = ref(Date.now())

function resolveTabKey(tabKey) {
  if (props.tabs.some(tab => tab.key === tabKey)) return tabKey
  // 未命中具体 key（调用方只知道自己承载的内容，不知道宿主 tab 的 key）：落到当前激活
  // tab——插槽内容只在所属 tab 激活时挂载，「当前激活」即调用方的宿主 tab。
  const active = activeKey.value
  return props.tabs.some(tab => tab.key === active) ? active : ''
}

/**
 * subLabel 可传字符串，或 (nowMs) => string 的按秒求值函数（面板卸载后由本组件续算剩余时间）。
 * 返回副标签实际落到的 tab key（调用方后续应按它精确更新，尤其是卸载阶段——那时激活 tab 可能已变）。
 */
function setTabMeta(tabKey, meta) {
  const key = resolveTabKey(tabKey)
  if (!key) return ''
  const subLabel = typeof meta?.subLabel === 'function' ? meta.subLabel : String(meta?.subLabel || '')
  tabMeta.value = { ...tabMeta.value, [key]: subLabel || null }
  return key
}
provide('topDockSetTabMeta', setTabMeta)

/**
 * 解析 tab 的副标签：插槽内面板经 provide 推送的副标签优先（展开态的实时闭包）；它求值为空（面板尚未挂载，
 * 或折叠卸载后留下的有界闭包已过期隐去）时，回落父级经 tabs 传入的 subLabel（折叠态由壳层探测行续算）。
 * 字符串直接使用，函数按 nowTick 求值；取第一个非空结果。`live` 表示胜出的是函数（需要 1s 心跳续算）。
 */
function resolveSubLabel(tab) {
  // accent tab（会话监控）：运行计数徽标为空即当前无活跃运行，整体剩余预期没有意义，直接隐去
  if (tab?.accent && !tab.badge) return { text: '', live: false }
  for (const raw of [tabMeta.value[tab?.key], tab?.subLabel]) {
    if (raw === null || raw === undefined || raw === '') continue
    let text = ''
    if (typeof raw === 'function') {
      try { text = String(raw(nowTick.value) || '') } catch (_) { text = '' }
    } else {
      text = String(raw)
    }
    if (text) return { text, live: typeof raw === 'function' }
  }
  return { text: '', live: false }
}

function subLabelOf(tab) {
  return resolveSubLabel(tab).text
}

// 仅当实际显示的副标签来自「按秒求值」的函数时才走 1s 心跳（驱动剩余时间递减）；求值为空（无可估时运行 /
// 已隐去）或显示的是静态字符串时零定时器——无编排运行时不占任何定时器。
const hasLiveMeta = computed(() => props.tabs.some(tab => resolveSubLabel(tab).live))
let liveTimer = null
watch(hasLiveMeta, (live) => {
  if (!live) {
    if (liveTimer) { clearInterval(liveTimer); liveTimer = null }
    return
  }
  // 心跳刚起步时先把时钟对齐到当前，避免拿挂载时的旧 nowTick 算出偏大的剩余时间
  nowTick.value = Date.now()
  if (liveTimer || typeof setInterval !== 'function') return
  liveTimer = setInterval(() => {
    if (typeof document !== 'undefined' && document.hidden) return
    nowTick.value = Date.now()
  }, 1000)
}, { immediate: true })
onBeforeUnmount(() => { if (liveTimer) clearInterval(liveTimer) })
</script>

<style scoped>
/* Mission Control 顶栏：利落 8px 圆角 + 微对比层次（容器 / 标题条 / 内容区三级背景） */
.top-dock {
  border: 1px solid var(--cc-border);
  border-radius: 8px;
  background: var(--cc-bg-secondary);
  box-shadow: inset 0 1px 0 color-mix(in srgb, var(--cc-text) 4%, transparent);
  margin: 8px 12px 0;
  overflow: hidden;
  flex: none;
}
.top-dock__header {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 12px;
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
  border-radius: 8px;
}
.top-dock__tab:hover { background: var(--cc-bg-tertiary); color: var(--cc-text); }
.top-dock__tab.is-active {
  background: var(--cc-bg-tertiary);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--cc-text) 5%, transparent);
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
/* 副标签胶囊（预期时间）：线性时钟 + 细边框，静态不循环 */
.top-dock__eta {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 19px;
  padding: 0 8px;
  border-radius: 8px;
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  color: var(--cc-text-secondary);
  background: color-mix(in srgb, var(--cc-text-muted) 8%, transparent);
  border: 1px solid color-mix(in srgb, var(--cc-text-muted) 18%, transparent);
}
.top-dock__tab.is-active .top-dock__eta {
  color: var(--cc-accent, #e8a23d);
  background: color-mix(in srgb, var(--cc-accent, #e8a23d) 10%, transparent);
  border-color: color-mix(in srgb, var(--cc-accent, #e8a23d) 26%, transparent);
}
.top-dock__eta-icon {
  flex-shrink: 0;
  opacity: 0.85;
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
