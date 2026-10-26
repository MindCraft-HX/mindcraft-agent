import { EDIT_MODE, isEditableFile } from './editState.mjs'

export function usesDocumentBodyScroll(tab, editMode = EDIT_MODE.PREVIEW_ONLY) {
  if (!tab) return false
  if (tab.viewerType === 'markdown') return editMode === EDIT_MODE.PREVIEW_ONLY
  // svg 预览是 body 内 img（body 滚动）；源码态滚动在 CM 宿主元素
  if (tab.viewerType === 'svg') return editMode === EDIT_MODE.PREVIEW_ONLY
  return !isEditableFile(tab)
}

export function getDocumentTabScrollOwner(tab, editMode = EDIT_MODE.PREVIEW_ONLY) {
  if (usesDocumentBodyScroll(tab, editMode)) return 'document-body'
  if (tab?.viewerType === 'code' || tab?.viewerType === 'svg') return 'code-viewer'
  return null
}
