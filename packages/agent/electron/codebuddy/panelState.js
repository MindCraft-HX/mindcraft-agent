'use strict';

/**
 * CodeBuddy 面板持久化（P2 批次 B）。
 *
 * 纯 JSON 存储（原子写 tmp+rename），简化 codex 的 SQLite 回填链路——
 * codebuddy 会话的 inline messages 始终持久化（done payload 无 filePath，
 * resume 绑定靠主进程内存 cliSessionIds，重启后跨进程恢复由 panel state 承担）。
 *
 * 路径：<userData>/codebuddy/panel-state.json（getMindCraftUserDataDir 由调用方注入，
 * 本模块保持无 Electron 依赖、可单测）。
 */

const fs = require('fs');
const path = require('path');

const DEFAULT_PANEL_STATE = { lastCwd: '', projects: [] };

/**
 * codebuddy 面板状态文件路径（存储权威）。
 * codehubSessionIndex 的只读索引从这里取路径，不要再写一份路径常量。
 */
function getCodebuddyPanelStatePath(userDataDir) {
  return path.join(userDataDir, 'codebuddy', 'panel-state.json');
}

function normalizePanelState(parsed) {
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.projects)) {
    return { ...DEFAULT_PANEL_STATE };
  }
  return {
    lastCwd: String(parsed.lastCwd || ''),
    projects: parsed.projects,
  };
}

function createCodebuddyPanelStateStore({ userDataDir, fsImpl = fs, consoleImpl = console } = {}) {
  const PANEL_STATE_FILE = getCodebuddyPanelStatePath(userDataDir);

  function readPanelState() {
    try {
      if (!fsImpl.existsSync(PANEL_STATE_FILE)) return { ...DEFAULT_PANEL_STATE };
      const parsed = JSON.parse(fsImpl.readFileSync(PANEL_STATE_FILE, 'utf8'));
      return normalizePanelState(parsed);
    } catch (e) {
      consoleImpl.warn('[codebuddy] readPanelState failed:', e?.message || e, 'file=', PANEL_STATE_FILE);
      return { ...DEFAULT_PANEL_STATE };
    }
  }

  function writePanelState(payload) {
    try {
      const dir = path.dirname(PANEL_STATE_FILE);
      if (!fsImpl.existsSync(dir)) fsImpl.mkdirSync(dir, { recursive: true });
      const tmp = `${PANEL_STATE_FILE}.${process.pid}.tmp`;
      fsImpl.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
      fsImpl.renameSync(tmp, PANEL_STATE_FILE);
    } catch (e) {
      consoleImpl.warn('[codebuddy] writePanelState failed:', e?.message || e, 'file=', PANEL_STATE_FILE);
    }
  }

  return { readPanelState, writePanelState, panelStateFile: PANEL_STATE_FILE };
}

module.exports = {
  DEFAULT_PANEL_STATE,
  normalizePanelState,
  createCodebuddyPanelStateStore,
  getCodebuddyPanelStatePath,
};
