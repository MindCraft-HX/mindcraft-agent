import { computed, ref } from 'vue'

export const DEFAULT_ATTACHMENT_SCOPE_KEY = '__default__'
const DEFAULT_MAX_PER_SCOPE = 10
const DEFAULT_MAX_SCOPES = 48

function normalizeScopeKey(raw) {
  if (raw === undefined || raw === null) return DEFAULT_ATTACHMENT_SCOPE_KEY
  const trimmed = String(raw).trim()
  return trimmed || DEFAULT_ATTACHMENT_SCOPE_KEY
}

/**
 * Per-session / per-thread in-memory reactive draft store.
 *
 * Contract:
 * - Owner: mounting composer instance (never written to panel-state.json / SQLite).
 * - Key: stable in-memory session/thread id (`tab.id` or `threadId`, fallback `'__default__'`).
 * - Limits: LRU-bounded to `maxScopes` non-active entries to prevent unbounded memory growth.
 * - Invalidation: `clearScope(key)` empties target scope on send (never clobbering a newly
 *   switched scope); `releaseScope(key)` invalidates in-flight async reads via generation
 *   counters and deletes the scope entry on tab/thread close or delete.
 */
export function createScopedDraftStore({
  getScopeKey = () => DEFAULT_ATTACHMENT_SCOPE_KEY,
  createDefault = () => [],
  isEmpty = val => (Array.isArray(val) ? val.length === 0 : !val),
  maxScopes = DEFAULT_MAX_SCOPES,
} = {}) {
  const bucketRefs = new Map()
  const scopeGenerations = new Map()
  const mutationTick = ref(0)
  const cap = Math.max(4, Number(maxScopes) || DEFAULT_MAX_SCOPES)

  function resolveKey(explicitKey) {
    if (explicitKey !== undefined && explicitKey !== null) {
      return normalizeScopeKey(explicitKey)
    }
    return normalizeScopeKey(typeof getScopeKey === 'function' ? getScopeKey() : DEFAULT_ATTACHMENT_SCOPE_KEY)
  }

  function bumpGeneration(key) {
    const next = (scopeGenerations.get(key) || 0) + 1
    scopeGenerations.set(key, next)
    // Bound generation map so deleted ephemeral IDs never accumulate unboundedly
    if (scopeGenerations.size > cap * 4) {
      const oldestKey = scopeGenerations.keys().next().value
      if (oldestKey !== undefined && oldestKey !== key) {
        scopeGenerations.delete(oldestKey)
      }
    }
    return next
  }

  function getScopeGeneration(explicitKey) {
    const key = resolveKey(explicitKey)
    return scopeGenerations.get(key) || 0
  }

  function pruneScopes(protectedKey) {
    if (bucketRefs.size <= cap) return
    // Pass 1: drop non-protected empty buckets first
    for (const [k, entry] of bucketRefs.entries()) {
      if (bucketRefs.size <= cap) break
      if (k === protectedKey) continue
      if (isEmpty(entry.value)) {
        bucketRefs.delete(k)
      }
    }
    // Pass 2: evict oldest non-protected buckets (Map preserves insertion/access LRU order)
    for (const [k, entry] of bucketRefs.entries()) {
      if (bucketRefs.size <= cap) break
      if (k === protectedKey) continue
      entry.value = createDefault()
      bucketRefs.delete(k)
      bumpGeneration(k)
    }
  }

  function ensureRefForScope(explicitKey) {
    const key = resolveKey(explicitKey)
    let entry = bucketRefs.get(key)
    if (!entry) {
      entry = ref(createDefault())
      bucketRefs.set(key, entry)
      pruneScopes(key)
    } else {
      bucketRefs.delete(key)
      bucketRefs.set(key, entry)
    }
    return entry
  }

  function ensureForScope(explicitKey) {
    return ensureRefForScope(explicitKey).value
  }

  function getForScope(explicitKey) {
    const key = resolveKey(explicitKey)
    const entry = bucketRefs.get(key)
    return entry ? entry.value : createDefault()
  }

  function setForScope(explicitKey, nextValue) {
    const entry = ensureRefForScope(explicitKey)
    entry.value = nextValue
  }

  function clearScope(explicitKey) {
    const key = resolveKey(explicitKey)
    const entry = bucketRefs.get(key)
    if (entry) {
      entry.value = createDefault()
    }
  }

  function releaseScope(explicitKey) {
    const key = resolveKey(explicitKey)
    bumpGeneration(key)
    const entry = bucketRefs.get(key)
    if (entry) {
      entry.value = createDefault()
      bucketRefs.delete(key)
      mutationTick.value += 1
    }
  }

  function clearAllScopes() {
    for (const [key, entry] of bucketRefs.entries()) {
      bumpGeneration(key)
      entry.value = createDefault()
    }
    bucketRefs.clear()
    mutationTick.value += 1
  }

  function hasScope(explicitKey) {
    const key = resolveKey(explicitKey)
    return bucketRefs.has(key)
  }

  function getTrackedScopeCount() {
    return bucketRefs.size
  }

  const current = computed({
    get() {
      void mutationTick.value
      return ensureRefForScope().value
    },
    set(nextValue) {
      ensureRefForScope().value = nextValue
    },
  })

  return {
    current,
    resolveKey,
    ensureForScope,
    getForScope,
    setForScope,
    clearScope,
    releaseScope,
    clearAllScopes,
    getScopeGeneration,
    hasScope,
    getTrackedScopeCount,
  }
}

export function useImageAttachments({
  getActiveTab,
  getScopeKey,
  maxPerScope = DEFAULT_MAX_PER_SCOPE,
  maxScopes = DEFAULT_MAX_SCOPES,
} = {}) {
  const perScopeLimit = Math.max(1, Number(maxPerScope) || DEFAULT_MAX_PER_SCOPE)

  function resolveActiveScopeKey() {
    if (typeof getScopeKey === 'function') {
      return normalizeScopeKey(getScopeKey())
    }
    const tab = getActiveTab?.()
    return normalizeScopeKey(tab?.id ?? tab?.sessionId ?? '')
  }

  const imageStore = createScopedDraftStore({
    getScopeKey: resolveActiveScopeKey,
    createDefault: () => [],
    isEmpty: list => !Array.isArray(list) || list.length === 0,
    maxScopes,
  })

  const pendingImages = imageStore.current
  const imageLightboxSrc = ref(null)
  const imageLightboxList = ref([])
  const imageLightboxIndex = ref(0)
  let imageLightboxKeyHandler = null
  const dragging = ref(false)
  const fileInputRef = ref(null)

  function readFileAsDataUrl(file) {
    if (typeof file?.dataUrl === 'string' && file.dataUrl) {
      return Promise.resolve({ dataUrl: file.dataUrl, mediaType: file.type || 'image/png', isImage: true })
    }
    if (typeof FileReader !== 'undefined') {
      return new Promise(resolve => {
        const reader = new FileReader()
        reader.onload = e => resolve({ dataUrl: e.target.result, mediaType: file.type, isImage: true })
        reader.readAsDataURL(file)
      })
    }
    if (typeof file?.arrayBuffer === 'function') {
      return file.arrayBuffer().then(buf => {
        const mediaType = file.type || 'image/png'
        const bytes = new Uint8Array(buf)
        let binary = ''
        for (let i = 0; i < bytes.length; i += 1) {
          binary += String.fromCharCode(bytes[i])
        }
        const base64 = typeof btoa === 'function' ? btoa(binary) : ''
        return { dataUrl: `data:${mediaType};base64,${base64}`, mediaType, isImage: true }
      })
    }
    return Promise.resolve({ dataUrl: '', mediaType: file?.type || 'image/png', isImage: true })
  }

  function readFileAsText(file) {
    if (typeof FileReader !== 'undefined') {
      return new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = e => resolve(e.target.result)
        reader.onerror = reject
        reader.readAsText(file)
      })
    }
    if (typeof file?.text === 'function') {
      return file.text()
    }
    return Promise.resolve('')
  }

  async function addImages(files, targetScopeKey) {
    const scopeKey = imageStore.resolveKey(targetScopeKey)
    const startGen = imageStore.getScopeGeneration(scopeKey)
    for (const f of Array.from(files || [])) {
      if (!f) continue
      if (imageStore.getScopeGeneration(scopeKey) !== startGen) break
      const bucket = imageStore.ensureForScope(scopeKey)
      if (bucket.length >= perScopeLimit) break
      if (typeof f.type === 'string' && f.type.startsWith('image/')) {
        const loaded = await readFileAsDataUrl(f)
        if (imageStore.getScopeGeneration(scopeKey) !== startGen) break
        const latestBucket = imageStore.ensureForScope(scopeKey)
        if (latestBucket.length >= perScopeLimit) break
        latestBucket.push({
          ...loaded,
          path: f.path || '',
          name: f.name || '',
          size: f.size || 0,
        })
      } else {
        bucket.push({ name: f.name, size: f.size, type: f.type, path: f.path || '', _file: f })
      }
    }
  }

  function onFileSelect(e) {
    const targetScopeKey = resolveActiveScopeKey()
    void addImages(e.target.files, targetScopeKey)
    e.target.value = ''
  }

  function onDrop(e) {
    dragging.value = false
    if (getActiveTab?.()?.thinking) return
    const targetScopeKey = resolveActiveScopeKey()
    void addImages(e.dataTransfer.files, targetScopeKey)
  }

  function onPaste(e) {
    if (getActiveTab?.()?.thinking) return
    const items = e.clipboardData?.items
    if (!items) return
    const targetScopeKey = resolveActiveScopeKey()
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
    if (files.length) { e.preventDefault(); void addImages(files, targetScopeKey) }
    else if (hasHtmlImage) { e.preventDefault() }
  }

  async function getFilesText(targetScopeKey) {
    const list = imageStore.getForScope(targetScopeKey)
    const parts = []
    for (const item of list) {
      if (item.isImage || !item._file) continue
      try { parts.push(`--- ${item.name} ---\n${await readFileAsText(item._file)}`) } catch (_) {}
    }
    return parts.join('\n\n')
  }

  function removeAt(idx, targetScopeKey) {
    const bucket = imageStore.ensureForScope(targetScopeKey)
    bucket.splice(idx, 1)
  }

  function getImagesForScope(targetScopeKey) {
    return imageStore.getForScope(targetScopeKey)
  }

  function clearScope(targetScopeKey) {
    imageStore.clearScope(targetScopeKey)
  }

  function releaseScope(targetScopeKey) {
    imageStore.releaseScope(targetScopeKey)
  }

  function clearAllScopes() {
    imageStore.clearAllScopes()
  }

  function hasScope(targetScopeKey) {
    return imageStore.hasScope(targetScopeKey)
  }

  function getTrackedScopeCount() {
    return imageStore.getTrackedScopeCount()
  }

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

  function dispose() {
    closeImageLightbox()
    imageStore.clearAllScopes()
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
    getImagesForScope,
    clearScope,
    releaseScope,
    clearAllScopes,
    hasScope,
    getTrackedScopeCount,
    openImageLightbox,
    stepImageLightbox,
    setImageLightboxIndex,
    closeImageLightbox,
    dispose,
  }
}
