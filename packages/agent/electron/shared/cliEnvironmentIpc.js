'use strict';

/** Main-process IPC skeleton for external CLI environment settings. */

const { exec, execFile } = require('child_process');
const { dialog } = require('electron');
const { getFullEnv: defaultGetFullEnv } = require('./shellPathHelper');
const { resolveExecutableCommand } = require('./cliEnvironment');
const { normalizeVersion } = require('./cliHelpParser');

function registerCliEnvironmentIpc(ipcMain, {
  channels,
  resultKey,
  findGlobalPath,
  findGlobalPathAsync,
  getConfiguredExecutablePath,
  isExecutableHealthy,
  isExecutableHealthyAsync,
  clearGlobalPathCache,
  isInstalling = () => false,
  setInstalling = () => {},
  hasActiveRuns = null,
  getCapabilities,
  fetchLatestVersion,
  mapLatestVersionError = null,
  installPackage = '',
  installTimeoutMs = 300000,
  activeRunsMessage = 'End active CLI runs before updating the executable.',
  lt,
  getFullEnv = defaultGetFullEnv,
  execImpl = exec,
  execFileImpl = execFile,
  dialogImpl = dialog,
  platform = process.platform,
  versionArgs = ['--version'],
} = {}) {
  if (!channels?.checkEnvironment || !resultKey) throw new Error('CLI environment channels and resultKey are required');

  function execText(command, options) {
    return new Promise((resolve, reject) => {
      execImpl(command, options, (error, stdout, stderr) => {
        if (error) reject(Object.assign(error, { stdout, stderr }));
        else resolve(stdout);
      });
    });
  }

  function configuredPath() {
    return typeof getConfiguredExecutablePath === 'function'
      ? String(getConfiguredExecutablePath() || '').trim()
      : '';
  }

  async function healthyAsync(executablePath, env) {
    if (typeof isExecutableHealthyAsync === 'function') return isExecutableHealthyAsync(executablePath, env);
    return isExecutableHealthy(executablePath, env);
  }

  ipcMain.handle(channels.checkEnvironment, async (_, forceRefresh = false) => {
    const checkNode = async () => {
      try {
        const env = getFullEnv();
        const version = (await execText('node --version', {
          encoding: 'utf8', timeout: 5000, windowsHide: true, env,
        })).trim();
        const match = version.match(/^v(\d+)\./);
        const major = match ? parseInt(match[1], 10) : 0;
        return { installed: true, version, compatible: major >= 18 };
      } catch (_) {
        return { installed: false, version: null, compatible: false };
      }
    };
    const checkNpm = async () => {
      try {
        const env = getFullEnv();
        const version = (await execText('npm --version', {
          encoding: 'utf8', timeout: 5000, windowsHide: true, env,
        })).trim();
        return { installed: true, version };
      } catch (_) {
        return { installed: false, version: null };
      }
    };
    const checkCli = async () => {
      try {
        const fullEnv = getFullEnv();
        if (forceRefresh && typeof clearGlobalPathCache === 'function') clearGlobalPathCache();
        const customPath = configuredPath();
        const findAsync = typeof findGlobalPathAsync === 'function'
          ? findGlobalPathAsync
          : async () => findGlobalPath();
        const detectedPath = (await findAsync()) || '';
        const cliPath = customPath || detectedPath || null;
        const installed = !!(cliPath && await healthyAsync(cliPath, fullEnv));
        let cliVersion = null;
        if (cliPath) {
          try {
            const resolved = resolveExecutableCommand(cliPath, versionArgs, platform);
            const raw = await new Promise((resolve, reject) => {
              execFileImpl(resolved.command, resolved.args, {
                encoding: 'utf8', timeout: 5000, windowsHide: true,
                stdio: ['ignore', 'pipe', 'pipe'], env: fullEnv,
              }, (error, stdout) => error ? reject(error) : resolve(stdout));
            });
            const text = String(raw || '').trim();
            cliVersion = normalizeVersion(text) || text.split(/\s+/)[0].replace(/^v/, '').trim();
          } catch (_) { /* capability probe may still supply a version */ }
        }
        let capability = null;
        if (installed && cliPath) {
          try { capability = await getCapabilities(cliPath, { env: fullEnv }); } catch (_) {}
        }
        return {
          installed,
          path: cliPath,
          version: capability?.version || cliVersion,
          capabilities: capability?.capabilities || null,
          compatible: capability?.compatible ?? false,
        };
      } catch (_) {
        const customPath = configuredPath();
        return {
          installed: !!(customPath && await healthyAsync(customPath)),
          path: customPath || null,
          version: null,
        };
      }
    };
    const [node, npm, cli] = await Promise.all([checkNode(), checkNpm(), checkCli()]);
    // installing：此刻是否有一次安装正在进行（别处发起的也算）。环境区靠它在重新打开时对上状态。
    return { node, npm, [resultKey]: cli, installing: isInstalling() === true };
  });

  if (channels.checkLatestVersion && typeof fetchLatestVersion === 'function') {
    ipcMain.handle(channels.checkLatestVersion, async () => {
      try {
        const result = await fetchLatestVersion();
        if (result.ok) return { ok: true, version: result.version };
        const error = typeof mapLatestVersionError === 'function'
          ? mapLatestVersionError(result, lt)
          : result.error;
        return { ok: false, error };
      } catch (error) {
        return { ok: false, error: error?.message || String(error) };
      }
    });
  }

  if (channels.installCli && installPackage) {
    ipcMain.handle(channels.installCli, async () => {
      if (isInstalling()) return { success: false, message: lt('install.inProgress') };
      if (typeof hasActiveRuns === 'function' && hasActiveRuns()) {
        return { success: false, message: activeRunsMessage };
      }
      setInstalling(true);
      try {
        const env = getFullEnv();
        await execText(`npm install -g ${installPackage}`, {
          encoding: 'utf8', timeout: installTimeoutMs, stdio: 'pipe', windowsHide: true, env,
        });
        clearGlobalPathCache();
        const installedPath = configuredPath() || findGlobalPath() || null;
        let installedVersion = null;
        try {
          const output = await execText(`npm list -g ${installPackage} --json --depth=0`, {
            encoding: 'utf8', timeout: 10000, env,
          });
          installedVersion = JSON.parse(output.trim())?.dependencies?.[installPackage]?.version || null;
        } catch (_) { /* the install succeeded even if version enumeration failed */ }
        return { success: true, path: installedPath, version: installedVersion };
      } catch (error) {
        return { success: false, message: error?.stderr || error?.message || String(error) };
      } finally {
        setInstalling(false);
      }
    });
  }

  if (channels.browseExecutable) {
    ipcMain.handle(channels.browseExecutable, async () => {
      const result = await dialogImpl.showOpenDialog({
        properties: ['openFile'],
        filters: platform === 'win32'
          ? [{ name: 'Executable', extensions: ['cmd', 'bat', 'exe'] }]
          : [{ name: 'Executable', extensions: ['*'] }],
      });
      if (result.canceled || !result.filePaths.length) return null;
      return result.filePaths[0];
    });
  }

  if (channels.selectDirectory) {
    ipcMain.handle(channels.selectDirectory, async () => {
      // Deterministic native-picker substitution is limited to the isolated E2E mode.
      const e2eDirectory = process.env.MINDCRAFT_E2E_TEST
        ? String(process.env.MINDCRAFT_E2E_SELECT_DIRECTORY || '').trim()
        : '';
      if (e2eDirectory) return e2eDirectory;
      const result = await dialogImpl.showOpenDialog({ properties: ['openDirectory'] });
      if (result.canceled || !result.filePaths.length) return null;
      return result.filePaths[0];
    });
  }
}

module.exports = { registerCliEnvironmentIpc };
