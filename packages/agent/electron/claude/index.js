'use strict';

/**
 * ClaudeCode leaf IPC aggregation boundary.
 *
 * Responsibilities:
 *   - API key validation
 *   - web search (DuckDuckGo)
 *   - UI utilities (directory picker, clipboard, file listing)
 *   - chat session persistence (CRUD + title generation)
 */

const {
  registerApiIpc: _registerApiIpc,
} = require('./apiIpc');
const { registerWebSearchIpc } = require('./webSearchIpc');
const { registerUiUtilsIpc } = require('./uiUtilsIpc');
const { registerChatPersistenceIpc } = require('./chatPersistenceIpc');

/**
 * @param {Electron.IpcMain} ipcMain
 * @param {object} deps
 * @param {Function} deps.lt — locale translator
 * @param {Function} deps.getDb — async () => sql.js Database
 * @param {Function} deps.persistDb — async () => persist DB to disk
 * @param {string} deps.userDataDir — app.getPath('userData')
 */
function registerClaudeLeafIpcs(ipcMain, deps) {
  _registerApiIpc(ipcMain, { lt: deps.lt });

  registerWebSearchIpc(ipcMain, { lt: deps.lt });

  registerUiUtilsIpc(ipcMain);

  registerChatPersistenceIpc(ipcMain, {
    getDb: deps.getDb,
    persistDb: deps.persistDb,
    userDataDir: deps.userDataDir,
    lt: deps.lt,
  });
}

module.exports = { registerClaudeLeafIpcs };
