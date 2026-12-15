'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  AcpPermissionHandler,
  PERMISSION_POLICIES,
  selectedOutcome,
  cancelledOutcome,
} = require('../packages/agent/electron/shared/acp/acpPermission');

const OPTIONS = [
  { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
  { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
];

function params(sessionId = 'session-1') {
  return {
    sessionId,
    toolCall: { toolCallId: 'call-1', status: 'pending', kind: 'edit' },
    options: OPTIONS,
  };
}

test('automatic allow selects allow_once with the measured response shape', async () => {
  const handler = new AcpPermissionHandler({ policy: PERMISSION_POLICIES.ALLOW });
  assert.deepEqual(await handler.handle(params(), { id: 'request-1' }), selectedOutcome('allow'));
  assert.deepEqual(selectedOutcome('allow'), {
    outcome: { outcome: 'selected', optionId: 'allow' },
  });
});

test('automatic deny selects reject_once and is the safe default', async () => {
  const handler = new AcpPermissionHandler();
  assert.deepEqual(await handler.handle(params(), { id: 'request-1' }), selectedOutcome('deny'));
});

test('UI callback can stay pending, respond explicitly, and cancel all requests for a turn', async () => {
  const seen = [];
  const handler = new AcpPermissionHandler({
    policy: PERMISSION_POLICIES.CALLBACK,
    onRequest(request) { seen.push(request); },
  });
  const first = handler.handle(params(), { id: 'request-1' });
  const second = handler.handle({ ...params(), toolCall: { toolCallId: 'call-2' } }, { id: 'request-2' });
  assert.equal(handler.getPendingRequests('session-1').length, 2);
  assert.equal(seen[0].respond('allow'), true);
  assert.deepEqual(await first, selectedOutcome('allow'));
  assert.equal(seen[0].respond('deny'), false, 'settled requests cannot be answered twice');
  assert.equal(handler.cancelSession('session-1'), 1);
  assert.deepEqual(await second, cancelledOutcome());
  assert.deepEqual(cancelledOutcome(), { outcome: { outcome: 'cancelled' } });
  assert.equal(handler.getPendingRequests().length, 0);
});

test('async UI decisions and callback failures cannot leave permission requests hanging', async () => {
  const asyncHandler = new AcpPermissionHandler({
    policy: PERMISSION_POLICIES.CALLBACK,
    async onRequest() { return { optionId: 'deny' }; },
  });
  assert.deepEqual(await asyncHandler.handle(params(), { id: 1 }), selectedOutcome('deny'));

  const failingHandler = new AcpPermissionHandler({
    policy: PERMISSION_POLICIES.CALLBACK,
    async onRequest() { throw new Error('UI unavailable'); },
  });
  assert.deepEqual(await failingHandler.handle(params(), { id: 2 }), cancelledOutcome());
});

test('cancellation is scoped to one session and rejects unknown option ids', async () => {
  const requests = [];
  const handler = new AcpPermissionHandler({
    policy: PERMISSION_POLICIES.CALLBACK,
    onRequest(request) { requests.push(request); },
  });
  const first = handler.handle(params('one'), { id: 1 });
  const second = handler.handle(params('two'), { id: 2 });
  assert.throws(() => requests[0].respond('not-offered'), /Unknown permission optionId/);
  assert.equal(handler.cancelSession('one'), 1);
  assert.deepEqual(await first, cancelledOutcome());
  assert.equal(handler.getPendingRequests('two').length, 1);
  requests[1].respond('allow');
  assert.deepEqual(await second, selectedOutcome('allow'));
});
