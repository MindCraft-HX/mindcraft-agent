'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  SESSION_UPDATE_TYPE_LIST,
  JSON_RPC_ERROR_CODES,
} = require('../packages/agent/electron/shared/acp/acpSchema');

const FIXTURE_DIR = path.join(__dirname, 'fixtures', 'antigravity');
function fixture(name) {
  return JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, name), 'utf8'));
}

function walk(value, visit) {
  if (!value || typeof value !== 'object') return;
  visit(value);
  if (Array.isArray(value)) {
    for (const item of value) walk(item, visit);
  } else {
    for (const item of Object.values(value)) walk(item, visit);
  }
}

test('real initialize recording locks capabilities and unauthenticated error shape', () => {
  const data = fixture('initialize-and-errors.json');
  assert.equal(data.framing, 'ndjson');
  assert.equal(data.initResp.result.protocolVersion, 1);
  assert.equal(data.initResp.result.agentCapabilities.promptCapabilities.image, true);
  assert.ok(data.initResp.result.agentCapabilities.sessionCapabilities.list);
  assert.ok(data.initResp.result.authMethods.length > 0);
  assert.equal(data.unauthenticatedSessionNewResp.error.code, JSON_RPC_ERROR_CODES.AUTHENTICATION_REQUIRED);
  assert.equal(data.unauthenticatedSessionNewResp.error.message, 'Authentication required');
});

test('real multiturn recording locks streaming chunks and ACP usage arithmetic', () => {
  const data = fixture('multiturn.json');
  assert.equal(data.turns.length, 3);
  assert.equal(data.turns[1].chunkCount, 12);
  assert.ok(data.turns[1].updates.filter(item => item.kind === 'agent_message_chunk').length > 1);
  for (const turn of data.turns) {
    const usage = turn.response.result.usage;
    assert.equal(usage.totalTokens, usage.inputTokens + usage.outputTokens + usage.cachedReadTokens);
    assert.equal(turn.response.result.stopReason, 'end_turn');
  }
  assert.equal(data.turns[2].textPreview, '8731');
  assert.equal(data.sessionNewResult.configOptions.length, 3);
});

test('real tool and permission recordings lock card correlation, diff and allow/deny paths', () => {
  const data = fixture('tools-permissions.json').results;
  const write = data.writeFileAllow;
  const options = write.permissionRequests[0].params.options;
  assert.deepEqual(options.map(option => [option.optionId, option.kind]), [
    ['allow', 'allow_once'],
    ['deny', 'reject_once'],
  ]);
  const writeCards = write.updates.map(item => item.update)
    .filter(update => ['tool_call', 'tool_call_update'].includes(update.sessionUpdate));
  assert.ok(writeCards.every(card => card.toolCallId === writeCards[0].toolCallId));
  assert.equal(writeCards.at(-1).status, 'completed');
  assert.equal(writeCards.at(-1).content[0].type, 'diff');
  assert.equal(data.runCommandReject.updates.at(-1).update.status, 'failed');
  assert.equal(data.readFile.updates.find(item => item.update.sessionUpdate === 'tool_call').update.kind, 'read');
});

test('real cancel recordings distinguish pending permission, empty generation and partial generation', () => {
  const data = fixture('cancel.json');
  assert.equal(data.permissionPending.response.result.stopReason, 'cancelled');
  assert.equal(data.permissionPending.permissionRequests.length, 1);
  assert.equal(data.generationBeforeOutput.response.result.stopReason, 'cancelled');
  assert.equal(Object.hasOwn(data.generationBeforeOutput.response.result, 'usage'), false);
  assert.equal(data.generationAfterOutput.response.result.stopReason, 'cancelled');
  assert.ok(data.generationAfterOutput.response.result.usage.totalTokens > 0);
  assert.ok(data.generationAfterOutput.chunkCount > 0);
});

test('real mode/model recordings lock return shapes and invalid-mode error code', () => {
  const calls = fixture('modes-models.json').calls;
  for (const call of calls.filter(item => ['session/set_mode', 'session/set_model'].includes(item.method) && !item.response.error)) {
    assert.deepEqual(call.response.result, {});
  }
  const config = calls.find(call => call.method === 'session/set_config_option');
  assert.equal(config.response.result.configOptions.length, 3);
  assert.equal(calls.at(-1).response.error.code, JSON_RPC_ERROR_CODES.INVALID_PARAMS);
});

test('real load/list recordings lock replay variants, result shape and not-found error', () => {
  const data = fixture('load-list.json');
  const lists = data.calls.filter(call => call.method === 'session/list');
  assert.equal(lists.length, 2);
  assert.deepEqual(lists[0].response.result, lists[1].response.result);
  assert.ok(lists[0].response.result.sessions.every(session => session.sessionId && session.cwd && session.updatedAt));
  const replay = data.calls.find(call => call.method === 'session/load' && !call.response.error);
  assert.deepEqual(replay.updatesAfter.map(item => item.sessionUpdate), [
    'user_message_chunk',
    'agent_message_chunk',
    'user_message_chunk',
    'agent_thought_chunk',
    'agent_message_chunk',
    'user_message_chunk',
    'agent_message_chunk',
  ]);
  assert.ok(replay.response.result.models);
  assert.ok(replay.response.result.modes);
  assert.ok(replay.response.result.configOptions);
  assert.equal(data.calls.at(-1).response.error.code, JSON_RPC_ERROR_CODES.SESSION_NOT_FOUND);
});

test('archived recordings cover all ten measured sessionUpdate variants', () => {
  const seen = new Set();
  for (const name of fs.readdirSync(FIXTURE_DIR).filter(file => file.endsWith('.json'))) {
    walk(fixture(name), value => {
      if (typeof value.sessionUpdate === 'string') seen.add(value.sessionUpdate);
    });
  }
  assert.deepEqual([...seen].sort(), [...SESSION_UPDATE_TYPE_LIST].sort());
});

test('archived fixtures contain no original workspace path or credential-shaped values', () => {
  for (const name of fs.readdirSync(FIXTURE_DIR).filter(file => file.endsWith('.json'))) {
    const text = fs.readFileSync(path.join(FIXTURE_DIR, name), 'utf8');
    assert.doesNotMatch(text, /公司资料|智匠MindCraft|RD开发资料|antigravity-p0|antigravity-proxy/, name);
    assert.doesNotMatch(text, /AIza[0-9A-Za-z_-]{20,}|sk-[0-9A-Za-z_-]{10,}/, name);
    assert.doesNotMatch(text, /Authorization["']?\s*[:=]\s*["']?(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/i, name);
  }
});
