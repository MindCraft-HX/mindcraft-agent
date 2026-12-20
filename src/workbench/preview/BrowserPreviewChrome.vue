<template>
  <!--
    浏览器预览模块（计划 5.1/5.3）：工具栏 + 预览标签栏 + viewport 锚点 +
    状态栏全部为 host DOM（chrome）；原生沙箱 WebContentsView 经 bounds 桥接
    叠在 viewport 锚点上。host 红线：主 renderer 不接触预览 view 的 DOM/字节
    /console，本组件只调 controller 的控制面。
  -->
  <div class="browser-preview">
    <!-- 工具栏 -->
    <div class="bp-toolbar">
      <button
        class="bp-btn"
        type="button"
        :disabled="!activeTab || !activeTab.canGoBack"
        :title="$t('preview.back')"
        @click="controller.goBack()"
      >
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 3L5.5 8L10 13"/></svg>
      </button>
      <button
        class="bp-btn"
        type="button"
        :disabled="!activeTab || !activeTab.canGoForward"
        :title="$t('preview.forward')"
        @click="controller.goForward()"
      >
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3l4.5 5L6 13"/></svg>
      </button>
      <button
        class="bp-btn"
        type="button"
        :disabled="!activeTab || activeTab.blank"
        :title="$t('preview.reload')"
        @click="controller.reload()"
      >
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v2.6h-2.6"/></svg>
      </button>
      <button
        class="bp-btn"
        type="button"
        :title="$t('preview.home')"
        @click="controller.home()"
      >
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 7.5L8 2.5l5.5 5v6a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-6z"/></svg>
      </button>

      <div class="bp-sep" aria-hidden="true"></div>

      <div class="bp-urlbar" :class="{ 'bp-urlbar--focused': editingAddress }">
        <svg class="bp-lock" :class="{ 'is-secure': isSecureUrl }" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 1.5A3 3 0 0 0 5 4.5V6H4a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V7a1 1 0 0 0-1-1h-1V4.5A3 3 0 0 0 8 1.5zm-1.5 3A1.5 1.5 0 0 1 8 3a1.5 1.5 0 0 1 1.5 1.5V6h-3V4.5z"/></svg>
        <input
          ref="addressInputRef"
          v-model="controller.addressInput.value"
          class="bp-address"
          type="text"
          spellcheck="false"
          :placeholder="$t('preview.addressPlaceholder')"
          @focus="controller.setEditingAddress(true)"
          @blur="controller.setEditingAddress(false)"
          @keydown.enter.prevent="onAddressSubmit()"
        />
        <svg
          v-if="activeTab && activeTab.loading"
          class="bp-spinner"
          viewBox="0 0 16 16"
          fill="none"
          aria-hidden="true"
        >
          <circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.5" stroke-opacity="0.25"/>
          <path d="M14 8a6 6 0 0 0-6-6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
        </svg>
      </div>

      <button
        v-if="splitTarget"
        class="bp-btn bp-toggle"
        type="button"
        :title="$t(splitTarget === 'left' ? 'preview.toggleFull' : 'preview.togglePaged')"
        @click="onToggleSplit()"
      >{{ $t(splitTarget === 'left' ? 'preview.toggleFull' : 'preview.togglePaged') }}</button>

      <el-dropdown trigger="click" @command="onMoreCommand">
        <button class="bp-btn" type="button" :title="$t('preview.more')" aria-label="$t('preview.more')">
          <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="8" cy="3.2" r="1.2"/><circle cx="8" cy="8" r="1.2"/><circle cx="8" cy="12.8" r="1.2"/></svg>
        </button>
        <template #dropdown>
          <el-dropdown-menu>
            <el-dropdown-item command="copy-link" :disabled="!activeTab || activeTab.blank">{{ $t('preview.copyLink') }}</el-dropdown-item>
            <el-dropdown-item command="open-external" :disabled="!activeTab || activeTab.blank">{{ $t('preview.openInSystemBrowser') }}</el-dropdown-item>
            <el-dropdown-item command="devtools" :disabled="!activeTab || activeTab.blank">{{ $t('preview.devtools') }}</el-dropdown-item>
          </el-dropdown-menu>
        </template>
      </el-dropdown>

      <div class="bp-sep" aria-hidden="true"></div>

      <button
        class="bp-btn"
        type="button"
        :title="$t('preview.newTab')"
        @click="controller.newTab(); focusAddress()"
      >
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M8 3v10M3 8h10"/></svg>
      </button>
    </div>

    <!-- 预览标签栏 -->
    <div class="bp-tabs" role="tablist">
      <div
        v-for="tab in controller.tabs.value"
        :key="tab.tabId"
        class="bp-tab"
        :class="{ active: tab.tabId === controller.activeTabId.value, 'has-error': tab.error }"
        role="tab"
        :aria-selected="tab.tabId === controller.activeTabId.value ? 'true' : 'false'"
        :title="tab.url"
        @click="controller.activateTab(tab.tabId)"
        @mousedown.middle.prevent="controller.closeTab(tab.tabId)"
      >
        <span class="bp-fav" :style="{ background: tabFaviconSeed(tab.url || tab.tabId) }" aria-hidden="true"></span>
        <span class="bp-tab-title">{{ previewTabTitle(tab) || $t('preview.newTabTitle') }}</span>
        <button
          class="bp-tab-close"
          type="button"
          :aria-label="$t('workbench.closeTab')"
          tabindex="-1"
          @click.stop="controller.closeTab(tab.tabId)"
        >×</button>
      </div>
      <button
        class="bp-new"
        type="button"
        :title="$t('preview.newTab')"
        @click="controller.newTab(); focusAddress()"
      >+</button>
    </div>

    <!-- viewport（native WebContentsView 锚点） -->
    <div class="bp-viewport-wrap">
      <!-- 空白伪 tab（验收反馈 #5）也显示空白起始提示：activeTab 存在但无原生 view -->
      <div ref="viewportRef" class="bp-viewport" :class="{ 'is-blank': !activeTab || activeTab.blank }">
        <div v-if="!activeTab || activeTab.blank" class="bp-blank">
          <div class="bp-blank-card">
            <p class="bp-blank-title">{{ $t('preview.blankHint') }}</p>
            <!-- 红线③修订：最近浏览历史（设置开关，默认开；上限 200 存储 / 展示 12） -->
            <p v-if="!historyEnabled" class="bp-history-hint">{{ $t('preview.history.disabled') }}</p>
            <p v-else-if="historyItems.length === 0" class="bp-history-hint">{{ $t('preview.history.empty') }}</p>
            <div v-else class="bp-history">
              <div class="bp-history-head">
                <span class="bp-history-heading">{{ $t('preview.history.title') }}</span>
                <button class="bp-history-clear" type="button" @click="onClearHistory">{{ $t('preview.history.clear') }}</button>
              </div>
              <ul class="bp-history-list">
                <li
                  v-for="(item, index) in historyItems"
                  :key="`${item.url}#${index}`"
                  class="bp-history-item"
                  :title="item.url"
                  @click="onOpenHistoryItem(item)"
                >
                  <span class="bp-fav" :style="{ background: tabFaviconSeed(item.url) }" aria-hidden="true"></span>
                  <span class="bp-history-main">
                    <span class="bp-history-item-title">{{ item.title }}</span>
                    <span class="bp-history-item-sub">{{ item.host }}{{ item.path }} · {{ item.timeText }}</span>
                  </span>
                  <button
                    class="bp-history-remove"
                    type="button"
                    :aria-label="$t('preview.history.removeItem')"
                    :title="$t('preview.history.removeItem')"
                    @click.stop="onRemoveHistoryItem(item)"
                  >×</button>
                </li>
              </ul>
            </div>
          </div>
        </div>
        <div v-else-if="viewError" class="bp-error-hint" :title="viewError.url">
          <svg class="bp-error-hint-ico" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 1.8a1 1 0 0 1 .87.5l6.2 10.7A1 1 0 0 1 14.2 14H1.8a1 1 0 0 1-.87-1.5l6.2-10.7A1 1 0 0 1 8 1.8zM8 6a.8.8 0 0 0-.8.8v2.9a.8.8 0 0 0 1.6 0V6.8A.8.8 0 0 0 8 6zm0 6.2a.9.9 0 1 0 0-1.8.9.9 0 0 0 0 1.8z"/></svg>
          <span class="bp-error-hint-text">{{ $t(viewError.messageKey, viewError.params) }}</span>
        </div>
      </div>
    </div>

    <!-- 状态栏 -->
    <div class="bp-status">
      <span class="bp-status-msg">{{ statusText }}</span>
      <span class="bp-status-meta">{{ $t('preview.statusMeta') }}</span>
    </div>
  </div>
</template>

<script setup>
/**
 * BrowserPreviewChrome — web:preview 模块的真实宿主（组合根）。
 *
 * 与 DocumentHomeSurface 同一接线模式：挂载时经 defineExpose 的
 * createWorkbenchAdapter() 绑定 registry（singleton 按 itemId），卸载对称
 * 解绑，经 ADAPTER_RUNTIME_INJECT_KEY 通知 shell 刷新订阅。
 *
 * 数据流：controller 只经 window.electronAPI.preview* 控制面与 main 通信；
 * 页面状态（url/title/loading/error）全部由 PREVIEW_VIEW_STATE 单播投影，
 * 本组件不做任何 DOM 侵入（红线②）。
 */
import { computed, inject, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage, ElMessageBox } from 'element-plus'
import { getWorkbench } from '@/workbench/workbenchInstance.mjs'
import { WEB_PREVIEW_ITEM_ID } from '@/workbench/workbenchRegistry.mjs'
import { ADAPTER_RUNTIME_INJECT_KEY } from '@/workbench/workbenchItemHostModel.mjs'
import { PRIMARY_GROUP_ID } from '@/workbench/layoutModel.mjs'
import { splitItemCommand } from '@/workbench/workbenchShellModel.mjs'
import { classifyPreviewShortcut, formatHistoryRelativeTime, previewLoadErrorInfo, previewTabTitle, tabFaviconSeed } from './browserPreviewModel.mjs'
import { createBrowserPreviewAdapter } from './browserPreviewAdapter.mjs'
import { useBrowserPreviewController } from './useBrowserPreviewController.js'

defineOptions({ name: 'BrowserPreviewChrome' })

const props = defineProps({
  itemId: { type: String, required: true },
  surfaceState: { type: Object, required: true },
})

const { t } = useI18n()
const { registry, store } = getWorkbench()
const adapterRuntime = inject(ADAPTER_RUNTIME_INJECT_KEY, null)

const viewportRef = ref(null)
const addressInputRef = ref(null)

const controller = useBrowserPreviewController({
  surfaceState: () => props.surfaceState,
  viewportRef,
})
const adapter = createBrowserPreviewAdapter({ controller })

// ---- 全屏/分页 toggle（验收 Q1，镜像 DocumentHome 内页按钮） ----
// 布局订阅：按钮方向（分页 / 全屏）跟随浏览器模块所在 group 与最大化态；
// 点击走 splitItemCommand——secondary 时全屏 = 临时最大化（布局不动），
// primary 时分页 = 移回 secondary。
const storeSnapshot = shallowRef(store.getSnapshot())
let unsubscribeLayout = null
let unsubscribeBoundsSync = null

const splitTarget = computed(() => {
  const group = storeSnapshot.value.layout.groups.find(candidate => candidate.itemIds.includes(WEB_PREVIEW_ITEM_ID))
  if (!group) return ''
  // 所在 group 已最大化（全屏）→ 按钮 = 分页（退出最大化）
  if (storeSnapshot.value.maximizedGroupId === group.id) return 'right'
  return group.id === PRIMARY_GROUP_ID ? 'right' : 'left'
})

function onToggleSplit() {
  // 与文档模块内页按钮同一命令：模块已在布局（按钮 v-if splitTarget 门控），
  // 纯 primary↔secondary 移动，不变式（primary 不搬空等）由 moveTabCommand 兜底
  splitItemCommand({ itemId: WEB_PREVIEW_ITEM_ID, store, layout: store.getSnapshot().layout })
}

const activeTab = computed(() => controller.activeTab.value)
const editingAddress = computed(() => controller.editingAddress.value)

/** 当前 tab 的加载错误展示信息（B5 错误态：加载失败/超时/拒绝分文案）。 */
const viewError = computed(() => {
  const tab = activeTab.value
  if (!tab?.error) return null
  return previewLoadErrorInfo(tab.error)
})

/** https → 绿锁；http/无 URL → 中性锁（原型 lock 语义不误导）。 */
const isSecureUrl = computed(() => /^https:/i.test(String(activeTab.value?.url || '')))

// ---- 空白页浏览历史（红线③修订：仅展示持久化最近历史，点击直达） ----
const historyEnabled = computed(() => controller.historyEnabled.value)
const historyItems = computed(() => controller.historyList.value.map(item => {
  const rel = formatHistoryRelativeTime(item.visitedAt)
  return { ...item, timeText: t(rel.key, rel.params) }
}))

function onOpenHistoryItem(item) {
  void controller.openUrl(item.url)
}
function onRemoveHistoryItem(item) {
  controller.removeHistoryEntry(item.url)
}
function onClearHistory() {
  ElMessageBox.confirm(t('preview.history.clearConfirm'), t('preview.history.title'), {
    type: 'warning',
    confirmButtonText: t('preview.history.clear'),
    cancelButtonText: t('preview.history.cancel'),
  })
    .then(() => {
      controller.clearHistory()
      ElMessage.success(t('preview.history.cleared'))
    })
    .catch(() => { /* 取消：不动 */ })
}

const statusText = computed(() => {
  // 加载错误优先占位状态栏（与 viewport 内错误提示一致）
  if (viewError.value) return t(viewError.value.messageKey, viewError.value.params)
  const message = controller.statusMessage.value
  if (!message) return t('preview.ready')
  // controller 写入的 i18n key 或 main 原始 reason（view-crashed 等）
  return message.startsWith('preview.') ? t(message) : message
})

function onAddressSubmit() {
  void controller.submitAddress()
}

function onMoreCommand(command) {
  if (command === 'copy-link') {
    void controller.copyLink().then(ok => {
      ElMessage[ok ? 'success' : 'warning'](ok ? t('preview.linkCopied') : t('preview.linkCopyFailed'))
    })
  } else if (command === 'open-external') {
    controller.openInSystemBrowser()
  } else if (command === 'devtools') {
    void controller.toggleDevTools()
  }
}

function focusAddress() {
  // 下一帧聚焦：newTab 先置 pendingNewTab，聚焦让用户直接输入
  requestAnimationFrame(() => addressInputRef.value?.focus?.())
}

// ---- 快捷键（B5：Ctrl/Cmd+L 聚焦地址栏、R 刷新、W 关预览 tab） ----
// 挂在 document 捕获阶段：模块 active 时抢在 shell 的 Ctrl+W 组合 tab 路由
// （shell div bubble）之前拦截，只消费浏览器语义；模块非 active 一律放行。
function onShortcutKeydown(event) {
  if (props.surfaceState?.active !== true) return
  const decision = classifyPreviewShortcut({
    ctrl: event.ctrlKey,
    meta: event.metaKey,
    alt: event.altKey,
    shift: event.shiftKey,
    key: event.key,
    hasActiveTab: !!activeTab.value,
  })
  if (!decision) return
  // 长按自动重复不得连关多个预览 tab（对齐 shell Ctrl+W 的 R7 守卫）
  if (decision.command === 'close-tab' && event.repeat) return
  event.preventDefault()
  event.stopPropagation()
  if (decision.command === 'focus-address') {
    focusAddress()
    requestAnimationFrame(() => addressInputRef.value?.select?.())
  } else if (decision.command === 'reload') {
    void controller.reload()
  } else if (decision.command === 'close-tab') {
    void controller.closeTab(activeTab.value.tabId)
  }
}

// ---- adapter 绑定（与 DocumentHomeSurface 同一模式） ----
let unbindAdapter = null

function createWorkbenchAdapter() {
  return adapter
}

onMounted(() => {
  unbindAdapter = registry.bindAdapter(WEB_PREVIEW_ITEM_ID, adapter)
  adapterRuntime?.notifyAdapterChanged(WEB_PREVIEW_ITEM_ID)
  document.addEventListener('keydown', onShortcutKeydown, true)
  unsubscribeLayout = store.subscribe(next => { storeSnapshot.value = next })
  // 分隔条拖动结束 / 分屏模式切换 / 最大化恢复后布局比例变化：同步重算
  // 原生预览 view 的 bounds（ResizeObserver 之外的双保险）
  unsubscribeBoundsSync = store.subscribe(() => { controller.scheduleBounds?.() })
})

onBeforeUnmount(() => {
  document.removeEventListener('keydown', onShortcutKeydown, true)
  if (unsubscribeLayout) unsubscribeLayout()
  unsubscribeLayout = null
  if (unsubscribeBoundsSync) unsubscribeBoundsSync()
  unsubscribeBoundsSync = null
  if (unbindAdapter) unbindAdapter()
  unbindAdapter = null
  // B6 review A4：显式释放 adapter 的 subscribeChange 订阅（卫生项，
  // controller 的 changeListeners 闭包不被循环引用泄漏）
  adapter.dispose?.()
  adapterRuntime?.notifyAdapterChanged(WEB_PREVIEW_ITEM_ID)
})

defineExpose({ createWorkbenchAdapter })
</script>

<style scoped>
/*
 * 壳层 chrome 纪律（边界17/19）：浏览器模块在 shell 作用域内，不用 --doc-*
 * 变量（会吃硬编码回落值）；一律 --cc-* 主题 token。
 */
.browser-preview {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--cc-bg-secondary, rgba(255, 255, 255, 0.88));
}

/* === 工具栏 === */
.bp-toolbar {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 6px 8px;
  border-bottom: 1px solid var(--cc-border-medium, #d4deea);
  flex-shrink: 0;
}

.bp-btn {
  width: 28px;
  height: 28px;
  border-radius: 7px;
  border: none;
  background: transparent;
  color: var(--cc-text-dim, #64748b);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.bp-btn:hover:not(:disabled) {
  background: var(--cc-bg-hover, rgba(0, 0, 0, 0.06));
  color: var(--cc-text, #334155);
}
.bp-btn:disabled {
  opacity: 0.35;
  cursor: default;
}
.bp-btn svg {
  width: 15px;
  height: 15px;
  display: block;
}

/* 全屏/分页 toggle（验收 Q1）：文本按钮（镜像文档模块工具栏），
   按钮文案表达目标模式——分页（在 primary） / 全屏模式（在 secondary） */
.bp-toggle {
  width: auto;
  padding: 0 8px;
  font-size: 12px;
  color: var(--cc-text-dim, #64748b);
  white-space: nowrap;
}

.bp-sep {
  width: 1px;
  height: 18px;
  background: var(--cc-border-medium, #d4deea);
  margin: 0 2px;
  flex-shrink: 0;
}

/* === 地址栏 === */
.bp-urlbar {
  flex: 1;
  height: 28px;
  min-width: 0;
  background: var(--cc-bg, #ffffff);
  border: 1px solid var(--cc-border-medium, #d4deea);
  border-radius: 8px;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 10px;
}
.bp-urlbar--focused {
  border-color: var(--cc-primary, #2563eb);
}
.bp-lock {
  width: 11px;
  height: 11px;
  color: var(--cc-text-muted, #94a3b8);
  flex-shrink: 0;
}
.bp-lock.is-secure {
  color: var(--cc-success, #16a34a);
}
.bp-address {
  flex: 1;
  min-width: 0;
  background: transparent;
  border: none;
  outline: none;
  color: var(--cc-text, #334155);
  font-size: 12.5px;
  font-family: inherit;
}
.bp-address::placeholder {
  color: var(--cc-text-muted, #94a3b8);
}
.bp-spinner {
  width: 13px;
  height: 13px;
  color: var(--cc-primary, #2563eb);
  flex-shrink: 0;
  animation: bp-spin 1s linear infinite;
}

/* === 预览标签栏 === */
.bp-tabs {
  display: flex;
  align-items: flex-end;
  gap: 4px;
  padding: 0 8px;
  flex-shrink: 0;
  overflow-x: auto;
  overflow-y: hidden;
  border-bottom: 1px solid var(--cc-border-medium, #d4deea);
  min-height: 32px;
}
.bp-tabs::-webkit-scrollbar { height: 5px; }
.bp-tabs::-webkit-scrollbar-thumb {
  background: var(--cc-border-strong, #94a3b8);
  border-radius: 999px;
}

.bp-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  max-width: 210px;
  padding: 0 6px 0 10px;
  background: var(--cc-bg-hover, rgba(0, 0, 0, 0.04));
  border: 1px solid var(--cc-border-medium, #d4deea);
  border-bottom: none;
  border-radius: 8px 8px 0 0;
  font-size: 12px;
  color: var(--cc-text-dim, #64748b);
  cursor: pointer;
  flex-shrink: 0;
  user-select: none;
}
.bp-tab.active {
  background: var(--cc-bg, #ffffff);
  color: var(--cc-text, #334155);
  border-bottom: 2px solid var(--cc-primary, #2563eb);
}
.bp-tab.has-error {
  color: var(--cc-danger, #ef4444);
}

.bp-fav {
  width: 13px;
  height: 13px;
  border-radius: 3px;
  flex-shrink: 0;
}
.bp-tab-title {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.bp-tab-close {
  width: 16px;
  height: 16px;
  border-radius: 3px;
  border: none;
  background: transparent;
  color: var(--cc-text-muted, #94a3b8);
  cursor: pointer;
  font-size: 12px;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.bp-tab-close:hover {
  background: var(--cc-bg-hover, rgba(0, 0, 0, 0.08));
  color: var(--cc-text, #334155);
}

.bp-new {
  width: 28px;
  height: 28px;
  border-radius: 8px 8px 0 0;
  border: 1px dashed var(--cc-border-strong, #94a3b8);
  background: transparent;
  color: var(--cc-text-muted, #94a3b8);
  font-size: 15px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  margin-bottom: 0;
}
.bp-new:hover {
  color: var(--cc-primary, #2563eb);
  border-style: solid;
}

/* === viewport（native view 锚点） === */
.bp-viewport-wrap {
  flex: 1;
  min-height: 0;
  padding: 8px;
  position: relative;
}
.bp-viewport {
  width: 100%;
  height: 100%;
  border-radius: 0 0 9px 9px;
  overflow: hidden;
  position: relative;
  background: var(--cc-bg, #ffffff);
  border: 1px solid var(--cc-border-medium, #d4deea);
}
.bp-blank {
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}
.bp-blank-card {
  width: min(560px, 88%);
  max-height: 100%;
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 18px 20px;
  box-sizing: border-box;
}
.bp-blank-title {
  color: var(--cc-text-muted, #94a3b8);
  font-size: 13px;
  text-align: center;
  flex-shrink: 0;
}
.bp-history-hint {
  color: var(--cc-text-muted, #94a3b8);
  font-size: 12px;
  text-align: center;
}
.bp-history {
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.bp-history-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-shrink: 0;
}
.bp-history-heading {
  font-size: 12px;
  font-weight: 600;
  color: var(--cc-text-dim, #64748b);
}
.bp-history-clear {
  border: none;
  background: transparent;
  color: var(--cc-text-muted, #94a3b8);
  font-size: 11.5px;
  cursor: pointer;
  padding: 2px 6px;
  border-radius: 5px;
}
.bp-history-clear:hover {
  color: var(--cc-danger, #ef4444);
  background: var(--cc-bg-hover, rgba(0, 0, 0, 0.06));
}
.bp-history-list {
  margin: 0;
  padding: 0;
  list-style: none;
  overflow-y: auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.bp-history-list::-webkit-scrollbar { width: 5px; }
.bp-history-list::-webkit-scrollbar-thumb {
  background: var(--cc-border-strong, #94a3b8);
  border-radius: 999px;
}
.bp-history-item {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 7px 9px;
  border-radius: 8px;
  cursor: pointer;
  user-select: none;
}
.bp-history-item:hover {
  background: var(--cc-bg-hover, rgba(0, 0, 0, 0.06));
}
.bp-history-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.bp-history-item-title {
  font-size: 12.5px;
  color: var(--cc-text, #334155);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.bp-history-item-sub {
  font-size: 11px;
  color: var(--cc-text-muted, #94a3b8);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.bp-history-remove {
  width: 18px;
  height: 18px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--cc-text-muted, #94a3b8);
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
  display: none;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.bp-history-item:hover .bp-history-remove {
  display: inline-flex;
}
.bp-history-remove:hover {
  background: var(--cc-bg-hover, rgba(0, 0, 0, 0.08));
  color: var(--cc-text, #334155);
}
.bp-error-hint {
  position: absolute;
  left: 12px;
  bottom: 10px;
  max-width: 70%;
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--cc-danger, #ef4444);
  background: var(--cc-bg, #ffffff);
  padding: 4px 10px;
  border-radius: 6px;
  border: 1px solid var(--cc-border-medium, #d4deea);
  box-shadow: 0 2px 8px var(--cc-shadow, rgba(0, 0, 0, 0.08));
}
.bp-error-hint-ico {
  width: 13px;
  height: 13px;
  flex-shrink: 0;
}
.bp-error-hint-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* === 状态栏 === */
.bp-status {
  height: 26px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 0 12px;
  font-size: 11px;
  color: var(--cc-text-muted, #94a3b8);
  border-top: 1px solid var(--cc-border-medium, #d4deea);
  background: var(--cc-bg-secondary, rgba(255, 255, 255, 0.88));
}
.bp-status-msg {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bp-status-meta {
  margin-left: auto;
  flex-shrink: 0;
}

@keyframes bp-spin {
  to { transform: rotate(360deg); }
}
</style>
