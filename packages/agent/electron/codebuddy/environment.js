'use strict';

const { createCliEnvironment } = require('../shared/cliEnvironment');
const { clearCodebuddyCliCapabilitiesCache } = require('./cliCapabilities');

const environment = createCliEnvironment({
  candidateNames: {
    win32: ['codebuddy.cmd', 'codebuddy.exe', 'codebuddy.bat', 'cbc.cmd', 'cbc.exe', 'cbc.bat'],
    posix: ['codebuddy', 'cbc'],
  },
  configuredPathKey: 'codebuddyExecutablePath',
  onClearCache: clearCodebuddyCliCapabilitiesCache,
});

module.exports = {
  findGlobalCodebuddyPath: environment.findGlobalPath,
  findGlobalCodebuddyPathAsync: environment.findGlobalPathAsync,
  findCodebuddyCommandInPath: environment.findCommandInPath,
  findCodebuddyCommandInPathAsync: environment.findCommandInPathAsync,
  getConfiguredCodebuddyPath: environment.getConfiguredPath,
  isExecutableHealthy: environment.isExecutableHealthy,
  isExecutableHealthyAsync: environment.isExecutableHealthyAsync,
  clearGlobalCodebuddyPathCache: environment.clearGlobalPathCache,
  setCodebuddyConfRef: environment.setConfRef,
  isInstallingCodebuddy: environment.isInstalling,
  setInstallingCodebuddy: environment.setInstalling,
  __test__: environment.__test__,
};
