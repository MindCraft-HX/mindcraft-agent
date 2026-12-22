import { computed, getCurrentInstance, onBeforeUnmount, ref } from 'vue'

const MiB = 1024 * 1024

/** 字节数写成 MiB：10 MiB 以内保留一位小数，其余取整（“已下载 0.5 MiB”“已下载 140 / 310 MiB”）。 */
function formatMiB(bytes) {
  const value = Math.max(0, Number(bytes) || 0) / MiB
  return value < 10 ? value.toFixed(1) : String(Math.round(value))
}

/**
 * 环境检测结果按 Provider 做模块级缓存：切换模型渠道/重开设置页时先用上次结果直接渲染，不再每次都转圈。
 * 只有手动刷新、检查更新、安装/更新完成，或缓存过期（见 TTL）才重新探测；过期后的重新探测在后台进行，
 * 不把界面切回 loading，成功后静默替换。失败不写缓存，避免把一次网络/桥接故障固化下来。
 */
export const ENVIRONMENT_CACHE_TTL_MS = 10 * 60 * 1000
const environmentCache = new Map()

function environmentCacheKey(profile) {
  const key = profile?.resultKey || profile?.cliName
  return key ? String(key) : ''
}

function cloneCacheValue(value) {
  if (value == null || typeof value !== 'object') return value
  try { return JSON.parse(JSON.stringify(value)) } catch (_) { return value }
}

function readEnvironmentCache(key, now = Date.now()) {
  if (!key) return null
  const entry = environmentCache.get(key)
  if (!entry) return null
  return {
    status: cloneCacheValue(entry.status),
    exePath: entry.exePath || '',
    updatedAt: entry.updatedAt,
    expired: now - entry.updatedAt >= ENVIRONMENT_CACHE_TTL_MS,
  }
}

function writeEnvironmentCache(key, status, exePath) {
  if (!key || !status || typeof status !== 'object') return
  environmentCache.set(key, {
    status: cloneCacheValue(status),
    exePath: String(exePath || ''),
    updatedAt: Date.now(),
  })
}

function invalidateEnvironmentCache(key) {
  if (key) environmentCache.delete(key)
}

/** 测试或显式失效用：不传 profile 时清空全部 Provider 的缓存。 */
export function resetEnvironmentCache(profile) {
  if (profile) environmentCache.delete(environmentCacheKey(profile))
  else environmentCache.clear()
}

/** Shared behavior for CliEnvironmentSetting; IPC and copy stay declarative. */
export function useCliEnvironmentSetting({ profile, confirm, t, message }) {
  const invoke = (name, ...args) => {
    const slot = profile.ipc && profile.ipc[name]
    if (typeof slot === 'function') return slot(...args)
    return typeof slot === 'string' && slot ? window.electronAPI?.[slot]?.(...args) : undefined
  }
  const envStatus = ref(null)
  const envChecking = ref(false)
  const envInstalling = ref(false)
  const envCheckingUpdate = ref(false)
  const envUpdateAvailable = ref(false)
  const envLatestVersion = ref('')
  const customExePath = ref('')
  const envInitialized = ref(false)
  const cli = computed(() => envStatus.value?.[profile.resultKey] || null)
  const cacheKey = environmentCacheKey(profile)
  // 安装进度（字节），total 在服务端没有声明 Content-Length 时是 null。
  // 只有 profile 声明了 ipc.installProgress 的 Provider 才有：它的安装是下载一个文件，主进程报得出字节数。
  // 走 npm 的安装在主进程里没有字节数可报，不声明，按钮照旧只显示“安装中…”。
  const installProgress = ref(null)
  // 最近一次安装失败的一句话（带“安装失败：”/“更新失败：”前缀），留在环境区直到下一次安装。
  // 提示气泡几秒就没了，而一次下载可能等了十几分钟：回到设置页时还要看得到它失败过、为什么失败。
  const installError = ref('')
  const cancelRequested = ref(false)
  const reportsInstallProgress = Boolean(profile.ipc.installProgress)
  const canCancelInstall = Boolean(profile.ipc.cancelInstall)
  // 新增声明缺省等于现状：不写就显示 npm 行/路径行，手动刷新强制重测。
  const showNpm = computed(() => profile.showNpm !== false)
  const showPathRow = computed(() => profile.showPathRow !== false)
  const forceRefreshOnManual = computed(() => profile.forceRefreshOnManual !== false)
  // 本实例发起、IPC 还没返回的那一次安装。它的“安装中”由本实例自己收尾，进度事件只负责更新数字。
  let localInstall = false
  let stopInstallProgress = null

  function extractVersion(raw) {
    if (!raw) return ''
    const parts = String(raw).trim().split(/\s+/)
    const token = parts.find(part => /^v?\d/.test(part)) || parts[0] || ''
    return token.replace(/^v/, '').trim()
  }

  /**
   * 进度事件在所有窗口广播，所以有两种来源：本实例发起的安装，以及别处（另一个设置实例）正在进行的安装。
   * 后者靠这里的 download 事件和环境检测里的 installing 字段得知——关掉设置页再打开、或者换个标签页回来，
   * 仍然能看到进度并取消，而不是只看到“正在安装中，请稍后重试”。
   */
  function onInstallProgress(event) {
    if (event?.phase === 'end') {
      installProgress.value = null
      cancelRequested.value = false
      // 安装结束会改变 CLI 的安装/版本状态：缓存失效，成功的分支随后会重新探测并写回新结果。
      invalidateEnvironmentCache(cacheKey)
      if (event.outcome !== 'failed') installError.value = ''
      if (!localInstall) {
        envInstalling.value = false
        // 旁观的那一个实例拿不到 IPC 的返回值，失败原因随结束事件一起带来。
        if (event.outcome === 'failed') {
          installError.value = t('settings.installFailed') + installFailureText(event, 'system.installFail')
        }
        // 装成功后 CLI 的版本变了：自己重测一次，把版本徽标换掉。
        if (event.outcome === 'success' && envInitialized.value) void checkEnvironment(true)
      }
      return
    }
    if (event?.phase !== 'download') return
    installProgress.value = {
      received: Math.max(0, Number(event.received) || 0),
      total: Number(event.total) > 0 ? Number(event.total) : null,
    }
    envInstalling.value = true
    installError.value = ''
  }

  /** 订阅进度；profile 没声明（或桥不存在）时返回 null。返回值是解绑函数。 */
  function listenInstallProgress() {
    return invoke('installProgress', onInstallProgress) || null
  }

  function applyCachedEnvironment(entry) {
    if (!entry) return
    envStatus.value = entry.status
    customExePath.value = entry.exePath || cli.value?.path || ''
    if (reportsInstallProgress) envInstalling.value = localInstall || envStatus.value?.installing === true
  }

  /**
   * 探测运行环境。默认只在还没有任何可显示结果（或显式 loading）时进入 loading；
   * 过期缓存的静默后台刷新、安装/更新后的重测都在后台替换数据，不把界面切回转圈。
   */
  async function checkEnvironment(force = false, options = {}) {
    const opts = options && typeof options === 'object' ? options : {}
    const silent = opts.silent === true
    const showLoading = !silent && (opts.loading === true || !envStatus.value)
    envInitialized.value = true
    if (showLoading) envChecking.value = true
    try {
      const result = await invoke('checkEnvironment', force === true)
      envStatus.value = result || null
      customExePath.value = cli.value?.path || await invoke('getExecutablePath') || ''
      if (result && typeof result === 'object') writeEnvironmentCache(cacheKey, result, customExePath.value)
      else invalidateEnvironmentCache(cacheKey)
      if (reportsInstallProgress) {
        // 与主进程对一次“是否有安装正在进行”，并重新订阅进度：
        // 面板卸载时会整频道清空监听器，这一步把它补回来。
        envInstalling.value = localInstall || result?.installing === true
        stopInstallProgress?.()
        stopInstallProgress = listenInstallProgress()
      }
      return result || null
    } catch (_) {
      // 静默后台刷新失败时保留当前可见结果（但缓存不更新，过期状态下次打开仍会重试）。
      if (!(silent && envStatus.value)) {
        envStatus.value = {
          node: { installed: false, version: null, compatible: false },
          npm: { installed: false, version: null },
          [profile.resultKey]: { installed: false, path: null },
        }
        invalidateEnvironmentCache(cacheKey)
      }
      return null
    } finally {
      if (showLoading) envChecking.value = false
    }
  }

  function open() {
    if (envInitialized.value) return
    const cached = readEnvironmentCache(cacheKey)
    if (cached) {
      envInitialized.value = true
      applyCachedEnvironment(cached)
      // 缓存过期时后台静默复查（强制重新探测，清掉主进程的旧路径缓存）；
      // 上次看到安装进行中则轻量对一次状态。界面继续显示缓存，不转圈。
      if (cached.expired) void checkEnvironment(true, { silent: true })
      else if (envStatus.value?.installing === true) void checkEnvironment(false, { silent: true })
      return
    }
    void checkEnvironment()
  }

  /** 手动点 ↻：默认强制刷新（forceRefreshOnManual 缺省 true），并显示 loading 作为点击反馈。 */
  function refreshEnvironment() {
    return checkEnvironment(forceRefreshOnManual.value, { loading: true })
  }

  async function browseExecutable() {
    const path = await invoke('browseExecutable')
    if (!path) return
    customExePath.value = path
    await invoke('setExecutablePath', path)
    await checkEnvironment(true)
  }

  async function saveExecutablePath() {
    await invoke('setExecutablePath', customExePath.value)
    await checkEnvironment(true)
  }

  function applyInstallResult(result) {
    if (result.version && cli.value) cli.value.version = result.version
    return {
      version: cli.value?.version || result.version || '',
      path: result.path || cli.value?.path || '',
    }
  }

  /** 发起安装并维持“安装中”状态；成功、失败、取消、IPC 本身抛错都在这里收尾。 */
  async function runInstall() {
    let observing = false
    localInstall = true
    envInstalling.value = true
    installProgress.value = null
    installError.value = ''
    try {
      const result = await invoke('installCli')
      // 别处已经在安装、这个实例还不知道：留在“安装中”，等进度事件把数字补上。
      observing = Boolean(reportsInstallProgress && result?.inProgress)
      return result
    } finally {
      localInstall = false
      if (!observing) {
        envInstalling.value = false
        installProgress.value = null
        cancelRequested.value = false
      }
    }
  }

  /** 失败提示的文字：认得的原因（profile.i18n.installErrors 里登记过）给一句话文案；
   *  其余保留主进程的原始 message，便于排障。 */
  function installFailureText(result, fallback) {
    const key = result?.reason ? profile.i18n.installErrors?.[result.reason] : ''
    if (key) return t(key, { message: result.message || '' })
    return result?.message || t(fallback)
  }

  /** 弹提示，并把同一句话留在环境区（installError），直到下一次安装。 */
  function reportInstallFailure(prefixKey, detail, fallback) {
    installError.value = t(prefixKey) + installFailureText(detail, fallback)
    message.error(installError.value)
  }

  async function cancelInstall() {
    if (!canCancelInstall || !envInstalling.value || cancelRequested.value) return
    cancelRequested.value = true
    try {
      const result = await invoke('cancelInstall')
      // 主进程说没有进行中的安装：这里看到的“安装中”已经过期，直接收起。
      if (result && result.ok === false && !localInstall) {
        envInstalling.value = false
        installProgress.value = null
      }
    } catch (_) {
      // 取消本身发不出去时不动界面：安装结果回来（或结束事件到达）时自然会收起。
    } finally {
      cancelRequested.value = false
    }
  }

  async function installCli() {
    try {
      const result = await runInstall()
      if (result?.success) {
        await checkEnvironment(true)
        const installed = applyInstallResult(result)
        writeEnvironmentCache(cacheKey, envStatus.value, customExePath.value)
        if (installed.version && installed.path) {
          message.success(`${t(profile.i18n.installSuccess, { version: extractVersion(installed.version) })}\n${t('agent.path')}${installed.path}`)
        } else if (installed.version) {
          message.success(t(profile.i18n.installSuccess, { version: extractVersion(installed.version) }))
        } else {
          message.success(t(profile.i18n.installSuccessRefresh))
        }
      } else if (result?.cancelled) {
        message.info(t('settings.installCancelled'))
      } else if (result?.inProgress && reportsInstallProgress) {
        // 别处正在安装：界面已经切到“安装中”，这里不再提示失败。
      } else {
        reportInstallFailure('settings.installFailed', result, 'system.installFail')
      }
    } catch (error) {
      reportInstallFailure('settings.installFailed', { message: error?.message || String(error) }, 'system.installFail')
    }
  }

  async function checkForUpdate() {
    envCheckingUpdate.value = true
    try {
      const env = await invoke('checkEnvironment', true)
      if (env && typeof env === 'object') {
        envStatus.value = env
        customExePath.value = cli.value?.path || customExePath.value || ''
        writeEnvironmentCache(cacheKey, env, customExePath.value)
      }
      const current = env?.[profile.resultKey]
      if (!current?.installed || !current.version) {
        message.warning(t(profile.i18n.installFirst))
        return
      }
      const result = await invoke('checkLatestVersion')
      if (!result?.ok || !result.version) {
        message.error(t('system.versionCheckFail') + ': ' + (result?.error || ''))
        return
      }
      const localVersion = extractVersion(current.version)
      const latestVersion = result.version
      if (localVersion === latestVersion) {
        message.success(t('system.alreadyLatest', { version: latestVersion }))
        envUpdateAvailable.value = false
        return
      }
      envUpdateAvailable.value = true
      envLatestVersion.value = latestVersion
      const confirmed = await confirm?.({
        message: t(profile.i18n.newVersionMessage, { latest: latestVersion, local: localVersion }),
        okText: t('settings.updateNow'),
        cancelText: t('settings.later'),
      })
      if (!confirmed) return
      const installResult = await runInstall()
      if (installResult?.cancelled) {
        message.info(t('settings.installCancelled'))
        return
      }
      if (installResult?.inProgress && reportsInstallProgress) return
      if (!installResult?.success) {
        reportInstallFailure('settings.updateFailed', installResult, 'system.unknownError')
        return
      }
      await checkEnvironment(true)
      const installed = applyInstallResult(installResult)
      writeEnvironmentCache(cacheKey, envStatus.value, customExePath.value)
      envUpdateAvailable.value = false
      envLatestVersion.value = ''
      message.success(installed.version
        ? t(profile.i18n.updatedTo, { version: extractVersion(installed.version) })
        : t(profile.i18n.updateCompleteRefresh))
    } catch (error) {
      message.error(t('settings.checkUpdateFailed') + (error?.message || error))
    } finally {
      envCheckingUpdate.value = false
    }
  }

  function openNodeJsDownload() {
    invoke('openExternal', 'https://nodejs.org')
  }

  // 安装可能在这个实例挂载之前就开始了（别处发起），所以一创建就订阅，而不是等到点“安装”。
  if (reportsInstallProgress) {
    stopInstallProgress = listenInstallProgress()
    if (getCurrentInstance()) onBeforeUnmount(() => stopInstallProgress?.())
  }

  // 有缓存时一创建就摆好上次的结果：组件首次渲染直接显示，不会先闪“检测失败”再加载。
  applyCachedEnvironment(readEnvironmentCache(cacheKey))

  const installPercent = computed(() => {
    const progress = installProgress.value
    if (!progress || !(progress.total > 0)) return null
    return Math.min(100, Math.floor((progress.received / progress.total) * 100))
  })
  const installingLabel = computed(() => {
    if (!envInstalling.value) return ''
    return installPercent.value === null
      ? t('settings.installing')
      : t('settings.installingPercent', { percent: installPercent.value })
  })
  const installProgressLabel = computed(() => {
    const progress = installProgress.value
    if (!envInstalling.value || !progress) return ''
    const received = formatMiB(progress.received)
    return progress.total
      ? t('settings.installProgress', { received, total: formatMiB(progress.total) })
      : t('settings.installProgressUnknownTotal', { received })
  })

  return {
    cli,
    customExePath,
    envChecking,
    envCheckingUpdate,
    envInstalling,
    envLatestVersion,
    envStatus,
    envUpdateAvailable,
    installError,
    installPercent,
    installProgress,
    installProgressLabel,
    installingLabel,
    canCancelInstall,
    cancelRequested,
    browseExecutable,
    cancelInstall,
    checkEnvironment,
    checkForUpdate,
    extractVersion,
    installCli,
    open,
    openNodeJsDownload,
    refreshEnvironment,
    saveExecutablePath,
    showNpm,
    showPathRow,
  }
}
