import { ref } from 'vue'

export function useImageAttachments({ getActiveTab } = {}) {
  const pendingImages = ref([])
  const imageLightboxSrc = ref(null)
  const imageLightboxList = ref([])
  const imageLightboxIndex = ref(0)
  let imageLightboxKeyHandler = null
  const dragging = ref(false)
  const fileInputRef = ref(null)

  function readFileAsDataUrl(file) {
    return new Promise(resolve => {
      const reader = new FileReader()
      reader.onload = e => resolve({ dataUrl: e.target.result, mediaType: file.type, isImage: true })
      reader.readAsDataURL(file)
    })
  }

  function readFileAsText(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = e => resolve(e.target.result)
      reader.onerror = reject
      reader.readAsText(file)
    })
  }

  async function addImages(files) {
    for (const f of files) {
      if (pendingImages.value.length >= 10) break
      if (f.type.startsWith('image/')) {
        pendingImages.value.push({
          ...(await readFileAsDataUrl(f)),
          path: f.path || '',
          name: f.name || '',
          size: f.size || 0,
        })
      } else {
        pendingImages.value.push({ name: f.name, size: f.size, type: f.type, path: f.path || '', _file: f })
      }
    }
  }

  function onFileSelect(e) { addImages(e.target.files); e.target.value = '' }

  function onDrop(e) {
    dragging.value = false
    if (getActiveTab?.()?.thinking) return
    addImages(e.dataTransfer.files)
  }

  function onPaste(e) {
    if (getActiveTab?.()?.thinking) return
    const items = e.clipboardData?.items
    if (!items) return
    const files = []
    let hasHtmlImage = false
    for (const item of items) {
      if (item.kind === 'file') {
        const f = item.getAsFile()
        if (f) files.push(f)
      } else if (item.kind === 'string' && (item.type === 'text/html' || item.type === 'application/x-moz-nativehtml')) {
        // 某些来源的截图不在 File 中，而是 HTML 内嵌 <img>（如 Claude.ai 的图片引用）
        // 此时纯文本为空，但浏览器默认行为会将 HTML/alt 文本插入 textarea
        if (!hasHtmlImage) {
          try {
            hasHtmlImage = /<img\b/i.test(e.clipboardData.getData(item.type))
          } catch (_) {}
        }
      }
    }
    if (files.length) { e.preventDefault(); addImages(files) }
    else if (hasHtmlImage) { e.preventDefault() }
  }

  async function getFilesText() {
    const parts = []
    for (const item of pendingImages.value) {
      if (item.isImage || !item._file) continue
      try { parts.push(`--- ${item.name} ---\n${await readFileAsText(item._file)}`) } catch (_) {}
    }
    return parts.join('\n\n')
  }

  function removeAt(idx) { pendingImages.value.splice(idx, 1) }

  function setImageLightboxIndex(nextIndex) {
    const list = imageLightboxList.value
    if (!list.length) return
    const len = list.length
    const normalized = ((nextIndex % len) + len) % len
    imageLightboxIndex.value = normalized
    imageLightboxSrc.value = list[normalized] || null
  }

  function stepImageLightbox(delta) {
    const list = imageLightboxList.value
    if (list.length <= 1) return
    setImageLightboxIndex(imageLightboxIndex.value + delta)
  }

  function openImageLightbox(payload, listArg = null, indexArg = null) {
    let list = []
    let idx = 0
    if (typeof payload === 'string' && payload) {
      const candidateList = Array.isArray(listArg) ? listArg.filter(s => typeof s === 'string' && s) : []
      list = candidateList.length ? candidateList : [payload]
      idx = Number.isInteger(indexArg) && indexArg >= 0 && indexArg < list.length
        ? indexArg
        : Math.max(0, list.indexOf(payload))
    } else if (payload && typeof payload === 'object') {
      const rawSrc = typeof payload.src === 'string' ? payload.src : ''
      const candidateList = Array.isArray(payload.images)
        ? payload.images.filter(s => typeof s === 'string' && s)
        : []
      list = candidateList.length ? candidateList : (rawSrc ? [rawSrc] : [])
      if (!list.length) return
      idx = Number.isInteger(payload.index) ? payload.index : list.indexOf(rawSrc)
      if (idx < 0 || idx >= list.length) idx = 0
    } else {
      return
    }

    imageLightboxList.value = list
    imageLightboxIndex.value = idx
    imageLightboxSrc.value = list[idx] || null

    if (typeof window !== 'undefined') {
      if (imageLightboxKeyHandler) window.removeEventListener('keydown', imageLightboxKeyHandler)
      imageLightboxKeyHandler = (e) => {
        if (e.key === 'Escape') {
          closeImageLightbox()
        } else if (e.key === 'ArrowLeft' && imageLightboxList.value.length > 1) {
          e.preventDefault?.()
          stepImageLightbox(-1)
        } else if (e.key === 'ArrowRight' && imageLightboxList.value.length > 1) {
          e.preventDefault?.()
          stepImageLightbox(1)
        }
      }
      window.addEventListener('keydown', imageLightboxKeyHandler)
    }
  }

  function closeImageLightbox() {
    if (typeof window !== 'undefined' && imageLightboxKeyHandler) {
      window.removeEventListener('keydown', imageLightboxKeyHandler)
    }
    imageLightboxKeyHandler = null
    imageLightboxSrc.value = null
    imageLightboxList.value = []
    imageLightboxIndex.value = 0
  }

  return {
    pendingImages,
    imageLightboxSrc,
    imageLightboxList,
    imageLightboxIndex,
    dragging,
    fileInputRef,
    addImageClick: () => fileInputRef.value?.click(),
    onFileSelect,
    onDrop,
    onPaste,
    addImages,
    getFilesText,
    removeAt,
    openImageLightbox,
    stepImageLightbox,
    setImageLightboxIndex,
    closeImageLightbox,
    dispose: closeImageLightbox,
  }
}
