<template>
  <!--
    webapp:<workspaceId> 的真实宿主（组合根）——单主舞台 Agent 工作区。
    结构（镜像 docs/tmp/webapp-agent-workbench-v2.html）：
    stage-head（身份 + URL pill + 作业/报告/过程 + 页面指引）
    → stage-body（互斥三模式；抽屉覆盖层）
    → bottom bar（任务 chip/上下文/输入/停止/发送）。
    与 DocumentHomeSurface/BrowserPreviewChrome 同一接线模式：挂载时
    绑定 registry adapter（webapp 多实例按 itemId），卸载对称解绑。
  -->
  <div class="wa-surface">
    <template v-if="controller.ready.value">
      <header class="wa-head">
        <div class="wa-head-identity">
          <span class="wa-head-app" aria-hidden="true">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><rect x="2" y="3" width="12" height="10" rx="2"/><path d="M5 7h6M5 10h4"/></svg>
          </span>
          <span class="wa-head-name">{{ state.displayName }}</span>
          <span v-if="state.badge" class="wa-head-badge">{{ state.badge }}</span>
        </div>

        <span class="wa-head-url" :title="$t('webapp.head.urlHint')">{{ hostLabel }}</span>

        <nav class="wa-head-modes" role="tablist">
          <button
            v-for="mode in modes"
            :key="mode"
            type="button"
            role="tab"
            :aria-selected="state.mode === mode ? 'true' : 'false'"
            :class="{ active: state.mode === mode }"
            @click="controller.setMode(mode)"
          >{{ $t(`webapp.mode.${mode}`) }}</button>
        </nav>

        <div class="wa-head-actions">
          <button type="button" :title="$t('webapp.head.guideHint')" @click="guideOpen = !guideOpen">
            {{ $t('webapp.head.guide') }}
          </button>
          <button
            v-if="splitTarget"
            type="button"
            @click="onToggleSplit()"
          >{{ $t(splitTarget === 'left' ? 'preview.toggleFull' : 'preview.togglePaged') }}</button>
        </div>
      </header>

      <div class="wa-body">
        <WebappStageWork v-show="state.mode === 'work'" :controller="controller" :view-controller="nativeView ? viewController : null" />
        <WebappStageReport v-if="state.mode === 'report'" :controller="controller" />
        <WebappStageProcess v-if="state.mode === 'process'" :controller="controller" />

        <!-- 页面指引浮层（manifest 深链接/锚点 = 稳定契约说明） -->
        <Transition name="wa-guide">
          <div v-if="guideOpen" class="wa-guide">
            <header>
              <b>{{ $t('webapp.guide.title') }}</b>
              <button type="button" @click="guideOpen = false">×</button>
            </header>
            <ul>
              <li v-for="link in deepLinks" :key="link.route">
                <b>{{ link.name }}</b>
                <small>{{ link.anchor ? `data-mc-anchor=${link.anchor}` : link.route }}</small>
              </li>
            </ul>
            <p>{{ $t('webapp.guide.hint') }}</p>
          </div>
        </Transition>

        <WebappTaskDrawer :controller="controller" :open="state.drawerOpen" />
        <div
          v-if="state.drawerOpen"
          class="wa-drawer-mask"
          @click="controller.toggleDrawer(false)"
        ></div>
      </div>

      <WebappBottomBar :controller="controller" />
    </template>

    <!-- 未知/未注册 workspaceId：安全空态（不渲染任何业务内容） -->
    <div v-else class="wa-surface-empty">
      <p>{{ $t('webapp.empty') }}</p>
    </div>
  </div>
</template>

<script setup>
/**
 * WebappWorkspaceSurface —— webapp 工作区组合根。
 *
 * 数据流：useWebappWorkspaceController（V1 虚拟数据集；Phase 4 接 Runtime
 * Adapter）；adapter（getSnapshot/subscribe/activate/requestClose）在挂载
 * 时经 registry.bindAdapter 绑定到 itemId（多实例键），经
 * ADAPTER_RUNTIME_INJECT_KEY 通知 shell 刷新订阅。
 */
import { computed, inject, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { getWorkbench } from '@/workbench/workbenchInstance.mjs'
import { ADAPTER_RUNTIME_INJECT_KEY } from '@/workbench/workbenchItemHostModel.mjs'
import { PRIMARY_GROUP_ID } from '@/workbench/layoutModel.mjs'
import { splitItemCommand } from '@/workbench/workbenchShellModel.mjs'
import { useWebappWorkspaceController } from './useWebappWorkspaceController.js'
import { useWebappViewController } from './useWebappViewController.js'
import { createWebappWorkspaceAdapter } from './webappWorkspaceAdapter.mjs'
import WebappStageWork from './WebappStageWork.vue'
import WebappStageReport from './WebappStageReport.vue'
import WebappStageProcess from './WebappStageProcess.vue'
import WebappTaskDrawer from './WebappTaskDrawer.vue'
import WebappBottomBar from './WebappBottomBar.vue'

defineOptions({ name: 'WebappWorkspaceSurface' })

const props = defineProps({
  itemId: { type: String, required: true },
  surfaceState: { type: Object, required: true },
})

const { t } = useI18n()
const { store, registry } = getWorkbench()
const adapterRuntime = inject(ADAPTER_RUNTIME_INJECT_KEY, null)

const guideOpen = ref(false)
const modes = Object.freeze(['work', 'report', 'process'])

const controller = useWebappWorkspaceController({ itemId: props.itemId })

/**
 * adapter 绑定对"晚到的 ready"健壮：用户目录是 settings KV 异步水合
 *（W6），挂载时 state 可能仍为 null——watch ready 后补建并补绑。
 */
let adapter = null
let adapterMounted = false
let unbindAdapter = null
function ensureAdapter() {
  if (adapter || !controller.ready.value) return
  adapter = createWebappWorkspaceAdapter({ controller })
  if (adapterMounted) {
    unbindAdapter = registry.bindAdapter(props.itemId, adapter)
    adapterRuntime?.notifyAdapterChanged(props.itemId)
  }
}
watch(controller.ready, ensureAdapter, { immediate: true })

/**
 * 原生 view 控制器（W5）：非虚拟工作区挂载即 webappOpen；虚拟工作区
 *（*.mindcraft.example 假页）内部 no-op，不建原生 view。
 */
const viewController = useWebappViewController({
  stageController: controller,
  surfaceState: props.surfaceState,
  guideOpen,
})
const nativeView = computed(() => controller.ready.value && !controller.state.value?.fictional)

const state = computed(() => controller.state.value)

/** URL pill：只显示 host（红线：完整 URL/标题不落 UI 冗余与日志）。 */
const hostLabel = computed(() => {
  try {
    const url = new URL(state.value?.manifest?.startUrl || '')
    return url.host
  } catch {
    return ''
  }
})

const deepLinks = computed(() => state.value?.manifest?.deepLinks || [])

// ---- 全屏/分页 toggle（镜像 preview/document 的 splitItemCommand 接线） ----
const storeSnapshot = shallowRef(store.getSnapshot())
let unsubscribeLayout = null

const splitTarget = computed(() => {
  const group = storeSnapshot.value.layout.groups.find(candidate => candidate.itemIds.includes(props.itemId))
  if (!group) return ''
  if (storeSnapshot.value.maximizedGroupId === group.id) return 'right'
  return group.id === PRIMARY_GROUP_ID ? 'right' : 'left'
})

function onToggleSplit() {
  splitItemCommand({ itemId: props.itemId, store, layout: store.getSnapshot().layout })
}

onMounted(() => {
  unsubscribeLayout = store.subscribe(next => { storeSnapshot.value = next })
  adapterMounted = true
  if (adapter && !unbindAdapter) {
    unbindAdapter = registry.bindAdapter(props.itemId, adapter)
    adapterRuntime?.notifyAdapterChanged(props.itemId)
  }
})
onBeforeUnmount(() => {
  unsubscribeLayout?.()
  unbindAdapter?.()
  unbindAdapter = null
  adapterRuntime?.notifyAdapterChanged(props.itemId)
  adapter?.dispose?.()
  viewController.dispose()
})
</script>

<style scoped>
.wa-surface {
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--cc-bg, #ffffff);
  position: relative;
}

/* stage head */
.wa-head {
  flex: none;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 14px;
  border-bottom: 1px solid var(--cc-border-medium, #d4deea);
  background: var(--cc-bg-secondary, rgba(255, 255, 255, 0.92));
}
.wa-head-identity { display: flex; align-items: center; gap: 8px; min-width: 0; }
.wa-head-app {
  width: 22px;
  height: 22px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 6px;
  background: var(--cc-primary-soft, rgba(37, 99, 235, 0.1));
  color: var(--cc-primary, #2563eb);
}
.wa-head-app svg { width: 13px; height: 13px; }
.wa-head-name { font-size: 13.5px; font-weight: 600; color: var(--cc-text, #334155); white-space: nowrap; }
.wa-head-badge {
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--cc-success-soft, rgba(22, 163, 74, 0.1));
  color: var(--cc-success, #16a34a);
  font-size: 11px;
  white-space: nowrap;
}
.wa-head-url {
  padding: 2px 10px;
  border-radius: 999px;
  border: 1px solid var(--cc-border-medium, #d4deea);
  font-size: 11px;
  color: var(--cc-text-muted, #94a3b8);
  white-space: nowrap;
}
.wa-head-modes {
  margin-left: auto;
  display: flex;
  gap: 2px;
  padding: 2px;
  border-radius: 10px;
  background: var(--cc-bg-hover, rgba(0, 0, 0, 0.05));
}
.wa-head-modes button {
  padding: 4px 14px;
  border: none;
  border-radius: 8px;
  background: transparent;
  font-size: 12.5px;
  color: var(--cc-text-dim, #64748b);
  cursor: pointer;
}
.wa-head-modes button.active {
  background: var(--cc-bg, #ffffff);
  color: var(--cc-primary, #2563eb);
  font-weight: 600;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.12);
}
.wa-head-actions { display: flex; gap: 6px; }
.wa-head-actions button {
  padding: 4px 10px;
  border-radius: 8px;
  border: 1px solid var(--cc-border-medium, #d4deea);
  background: transparent;
  font-size: 12px;
  color: var(--cc-text-dim, #64748b);
  cursor: pointer;
}
.wa-head-actions button:hover { color: var(--cc-primary, #2563eb); border-color: var(--cc-primary, #2563eb); }

/* stage body（互斥模式容器） */
.wa-body {
  flex: 1;
  min-height: 0;
  position: relative;
  display: flex;
  flex-direction: column;
}

/* 页面指引浮层 */
.wa-guide {
  position: absolute;
  top: 10px;
  right: 14px;
  z-index: 40;
  width: 300px;
  padding: 12px 14px;
  border-radius: 12px;
  border: 1px solid var(--cc-border-medium, #d4deea);
  background: var(--cc-bg, #ffffff);
  box-shadow: 0 12px 32px rgba(15, 23, 42, 0.14);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.wa-guide header { display: flex; align-items: center; justify-content: space-between; }
.wa-guide header b { font-size: 13px; color: var(--cc-text, #334155); }
.wa-guide header button { border: none; background: transparent; font-size: 14px; color: var(--cc-text-muted, #94a3b8); cursor: pointer; }
.wa-guide ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.wa-guide li { display: flex; flex-direction: column; gap: 1px; padding: 6px 8px; border-radius: 8px; background: var(--cc-bg-hover, rgba(0, 0, 0, 0.04)); }
.wa-guide li b { font-size: 12px; color: var(--cc-text, #334155); }
.wa-guide li small { font-size: 11px; color: var(--cc-text-muted, #94a3b8); word-break: break-all; }
.wa-guide p { margin: 0; font-size: 11px; line-height: 1.6; color: var(--cc-text-muted, #94a3b8); }
.wa-guide-enter-active,
.wa-guide-leave-active { transition: opacity 0.15s ease, transform 0.15s ease; }
.wa-guide-enter-from,
.wa-guide-leave-to { opacity: 0; transform: translateY(-6px); }

.wa-drawer-mask { position: absolute; inset: 0; z-index: 20; }

.wa-surface-empty { margin: auto; color: var(--cc-text-muted, #94a3b8); font-size: 13px; }
</style>
