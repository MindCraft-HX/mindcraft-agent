import { computed, ref } from 'vue'

/** Shared behavior for CliEnvironmentSetting; IPC and copy stay declarative. */
export function useCliEnvironmentSetting({ profile, confirm, t, message }) {
  const invoke = (name, ...args) => window.electronAPI?.[profile.ipc[name]]?.(...args)
  const envStatus = ref(null)
  const envChecking = ref(false)
  const envInstalling = ref(false)
  const envCheckingUpdate = ref(false)
  const envUpdateAvailable = ref(false)
  const envLatestVersion = ref('')
  const customExePath = ref('')
  const envInitialized = ref(false)
  const cli = computed(() => envStatus.value?.[profile.resultKey] || null)

  function extractVersion(raw) {
    if (!raw) return ''
    const parts = String(raw).trim().split(/\s+/)
    const token = parts.find(part => /^v?\d/.test(part)) || parts[0] || ''
    return token.replace(/^v/, '').trim()
  }

  async function checkEnvironment(force = false) {
    envInitialized.value = true
    envChecking.value = true
    try {
      const result = await invoke('checkEnvironment', force === true)
      envStatus.value = result || null
      customExePath.value = cli.value?.path || await invoke('getExecutablePath') || ''
    } catch (_) {
      envStatus.value = {
        node: { installed: false, version: null, compatible: false },
        npm: { installed: false, version: null },
        [profile.resultKey]: { installed: false, path: null },
      }
    } finally {
      envChecking.value = false
    }
  }

  function open() {
    if (!envInitialized.value) void checkEnvironment()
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

  async function installCli() {
    envInstalling.value = true
    try {
      const result = await invoke('installCli')
      if (result?.success) {
        await checkEnvironment(true)
        const installed = applyInstallResult(result)
        if (installed.version && installed.path) {
          message.success(`${t(profile.i18n.installSuccess, { version: extractVersion(installed.version) })}\n${t('agent.path')}${installed.path}`)
        } else if (installed.version) {
          message.success(t(profile.i18n.installSuccess, { version: extractVersion(installed.version) }))
        } else {
          message.success(t(profile.i18n.installSuccessRefresh))
        }
      } else {
        message.error(result?.message || t('system.installFail'))
      }
    } catch (error) {
      message.error(t('settings.installFailed') + (error?.message || error))
    } finally {
      envInstalling.value = false
    }
  }

  async function checkForUpdate() {
    envCheckingUpdate.value = true
    try {
      const env = await invoke('checkEnvironment', true)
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
      envInstalling.value = true
      try {
        const installResult = await invoke('installCli')
        if (!installResult?.success) {
          message.error(t('settings.updateFailed') + (installResult?.message || t('system.unknownError')))
          return
        }
        await checkEnvironment(true)
        const installed = applyInstallResult(installResult)
        envUpdateAvailable.value = false
        envLatestVersion.value = ''
        message.success(installed.version
          ? t(profile.i18n.updatedTo, { version: extractVersion(installed.version) })
          : t(profile.i18n.updateCompleteRefresh))
      } finally {
        envInstalling.value = false
      }
    } catch (error) {
      message.error(t('settings.checkUpdateFailed') + (error?.message || error))
    } finally {
      envCheckingUpdate.value = false
    }
  }

  function openNodeJsDownload() {
    invoke('openExternal', 'https://nodejs.org')
  }

  return {
    cli,
    customExePath,
    envChecking,
    envCheckingUpdate,
    envInstalling,
    envLatestVersion,
    envStatus,
    envUpdateAvailable,
    browseExecutable,
    checkEnvironment,
    checkForUpdate,
    extractVersion,
    installCli,
    open,
    openNodeJsDownload,
    saveExecutablePath,
  }
}
