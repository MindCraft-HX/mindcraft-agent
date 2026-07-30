/**
 * documentWorkbenchRuntime — Workbench 文档域运行时单例（设计 3.1 / 4.3）。
 *
 * Workbench 模式下文档域的唯一 owner，接管 legacy mdViewer compat shell 的
 * 域职责（flag 关闭时 mdViewer 路径原样保留，二者按构建期 flag 互斥）：
 * - document controller（正文/草稿/冲突唯一事实源）+ typed registry adapter
 *   （按类型 'document' 绑定，dirty guard 走 documentWorkbenchAdapter）。
 * - per-item 视图投影：tab descriptor / editState / 编辑模式 / reloadRevision，
 *   DocumentItemSurface/DocumentHomeSurface 只读投影，事件经本运行时回落。
 * - 外部变更（DOCUMENT_CHANGED）监听、app 退出 dirty participant、
 *   文件打开入口（picker / drop / md-content payload）。
 *
 * 本模块不 import 任何 .vue——视图细节留在 surface 组件；store/registry 由
 * composition root（WorkbenchShell）显式注入，node 友好部分全部在
 * documentWorkbenchRuntimeModel.mjs。
 */
import { reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { i18n } from '@/i18n'
import { createDocumentController } from './documentController.mjs'
import { createDocumentElectronAdapter } from './documentElectronAdapter.mjs'
import { createDocumentWorkbenchAdapter } from './documentWorkbenchAdapter.mjs'
import { createDocumentItemId } from './documentIdentity.mjs'
import {
  MIGRATION_STATE_SETTING_KEY,
  migrationMarkerPayload,
  migrationStatePayload,
  needsMigrationBarrierBackfill,
  selectOpenDocTabsForMigration,
} from './documentTabsMigration.mjs'
import {
  canonicalKeyFromItemId,
  editModeProjection,
  editStateForDocument,
  loadingTabDescriptor,
  tabDescriptorForDocument,
} from './documentWorkbenchRuntimeModel.mjs'
import { defaultEditMode } from '@/components/mdViewer/editState.mjs'
import { ITEM_TYPE, parseDocumentItemId } from '@/workbench/workbenchRegistry.mjs'
import { openItemBlockReason } from '@/workbench/layoutModel.mjs'
import { notifyWorkbenchLimit } from '@/workbench/workbenchNotices.mjs'
import { getAppCloseCoordinator } from '@/lifecycle/appCloseCoordinator.mjs'

let singleton = null

function t(key, params) {
  return i18n.global.t(key, params)
}

export function getDocumentWorkbenchRuntime({ store, registry } = {}) {
  if (singleton) return singleton
  if (!store || !registry) throw new Error('document workbench runtime requires store and registry')

  // ── controller 与 adapter ──
  const electronAdapter = createDocumentElectronAdapter() // 无桥时抛错——shell 只在 Electron 下初始化
  const controller = createDocumentController(electronAdapter)

  // per-item UI 投影：{ [itemId]: { tab, editState, editMode, editModeRaw, reloadRevision } }
  // tab.text 只在 open/编辑/外部重载三个时刻写入；controller 订阅不同步正文，
  // 避免每次击键都 clone 整篇文档。
  const projections = reactive({})
  const lastActiveDocumentItemId = ref('')

  function ensureProjection(itemId) {
    if (!projections[itemId]) {
      projections[itemId] = {
        tab: loadingTabDescriptor(itemId),
        editState: undefined,
        editMode: '',
        editModeRaw: '',
        reloadRevision: 0,
      }
    }
    return projections[itemId]
  }

  function refreshProjectionFromController(itemId) {
    const canonicalKey = canonicalKeyFromItemId(itemId)
    const document = canonicalKey ? controller.getDocument(canonicalKey) : null
    if (!document) return null
    const projection = ensureProjection(itemId)
    projection.tab = tabDescriptorForDocument(document)
    projection.editState = editStateForDocument(document)
    if (!projection.editModeRaw) {
      projection.editModeRaw = defaultEditMode(projection.tab.viewerType)
      projection.editMode = projection.editModeRaw
    }
    return projection
  }

  function dropProjection(itemId) {
    delete projections[itemId]
    if (lastActiveDocumentItemId.value === itemId) lastActiveDocumentItemId.value = ''
  }

  function unwatchDocument(canonicalKey) {
    if (!canonicalKey) return
    const stillOpen = controller.getSnapshot().some(entry => entry.canonicalDocumentKey === canonicalKey)
    if (stillOpen) return
    try { window.electronAPI?.unwatchDocument?.(canonicalKey)?.catch?.(() => {}) } catch (_) {}
  }

  function watchDocumentIdentity(identity) {
    if (!identity?.canonicalDocumentKey) return
    try { window.electronAPI?.watchDocument?.(identity)?.catch?.(() => {}) } catch (_) {}
  }

  // controller 订阅：只同步状态字段（title/loading/error/dirty），正文不经过这里
  controller.subscribe(snapshot => {
    for (const entry of snapshot) {
      const projection = projections[entry.itemId]
      if (!projection?.tab) continue
      projection.tab = {
        ...projection.tab,
        name: entry.title || projection.tab.name,
        isLoading: entry.status === 'loading',
        isLoadError: entry.status === 'error',
      }
      if (projection.editState) projection.editState.isDirty = entry.dirty
    }
  })

  // ── 打开入口 ──
  /**
   * 文件型 payload → document item：describe → controller.open → store.open。
   * 内联（无 filePath）与非文本文档（pdf/二进制）在 Workbench V1 不支持，
   * 由 P3-6 导航边界定义——这里显式拒绝而不是静默丢失。
   */
  async function openFilePayload(payload = {}, { target = 'active' } = {}) {
    const filePath = String(payload.filePath || payload.path || '')
    if (!filePath) {
      console.warn('[docRuntime] inline document payloads are not supported in workbench mode yet')
      return { ok: false, reason: 'inline-unsupported' }
    }
    const identity = await electronAdapter.describe(filePath)
    if (!identity) {
      ElMessage.error(t('error.fileReadMsg', { path: filePath }))
      return { ok: false, reason: 'identity-unavailable' }
    }
    // booting 期间 dispatch 静默丢弃（workbenchStore）：先等就绪，意图不得假成功
    if (typeof store.boot === 'function') await store.boot()
    // 上限预检（设计 290/905：超限明确提示，不静默拒绝；已打开文档的再激活不阻断）
    const resourceId = identity.canonicalDocumentKey
    const itemId = createDocumentItemId(resourceId)
    // filePath 必须进 descriptor：canonical key 是 case-fold 标识符（带 file:
    // 前缀），布局恢复后无法从它反推真实路径（大小写敏感文件系统上必然失败）
    const descriptor = { type: ITEM_TYPE.DOCUMENT, resourceId, filePath: identity.filePath }
    const blockReason = openItemBlockReason(store.getSnapshot().layout, itemId, descriptor)
    if (blockReason) {
      notifyWorkbenchLimit(blockReason)
      return { ok: false, reason: blockReason }
    }
    const opened = await controller.open(identity, { title: payload.name || '' })
    const document = controller.getDocument(identity.canonicalDocumentKey)
    if (!document) {
      ElMessage.error(t('error.fileReadMsg', { path: filePath }))
      return { ok: false, reason: opened?.reason || 'open-failed' }
    }
    // 落位校验：预检与 store.open 之间隔着 await（并发 open 可能先占满上限），
    // 未落位必须回收刚打开的文档（不留无布局引用的孤儿）并明确提示。
    store.open(itemId, descriptor, { target })
    if (!store.getSnapshot().layout.items[itemId]) {
      const reason = openItemBlockReason(store.getSnapshot().layout, itemId, descriptor) || 'items-limit'
      await controller.requestClose(resourceId, { decideDirty: () => 'discard' })
      notifyWorkbenchLimit(reason)
      return { ok: false, reason }
    }
    watchDocumentIdentity(document.identity)
    ensureProjection(itemId)
    refreshProjectionFromController(itemId)
    void saveRecentDoc({ filePath: document.identity.filePath, name: document.title })
    return { ok: true, itemId }
  }

  async function saveRecentDoc(payload = {}) {
    if (!payload.filePath) return
    try {
      const docs = await window.electronAPI?.getSetting?.('recentDocs') || []
      const name = payload.name || payload.filePath.split(/[\\/]/).pop() || ''
      const entry = { name, filePath: payload.filePath, ext: name.split('.').pop() || '', openedAt: Date.now() }
      const filtered = Array.isArray(docs) ? docs.filter(d => d.filePath !== entry.filePath) : []
      filtered.unshift(entry)
      await window.electronAPI?.setSetting?.('recentDocs', filtered.slice(0, 5))
      try { localStorage.removeItem('mindcraft_agent_recent_docs') } catch (_) {}
    } catch (_) {}
  }

  async function openFilesViaPicker() {
    const files = await window.electronAPI?.selectAndReadFile?.({
      type: 'file',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Documents', extensions: ['*'] }],
    })
    if (!files?.length) return
    for (const file of files) {
      await openFilePayload({ name: file.name, filePath: file.path })
    }
  }

  /** 布局恢复/懒挂载：surface 出现时确保 controller 已打开该 item。 */
  async function ensureItemOpen(itemId) {
    if (!parseDocumentItemId(itemId)) return { ok: false, reason: 'not-a-document-item' }
    const canonicalKey = canonicalKeyFromItemId(itemId)
    ensureProjection(itemId)
    const existing = canonicalKey ? controller.getDocument(canonicalKey) : null
    // error 状态不早退：允许重试（文件可能只是暂时不可读）。
    if (existing && existing.status !== 'error') {
      refreshProjectionFromController(itemId)
      return { ok: true, itemId }
    }
    const projection = projections[itemId]
    // 重试/首次加载：先翻回 loading 态，错误卡在 describe/open 期间不残留
    if (projection?.tab) {
      projection.tab = { ...projection.tab, isLoading: true, isLoadError: false }
    }
    try {
      // describe 必须拿到真实文件路径：canonical key 是 case-fold 标识符
      // （带 file: 前缀），直接当路径传给主进程必然 not-found（曾导致布局
      // 恢复/迁移的文档全部显示为空 "0 lines 0 B"）。真实路径存于布局
      // item.filePath（normalizeItem 白名单字段）；旧布局没有该字段时剥
      // scheme 前缀回落——大小写敏感文件系统上仍可能失败，此时错误卡可见。
      const describePath = store.getSnapshot().layout.items[itemId]?.filePath
        || String(canonicalKey || '').replace(/^file:/, '')
      if (!describePath) throw new Error('file-path-unavailable')
      const identity = await electronAdapter.describe(describePath)
      if (!identity) throw new Error('identity-unavailable')
      const opened = await controller.open(identity)
      const document = controller.getDocument(identity.canonicalDocumentKey)
      // controller.open 失败（status 'error'）时已 upsert 空条目——不能拿
      // document 的存在性当成功判据，必须看 opened.ok（dirty-reload-conflict
      // 有正文，不算失败）。
      if (!opened?.ok && !document?.baseText) throw new Error(opened?.reason || 'open-failed')
      watchDocumentIdentity(document.identity)
      refreshProjectionFromController(itemId)
      return { ok: true, itemId }
    } catch (error) {
      if (projection?.tab) {
        projection.tab = { ...projection.tab, isLoading: false, isLoadError: true }
      }
      return { ok: false, reason: String(error?.message || error) }
    }
  }

  // ── 编辑事件（surface 上抛）──
  function updateDraft(itemId, text) {
    const canonicalKey = canonicalKeyFromItemId(itemId)
    if (!canonicalKey || typeof text !== 'string') return
    if (controller.updateDraft(canonicalKey, text)) {
      const projection = projections[itemId]
      if (projection?.editState) projection.editState.text = text
      if (projection?.tab) projection.tab = { ...projection.tab, text }
    }
  }

  // viewer 自报 dirty 回落（编辑器内部重置）：只处理变干净方向，等价 legacy markClean
  function onViewerDirty(itemId, dirty) {
    if (dirty) return
    const canonicalKey = canonicalKeyFromItemId(itemId)
    if (!canonicalKey) return
    if (controller.discardDraft(canonicalKey)) refreshProjectionFromController(itemId)
  }

  function setEditMode(itemId, mode) {
    const projection = projections[itemId]
    if (!projection || !mode) return
    const { editMode, editModeRaw } = editModeProjection(projection.tab, mode)
    projection.editMode = editMode
    projection.editModeRaw = editModeRaw || mode
  }

  async function saveItem(itemId) {
    const projection = projections[itemId]
    const canonicalKey = canonicalKeyFromItemId(itemId)
    if (!projection?.tab || !canonicalKey) return
    if (!projection.editState?.isDirty) return
    try {
      const result = await controller.save(canonicalKey)
      if (!result.ok && !result.unchanged) {
        if (result.reason === 'conflict') ElMessage.warning(t('doc.saveFailed'))
        else throw new Error(result.reason || 'save failed')
        return
      }
      refreshProjectionFromController(itemId)
      ElMessage.success(t('doc.saved'))
    } catch (error) {
      ElMessage.error(`${t('doc.saveFailed')}: ${error?.message || error}`)
    }
  }

  async function confirmOpenExternal(tab) {
    if (!tab?.filePath) return
    try {
      await ElMessageBox.confirm(
        `${t('doc.openExternalConfirm')}\n\n${tab.filePath}`,
        t('doc.openExternal'),
        { confirmButtonText: t('common.ok'), cancelButtonText: t('common.cancel'), type: 'warning' },
      )
      const result = await window.electronAPI?.openFileWithDefault?.(tab.filePath)
      if (result) ElMessage.warning(result)
    } catch (_) {}
  }

  // ── 外部变更（DOCUMENT_CHANGED）──
  async function handleDocumentChanged(payload) {
    const key = payload?.canonicalDocumentKey
    if (!key) return
    const entry = controller.getSnapshot().find(item => item.canonicalDocumentKey === key)
    if (!entry) return
    const projection = projections[entry.itemId]
    if (!payload.identity) {
      if (entry.dirty) ElMessage.warning(t('doc.externalChangeConflict'))
      return
    }
    const wasDirty = entry.dirty
    try {
      const result = await controller.refreshForExternalChange(payload.identity)
      const document = controller.getDocument(key)
      if (!document) return
      if (result?.ok && !wasDirty) {
        refreshProjectionFromController(entry.itemId)
        if (projection) projection.reloadRevision += 1
      } else if (document.status === 'conflict') {
        ElMessage.warning(t('doc.externalChangeConflict'))
      }
    } catch (_) {}
  }

  // ── 关闭语义 ──
  // dirty guard（adapter.requestClose 的 decideDirty）：与 legacy 关 tab 同一
  // 确认文案；确认=丢弃，取消=中止关闭。
  async function decideDirty() {
    try {
      await ElMessageBox.confirm(
        t('doc.discardEditsConfirm'),
        t('doc.unsavedChanges'),
        { confirmButtonText: t('common.ok'), cancelButtonText: t('common.cancel'), type: 'warning' },
      )
      return 'discard'
    } catch (_) {
      return 'cancel'
    }
  }

  const workbenchAdapter = createDocumentWorkbenchAdapter({
    controller,
    decideDirty,
    onClosed: itemId => {
      unwatchDocument(canonicalKeyFromItemId(itemId))
      dropProjection(itemId)
    },
  })
  registry.bindAdapter(ITEM_TYPE.DOCUMENT, workbenchAdapter)

  // app 退出 dirty participant：逐个脏文档走与关 tab 一致的确认路径
  async function prepareDocumentsForAppQuit() {
    const dirtyKeys = controller.getSnapshot().filter(doc => doc.dirty).map(doc => doc.canonicalDocumentKey)
    for (const key of dirtyKeys) {
      const result = await controller.requestClose(key, { decideDirty })
      if (result.status !== 'ready') return { status: 'cancel' }
      const entry = controller.getSnapshot().find(item => item.canonicalDocumentKey === key)
      if (entry) dropProjection(entry.itemId)
    }
    return { status: 'ready' }
  }
  try {
    getAppCloseCoordinator().registry.register('document-dirty', prepareDocumentsForAppQuit)
  } catch (_) {
    // 无 preload 桥或 legacy mdViewer 已注册同名 participant 时不阻塞
  }

  // md-content payload（聊天/外部打开）：文件型走 controller，内联显式记 gap
  function enqueuePayload(payload = {}) {
    void openFilePayload(payload).catch(error => {
      console.error('[docRuntime] openFilePayload failed:', error)
    })
  }

  let disposeDocumentChanged = null
  function registerIpcListeners() {
    try {
      window.electronAPI?.onMdContent?.(enqueuePayload)
      disposeDocumentChanged = window.electronAPI?.onDocumentChanged?.(handleDocumentChanged) || null
    } catch (_) {}
  }
  registerIpcListeners()

  async function drainPendingPayloads() {
    try {
      const payloads = await window.electronAPI?.getPendingMdContent?.()
      if (Array.isArray(payloads)) {
        for (const payload of payloads) enqueuePayload(payload || {})
      }
    } catch (_) {}
  }
  void drainPendingPayloads()

  // ── openDocTabs 一次性迁移（设计 Phase 3：布局成为文档 tab 位置唯一 owner）──
  // 升级用户的 openDocTabs 在首个 Workbench 启动迁移为 document:* item，
  // 随后写回迁移标记（一次性；用户之后关掉全部文档也不会"复活"旧 tab）。
  // 当前布局已有 document item（说明用户已在 Workbench 开过文档）时不应用，
  // 但仍写标记——迁移机会只此一次。
  let migrationStarted = false
  async function migrateOpenDocTabs() {
    if (migrationStarted) return
    migrationStarted = true
    let raw = null
    let migrationState = null
    try {
      raw = await window.electronAPI?.getSetting?.('openDocTabs')
      migrationState = await window.electronAPI?.getSetting?.(MIGRATION_STATE_SETTING_KEY)
    } catch (_) { return }
    // 旧方案（标记存于 openDocTabs 值内）已迁移但独立屏障缺失 → 只回填屏障。
    // 屏障在独立 setting：legacy 写路径覆写 openDocTabs 也摧毁不了它。
    if (needsMigrationBarrierBackfill(raw, migrationState)) {
      try {
        await window.electronAPI?.setSetting?.(MIGRATION_STATE_SETTING_KEY, migrationStatePayload(migrationState))
      } catch (_) {}
      return
    }
    const plan = selectOpenDocTabsForMigration(raw, migrationState)
    if (!plan) return
    // booting 期间 dispatch 静默丢弃：先等就绪再读布局/写 item，否则迁移
    // 内容全部丢失而标记照写（不可重试的数据丢失）。
    if (typeof store.boot === 'function') await store.boot()
    const hasDocumentItems = Object.values(store.getSnapshot().layout.items)
      .some(item => item.type === ITEM_TYPE.DOCUMENT)
    const itemIdByLegacyId = new Map()
    if (!hasDocumentItems) {
      for (const tab of plan.tabs) {
        try {
          const identity = await electronAdapter.describe(tab.filePath)
          if (!identity) continue
          const itemId = createDocumentItemId(identity.canonicalDocumentKey)
          const descriptor = {
            type: ITEM_TYPE.DOCUMENT,
            resourceId: identity.canonicalDocumentKey,
            filePath: identity.filePath,
          }
          // 上限预检：legacy openDocTabs 允许 50 tab，Workbench 上限 20/16——
          // 超限明确提示（设计 290/905），不静默丢弃
          const blockReason = openItemBlockReason(
            store.getSnapshot().layout,
            itemId,
            descriptor,
          )
          if (blockReason) {
            notifyWorkbenchLimit(blockReason)
            break
          }
          itemIdByLegacyId.set(tab.id, itemId)
          store.open(itemId, descriptor)
        } catch (_) { /* 单个文件 describe 失败不阻断其余迁移 */ }
      }
      // 恢复 legacy active tab（item 已存在时 open 即幂等激活）
      const activeItemId = itemIdByLegacyId.get(plan.activeTabId)
      if (activeItemId) store.open(activeItemId, { type: ITEM_TYPE.DOCUMENT })
    }
    // 迁移完成：独立屏障（真正的一次性语义，legacy 写路径触及不到）+
    // legacy 可读的空 payload（flag 回退时 mdViewer 不恢复旧 tab）
    try {
      await window.electronAPI?.setSetting?.(MIGRATION_STATE_SETTING_KEY, migrationStatePayload(migrationState))
    } catch (_) {}
    try { await window.electronAPI?.setSetting?.('openDocTabs', migrationMarkerPayload()) } catch (_) {}
  }
  void migrateOpenDocTabs()

  singleton = {
    projections,
    lastActiveDocumentItemId,
    projectionFor(itemId) {
      return ensureProjection(itemId)
    },
    homeProjection() {
      const itemId = lastActiveDocumentItemId.value
      return itemId ? projections[itemId] || null : null
    },
    noteSurfaceActive(itemId) {
      if (parseDocumentItemId(itemId)) lastActiveDocumentItemId.value = itemId
    },
    ensureItemOpen,
    openFilePayload,
    openFilesViaPicker,
    migrateOpenDocTabs,
    updateDraft,
    onViewerDirty,
    setEditMode,
    saveItem,
    confirmOpenExternal,
    createWorkbenchAdapter: () => workbenchAdapter,
  }
  return singleton
}

/** 仅测试使用。 */
export function __resetDocumentWorkbenchRuntimeForTests() {
  singleton = null
}
