'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { maskSecret, tailOfText } = require('../packages/agent/electron/shared/secretMask');

test('secret mask is provider-neutral and masks exact and structural credentials', () => {
  const key = 'example-live-key-123456';
  const masked = maskSecret(`key=${key}\nAuthorization: Bearer abcdefghijklmnop\naccess_token=abcdefgh123456`, key);
  assert.equal(masked, 'key=***\nAuthorization: ***\naccess_token=***');
  assert.equal(maskSecret('https://example.test?api_key=abcdefgh123456'), 'https://example.test?api_key=***');
  assert.equal(maskSecret('-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----'), '***');
});

test('secret mask preserves diagnostic text that does not contain credentials', () => {
  const text = 'tokens used: 123456789; password: no; exited with code 1';
  assert.equal(maskSecret(text), text);
  assert.equal(tailOfText('abcdef', 3), '…def');
  assert.equal(tailOfText('abcdef', 0), 'abcdef');
});
