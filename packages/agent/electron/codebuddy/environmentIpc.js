'use strict';

/**
 * CodeBuddy 环境检测 / 安装 / 可执行路径 IPC 处理（参照 codex/environmentIpc.js）。
 *
 * 健康检查走异步版本，避免 execFileSync 冻结主进程事件循环。
 */

const { exec, execFile } = require('child_process');
const { dialog } = require('electron');
const { CODEBUDDY_CHANNELS } = require('../../shared/ipcChannels');
const { getFullEnv } = require('../shared/shellPathHelper');
const { getCodebuddyCliCapabilities } = require('./cliCapabilities');

function registerCodebuddyEnvironmentIpc(ipcMain, {
  findGlobalCodebuddyPath,
  findGlobalCodebuddyPathAsync,
  getConfiguredExecutablePath,
  isExecutableHealthy,
  isExecutableHealthyAsync,
  clearGlobalCodebuddyPathCache,
  isInstallingCodebuddy,
  setInstallingCodebuddy,
  hasActiveCodebuddyRuns,
  lt,
}) {
  ipcMain.handle(CODEBUDDY_CHANNELS.CHECK_ENVIRONMENT, async (_, forceRefresh = false) => {
    const checkNode = async () => {
      try {
        const env = getFullEnv();
        const ver = (await new Promise((resolve, reject) => {
          exec('node --version', { encoding: 'utf8', timeout: 5000, windowsHide: true, env }, (err, stdout) => {
            if (err) reject(err); else resolve(stdout);
          });
        })).trim();
        const match = ver.match(/^v(\d+)\./);
        const major = match ? parseInt(match[1], 10) : 0;
        return { installed: true, version: ver, compatible: major >= 18 };
      } catch (_) { return { installed: false, version: null, compatible: false }; }
    };
    const checkNpm = async () => {
      try {
        const env = getFullEnv();
        const ver = (await new Promise((resolve, reject) => {
          exec('npm --version', { encoding: 'utf8', timeout: 5000, windowsHide: true, env }, (err, stdout) => {
            if (err) reject(err); else resolve(stdout);
          });
        })).trim();
        return { installed: true, version: ver };
      } catch (_) { return { installed: false, version: null }; }
    };
    const checkCodebuddy = async () => {
      try {
        const fullEnv = getFullEnv();
        if (forceRefresh && typeof clearGlobalCodebuddyPathCache === 'function') clearGlobalCodebuddyPathCache();
        const configuredPath = typeof getConfiguredExecutablePath === 'function'
          ? String(getConfiguredExecutablePath() || '').trim()
          : '';
        const findAsync = typeof findGlobalCodebuddyPathAsync === 'function'
          ? findGlobalCodebuddyPathAsync
          : async () => findGlobalCodebuddyPath();
        const detectedPath = (await findAsync()) || '';
        const cliPath = configuredPath || detectedPath || null;
        const healthyAsync = typeof isExecutableHealthyAsync === 'function'
          ? isExecutableHealthyAsync
          : async (p, env) => isExecutableHealthy(p, env);
        const installed = !!(cliPath && await healthyAsync(cliPath, fullEnv));

        let cliVersion = null;
        if (!cliVersion && cliPath) {
          try {
            const isCmdShim = process.platform === 'win32' && /\.(cmd|bat)$/i.test(cliPath);
            const cmd = isCmdShim ? 'cmd.exe' : cliPath;
            const args = isCmdShim ? ['/c', cliPath, '--version'] : ['--version'];
            cliVersion = (await new Promise((resolve, reject) => {
              execFile(cmd, args, {
                encoding: 'utf8', timeout: 5000, windowsHide: true,
                stdio: ['ignore', 'pipe', 'pipe'],
                env: fullEnv,
              }, (err, stdout) => {
                if (err) reject(err); else resolve(stdout);
              });
            })).trim();
            // Normalize: "2.185.0" 单行输出（fixture version.txt）
            if (cliVersion) {
              const parts = cliVersion.split(/\s+/);
              const verToken = parts.find(p => /^v?\d/.test(p)) || parts[0];
              cliVersion = verToken.replace(/^v/, '').trim();
            }
          } catch (_) {}
        }
        let capability = null;
        if (installed && cliPath) {
          try { capability = await getCodebuddyCliCapabilities(cliPath, { env: fullEnv }); } catch (_) {}
        }
        return {
          installed,
          path: cliPath,
          version: capability?.version || cliVersion,
          capabilities: capability?.capabilities || null,
          compatible: capability?.compatible ?? false,
        };
      } catch (_) {
        const configuredPath = typeof getConfiguredExecutablePath === 'function'
          ? String(getConfiguredExecutablePath() || '').trim()
          : '';
        const healthyAsync = typeof isExecutableHealthyAsync === 'function'
          ? isExecutableHealthyAsync
          : async (p, env) => isExecutableHealthy(p, env);
        return {
          installed: !!(configuredPath && await healthyAsync(configuredPath)),
          path: configuredPath || null,
          version: null,
        };
      }
    };
    const [node, npm, codebuddy] = await Promise.all([checkNode(), checkNpm(), checkCodebuddy()]);
    return { node, npm, codebuddy };
  });

  ipcMain.handle(CODEBUDDY_CHANNELS.CHECK_LATEST_VERSION, async () => {
    try {
      const https = require('https');
      return new Promise((resolve) => {
        https.get('https://registry.npmmirror.com/@tencent-ai/codebuddy-code/latest', (res) => {
          let data = '';
          res.on('data', (chunk) => { data += chunk; });
          res.on('end', () => {
            try {
              const json = JSON.parse(data);
              resolve({ ok: true, version: json.version || null });
            } catch {
              resolve({ ok: false, error: lt('claude.parseFailed') });
            }
          });
        }).on('error', (e) => {
          resolve({ ok: false, error: e?.message || String(e) });
        });
      });
    } catch (e) {
      return { ok: false, error: e?.message || String(e) };
    }
  });

  ipcMain.handle(CODEBUDDY_CHANNELS.INSTALL_CLI, async () => {
    if (isInstallingCodebuddy()) return { success: false, message: lt('install.inProgress') };
    if (typeof hasActiveCodebuddyRuns === 'function' && hasActiveCodebuddyRuns()) {
      return { success: false, message: 'End active CodeBuddy runs before updating the executable.' };
    }
    setInstallingCodebuddy(true);
    try {
      const env = getFullEnv();
      await new Promise((resolve, reject) => {
        exec('npm install -g @tencent-ai/codebuddy-code', { encoding: 'utf8', timeout: 300000, stdio: 'pipe', windowsHide: true, env }, (err, stdout, stderr) => {
          if (err) reject(Object.assign(err, { stdout, stderr }));
          else resolve(stdout);
        });
      });
      clearGlobalCodebuddyPathCache();
      const installedPath = typeof getConfiguredExecutablePath === 'function'
        ? String(getConfiguredExecutablePath() || '').trim() || findGlobalCodebuddyPath() || null
        : findGlobalCodebuddyPath() || null;
      let installedVersion = null;
      try {
        const npmListOut = await new Promise((resolve, reject) => {
          exec('npm list -g @tencent-ai/codebuddy-code --json --depth=0', {
            encoding: 'utf8', timeout: 10000, env,
          }, (err2, stdout2) => {
            if (err2) reject(err2); else resolve(stdout2);
          });
        });
        const parsed = JSON.parse(npmListOut.trim());
        installedVersion = parsed?.dependencies?.['@tencent-ai/codebuddy-code']?.version || null;
      } catch (_) {}
      return { success: true, path: installedPath, version: installedVersion };
    } catch (e) {
      return { success: false, message: e?.stderr || e?.message || String(e) };
    } finally {
      setInstallingCodebuddy(false);
    }
  });

  ipcMain.handle(CODEBUDDY_CHANNELS.BROWSE_EXECUTABLE, async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: process.platform === 'win32'
        ? [{ name: 'Executable', extensions: ['cmd', 'bat', 'exe'] }]
        : [{ name: 'Executable', extensions: ['*'] }],
    });
    if (result.canceled || !result.filePaths.length) return null;
    return result.filePaths[0];
  });

  // 工作区目录选择（面板「选择文件夹」入口，与 claude/codex 同语义）
  ipcMain.handle(CODEBUDDY_CHANNELS.SELECT_DIRECTORY, async () => {
    const result = await dialog.showOpenDialog({ properties: ['openDirectory'] });
    if (result.canceled || !result.filePaths.length) return null;
    return result.filePaths[0];
  });
}

module.exports = { registerCodebuddyEnvironmentIpc };
