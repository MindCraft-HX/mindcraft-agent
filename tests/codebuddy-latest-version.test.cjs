'use strict';

/**
 * 设置页「检查更新」的版本查询（上线前审查 E3：带时限、查状态码、镜像站失败换官方源）。
 * https 用假实现，不发任何真实请求。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');

const {
  REGISTRY_URLS,
  fetchCodebuddyLatestVersion,
} = require('../packages/agent/electron/codebuddy/latestVersion');

const MIRROR = 'https://mirror.test/@tencent-ai/codebuddy-code/latest';
const OFFICIAL = 'https://official.test/@tencent-ai/codebuddy-code/latest';
const URLS = [MIRROR, OFFICIAL];

/** 每次请求的时限要明显小于整体时限（第一个源挂住时第二个源才有机会） */
const OPTS = { urls: URLS, perRequestTimeoutMs: 60, totalTimeoutMs: 400 };

function makeRes(statusCode = 200) {
  const res = new EventEmitter();
  res.statusCode = statusCode;
  res.setEncoding = () => {};
  res.resume = () => { res.resumed = true; };
  return res;
}

/**
 * 假的 https。handlers[url](req, cb) 决定这次请求怎么收场；没有 handler = 连接一直挂着。
 * calls 记录请求过的 URL；destroyed 记录被销毁的请求。
 */
function fakeHttps(handlers = {}) {
  const state = { calls: [], destroyed: [] };
  const https = {
    get(url, cb) {
      const req = new EventEmitter();
      req.destroy = () => { state.destroyed.push(url); };
      state.calls.push(url);
      process.nextTick(() => { if (handlers[url]) handlers[url](req, cb); });
      return req;
    },
  };
  return { https, state };
}

const ok = (version) => (req, cb) => {
  const res = makeRes();
  cb(res);
  res.emit('data', JSON.stringify({ version, name: '@tencent-ai/codebuddy-code' }));
  res.emit('end');
};
const networkError = (code, message) => (req) => {
  const err = new Error(message);
  err.code = code;
  req.emit('error', err);
};
const status = (code) => (req, cb) => {
  const res = makeRes(code);
  cb(res);
  res.emit('data', '{"error":"not found"}');
  res.emit('end');
};
const body = (text) => (req, cb) => {
  const res = makeRes();
  cb(res);
  res.emit('data', text);
  res.emit('end');
};

test('default sources: mirror first, official registry as fallback', () => {
  assert.equal(REGISTRY_URLS.length, 2);
  assert.match(REGISTRY_URLS[0], /^https:\/\/registry\.npmmirror\.com\/@tencent-ai\/codebuddy-code\/latest$/);
  assert.match(REGISTRY_URLS[1], /^https:\/\/registry\.npmjs\.org\/@tencent-ai\/codebuddy-code\/latest$/);
});

test('mirror answers: the version is returned and the official registry is not contacted', async () => {
  const { https, state } = fakeHttps({ [MIRROR]: ok('2.186.0') });
  assert.deepEqual(await fetchCodebuddyLatestVersion({ ...OPTS, https }), { ok: true, version: '2.186.0' });
  assert.deepEqual(state.calls, [MIRROR]);
});

test('E3: a mirror that never answers is abandoned after the per-request timeout and the official registry answers', async () => {
  // 修复前：https.get 没有时限，请求一直挂着——「检查更新」永远停在「检查中」
  const { https, state } = fakeHttps({ [OFFICIAL]: ok('2.187.0') });
  const started = Date.now();
  const result = await fetchCodebuddyLatestVersion({ ...OPTS, https });
  assert.deepEqual(result, { ok: true, version: '2.187.0' });
  assert.ok(Date.now() - started < OPTS.totalTimeoutMs, '没有等满整体时限');
  assert.deepEqual(state.calls, [MIRROR, OFFICIAL]);
  assert.ok(state.destroyed.includes(MIRROR), '挂住的请求被销毁，不留着占连接');
});

test('E3: every source hanging resolves as timeout within the total budget', async () => {
  const { https, state } = fakeHttps();
  const started = Date.now();
  const result = await fetchCodebuddyLatestVersion({ ...OPTS, https });
  const elapsed = Date.now() - started;
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'timeout');
  assert.ok(elapsed >= OPTS.perRequestTimeoutMs * 2 - 30, `两个源各等到各自的时限：${elapsed}ms`);
  assert.ok(elapsed < OPTS.totalTimeoutMs + 500, `不超过整体时限：${elapsed}ms`);
  assert.equal(state.destroyed.length, 2);
});

test('E3: the total budget is a hard ceiling even with many hanging sources', async () => {
  const urls = ['https://h1.test/latest', 'https://h2.test/latest', 'https://h3.test/latest', 'https://h4.test/latest'];
  const { https, state } = fakeHttps();
  const started = Date.now();
  const result = await fetchCodebuddyLatestVersion({ https, urls, perRequestTimeoutMs: 5000, totalTimeoutMs: 150 });
  assert.equal(result.reason, 'timeout');
  assert.ok(Date.now() - started < 150 + 500, '单次时限再长，也受整体时限约束');
  assert.ok(state.calls.length < urls.length, '整体时限用完后不再发起后面的请求');
});

test('mirror network error → the official registry is tried next', async () => {
  const { https, state } = fakeHttps({
    [MIRROR]: networkError('ENOTFOUND', 'getaddrinfo ENOTFOUND registry.npmmirror.com'),
    [OFFICIAL]: ok('2.188.0'),
  });
  assert.deepEqual(await fetchCodebuddyLatestVersion({ ...OPTS, https }), { ok: true, version: '2.188.0' });
  assert.deepEqual(state.calls, [MIRROR, OFFICIAL]);
});

test('E3: a non-200 mirror response is reported as an HTTP status and falls back', async () => {
  // 修复前：状态码不看，404 的响应体拿去 JSON.parse，报的是「解析失败」
  const { https } = fakeHttps({ [MIRROR]: status(404), [OFFICIAL]: ok('2.189.0') });
  assert.deepEqual(await fetchCodebuddyLatestVersion({ ...OPTS, https }), { ok: true, version: '2.189.0' });
});

test('mirror returns something that is not JSON → parse failure → falls back', async () => {
  const { https } = fakeHttps({ [MIRROR]: body('<html>captcha</html>'), [OFFICIAL]: ok('2.190.0') });
  assert.deepEqual(await fetchCodebuddyLatestVersion({ ...OPTS, https }), { ok: true, version: '2.190.0' });
});

test('a 200 response without a version field is not a success', async () => {
  // 修复前：{ ok:true, version:null }，界面提示「查询最新版本失败:」后面空着
  const { https } = fakeHttps({ [MIRROR]: body('{"name":"x"}'), [OFFICIAL]: body('{"dist-tags":{}}') });
  const result = await fetchCodebuddyLatestVersion({ ...OPTS, https });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'parse');
});

test('all sources fail with network errors → reason network, the last message is kept', async () => {
  const { https } = fakeHttps({
    [MIRROR]: networkError('ECONNREFUSED', 'connect ECONNREFUSED 1.2.3.4:443'),
    [OFFICIAL]: networkError('ECONNRESET', 'read ECONNRESET'),
  });
  const result = await fetchCodebuddyLatestVersion({ ...OPTS, https });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'network');
  assert.equal(result.error, 'read ECONNRESET');
});

test('a connect timeout reported as a socket error also counts as a timeout', async () => {
  const { https } = fakeHttps({ [MIRROR]: networkError('ETIMEDOUT', 'connect ETIMEDOUT'), [OFFICIAL]: networkError('ETIMEDOUT', 'connect ETIMEDOUT') });
  const result = await fetchCodebuddyLatestVersion({ ...OPTS, https });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'timeout');
});

test('all sources return unparsable bodies → reason parse', async () => {
  const { https } = fakeHttps({ [MIRROR]: body('garbage'), [OFFICIAL]: body('') });
  const result = await fetchCodebuddyLatestVersion({ ...OPTS, https });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'parse');
});

test('mirror garbage + official 503 → the last failure (the HTTP status) is what gets reported', async () => {
  const { https } = fakeHttps({ [MIRROR]: body('garbage'), [OFFICIAL]: status(503) });
  const result = await fetchCodebuddyLatestVersion({ ...OPTS, https });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'network');
  assert.equal(result.error, 'HTTP 503');
});

test('an oversized response body is rejected without buffering it, and the next source is tried', async () => {
  const big = 'x'.repeat(300 * 1024);
  const { https, state } = fakeHttps({
    [MIRROR]: (req, cb) => { const res = makeRes(); cb(res); res.emit('data', big); res.emit('data', big); },
    [OFFICIAL]: ok('2.192.0'),
  });
  assert.deepEqual(await fetchCodebuddyLatestVersion({ ...OPTS, https }), { ok: true, version: '2.192.0' });
  assert.ok(state.destroyed.includes(MIRROR), '超大响应的连接被切断');
});

test('all sources failing with an oversized body reports it as the error', async () => {
  const big = 'x'.repeat(300 * 1024);
  const { https } = fakeHttps({ [MIRROR]: body(big), [OFFICIAL]: body(big) });
  const result = await fetchCodebuddyLatestVersion({ ...OPTS, https });
  assert.equal(result.ok, false);
  assert.match(result.error, /too large/);
});

test('a response that stalls after the headers is cut by the request timeout', async () => {
  const { https } = fakeHttps({
    [MIRROR]: (req, cb) => { const res = makeRes(); cb(res); res.emit('data', '{"vers'); },
    [OFFICIAL]: ok('2.191.0'),
  });
  assert.deepEqual(await fetchCodebuddyLatestVersion({ ...OPTS, https }), { ok: true, version: '2.191.0' });
});
