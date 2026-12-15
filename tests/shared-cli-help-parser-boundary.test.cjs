'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  helpOptionClusters,
  clusterDefines,
  normalizeVersion,
  createCliCapabilityProbe,
} = require('../packages/agent/electron/shared/cliHelpParser');

test('help parser returns option clusters and supports provider-defined matching rules', () => {
  const clusters = helpOptionClusters('  -q, --query [text]  Query\n  --format=<kind>  Format\n  use --query in text');
  assert.deepEqual(clusters, [['-q', '--query'], ['--format']]);
  assert.equal(clusterDefines(clusters, { long: '--query', short: '-q' }), true);
  assert.equal(clusterDefines(clusters, { long: '--other', short: '-q' }), false);
  assert.equal(normalizeVersion('example-cli v3.4.5\n'), '3.4.5');
});

test('capability probe parameterizes required flags, result shape and command shims', async () => {
  const calls = [];
  const probe = createCliCapabilityProbe({
    displayName: 'Example CLI',
    parseCapabilities: text => ({ query: text.includes('--query'), format: text.includes('--format') }),
    requiredCapabilities: [['query', '-q/--query'], ['format', '--format']],
  });
  const result = await probe.probeCapabilities('C:/tools/example.cmd', {
    platform: 'win32',
    execFileImpl(command, args, _options, callback) {
      calls.push({ command, args });
      setImmediate(() => callback(null, args.includes('--help') ? '--query --format' : 'example v1.2.3', ''));
    },
  });
  assert.equal(result.version, '1.2.3');
  assert.equal(result.compatible, true);
  assert.deepEqual(result.missing, []);
  assert.ok(calls.every(call => call.command === 'cmd.exe' && call.args[0] === '/c'));
});

test('probe cache deduplicates calls, expires incompatible results and retries failures', async () => {
  let clock = 100;
  let help = '--query';
  let calls = 0;
  let fail = true;
  const probe = createCliCapabilityProbe({
    displayName: 'Example CLI',
    parseCapabilities: text => ({ query: text.includes('--query') }),
    requiredCapabilities: [['query', '--query']],
    incompatibleCacheTtlMs: 20,
  });
  const options = {
    now: () => clock,
    execFileImpl(_command, args, _options, callback) {
      calls += 1;
      setImmediate(() => fail ? callback(new Error('ENOENT')) : callback(null, args.includes('--help') ? help : '1.0.0', ''));
    },
  };
  await assert.rejects(probe.getCapabilities('/tool', options), /ENOENT/);
  await assert.rejects(probe.getCapabilities('/tool', options), /ENOENT/);
  assert.equal(calls, 4);
  fail = false;
  help = '';
  await Promise.all([probe.getCapabilities('/tool', options), probe.getCapabilities('/tool', options)]);
  assert.equal(calls, 6);
  await probe.getCapabilities('/tool', options);
  assert.equal(calls, 6);
  clock += 21;
  help = '--query';
  assert.equal((await probe.getCapabilities('/tool', options)).compatible, true);
  assert.equal(calls, 8);
  probe.clearCache();
  await probe.getCapabilities('/tool', options);
  assert.equal(calls, 10);
});
