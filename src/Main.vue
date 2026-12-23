<template>
  <div class="main-layout" :class="[themeClass, { 'is-mac': isMac }]">
    <!-- 窗口控制按钮（无边框模式，macOS 使用原生红绿灯，隐藏自定义按钮） -->
    <div v-if="!isMac" class="win-controls">
      <button class="wc-btn" type="button" @click="minimize">
        <svg width="10" height="10" viewBox="0 0 10 10"><line x1="1" y1="5" x2="9" y2="5" stroke="currentColor" stroke-width="1.2"/></svg>
      </button>
      <button class="wc-btn" type="button" @click="maximize">
        <svg width="10" height="10" viewBox="0 0 10 10"><rect x="1" y="1" width="8" height="8" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>
      </button>
      <button class="wc-btn wc-close" type="button" @click="closeWin">
        <svg width="10" height="10" viewBox="0 0 10 10"><line x1="1" y1="1" x2="9" y2="9" stroke="currentColor" stroke-width="1.2"/><line x1="9" y1="1" x2="1" y2="9" stroke="currentColor" stroke-width="1.2"/></svg>
      </button>
    </div>

    <el-container style="height: 100%">
      <!-- 左侧边栏 -->
      <el-aside class="sidebar" :class="{ collapsed: sidebarCollapsed }" :width="sidebarCollapsed ? '48px' : '64px'">
        <div class="sidebar-inner">
          <div class="sidebar-drag-handle"></div>
          <!-- Logo -->
          <div class="sidebar-logo" @click="$router.push('/main/home')">
            <div class="logo-icon"></div>
          </div>

          <!-- 导航菜单 -->
          <div class="sidebar-nav">
            <div
              class="sidebar-item"
              :class="{ active: activeIndex === '/main/codeHub', 'has-running': codehubHasRunning, 'has-running-multi': runningIndicator.mode === 'badge', 'has-pending': !codehubHasRunning && codehubHasPending && activeIndex !== '/main/codeHub', 'has-notification': !codehubHasRunning && !codehubHasPending && codehubHasNotification && activeIndex !== '/main/codeHub' }"
              :data-running-count="codehubRunningCount"
              @click="openAgentHub"
              :title="runningIndicator.mode === 'badge' ? `${$t('nav.project')} · ${$t('codehub.sessionsRunning', { n: runningIndicator.count })}` : $t('nav.project')"
            >
              <!-- ≥2 个会话运行：数字徽标替代右上角呼吸亮点（口径同项目 Tab 的 running-badge） -->
              <span
                v-if="runningIndicator.mode === 'badge'"
                class="sidebar-running-badge"
                data-testid="sidebar-project-running-badge"
                :data-running-count="runningIndicator.count"
                :title="$t('codehub.sessionsRunning', { n: runningIndicator.count })"
                :aria-label="$t('codehub.sessionsRunning', { n: runningIndicator.count })"
              >{{ runningIndicator.text }}</span>
              <div class="sidebar-icon-wrapper">
                <svg class="nav-icon" width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
                  <polyline points="7 5.5 3.5 10 7 14.5"/>
                  <polyline points="13 5.5 16.5 10 13 14.5"/>
                </svg>
              </div>
              <span v-show="!sidebarCollapsed" class="sidebar-label">{{ $t('nav.project') }}</span>
            </div>

            <div
              class="sidebar-item"
              :class="{ active: activeIndex === '/main/mdViewer' }"
              @click="openMdBrowser"
              :title="$t('nav.docs')"
            >
              <div class="sidebar-icon-wrapper">
                <svg class="nav-icon" width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M11 2.5H5.5a1.5 1.5 0 0 0-1.5 1.5v12a1.5 1.5 0 0 0 1.5 1.5h9a1.5 1.5 0 0 0 1.5-1.5V7L11 2.5z"/>
                  <polyline points="11 2.5 11 7 16 7"/>
                </svg>
              </div>
              <span v-show="!sidebarCollapsed" class="sidebar-label">{{ $t('nav.docsShort') }}</span>
            </div>

            <div
              class="sidebar-item"
              :class="{ active: activeIndex === '/main/chat' }"
              @click="openChatHome"
              :title="$t('nav.chat')"
            >
              <div class="sidebar-icon-wrapper">
                <svg class="nav-icon" width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M3 4h10a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H7l-4 3V6a2 2 0 0 1 2-2z"/>
                </svg>
              </div>
              <span v-show="!sidebarCollapsed" class="sidebar-label">{{ $t('nav.chat') }}</span>
            </div>

            <div
              class="sidebar-item"
              @click="openBrowser"
              :title="$t('nav.browser')"
            >
              <div class="sidebar-icon-wrapper">
                <svg class="nav-icon" width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
                  <circle cx="10" cy="10" r="7"/>
                  <path d="M3 10h14"/>
                  <path d="M10 3c1.6 1.6 2.5 4.4 2.5 7s-.9 5.4-2.5 7c-1.6-1.6-2.5-4.4-2.5-7s.9-5.4 2.5-7z"/>
                </svg>
              </div>
              <span v-show="!sidebarCollapsed" class="sidebar-label">{{ $t('nav.browser') }}</span>
            </div>

            <!-- 分隔线（有已安装插件时显示） -->
            <div v-if="enabledPlugins.length > 0" class="sidebar-separator"></div>

            <!-- 动态插件导航项 -->
            <div
              v-for="plugin in enabledPlugins"
              :key="plugin.id"
              class="sidebar-item"
              :class="{ active: pluginActiveId === plugin.id }"
              @click="openPlugin(plugin.id)"
              :title="plugin.name"
            >
              <div class="sidebar-icon-wrapper">
                <!-- 插件自定义图标（如 manifest.icon 中的 SVG） -->
                <span v-if="plugin.icon" class="nav-icon-plugin" v-html="plugin.icon"></span>
                <!-- 默认网格图标 -->
                <svg v-else class="nav-icon" width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
                  <rect x="3" y="3" width="14" height="14" rx="2"/>
                  <line x1="9" y1="3" x2="9" y2="17"/>
                  <line x1="3" y1="9" x2="17" y2="9"/>
                </svg>
              </div>
              <span v-show="!sidebarCollapsed" class="sidebar-label">{{ plugin.name }}</span>
            </div>

            <!-- "+" 按钮：进入插件市场。P9 定稿：侧栏"插件"入口隐藏（当前用不到）——
                 v-if 门控保留恢复路径（改回 true 即显示）；已安装插件项仍正常展示 -->
            <div
              v-if="showPluginMarketEntry"
              class="sidebar-item sidebar-item--add"
              :class="{ active: activeIndex === '/main/pluginMarket' }"
              @click="$router.push('/main/pluginMarket')"
              :title="$t('nav.addPlugin')"
            >
              <div class="sidebar-icon-wrapper">
                <svg class="nav-icon" width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round">
                  <line x1="10" y1="3" x2="10" y2="17"/>
                  <line x1="3" y1="10" x2="17" y2="10"/>
                </svg>
              </div>
              <span v-show="!sidebarCollapsed" class="sidebar-label">{{ $t('nav.addPlugin') }}</span>
            </div>
          </div>

          <!-- 底部：收缩按钮 + 设置 -->
          <div class="sidebar-bottom">
            <el-popover
              placement="right-start"
              :width="150"
              trigger="click"
              :teleported="false"
              :popper-options="{ strategy: 'fixed' }"
              popper-class="theme-picker-popover"
            >
              <template #reference>
                <div
                  class="sidebar-item"
                  :title="$t('nav.theme') + '：' + $t(claudeTheme.themeLabelKey(claudeTheme.theme))"
                >
                  <div class="sidebar-icon-wrapper">
                    <svg width="18" height="18" viewBox="0 0 16 16" fill="currentColor">
                      <path d="M8 0a8 8 0 1 0 0 16A8 8 0 0 0 8 0zM1.5 8a6.5 6.5 0 0 1 13 0 6.5 6.5 0 0 0-6.5-6.5v13A6.5 6.5 0 0 1 1.5 8z"/>
                    </svg>
                  </div>
                  <span v-show="!sidebarCollapsed" class="sidebar-label">{{ $t('nav.theme') }}</span>
                </div>
              </template>
              <div class="theme-picker">
                <div
                  v-for="t in claudeTheme.themes"
                  :key="t"
                  class="theme-option"
                  :class="{ active: claudeTheme.theme === t }"
                  @click="claudeTheme.setTheme(t)"
                >
                  <span class="theme-dot" :class="`theme-dot-${t}`"></span>
                  <span class="theme-name">{{ $t(claudeTheme.themeLabelKey(t)) }}</span>
                  <el-icon v-if="claudeTheme.theme === t" class="theme-check"><Check /></el-icon>
                </div>
              </div>
            </el-popover>

            <!-- Locale Switcher -->
            <el-popover
              placement="right-start"
              :width="150"
              trigger="click"
              :teleported="false"
              :popper-options="{ strategy: 'fixed' }"
              popper-class="locale-picker-popover"
            >
              <template #reference>
                <div class="sidebar-item" :title="$t('nav.language')">
                  <div class="sidebar-icon-wrapper">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                      <circle cx="12" cy="12" r="10"/>
                      <line x1="2" y1="12" x2="22" y2="12"/>
                      <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>
                    </svg>
                  </div>
                  <span v-show="!sidebarCollapsed" class="sidebar-label">{{ $t('nav.language') }}</span>
                </div>
              </template>
              <LocaleSwitcher />
            </el-popover>

            <div
              class="sidebar-item"
              @click="openSettings"
              :title="$t('nav.settings')"
            >
              <div class="sidebar-icon-wrapper">
                <el-icon :size="20"><Setting /></el-icon>
              </div>
              <span v-show="!sidebarCollapsed" class="sidebar-label">{{ $t('nav.settings') }}</span>
            </div>
          </div>
        </div>
      </el-aside>

      <!-- 右侧内容区 -->
      <el-main class="content-layout">
        <!-- Workbench 正式 UI（设计 3.2 / 7.1）：仅在 build-time flag 开启且
             处于工作区路由（/main/codeHub，边界6b 单一工作区）时接管内容区；
             flag 关闭时整块不渲染，旧 router-view 行为逐字节保留
             （phase-gate 测试锁定）。 -->
        <WorkbenchShell v-if="workbenchUiEnabled" :visible="onWorkbenchRoute" />
        <router-view v-if="!workbenchUiEnabled || !onWorkbenchRoute" v-slot="{ Component }">
          <keep-alive :include="['codeHub', 'mdViewer', 'chat']">
            <component :is="Component" />
          </keep-alive>
        </router-view>
      </el-main>
    </el-container>

    <!-- 设置弹窗（SharedSettings modal） -->
    <SharedSettings ref="sharedSettingsRef" />

  </div>
</template>

<script setup>
import { provide, ref, computed, onMounted, onUnmounted } from "vue";
import { useRoute, useRouter } from "vue-router";
import { Setting, Check } from '@element-plus/icons-vue';
import { SharedSettings, useClaudeThemeStore, resolveRunningIndicator } from '@mindcraft/agent';
import LocaleSwitcher from '@/components/LocaleSwitcher.vue';
import { storeToRefs } from 'pinia';
import { usePluginStore } from '@/stores/pluginStore';
import { createIntentDispatcher, createIntentQueue, documentPayloadToIntent, previewLinkEventToIntent, WORKBENCH_WORKSPACE_PATH } from '@/workbench/navigationIntent.mjs';
import { getNavigationCoordinator } from '@/workbench/navigationCoordinatorInstance.mjs';
import { getAppCloseCoordinator } from '@/lifecycle/appCloseCoordinator.mjs';
import WorkbenchShell from '@/components/workbench/WorkbenchShell.vue';
import { isWorkbenchUiEnabled } from '@/workbench/workbenchFeatureFlag.mjs';

// CloseCoordinator 桥接：主 workbench renderer 存活期间消费 main 的
// 退出握手请求（dirty participant 在各业务模块内注册，如 mdViewer）。
getAppCloseCoordinator();

const settingsDrawer = ref(false);
const activeSetting = ref(null);
const sharedSettingsRef = ref(null);
const sidebarCollapsed = ref(false);
const isMac = window.electronAPI?.isMac ?? false;
// 任务完成通知状态：由 codeHub 更新，用于侧边栏"项目"图标提醒
const codehubHasNotification = ref(false);
// 运行会话总数：由 codeHub 单一写入（跨全部项目 Tab / 全部 Provider），用于侧边栏"项目"亮点/数字徽标
const codehubRunningCount = ref(0);
// session 运行中状态：从 codehubRunningCount 派生（兼容旧注入方）。仅保留非嵌入面板的布尔回退写：
// true 至少计 1，false 归零；不引入第二个运行态来源。
const codehubHasRunning = computed({
  get: () => codehubRunningCount.value > 0,
  set: (has) => { codehubRunningCount.value = has ? Math.max(1, codehubRunningCount.value) : 0 },
});
const runningIndicator = computed(() => resolveRunningIndicator(codehubRunningCount.value));
// 工具审批待处理状态：由 codeHub 更新，用于侧边栏"项目"图标红点提醒
const codehubHasPending = ref(false);
const pluginStore = usePluginStore();
const { enabledPlugins } = storeToRefs(pluginStore);
const claudeTheme = useClaudeThemeStore();
const themeClass = computed(() => `cc-theme-${claudeTheme.theme}`);
provide("settingsDrawer", settingsDrawer);
provide("activeSetting", activeSetting);
provide("codehubHasNotification", codehubHasNotification);
provide("codehubHasRunning", codehubHasRunning);
provide("codehubRunningCount", codehubRunningCount);
provide("codehubHasPending", codehubHasPending);

function openHostSharedSettings(tabKey = '') {
  sharedSettingsRef.value?.open(tabKey)
}
provide("hostOpenSharedSettings", openHostSharedSettings);

function openSettings() {
  const activeAgentKey = typeof window !== 'undefined' ? (window.__mindcraftActiveAgentKey || '') : ''
  sharedSettingsRef.value?.open(activeAgentKey)
}

// 窗口控制（无边框模式）
const minimize = () => window.electronAPI?.minimize()
const maximize = () => window.electronAPI?.maximize()
const closeWin = () => window.electronAPI?.close()

const route = useRoute();
const router = useRouter();
// Workbench 正式 UI 开关（设计 10.0 flag 纪律）：build-time env 决定，
// 默认 false；非工作区路由（home / pluginMarket / 插件路由）即使
// flag 开启也仍走旧 router-view。单一工作区（边界6b）：shell 只在
// /main/codeHub 显示；/main/mdViewer、/main/chat 由 router guard 重定向至此。
const workbenchUiEnabled = isWorkbenchUiEnabled();
const onWorkbenchRoute = computed(() => route.path === WORKBENCH_WORKSPACE_PATH);
// 唯一导航协调器（设计 4.4）：每次事务分配单调 navigationEpoch 与 origin
// （sidebar / external-route / workbench-projection），route 回声按登记
// 归类，projection 不再触发 open/focus；requestId 幂等 + 重复导航短路。
const navigationCoordinator = getNavigationCoordinator();

// P8/B4：消息内 URL"在浏览器中打开"hover 菜单门控——仅 Workbench 正式 UI 下
// 有浏览器模块；独立 claude/codex 窗口与旧 UI（flag=0）不显示消息链接菜单。
if (workbenchUiEnabled) {
  window.__mindcraftPreviewLinkEnabled = true
}

// 侧栏入口统一走 typed navigation intent（设计 4.4）。
// /main/home、/main/pluginMarket 与插件路由不是 workbench 业务面，保持直接路由。
const dispatchNavIntent = createIntentDispatcher({
  adapter: navigationCoordinator,
  source: 'sidebar',
  origin: 'sidebar',
});
const openAgentHub = () => dispatchNavIntent({ type: 'focus-agent' })
// 模块级分屏（边界7）：辅助模块（对话/文档）从侧栏打开一律 beside——
// 在右栏分屏打开（布局尚无该模块时自动创建 secondary），agent 对话恒在
// 左栏不被顶掉；模块已在布局时 openItem 只做 reveal/激活（VSCode 语义）。
const openChatHome = () => dispatchNavIntent({ type: 'focus-chat', target: 'beside' })
// P1：侧栏"浏览器"入口 → 浏览器预览模块。无 URL（P4 空白起始页）——
// open-preview intent 的 url 可选，模块以空白态打开；target:'beside' 与
// 对话/文档模块同一语义（分屏打开，agent 对话不被顶掉）。
const openBrowser = () => dispatchNavIntent({ type: 'open-preview', target: 'beside' })

// P9：侧栏"插件"市场入口隐藏（当前用不到）；恢复时改回 true
const showPluginMarketEntry = false

const activeIndex = computed(() => {
  return route.meta.parent || "/main/codeHub"
})

// 文档浏览：主窗口内嵌视图（不再弹独立窗口）；beside 分屏打开（边界7，见上）
const openMdBrowser = () => dispatchNavIntent({ type: 'open-document', resourceId: 'legacy://document-viewer', target: 'beside' })

// 插件：当前激活的插件 ID（通过路由参数判断）
const pluginActiveId = computed(() => {
  if (route.path.startsWith('/main/plugin/')) {
    return route.params.pluginId
  }
  return null
})

function openPlugin(pluginId) {
  router.push(`/main/plugin/${pluginId}`)
}

// 监听主进程 push 的文档打开请求（agent 消息点文档链接时触发）。
// push 的 intent 先入队：requestId 幂等窗口 + TTL 驱逐（main 每次
// openMdInMain 生成新 requestId，合法重复点击不会被误去重）；当前 router
// 始终就绪故 push 后立即 drain，Phase 3 ready/drain 就绪信号接管时替换
// drain 时机（设计 4.4 OPEN_WORKBENCH_ITEM + DRAIN_WORKBENCH_INTENTS）。
// 主进程 push 属 external-route origin；协调器再做一次 requestId 幂等。
const pushedIntentQueue = createIntentQueue({ limit: 20 })
let disposeOpenMdViewer = null
let disposeOpenPreview = null
let legacyOpenSeq = 0
let previewLinkSeq = 0
let focusChatSeq = 0
// P8/B4：agent 消息链接 hover 菜单"在浏览器中打开" → open-preview intent。
// render.js 派发 window 事件（packages/agent 不 import src/workbench，走事件
// 桥）；此处归一到 typed intent 并经导航协调器 dispatch（origin=external-route，
// 与主进程 push 的文档打开同一 origin 语义）。
const onOpenPreviewFromLink = (event) => {
  const intent = previewLinkEventToIntent({
    url: event?.detail?.url,
    __previewRequestId: `preview-link-${Date.now()}-${++previewLinkSeq}`,
  })
  if (!intent) return
  void navigationCoordinator.dispatch(intent, { origin: 'external-route' })
}
const onFocusChatEvent = (event) => {
  const detail = event?.detail || {}
  const sessionId = typeof detail.sessionId === 'string' && detail.sessionId ? detail.sessionId : ''
  void navigationCoordinator.dispatch({
    requestId: `focus-chat-${Date.now()}-${++focusChatSeq}`,
    type: 'focus-chat',
    target: detail.target || 'beside',
    chatTarget: sessionId ? { sessionId } : undefined,
    source: typeof detail.source === 'string' && detail.source ? detail.source : 'side-ask',
  }, { origin: 'external-route' })
}
const onJumpToSession = () => {
  openAgentHub()
}
onMounted(async () => {
  window.addEventListener('mindcraft-open-preview', onOpenPreviewFromLink)
  window.addEventListener('mindcraft-focus-chat', onFocusChatEvent)
  window.addEventListener('mindcraft-jump-to-session', onJumpToSession)
  disposeOpenMdViewer = window.electronAPI?.onOpenMdViewer?.((payload) => {
    const intent = documentPayloadToIntent(payload)
    if (intent) {
      if (pushedIntentQueue.push(intent)) {
        for (const queued of pushedIntentQueue.drain()) {
          void navigationCoordinator.dispatch(queued, { origin: 'external-route' })
        }
      }
      return
    }
    // Keep the legacy notification usable for callers that do not carry a
    // document payload (for example a plain "show documents" command).
    void navigationCoordinator.dispatch({
      requestId: `route-${Date.now()}-${++legacyOpenSeq}`,
      type: 'open-document',
      resourceId: 'legacy://document-viewer',
      source: 'legacy-open-md-viewer',
    }, { origin: 'external-route' })
  })
  // 主窗口就绪握手：OPEN_MD_VIEWER 监听已注册，此时 main 才投递冷启动/首帧期间
  // 排队的关联文档（系统转交的 .md）。此前由 ready-to-show 触发投递，而它在首帧
  // （本懒加载路由组件挂载前约 100~500 ms）就触发，推送落到无人监听的渲染端被
  // 丢弃——应用未运行时双击 .md 时有时不打开。必须同步发在第一个 await 之前。
  window.electronAPI?.notifyMainRendererReady?.()
  // 验收反馈（2026-08-02）：main -> renderer 打开浏览器预览模块（终端 web-link
  // Ctrl/Cmd+点击等 main 侧来源）。载荷 { url, requestId }；与消息链接共用
  // previewLinkEventToIntent 工厂（URL 政策一致），source 标注 terminal-link。
  disposeOpenPreview = window.electronAPI?.onOpenPreview?.((payload) => {
    const intent = previewLinkEventToIntent({
      url: payload?.url,
      __previewRequestId: typeof payload?.requestId === 'string' && payload.requestId
        ? payload.requestId
        : `preview-open-${Date.now()}-${++previewLinkSeq}`,
      __source: 'terminal-link',
    })
    if (!intent) return
    void navigationCoordinator.dispatch(intent, { origin: 'external-route' })
  })
  // 插件系统：加载已安装列表 + 监听主进程变更
  await pluginStore.loadInstalledPlugins()
  pluginStore.listenForRegistryChanges()
})
onUnmounted(() => {
  window.removeEventListener('mindcraft-open-preview', onOpenPreviewFromLink)
  window.removeEventListener('mindcraft-focus-chat', onFocusChatEvent)
  window.removeEventListener('mindcraft-jump-to-session', onJumpToSession)
  if (typeof disposeOpenMdViewer === 'function') disposeOpenMdViewer()
  if (typeof disposeOpenPreview === 'function') disposeOpenPreview()
  pluginStore.cleanup()
})

// 设置入口（通过 SharedSettings 弹窗触发）
window.electronAPI?.openTabByName?.((progress) => {
  openSettings()
})
</script>

<style lang="scss" scoped>
.main-layout {
  height: 100%;
  --mc-window-controls-width: 138px;
  -webkit-app-region: no-drag;
}

.main-layout.is-mac {
  --mc-window-controls-width: 0px;
}

/* === 内容区顶部拖拽区 === */
.content-layout::before {
  content: '';
  display: block;
  height: 10px;
  margin-right: var(--mc-window-controls-width);
  flex-shrink: 0;
  -webkit-app-region: drag;
}

.is-mac .content-layout::before {
  margin-right: 0;
}

/* === 窗口控制按钮（无边框模式） === */
.win-controls {
  position: fixed;
  top: 0;
  right: 0;
  z-index: 9999;
  display: flex;
  height: 40px;
  -webkit-app-region: no-drag;
}
.wc-btn {
  width: 46px;
  height: 40px;
  padding: 0;
  border: none;
  background: transparent;
  -webkit-app-region: no-drag;
  color: var(--cc-text-dim, #8b949e);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: background 0.12s, color 0.12s;
  &:hover {
    background: var(--cc-bg-hover, rgba(255,255,255,0.1));
    color: var(--cc-text, #e0e5e9);
  }
}
.wc-close:hover {
  background: #e81123;
  color: #fff;
}

/* === 侧边栏 === */
.sidebar {
  background: var(--cc-bg-deepest, #0d1117);
  border-right: 1px solid var(--cc-border-light, #21262d);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  transition: width 0.2s ease;
  -webkit-app-region: drag;

  &.collapsed {
    .sidebar-logo {
      width: 32px;
      height: 32px;
      margin: 4px 8px 16px;
      .logo-icon {
        width: 30px;
        height: 30px;
      }
    }
    .sidebar-item {
      height: 40px;
    }
  }
}

.sidebar-inner {
  display: flex;
  flex-direction: column;
  height: 100%;
  align-items: center;
}

.sidebar-drag-handle {
  width: 100%;
  height: 28px;
  flex-shrink: 0;
  -webkit-app-region: drag;
}

/* Logo */
.sidebar-logo {
  width: 48px;
  height: 48px;
  margin: 4px 8px 24px;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  border-radius: 12px;
  transition: background 0.2s;
  flex-shrink: 0;
  -webkit-app-region: no-drag;

  &:hover {
    background: var(--cc-bg-hover, rgba(255, 255, 255, 0.06));
  }

  .logo-icon {
    width: 44px;
    height: 44px;
    background-image: url(./assets/logo-white.png);
    background-size: contain;
    background-repeat: no-repeat;
    background-position: center;
  }
}

/* 导航区 */
.sidebar-nav {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 0 8px;
}

/* 菜单项 */
.sidebar-item {
  width: 48px;
  height: 48px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  border-radius: 12px;
  cursor: pointer;
  color: var(--cc-text-muted, #8b949e);
  transition: all 0.15s;
  -webkit-app-region: no-drag;
  gap: 2px;
  position: relative;
  isolation: isolate;

  &:hover {
    background: var(--cc-bg-hover, rgba(255, 255, 255, 0.08));
    color: var(--cc-text, #e0e5e9);
  }

  &.active {
    background: var(--cc-primary-bg, rgba(64, 158, 255, 0.15));
    color: var(--cc-primary, #409eff);

    .sidebar-label {
      color: var(--cc-primary, #409eff);
    }
  }

  /* session 运行中通知：纯 GPU 合成层伪元素 opacity 慢呼吸（0 Layout / 0 Paint / 0 位图上传） */
  &.has-running {
    color: var(--cc-warning, #e6a23c);
    .sidebar-label { color: var(--cc-warning, #e6a23c); }
  }

  &.active.has-running {
    background: color-mix(in srgb, var(--cc-warning, #e6a23c) 4%, var(--cc-primary-bg, rgba(64, 158, 255, 0.15)));
  }

  /* 工具审批待处理：侧边栏图标红点（等待用户操作，无动画） */
  &.has-pending {
    color: var(--cc-danger, #f56c6c);
    .sidebar-label { color: var(--cc-danger, #f56c6c); }
  }

  /* 任务完成通知：侧边栏图标绿色柔和脉冲（与 task-done 绿色口径一致，明确区别于运行中琥珀态） */
  &.has-notification {
    color: var(--cc-success, #16a34a);
    .sidebar-label { color: var(--cc-success, #16a34a); }
  }

  /* 底色高亮覆层：固定半透明背景，仅动画 opacity 走 GPU 合成器 */
  &.has-running::before,
  &.has-notification::before {
    content: '';
    position: absolute;
    inset: 0;
    z-index: -1;
    border-radius: inherit;
    pointer-events: none;
    will-change: opacity;
  }
  &.has-running::before {
    background: color-mix(in srgb, var(--cc-warning, #e6a23c) 11%, transparent);
    animation: sidebar-running-blink 2.4s ease-in-out infinite;
  }
  &.active.has-running::before {
    background: color-mix(in srgb, var(--cc-warning, #e6a23c) 8%, transparent);
    animation: sidebar-active-running-blink 2.4s ease-in-out infinite;
  }
  &.has-notification::before {
    background: color-mix(in srgb, var(--cc-success, #16a34a) 12%, transparent);
    animation: sidebar-notify-pulse 1.6s ease-in-out infinite;
  }

  /* 共享的右上角小圆点（has-running 闪烁，has-pending/has-notification 静止） */
  &.has-running::after, &.has-pending::after, &.has-notification::after {
    content: '';
    position: absolute;
    top: 6px;
    right: 6px;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--cc-warning, #e6a23c);
  }
  &.has-pending::after {
    background: var(--cc-danger, #f56c6c);
  }
  &.has-notification::after {
    background: var(--cc-success, #16a34a);
  }
  &.has-running::after {
    box-shadow: 0 0 5px color-mix(in srgb, var(--cc-warning, #e6a23c) 45%, transparent);
    will-change: opacity, transform;
    animation: running-dot-blink 2.4s ease-in-out infinite;
  }
  /* ≥2 个会话运行：隐藏亮点，改由真实 <span class="sidebar-running-badge"> 显示数字 */
  &.has-running.has-running-multi::after {
    content: none;
    box-shadow: none;
    animation: none;
  }

  /* 运行会话数字徽标：琥珀底 + 深色等宽数字；静态精致阴影 + 纯 opacity 呼吸，不缩放避免数字抖动 */
  .sidebar-running-badge {
    position: absolute;
    top: 3px;
    right: 2px;
    z-index: 1;
    box-sizing: border-box;
    min-width: 14px;
    height: 14px;
    padding: 0 4px;
    border-radius: 7px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: var(--cc-warning, #e6a23c);
    color: #1a1204;
    font-size: 9.5px;
    font-weight: 700;
    line-height: 1;
    font-variant-numeric: tabular-nums;
    letter-spacing: 0;
    white-space: nowrap;
    pointer-events: auto;
    box-shadow: 0 0 0 1px color-mix(in srgb, var(--cc-bg-deepest, #0d1117) 70%, transparent), 0 0 5px color-mix(in srgb, var(--cc-warning, #e6a23c) 45%, transparent);
    will-change: opacity;
    animation: running-badge-glow 2.4s ease-in-out infinite;
  }

  .sidebar-icon-wrapper {
    width: 20px;
    height: 20px;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .nav-icon {
    display: block;
  }

  /* 插件自定义 SVG 图标：继承父元素颜色 */
  .nav-icon-plugin {
    display: block;
    width: 20px;
    height: 20px;
  }
  .nav-icon-plugin :deep(svg) {
    width: 20px;
    height: 20px;
    display: block;
  }

  .sidebar-label {
    font-size: 10px;
    line-height: 1;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 56px;
  }
}

/* 侧边栏运行中慢呼吸动画（全部收敛为纯 GPU 合成属性 opacity / transform，零 Skia 光栅化与位图上传） */
@keyframes sidebar-running-blink {
  0%, 100% { opacity: 0; }
  50% { opacity: 1; }
}
@keyframes sidebar-active-running-blink {
  0%, 100% { opacity: 0; }
  50% { opacity: 1; }
}
@keyframes running-dot-blink {
  0%, 100% {
    opacity: 0.45;
    transform: scale(0.88);
  }
  50% {
    opacity: 1;
    transform: scale(1.06);
  }
}

@keyframes running-badge-glow {
  0%, 100% {
    opacity: 0.84;
  }
  50% {
    opacity: 1;
  }
}

/* 侧边栏任务完成通知脉冲动画（伪元素固定绿色底，仅动画 opacity） */
@keyframes sidebar-notify-pulse {
  0%, 100% { opacity: 0; }
  50% { opacity: 1; }
}

/* 底部 */
.sidebar-bottom {
  padding: 8px;
  display: flex;
  flex-direction: column;
  align-items: center;
  flex-shrink: 0;
}

/* 插件导航分隔线 */
.sidebar-separator {
  width: 32px;
  height: 1px;
  background: var(--cc-border-light, #3a3a3a);
  margin: 4px 0;
  flex-shrink: 0;
}

/* "+" 按钮：虚线边框，低透明度，悬停增强 */
.sidebar-item--add {
  opacity: 0.55;
  border: 1px dashed var(--cc-border-light, #3a3a3a);

  &:hover {
    opacity: 1;
    border-style: solid;
  }
}

/* === 主题选择器 === */
/* popover 面板主题适配 */
:deep(.el-popover) {
  background: var(--cc-menu-bg, #252525) !important;
  border: 1px solid var(--cc-menu-border, #3a3a3a) !important;
  box-shadow: 0 6px 16px var(--cc-shadow, rgba(0,0,0,0.6)) !important;
  padding: 4px 0 !important;
  border-radius: 8px !important;
}

.theme-picker {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.theme-option {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 12px;
  border-radius: 6px;
  cursor: pointer;
  font-size: 13px;
  color: var(--cc-menu-text, #ccc);
  transition: background 0.12s;

  &:hover {
    background: var(--cc-menu-hover, #3a3a3a);
  }

  &.active {
    background: var(--cc-primary-bg, rgba(64, 158, 255, 0.12));
    color: var(--cc-primary, #409eff);

    .theme-name {
      font-weight: 500;
    }
  }

  .theme-check {
    margin-left: auto;
    color: var(--cc-primary, #409eff);
    flex-shrink: 0;
  }
}

.theme-dot {
  width: 12px;
  height: 12px;
  border-radius: 50%;
  flex-shrink: 0;
  border: 1px solid rgba(0, 0, 0, 0.1);
}

.theme-dot-dark {
  background: linear-gradient(135deg, #111827 0%, #374151 100%);
  border-color: #6b7280;
}

.theme-dot-light {
  background: linear-gradient(135deg, #ffffff 0%, #f7f6f4 58%, #eceae6 100%);
  border-color: #cfc8be;
}

.theme-dot-blue {
  background: #5b9bd5;
}

.theme-dot-brown {
  background: #9b6b4a;
}

.theme-name {
  white-space: nowrap;
}

/* === 内容区 === */
.content-layout {
  padding: 0 !important;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  background: var(--cc-bg-secondary, #f0f2f5);
  display: flex;
  flex-direction: column;

  :deep(> router-view) {
    flex: 1;
    min-width: 0;
    min-height: 0;
  }
}

</style>
