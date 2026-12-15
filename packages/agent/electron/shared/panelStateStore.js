'use strict';

/** Atomic JSON panel-state storage with injectable normalization and IO. */

const fs = require('fs');
const path = require('path');

function createPanelStateStore({
  filePath,
  defaultState = {},
  normalize = value => value,
  fsImpl = fs,
  consoleImpl = console,
  logTag = 'panel-state',
} = {}) {
  if (!filePath) throw new Error('Panel state filePath is required');
  const freshDefault = () => ({ ...defaultState });

  function readState() {
    try {
      if (!fsImpl.existsSync(filePath)) return freshDefault();
      const parsed = JSON.parse(fsImpl.readFileSync(filePath, 'utf8'));
      return normalize(parsed);
    } catch (error) {
      consoleImpl.warn(`[${logTag}] readPanelState failed:`, error?.message || error, 'file=', filePath);
      return freshDefault();
    }
  }

  function writeState(payload) {
    try {
      const directory = path.dirname(filePath);
      if (!fsImpl.existsSync(directory)) fsImpl.mkdirSync(directory, { recursive: true });
      const temporary = `${filePath}.${process.pid}.tmp`;
      fsImpl.writeFileSync(temporary, JSON.stringify(payload, null, 2), 'utf8');
      fsImpl.renameSync(temporary, filePath);
      return { ok: true, error: '' };
    } catch (error) {
      consoleImpl.warn(`[${logTag}] writePanelState failed:`, error?.message || error, 'file=', filePath);
      return { ok: false, error: String(error?.code || error?.message || error) };
    }
  }

  return { readState, writeState, stateFile: filePath };
}

module.exports = { createPanelStateStore };
