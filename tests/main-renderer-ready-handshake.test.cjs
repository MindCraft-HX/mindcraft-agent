'use strict';

/**
 * 主窗口就绪握手契约：系统转交的关联文档（冷启动参数 / 窗口就绪前的 second-instance）
 * 只在渲染端注册完 OPEN_MD_VIEWER 监听之后投递。
 *
 * 回归背景（2026-11-27 E2E 实测）：原先在 ready-to-show 投递，而 ready-to-show 在
 * 首帧（DOMContentLoaded 前后）触发，比懒加载路由组件 Main.vue 挂载早 100~500 ms；
 * OPEN_MD_VIEWER 落到还没注册监听的渲染端被丢弃，载荷永远留在 main 的 pending 队列——
 * "应用未运行时双击 .md 有时打不开"。
 *
 * electron/main.js 是线性启动脚本（纯 node 下无法 require），沿用源码结构断言
 * （与 claude-settings-boundary / main-single-instance 同风格）；真实时序由
 * tests/e2e/repro-md-associated-open-second-instance.cjs --mode cold 覆盖。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const mainSource = read('electron/main.js');
const preloadSource = read('electron/preload.js');
const mainVueSource = read('src/Main.vue');
const { CORE_CHANNELS } = require('../packages/agent/shared/ipcChannels');

test('handshake channel is registered and preload exposes it as a fire-and-forget signal', () => {
  assert.equal(CORE_CHANNELS.MAIN_RENDERER_READY, 'main-renderer-ready');
  assert.match(
    preloadSource,
    /notifyMainRendererReady:\s*\(\)\s*=>\s*ipcRenderer\.send\(CORE_CHANNELS\.MAIN_RENDERER_READY\)/,
  );
});

test('Main.vue announces readiness inside onMounted, after registering the OPEN_MD_VIEWER listener', () => {
  const mountedAt = mainVueSource.indexOf('onMounted(async () => {');
  assert.ok(mountedAt >= 0, 'Main.vue onMounted not found');
  const unmountedAt = mainVueSource.indexOf('onUnmounted(', mountedAt);
  assert.ok(unmountedAt > mountedAt, 'Main.vue onUnmounted not found');
  const body = mainVueSource.slice(mountedAt, unmountedAt);
  const registerAt = body.indexOf('onOpenMdViewer?.(');
  const readyAt = body.indexOf('notifyMainRendererReady?.()');
  assert.ok(registerAt >= 0, 'onOpenMdViewer listener registration not found in onMounted');
  assert.ok(readyAt > registerAt, 'readiness must be announced AFTER the OPEN_MD_VIEWER listener exists');
});

test('main flushes queued associated documents on the handshake only — never on ready-to-show', () => {
  // ready-to-show：只负责显示窗口
  const readyToShow = /win\.once\("ready-to-show",\s*\(\)\s*=>\s*\{([^}]*)\}\)/.exec(mainSource);
  assert.ok(readyToShow, 'ready-to-show handler not found');
  assert.match(readyToShow[1], /win\.show\(\)/);
  assert.doesNotMatch(readyToShow[1], /mainRendererReady|openQueuedAssociatedMarkdown/);

  // 握手处理器：只认主窗口自身的 webContents，置真后立即冲刷
  const handshake = /ipcMain\.on\(CORE_CHANNELS\.MAIN_RENDERER_READY,\s*\(event\)\s*=>\s*\{([^}]*)\}\)/.exec(mainSource);
  assert.ok(handshake, 'MAIN_RENDERER_READY handler not found');
  assert.match(handshake[1], /event\.sender !== win\.webContents/);
  assert.match(handshake[1], /mainRendererReady = true/);
  assert.match(handshake[1], /openQueuedAssociatedMarkdown\(\)/);

  // mainRendererReady 置真只此一处（任何早于握手的置真都会重新打开竞态窗口）
  assert.equal((mainSource.match(/mainRendererReady = true/g) || []).length, 1);
});

test('renderer readiness is reset when the window goes away', () => {
  const closed = /win\.on\('closed',\s*\(\)\s*=>\s*\{/.exec(mainSource);
  assert.ok(closed, 'window closed handler not found');
  const body = mainSource.slice(closed.index, closed.index + 600);
  assert.match(body, /mainRendererReady = false/);
});

test('every flush site still funnels through openQueuedAssociatedMarkdown (renderer-ready gated)', () => {
  const gate = /function openQueuedAssociatedMarkdown\(\)\s*\{\s*if \(!mainRendererReady \|\| !win \|\| win\.isDestroyed\(\)\) return/.exec(mainSource);
  assert.ok(gate, 'openQueuedAssociatedMarkdown gate not found');
  // 投递点只有两类：second-instance 转交、就绪握手
  assert.match(mainSource, /app\.on\("second-instance",[^\n]*\n(?:[^\n]*\n){0,12}?\s*openQueuedAssociatedMarkdown\(\)/);
});
