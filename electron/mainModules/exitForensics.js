'use strict';

/**
 * 主进程退出/电源取证钩子（beta.10，2026-10-18 整机消失排查）。
 *
 * 背景：2026-10-15 与 10-18 共四次"应用整体无声消失"（生命周期日志指纹：
 * run-start 后无 run-end + 紧跟新 handlers-ready）。取证发现主进程存在
 * 四个盲区，任何一条都可能是消失路径且不留痕：
 *   ① 无 uncaughtException / unhandledRejection 兜底 —— 主进程 JS 异常
 *      默认直接终止进程，控制台输出在打包版中消失；
 *   ② render-process-gone 仅 console.error（打包版无人看见）；
 *   ③ GPU/网络/工具子进程崩溃（child-process-gone）完全无记录 ——
 *      待机恢复时的驱动重置恰恰走这条路；
 *   ④ 电源事件（待机/恢复/AC 切换/锁屏）不落日志 —— 无法把死亡窗口
 *      与系统待机对齐（10-18 13:53-13:56 两次待机循环包住死亡#2；
 *      10-15 死亡B窗口内有两次 AC 切换）。
 *
 * 行为变更说明：注册 uncaughtException 处理器后，主进程未捕获异常不再
 * 终止应用（改为落日志 + console.error 存活）。这是有意为之：整应用
 * 带着 in-flight agent run 静默消失正是要消灭的故障形态。
 *
 * 事件命名沿用生命周期日志前缀风格（claude:* 已有）：
 *   main:forensics-ready / main:uncaught-exception / main:unhandled-rejection /
 *   main:child-process-gone / main:render-process-gone /
 *   main:before-quit / main:will-quit / main:window-all-closed /
 *   power:suspend / power:resume / power:on-ac / power:on-battery /
 *   power:lock-screen / power:unlock-screen
 *   （单实例转交，见 main.js：main:second-instance-forwarded /
 *    main:second-instance / main:navigate-local-markdown /
 *    main:open-external-failed）
 *
 * 判读指南（下次再跳时）：
 *   - 有 main:will-quit → 应用走了正常退出路径，读 before-quit 前的最后
 *     事件定位触发者；
 *   - 无任何 main:* 退出事件但有新 forensics-ready → 进程被外部直接终止
 *     （安装器/taskkill/系统）或硬崩溃（对照 Windows 事件日志）；
 *   - 例外：forensics-ready 后紧跟同一 pid 的 main:second-instance-forwarded
 *     → 那是"把文件转交给主实例"的短命第二实例（设计如此：转交完立即
 *     app.exit，不发退出事件），不是崩溃；主实例侧对应一条
 *     main:second-instance（argc/argKinds/识别到的 doc）；
 *   - 死亡窗口与 power:suspend/resume 重叠 → 待机路径（驱动/GPU）。
 *
 * 依赖注入（processObj/appObj/powerMonitorObj/log）供单测在纯 node 环境
 * 驱动；生产入口 installExitForensics()/installPowerForensics() 在
 * main.js 顶部与 whenReady 各调用一次。powerMonitor 必须在 ready 后使用。
 */

const { logRunLifecycleEvent } = require('../../packages/agent/electron/agentRunLifecycleLog');

const FIELD_LIMIT = 600;

function clip(value) {
  if (value === undefined || value === null) return '';
  return String(value).slice(0, FIELD_LIMIT);
}

/** 安全挂接：emitter 缺失或 on 不可用时静默跳过（取证不能反噬启动） */
function safeOn(emitter, event, handler) {
  try {
    if (emitter && typeof emitter.on === 'function') emitter.on(event, handler);
  } catch (_) { /* 取证挂钩失败不抛出 */ }
}

/**
 * 进程级 + app 级取证。须在 main.js 顶部（require 之后尽早）调用，
 * 覆盖早期启动阶段的异常。
 */
function installExitForensics(deps = {}) {
  const proc = deps.processObj || process;
  const log = deps.log || logRunLifecycleEvent;
  let appObj = deps.appObj || null;
  if (!appObj) {
    // 生产入口走默认；测试注入 appObj 时完全不触碰 electron
    appObj = require('electron').app; // eslint-disable-line global-require
  }

  log('main:forensics-ready', { pid: proc.pid || 0 });

  // ① 主进程未捕获异常：落日志并保持存活（见头部行为变更说明）
  safeOn(proc, 'uncaughtException', (err) => {
    log('main:uncaught-exception', {
      name: clip(err && err.name),
      message: clip(err && err.message),
      stack: clip(err && err.stack),
    });
    console.error('[main] uncaughtException (forensics: logged, app kept alive):', err);
  });
  safeOn(proc, 'unhandledRejection', (reason) => {
    log('main:unhandled-rejection', {
      reason: clip(reason instanceof Error ? reason.stack || reason.message : reason),
    });
    console.error('[main] unhandledRejection (forensics: logged):', reason);
  });

  // ② GPU/网络/工具子进程死亡（待机驱动重置的常见落点）
  safeOn(appObj, 'child-process-gone', (_e, details) => {
    log('main:child-process-gone', {
      type: clip(details && details.type),
      reason: clip(details && details.reason),
      exitCode: details && details.exitCode !== undefined ? details.exitCode : '',
      name: clip(details && details.name),
    });
  });

  // ③ 任意渲染进程崩溃/被杀（旧实现仅主窗口 console.error）
  safeOn(appObj, 'web-contents-created', (_e, contents) => {
    safeOn(contents, 'render-process-gone', (_ev, details) => {
      let url = '';
      try { url = clip(typeof contents.getURL === 'function' ? contents.getURL() : ''); } catch (_) { /* 已销毁 */ }
      log('main:render-process-gone', {
        reason: clip(details && details.reason),
        exitCode: details && details.exitCode !== undefined ? details.exitCode : '',
        url,
      });
    });
  });

  // ④ 退出路径落痕：与"外部硬终止（无任何退出事件）"可区分
  safeOn(appObj, 'before-quit', () => { log('main:before-quit', {}); });
  safeOn(appObj, 'will-quit', () => { log('main:will-quit', {}); });
  safeOn(appObj, 'window-all-closed', () => { log('main:window-all-closed', {}); });
}

/**
 * 电源事件取证。powerMonitor 只能在 app ready 之后使用 —— 在 whenReady
 * 内调用。
 */
function installPowerForensics(deps = {}) {
  const log = deps.log || logRunLifecycleEvent;
  let pm = deps.powerMonitorObj || null;
  if (!pm) {
    pm = require('electron').powerMonitor; // eslint-disable-line global-require
  }

  safeOn(pm, 'suspend', () => { log('power:suspend', {}); });
  safeOn(pm, 'resume', () => {
    let onBattery = '';
    try { onBattery = pm.isOnBatteryPower ? pm.isOnBatteryPower() : ''; } catch (_) { /* 属性不可用 */ }
    log('power:resume', { onBattery });
  });
  // AC 通电切换：10-15 死亡B（15:50-16:01）窗口内有两次电源变更事件
  safeOn(pm, 'on-ac', () => { log('power:on-ac', {}); });
  safeOn(pm, 'on-battery', () => { log('power:on-battery', {}); });
  // 锁屏/解锁（Windows 7+ / macOS）：短时离开也留痕
  safeOn(pm, 'lock-screen', () => { log('power:lock-screen', {}); });
  safeOn(pm, 'unlock-screen', () => { log('power:unlock-screen', {}); });
}

module.exports = { installExitForensics, installPowerForensics };
