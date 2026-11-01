<template>
  <!--
    作业视图（单主舞台·模式一）：受管应用业务页面。V1 渲染虚拟 ERP 假页
    （原型"客户管理"），W5 起由原生 WebContentsView 承载真实页面、本组件
    保留为占位/降级层。页面本身仍是业务事实源——Agent 不复制这套界面。
    pendingFocus（报告证据定位）→ 覆盖层提示 + 聚焦卡片；关闭即清除。
  -->
  <div class="wa-work">
    <!-- 左侧应用导航：原生 view 时可点击深链接；虚构假页仅静态 -->
    <nav class="wa-work-nav">
      <p class="wa-work-nav-title">{{ state.displayName }}</p>
      <ul>
        <li
          v-for="link in deepLinks"
          :key="link.route"
          :class="{ 'is-clickable': Boolean(viewController) }"
          :title="link.anchor ? `data-mc-anchor=${link.anchor}` : link.route"
          @click="onDeepLink(link)"
        >
          <span class="wa-work-nav-dot" aria-hidden="true"></span>{{ link.name }}
        </li>
      </ul>
      <p class="wa-work-nav-user">{{ state.env || '测试环境' }}</p>
    </nav>

    <!-- 业务页面主体：原生 view（真实受管应用）或虚构假页（演示数据集） -->
    <div
      class="wa-work-main"
      :class="{ 'is-spotted': Boolean(state.pendingFocus) && !viewController }"
    >
      <template v-if="viewController">
        <header class="wa-work-head wa-work-head-row">
          <div>
            <h2>{{ state.displayName }}</h2>
            <p>{{ $t('webapp.work.nativeHint') }}</p>
          </div>
          <div class="wa-view-toolbar">
            <button
              type="button"
              :title="$t('webapp.view.back')"
              :disabled="!viewSnapshot?.canGoBack"
              @click="viewController.goBack()"
            >‹</button>
            <button
              type="button"
              :title="$t('webapp.view.forward')"
              :disabled="!viewSnapshot?.canGoForward"
              @click="viewController.goForward()"
            >›</button>
            <button type="button" :title="$t('webapp.view.reload')" @click="viewController.reload()">⟳</button>
            <span v-if="viewSnapshot?.loading" class="wa-view-chip is-loading">{{ $t('webapp.view.loading') }}</span>
            <span v-else-if="fatalError" class="wa-view-chip is-error">
              {{ $t('webapp.view.crashed') }}
              <button type="button" @click="retryOpen()">{{ $t('webapp.view.retry') }}</button>
            </span>
          </div>
        </header>

        <!-- 加载失败 / 导航拦截横幅（W7）：必须放在 viewport 外——原生
             WebContentsView 恒在 DOM 之上，viewport 内的提示会被受管页面
             覆盖而看不见（"登录后空白"曾经就是这样无声的） -->
        <div v-if="viewSnapshot?.error" class="wa-view-banner is-error" role="alert">
          <span class="wa-view-banner-text">
            {{ $t('webapp.view.loadFailed') }}
            <small v-if="viewSnapshot.error.description">{{ viewSnapshot.error.description }}</small>
          </span>
          <button type="button" class="wa-view-banner-action" @click="retryLoad()">{{ $t('webapp.view.retry') }}</button>
        </div>
        <div v-else-if="visibleNotice" class="wa-view-banner is-notice" role="status">
          <span class="wa-view-banner-text">{{ noticeText }}</span>
          <button
            type="button"
            class="wa-view-banner-dismiss"
            :title="$t('webapp.view.dismiss')"
            @click="dismissedNoticeKey = visibleNotice.key"
          >×</button>
        </div>

        <!-- 原生 view 挂载位：view 覆盖此矩形；覆盖层（抽屉/指引）打开时 view 隐藏 -->
        <div :ref="el => viewController.bindViewport(el)" class="wa-work-viewport">
          <p v-if="!viewSnapshot" class="wa-work-viewport-fallback">{{ $t('webapp.view.fallback') }}</p>
        </div>
      </template>

      <template v-else>
      <header class="wa-work-head">
        <h2>{{ isErp ? $t('webapp.work.erpTitle') : $t('webapp.work.genericTitle') }}</h2>
        <p>{{ $t('webapp.work.sourceHint') }}</p>
      </header>

      <div class="wa-work-stats">
        <div v-for="stat in stats" :key="stat.label" class="wa-work-stat">
          <small>{{ stat.label }}</small>
          <b>{{ stat.value }}</b>
        </div>
      </div>

      <div class="wa-work-filters" :class="{ 'is-hinted': showFilterHint }">
        <span class="wa-work-field">⌕ {{ $t('webapp.work.searchField') }}</span>
        <span class="wa-work-field">{{ $t('webapp.work.regionField') }}</span>
        <span class="wa-work-field">{{ $t('webapp.work.ownerField') }}</span>
        <button class="wa-work-query" type="button" disabled>{{ $t('webapp.work.queryButton') }}</button>
      </div>

      <div class="wa-work-table">
        <div class="wa-work-row wa-work-row-head">
          <span v-for="col in columns" :key="col">{{ col }}</span>
        </div>
        <div v-for="row in rows" :key="row.code" class="wa-work-row">
          <span>{{ row.code }}</span>
          <span>{{ row.name }}</span>
          <span>{{ row.region }}</span>
          <span>{{ row.owner }}</span>
          <span>{{ row.project }}</span>
          <span>{{ row.receipt }}</span>
          <span :class="row.status === '待跟进' ? 'is-warn' : ''">{{ row.status }}</span>
        </div>
      </div>

      <!-- 证据定位覆盖层（虚构假页专属；原生 view 的定位 = 深链接导航） -->
      <div v-if="state.pendingFocus" class="wa-work-spot">
        <div class="wa-work-spot-card">
          <p class="wa-work-spot-title">{{ $t('webapp.work.locateTitle') }}</p>
          <p class="wa-work-spot-text">{{ spotText }}</p>
          <div class="wa-work-spot-actions">
            <button type="button" @click="showFilterHint = true">{{ $t('webapp.work.showFilters') }}</button>
            <button type="button" class="is-primary" @click="controller.clearPendingFocus()">{{ $t('webapp.work.closeSpot') }}</button>
          </div>
        </div>
      </div>
      </template>
    </div>
  </div>
</template>

<script setup>
/**
 * WebappStageWork —— 作业模式视图（虚构业务假页 + 证据定位提示层）。
 * 组件保持无状态渲染：全部数据经 controller 注入；不触碰 IPC/DOM 侵入。
 */
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ERP_WORK_VIEW_ROWS, ERP_WORK_VIEW_STATS } from './fictionalDataset.mjs'

defineOptions({ name: 'WebappStageWork' })

const props = defineProps({
  controller: { type: Object, required: true },
  /** 原生 view 控制器（W5）；null = 虚拟演示工作区（渲染虚构假页） */
  viewController: { type: Object, default: null },
})

const { t } = useI18n()
const showFilterHint = ref(false)

const state = computed(() => props.controller.state.value)
const isErp = computed(() => state.value?.workspaceId === 'zhijiang-erp')
const viewSnapshot = computed(() => props.viewController?.viewState?.value || null)
const fatalError = computed(() => props.viewController?.fatal?.value || null)

/** 左侧导航 = manifest.deepLinks；原生 view 时点击即深链接导航。 */
function onDeepLink(link) {
  if (!props.viewController || !link?.route) return
  void props.viewController.navigate(link.route)
}

/** 打开失败/崩溃后的重试：重新 webappOpen（分区会话仍在）。 */
function retryOpen() {
  void props.viewController?.open()
}

/** 页面加载失败后的重试：view 仍在就 reload，已回收则重新 open。 */
function retryLoad() {
  const vc = props.viewController
  if (!vc) return
  if (vc.viewEpoch?.value) void vc.reload()
  else void vc.open()
}

// ---- 导航拦截提示（W7）：code+origin 做去重键，关闭后同一条不再弹 ----
const dismissedNoticeKey = ref('')
const visibleNotice = computed(() => {
  const notice = viewSnapshot.value?.notice
  if (!notice?.code) return null
  const key = `${notice.code}|${notice.origin || ''}`
  if (key === dismissedNoticeKey.value) return null
  return { ...notice, key }
})
const noticeText = computed(() => {
  const notice = visibleNotice.value
  if (!notice) return ''
  const key = {
    'external-opened': 'webapp.view.externalOpened',
    'redirect-blocked': 'webapp.view.redirectBlocked',
    'navigation-denied': 'webapp.view.navigationDenied',
  }[notice.code]
  return key ? t(key, { origin: notice.origin || '—' }) : notice.code
})

/** 应用导航 = manifest.deepLinks（受管应用声明的稳定入口）。 */
const deepLinks = computed(() => {
  const links = state.value?.manifest?.deepLinks
  if (Array.isArray(links) && links.length) return links
  return [{ name: t('webapp.work.navWorkspace'), route: '/workspace' }]
})

// 定位清除时同步撤掉筛选高亮
watch(
  () => state.value?.pendingFocus,
  focus => { if (!focus) showFilterHint.value = false },
)

const stats = computed(() => (isErp.value ? ERP_WORK_VIEW_STATS : [
  { label: t('webapp.work.genericStatA'), value: '—' },
  { label: t('webapp.work.genericStatB'), value: '—' },
]))

const columns = computed(() => isErp.value ? [
  t('webapp.work.colCode'), t('webapp.work.colName'), t('webapp.work.colRegion'),
  t('webapp.work.colOwner'), t('webapp.work.colProject'), t('webapp.work.colReceipt'), t('webapp.work.colStatus'),
] : [t('webapp.work.colName'), t('webapp.work.colStatus')])

const rows = computed(() => (isErp.value ? ERP_WORK_VIEW_ROWS : []))

/** 定位提示文案：锚点/路由 + 说明（虚构演示，不渲染任何凭证）。 */
const spotText = computed(() => {
  const focus = state.value?.pendingFocus
  if (!focus) return ''
  const ref = focus.targetRef || {}
  const where = ref.anchor ? `${ref.route} #${ref.anchor}` : ref.route
  return `${t('webapp.work.spotHint')} · ${where}`
})
</script>

<style scoped>
.wa-work {
  flex: 1;
  min-height: 0;
  display: flex;
  background: var(--cc-bg, #ffffff);
}

/* 左侧应用导航（虚构假页的一部分，不是 MindCraft 侧栏） */
.wa-work-nav {
  width: 168px;
  flex: none;
  border-right: 1px solid var(--cc-border-medium, #d4deea);
  padding: 14px 10px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  font-size: 13px;
  color: var(--cc-text-dim, #64748b);
}
.wa-work-nav-title { margin: 0 0 4px; font-weight: 600; color: var(--cc-text, #334155); }
.wa-work-nav ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.wa-work-nav li { display: flex; align-items: center; gap: 8px; padding: 4px 8px; border-radius: 6px; }
.wa-work-nav li:first-child { background: var(--cc-bg-hover, rgba(0, 0, 0, 0.06)); color: var(--cc-text, #334155); }
.wa-work-nav-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--cc-primary, #2563eb); opacity: 0.5; }
.wa-work-nav li.is-clickable { cursor: pointer; }
.wa-work-nav li.is-clickable:hover { color: var(--cc-primary, #2563eb); }
.wa-work-nav-user { margin: auto 0 0; font-size: 12px; color: var(--cc-text-muted, #94a3b8); }

.wa-work-main {
  position: relative;
  flex: 1;
  min-width: 0;
  overflow: auto;
  padding: 18px 22px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.wa-work-main.is-spotted::after {
  content: '';
  position: absolute;
  inset: 0;
  background: rgba(15, 23, 42, 0.08);
  pointer-events: none;
}
.wa-work-head h2 { margin: 0 0 4px; font-size: 17px; color: var(--cc-text, #334155); }
.wa-work-head p { margin: 0; font-size: 12px; color: var(--cc-text-muted, #94a3b8); }
.wa-work-head-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; }

/* 原生 view 工具条（后退/前进/刷新 + 状态 chip） */
.wa-view-toolbar { display: flex; align-items: center; gap: 6px; flex: none; }
.wa-view-toolbar button {
  min-width: 26px;
  padding: 3px 8px;
  border: 1px solid var(--cc-border-medium, #d4deea);
  border-radius: 8px;
  background: transparent;
  font-size: 13px;
  color: var(--cc-text-dim, #64748b);
  cursor: pointer;
}
.wa-view-toolbar button:hover:not(:disabled) { color: var(--cc-primary, #2563eb); border-color: var(--cc-primary, #2563eb); }
.wa-view-toolbar button:disabled { opacity: 0.4; cursor: default; }
.wa-view-chip {
  padding: 3px 10px;
  border-radius: 999px;
  font-size: 11.5px;
  white-space: nowrap;
}
.wa-view-chip.is-loading { background: var(--cc-bg-hover, rgba(0, 0, 0, 0.05)); color: var(--cc-text-dim, #64748b); }
.wa-view-chip.is-error {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  background: rgba(220, 38, 38, 0.08);
  color: #dc2626;
}
.wa-view-chip.is-error button {
  padding: 1px 8px;
  border: 1px solid rgba(220, 38, 38, 0.4);
  border-radius: 999px;
  background: transparent;
  color: #dc2626;
  font-size: 11px;
  cursor: pointer;
}

/* 加载失败/导航拦截横幅（viewport 外，原生 view 覆盖不到） */
.wa-view-banner {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 12px;
  border-radius: 8px;
  font-size: 12px;
  line-height: 1.5;
  flex: none;
}
.wa-view-banner.is-error {
  background: rgba(220, 38, 38, 0.07);
  border: 1px solid rgba(220, 38, 38, 0.25);
  color: #dc2626;
}
.wa-view-banner.is-notice {
  background: rgba(217, 119, 6, 0.07);
  border: 1px solid rgba(217, 119, 6, 0.3);
  color: var(--cc-warning, #d97706);
}
.wa-view-banner-text { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.wa-view-banner-text small { display: block; opacity: 0.75; font-size: 11px; }
.wa-view-banner-action {
  flex: none;
  padding: 2px 12px;
  border: 1px solid currentColor;
  border-radius: 999px;
  background: transparent;
  color: inherit;
  font-size: 11.5px;
  cursor: pointer;
}
.wa-view-banner-dismiss {
  flex: none;
  border: none;
  background: transparent;
  color: inherit;
  font-size: 14px;
  cursor: pointer;
  opacity: 0.7;
}
.wa-view-banner-dismiss:hover { opacity: 1; }

/* 原生 view 挂载位：受管页面以原生矩形覆盖此处；无 view 时显示回退文案 */
.wa-work-viewport {
  position: relative;
  flex: 1;
  min-height: 0;
  border: 1px solid var(--cc-border-medium, #d4deea);
  border-radius: 10px;
  overflow: hidden;
  background: var(--cc-bg-secondary, #f7fafc);
}
.wa-work-viewport-fallback {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  margin: 0;
  font-size: 12.5px;
  color: var(--cc-text-muted, #94a3b8);
}

.wa-work-stats { display: flex; gap: 12px; flex-wrap: wrap; }
.wa-work-stat {
  min-width: 132px;
  padding: 10px 14px;
  border: 1px solid var(--cc-border-medium, #d4deea);
  border-radius: 10px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.wa-work-stat small { font-size: 12px; color: var(--cc-text-dim, #64748b); }
.wa-work-stat b { font-size: 18px; color: var(--cc-text, #334155); }

.wa-work-filters { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; transition: box-shadow 0.2s; }
.wa-work-filters.is-hinted { box-shadow: 0 0 0 2px var(--cc-primary, #2563eb); border-radius: 8px; }
.wa-work-field {
  padding: 5px 10px;
  border: 1px solid var(--cc-border-medium, #d4deea);
  border-radius: 8px;
  font-size: 12px;
  color: var(--cc-text-dim, #64748b);
}
.wa-work-query {
  padding: 5px 14px;
  border: none;
  border-radius: 8px;
  background: var(--cc-primary, #2563eb);
  color: #fff;
  font-size: 12px;
  cursor: not-allowed;
  opacity: 0.65;
}

.wa-work-table {
  border: 1px solid var(--cc-border-medium, #d4deea);
  border-radius: 10px;
  overflow: hidden;
  font-size: 12.5px;
}
.wa-work-row {
  display: grid;
  grid-template-columns: 64px minmax(160px, 1.4fr) 56px 72px minmax(120px, 1fr) 96px 64px;
  gap: 8px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--cc-border-light, #e8eef5);
  color: var(--cc-text, #334155);
}
.wa-work-row:last-child { border-bottom: none; }
.wa-work-row-head { background: var(--cc-bg-hover, rgba(0, 0, 0, 0.04)); font-weight: 600; color: var(--cc-text-dim, #64748b); }
.wa-work-row .is-warn { color: var(--cc-warning, #d97706); font-weight: 600; }

.wa-work-spot {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  padding-bottom: 26px;
}
.wa-work-spot-card {
  max-width: 520px;
  padding: 14px 16px;
  border-radius: 12px;
  border: 1px solid var(--cc-primary, #2563eb);
  background: var(--cc-bg, #ffffff);
  box-shadow: 0 12px 32px rgba(15, 23, 42, 0.18);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.wa-work-spot-title { margin: 0; font-weight: 600; color: var(--cc-primary, #2563eb); }
.wa-work-spot-text { margin: 0; font-size: 12.5px; color: var(--cc-text, #334155); }
.wa-work-spot-actions { display: flex; gap: 8px; justify-content: flex-end; }
.wa-work-spot-actions button {
  padding: 5px 12px;
  border-radius: 8px;
  border: 1px solid var(--cc-border-medium, #d4deea);
  background: transparent;
  font-size: 12px;
  color: var(--cc-text-dim, #64748b);
  cursor: pointer;
}
.wa-work-spot-actions button.is-primary {
  border-color: var(--cc-primary, #2563eb);
  color: var(--cc-primary, #2563eb);
}
</style>
