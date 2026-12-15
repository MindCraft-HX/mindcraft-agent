'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createCliEnvironment, resolveExecutableCommand } = require('../packages/agent/electron/shared/cliEnvironment');

function makeEnvironment(overrides = {}) {
  return createCliEnvironment({
    candidateNames: { win32: ['tool.cmd', 'tool.exe'], posix: ['tool'] },
    configuredPathKey: 'toolPath',
    platform: 'linux',
    fsImpl: { existsSync: () => true },
    execFileSyncImpl: () => '1.2.3',
    execFileImpl: (_command, _args, _options, callback) => setImmediate(() => callback(null, '1.2.3', '')),
    getFullEnv: () => ({ PATH: '/missing' }),
    getEnvWithNodePath: () => ({ PATH: '/also-missing' }),
    resolveLoginShellPath: () => '',
    ...overrides,
  });
}

test('candidate names and PATH directory quoting are provider configuration', () => {
  const environment = makeEnvironment();
  const seen = [];
  const found = environment.findCommandInPath(
    { PATH: ['" /opt/tools "', '/usr/bin'].join(path.delimiter) },
    'linux',
    (candidate) => {
      seen.push(candidate);
      return candidate === path.join('/usr/bin', 'tool');
    },
  );
  assert.equal(found, path.join('/usr/bin', 'tool'));
  assert.deepEqual(environment.__test__.getCandidateNames('win32'), ['tool.cmd', 'tool.exe']);
  assert.equal(seen.length, 2);
});

test('configured key wins, discovery result is cached, and clear resets Conf and dependent cache', async () => {
  let cleared = 0;
  let pathReads = 0;
  let configured = ' /configured/tool ';
  const conf = {
    _store: {},
    get(key, fallback) {
      assert.equal(key, 'customExecutable');
      return key === 'customExecutable' ? configured : fallback;
    },
  };
  const environment = makeEnvironment({
    configuredPathKey: 'customExecutable',
    onClearCache: () => { cleared += 1; },
    getFullEnv: () => { pathReads += 1; return { PATH: '' }; },
  });
  environment.setConfRef(conf);
  assert.equal(environment.getConfiguredPath(), '/configured/tool');
  assert.equal(environment.findGlobalPath(), '/configured/tool');
  assert.equal(await environment.findGlobalPathAsync(), '/configured/tool');
  assert.equal(pathReads, 0);
  environment.clearGlobalPathCache();
  assert.equal(conf._store, null);
  assert.equal(cleared, 1);
  configured = '';
  environment.findGlobalPath();
  assert.equal(pathReads, 1);
});

test('async PATH probing uses the same candidate order and install state is boolean', async () => {
  const calls = [];
  const environment = makeEnvironment({
    execFileImpl(command, _args, _options, callback) {
      calls.push(command);
      setImmediate(() => callback(command.includes('missing') ? new Error('unhealthy') : null));
    },
  });
  const found = await environment.findCommandInPathAsync({ PATH: ['/missing', '/healthy'].join(path.delimiter) });
  assert.equal(found, path.join('/healthy', 'tool'));
  assert.deepEqual(calls, [path.join('/missing', 'tool'), path.join('/healthy', 'tool')]);
  environment.setInstalling(1);
  assert.equal(environment.isInstalling(), true);
  environment.setInstalling(false);
  assert.equal(environment.isInstalling(), false);
});

test('Windows cmd/bat shims preserve arguments; native executables spawn directly', () => {
  assert.deepEqual(resolveExecutableCommand('C:/tools/agent.cmd', ['--version'], 'win32'), {
    command: 'cmd.exe', args: ['/c', 'C:/tools/agent.cmd', '--version'], isCmdShim: true,
  });
  assert.deepEqual(resolveExecutableCommand('/usr/bin/agent', ['--help'], 'linux'), {
    command: '/usr/bin/agent', args: ['--help'], isCmdShim: false,
  });
});
