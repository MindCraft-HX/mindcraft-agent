'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createPanelStateStore } = require('../packages/agent/electron/shared/panelStateStore');

function makeStore(overrides = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-panel-state-'));
  return createPanelStateStore({
    filePath: path.join(directory, 'nested', 'state.json'),
    defaultState: { project: '', items: [] },
    normalize: value => value && Array.isArray(value.items)
      ? { project: String(value.project || ''), items: value.items }
      : { project: '', items: [] },
    consoleImpl: { warn: () => {} },
    ...overrides,
  });
}

test('panel state factory writes JSON atomically and round-trips normalized state', () => {
  const store = makeStore();
  assert.deepEqual(store.readState(), { project: '', items: [] });
  assert.deepEqual(store.writeState({ project: 'D:/repo', items: [{ id: 1 }] }), { ok: true, error: '' });
  assert.deepEqual(store.readState(), { project: 'D:/repo', items: [{ id: 1 }] });
  assert.deepEqual(fs.readdirSync(path.dirname(store.stateFile)), ['state.json']);
});

test('invalid JSON and invalid shapes return independent defaults', () => {
  const store = makeStore();
  fs.mkdirSync(path.dirname(store.stateFile), { recursive: true });
  fs.writeFileSync(store.stateFile, '{broken');
  const first = store.readState();
  first.project = 'local-only';
  assert.deepEqual(store.readState(), { project: '', items: [] });
  fs.writeFileSync(store.stateFile, JSON.stringify({ project: 42 }));
  assert.deepEqual(store.readState(), { project: '', items: [] });
});

test('write failure returns the system code and leaves the previous file intact', () => {
  const store = makeStore();
  store.writeState({ project: 'before', items: [] });
  const fsImpl = Object.create(fs);
  fsImpl.renameSync = () => {
    const error = new Error('rename denied');
    error.code = 'EPERM';
    throw error;
  };
  const failing = makeStore({ filePath: store.stateFile, fsImpl });
  assert.deepEqual(failing.writeState({ project: 'after', items: [] }), { ok: false, error: 'EPERM' });
  assert.equal(store.readState().project, 'before');
});
