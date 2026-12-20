'use strict';

/**
 * WorkBuddy 上下文窗口设置纯函数测试（解析、校验、CLI canonical 值）。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  CODEBUDDY_CONTEXT_WINDOW_MIN,
  CODEBUDDY_CONTEXT_WINDOW_MAX,
  validateCodebuddyContextWindow,
  normalizeCodebuddyContextWindow,
  normalizeCodebuddyContextWindowForCli,
} = require('../packages/agent/electron/codebuddy/contextWindow');

test('empty / auto normalizes to auto and is omitted from CLI args', () => {
  for (const value of ['', '  ', null, undefined, 'auto', 'AUTO']) {
    const result = validateCodebuddyContextWindow(value);
    assert.equal(result.ok, true);
    assert.equal(result.mode, 'auto');
    assert.equal(result.value, '');
    assert.equal(result.tokens, 0);
    assert.equal(normalizeCodebuddyContextWindowForCli(value), '');
  }
});

test('default / max keywords are accepted and canonicalized lower-case', () => {
  for (const keyword of ['default', 'max']) {
    const result = validateCodebuddyContextWindow(` ${keyword.toUpperCase()} `);
    assert.deepEqual(result, { ok: true, mode: keyword, value: keyword, tokens: 0, error: '' });
    assert.equal(normalizeCodebuddyContextWindowForCli(keyword), keyword);
  }
});

test('custom token counts are validated against the supported range', () => {
  const min = validateCodebuddyContextWindow(CODEBUDDY_CONTEXT_WINDOW_MIN);
  assert.equal(min.ok, true);
  assert.equal(min.mode, 'custom');
  assert.equal(min.value, String(CODEBUDDY_CONTEXT_WINDOW_MIN));
  assert.equal(min.tokens, CODEBUDDY_CONTEXT_WINDOW_MIN);

  for (const value of [200000, '131072', CODEBUDDY_CONTEXT_WINDOW_MAX]) {
    const result = validateCodebuddyContextWindow(value);
    assert.equal(result.ok, true, `${value} should be accepted`);
    assert.equal(result.mode, 'custom');
    assert.equal(result.value, String(value));
    assert.equal(result.tokens, Number(value));
  }

  for (const value of [0, -1, 31999, 2000001, 131072.5, '400k', '1m', '12abc', ' ', true, {}, []]) {
    const result = validateCodebuddyContextWindow(value);
    if (String(value).trim().toLowerCase() === '') continue;
    assert.equal(result.ok, false, `${JSON.stringify(value)} should be rejected`);
    assert.ok(['invalid', 'range'].includes(result.error));
    assert.equal(normalizeCodebuddyContextWindowForCli(value), '');
  }
});

test('range errors are distinguished from non-numeric input', () => {
  assert.equal(validateCodebuddyContextWindow(31000).error, 'range');
  assert.equal(validateCodebuddyContextWindow(CODEBUDDY_CONTEXT_WINDOW_MAX + 1).error, 'range');
  assert.equal(validateCodebuddyContextWindow('400k').error, 'invalid');
  assert.equal(validateCodebuddyContextWindow('abc').error, 'invalid');
});

test('stored invalid values fall back to auto without throwing', () => {
  const result = normalizeCodebuddyContextWindow('corrupted');
  assert.equal(result.ok, false);
  assert.equal(result.mode, 'auto');
  assert.equal(result.value, '');
});
