'use strict';

const path = require('path');
const { createPanelStateStore } = require('../shared/panelStateStore');

const DEFAULT_PANEL_STATE = { lastCwd: '', projects: [] };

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

function createCodebuddyPanelStateStore({ userDataDir, fsImpl, consoleImpl } = {}) {
  const store = createPanelStateStore({
    filePath: getCodebuddyPanelStatePath(userDataDir),
    defaultState: DEFAULT_PANEL_STATE,
    normalize: normalizePanelState,
    fsImpl,
    consoleImpl,
    logTag: 'codebuddy',
  });
  return {
    readPanelState: store.readState,
    writePanelState: store.writeState,
    writePanelStateAsync: store.writeStateAsync,
    panelStateFile: store.stateFile,
  };
}

module.exports = {
  DEFAULT_PANEL_STATE,
  normalizePanelState,
  createCodebuddyPanelStateStore,
  getCodebuddyPanelStatePath,
};
