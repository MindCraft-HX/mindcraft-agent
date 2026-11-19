'use strict';

/**
 * 渠道移植三类协议转换单测（P2 批次 A；A.8 规格，脱敏 fixtures——
 * key 一律 'TEST-KEY' 形态占位，密钥零落盘）。
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  portProviderToCodebuddy,
  classifyApiFormat,
  chatCompletionsUrl,
  makeEnvVarName,
  ENV_VAR_PREFIX,
  MANUAL_ENDPOINT_CANDIDATES,
} = require('../packages/agent/electron/codebuddy/channelPort');

const K = 'TEST-KEY-PLACEHOLDER';

test('classifyApiFormat: normalized aliases', () => {
  assert.equal(classifyApiFormat({ apiFormat: 'chat' }), 'chat');
  assert.equal(classifyApiFormat({ apiFormat: 'OpenAI-Chat' }), 'chat');
  assert.equal(classifyApiFormat({ apiFormat: 'responses' }), 'responses');
  assert.equal(classifyApiFormat({ apiFormat: 'openai' }), 'responses');
  assert.equal(classifyApiFormat({ apiFormat: 'anthropic' }), 'anthropic');
  assert.equal(classifyApiFormat({ apiFormat: 'claude' }), 'anthropic');
  assert.equal(classifyApiFormat({}), 'unknown');
  assert.equal(classifyApiFormat({ apiFormat: 'grpc' }), 'unknown');
});

test('chat conversion: appends /chat/completions exactly once', () => {
  assert.equal(chatCompletionsUrl('https://api.kimi.com/coding/v1/'), 'https://api.kimi.com/coding/v1/chat/completions');
  assert.equal(chatCompletionsUrl('https://api.kimi.com/coding/v1/chat/completions'), 'https://api.kimi.com/coding/v1/chat/completions');
  assert.equal(chatCompletionsUrl(''), '');
});

test('chat channel (kimi coding plan shape) ports directly', () => {
  const result = portProviderToCodebuddy({
    name: 'kimi-coding-plan',
    config: { apiFormat: 'chat', url: 'https://api.kimi.com/coding/v1', key: K, model: 'kimi-k3' },
  });
  assert.equal(result.ok, true);
  assert.equal(result.protocol, 'chat');
  assert.equal(result.baseUrl, 'https://api.kimi.com/coding/v1/chat/completions');
  assert.equal(result.model, 'kimi-k3');
  assert.deepEqual(result.runtime, { apiKey: K, baseUrl: 'https://api.kimi.com/coding/v1/chat/completions', model: 'kimi-k3' });
});

test('responses channel (GLM coding plan shape) ports directly', () => {
  const result = portProviderToCodebuddy({
    name: 'GLM Codingplan',
    config: { apiFormat: 'responses', url: 'https://open.bigmodel.cn/api/v1', key: K, model: 'GLM-5.3' },
  });
  assert.equal(result.ok, true);
  assert.equal(result.protocol, 'responses');
  assert.equal(result.baseUrl, 'https://open.bigmodel.cn/api/v1');
  assert.equal(result.modelsEntry, undefined); // 默认不带 modelsMode
});

test('anthropic channel maps to same-vendor OpenAI endpoint: bigmodel', () => {
  const result = portProviderToCodebuddy({
    name: 'GLM-CodingPlan(claude)',
    config: { apiFormat: 'anthropic', url: 'https://open.bigmodel.cn/api/anthropic', key: K, model: 'GLM-5.3' },
  });
  assert.equal(result.ok, true);
  assert.equal(result.baseUrl, 'https://open.bigmodel.cn/api/v1');
  assert.equal(result.protocol, 'responses');
  assert.ok(result.warnings.some(w => w.includes('zhipu')));
});

test('anthropic channel maps to same-vendor endpoint: kimi → coding/v1 chat', () => {
  const result = portProviderToCodebuddy({
    name: 'kimi-claude',
    config: { apiFormat: 'anthropic', url: 'https://api.kimi.com/coding/', key: K, model: 'kimi-k3' },
  });
  assert.equal(result.ok, true);
  assert.equal(result.protocol, 'chat');
  assert.equal(result.baseUrl, 'https://api.kimi.com/coding/v1/chat/completions');
});

test('anthropic channel maps to same-vendor endpoint: mindcraft relay', () => {
  const result = portProviderToCodebuddy({
    name: 'MindCraft-claude',
    config: { apiFormat: 'anthropic', url: 'https://api.mindcraft.com.cn/claude', key: K, model: 'm1' },
  });
  assert.equal(result.ok, true);
  assert.equal(result.baseUrl, 'https://api.mindcraft.com.cn/v1');
});

test('anthropic channel without vendor match (doubao) lists candidates instead of guessing', () => {
  const result = portProviderToCodebuddy({
    name: 'DouBaoSeed',
    config: { apiFormat: 'anthropic', url: 'https://ark.cn-beijing.volces.com/api/coding', key: K, model: 'doubao-seed' },
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'anthropic_no_vendor_endpoint');
  assert.ok(result.candidates.length >= 1);
  assert.ok(MANUAL_ENDPOINT_CANDIDATES.some(c => /volcengine|doubao/i.test(c.vendor)));
});

test('unknown api format and missing url are rejected', () => {
  assert.equal(portProviderToCodebuddy({ name: 'x', config: { url: 'https://a', key: K } }).reason, 'unknown_api_format');
  assert.equal(portProviderToCodebuddy({ name: 'x', config: { apiFormat: 'chat', key: K } }).reason, 'missing_base_url');
});

test('warnings for missing key and missing model', () => {
  const noKey = portProviderToCodebuddy({ name: 'x', config: { apiFormat: 'chat', url: 'https://a/v1' } });
  assert.equal(noKey.ok, true);
  assert.ok(noKey.warnings.some(w => w.includes('API Key')));
  const noModel = portProviderToCodebuddy({ name: 'x', config: { apiFormat: 'responses', url: 'https://a/v1', key: K } });
  assert.ok(noModel.warnings.some(w => w.includes('真实模型名')));
});

test('modelsMode: apiKey uses ${VAR} reference, never plaintext', () => {
  const result = portProviderToCodebuddy({
    name: 'GLM Codingplan',
    config: { apiFormat: 'responses', url: 'https://open.bigmodel.cn/api/v1', key: K, model: 'GLM-5.3' },
  }, { modelsMode: true });
  assert.match(result.modelsEntry.apiKey, /^\$\{MC_CB_PORT_[0-9A-F]{8}\}$/);
  assert.ok(!JSON.stringify(result.modelsEntry).includes(K));
  assert.equal(result.modelsEntry.id, 'GLM-5.3');
  assert.equal(result.modelsEntry.api, 'openai-responses');
  assert.equal(result.modelsEntry.url, 'https://open.bigmodel.cn/api/v1');
  assert.deepEqual(result.envBindings, [{ envVar: result.envVarName }]);
});

test('modelsMode: missing model falls back to placeholder id with warning', () => {
  const result = portProviderToCodebuddy({
    name: 'relay',
    config: { apiFormat: 'chat', url: 'https://api.kimi.com/coding/v1', key: K, models: [{ name: 'kimi-k3' }] },
  }, { modelsMode: true });
  assert.equal(result.model, 'kimi-k3'); // models 列表回退
  const result2 = portProviderToCodebuddy({
    name: 'relay',
    config: { apiFormat: 'chat', url: 'https://api.kimi.com/coding/v1', key: K },
  }, { modelsMode: true });
  assert.equal(result2.modelsEntry.id, 'custom-model');
});

test('makeEnvVarName: stable, prefixed, uppercase hex', () => {
  const a = makeEnvVarName('seed|url');
  const b = makeEnvVarName('seed|url');
  assert.equal(a, b);
  assert.match(a, new RegExp(`^${ENV_VAR_PREFIX}_[0-9A-F]{8}$`));
  assert.notEqual(a, makeEnvVarName('other-seed'));
});
