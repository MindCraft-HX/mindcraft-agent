'use strict';

/**
 * CodeBuddy 面板持久化单测（P2 批次 B）。
 * 纯 JSON 原子写（tmp+rename）+ 归一化 + 损坏容错，无 Electron 依赖。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  normalizePanelState,
  createCodebuddyPanelStateStore,
} = require('../packages/agent/electron/codebuddy/panelState');

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cb-panel-'));
}

test('normalizePanelState: valid shape passthrough, invalid shape falls back to default', () => {
  const valid = normalizePanelState({ lastCwd: 'D:/w', projects: [{ id: 'proj-1' }] });
  assert.equal(valid.lastCwd, 'D:/w');
  assert.equal(valid.projects.length, 1);

  for (const bad of [null, undefined, 'x', 42, {}, { projects: 'nope' }, { lastCwd: 5 }]) {
    const normalized = normalizePanelState(bad);
    assert.deepEqual(normalized, { lastCwd: '', projects: [] });
  }
});

test('readPanelState: missing file returns default', () => {
  const store = createCodebuddyPanelStateStore({ userDataDir: makeTempDir() });
  assert.deepEqual(store.readPanelState(), { lastCwd: '', projects: [] });
});

test('writePanelState → readPanelState roundtrip (atomic tmp+rename)', () => {
  const dir = makeTempDir();
  const store = createCodebuddyPanelStateStore({ userDataDir: dir });
  const payload = {
    lastCwd: 'D:/workspace',
    projects: [{
      id: 'proj-1', name: 'mindcraft', cwd: 'D:/workspace', cwdLocked: true,
      chats: [{ id: 'chat-1', name: 'hello', sessionId: 'codebuddy-session-1-1', messages: [] }],
    }],
  };
  store.writePanelState(payload);

  assert.equal(store.panelStateFile, path.join(dir, 'codebuddy', 'panel-state.json'));
  assert.ok(fs.existsSync(store.panelStateFile));
  // 原子写：不留 tmp 残留
  const siblings = fs.readdirSync(path.join(dir, 'codebuddy'));
  assert.ok(siblings.every(name => name === 'panel-state.json'), `unexpected tmp files: ${siblings}`);

  const loaded = store.readPanelState();
  assert.equal(loaded.lastCwd, 'D:/workspace');
  assert.equal(loaded.projects.length, 1);
  assert.equal(loaded.projects[0].chats[0].sessionId, 'codebuddy-session-1-1');
});

test('readPanelState: corrupted JSON falls back to default (no throw)', () => {
  const dir = makeTempDir();
  const store = createCodebuddyPanelStateStore({ userDataDir: dir });
  fs.mkdirSync(path.join(dir, 'codebuddy'), { recursive: true });
  fs.writeFileSync(store.panelStateFile, '{ broken json', 'utf8');
  const warns = [];
  const store2 = createCodebuddyPanelStateStore({
    userDataDir: dir,
    consoleImpl: { warn: (...args) => warns.push(args.join(' ')) },
  });
  assert.deepEqual(store2.readPanelState(), { lastCwd: '', projects: [] });
  assert.ok(warns.some(w => w.includes('readPanelState failed')));
});

test('readPanelState: non-object payload falls back to default', () => {
  const dir = makeTempDir();
  const store = createCodebuddyPanelStateStore({ userDataDir: dir });
  fs.mkdirSync(path.join(dir, 'codebuddy'), { recursive: true });
  fs.writeFileSync(store.panelStateFile, JSON.stringify([1, 2, 3]), 'utf8');
  assert.deepEqual(store.readPanelState(), { lastCwd: '', projects: [] });
});

test('writePanelState creates missing directory tree', () => {
  const dir = makeTempDir();
  const store = createCodebuddyPanelStateStore({ userDataDir: dir });
  store.writePanelState({ lastCwd: '', projects: [] });
  assert.ok(fs.existsSync(path.join(dir, 'codebuddy', 'panel-state.json')));
});
