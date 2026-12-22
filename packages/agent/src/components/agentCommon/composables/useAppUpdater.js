import { ref } from 'vue'

const DEFAULT_MIN_CHECK_DISPLAY_MS = 380
const DEFAULT_CHECK_WATCHDOG_MS = 17000

/**
 * Format a timestamp into local HH:MM:SS for concise update-check confirmation.
 */
export function formatUpdateCheckTime(ts) {
  const n = Number(ts)
  if (!Number.isFinite(n) || n <= 0) return ''
  const d = new Date(n)
  if (Number.isNaN(d.getTime())) return ''
  const pad = (v) => String(v).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/**
 * Shared app-update state machine for both Home.vue and SystemSettings.vue.
 *
 * Guarantees:
 * - Registers `onAppUpdateStatus` synchronously BEFORE any async IPC so clicks
 *   during mount can never drop main-process events.
 * - Keeps `checking` visible for at least `minCheckDisplayMs` on manual checks
 *   so fast CDN / dev-mode responses never feel like a dead click.
 * - Surfaces explicit feedback (`manualCheckFeedback`, `checkedAt`, `errorMessage`)
 *   for up-to-date, dev/beta mode, available, downloaded, and error outcomes.
 * - Uses a renderer watchdog timeout so a broken IPC can never leave the button
 *   stuck on "Checking..." forever.
 */
export function useAppUpdater(options = {}) {
  const getApi = () => options.api || (typeof window !== 'undefined' ? window.electronAPI : null)
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  const minCheckDisplayMs = Number.isFinite(options.minCheckDisplayMs)
    ? Math.max(0, options.minCheckDisplayMs)
    : DEFAULT_MIN_CHECK_DISPLAY_MS
  const watchdogMs = Number.isFinite(options.watchdogMs)
    ? Math.max(0, options.watchdogMs)
    : DEFAULT_CHECK_WATCHDOG_MS

  const appVersion = ref('')
  const updateState = ref('idle')
  const newVersion = ref('')
  const downloadProgress = ref(0)
  const releaseNotes = ref('')
  const isDevMode = ref(false)
  const forceUpdate = ref(false)
  const errorMessage = ref('')
  const checkedAt = ref(0)
  const manualCheckFeedback = ref('') // '' | 'up-to-date' | 'dev-mode' | 'available' | 'error'

  let started = false
  let cleanupListener = null
  let pendingManualCheckId = 0
  let lastCommittedCheckId = 0
  let manualCheckInFlight = false
  let manualCheckStartedAt = 0
  let settleTimer = null
  let watchdogTimer = null
  let deferredTerminalData = null

  function clearSettleTimer() {
    if (settleTimer) {
      clearTimeout(settleTimer)
      settleTimer = null
    }
    deferredTerminalData = null
  }

  function clearWatchdogTimer() {
    if (watchdogTimer) {
      clearTimeout(watchdogTimer)
      watchdogTimer = null
    }
  }

  function isTerminalCheckState(state) {
    return state === 'available' || state === 'not-available' || state === 'error' || state === 'downloaded'
  }

  function commitStatus(data, { isManualResult = false } = {}) {
    if (!data || typeof data !== 'object') return
    const nextState = data.error ? 'error' : (data.state || 'idle')
    const checkId = Number(data.checkId || 0)

    updateState.value = nextState
    if (data.version !== undefined) newVersion.value = data.version || ''
    if (data.progress != null) downloadProgress.value = data.progress
    if (data.releaseNotes !== undefined) releaseNotes.value = data.releaseNotes || ''
    if (data.dev != null) isDevMode.value = Boolean(data.dev)
    if (data.force != null) forceUpdate.value = Boolean(data.force)
    errorMessage.value = data.error ? String(data.error) : ''
    if (Number(data.checkedAt) > 0) {
      checkedAt.value = Number(data.checkedAt)
    } else if (isManualResult && isTerminalCheckState(nextState)) {
      checkedAt.value = now()
    }

    if (checkId > lastCommittedCheckId) {
      lastCommittedCheckId = checkId
    }
    if (checkId > 0 && checkId === pendingManualCheckId && nextState !== 'checking') {
      pendingManualCheckId = 0
    }

    if (isManualResult && isTerminalCheckState(nextState)) {
      manualCheckInFlight = false
      clearWatchdogTimer()
      if (nextState === 'available' || nextState === 'downloaded') {
        manualCheckFeedback.value = 'available'
      } else if (nextState === 'error') {
        manualCheckFeedback.value = 'error'
      } else if (nextState === 'not-available') {
        manualCheckFeedback.value = isDevMode.value ? 'dev-mode' : 'up-to-date'
      }
    }
  }

  function applyUpdateStatus(data, applyOptions = {}) {
    if (!data || typeof data !== 'object') return
    const nextState = data.error ? 'error' : (data.state || 'idle')
    const fromSnapshot = Boolean(applyOptions.fromSnapshot)
    const checkId = Number(data.checkId || 0)

    // Never allow a slow initial snapshot to clobber an active or newer manual check
    if (fromSnapshot && (
      manualCheckInFlight
      || (checkId > 0 && lastCommittedCheckId > 0 && checkId <= lastCommittedCheckId)
    )) return

    if (nextState === 'checking' && checkId > 0) {
      pendingManualCheckId = checkId
    }

    // Ignore stale non-snapshot events from an earlier checkId
    if (!fromSnapshot && pendingManualCheckId > 0 && checkId > 0 && checkId < pendingManualCheckId) {
      return
    }

    if (!fromSnapshot && manualCheckInFlight && isTerminalCheckState(nextState)) {
      const elapsed = now() - manualCheckStartedAt
      const remaining = minCheckDisplayMs - elapsed
      if (remaining > 0) {
        clearSettleTimer()
        deferredTerminalData = { ...data }
        settleTimer = setTimeout(() => {
          const payload = deferredTerminalData
          settleTimer = null
          deferredTerminalData = null
          if (payload) commitStatus(payload, { isManualResult: true })
        }, remaining)
        return
      }
      clearSettleTimer()
      commitStatus(data, { isManualResult: true })
      return
    }

    commitStatus(data, { isManualResult: false })
  }

  function start() {
    if (started) return
    started = true

    const api = getApi()
    // Register event listener synchronously BEFORE any async IPC calls
    cleanupListener = api?.onAppUpdateStatus?.((data) => {
      if (!data) return
      applyUpdateStatus(data)
    }) || null

    void refreshMeta()
  }

  async function refreshMeta() {
    const api = getApi()
    try {
      const v = await api?.getAppVersion?.()
      if (v) appVersion.value = String(v)
    } catch (_) {
      if (!appVersion.value) appVersion.value = 'N/A'
    }

    try {
      const status = await api?.getAppUpdateStatus?.()
      if (status?.state) applyUpdateStatus(status, { fromSnapshot: true })
    } catch (_) {}
  }

  function stop() {
    started = false
    clearSettleTimer()
    clearWatchdogTimer()
    manualCheckInFlight = false
    pendingManualCheckId = 0
    lastCommittedCheckId = 0
    if (typeof cleanupListener === 'function') {
      cleanupListener()
      cleanupListener = null
    }
  }

  async function checkForUpdate() {
    if (updateState.value === 'checking' || updateState.value === 'downloading') {
      return { ok: false, skipped: true }
    }
    const api = getApi()
    if (!api?.checkForUpdates) {
      updateState.value = 'error'
      errorMessage.value = 'Update API unavailable'
      manualCheckFeedback.value = 'error'
      return { ok: false, error: 'Update API unavailable' }
    }

    // Ensure listener is attached even if caller invoked checkForUpdate early
    if (!started) start()

    clearSettleTimer()
    clearWatchdogTimer()
    manualCheckInFlight = true
    manualCheckStartedAt = now()
    pendingManualCheckId = 0
    manualCheckFeedback.value = ''
    errorMessage.value = ''
    updateState.value = 'checking'

    if (watchdogMs > 0) {
      watchdogTimer = setTimeout(() => {
        watchdogTimer = null
        if (!manualCheckInFlight) return
        clearSettleTimer()
        commitStatus(
          { state: 'error', error: 'Update check timed out', progress: 0 },
          { isManualResult: true },
        )
      }, watchdogMs)
    }

    try {
      const result = await api.checkForUpdates()
      const returnedCheckId = Number(result?.checkId || 0)
      // Only record returnedCheckId if the check is still in flight (has not already settled synchronously)
      if (manualCheckInFlight && returnedCheckId > 0 && pendingManualCheckId === 0) {
        pendingManualCheckId = returnedCheckId
      }
      return result || { ok: true, checkId: returnedCheckId }
    } catch (error) {
      clearSettleTimer()
      clearWatchdogTimer()
      pendingManualCheckId = 0
      commitStatus(
        { state: 'error', error: error?.message || String(error || 'Update check failed'), progress: 0 },
        { isManualResult: true },
      )
      return { ok: false, error: errorMessage.value }
    }
  }

  async function downloadUpdate() {
    const api = getApi()
    if (!api?.downloadUpdate) {
      updateState.value = 'error'
      errorMessage.value = 'Download API unavailable'
      return { success: false, error: 'Download API unavailable' }
    }
    clearSettleTimer()
    clearWatchdogTimer()
    manualCheckInFlight = false
    errorMessage.value = ''
    updateState.value = 'downloading'
    downloadProgress.value = 0
    try {
      const result = await api.downloadUpdate()
      if (!result?.success) {
        updateState.value = 'error'
        errorMessage.value = result?.error || ''
      }
      return result
    } catch (error) {
      updateState.value = 'error'
      errorMessage.value = error?.message || String(error || 'Download failed')
      return { success: false, error: errorMessage.value }
    }
  }

  function installUpdate() {
    const api = getApi()
    api?.installUpdate?.()
  }

  return {
    appVersion,
    updateState,
    newVersion,
    downloadProgress,
    releaseNotes,
    isDevMode,
    forceUpdate,
    errorMessage,
    checkedAt,
    manualCheckFeedback,
    start,
    stop,
    refreshMeta,
    applyUpdateStatus,
    checkForUpdate,
    downloadUpdate,
    installUpdate,
  }
}
