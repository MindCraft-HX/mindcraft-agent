'use strict';

const { CODEBUDDY_CHANNELS } = require('../../shared/ipcChannels');
const { registerCliEnvironmentIpc } = require('../shared/cliEnvironmentIpc');
const { getCodebuddyCliCapabilities } = require('./cliCapabilities');
const { fetchCodebuddyLatestVersion } = require('./latestVersion');

function registerCodebuddyEnvironmentIpc(ipcMain, options) {
  return registerCliEnvironmentIpc(ipcMain, {
    channels: {
      checkEnvironment: CODEBUDDY_CHANNELS.CHECK_ENVIRONMENT,
      checkLatestVersion: CODEBUDDY_CHANNELS.CHECK_LATEST_VERSION,
      installCli: CODEBUDDY_CHANNELS.INSTALL_CLI,
      browseExecutable: CODEBUDDY_CHANNELS.BROWSE_EXECUTABLE,
      selectDirectory: CODEBUDDY_CHANNELS.SELECT_DIRECTORY,
    },
    resultKey: 'codebuddy',
    findGlobalPath: options.findGlobalCodebuddyPath,
    findGlobalPathAsync: options.findGlobalCodebuddyPathAsync,
    getConfiguredExecutablePath: options.getConfiguredExecutablePath,
    isExecutableHealthy: options.isExecutableHealthy,
    isExecutableHealthyAsync: options.isExecutableHealthyAsync,
    clearGlobalPathCache: options.clearGlobalCodebuddyPathCache,
    isInstalling: options.isInstallingCodebuddy,
    setInstalling: options.setInstallingCodebuddy,
    hasActiveRuns: options.hasActiveCodebuddyRuns,
    getCapabilities: getCodebuddyCliCapabilities,
    fetchLatestVersion: fetchCodebuddyLatestVersion,
    mapLatestVersionError(result, lt) {
      return result.reason === 'timeout'
        ? lt('codebuddy.versionCheckTimeout')
        : result.reason === 'parse'
          ? lt('claude.parseFailed')
          : result.error;
    },
    installPackage: '@tencent-ai/codebuddy-code',
    installTimeoutMs: 300000,
    activeRunsMessage: 'End active WorkBuddy runs before updating the executable.',
    lt: options.lt,
  });
}

module.exports = { registerCodebuddyEnvironmentIpc };
