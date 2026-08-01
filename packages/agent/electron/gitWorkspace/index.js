'use strict';

/**
 * Git workspace IPC registration for main process.
 *
 * Registers two core channels:
 *   - GIT_WORKSPACE_CHANGES  → getWorkspaceChanges(cwd)
 *   - GIT_FILE_DIFF          → getFileDiff(cwd, relativePath, changeKind)
 *
 * Ownership:
 *   - gitWorkspace/index — thin IPC registration layer
 *   - gitWorkspaceService  — business logic (called by handlers)
 *   - No provider dependency (ClaudeCode/CodeX agnostic)
 *   - Registered in agent/electron/index.js:registerAgentIPCs()
 */

const { ipcMain } = require('electron');
const { CORE_CHANNELS } = require('../../shared/ipcChannels');
const { getWorkspaceChanges, getFileDiff, ERROR_CODES } = require('./gitWorkspaceService');

/**
 * Register git workspace IPC handlers on the given ipcMain instance.
 *
 * @param {Electron.IpcMain} targetIpcMain — ipcMain or sandboxed instance
 * @param {object} [options]
 * @param {(cwd: string) => boolean} [options.isWorkspaceAuthorized] — main
 *   侧 workspace 授权判定（electron/workbench/workspaceAccess）。提供时
 *   renderer 自报的 cwd 必须是已打开（已注册）的项目，否则拒绝执行 git
 *   命令；未提供时保持旧行为（测试/独立接线）。
 */
function registerGitWorkspaceIpc(targetIpcMain = ipcMain, { isWorkspaceAuthorized } = {}) {
  const authorized = typeof isWorkspaceAuthorized === 'function' ? isWorkspaceAuthorized : null

  function workspaceDenied(payload) {
    return { ...payload, errorCode: ERROR_CODES.WORKSPACE_NOT_AUTHORIZED }
  }

  // ── Workspace changes (lightweight file list) ──

  targetIpcMain.handle(CORE_CHANNELS.GIT_WORKSPACE_CHANGES, async (_event, { cwd }) => {
    // Input validation
    if (!cwd || typeof cwd !== 'string') {
      return {
        isGitRepo: false,
        repoRoot: '',
        branch: '',
        entries: [],
        summary: { staged: 0, unstaged: 0, untracked: 0, totalFiles: 0 },
        errorCode: ERROR_CODES.NO_CWD,
      };
    }

    if (authorized && !authorized(cwd)) {
      return workspaceDenied({
        isGitRepo: false,
        repoRoot: '',
        branch: '',
        entries: [],
        summary: { staged: 0, unstaged: 0, untracked: 0, totalFiles: 0 },
      });
    }

    try {
      return await getWorkspaceChanges(cwd);
    } catch (err) {
      return {
        isGitRepo: false,
        repoRoot: '',
        branch: '',
        entries: [],
        summary: { staged: 0, unstaged: 0, untracked: 0, totalFiles: 0 },
        errorCode: ERROR_CODES.GIT_COMMAND_FAILED,
      };
    }
  });

  // ── Single file diff ──

  targetIpcMain.handle(CORE_CHANNELS.GIT_FILE_DIFF, async (_event, { cwd, relativePath, changeKind }) => {
    // Input validation
    if (!cwd || typeof cwd !== 'string') {
      return {
        relativePath: relativePath || '',
        changeKind: changeKind || 'unstaged',
        diff: '',
        additions: 0,
        deletions: 0,
        binary: false,
        truncated: false,
        truncatedAtLines: null,
        errorCode: ERROR_CODES.NO_CWD,
      };
    }

    if (!relativePath || typeof relativePath !== 'string') {
      return {
        relativePath: '',
        changeKind: changeKind || 'unstaged',
        diff: '',
        additions: 0,
        deletions: 0,
        binary: false,
        truncated: false,
        truncatedAtLines: null,
        errorCode: ERROR_CODES.INVALID_PATH,
      };
    }

    if (!['staged', 'unstaged', 'untracked'].includes(changeKind)) {
      return {
        relativePath,
        changeKind: changeKind || 'unstaged',
        diff: '',
        additions: 0,
        deletions: 0,
        binary: false,
        truncated: false,
        truncatedAtLines: null,
        errorCode: ERROR_CODES.INVALID_PATH,
      };
    }

    if (authorized && !authorized(cwd)) {
      return workspaceDenied({
        relativePath,
        changeKind,
        diff: '',
        additions: 0,
        deletions: 0,
        binary: false,
        truncated: false,
        truncatedAtLines: null,
      });
    }

    try {
      return await getFileDiff(cwd, relativePath, changeKind);
    } catch (err) {
      return {
        relativePath,
        changeKind,
        diff: '',
        additions: 0,
        deletions: 0,
        binary: false,
        truncated: false,
        truncatedAtLines: null,
        errorCode: ERROR_CODES.GIT_COMMAND_FAILED,
      };
    }
  });
}

module.exports = { registerGitWorkspaceIpc };
