'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { installExitForensics, installPowerForensics } = require('../electron/mainModules/exitForensics');

function makeHarness() {
  const events = [];
  return {
    events,
    log(event, fields) { events.push({ event, fields }); },
    proc: new EventEmitter(),
    appObj: new EventEmitter(),
    pm: new EventEmitter(),
  };
}

test('installExitForensics 落 main:forensics-ready（含 pid）', () => {
  const h = makeHarness();
  h.proc.pid = 4321;
  installExitForensics({ processObj: h.proc, appObj: h.appObj, log: h.log });
  const ready = h.events.filter(e => e.event === 'main:forensics-ready');
  assert.strictEqual(ready.length, 1);
  assert.strictEqual(ready[0].fields.pid, 4321);
});

test('uncaughtException 落日志（name/message/stack，600 字截断）且不向外抛', () => {
  const h = makeHarness();
  installExitForensics({ processObj: h.proc, appObj: h.appObj, log: h.log });
  const err = new Error('boom'.repeat(500));
  assert.doesNotThrow(() => h.proc.emit('uncaughtException', err));
  const [hit] = h.events.filter(e => e.event === 'main:uncaught-exception');
  assert.ok(hit, '应有 main:uncaught-exception');
  assert.strictEqual(hit.fields.name, 'Error');
  assert.ok(hit.fields.message.length <= 600);
  assert.ok(hit.fields.stack.length <= 600);
});

test('unhandledRejection：Error 取 stack，非 Error 取字符串', () => {
  const h = makeHarness();
  installExitForensics({ processObj: h.proc, appObj: h.appObj, log: h.log });
  h.proc.emit('unhandledRejection', new Error('late reject'));
  h.proc.emit('unhandledRejection', 'plain reason');
  const hits = h.events.filter(e => e.event === 'main:unhandled-rejection');
  assert.strictEqual(hits.length, 2);
  assert.ok(hits[0].fields.reason.includes('late reject'));
  assert.strictEqual(hits[1].fields.reason, 'plain reason');
});

test('child-process-gone 落 type/reason/exitCode/name（GPU 崩溃路径）', () => {
  const h = makeHarness();
  installExitForensics({ processObj: h.proc, appObj: h.appObj, log: h.log });
  h.appObj.emit('child-process-gone', {}, { type: 'GPU', reason: 'crashed', exitCode: 255, name: 'gpu' });
  const [hit] = h.events.filter(e => e.event === 'main:child-process-gone');
  assert.ok(hit);
  assert.strictEqual(hit.fields.type, 'GPU');
  assert.strictEqual(hit.fields.reason, 'crashed');
  assert.strictEqual(hit.fields.exitCode, 255);
  assert.strictEqual(hit.fields.name, 'gpu');
});

test('web-contents-created → render-process-gone 落 reason/exitCode/url', () => {
  const h = makeHarness();
  installExitForensics({ processObj: h.proc, appObj: h.appObj, log: h.log });
  const contents = new EventEmitter();
  contents.getURL = () => 'file:///D:/work/index.html';
  h.appObj.emit('web-contents-created', {}, contents);
  contents.emit('render-process-gone', {}, { reason: 'oom', exitCode: 5 });
  const [hit] = h.events.filter(e => e.event === 'main:render-process-gone');
  assert.ok(hit);
  assert.strictEqual(hit.fields.reason, 'oom');
  assert.strictEqual(hit.fields.exitCode, 5);
  assert.strictEqual(hit.fields.url, 'file:///D:/work/index.html');
});

test('webContents 已销毁（getURL 抛错）时 url 留空不炸', () => {
  const h = makeHarness();
  installExitForensics({ processObj: h.proc, appObj: h.appObj, log: h.log });
  const contents = new EventEmitter();
  contents.getURL = () => { throw new Error('destroyed'); };
  h.appObj.emit('web-contents-created', {}, contents);
  assert.doesNotThrow(() => contents.emit('render-process-gone', {}, { reason: 'killed' }));
  const [hit] = h.events.filter(e => e.event === 'main:render-process-gone');
  assert.strictEqual(hit.fields.url, '');
  assert.strictEqual(hit.fields.reason, 'killed');
});

test('退出路径三事件均可落痕（before-quit / will-quit / window-all-closed）', () => {
  const h = makeHarness();
  installExitForensics({ processObj: h.proc, appObj: h.appObj, log: h.log });
  h.appObj.emit('window-all-closed');
  h.appObj.emit('before-quit');
  h.appObj.emit('will-quit');
  const names = h.events.map(e => e.event);
  assert.ok(names.includes('main:window-all-closed'));
  assert.ok(names.includes('main:before-quit'));
  assert.ok(names.includes('main:will-quit'));
});

test('installPowerForensics：suspend/resume/on-ac/on-battery/lock/unlock 全覆盖', () => {
  const h = makeHarness();
  h.pm.isOnBatteryPower = () => true;
  installPowerForensics({ powerMonitorObj: h.pm, log: h.log });
  h.pm.emit('suspend');
  h.pm.emit('resume');
  h.pm.emit('on-ac');
  h.pm.emit('on-battery');
  h.pm.emit('lock-screen');
  h.pm.emit('unlock-screen');
  const names = h.events.map(e => e.event);
  for (const n of ['power:suspend', 'power:resume', 'power:on-ac', 'power:on-battery', 'power:lock-screen', 'power:unlock-screen']) {
    assert.ok(names.includes(n), `缺少 ${n}`);
  }
  const resume = h.events.find(e => e.event === 'power:resume');
  assert.strictEqual(resume.fields.onBattery, true);
});

test('resume 时 isOnBatteryPower 抛错/缺失 → onBattery 留空不炸', () => {
  const h = makeHarness();
  installPowerForensics({ powerMonitorObj: h.pm, log: h.log });
  assert.doesNotThrow(() => h.pm.emit('resume'));
  const resume = h.events.find(e => e.event === 'power:resume');
  assert.strictEqual(resume.fields.onBattery, '');
});

test('emitter 缺失（on 不可用）时静默不抛 —— 取证不能反噬启动', () => {
  assert.doesNotThrow(() => {
    installExitForensics({ processObj: {}, appObj: { on: null }, log: () => {} });
    installPowerForensics({ powerMonitorObj: undefined, log: () => {} });
  });
});
