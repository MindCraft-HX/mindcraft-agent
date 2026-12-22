'use strict'

const path = require('path')
const { createPanelStateStore } = require('../shared/panelStateStore')

const DEFAULT_PANEL_STATE = Object.freeze({ lastCwd: '', projects: [] })

function getAntigravityPanelStatePath(userDataDir) {
  return path.join(userDataDir, 'antigravity', 'panel-state.json')
}

function normalizeAntigravityPanelState(value) {
  if (!value || typeof value !== 'object' || !Array.isArray(value.projects)) return { ...DEFAULT_PANEL_STATE }
  return { lastCwd: String(value.lastCwd || ''), projects: value.projects }
}

function createAntigravityPanelStateStore({ userDataDir, fsImpl, consoleImpl } = {}) {
  const store = createPanelStateStore({
    filePath: getAntigravityPanelStatePath(userDataDir),
    defaultState: DEFAULT_PANEL_STATE,
    normalize: normalizeAntigravityPanelState,
    fsImpl,
    consoleImpl,
    logTag: 'antigravity',
  })
  return {
    readPanelState: store.readState,
    writePanelState: store.writeState,
    writePanelStateAsync: store.writeStateAsync,
    panelStateFile: store.stateFile,
  }
}

module.exports = {
  DEFAULT_PANEL_STATE,
  getAntigravityPanelStatePath,
  normalizeAntigravityPanelState,
  createAntigravityPanelStateStore,
}
