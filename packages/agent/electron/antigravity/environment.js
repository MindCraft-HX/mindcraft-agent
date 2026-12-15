'use strict'

const path = require('path')
const { createCliEnvironment } = require('../shared/cliEnvironment')
const {
  getEnvWithNodePath: defaultGetEnvWithNodePath,
  getFullEnv: defaultGetFullEnv,
} = require('../shared/shellPathHelper')
const { clearAntigravityCapabilitiesCache } = require('./cliCapabilities')

const CANDIDATE_NAMES = Object.freeze({
  win32: ['agy.exe', 'agy.cmd'],
  posix: ['agy'],
})

function getDefaultAntigravityExecutablePath({ platform = process.platform, processEnv = process.env } = {}) {
  if (platform !== 'win32') return ''
  const localAppData = String(processEnv.LOCALAPPDATA || '').trim()
  return localAppData ? path.join(localAppData, 'agy', 'bin', 'agy.exe') : ''
}

function withDefaultInstallInPath(env, options) {
  const executable = getDefaultAntigravityExecutablePath(options)
  if (!executable) return env || {}
  const installDir = path.dirname(executable)
  const source = env || {}
  const pathKey = Object.prototype.hasOwnProperty.call(source, 'Path') ? 'Path' : 'PATH'
  const current = String(source[pathKey] || source.Path || source.PATH || '')
  const directories = current.split(path.delimiter).filter(Boolean)
  if (directories.some(directory => directory.toLowerCase() === installDir.toLowerCase())) return source
  return { ...source, [pathKey]: [installDir, current].filter(Boolean).join(path.delimiter) }
}

/** agy 探测仍由共享 cliEnvironment 负责；这里只注入官方安装目录与配置键。 */
function createAntigravityEnvironment({
  platform = process.platform,
  processEnv = process.env,
  getFullEnv = defaultGetFullEnv,
  getEnvWithNodePath = defaultGetEnvWithNodePath,
  ...sharedOptions
} = {}) {
  const environmentOptions = { platform, processEnv }
  return createCliEnvironment({
    candidateNames: CANDIDATE_NAMES,
    configuredPathKey: 'antigravityExecutablePath',
    versionArgs: ['--version'],
    platform,
    processEnv,
    getFullEnv: () => withDefaultInstallInPath(getFullEnv(), environmentOptions),
    getEnvWithNodePath: () => withDefaultInstallInPath(getEnvWithNodePath(), environmentOptions),
    onClearCache: clearAntigravityCapabilitiesCache,
    ...sharedOptions,
  })
}

const environment = createAntigravityEnvironment()

module.exports = {
  CANDIDATE_NAMES,
  getDefaultAntigravityExecutablePath,
  withDefaultInstallInPath,
  createAntigravityEnvironment,
  findGlobalAntigravityPath: environment.findGlobalPath,
  findGlobalAntigravityPathAsync: environment.findGlobalPathAsync,
  findAntigravityCommandInPath: environment.findCommandInPath,
  findAntigravityCommandInPathAsync: environment.findCommandInPathAsync,
  getConfiguredAntigravityPath: environment.getConfiguredPath,
  isAntigravityExecutableHealthy: environment.isExecutableHealthy,
  isAntigravityExecutableHealthyAsync: environment.isExecutableHealthyAsync,
  clearGlobalAntigravityPathCache: environment.clearGlobalPathCache,
  setAntigravityConfRef: environment.setConfRef,
  isInstallingAntigravity: environment.isInstalling,
  setInstallingAntigravity: environment.setInstalling,
  __test__: environment.__test__,
}
