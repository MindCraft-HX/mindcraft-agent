<template>
  <div
    ref="viewerRootRef"
    class="doc-viewer"
    :data-path-context-cwd="currentContextDir"
    :data-path-context-workspace-root="currentContextDir"
    data-path-context-source="document-viewer"
    @dragover.prevent
    @drop.prevent="onDrop"
  >
    <!-- 文档域 chrome：工具栏 + tab 条 + 右键菜单内聚在 DocumentHome -->
    <DocumentHome
      :tabs="tabs"
      :active-tab-id="activeTabId"
      :current-tab="currentTab"
      :edit-state="editStates[activeTabId]"
      :edit-mode="getCurrentEditMode(activeTabId)"
      :split-target="splitTarget"
      @update:active-tab-id="activeTabId = $event"
      @open-file="openFile"
      @save="saveCurrentTab"
      @set-mode="setEditMode(activeTabId, $event)"
      @split-right="emit('split-right')"
      @close-tab="removeTab"
      @close-tabs="closeTabs"
      @reorder="reorderTabs"
      @reveal-in-folder="revealCurrentTabInFolder"
      @refresh="refreshActiveTab"
    />

    <!-- 单文档内容区：viewer 选择/编辑 props/加载遮罩全部内聚在 DocumentItemView -->
    <DocumentItemView
      v-if="currentTab"
      ref="itemViewRef"
      :tab="currentTab"
      :edit-state="editStates[activeTabId]"
      :edit-mode="getCurrentEditMode(activeTabId)"
      :edit-mode-raw="tabEditModes[activeTabId] || ''"
      :reload-revision="tabReloadRevisions[activeTabId] || 0"
      @open-external="confirmOpenExternal"
      @editor-change="onEditorChange(activeTabId, $event)"
      @update:dirty="onViewerDirtyUpdate"
    />

    <!-- 落地页（边界7）：无打开文档时不再是空图标死页——最近文档列表
         点击直接打开（recentDocs setting，与 App 首页同一数据源） -->
    <div v-else class="doc-landing">
      <el-empty
        :description="$t('doc.emptyHint')"
        class="doc-empty"
      />
      <div v-if="recentDocs.length" class="doc-recent">
        <div class="doc-recent-title">{{ $t('doc.recentDocs') }}</div>
        <button
          v-for="doc in recentDocs"
          :key="doc.filePath"
          type="button"
          class="doc-recent-item"
          @click="openRecentDoc(doc)"
        >
          <span class="doc-recent-name">{{ doc.name || $t('home.unnamedFile') }}</span>
          <span class="doc-recent-path" :title="doc.filePath">{{ doc.filePath }}</span>
        </button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick, onActivated, onDeactivated, onMounted, onBeforeUnmount, reactive, ref, watch } from 'vue'

defineOptions({ name: 'mdViewer' })

// 模块级嵌入（边界6a）：作为 Workbench document:home 模块宿主挂载时，
// 宿主经 props 下发 surfaceState 与拆分/全屏能力；legacy 路由页模式
// （flag 关）下 props 取默认值，行为逐字节保留。
const props = defineProps({
  // 显式激活协议（设计 3.3）：{ visible, active, groupId }；提供时文档级
  // 快捷键（Ctrl+S/Ctrl+Tab）仅 active 生效（隐藏/驻车 surface 不抢快捷键）
  surfaceState: { type: Object, default: null },
  // 拆分方向（模块级）：'right'=模块在 primary（按钮=向右拆分），
  // 'left'=已在 secondary（按钮=移回左侧）；'' = 按钮隐藏（legacy 默认）
  splitTarget: { type: String, default: '' },
})
const emit = defineEmits(['split-right'])
import { i18n } from '@/i18n'
import { ElMessage, ElMessageBox } from 'element-plus'
import DocumentHome from '@/documents/DocumentHome.vue'
import DocumentItemView from '@/documents/DocumentItemView.vue'
import { createDocumentTab } from './documentPayload.mjs'
import { createPendingDocumentTab, finalizeDocumentTab } from './documentTabs.mjs'
import { serializeDocTabs, migrateDocTabsPayload } from './documentTabsPersistence.mjs'
import { isEditableFile, EDIT_MODE, defaultEditMode } from './editState.mjs'
import { getDocumentTabScrollOwner } from './documentScrollPolicy.mjs'
import { isImageDocumentExtension, resolveDocumentViewerType } from './viewerRegistry.mjs'
import { createDocumentController } from '@/documents/documentController.mjs'
import { createDocumentElectronAdapter } from '@/documents/documentElectronAdapter.mjs'
import { createDocumentWorkbenchAdapter } from '@/documents/documentWorkbenchAdapter.mjs'
import { getAppCloseCoordinator } from '@/lifecycle/appCloseCoordinator.mjs'

const tabs = ref([])
const activeTabId = ref('')
const itemViewRef = ref(null)
const viewerRootRef = ref(null)
// workbench v-show 布局塌缩检测（详见 setupLayoutScrollMemory 注释）
let _layoutObserver = null
let _collapsedByLayout = false

// 每个待执行的"定位到第 N 行"请求（tabId → { line }），消费即删。
// 行号不进 tab 对象/持久化白名单——重启不残留，只在打开/点击瞬间生效。
const pendingLineReveals = new Map()
const seenPayloadKeys = new Map()
const MAX_SEEN_PAYLOAD_KEYS = 200
// 每个文档标签页的滚动位置记忆
const tabScrollTops = new Map()

// 编辑状态：{ [tabId]: { text: string, isDirty: boolean } }
// 用普通 reactive 对象而非 Map，Vue 3 模板对对象属性的访问才能正确追踪依赖
const editStates = reactive({})

// 每个 tab 的编辑模式（仅 markdown）：preview-only | edit-only | split
const tabEditModes = reactive({})
// 外部变更静默重载时自增，迫使 viewer 重建（CM 编辑器只在挂载时吸收 props）
const tabReloadRevisions = reactive({})
let documentController = null
let workbenchAdapter = null
let unregisterDocCloseParticipant = null
let disposeDocumentChanged = null

// CloseCoordinator document dirty participant：应用真正 quit 前，逐个脏文档
// 走与关 tab 完全一致的确认/关闭路径（confirmDiscardEdits → requestClose →
// removeTabState）。任一文档被取消则整体 cancel，main 中止退出。
async function prepareDocumentsForAppQuit() {
  if (!documentController) return { status: 'ready' }
  const dirtyKeys = documentController.getSnapshot()
    .filter(doc => doc.dirty)
    .map(doc => doc.canonicalDocumentKey)
  for (const key of dirtyKeys) {
    const result = await closeWorkbenchDocument(key)
    if (result.status !== 'ready') return { status: 'cancel' }
  }
  return { status: 'ready' }
}

function registerDocumentCloseParticipant() {
  if (unregisterDocCloseParticipant) return
  try {
    unregisterDocCloseParticipant = getAppCloseCoordinator().registry.register(
      'document-dirty',
      prepareDocumentsForAppQuit
    )
  } catch (_) {
    // 无 preload 桥（浏览器调试）或重复注册时不阻塞文档功能。
    unregisterDocCloseParticipant = null
  }
}

function getDocumentController() {
  if (documentController) return documentController
  try {
    const adapter = createDocumentElectronAdapter()
    documentController = createDocumentController(adapter)
    registerDocumentCloseParticipant()
    registerDocumentChangeListener()
  } catch (_) {
    // Browser fallback keeps inline documents and the legacy non-file path usable.
    documentController = null
  }
  return documentController
}

// ── 外部变更（DOCUMENT_CHANGED）──
// main 侧 documentWatchManager 按 canonical key 去重推送；干净文档静默重载，
// 脏文档由 controller 置 conflict 并提示，保存走 compare-and-save 拦截。
function registerDocumentChangeListener() {
  if (disposeDocumentChanged) return
  try {
    disposeDocumentChanged = window.electronAPI?.onDocumentChanged?.(handleDocumentChanged) || null
  } catch (_) {
    disposeDocumentChanged = null
  }
}

function watchDocumentIdentity(identity) {
  if (!identity?.canonicalDocumentKey) return
  try { window.electronAPI?.watchDocument?.(identity)?.catch?.(() => {}) } catch (_) {}
}

function unwatchDocumentTab(tab) {
  const key = tab?.canonicalDocumentKey
  if (!key) return
  if (tabs.value.some(item => item.id !== tab.id && item.canonicalDocumentKey === key)) return
  try { window.electronAPI?.unwatchDocument?.(key)?.catch?.(() => {}) } catch (_) {}
}

async function handleDocumentChanged(payload) {
  const key = payload?.canonicalDocumentKey
  if (!key || !documentController) return
  const tab = tabs.value.find(item => item.canonicalDocumentKey === key)
  if (!tab) return
  const state = editStates[tab.id]
  if (!payload.identity) {
    // 文件已删除或不可读：仅脏文档提示（干净文档保留现有内容，可手动重开）
    if (state?.isDirty) ElMessage.warning(i18n.global.t('doc.externalChangeConflict'))
    return
  }
  const wasDirty = Boolean(state?.isDirty)
  try {
    const result = await documentController.refreshForExternalChange(payload.identity)
    if (!tabs.value.some(item => item.id === tab.id)) return
    const document = documentController.getDocument(key)
    if (!document) return
    if (result?.ok && !wasDirty) {
      if (state) {
        state.text = document.draftText
        state.isDirty = false
      }
      // 刷新前快照滚动位置：viewer 重建归零会触发 scroll 捕获覆盖 Map，
      // 闭包快照让恢复不受时序影响
      const savedPos = tabScrollTops.get(scrollMemoryKey(tab))
      tab.text = document.draftText
      tabReloadRevisions[tab.id] = (tabReloadRevisions[tab.id] || 0) + 1
      restoreDocTabScroll(tab.id, savedPos)
    } else if (document.status === 'conflict') {
      ElMessage.warning(i18n.global.t('doc.externalChangeConflict'))
    }
  } catch (_) {}
}

// 手动刷新当前标签页（任务 #24）：外部工具改完文件的确定性兜底入口。
// md/code/html 走 controller.refreshForExternalChange（与自动 watch 同一条
// 路径，干净文档静默重载并保持滚动位置）；pdf/图片等 legacy 类型重读
// 二进制 + reloadRevision 强制 viewer 重建。脏草稿先确认丢弃。
async function refreshActiveTab() {
  const tabId = activeTabId.value
  const tab = tabs.value.find(item => item.id === tabId)
  if (!tab?.filePath) return
  const state = editStates[tabId]
  if (state?.isDirty) {
    try {
      await ElMessageBox.confirm(
        i18n.global.t('doc.discardEditsConfirm'),
        i18n.global.t('doc.unsavedChanges'),
        { confirmButtonText: i18n.global.t('common.ok'), cancelButtonText: i18n.global.t('common.cancel'), type: 'warning' },
      )
    } catch (_) { return }
    // 草稿已确认丢弃：置干净走静默重载分支（保留 state 对象结构，
    // handleDocumentChanged 内部会回填新文本）
    state.isDirty = false
  }
  const controller = getDocumentController()
  if (tab.canonicalDocumentKey && controller) {
    try {
      const identity = await createDocumentElectronAdapter().describe(tab.filePath)
      if (!identity) {
        ElMessage.warning(i18n.global.t('doc.refreshFailed'))
        return
      }
      await handleDocumentChanged({ canonicalDocumentKey: tab.canonicalDocumentKey, identity })
      // 重置 watch 基线：把刚读到的 signature 记为已通知，避免紧随的
      // fs 事件把同一状态重复回报
      watchDocumentIdentity(identity)
      ElMessage.success(i18n.global.t('doc.refreshed'))
    } catch (_) {}
    return
  }
  // legacy 类型（pdf/图片等）
  const file = await window.electronAPI?.readFileByPath?.(tab.filePath)
  if (!file) {
    ElMessage.warning(i18n.global.t('doc.refreshFailed'))
    return
  }
  const savedPos = tabScrollTops.get(scrollMemoryKey(tab))
  upsertTab({ ...tab, isLoading: false, isLoadError: false, data: file.data, type: file.type, size: file.size })
  tabReloadRevisions[tabId] = (tabReloadRevisions[tabId] || 0) + 1
  restoreDocTabScroll(tabId, savedPos)
  ElMessage.success(i18n.global.t('doc.refreshed'))
}

function usesDocumentController(payload = {}) {
  if (!payload?.filePath) return false
  const viewerType = resolveDocumentViewerType({ filePath: payload.filePath })
  return viewerType === 'markdown' || viewerType === 'code' || viewerType === 'html' || viewerType === 'svg'
}

// 防止 activeTabId watcher 在取消切换时重入
let _watcherLock = false

async function closeTabs(tabIds) {
  for (const id of tabIds) {
    if (!tabs.value.some(tab => tab.id === id)) continue
    await removeTab(id)
    // A canceled dirty-document confirmation keeps the tab open. Stop so a
    // bulk close cannot unexpectedly continue with later tabs.
    if (tabs.value.some(tab => tab.id === id)) break
  }
}

// Ctrl+Tab / Ctrl+Shift+Tab 切换文档标签页（文档级事件监听）
// .doc-viewer div 没有 tabindex 无法获得焦点，键盘事件收不到
const _isDocActive = ref(false)
// 嵌入模式（surfaceState 提供）以宿主下发的 active 为准；legacy keep-alive
// 路由页沿用 onActivated/onDeactivated 维护的 _isDocActive
const docKeysActive = computed(() =>
  props.surfaceState ? Boolean(props.surfaceState.active) : _isDocActive.value,
)
function onDocGlobalKeydown(e) {
  if (!docKeysActive.value) return

    // Ctrl+S / Cmd+S 保存
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key === 's') {
    e.preventDefault()
    e.stopPropagation()
    saveCurrentTab()
    return
  }

  if (!e.ctrlKey || e.key !== 'Tab') return
  if (tabs.value.length < 2) return
  e.preventDefault()
  e.stopPropagation()
  const idx = tabs.value.findIndex(t => t.id === activeTabId.value)
  // 模块内 wrap 循环（边界18：回退到底跨界——跨模块由壳的 Ctrl+←/→ 显式承担）
  const next = e.shiftKey
    ? (idx > 0 ? idx - 1 : tabs.value.length - 1)
    : (idx < tabs.value.length - 1 ? idx + 1 : 0)
  if (tabs.value[next]) activeTabId.value = tabs.value[next].id
}

function reorderTabs(fromIndex, toIndex) {
  const arr = [...tabs.value]
  const [moved] = arr.splice(fromIndex, 1)
  arr.splice(toIndex, 0, moved)
  tabs.value = arr
  schedulePersist()
}

const currentTab = computed(() => tabs.value.find(tab => tab.id === activeTabId.value) || null)
function getCurrentDocumentTabScrollOwner(tab) {
  return getDocumentTabScrollOwner(tab, getCurrentEditMode(tab?.id))
}
const currentContextDir = computed(() => {
  const filePath = currentTab.value?.filePath || ''
  if (!filePath || typeof window === 'undefined' || !window.electronAPI?.pathDirname) return ''
  return window.electronAPI.pathDirname(filePath) || ''
})

function findTabByFilePath(filePath = '') {
  if (!filePath) return null
  return tabs.value.find(tab => tab.filePath && tab.filePath === filePath) || null
}

function upsertTab(nextTab) {
  const idx = tabs.value.findIndex(tab =>
    tab.id === nextTab.id ||
    (nextTab.filePath && tab.filePath === nextTab.filePath)
  )
  if (idx < 0) {
    tabs.value.push(nextTab)
    schedulePersist()
    return
  }
  tabs.value.splice(idx, 1, {
    ...tabs.value[idx],
    ...nextTab,
  })
  schedulePersist()
}

function getPayloadKey(payload = {}) {
  if (payload.__mdRequestId) return `request:${payload.__mdRequestId}`
  if (payload.filePath || payload.path) return `path:${payload.filePath || payload.path}`
  if (payload.id) return `id:${payload.id}`
  const dataSize = payload.data
    ? (payload.data.byteLength || payload.data.length || payload.data.data?.length || 0)
    : 0
  return `inline:${payload.name || ''}:${payload.size || dataSize}:${payload.type || ''}:${payload.content ? String(payload.content).length : ''}`
}

function rememberPayload(payload = {}) {
  const key = getPayloadKey(payload)
  const now = Date.now()
  const previous = seenPayloadKeys.get(key)
  seenPayloadKeys.set(key, now)
  if (seenPayloadKeys.size > MAX_SEEN_PAYLOAD_KEYS) {
    const oldest = [...seenPayloadKeys.entries()]
      .sort((a, b) => a[1] - b[1])
      .slice(0, seenPayloadKeys.size - MAX_SEEN_PAYLOAD_KEYS)
    for (const [oldKey] of oldest) seenPayloadKeys.delete(oldKey)
  }
  if (key.startsWith('request:')) return Boolean(previous)
  return Boolean(previous && now - previous < 1000)
}
async function ensurePayloadContent(payload = {}) {
  const controller = usesDocumentController(payload) ? getDocumentController() : null
  if (controller) {
    const adapter = createDocumentElectronAdapter()
    const identity = await adapter.describe(payload.filePath)
    if (!identity) throw new Error('document identity is unavailable')
    const opened = await controller.open(identity, { title: payload.name || '' })
    // A dirty draft is still the authoritative view if an external reload
    // reports a conflict. Do not fall back to the legacy file bridge.
    const document = controller.getDocument(identity.canonicalDocumentKey)
    if (!document) throw new Error(opened.reason || 'document open failed')
    watchDocumentIdentity(document.identity)
    return {
      ...payload,
      filePath: document.identity.filePath,
      content: document.draftText,
      size: document.identity.signature.size,
      canonicalDocumentKey: document.identity.canonicalDocumentKey,
      lexicalDocumentKey: document.identity.lexicalDocumentKey,
      documentItemId: document.itemId,
    }
  }
  if (!payload?.filePath || payload.content || payload.data) return payload
  const file = await window.electronAPI?.readFileByPath?.(payload.filePath)
  if (!file) {
    ElMessage.error(i18n.global.t('error.fileReadMsg', { path: payload.filePath || i18n.global.t('home.unnamedFile') }))
    return { ...payload, content: '', isLoading: false }
  }
  return {
    ...payload,
    name: payload.name || file.name,
    filePath: payload.filePath || file.path,
    data: file.data,
    type: file.type,
    size: file.size,
  }
}

async function saveRecentDoc(payload = {}) {
  if (!payload.filePath) return
  try {
    const docs = await window.electronAPI?.getSetting?.('recentDocs') || []
    const name = payload.name || payload.filePath.split(/[\\/]/).pop() || ''
    const entry = {
      name,
      filePath: payload.filePath,
      ext: name.split('.').pop() || '',
      openedAt: Date.now(),
    }
    const filtered = Array.isArray(docs) ? docs.filter(d => d.filePath !== entry.filePath) : []
    filtered.unshift(entry)
    await window.electronAPI?.setSetting?.('recentDocs', filtered.slice(0, 5))
    recentDocs.value = filtered.slice(0, 5) // 落地页列表同源刷新（边界7）
    try { localStorage.removeItem('mindcraft_agent_recent_docs') } catch (_) {}
  } catch (_) {}
}

// 落地页最近文档（边界7）：与 App 首页同一 setting 数据源；点击经
// applyPayloadSync/completePayloadAsync 标准管线打开（复用去重/lazy load）
const recentDocs = ref([])

async function loadRecentDocs() {
  try {
    const docs = await window.electronAPI?.getSetting?.('recentDocs')
    recentDocs.value = Array.isArray(docs) ? docs.filter(d => d && d.filePath).slice(0, 5) : []
  } catch (_) {
    recentDocs.value = []
  }
}

async function openRecentDoc(doc) {
  if (!doc?.filePath) return
  const payload = { name: doc.name, filePath: doc.filePath }
  const pending = applyPayloadSync(payload)
  if (pending) await completePayloadAsync(payload, pending)
}

// ── Tab 持久化：重启后恢复已打开的文件列表 ──
const DOC_TABS_STORE_KEY = 'openDocTabs'

async function persistDocTabs() {
  // 序列化契约（documentTabsPersistence.mjs）：只持久化有 filePath 的 tab
  // （聊天内联文档重启后无法恢复内容），字段白名单 + version 由契约模块保证
  try {
    await window.electronAPI?.setSetting?.(DOC_TABS_STORE_KEY, serializeDocTabs({
      tabs: tabs.value,
      activeTabId: activeTabId.value,
      scrollTops: Object.fromEntries(tabScrollTops),
    }))
  } catch (e) {
    console.error('[docPersist] persistDocTabs failed:', e)
  }
}

let _persistTimer = null
let _restoring = false
function schedulePersist() {
  if (_restoring) return   // 恢复期间跳过，避免写入刚读取的状态
  clearTimeout(_persistTimer)
  _persistTimer = setTimeout(persistDocTabs, 300)
}

async function restoreDocTabs() {
  try {
    // 版本化迁移：legacy v0 自动升迁，未来版本/坏结构拒绝恢复（不猜）
    const saved = migrateDocTabsPayload(await window.electronAPI?.getSetting?.(DOC_TABS_STORE_KEY))
    if (!saved?.tabs?.length) return

    // 恢复滚动位置（在创建 tab 之前填充 Map，后续 watch/restoreDocTabScroll 会用到）
    for (const [id, top] of Object.entries(saved.scrollTops)) {
      tabScrollTops.set(id, top)
    }

    // 添加 pending tabs（仅元信息，不加载内容）
    // 同时按 filePath 和 id 去重（内联文档没有 filePath）
    for (const info of saved.tabs) {
      const existing = findTabByFilePath(info.filePath)
        || tabs.value.find(t => t.id === info.id)
      if (existing) continue
      // 恢复出来的 tab 先不显示 loading，避免所有标签都转圈
      // 点击时再 lazy load
      tabs.value.push({
        ...createPendingDocumentTab({
          id: info.id,
          name: info.name,
          filePath: info.filePath,
          ext: info.ext,
        }),
        isLoading: false,
      })
    }

    // 若 drainPendingPayloads 已经设置了 active tab，尊重其选择不覆盖。
    // 注意：文件路径打开的 tab 此刻通常仍处于 loading 的 pending 态，
    // 不能以 !isLoading 作为前置条件，否则冷挂载时 restore 会覆盖刚打开的文件。
    const hadPriorActiveTab = activeTabId.value
      && tabs.value.some(t => t.id === activeTabId.value)

    if (hadPriorActiveTab) {
      // 仍然触发持久化以确保当前 tabs 被保存
      schedulePersist()
      return
    }

    // 激活上次的 active tab 并加载内容
    const targetId = (saved.activeTabId && tabs.value.find(t => t.id === saved.activeTabId))
      ? saved.activeTabId
      : tabs.value[0]?.id

    if (targetId) {
      const tab = tabs.value.find(t => t.id === targetId)
      if (tab) {
        _restoring = true
        try {
          // 只有有 filePath 的 tab 才能重新加载文件内容
          // 内联文档（聊天内容）无法恢复，标记为过期
          if (!tab.filePath) {
            upsertTab({ ...tab, isLoading: false })
            activeTabId.value = tab.id
          } else {
            activeTabId.value = tab.id
            const payload = { filePath: tab.filePath, name: tab.name, id: tab.id }
            const pending = applyPayloadSync(payload)
            if (pending) await completePayloadAsync(payload, pending)
          }
        } finally {
          _restoring = false
          // 恢复完成后延迟恢复滚动（等待 DOM 渲染 itemViewRef）
          if (activeTabId.value) {
            nextTick(() => restoreDocTabScroll(activeTabId.value))
          }
        }
      }
    }
    // 恢复完成后触发持久化（upsertTab 的 schedulePersist 在 _restoring 期间被拦住了）
    schedulePersist()
  } catch (e) {
    console.error('[docPersist] restoreDocTabs error:', e)
  }
}

// 保存旧标签页滚动位置，切换后恢复新标签页位置
// 同时处理懒加载：点击已恢复但未加载内容的 tab 时，懒加载文件内容
watch(activeTabId, async (newId, oldId) => {
  // 防止取消切换时 watcher 重入（activeTabId.value = oldId 会再次触发）
  if (_watcherLock) {
    _watcherLock = false
    return
  }
  // Switching tabs preserves drafts. Closing is the only destructive action.
  if (oldId && oldId !== newId) {
    // Capture the old preview position before async confirmation yields.
    saveCurrentTabScroll(oldId)
    persistDocTabs()
  }

  if (_restoring || !newId) return
  const tab = tabs.value.find(t => t.id === newId)
  if (!tab) return

  // 初始化或检查编辑状态
  if (!tab.isLoading && tab.text) {
    initEditState(tab)
  }

  // 恢复出来的空 tab（isLoading=false 但无内容）点击时 lazy load
  const needsLazyLoad = tab.filePath
    && !tab.isLoading
    && !tab.isLoadError
    && tab.text === ''
    && tab.binary === null
  if (tab.isLoading || needsLazyLoad) {
    // 内联文档（无 filePath）无法重新加载内容，直接清 loading
    if (!tab.filePath) {
      upsertTab({ ...tab, isLoading: false })
      return
    }
    const payload = { filePath: tab.filePath, name: tab.name, id: tab.id }
    completePayloadAsync(payload, tab)
      .then(() => { restoreDocTabScroll(newId) })
      .catch(err => console.error('[mdViewer] lazy load failed:', err))
  } else {
    // 已加载的标签页直接恢复滚动位置
    restoreDocTabScroll(newId)
  }
})

// 滚动记忆键：filePath（tab 稳定身份）。tab.id 含时间戳随机数，workbench
// 文档分页重开后 payload 不带 id、tab 重建 id 全新，按 id 键永远匹配不上
// （"重开置顶"实测反馈）。内联文档无 filePath 退回 id 键（会话内仍可用）。
function scrollMemoryKey(tab) {
  return tab?.filePath || tab?.id || ''
}

// 恢复标签页的滚动位置。savedOverride：调用方捕获的快照值（刷新/外部变更
// 重建 viewer 会先归零 scrollTop 并触发 scroll 捕获覆盖 Map，闭包快照不受影响）。
function restoreDocTabScroll(tabId, savedOverride) {
  if (!tabId) return
  // 有待执行的行定位时跳过滚动记忆恢复：避免"先拉回记忆位置再拉到目标行"双跳。
  // pending 条目存活期仅几百 ms（双 rAF 后消费），抑制无副作用。
  if (pendingLineReveals.has(tabId)) return
  const tab = tabs.value.find(item => item.id === tabId)
  const scrollOwner = getCurrentDocumentTabScrollOwner(tab)
  if (!scrollOwner) return
  const saved = savedOverride != null ? savedOverride : tabScrollTops.get(scrollMemoryKey(tab))
  if (saved == null) return
  nextTick(() => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const activeTab = tabs.value.find(item => item.id === tabId)
        if (activeTabId.value !== tabId || getCurrentDocumentTabScrollOwner(activeTab) !== scrollOwner) return
        if (scrollOwner === 'code-viewer') {
          itemViewRef.value?.setViewerScrollTop?.(saved)
          return
        }
        const el = itemViewRef.value?.getBodyElement?.()
        if (!el) return
        const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight)
        el.scrollTop = Math.min(saved, maxScroll)
      })
    })
  })
}

// 保存指定标签页的当前滚动位置到 Map（不持久化，由调用方决定何时 persist）
function saveCurrentTabScroll(tabId) {
  if (!tabId) return
  const tab = tabs.value.find(item => item.id === tabId)
  const key = scrollMemoryKey(tab)
  if (!key) return
  const scrollOwner = getCurrentDocumentTabScrollOwner(tab)
  if (!scrollOwner) return
  if (scrollOwner === 'code-viewer') {
    const top = itemViewRef.value?.getViewerScrollTop?.()
    if (Number.isFinite(top) && top >= 0) tabScrollTops.set(key, top)
    return
  }
  const body = itemViewRef.value?.getBodyElement?.()
  if (!body) return
  const top = body.scrollTop
  // keep-alive 切出后 DOM 已销毁（scrollHeight=0），不要覆盖已有的正确值
  if (body.scrollHeight === 0 && body.clientHeight === 0 && tabScrollTops.has(key)) {
    return
  }
  tabScrollTops.set(key, top)
}

// ── 布局塌缩滚动记忆（workbench v-show 场景）──
// WorkbenchItemHost 用 v-show 隐藏文档分页：组件不销毁、onDeactivated/
// onBeforeUnmount 均不触发，display:none 折叠布局后浏览器把 .doc-body 的
// scrollTop 钳为 0 且恢复显示不还原（"分页重开置顶"实测反馈）。两件事配合：
// 1) 根节点捕获阶段监听 scroll：滚动位置连续写入 tabScrollTops——塌缩后
//    再读 scrollTop 恒为 0，事后保存必然错过真实值，只能边滚边记；
//    （scroll 不冒泡但捕获可拦截，一个监听器覆盖 body/CM/只读容器全部滚动源）
// 2) ResizeObserver 观察根元素：contentRect 全 0 = 被布局隐藏，恢复尺寸时
//    用 Map 里的最新值还原滚动，并补一次持久化（防隐藏期间直接退出丢记忆）。
function onRootScrollCapture() {
  if (!activeTabId.value) return
  saveCurrentTabScroll(activeTabId.value)
}

function setupLayoutScrollMemory() {
  const root = viewerRootRef.value
  if (!root) return
  root.addEventListener('scroll', onRootScrollCapture, { capture: true, passive: true })
  if (typeof ResizeObserver === 'undefined') return
  _layoutObserver = new ResizeObserver(entries => {
    for (const entry of entries) {
      const collapsed = entry.contentRect.width === 0 && entry.contentRect.height === 0
      if (collapsed && !_collapsedByLayout) {
        _collapsedByLayout = true
        // tabScrollTops 已由滚动监听连续更新，塌缩瞬间只需补持久化
        persistDocTabs()
      } else if (!collapsed && _collapsedByLayout) {
        _collapsedByLayout = false
        if (activeTabId.value) restoreDocTabScroll(activeTabId.value)
      }
    }
  })
  _layoutObserver.observe(root)
}

function teardownLayoutScrollMemory() {
  _layoutObserver?.disconnect?.()
  _layoutObserver = null
  viewerRootRef.value?.removeEventListener('scroll', onRootScrollCapture, { capture: true })
}

// 鍚屾搴旂敤 payload锛氱珛鍗冲垱寤?tab銆佹洿鏂?UI銆傝繑鍥為渶瑕佸紓姝ヨ鍙栫殑 pendingTab锛堟垨 null锛?
// ── 行号定位（app.js:42 → 打开后滚动+高亮到第 42 行）──
// payload.line 经 mdRouting 白名单透传；tabId 键控一次性请求。
function noteLineReveal(tabId, line) {
  if (!tabId || !line) return
  pendingLineReveals.set(tabId, { line })
}

// 双 rAF 后执行（与 restoreDocTabScroll 相同时序约定，viewer DOM 已挂载；
// restore 已被 pending 条目抑制，reveal 是唯一滚动来源）。
function flushLineReveal(tabId) {
  if (!pendingLineReveals.has(tabId)) return
  nextTick(() => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const pending = pendingLineReveals.get(tabId)
        if (!pending) return
        pendingLineReveals.delete(tabId) // 消费即删（用户已切走/成败都不重试）
        if (activeTabId.value !== tabId) return
        itemViewRef.value?.revealLine?.(pending.line)
      })
    })
  })
}

function applyPayloadSync(payload = {}) {
  const existing = findTabByFilePath(payload.filePath)
  // Text documents are always loaded through the canonical main-process
  // controller, including file-picker payloads that already carry bytes.
  const requiresRead = Boolean(payload?.filePath && (usesDocumentController(payload) || (!payload.content && !payload.data)))

  if (!requiresRead) {
    const readyTab = createDocumentTab({
      ...payload,
      id: existing?.id || payload.id,
    })
    upsertTab(readyTab)
    activeTabId.value = readyTab.id
    noteLineReveal(readyTab.id, payload.line)
    flushLineReveal(readyTab.id)
    saveRecentDoc(payload)
    return null
  }

  // 宸叉湁闈炲姞杞戒腑鐨?tab锛氱洿鎺ュ垏鎹€備絾澶辫触 tab 闇€閲嶈瘯璇诲彇
  if (existing && !existing.isLoading && !existing.isLoadError) {
    activeTabId.value = existing.id
    // 核心场景：同文件 tab 已存在再点不同行——tab 只激活不重载，定位经 reveal 生效
    noteLineReveal(existing.id, payload.line)
    flushLineReveal(existing.id)
    return null
  }

  const pendingTab = existing?.isLoading
    ? existing
    : createPendingDocumentTab({
      ...payload,
      id: existing?.id || payload.id,
    })

  upsertTab(pendingTab)
  activeTabId.value = pendingTab.id
  // 内容未加载：先记录，completePayloadAsync 成功后 flush
  noteLineReveal(pendingTab.id, payload.line)
  return pendingTab
}

// 寮傛瀹屾垚 payload锛氳鍙栨枃浠跺唴瀹广€乫inalize tab
async function completePayloadAsync(payload = {}, pendingTab) {
  try {
    const ready = await ensurePayloadContent(payload)
    const completedTab = { ...finalizeDocumentTab(pendingTab, ready), isLoadError: false }
    upsertTab(completedTab)
    // 浠呭綋鐢ㄦ埛鏈垏鎹㈠埌鍏朵粬 tab 鏃舵墠鑷姩鍒囨崲锛堥槻姝㈣鐩栧悗缁搷浣滐級
    if (activeTabId.value === pendingTab.id) {
      activeTabId.value = completedTab.id
    }
    // 文件加载完成，初始化编辑状态
    initEditState(completedTab)
    saveRecentDoc(ready)
    // 内容就绪后执行待定的行定位（payload 携带 line 时才有记录）
    flushLineReveal(completedTab.id)
    // 滚动记忆兜底恢复：drain 优先路径（restoreDocTabs 因 hadPriorActiveTab
    // 提前 return）下 watcher 的 .then 可能与本次加载竞争，无论哪条路径先
    // 完成，都尝试恢复一次（restoreDocTabScroll 自带 saved==null /
    // pendingReveals 守卫，幂等无害）。
    restoreDocTabScroll(completedTab.id)
  } catch (error) {
    // 读取失败：清掉 pending 条目，避免滞留阻塞该 tab 今后的滚动恢复
    pendingLineReveals.delete(pendingTab?.id)
    const errorTab = {
      ...pendingTab,
      isLoading: false,
      isLoadError: true,
      content: i18n.global.t('error.fileReadMsg', { path: payload.filePath || i18n.global.t('home.unnamedFile') }),
    }
    upsertTab(errorTab)
    ElMessage.error(error?.message || i18n.global.t('error.fileRead'))
  }
}

async function openFile() {
  const files = await window.electronAPI.selectAndReadFile({
    type: 'file',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Documents', extensions: ['*'] }],
  })
  if (!files?.length) return
  for (const file of files) {
    const payload = {
      name: file.name,
      filePath: file.path,
      data: file.data,
      type: file.type,
      size: file.size,
    }
    // selectAndReadFile 閫氬父杩斿洖 data锛屼絾闃插尽鎬у鐞嗙己澶?data 鐨勬儏鍐?
    const pendingTab = applyPayloadSync(payload)
    if (pendingTab) await completePayloadAsync(payload, pendingTab)
  }
}

async function onDrop(event) {
  event.preventDefault()
  event.stopPropagation()
  const files = [...(event.dataTransfer?.files || [])]
  for (const file of files) {
    // 优先用 Electron webUtils 获取真实路径（支持 dev 模式）
    const filePath = window.electronAPI?.getPathForFile?.(file)
    if (filePath) {
      const payload = { name: file.name, filePath }
      const pendingTab = applyPayloadSync(payload)
      if (pendingTab) await completePayloadAsync(payload, pendingTab)
      continue
    }
    // 无路径文件（浏览器网页拖拽等）作为一次性内联文档打开，不持久化
    const ext = (file.name.split('.').pop() || '').toLowerCase()
    if (ext === 'pdf' || isImageDocumentExtension(ext)) {
      const arrayBuffer = await file.arrayBuffer()
      applyPayloadSync({ name: file.name, data: new Uint8Array(arrayBuffer), type: file.type, size: file.size })
    } else {
      const text = await file.text()
      applyPayloadSync({ name: file.name, content: text })
    }
  }
}

async function removeTab(id) {
  // 脏保护
  const ok = await confirmDiscardEdits(id)
  if (!ok) return

  const tab = tabs.value.find(item => item.id === id)
  if (tab?.canonicalDocumentKey && documentController) {
    const closed = await documentController.requestClose(tab.canonicalDocumentKey)
    if (closed.status !== 'ready') return
  }

  removeTabState(id)
}

function removeTabState(id) {
  const idx = tabs.value.findIndex(tab => tab.id === id)
  if (idx < 0) return
  unwatchDocumentTab(tabs.value[idx])
  const removedKey = scrollMemoryKey(tabs.value[idx])
  tabs.value.splice(idx, 1)
  // 清理被删除标签页的滚动位置和编辑状态
  if (removedKey) tabScrollTops.delete(removedKey)
  pendingLineReveals.delete(id)
  delete editStates[id]
  delete tabEditModes[id]
  delete tabReloadRevisions[id]
  if (activeTabId.value === id) {
    activeTabId.value = tabs.value[Math.max(0, idx - 1)]?.id || ''
  }
  schedulePersist()
}

async function closeWorkbenchDocument(itemId) {
  const tab = tabs.value.find(item => item.documentItemId === itemId || item.canonicalDocumentKey === itemId)
  if (!tab) return { status: 'ready' }
  const ok = await confirmDiscardEdits(tab.id)
  if (!ok) return { status: 'cancel' }
  const result = await documentController?.requestClose(tab.canonicalDocumentKey)
  if (result?.status !== 'ready') return result || { status: 'cancel' }
  removeTabState(tab.id)
  return { status: 'ready' }
}

// 打开当前文档所在文件夹（边界14）：shell.showItemInFolder 直接选中文件本身，
// 比 openFolder(dirname) 多一步定位；无 filePath 的内联文档不响应
function revealCurrentTabInFolder() {
  const tab = currentTab.value
  if (!tab?.filePath) return
  void window.electronAPI?.showItemInFolder?.(tab.filePath)
}

async function confirmOpenExternal(tab) {
  if (!tab?.filePath) return
  try {
    await ElMessageBox.confirm(
      `${i18n.global.t('doc.openExternalConfirm')}\n\n${tab.filePath}`,
      i18n.global.t('doc.openExternal'),
      {
        confirmButtonText: i18n.global.t('common.ok'),
        cancelButtonText: i18n.global.t('common.cancel'),
        type: 'warning',
      }
    )
    const result = await window.electronAPI?.openFileWithDefault?.(tab.filePath)
    if (result) {
      ElMessage.warning(result)
    }
  } catch (_) {}
}

// ── 编辑状态管理 ──
function initEditState(tab) {
  if (!isEditableFile(tab)) return
  const ownerDocument = tab.canonicalDocumentKey ? documentController?.getDocument(tab.canonicalDocumentKey) : null
  const text = ownerDocument?.draftText ?? tab.text ?? ''
  const isDirty = ownerDocument ? ownerDocument.draftText !== ownerDocument.baseText : false
  if (!editStates[tab.id]) {
    editStates[tab.id] = { text, isDirty }
  } else if (ownerDocument) {
    // editStates is a Vue-facing projection; the controller owns the draft.
    editStates[tab.id].text = text
    editStates[tab.id].isDirty = isDirty
  }
  if (!tabEditModes[tab.id]) {
    tabEditModes[tab.id] = defaultEditMode(tab.viewerType)
  }
  if (tab.canonicalDocumentKey && !ownerDocument) documentController?.updateDraft(tab.canonicalDocumentKey, editStates[tab.id].text)
}

function onEditorChange(tabId, newText) {
  const state = editStates[tabId]
  if (!state) return
  state.text = newText
  const tab = tabs.value.find(t => t.id === tabId)
  if (tab?.canonicalDocumentKey && documentController?.updateDraft(tab.canonicalDocumentKey, newText)) {
    const document = documentController.getDocument(tab.canonicalDocumentKey)
    state.isDirty = Boolean(document && document.draftText !== document.baseText)
    return
  }
  state.isDirty = newText !== (tab?.text || '')
}

function markClean(tabId, savedText) {
  const state = editStates[tabId]
  if (!state) return
  state.text = savedText
  state.isDirty = false
  const tab = tabs.value.find(t => t.id === tabId)
  if (tab) tab.text = savedText
}

// viewer 自报 dirty 回落（如编辑器内部重置）：只处理变干净的方向
function onViewerDirtyUpdate(dirty) {
  if (!dirty) markClean(activeTabId.value, currentTab.value?.text || '')
}

function setEditMode(tabId, mode) {
  if (!tabId || !mode) return
  if (getCurrentEditMode(tabId) === mode) return
  if (activeTabId.value === tabId) saveCurrentTabScroll(tabId)
  tabEditModes[tabId] = mode
  if (mode === EDIT_MODE.PREVIEW_ONLY && activeTabId.value === tabId) {
    restoreDocTabScroll(tabId)
  }
}

function getCurrentEditMode(tabId) {
  if (tabEditModes[tabId]) return tabEditModes[tabId]
  const tab = tabs.value.find(t => t.id === tabId)
  return defaultEditMode(tab?.viewerType)
}

// ── 保存 ──
async function saveCurrentTab() {
  if (!activeTabId.value) return
  const tab = tabs.value.find(t => t.id === activeTabId.value)
  if (!tab?.filePath) {
    ElMessage.warning(i18n.global.t('doc.cannotSaveNoPath'))
    return
  }
  const state = editStates[activeTabId.value]
  if (!state?.isDirty) return

  try {
    // 文档域是 file-backed 文档保存的唯一入口（typed compare-and-save）。
    // 无 canonical 身份的 tab 不允许绕过 documentController 直接写文件。
    if (!tab.canonicalDocumentKey || !documentController) {
      throw new Error('document domain unavailable')
    }
    const result = await documentController.save(tab.canonicalDocumentKey)
    if (!result.ok) {
      if (result.reason === 'conflict') ElMessage.warning(i18n.global.t('doc.saveFailed'))
      else throw new Error(result.reason || 'save failed')
      return
    }
    const document = documentController.getDocument(tab.canonicalDocumentKey)
    markClean(activeTabId.value, document?.baseText || state.text)
    ElMessage.success(i18n.global.t('doc.saved'))
  } catch (err) {
    ElMessage.error(`${i18n.global.t('doc.saveFailed')}: ${err?.message || err}`)
  }
}

// ── 脏保护 ──
async function confirmDiscardEdits(tabId) {
  const state = editStates[tabId]
  if (!state?.isDirty) return true
  try {
    await ElMessageBox.confirm(
      i18n.global.t('doc.discardEditsConfirm'),
      i18n.global.t('doc.unsavedChanges'),
      { confirmButtonText: i18n.global.t('common.ok'), cancelButtonText: i18n.global.t('common.cancel'), type: 'warning' }
    )
    const tab = tabs.value.find(t => t.id === tabId)
    if (tab?.canonicalDocumentKey && documentController) {
      const discarded = documentController.discardDraft(tab.canonicalDocumentKey)
      if (!discarded) return false
      state.text = documentController.getDocument(tab.canonicalDocumentKey)?.draftText || ''
      state.isDirty = false
      return true
    }
    // Inline legacy documents have no document-domain owner.
    state.text = tab?.text || ''
    state.isDirty = false
    return true
  } catch (_) {
    return false
  }
}

// 涓茶鍖?payload 寮傛澶勭悊锛岄槻姝㈠苟鍙戞枃浠惰鍙栫珵鎬?
// 鍚屾閮ㄥ垎锛圲I 鏇存柊锛夌珛鍗虫墽琛岋紝浣?activeTabId 鍦?router.push 涔嬪墠鐢熸晥
// 鎵€鏈?payload锛堝惈鏃犺璺緞锛夊潎鍏ラ槦浠ヤ繚搴忥紝completePayloadAsync 鍐?activeTabId 瀹堝崼闃茶鐩?
let payloadQueue = Promise.resolve()
function enqueuePayload(payload) {
  const p = payload || {}
  if (rememberPayload(p)) return
  const pendingTab = applyPayloadSync(p)
  payloadQueue = payloadQueue
    .then(() => { if (pendingTab) return completePayloadAsync(p, pendingTab) })
    .catch(err => { console.error('[mdViewer] enqueuePayload failed:', err) })
}

async function drainPendingPayloads() {
  try {
    const payloads = await window.electronAPI?.getPendingMdContent?.()
    if (Array.isArray(payloads)) {
      for (const payload of payloads) {
        enqueuePayload(payload || {})
      }
    }
  } catch (_) {}
}

onMounted(async () => {
  window.electronAPI?.onMdContent?.(enqueuePayload)
  // Ctrl+Tab 全局快捷键（文档级监听，不依赖 div 获得焦点）
  document.addEventListener('keydown', onDocGlobalKeydown)
  await drainPendingPayloads()
  // 恢复上次打开的文档 tabs（在 drainPendingPayloads 之后，避免重复）
  await restoreDocTabs()
  // 落地页最近文档（无 tab 时展示；不 await 阻塞恢复路径）
  void loadRecentDocs()
  // v-show 布局塌缩检测 + 滚动连续记忆（workbench 文档分页重开场景）
  setupLayoutScrollMemory()
})

onBeforeUnmount(() => {
  document.removeEventListener('keydown', onDocGlobalKeydown)
  teardownLayoutScrollMemory()
  saveCurrentTabScroll(activeTabId.value)
  persistDocTabs()
  clearTimeout(_persistTimer)
})

// 路由离开时保存当前标签页滚动位置
onDeactivated(() => {
  _isDocActive.value = false
  saveCurrentTabScroll(activeTabId.value)
  persistDocTabs()
})

onActivated(() => {
  _isDocActive.value = true
  void drainPendingPayloads()
  // keep-alive 切回时恢复滚动位置
  if (activeTabId.value) restoreDocTabScroll(activeTabId.value)
})

function createWorkbenchAdapter() {
  if (workbenchAdapter) return workbenchAdapter
  const controller = getDocumentController()
  if (!controller) return null
  workbenchAdapter = createDocumentWorkbenchAdapter({
    controller,
    decideDirty: async () => {
      try {
        await ElMessageBox.confirm(
          i18n.global.t('doc.discardEditsConfirm'),
          i18n.global.t('doc.unsavedChanges'),
          { confirmButtonText: i18n.global.t('common.ok'), cancelButtonText: i18n.global.t('common.cancel'), type: 'warning' },
        )
        return 'discard'
      } catch (_) {
        return 'cancel'
      }
    },
    onClosed: itemId => {
      const tab = tabs.value.find(item => item.documentItemId === itemId || item.canonicalDocumentKey === itemId)
      if (tab) removeTabState(tab.id)
    },
  })
  return workbenchAdapter
}

defineExpose({ createWorkbenchAdapter })
</script>

<style scoped>
/* 文档域 chrome 变量级联（唯一事实源在 docTheme.css；scoped 导入后仅 .doc-viewer 命中） */
@import '@/documents/docTheme.css';

.doc-viewer {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--cc-bg, radial-gradient(circle at top left, #f8fbff 0%, #ffffff 42%));
}

.doc-empty {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
}

.doc-empty :deep(.el-empty__description p) {
  color: var(--doc-muted);
}

/* 落地页（边界7）：空图标 + 最近文档列表，垂直居中、可滚动 */
.doc-landing {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  overflow-y: auto;
  padding: 24px;
}

.doc-landing .doc-empty {
  flex: none;
}

.doc-recent {
  width: min(460px, 92%);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.doc-recent-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--doc-muted);
  padding: 0 10px 6px;
}

.doc-recent-item {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  width: 100%;
  padding: 8px 10px;
  border: none;
  border-radius: 8px;
  background: transparent;
  cursor: pointer;
  text-align: left;
  font: inherit;
  transition: background 0.12s;
}

.doc-recent-item:hover {
  background: var(--cc-bg-hover, rgba(0, 0, 0, 0.05));
}

.doc-recent-name {
  font-size: 13px;
  font-weight: 500;
  color: var(--doc-text);
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.doc-recent-path {
  font-size: 11px;
  color: var(--doc-muted);
  font-family: 'Cascadia Code', Consolas, monospace;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
