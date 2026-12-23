'use strict';

const electron = require('electron');
const { CORE_CHANNELS } = require('../../shared/ipcChannels');
const { getMindCraftUserDataDir } = require('../userDataPath');
const settingsFacade = require('../settingsFacade');
const modelManager = require('./modelManager');
const { getVoiceService } = require('./voiceService');

const _registeredTargets = new WeakSet();

function isAliveWebContents(wc) {
  if (!wc || typeof wc.send !== 'function') return false;
  if (typeof wc.isDestroyed === 'function' && wc.isDestroyed()) return false;
  return true;
}

function broadcastToWindows(channel, payload, extraSender = null) {
  const sent = new Set();
  if (isAliveWebContents(extraSender)) {
    try {
      extraSender.send(channel, payload);
      sent.add(extraSender);
    } catch (_) {}
  }
  try {
    const BrowserWindow = electron.BrowserWindow;
    if (BrowserWindow && typeof BrowserWindow.getAllWindows === 'function') {
      for (const w of BrowserWindow.getAllWindows()) {
        if (!w || (typeof w.isDestroyed === 'function' && w.isDestroyed())) continue;
        if (w.__mindcraftAuxiliaryWindow) continue;
        const wc = w.webContents;
        if (isAliveWebContents(wc) && !sent.has(wc)) {
          wc.send(channel, payload);
          sent.add(wc);
        }
      }
    }
  } catch (_) {}
}

function registerVoiceIpc(targetIpcMain, options = {}) {
  const ipcMain = targetIpcMain || electron.ipcMain;
  if (!ipcMain || _registeredTargets.has(ipcMain)) return;
  _registeredTargets.add(ipcMain);

  const resolveUserDataDir = () => options.userDataDir || getMindCraftUserDataDir();
  const voiceService = options.voiceService || getVoiceService({
    getUserDataDir: resolveUserDataDir,
  });

  voiceService.onEvent((payload, targetSender) => {
    if (isAliveWebContents(targetSender)) {
      try {
        targetSender.send(CORE_CHANNELS.VOICE_EVENT, payload);
        return;
      } catch (_) {}
    }
    broadcastToWindows(CORE_CHANNELS.VOICE_EVENT, payload);
  });

  ipcMain.handle(CORE_CHANNELS.VOICE_GET_STATUS, () => {
    let settings = settingsFacade.DEFAULT_VOICE_SETTINGS;
    try {
      settings = settingsFacade.getVoiceSettings();
    } catch (_) {}
    return {
      ...voiceService.getStatus(),
      settings,
    };
  });

  ipcMain.handle(CORE_CHANNELS.VOICE_INSTALL_MODEL, async (event) => {
    const userDataDir = resolveUserDataDir();
    const sender = event?.sender || null;
    try {
      const status = await modelManager.installModel(userDataDir, {
        onProgress(progress) {
          broadcastToWindows(CORE_CHANNELS.VOICE_INSTALL_PROGRESS, progress, sender);
        },
      });
      broadcastToWindows(
        CORE_CHANNELS.VOICE_INSTALL_PROGRESS,
        {
          state: 'ready',
          percent: 100,
          transferredBytes: status.expectedDownloadBytes || status.totalBytes || 0,
          totalBytes: status.expectedDownloadBytes || status.totalBytes || 0,
          speedBps: 0,
          currentFile: '',
        },
        sender
      );
      return { ok: true, ...status };
    } catch (err) {
      const cancelled =
        err?.name === 'AbortError' ||
        err?.code === 'ABORT_ERR' ||
        /aborted|cancelled|canceled/i.test(String(err?.message || ''));
      const errorMessage = err?.message || String(err);
      broadcastToWindows(
        CORE_CHANNELS.VOICE_INSTALL_PROGRESS,
        {
          state: cancelled ? 'cancelled' : 'error',
          cancelled,
          error: errorMessage,
        },
        sender
      );
      return {
        ok: false,
        cancelled,
        error: errorMessage,
        ...modelManager.getModelStatus(userDataDir),
      };
    }
  });

  ipcMain.handle(CORE_CHANNELS.VOICE_CANCEL_INSTALL, () => {
    return modelManager.cancelModelInstall();
  });

  ipcMain.handle(CORE_CHANNELS.VOICE_REMOVE_MODEL, async () => {
    const userDataDir = resolveUserDataDir();
    return modelManager.removeModel(userDataDir, {
      beforeRemove: () => voiceService.dispose('remove-model'),
    });
  });

  ipcMain.handle(CORE_CHANNELS.VOICE_WARMUP, () => {
    return voiceService.warmup();
  });

  ipcMain.handle(CORE_CHANNELS.VOICE_START_SESSION, (event, payload) => {
    const sessionId = typeof payload === 'string' ? payload : payload?.sessionId;
    const vadConfig = payload && typeof payload === 'object' ? payload.vadConfig : undefined;
    return voiceService.startSession(sessionId, {
      sender: event?.sender || null,
      vadConfig,
    });
  });

  ipcMain.on(CORE_CHANNELS.VOICE_PUSH_AUDIO, (_event, payloadOrSessionId, maybeSamples) => {
    if (typeof payloadOrSessionId === 'string') {
      voiceService.pushAudio(payloadOrSessionId, maybeSamples);
      return;
    }
    if (payloadOrSessionId && typeof payloadOrSessionId === 'object') {
      voiceService.pushAudio(
        payloadOrSessionId.sessionId,
        payloadOrSessionId.samples || payloadOrSessionId.pcm || payloadOrSessionId.audio
      );
    }
  });

  ipcMain.handle(CORE_CHANNELS.VOICE_FLUSH_SESSION, (_event, payload) => {
    const sessionId = typeof payload === 'string' ? payload : payload?.sessionId;
    return voiceService.flushSession(sessionId);
  });

  ipcMain.handle(CORE_CHANNELS.VOICE_STOP_SESSION, (_event, payload) => {
    if (typeof payload === 'string') {
      return voiceService.stopSession(payload);
    }
    const opts = payload && typeof payload === 'object' ? payload : {};
    return voiceService.stopSession(opts.sessionId, {
      flush: opts.flush,
      reason: opts.reason,
    });
  });
}

module.exports = {
  registerVoiceIpc,
};
