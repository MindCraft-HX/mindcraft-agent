/**
 * documentWorkbenchRuntimeModel — Workbench 文档域运行时的纯逻辑层（设计 4.3）。
 *
 * document controller 是文档正文/草稿的唯一 owner；本模块只把 controller
 * 文档投影为 DocumentItemView/DocumentHome 需要的轻量 descriptor（tab 形
 * 状与 legacy mdViewer tab 对齐，viewer 组件零改动复用）。不依赖 Vue/DOM，
 * node 下可测。
 *
 * 红线：投影不进 workbench store——布局只存 document itemId/resourceId 引用，
 * 正文只在本运行时与 controller 内存中流动。
 */

// 相对路径导入：本模块在 node --test 下跑契约测试，不经 vite 的 '@' alias
import { resolveDocumentViewerType, inferDocumentExtension } from '../components/mdViewer/viewerRegistry.mjs'
import { isEditableFile, defaultEditMode } from '../components/mdViewer/editState.mjs'
import { parseDocumentItemId } from '../workbench/workbenchRegistry.mjs'

/** document itemId → canonicalDocumentKey（createDocumentItemId 的逆运算）。 */
export function canonicalKeyFromItemId(itemId) {
  const resourceId = parseDocumentItemId(itemId)
  if (!resourceId) return ''
  try {
    return decodeURIComponent(resourceId)
  } catch (_) {
    return ''
  }
}

function basenameOf(path = '') {
  const segments = String(path).split(/[\\/]/)
  return segments[segments.length - 1] || String(path)
}

/**
 * controller.getDocument() 文档 → DocumentItemView 的 tab descriptor。
 * 形状对齐 legacy createDocumentTab（viewer 直接复用），text 取 draftText
 * （预览渲染与 editorText 回落都读它）。
 */
export function tabDescriptorForDocument(document) {
  if (!document || typeof document !== 'object') return null
  const filePath = String(document.identity?.filePath || '')
  const viewerType = resolveDocumentViewerType({ filePath })
  return {
    id: document.itemId,
    name: String(document.title || basenameOf(filePath)),
    filePath,
    ext: inferDocumentExtension(filePath),
    viewerType,
    mimeType: '',
    text: typeof document.draftText === 'string' ? document.draftText : '',
    binary: null,
    size: Number(document.identity?.signature?.size) || 0,
    isLoading: document.status === 'loading',
    isLoadError: document.status === 'error',
    canonicalDocumentKey: String(document.identity?.canonicalDocumentKey || ''),
    lexicalDocumentKey: String(document.identity?.lexicalDocumentKey || ''),
    documentItemId: document.itemId,
  }
}

/**
 * 布局已恢复但 controller 尚未 open 完成时的 loading descriptor
 * （懒挂载：surface 先渲染骨架，ensureItemOpen 完成后投影替换）。
 */
export function loadingTabDescriptor(itemId) {
  const canonicalKey = canonicalKeyFromItemId(itemId)
  const name = basenameOf(canonicalKey) || itemId
  return {
    id: itemId,
    name,
    filePath: canonicalKey,
    ext: inferDocumentExtension(canonicalKey || name),
    viewerType: resolveDocumentViewerType({ filePath: canonicalKey || name }),
    mimeType: '',
    text: '',
    binary: null,
    size: 0,
    isLoading: true,
    isLoadError: false,
    canonicalDocumentKey: canonicalKey,
    lexicalDocumentKey: '',
    documentItemId: itemId,
  }
}

/**
 * controller 文档 → DocumentItemView 的 editState 投影；不可编辑文件为
 * undefined（与 legacy shell 语义一致，viewer 据此决定是否给编辑器 props）。
 */
export function editStateForDocument(document) {
  const tab = tabDescriptorForDocument(document)
  if (!tab || !isEditableFile(tab)) return undefined
  return {
    text: typeof document.draftText === 'string' ? document.draftText : '',
    isDirty: document.draftText !== document.baseText,
  }
}

/**
 * descriptor 的默认编辑模式（DocumentItemView 需要 editMode/editModeRaw 两个
 * 通道：raw 无 defaultEditMode 回落）。
 */
export function editModeProjection(tab, rawMode) {
  const raw = typeof rawMode === 'string' ? rawMode : ''
  return { editMode: raw || defaultEditMode(tab?.viewerType), editModeRaw: raw }
}

/**
 * typed document adapter 快照（数组）中按 itemId 查条目——组合 tab strip
 * 的 document tab 标题/脏标投影数据源。
 */
export function snapshotEntryForItem(snapshot, itemId) {
  if (!Array.isArray(snapshot)) return null
  return snapshot.find(entry => entry && entry.itemId === itemId) || null
}
