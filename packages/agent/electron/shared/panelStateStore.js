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

  let asyncWriteChain = Promise.resolve();
  let asyncTempSeq = 0;

  function writeState(payload) {
    try {
      const directory = path.dirname(filePath);
      if (!fsImpl.existsSync(directory)) fsImpl.mkdirSync(directory, { recursive: true });
      const temporary = `${filePath}.${process.pid}.tmp`;
      fsImpl.writeFileSync(temporary, JSON.stringify(payload), 'utf8');
      fsImpl.renameSync(temporary, filePath);
      return { ok: true, error: '' };
    } catch (error) {
      consoleImpl.warn(`[${logTag}] writePanelState failed:`, error?.message || error, 'file=', filePath);
      return { ok: false, error: String(error?.code || error?.message || error) };
    }
  }

  function writeStateAsync(payload) {
    const fsp = fsImpl?.promises;
    if (!fsp || typeof fsp.writeFile !== 'function' || typeof fsp.rename !== 'function') {
      return Promise.resolve().then(() => writeState(payload));
    }
    let serialized = '';
    try {
      serialized = JSON.stringify(payload);
    } catch (error) {
      consoleImpl.warn(`[${logTag}] writePanelState serialize failed:`, error?.message || error, 'file=', filePath);
      return Promise.resolve({ ok: false, error: String(error?.code || error?.message || error) });
    }
    const job = asyncWriteChain.then(async () => {
      try {
        const directory = path.dirname(filePath);
        if (typeof fsp.mkdir === 'function') {
          await fsp.mkdir(directory, { recursive: true });
        } else if (!fsImpl.existsSync(directory)) {
          fsImpl.mkdirSync(directory, { recursive: true });
        }
        const temporary = `${filePath}.${process.pid}.${++asyncTempSeq}.tmp`;
        await fsp.writeFile(temporary, serialized, 'utf8');
        await fsp.rename(temporary, filePath);
        return { ok: true, error: '' };
      } catch (error) {
        consoleImpl.warn(`[${logTag}] writePanelState failed:`, error?.message || error, 'file=', filePath);
        return { ok: false, error: String(error?.code || error?.message || error) };
      }
    });
    asyncWriteChain = job.catch(() => {});
    return job;
  }

  return { readState, writeState, writeStateAsync, stateFile: filePath };
}

module.exports = { createPanelStateStore };
