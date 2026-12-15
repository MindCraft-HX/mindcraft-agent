'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  ACP_METHODS,
  SESSION_UPDATE_TYPES,
  SESSION_UPDATE_TYPE_LIST,
  TOOL_KINDS,
  TOOL_STATUSES,
  STOP_REASONS,
  JSON_RPC_ERROR_CODES,
} = require('../packages/agent/electron/shared/acp/acpSchema');

test('ACP schema exposes every measured method and all ten session update variants', () => {
  assert.deepEqual(ACP_METHODS, {
    INITIALIZE: 'initialize',
    AUTHENTICATE: 'authenticate',
    SESSION_NEW: 'session/new',
    SESSION_LOAD: 'session/load',
    SESSION_LIST: 'session/list',
    SESSION_PROMPT: 'session/prompt',
    SESSION_CANCEL: 'session/cancel',
    SESSION_UPDATE: 'session/update',
    SESSION_REQUEST_PERMISSION: 'session/request_permission',
    SESSION_SET_MODE: 'session/set_mode',
    SESSION_SET_MODEL: 'session/set_model',
    SESSION_SET_CONFIG_OPTION: 'session/set_config_option',
  });
  assert.equal(SESSION_UPDATE_TYPE_LIST.length, 10);
  assert.equal(new Set(SESSION_UPDATE_TYPE_LIST).size, 10);
  for (const value of Object.values(SESSION_UPDATE_TYPES)) {
    assert.ok(SESSION_UPDATE_TYPE_LIST.includes(value));
  }
});

test('ACP schema locks tool, stop-reason and protocol error values', () => {
  assert.equal(TOOL_KINDS.READ, 'read');
  assert.equal(TOOL_KINDS.EXECUTE, 'execute');
  assert.equal(TOOL_STATUSES.IN_PROGRESS, 'in_progress');
  assert.equal(TOOL_STATUSES.FAILED, 'failed');
  assert.equal(STOP_REASONS.END_TURN, 'end_turn');
  assert.equal(STOP_REASONS.CANCELLED, 'cancelled');
  assert.equal(JSON_RPC_ERROR_CODES.AUTHENTICATION_REQUIRED, -32000);
  assert.equal(JSON_RPC_ERROR_CODES.SESSION_NOT_FOUND, -32002);
  assert.equal(JSON_RPC_ERROR_CODES.INVALID_PARAMS, -32602);
});
