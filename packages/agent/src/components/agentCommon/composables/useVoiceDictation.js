import { computed, getCurrentInstance, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { getActivePinia } from 'pinia'
import { useAppPreferencesStore } from '../../../stores/useAppPreferencesStore.js'
import { useShortcutStore } from '../../../stores/useShortcutStore.js'
import { DEFAULT_SHORTCUTS } from '../../../settings/defaultShortcuts.js'
import { DEFAULT_APP_PREFERENCES, getLiveAppPreferences } from '../../../settings/appPreferences.mjs'

export const PTT_HOLD_THRESHOLD_MS = 300
export const SILENCE_STAGE1_MIN_MS = 6000
export const SILENCE_RING_WINDOW_MS = 1500
export const FLUSH_BEFORE_SEND_TIMEOUT_MS = 800
const WORKLET_FLUSH_TIMEOUT_MS = 120
const SILENCE_TICK_INTERVAL_MS = 50
const WARMUP_THROTTLE_MS = 45000
const DEFAULT_DOWNLOAD_BYTES = 157225135

/**
 * Inline AudioWorklet processor source loaded via Blob URL so it works
 * identically under Vite dev (`http://`) and packaged Electron (`file://`).
 */
export const PCM_16K_WORKLET_SOURCE = `
class Pcm16kWorkletProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.targetRate = 16000;
    this.chunkSize = 1600; // 100ms @ 16kHz
    this.outBuffer = new Float32Array(this.chunkSize);
    this.outOffset = 0;

    this.ratio = sampleRate / this.targetRate;
    this.srcAccum = 0;
    this.srcCount = 0;
    this.nextBoundary = this.ratio;

    this.port.onmessage = (ev) => {
      if (ev.data && ev.data.type === 'flush') {
        this.flushPending();
        this.port.postMessage({ type: 'worklet_flushed', reqId: ev.data.reqId });
      }
    };
  }

  pushSample16k(val) {
    const clamped = val > 1 ? 1 : val < -1 ? -1 : val;
    this.outBuffer[this.outOffset++] = clamped;
    if (this.outOffset >= this.chunkSize) {
      const transferBuf = this.outBuffer;
      this.port.postMessage(transferBuf, [transferBuf.buffer]);
      this.outBuffer = new Float32Array(this.chunkSize);
      this.outOffset = 0;
    }
  }

  flushPending() {
    if (this.outOffset > 0) {
      const partial = this.outBuffer.slice(0, this.outOffset);
      this.port.postMessage(partial, [partial.buffer]);
      this.outBuffer = new Float32Array(this.chunkSize);
      this.outOffset = 0;
    }
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;

    const ch0 = input[0];
    if (!ch0 || ch0.length === 0) return true;
    const ch1 = input.length > 1 ? input[1] : null;
    const frames = ch0.length;

    if (sampleRate === this.targetRate) {
      for (let i = 0; i < frames; i++) {
        const mono = ch1 ? 0.5 * (ch0[i] + ch1[i]) : ch0[i];
        this.pushSample16k(mono);
      }
      return true;
    }

    for (let i = 0; i < frames; i++) {
      const mono = ch1 ? 0.5 * (ch0[i] + ch1[i]) : ch0[i];
      this.srcAccum += mono;
      this.srcCount += 1;

      if (this.srcCount >= this.nextBoundary) {
        const avg = this.srcAccum / this.srcCount;
        this.pushSample16k(avg);
        const overshoot = this.srcCount - this.nextBoundary;
        this.srcAccum = overshoot > 0 ? mono * overshoot : 0;
        this.srcCount = overshoot;
        this.nextBoundary = this.ratio;
      }
    }

    return true;
  }
}

registerProcessor('pcm-16k-worklet', Pcm16kWorkletProcessor);
`

function clamp(val, min, max) {
  if (val < min) return min
  if (val > max) return max
  return val
}

function defaultNow() {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now()
  }
  return Date.now()
}

function joinRecognizedSegments(segments) {
  let acc = ''
  for (const part of segments) {
    const t = typeof part === 'string' ? part.trim() : ''
    if (!t) continue
    if (!acc) {
      acc = t
      continue
    }
    const needSpace = /[A-Za-z0-9]$/.test(acc) && /^[A-Za-z0-9]/.test(t)
    acc += (needSpace ? ' ' : '') + t
  }
  return acc
}

export function normalizeVoiceStatusPayload(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const modelInstalled = Boolean(src.modelInstalled ?? src.installed)
  const installing = Boolean(src.installing || src.state === 'downloading')
  const diskBytes = Number(src.diskBytes ?? src.totalBytes ?? 0) || 0
  const expectedDownloadBytes = Number(src.expectedDownloadBytes) || DEFAULT_DOWNLOAD_BYTES
  const workerState = src.workerState || (src.workerReady ? 'ready' : 'hibernated')
  return {
    ...src,
    installed: modelInstalled,
    modelInstalled,
    installing,
    state: installing ? 'downloading' : (modelInstalled ? 'ready' : 'not_installed'),
    diskBytes,
    totalBytes: modelInstalled ? diskBytes : 0,
    expectedDownloadBytes,
    workerState,
    workerReady: Boolean(src.workerReady || workerState === 'ready'),
  }
}

/**
 * Pure cursor-aware streaming splicer.
 * Preserves prefix & suffix around `[anchorStart, anchorEnd]` during `partial` updates,
 * advances the anchor on `final`, and automatically re-anchors to `textarea.selectionStart`
 * whenever the user manually moves the caret or edits text between utterances.
 */
export function createVoiceCursorSplicer({
  getTextarea = () => null,
  getText = () => '',
  setText = () => {},
} = {}) {
  let anchorStart = 0
  let anchorEnd = 0
  let hasActivePartial = false
  let activeUtteranceId = null
  let expectedText = null
  let expectedCaret = null

  function readLiveCaret(el, textLen) {
    if (el && typeof el.selectionStart === 'number' && Number.isFinite(el.selectionStart)) {
      return clamp(el.selectionStart, 0, textLen)
    }
    return textLen
  }

  function writeToHost(nextText, caretPos) {
    setText(nextText, caretPos)
    const el = getTextarea?.()
    if (el) {
      if (typeof el.value === 'string' && el.value !== nextText) {
        el.value = nextText
      }
      if (typeof el.setSelectionRange === 'function') {
        try {
          el.setSelectionRange(caretPos, caretPos)
        } catch (_) {}
      }
    }
  }

  function beginSession() {
    const text = String(getText?.() ?? '')
    const el = getTextarea?.()
    const caret = readLiveCaret(el, text.length)
    anchorStart = caret
    anchorEnd = caret
    hasActivePartial = false
    activeUtteranceId = null
    expectedText = text
    expectedCaret = caret
  }

  function syncAnchorBeforeWrite(utteranceId = null) {
    const currentText = String(getText?.() ?? '')
    const el = getTextarea?.()
    const isNewUtterance = Boolean(
      hasActivePartial
      && utteranceId !== null
      && utteranceId !== undefined
      && activeUtteranceId !== null
      && activeUtteranceId !== undefined
      && utteranceId !== activeUtteranceId,
    )

    if (isNewUtterance) {
      const committedEnd = clamp(anchorEnd, 0, currentText.length)
      anchorStart = committedEnd
      anchorEnd = committedEnd
      hasActivePartial = false
      activeUtteranceId = null
    }

    const textEditedByUser = expectedText !== null && currentText !== expectedText
    const caretMovedByUser = Boolean(
      !hasActivePartial
      && el
      && typeof el.selectionStart === 'number'
      && expectedCaret !== null
      && el.selectionStart !== expectedCaret,
    )

    if (expectedText === null || textEditedByUser || caretMovedByUser) {
      const liveCaret = readLiveCaret(el, currentText.length)
      anchorStart = liveCaret
      anchorEnd = liveCaret
      hasActivePartial = false
      activeUtteranceId = null
    }

    anchorStart = clamp(anchorStart, 0, currentText.length)
    anchorEnd = clamp(anchorEnd, anchorStart, currentText.length)
    return currentText
  }

  function applyPartial(partialText, utteranceId = null) {
    const str = typeof partialText === 'string' ? partialText : ''
    const currentText = syncAnchorBeforeWrite(utteranceId)
    const nextText = currentText.slice(0, anchorStart) + str + currentText.slice(anchorEnd)
    anchorEnd = anchorStart + str.length
    hasActivePartial = str.length > 0
    activeUtteranceId = str.length > 0 ? utteranceId : null
    expectedText = nextText
    expectedCaret = anchorEnd
    writeToHost(nextText, anchorEnd)
    return nextText
  }

  function applyFinal(finalText, utteranceId = null) {
    const str = typeof finalText === 'string' ? finalText : ''
    const currentText = syncAnchorBeforeWrite(utteranceId)
    const nextText = currentText.slice(0, anchorStart) + str + currentText.slice(anchorEnd)
    const nextCaret = anchorStart + str.length
    anchorStart = nextCaret
    anchorEnd = nextCaret
    hasActivePartial = false
    activeUtteranceId = null
    expectedText = nextText
    expectedCaret = nextCaret
    writeToHost(nextText, nextCaret)
    return nextText
  }

  function commitPendingPartial() {
    if (!hasActivePartial) return String(getText?.() ?? '')
    const currentText = String(getText?.() ?? '')
    const nextCaret = clamp(anchorEnd, 0, currentText.length)
    anchorStart = nextCaret
    anchorEnd = nextCaret
    hasActivePartial = false
    activeUtteranceId = null
    expectedText = currentText
    expectedCaret = nextCaret
    return currentText
  }

  function reset() {
    anchorStart = 0
    anchorEnd = 0
    hasActivePartial = false
    activeUtteranceId = null
    expectedText = null
    expectedCaret = null
  }

  return {
    beginSession,
    applyPartial,
    applyFinal,
    commitPendingPartial,
    reset,
    getState: () => ({
      anchorStart,
      anchorEnd,
      hasActivePartial,
      activeUtteranceId,
      expectedCaret,
    }),
  }
}

// ─── Shared Engine Status & Download Progress Singleton ──────────────────────

const sharedStatus = ref(normalizeVoiceStatusPayload({ installed: false }))
const sharedInstallProgress = ref(null)
const sharedInstallError = ref('')
let sharedStatusHydrated = false
let sharedStatusPromise = null
let unbindSharedProgress = null
let unbindSharedEvents = null
let lastWarmupAt = 0
let autoStartPendingConsumer = null

function getElectronApi(customApi) {
  if (customApi) return customApi
  if (typeof window !== 'undefined' && window.electronAPI) return window.electronAPI
  return null
}

function ensureSharedVoiceIpcListeners(api = getElectronApi()) {
  if (!api) return
  if (!unbindSharedProgress && typeof api.onVoiceInstallProgress === 'function') {
    unbindSharedProgress = api.onVoiceInstallProgress((progress) => {
      if (!progress || typeof progress !== 'object') return
      if (progress.state === 'downloading') {
        sharedInstallError.value = ''
        sharedInstallProgress.value = {
          percent: Number(progress.percent) || 0,
          transferredBytes: Number(progress.transferredBytes) || 0,
          totalBytes: Number(progress.totalBytes) || DEFAULT_DOWNLOAD_BYTES,
          speedBps: Number(progress.speedBps) || 0,
          currentFile: progress.currentFile || '',
        }
        sharedStatus.value = normalizeVoiceStatusPayload({
          ...sharedStatus.value,
          installing: true,
          state: 'downloading',
        })
      } else if (progress.state === 'ready') {
        sharedInstallError.value = ''
        sharedInstallProgress.value = null
        sharedStatus.value = normalizeVoiceStatusPayload({
          ...sharedStatus.value,
          installed: true,
          modelInstalled: true,
          installing: false,
          state: 'ready',
          diskBytes: Number(progress.totalBytes) || sharedStatus.value.diskBytes,
        })
      } else if (progress.state === 'cancelled') {
        sharedInstallProgress.value = null
        sharedStatus.value = normalizeVoiceStatusPayload({
          ...sharedStatus.value,
          installing: false,
        })
      } else if (progress.state === 'error') {
        sharedInstallProgress.value = null
        sharedInstallError.value = String(progress.error || '')
        sharedStatus.value = normalizeVoiceStatusPayload({
          ...sharedStatus.value,
          installing: false,
        })
      }
    })
  }

  if (!unbindSharedEvents && typeof api.onVoiceEvent === 'function') {
    unbindSharedEvents = api.onVoiceEvent((payload) => {
      if (!payload || typeof payload !== 'object') return
      if (payload.type === 'worker-ready') {
        sharedStatus.value = normalizeVoiceStatusPayload({
          ...sharedStatus.value,
          workerState: 'ready',
          workerReady: true,
          workerMetrics: payload.metrics || sharedStatus.value.workerMetrics,
        })
      } else if (payload.type === 'hibernated') {
        sharedStatus.value = normalizeVoiceStatusPayload({
          ...sharedStatus.value,
          workerState: 'hibernated',
          workerReady: false,
        })
      } else if (payload.type === 'started') {
        sharedStatus.value = normalizeVoiceStatusPayload({
          ...sharedStatus.value,
          workerState: payload.ready ? 'ready' : 'warming',
          workerReady: Boolean(payload.ready),
        })
      }
    })
  }
}

export async function refreshSharedVoiceStatus(api = getElectronApi(), { force = false } = {}) {
  ensureSharedVoiceIpcListeners(api)
  if (!api?.voiceGetStatus) return sharedStatus.value
  if (!force && sharedStatusPromise) return sharedStatusPromise
  sharedStatusPromise = (async () => {
    try {
      const res = await api.voiceGetStatus()
      if (res && typeof res === 'object') {
        const next = normalizeVoiceStatusPayload(res)
        sharedStatus.value = next
        if (next.installing && res.progress) {
          sharedInstallProgress.value = {
            percent: Number(res.progress.percent) || 0,
            transferredBytes: Number(res.progress.transferredBytes) || 0,
            totalBytes: Number(res.progress.totalBytes) || next.expectedDownloadBytes,
            speedBps: Number(res.progress.speedBps) || 0,
            currentFile: res.progress.currentFile || '',
          }
        } else if (!next.installing) {
          sharedInstallProgress.value = null
        }
        sharedStatusHydrated = true
      }
    } catch (_) {
      // ignore transient IPC error
    } finally {
      sharedStatusPromise = null
    }
    return sharedStatus.value
  })()
  return sharedStatusPromise
}

export function useVoiceEngineState(customApi = null) {
  const api = getElectronApi(customApi)
  ensureSharedVoiceIpcListeners(api)

  const isInstalling = computed(() => Boolean(sharedStatus.value.installing))
  const modelInstalled = computed(() => Boolean(sharedStatus.value.modelInstalled))

  async function installModel({ onReadyAutoStart = null } = {}) {
    const targetApi = getElectronApi(customApi)
    ensureSharedVoiceIpcListeners(targetApi)
    if (!targetApi?.voiceInstallModel) {
      return { ok: false, error: 'voiceInstallModel unavailable' }
    }
    if (onReadyAutoStart) {
      autoStartPendingConsumer = onReadyAutoStart
    }
    sharedInstallError.value = ''
    sharedStatus.value = normalizeVoiceStatusPayload({
      ...sharedStatus.value,
      installing: true,
      state: 'downloading',
    })
    if (!sharedInstallProgress.value) {
      sharedInstallProgress.value = {
        percent: 0,
        transferredBytes: 0,
        totalBytes: sharedStatus.value.expectedDownloadBytes || DEFAULT_DOWNLOAD_BYTES,
        speedBps: 0,
        currentFile: '',
      }
    }

    try {
      const res = await targetApi.voiceInstallModel()
      const patchObj = res && typeof res === 'object' ? res : {}
      const resolvedInstalled = patchObj.modelInstalled !== undefined
        ? Boolean(patchObj.modelInstalled)
        : (patchObj.installed !== undefined ? Boolean(patchObj.installed) : Boolean(res?.ok))
      const normalized = normalizeVoiceStatusPayload({
        ...sharedStatus.value,
        ...patchObj,
        installed: resolvedInstalled,
        modelInstalled: resolvedInstalled,
        installing: false,
      })
      sharedStatus.value = normalized
      sharedInstallProgress.value = null

      if (res?.ok && normalized.modelInstalled) {
        const autoStartFn = autoStartPendingConsumer
        autoStartPendingConsumer = null
        if (typeof autoStartFn === 'function') {
          await autoStartFn()
        }
      } else {
        autoStartPendingConsumer = null
        if (!res?.cancelled && res?.error) {
          sharedInstallError.value = String(res.error)
        }
      }
      return res
    } catch (err) {
      autoStartPendingConsumer = null
      sharedInstallProgress.value = null
      const msg = err?.message || String(err)
      sharedInstallError.value = msg
      sharedStatus.value = normalizeVoiceStatusPayload({
        ...sharedStatus.value,
        installing: false,
      })
      return { ok: false, error: msg }
    }
  }

  async function cancelInstall() {
    autoStartPendingConsumer = null
    const targetApi = getElectronApi(customApi)
    try {
      const res = await targetApi?.voiceCancelInstall?.()
      sharedInstallProgress.value = null
      sharedStatus.value = normalizeVoiceStatusPayload({
        ...sharedStatus.value,
        installing: false,
      })
      return res
    } catch (_) {
      return { ok: false }
    }
  }

  async function removeModel() {
    autoStartPendingConsumer = null
    const targetApi = getElectronApi(customApi)
    try {
      const res = await targetApi?.voiceRemoveModel?.()
      sharedInstallProgress.value = null
      sharedInstallError.value = ''
      sharedStatus.value = normalizeVoiceStatusPayload({
        ...sharedStatus.value,
        ...(res && typeof res === 'object' ? res : {}),
        installed: false,
        modelInstalled: false,
        installing: false,
        workerState: 'hibernated',
        workerReady: false,
      })
      await refreshSharedVoiceStatus(targetApi, { force: true })
      return res
    } catch (err) {
      return { ok: false, error: err?.message || String(err) }
    }
  }

  function triggerWarmup(nowFn = defaultNow) {
    if (!sharedStatus.value.modelInstalled || sharedStatus.value.installing) return
    if (sharedStatus.value.workerState === 'ready') return
    const now = nowFn()
    if (lastWarmupAt > 0 && now - lastWarmupAt < WARMUP_THROTTLE_MS) return
    lastWarmupAt = now
    const targetApi = getElectronApi(customApi)
    void targetApi?.voiceWarmup?.()?.then?.((res) => {
      if (res?.ready) {
        sharedStatus.value = normalizeVoiceStatusPayload({
          ...sharedStatus.value,
          workerState: 'ready',
          workerReady: true,
        })
      }
    })?.catch?.(() => {})
  }

  return {
    status: sharedStatus,
    isInstalling,
    modelInstalled,
    installProgress: sharedInstallProgress,
    installError: sharedInstallError,
    refreshStatus: (opts) => refreshSharedVoiceStatus(getElectronApi(customApi), opts),
    installModel,
    cancelInstall,
    removeModel,
    triggerWarmup,
  }
}

// ─── Global Singleton Shortcut Coordinator (`Alt+V` Tap vs Hold) ─────────────

const registeredInstances = new Set()
let globalListenersAttached = false
let globalListenerWindow = null
let unregisterStoreAction = null
let activeShortcutPress = null

function parseComboSpec(comboStr) {
  if (!comboStr || typeof comboStr !== 'string') return null
  const parts = comboStr.split('+').map(s => s.trim()).filter(Boolean)
  if (!parts.length) return null
  const mods = {
    ctrl: false,
    alt: false,
    shift: false,
    meta: false,
  }
  let mainKey = ''
  for (const p of parts) {
    const lower = p.toLowerCase()
    if (lower === 'ctrl' || lower === 'control') mods.ctrl = true
    else if (lower === 'alt' || lower === 'option') mods.alt = true
    else if (lower === 'shift') mods.shift = true
    else if (lower === 'meta' || lower === 'cmd' || lower === 'command') mods.meta = true
    else mainKey = p
  }
  if (!mainKey) return null
  const mainUpper = mainKey.length === 1 ? mainKey.toUpperCase() : mainKey
  let expectedCode = ''
  if (/^[A-Z]$/.test(mainUpper)) expectedCode = `Key${mainUpper}`
  else if (/^[0-9]$/.test(mainUpper)) expectedCode = `Digit${mainUpper}`
  return {
    raw: comboStr,
    mods,
    mainKey,
    mainUpper,
    expectedCode,
  }
}

export function doesEventMatchShortcutCombo(event, comboStr) {
  const spec = parseComboSpec(comboStr)
  if (!spec || !event) return false
  if (Boolean(event.ctrlKey) !== spec.mods.ctrl) return false
  if (Boolean(event.altKey) !== spec.mods.alt) return false
  if (Boolean(event.shiftKey) !== spec.mods.shift) return false
  if (Boolean(event.metaKey) !== spec.mods.meta) return false

  const rawKey = String(event.key || '')
  const rawCode = String(event.code || '')
  if (['Control', 'Alt', 'Shift', 'Meta'].includes(rawKey)) return false

  if (spec.mainUpper.length === 1) {
    if (rawKey.length === 1 && rawKey.toUpperCase() === spec.mainUpper) return true
    if (spec.expectedCode && rawCode === spec.expectedCode) return true
    return false
  }
  return rawKey.toLowerCase() === spec.mainKey.toLowerCase() || rawCode.toLowerCase() === spec.mainKey.toLowerCase()
}

function didEventReleaseActiveCombo(event, spec) {
  if (!spec || !event) return true
  const rawKey = String(event.key || '')
  const rawCode = String(event.code || '')

  if (spec.mods.ctrl && (rawKey === 'Control' || rawCode.startsWith('Control') || event.ctrlKey === false)) return true
  if (spec.mods.alt && (rawKey === 'Alt' || rawCode.startsWith('Alt') || event.altKey === false)) return true
  if (spec.mods.shift && (rawKey === 'Shift' || rawCode.startsWith('Shift') || event.shiftKey === false)) return true
  if (spec.mods.meta && (rawKey === 'Meta' || rawCode.startsWith('Meta') || event.metaKey === false)) return true

  if (spec.mainUpper.length === 1) {
    if (rawKey.length === 1 && rawKey.toUpperCase() === spec.mainUpper) return true
    if (spec.expectedCode && rawCode === spec.expectedCode) return true
    return false
  }
  return rawKey.toLowerCase() === spec.mainKey.toLowerCase() || rawCode.toLowerCase() === spec.mainKey.toLowerCase()
}

function isElementActuallyVisible(el) {
  if (!el) return true
  if (typeof HTMLElement !== 'undefined' && el instanceof HTMLElement) {
    if (!el.isConnected) return false
    if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
      const style = window.getComputedStyle(el)
      if (style.display === 'none' || style.visibility === 'hidden') return false
    }
    if (typeof el.getClientRects === 'function' && el.getClientRects().length === 0) {
      return false
    }
  }
  return true
}

function isModalBlockingVoiceShortcut(doc = typeof document !== 'undefined' ? document : null) {
  if (!doc || typeof doc.querySelector !== 'function') return false
  const check = (sel) => doc.querySelector(`${sel}:not([style*="display: none"]):not([style*="display:none"])`)
  return Boolean(
    check('.el-dialog__wrapper')
    || check('.el-drawer__wrapper')
    || check('.el-message-box__wrapper')
    || doc.querySelector('.git-drawer-overlay')
    || doc.querySelector('.shared-settings-overlay'),
  )
}

function pickTargetVoiceInstance() {
  // 1. Any currently listening instance always owns the shortcut (to stop cleanly)
  for (const inst of registeredInstances) {
    if (inst.isListening.value || inst.isStarting()) return inst
  }

  const doc = typeof document !== 'undefined' ? document : null
  const activeEl = doc?.activeElement || null

  const eligible = []
  for (const inst of registeredInstances) {
    if (!inst.isEligible()) continue
    const el = inst.getTextarea()
    if (activeEl && el && activeEl === el) {
      return inst
    }
    eligible.push(inst)
  }

  if (!eligible.length) return null

  eligible.sort((a, b) => {
    const focusDiff = (b.getLastFocusAt() || 0) - (a.getLastFocusAt() || 0)
    if (focusDiff !== 0) return focusDiff
    return (b.priority || 0) - (a.priority || 0)
  })
  return eligible[0]
}

function resolveCurrentVoiceShortcutKeys(fallbackInstance = null) {
  if (fallbackInstance?.getShortcutKeys) {
    const custom = fallbackInstance.getShortcutKeys()
    if (custom !== undefined) return custom
  }
  try {
    if (getActivePinia()) {
      const store = useShortcutStore()
      const entry = store.resolvedShortcuts?.['voice.dictation']
      return entry ? entry.keys : null
    }
  } catch (_) {}
  return DEFAULT_SHORTCUTS['voice.dictation']?.keys || 'Alt+V'
}

export function handleGlobalVoiceShortcutKeydown(event) {
  if (!event || event.__mcVoiceShortcutHandled) return false
  if (typeof window !== 'undefined' && window.__mc_recording_shortcut) return false
  if (event.isComposing) return false
  if (isModalBlockingVoiceShortcut()) return false

  const target = pickTargetVoiceInstance()
  if (!target) return false

  const comboStr = resolveCurrentVoiceShortcutKeys(target)
  if (!comboStr) return false
  if (!doesEventMatchShortcutCombo(event, comboStr)) return false

  event.__mcVoiceShortcutHandled = true
  event.preventDefault?.()
  event.stopPropagation?.()

  // Ignore OS key auto-repeat while holding push-to-talk
  if (event.repeat) return true

  // Already in dictation -> immediate stop & finalize
  if (target.isListening.value || target.isStarting()) {
    activeShortcutPress = null
    void target.flushAndStop('shortcut-toggle')
    return true
  }

  const now = target.now()
  activeShortcutPress = {
    target,
    pressDownAt: now,
    spec: parseComboSpec(comboStr),
  }
  target.handleShortcutPressStart(now)
  return true
}

export function handleGlobalVoiceShortcutKeyup(event) {
  if (!activeShortcutPress) return false
  const { target, pressDownAt, spec } = activeShortcutPress
  if (!didEventReleaseActiveCombo(event, spec)) return false

  activeShortcutPress = null
  const now = target.now()
  const heldMs = Math.max(0, now - pressDownAt)
  target.handleShortcutPressRelease(heldMs)
  return true
}

function handleGlobalWindowBlur() {
  if (!activeShortcutPress) return
  const { target, pressDownAt } = activeShortcutPress
  activeShortcutPress = null
  const heldMs = Math.max(0, target.now() - pressDownAt)
  if (heldMs >= PTT_HOLD_THRESHOLD_MS) {
    target.handleShortcutPressRelease(heldMs)
  } else {
    target.markShortcutReleasedToContinuous()
  }
}

function syncGlobalShortcutListeners() {
  const win = typeof window !== 'undefined' ? window : null
  if (registeredInstances.size > 0 && !globalListenersAttached && win?.addEventListener) {
    globalListenersAttached = true
    globalListenerWindow = win
    win.addEventListener('keydown', handleGlobalVoiceShortcutKeydown, true)
    win.addEventListener('keyup', handleGlobalVoiceShortcutKeyup, true)
    win.addEventListener('blur', handleGlobalWindowBlur)

    try {
      if (getActivePinia()) {
        const store = useShortcutStore()
        unregisterStoreAction = store.register(
          'voice.dictation',
          (ev) => handleGlobalVoiceShortcutKeydown(ev),
          {
            priority: 60,
            enabled: () => Boolean(pickTargetVoiceInstance()),
          },
        )
      }
    } catch (_) {}
  } else if (registeredInstances.size === 0 && globalListenersAttached) {
    if (globalListenerWindow?.removeEventListener) {
      globalListenerWindow.removeEventListener('keydown', handleGlobalVoiceShortcutKeydown, true)
      globalListenerWindow.removeEventListener('keyup', handleGlobalVoiceShortcutKeyup, true)
      globalListenerWindow.removeEventListener('blur', handleGlobalWindowBlur)
    }
    if (typeof unregisterStoreAction === 'function') {
      try { unregisterStoreAction() } catch (_) {}
    }
    unregisterStoreAction = null
    globalListenersAttached = false
    globalListenerWindow = null
    activeShortcutPress = null
  }
}

// ─── Main Composable: `useVoiceDictation` ────────────────────────────────────

let sessionSeq = 0

/**
 * Shared local offline streaming voice dictation composable.
 *
 * Compatible with both uncontrolled DOM `<textarea>` (`CliAgentPanelShell.vue`)
 * and `v-model` `<textarea>` (`SideAskComposer.vue` / `InputArea.vue`).
 */
export function useVoiceDictation(options = {}) {
  const {
    getTextarea = () => options.textareaRef?.value || null,
    getText = () => getTextarea()?.value || '',
    setText = (val) => {
      const el = getTextarea()
      if (el) el.value = val
    },
    getScopeKey = null,
    onCommitScopeDraft = null,
    onAutoSend = null,
    isDisabled = () => false,
    isActive = () => true,
    priority = 10,
    now = defaultNow,
    electronAPI: customElectronApi = null,
    mediaDevices: customMediaDevices = null,
    createAudioContext = null,
    getAutoSend: customGetAutoSend = null,
    getSilenceTimeoutMs: customGetSilenceTimeoutMs = null,
    getVadThreshold: customGetVadThreshold = null,
    getVadPauseMs: customGetVadPauseMs = null,
    getDeviceId: customGetDeviceId = null,
    getShortcutKeys = undefined,
    autoMount = true,
  } = options

  const engine = useVoiceEngineState(customElectronApi)
  const splicer = createVoiceCursorSplicer({ getTextarea, getText, setText })

  let appPrefsStore = null
  let shortcutStore = null
  try {
    if (getActivePinia()) {
      appPrefsStore = useAppPreferencesStore()
      shortcutStore = useShortcutStore()
    }
  } catch (_) {}

  const isListening = ref(false)
  const speaking = ref(false)
  const rms = ref(0)
  const silenceCountdownRatio = ref(0)
  const downloadPopoverOpen = ref(false)
  const permissionDenied = ref(false)
  const lastError = ref('')
  const dictationMode = ref('continuous') // 'continuous' | 'ptt'

  const shortcutLabel = computed(() => {
    if (typeof getShortcutKeys === 'function') {
      return getShortcutKeys() || ''
    }
    if (shortcutStore) {
      return shortcutStore.resolvedShortcuts?.['voice.dictation']?.keys || ''
    }
    return DEFAULT_SHORTCUTS['voice.dictation']?.keys || 'Alt+V'
  })

  function resolveAutoSendEnabled() {
    if (typeof customGetAutoSend === 'function') {
      return Boolean(customGetAutoSend())
    }
    if (appPrefsStore) {
      return Boolean(appPrefsStore.voiceAutoSend ?? DEFAULT_APP_PREFERENCES.voiceAutoSend)
    }
    return Boolean(getLiveAppPreferences().voiceAutoSend ?? DEFAULT_APP_PREFERENCES.voiceAutoSend)
  }

  function resolveSilenceTimeoutMs() {
    if (typeof customGetSilenceTimeoutMs === 'function') {
      return Number(customGetSilenceTimeoutMs())
    }
    if (appPrefsStore) {
      return Number(appPrefsStore.voiceSilenceTimeoutMs ?? DEFAULT_APP_PREFERENCES.voiceSilenceTimeoutMs)
    }
    return Number(getLiveAppPreferences().voiceSilenceTimeoutMs ?? DEFAULT_APP_PREFERENCES.voiceSilenceTimeoutMs)
  }

  function resolveVadThreshold() {
    if (typeof customGetVadThreshold === 'function') {
      return Number(customGetVadThreshold())
    }
    if (appPrefsStore) {
      return Number(appPrefsStore.voiceVadThreshold ?? DEFAULT_APP_PREFERENCES.voiceVadThreshold)
    }
    return Number(getLiveAppPreferences().voiceVadThreshold ?? DEFAULT_APP_PREFERENCES.voiceVadThreshold)
  }

  function resolveVadPauseMs() {
    if (typeof customGetVadPauseMs === 'function') {
      return Number(customGetVadPauseMs())
    }
    if (appPrefsStore) {
      return Number(appPrefsStore.voiceVadPauseMs ?? DEFAULT_APP_PREFERENCES.voiceVadPauseMs)
    }
    return Number(getLiveAppPreferences().voiceVadPauseMs ?? DEFAULT_APP_PREFERENCES.voiceVadPauseMs)
  }

  const autoSendEnabled = computed(() => resolveAutoSendEnabled())
  const silenceTimeoutMs = computed(() => resolveSilenceTimeoutMs())

  function resolvePreferredDeviceId() {
    if (typeof customGetDeviceId === 'function') {
      return String(customGetDeviceId() || '').trim()
    }
    if (appPrefsStore) return String(appPrefsStore.voiceDeviceId || '').trim()
    return String(getLiveAppPreferences().voiceDeviceId || '').trim()
  }

  function readCurrentScopeKey() {
    return typeof getScopeKey === 'function' ? String(getScopeKey() ?? '') : '__default__'
  }

  // Per-session mutable runtime state
  let activeSession = null
  let startingSessionPromise = null
  let unbindSessionVoiceEvent = null
  let silenceIntervalId = null
  let lastFocusAt = 0
  let workletFlushSeq = 0

  function clearSilenceInterval() {
    if (silenceIntervalId !== null) {
      clearInterval(silenceIntervalId)
      silenceIntervalId = null
    }
    silenceCountdownRatio.value = 0
  }

  function startSilenceInterval() {
    clearSilenceInterval()
    silenceIntervalId = setInterval(() => {
      tickSilenceTimer()
    }, SILENCE_TICK_INTERVAL_MS)
  }

  function tickSilenceTimer(explicitNowMs) {
    const session = activeSession
    if (!session || session.stopping || !isListening.value) {
      silenceCountdownRatio.value = 0
      return
    }
    // Hold-to-talk or physically held shortcut key never auto-stops on silence
    if (session.shortcutHeld || dictationMode.value === 'ptt') {
      silenceCountdownRatio.value = 0
      return
    }
    const timeoutMs = resolveSilenceTimeoutMs()
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      silenceCountdownRatio.value = 0
      return
    }
    if (speaking.value) {
      session.silenceStartedAt = null
      silenceCountdownRatio.value = 0
      return
    }

    const currentNow = typeof explicitNowMs === 'number' ? explicitNowMs : now()
    if (session.silenceStartedAt === null) {
      session.silenceStartedAt = currentNow
    }
    const effectiveLimitMs = session.hasSpoken
      ? timeoutMs
      : Math.max(timeoutMs, SILENCE_STAGE1_MIN_MS)
    const elapsedMs = Math.max(0, currentNow - session.silenceStartedAt)
    const remainingMs = effectiveLimitMs - elapsedMs

    if (remainingMs <= 0) {
      silenceCountdownRatio.value = 0
      void flushAndStop('silence-timeout')
      return
    }

    if (remainingMs <= SILENCE_RING_WINDOW_MS) {
      silenceCountdownRatio.value = Number((remainingMs / SILENCE_RING_WINDOW_MS).toFixed(4))
    } else {
      silenceCountdownRatio.value = 0
    }
  }

  async function flushWorkletBuffer(session, timeoutMs = WORKLET_FLUSH_TIMEOUT_MS) {
    const node = session?.workletNode
    if (!node?.port || typeof node.port.postMessage !== 'function') return
    const reqId = `wf_${++workletFlushSeq}`
    await new Promise((resolve) => {
      let settled = false
      const done = () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        session.pendingWorkletFlushResolvers.delete(reqId)
        resolve()
      }
      const timer = setTimeout(done, timeoutMs)
      session.pendingWorkletFlushResolvers.set(reqId, done)
      try {
        node.port.postMessage({ type: 'flush', reqId })
      } catch (_) {
        done()
      }
    })
  }

  function stopAudioHardwareSync(session) {
    if (!session || session.hardwareStopped) return
    session.hardwareStopped = true

    if (session.workletNode) {
      try {
        session.workletNode.port.onmessage = null
        session.workletNode.disconnect()
      } catch (_) {}
      session.workletNode = null
    }
    if (session.sourceNode) {
      try { session.sourceNode.disconnect() } catch (_) {}
      session.sourceNode = null
    }
    if (session.muteGainNode) {
      try { session.muteGainNode.disconnect() } catch (_) {}
      session.muteGainNode = null
    }
    if (session.mediaStream) {
      try {
        for (const track of session.mediaStream.getTracks?.() || []) {
          track.stop()
        }
      } catch (_) {}
      session.mediaStream = null
    }
    if (session.audioContext) {
      const ctx = session.audioContext
      session.audioContext = null
      try {
        if (ctx.state !== 'closed') {
          void ctx.close()?.catch?.(() => {})
        }
      } catch (_) {}
    }
    if (session.blobUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      try { URL.revokeObjectURL(session.blobUrl) } catch (_) {}
      session.blobUrl = ''
    }
  }

  function canSessionMutateActiveInput(session) {
    if (!session || activeSession !== session) return false
    if (typeof getScopeKey === 'function' && readCurrentScopeKey() !== session.scopeKey) {
      return false
    }
    return true
  }

  function handleSessionVoiceEvent(payload) {
    const session = activeSession
    if (!session || !payload || typeof payload !== 'object') return
    if (payload.sessionId && payload.sessionId !== session.sessionId) return

    if (payload.type === 'vad') {
      rms.value = clamp(Number(payload.rms) || 0, 0, 1)
      const nowSpeaking = Boolean(payload.speaking)
      if (nowSpeaking) {
        session.hasSpoken = true
        session.silenceStartedAt = null
        silenceCountdownRatio.value = 0
      } else if (speaking.value && !nowSpeaking) {
        session.silenceStartedAt = now()
      }
      speaking.value = nowSpeaking
      return
    }

    if (payload.type === 'partial') {
      if (!canSessionMutateActiveInput(session) || session.stopping) return
      const text = typeof payload.text === 'string' ? payload.text : ''
      if (text.trim().length > 0) {
        session.recognizedSpeech = true
      }
      if (text) {
        session.hasSpoken = true
        session.silenceStartedAt = null
        silenceCountdownRatio.value = 0
      }
      splicer.applyPartial(text, payload.utteranceId ?? null)
      return
    }

    if (payload.type === 'final') {
      if (!canSessionMutateActiveInput(session)) return
      const text = typeof payload.text === 'string' ? payload.text : ''
      if (text.trim().length > 0) {
        session.recognizedSpeech = true
      }
      if (text) {
        session.hasSpoken = true
        session.unflushedFinals.push(text)
        splicer.applyFinal(text, payload.utteranceId ?? null)
      } else {
        splicer.applyPartial('', payload.utteranceId ?? null)
      }
      if (!speaking.value && session.silenceStartedAt === null) {
        session.silenceStartedAt = now()
      }
      return
    }

    if (payload.type === 'error' && payload.fatal) {
      lastError.value = String(payload.message || 'Voice engine error')
      void flushAndStop('worker-error', { skipFlush: true })
      return
    }

    if (payload.type === 'stopped' && !session.stopping) {
      stopAudioHardwareSync(session)
      cleanupSessionState(session)
    }
  }

  function reconcileFlushResponse(session, flushRes) {
    if (!canSessionMutateActiveInput(session)) return
    const res = flushRes && typeof flushRes === 'object' ? flushRes : {}
    const flushedTail = typeof res.flushedText === 'string' ? res.flushedText.trim() : ''
    const combinedFinal = typeof res.finalText === 'string' ? res.finalText.trim() : ''
    if (flushedTail.length > 0 || combinedFinal.length > 0) {
      session.recognizedSpeech = true
    }
    const splicerState = splicer.getState()

    if (splicerState.hasActivePartial) {
      if (flushedTail) {
        splicer.applyFinal(flushedTail)
      } else if (combinedFinal && session.unflushedFinals.length === 0) {
        splicer.applyFinal(combinedFinal)
      } else {
        splicer.commitPendingPartial()
      }
    } else if (session.unflushedFinals.length === 0) {
      const fallbackText = flushedTail || combinedFinal
      if (fallbackText) {
        splicer.applyFinal(fallbackText)
      }
    } else if (flushedTail) {
      const alreadyJoined = joinRecognizedSegments(session.unflushedFinals)
      const lastFinal = session.unflushedFinals[session.unflushedFinals.length - 1]
      if (combinedFinal && combinedFinal !== alreadyJoined && flushedTail !== lastFinal) {
        splicer.applyFinal(flushedTail)
      }
    }
    session.unflushedFinals = []
  }

  function cleanupSessionState(session) {
    if (activeSession !== session) return
    activeSession = null
    clearSilenceInterval()
    isListening.value = false
    speaking.value = false
    rms.value = 0
    dictationMode.value = 'continuous'
    splicer.reset()
  }

  async function acquireMediaStream() {
    const devices = customMediaDevices
      || (typeof navigator !== 'undefined' ? navigator.mediaDevices : null)
    if (!devices || typeof devices.getUserMedia !== 'function') {
      throw new Error('Microphone capture is not available in this environment')
    }

    const baseAudio = {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    }
    const preferredId = resolvePreferredDeviceId()

    if (preferredId) {
      try {
        return await devices.getUserMedia({
          audio: {
            ...baseAudio,
            deviceId: { exact: preferredId },
          },
        })
      } catch (err) {
        const errName = String(err?.name || '')
        const isPermissionErr = errName === 'NotAllowedError'
          || errName === 'PermissionDeniedError'
          || errName === 'SecurityError'
          || /permission|not allowed|denied/i.test(String(err?.message || ''))
        if (isPermissionErr) throw err
        // Specified deviceId missing or disconnected -> fall back to system default mic
      }
    }

    return devices.getUserMedia({ audio: baseAudio })
  }

  async function setupAudioCapture(session, api) {
    const stream = await acquireMediaStream()
    if (session.abortedBeforeReady || activeSession !== session) {
      for (const t of stream.getTracks?.() || []) t.stop()
      return false
    }
    session.mediaStream = stream

    const AudioCtxCtor = createAudioContext
      ? null
      : (typeof window !== 'undefined' ? (window.AudioContext || window.webkitAudioContext) : globalThis.AudioContext)

    const ctx = createAudioContext
      ? await createAudioContext()
      : (AudioCtxCtor ? new AudioCtxCtor() : null)

    if (!ctx) {
      return true
    }
    session.audioContext = ctx

    if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
      await ctx.resume()
    }

    if (ctx.audioWorklet && typeof ctx.audioWorklet.addModule === 'function') {
      let blobUrl = ''
      if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && typeof Blob !== 'undefined') {
        blobUrl = URL.createObjectURL(new Blob([PCM_16K_WORKLET_SOURCE], { type: 'application/javascript' }))
        session.blobUrl = blobUrl
      }
      try {
        await ctx.audioWorklet.addModule(blobUrl || 'data:application/javascript,' + encodeURIComponent(PCM_16K_WORKLET_SOURCE))
      } finally {
        if (blobUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
          try { URL.revokeObjectURL(blobUrl) } catch (_) {}
          session.blobUrl = ''
        }
      }

      if (session.abortedBeforeReady || activeSession !== session) {
        stopAudioHardwareSync(session)
        return false
      }

      const WorkletNodeCtor = typeof AudioWorkletNode !== 'undefined'
        ? AudioWorkletNode
        : ctx.AudioWorkletNode
      const workletNode = WorkletNodeCtor
        ? new WorkletNodeCtor(ctx, 'pcm-16k-worklet')
        : ctx.createAudioWorkletNode?.('pcm-16k-worklet')

      if (workletNode) {
        session.workletNode = workletNode
        workletNode.port.onmessage = (ev) => {
          const data = ev?.data
          if (!data) return
          if (data.type === 'worklet_flushed' && data.reqId) {
            const resolver = session.pendingWorkletFlushResolvers.get(data.reqId)
            if (resolver) resolver()
            return
          }
          if (session.hardwareStopped || activeSession !== session) return
          const samples = data instanceof Float32Array ? data : (data.samples || null)
          if (samples && samples.length > 0) {
            api?.voicePushAudio?.({ sessionId: session.sessionId, samples })
          }
        }

        const sourceNode = ctx.createMediaStreamSource(stream)
        session.sourceNode = sourceNode
        sourceNode.connect(workletNode)

        if (typeof ctx.createGain === 'function' && ctx.destination) {
          const zeroGain = ctx.createGain()
          zeroGain.gain.value = 0
          workletNode.connect(zeroGain)
          zeroGain.connect(ctx.destination)
          session.muteGainNode = zeroGain
        }
      }
    }

    return true
  }

  async function preemptOtherActiveInstances() {
    const tasks = []
    for (const inst of registeredInstances) {
      if (inst !== instanceRecord && (inst.isListening.value || inst.isStarting())) {
        tasks.push(inst.flushAndStop('preempted'))
      }
    }
    if (tasks.length) {
      await Promise.allSettled(tasks)
    }
  }

  async function startListening({ mode = 'continuous', shortcutHeld = false, pressDownAt = null } = {}) {
    if (isDisabled()) return { ok: false, reason: 'disabled' }
    if (isListening.value && activeSession) return { ok: true, sessionId: activeSession.sessionId }
    if (startingSessionPromise) return startingSessionPromise

    const api = getElectronApi(customElectronApi)
    ensureSharedVoiceIpcListeners(api)

    if (!engine.modelInstalled.value && !engine.isInstalling.value) {
      await engine.refreshStatus({ force: !sharedStatusHydrated })
    }
    if (!engine.modelInstalled.value) {
      downloadPopoverOpen.value = true
      return { ok: false, code: 'MODEL_NOT_INSTALLED' }
    }

    startingSessionPromise = (async () => {
      await preemptOtherActiveInstances()

      permissionDenied.value = false
      lastError.value = ''
      downloadPopoverOpen.value = false

      if (!unbindSessionVoiceEvent && typeof api?.onVoiceEvent === 'function') {
        unbindSessionVoiceEvent = api.onVoiceEvent(handleSessionVoiceEvent)
      }

      const sessionId = `voice-${Date.now()}-${++sessionSeq}`
      const startTs = typeof pressDownAt === 'number' ? pressDownAt : now()
      const session = {
        sessionId,
        scopeKey: readCurrentScopeKey(),
        startedAt: startTs,
        silenceStartedAt: startTs,
        hasSpoken: false,
        recognizedSpeech: false,
        shortcutHeld: Boolean(shortcutHeld),
        stopping: false,
        abortedBeforeReady: false,
        hardwareStopped: false,
        unflushedFinals: [],
        pendingWorkletFlushResolvers: new Map(),
        mediaStream: null,
        audioContext: null,
        sourceNode: null,
        workletNode: null,
        muteGainNode: null,
        blobUrl: '',
      }

      activeSession = session
      dictationMode.value = mode
      isListening.value = true
      speaking.value = false
      rms.value = 0
      silenceCountdownRatio.value = 0

      const el = getTextarea()
      if (el && typeof el.focus === 'function') {
        try { el.focus() } catch (_) {}
      }
      splicer.beginSession()

      try {
        const vadConfig = {
          threshold: resolveVadThreshold(),
          minSilenceDurationMs: resolveVadPauseMs(),
        }
        const ipcRes = await api?.voiceStartSession?.({ sessionId, vadConfig })
        if (ipcRes && ipcRes.ok === false) {
          if (ipcRes.code === 'MODEL_NOT_INSTALLED') {
            sharedStatus.value = normalizeVoiceStatusPayload({
              ...sharedStatus.value,
              installed: false,
              modelInstalled: false,
            })
            downloadPopoverOpen.value = true
          } else {
            lastError.value = String(ipcRes.error || 'Failed to start voice session')
          }
          stopAudioHardwareSync(session)
          cleanupSessionState(session)
          return ipcRes
        }

        if (session.abortedBeforeReady || activeSession !== session) {
          void api?.voiceStopSession?.({ sessionId, flush: false, reason: 'cancelled-during-start' })
          stopAudioHardwareSync(session)
          cleanupSessionState(session)
          return { ok: false, reason: 'aborted' }
        }

        const hwReady = await setupAudioCapture(session, api)
        if (!hwReady || session.abortedBeforeReady || activeSession !== session) {
          void api?.voiceStopSession?.({ sessionId, flush: false, reason: 'cancelled-during-start' })
          stopAudioHardwareSync(session)
          cleanupSessionState(session)
          return { ok: false, reason: 'aborted' }
        }

        startSilenceInterval()

        // If shortcut was already released while getUserMedia was resolving:
        if (session.pendingImmediateReleaseReason) {
          const releaseReason = session.pendingImmediateReleaseReason
          void flushAndStop(releaseReason)
        }

        return { ok: true, sessionId }
      } catch (err) {
        const errName = String(err?.name || '')
        const isPermDenied = errName === 'NotAllowedError'
          || errName === 'PermissionDeniedError'
          || errName === 'SecurityError'
          || /permission|not allowed|denied/i.test(String(err?.message || ''))
        if (isPermDenied) {
          permissionDenied.value = true
          downloadPopoverOpen.value = true
        }
        lastError.value = err?.message || String(err)
        void api?.voiceStopSession?.({ sessionId, flush: false, reason: 'capture-error' })
        stopAudioHardwareSync(session)
        cleanupSessionState(session)
        return { ok: false, permissionDenied: isPermDenied, error: lastError.value }
      } finally {
        startingSessionPromise = null
      }
    })()

    return startingSessionPromise
  }

  async function flushAndStop(reason = 'manual', { skipFlush = false } = {}) {
    const session = activeSession
    if (!session) return getText()
    if (session.stopPromise) return session.stopPromise

    session.stopping = true
    session.abortedBeforeReady = true
    clearSilenceInterval()

    session.stopPromise = (async () => {
      const api = getElectronApi(customElectronApi)
      let canMutate = false
      try {
        if (!skipFlush) {
          await flushWorkletBuffer(session)
        }
        stopAudioHardwareSync(session)

        if (api?.voiceStopSession) {
          const res = await api.voiceStopSession({
            sessionId: session.sessionId,
            flush: !skipFlush,
            reason,
          })
          if (!skipFlush && canSessionMutateActiveInput(session)) {
            await Promise.resolve()
            reconcileFlushResponse(session, res)
          }
        } else if (!skipFlush && canSessionMutateActiveInput(session)) {
          splicer.commitPendingPartial()
        }
      } catch (_) {
        if (canSessionMutateActiveInput(session)) {
          splicer.commitPendingPartial()
        }
      } finally {
        canMutate = canSessionMutateActiveInput(session)
        stopAudioHardwareSync(session)
        cleanupSessionState(session)
      }

      const finalText = String(getText?.() ?? '')
      const hadRecognizedSpeech = Boolean(session.recognizedSpeech)
      if (
        typeof onAutoSend === 'function'
        && reason === 'silence-timeout'
        && resolveAutoSendEnabled() === true
        && hadRecognizedSpeech === true
        && canMutate
        && finalText.trim().length > 0
      ) {
        onAutoSend(finalText)
      }

      return finalText
    })()

    return session.stopPromise
  }

  /**
   * Direct send while recording: flushes remaining AudioWorklet samples,
   * awaits `voiceFlushSession` (bounded by 800ms safety timeout), writes the
   * finalized tail into the composer, and stops the microphone cleanly.
   */
  async function flushBeforeSend() {
    if (startingSessionPromise && !activeSession) {
      try { await startingSessionPromise } catch (_) {}
    }
    const session = activeSession
    if (!session) return getText()
    if (session.stopPromise) return session.stopPromise

    session.stopping = true
    session.abortedBeforeReady = true
    clearSilenceInterval()

    session.stopPromise = (async () => {
      const api = getElectronApi(customElectronApi)
      try {
        await flushWorkletBuffer(session)
        stopAudioHardwareSync(session)

        if (api?.voiceFlushSession) {
          let timeoutTimer = null
          const flushRes = await Promise.race([
            Promise.resolve(api.voiceFlushSession({ sessionId: session.sessionId })),
            new Promise((resolve) => {
              timeoutTimer = setTimeout(() => resolve({ timedOut: true }), FLUSH_BEFORE_SEND_TIMEOUT_MS)
            }),
          ])
          if (timeoutTimer) clearTimeout(timeoutTimer)

          await Promise.resolve()
          if (flushRes?.timedOut) {
            splicer.commitPendingPartial()
          } else {
            reconcileFlushResponse(session, flushRes)
          }
        } else {
          splicer.commitPendingPartial()
        }

        void api?.voiceStopSession?.({
          sessionId: session.sessionId,
          flush: false,
          reason: 'send',
        })?.catch?.(() => {})
      } catch (_) {
        splicer.commitPendingPartial()
      } finally {
        stopAudioHardwareSync(session)
        cleanupSessionState(session)
      }
      return getText()
    })()

    return session.stopPromise
  }

  /**
   * Synchronous anti-crosstalk teardown before tab / project / scope switch or unmount.
   * Immediately cuts microphone hardware and locks out late async IPC events from
   * writing into the newly activated session.
   */
  function flushAndStopOnScopeChange(explicitOriginScopeKey = undefined) {
    const session = activeSession
    if (!session) return
    const targetScope = explicitOriginScopeKey !== undefined ? explicitOriginScopeKey : session.scopeKey
    const committedText = splicer.commitPendingPartial()

    session.stopping = true
    session.abortedBeforeReady = true
    stopAudioHardwareSync(session)
    cleanupSessionState(session)

    if (typeof onCommitScopeDraft === 'function') {
      try { onCommitScopeDraft(targetScope, committedText) } catch (_) {}
    }

    const api = getElectronApi(customElectronApi)
    void api?.voiceStopSession?.({
      sessionId: session.sessionId,
      flush: false,
      reason: 'scope-change',
    })?.catch?.(() => {})
  }

  async function toggleDictation() {
    if (isDisabled()) return
    if (engine.isInstalling.value) {
      downloadPopoverOpen.value = !downloadPopoverOpen.value
      return
    }
    if (isListening.value || activeSession) {
      await flushAndStop('manual')
      return
    }
    if (!engine.modelInstalled.value && !engine.isInstalling.value) {
      await engine.refreshStatus({ force: !sharedStatusHydrated })
    }
    if (!engine.modelInstalled.value) {
      permissionDenied.value = false
      downloadPopoverOpen.value = !downloadPopoverOpen.value
      return
    }
    await startListening({ mode: 'continuous' })
  }

  async function startDownloadAndAutoListen() {
    return engine.installModel({
      onReadyAutoStart: async () => {
        downloadPopoverOpen.value = false
        if (!isDisabled()) {
          await startListening({ mode: 'continuous' })
        }
      },
    })
  }

  function openSystemMicrophoneSettings() {
    const api = getElectronApi(customElectronApi)
    api?.openSystemSettings?.()
  }

  // ── Shortcut Dual-Mode (`< 300ms` Tap Continuous / `>= 300ms` Hold PTT) ──

  function handleShortcutPressStart(pressDownAt = now()) {
    void startListening({
      mode: 'continuous',
      shortcutHeld: true,
      pressDownAt,
    })
  }

  function markShortcutReleasedToContinuous() {
    if (!activeSession) return
    activeSession.shortcutHeld = false
    dictationMode.value = 'continuous'
    if (!speaking.value && activeSession.silenceStartedAt === null) {
      activeSession.silenceStartedAt = now()
    }
  }

  function handleShortcutPressRelease(heldDurationMs) {
    const session = activeSession
    if (!session) return
    session.shortcutHeld = false

    if (heldDurationMs >= PTT_HOLD_THRESHOLD_MS) {
      dictationMode.value = 'ptt'
      if (startingSessionPromise) {
        session.pendingImmediateReleaseReason = 'ptt-release'
      } else {
        void flushAndStop('ptt-release')
      }
    } else {
      dictationMode.value = 'continuous'
      if (!speaking.value) {
        session.silenceStartedAt = now()
      }
    }
  }

  // ── Textarea Focus & Escape Binding ──

  let boundTextarea = null
  function onTextareaFocus() {
    lastFocusAt = now()
  }
  function onTextareaKeydown(event) {
    if (!isListening.value || !event || event.defaultPrevented) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      void flushAndStop('manual')
    }
  }

  function bindTextareaEvents(el) {
    if (boundTextarea === el) return
    if (boundTextarea?.removeEventListener) {
      boundTextarea.removeEventListener('focus', onTextareaFocus)
      boundTextarea.removeEventListener('keydown', onTextareaKeydown)
    }
    boundTextarea = el || null
    if (boundTextarea?.addEventListener) {
      boundTextarea.addEventListener('focus', onTextareaFocus)
      boundTextarea.addEventListener('keydown', onTextareaKeydown)
    }
  }

  const instanceRecord = {
    priority,
    isListening,
    isStarting: () => Boolean(startingSessionPromise),
    isEligible: () => !isDisabled() && isActive() && isElementActuallyVisible(getTextarea()),
    getTextarea,
    getLastFocusAt: () => lastFocusAt,
    getShortcutKeys: typeof getShortcutKeys === 'function' ? getShortcutKeys : undefined,
    now,
    flushAndStop,
    handleShortcutPressStart,
    handleShortcutPressRelease,
    markShortcutReleasedToContinuous,
  }

  function registerCoordinator() {
    registeredInstances.add(instanceRecord)
    syncGlobalShortcutListeners()
    bindTextareaEvents(getTextarea())
    if (!sharedStatusHydrated) {
      void engine.refreshStatus()
    }
  }

  function dispose() {
    flushAndStopOnScopeChange()
    bindTextareaEvents(null)
    if (typeof unbindSessionVoiceEvent === 'function') {
      try { unbindSessionVoiceEvent() } catch (_) {}
      unbindSessionVoiceEvent = null
    }
    if (activeShortcutPress?.target === instanceRecord) {
      activeShortcutPress = null
    }
    registeredInstances.delete(instanceRecord)
    syncGlobalShortcutListeners()
  }

  const vm = getCurrentInstance()
  if (vm && autoMount) {
    onMounted(() => {
      registerCoordinator()
    })
    watch(
      () => getTextarea(),
      (el) => bindTextareaEvents(el),
      { flush: 'post' },
    )
    if (typeof getScopeKey === 'function') {
      watch(
        () => getScopeKey(),
        (nextKey, prevKey) => {
          if (nextKey !== prevKey && activeSession) {
            flushAndStopOnScopeChange(prevKey)
          }
        },
        { flush: 'sync' },
      )
    }
    onBeforeUnmount(() => {
      dispose()
    })
  } else if (autoMount) {
    registerCoordinator()
  }

  return {
    // Engine & install state
    status: engine.status,
    modelInstalled: engine.modelInstalled,
    isInstalling: engine.isInstalling,
    installProgress: engine.installProgress,
    installError: engine.installError,
    refreshStatus: engine.refreshStatus,
    triggerWarmup: () => engine.triggerWarmup(now),
    cancelDownload: engine.cancelInstall,
    startDownloadAndAutoListen,

    // Live dictation state
    isListening,
    speaking,
    rms,
    silenceCountdownRatio,
    dictationMode,
    autoSendEnabled,
    silenceTimeoutMs,
    downloadPopoverOpen,
    permissionDenied,
    lastError,
    shortcutLabel,

    // Lifecycle & actions
    startListening,
    stop: flushAndStop,
    flushAndStop,
    flushBeforeSend,
    flushAndStopOnScopeChange,
    toggleDictation,
    openSystemMicrophoneSettings,
    tickSilenceTimer,
    handleShortcutPressStart,
    handleShortcutPressRelease,
    registerCoordinator,
    dispose,
    splicer,
  }
}

export function _resetVoiceDictationGlobalsForTest() {
  for (const inst of [...registeredInstances]) {
    try { inst.flushAndStop('test-reset', { skipFlush: true }) } catch (_) {}
  }
  registeredInstances.clear()
  activeShortcutPress = null
  syncGlobalShortcutListeners()
  if (typeof unbindSharedProgress === 'function') {
    try { unbindSharedProgress() } catch (_) {}
    unbindSharedProgress = null
  }
  if (typeof unbindSharedEvents === 'function') {
    try { unbindSharedEvents() } catch (_) {}
    unbindSharedEvents = null
  }
  sharedStatus.value = normalizeVoiceStatusPayload({ installed: false })
  sharedInstallProgress.value = null
  sharedInstallError.value = ''
  sharedStatusHydrated = false
  sharedStatusPromise = null
  autoStartPendingConsumer = null
  lastWarmupAt = 0
}
