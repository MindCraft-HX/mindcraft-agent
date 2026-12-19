'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { registerCliEnvironmentIpc } = require('../packages/agent/electron/shared/cliEnvironmentIpc');

function makeIpcMain() {
  const handlers = new Map();
  return {
    handlers,
    handle(channel, handler) { handlers.set(channel, handler); },
    invoke(channel, ...args) { return handlers.get(channel)(null, ...args); },
  };
}

function makeOptions(overrides = {}) {
  return {
    channels: {
      checkEnvironment: 'test:check-environment',
      checkLatestVersion: 'test:check-latest',
      installCli: 'test:install-cli',
      browseExecutable: 'test:browse-executable',
      selectDirectory: 'test:select-directory',
    },
    resultKey: 'tool',
    findGlobalPath: () => '/detected/tool',
    findGlobalPathAsync: async () => '/detected/tool',
    getConfiguredExecutablePath: () => '',
    isExecutableHealthy: () => true,
    isExecutableHealthyAsync: async () => true,
    clearGlobalPathCache: () => {},
    isInstalling: () => false,
    setInstalling: () => {},
    hasActiveRuns: () => false,
    getCapabilities: async () => ({ version: '2.0.0', capabilities: { query: true }, compatible: true }),
    fetchLatestVersion: async () => ({ ok: true, version: '2.1.0' }),
    installPackage: '@example/tool',
    activeRunsMessage: 'stop runs first',
    lt: key => key,
    getFullEnv: () => ({ PATH: '/test' }),
    execImpl(command, _options, callback) {
      const output = command === 'node --version' ? 'v22.1.0\n'
        : command === 'npm --version' ? '10.0.0\n'
          : command.startsWith('npm list') ? JSON.stringify({ dependencies: { '@example/tool': { version: '2.1.0' } } })
            : 'installed';
      setImmediate(() => callback(null, output, ''));
    },
    execFileImpl(_command, _args, _options, callback) {
      setImmediate(() => callback(null, 'tool v2.0.0\n', ''));
    },
    dialogImpl: { showOpenDialog: async () => ({ canceled: false, filePaths: ['/chosen'] }) },
    ...overrides,
  };
}

test('environment IPC composes node/npm/provider results and parameterizes latest-version errors', async () => {
  const ipcMain = makeIpcMain();
  let clears = 0;
  registerCliEnvironmentIpc(ipcMain, makeOptions({ clearGlobalPathCache: () => { clears += 1; } }));
  const result = await ipcMain.invoke('test:check-environment', true);
  assert.equal(clears, 1);
  assert.equal(result.node.compatible, true);
  assert.equal(result.npm.installed, true);
  assert.deepEqual(result.tool, {
    installed: true, path: '/detected/tool', version: '2.0.0', capabilities: { query: true }, compatible: true,
  });
  assert.deepEqual(await ipcMain.invoke('test:check-latest'), { ok: true, version: '2.1.0' });
});

test('install IPC guards active runs, reports installed package version and resets install state', async () => {
  const activeIpc = makeIpcMain();
  registerCliEnvironmentIpc(activeIpc, makeOptions({ hasActiveRuns: () => true }));
  assert.deepEqual(await activeIpc.invoke('test:install-cli'), { success: false, message: 'stop runs first' });

  const ipcMain = makeIpcMain();
  const states = [];
  registerCliEnvironmentIpc(ipcMain, makeOptions({ setInstalling: value => states.push(value) }));
  assert.deepEqual(await ipcMain.invoke('test:install-cli'), {
    success: true, path: '/detected/tool', version: '2.1.0',
  });
  assert.deepEqual(states, [true, false]);
});

test('browse executable and select directory handlers share the dialog result contract', async () => {
  const ipcMain = makeIpcMain();
  registerCliEnvironmentIpc(ipcMain, makeOptions());
  assert.equal(await ipcMain.invoke('test:browse-executable'), '/chosen');
  assert.equal(await ipcMain.invoke('test:select-directory'), '/chosen');
});

test('environment check reports whether an install is in progress, including one started elsewhere', async () => {
  let installing = false;
  const ipcMain = makeIpcMain();
  registerCliEnvironmentIpc(ipcMain, makeOptions({ isInstalling: () => installing }));
  assert.equal((await ipcMain.invoke('test:check-environment', true)).installing, false);
  installing = true;
  assert.equal((await ipcMain.invoke('test:check-environment', true)).installing, true);
  // 没有注入 isInstalling 的调用方：恒为 false，不会是 undefined。
  const plain = makeIpcMain();
  registerCliEnvironmentIpc(plain, makeOptions({ isInstalling: undefined }));
  assert.equal((await plain.invoke('test:check-environment')).installing, false);
});
