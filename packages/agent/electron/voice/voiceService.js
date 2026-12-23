'use strict';

const path = require('path');
const { Worker } = require('worker_threads');
const { getMindCraftUserDataDir } = require('../userDataPath');
const settingsFacade = require('../settingsFacade');
const modelManager = require('./modelManager');
const { resolveUnpackedPath, toFloat32Samples } = require('./asrWorker');

const DEFAULT_IDLE_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes
const FLUSH_TIMEOUT_MS = 15 * 1000;
const MAX_COLD_BUFFER_SAMPLES = 16000 * 30; // up to 30s buffered during cold wakeup

function readDefaultIdleHibernateSetting() {
  try {
    if (typeof settingsFacade.getVoiceIdleHibernate === 'function') {
      return settingsFacade.getVoiceIdleHibernate();
    }
    const uiPrefs = settingsFacade.getMisc('uiPreferences');
    if (uiPrefs && typeof uiPrefs.voiceIdleHibernate === 'boolean') {
      return uiPrefs.voiceIdleHibernate;
    }
  } catch (_) {}
  return true;
}

function createVoiceService(options = {}) {
  const getUserDataDir = typeof options.getUserDataDir === 'function'
    ? options.getUserDataDir
    : () => options.userDataDir || getMindCraftUserDataDir();

  const getModelsDir = typeof options.getModelsDir === 'function'
    ? options.getModelsDir
    : () => options.modelsDir || modelManager.getModelDir(getUserDataDir());

  const isModelInstalled = typeof options.isModelInstalled === 'function'
    ? options.isModelInstalled
    : () => {
        if (options.modelsDir) return true;
        return modelManager.getModelStatus(getUserDataDir()).installed;
      };

  const workerPath = resolveUnpackedPath(
    options.workerPath || path.join(__dirname, 'asrWorker.js')
  );
  const customWorkerData = options.workerData || null;
  const createWorker = typeof options.createWorker === 'function'
    ? options.createWorker
    : (scriptPath, workerOpts) => new Worker(scriptPath, workerOpts);

  const idleTimeoutMs = typeof options.idleTimeoutMs === 'number' && options.idleTimeoutMs >= 0
    ? options.idleTimeoutMs
    : DEFAULT_IDLE_TIMEOUT_MS;

  const getIdleHibernateEnabled = typeof options.getIdleHibernateEnabled === 'function'
    ? options.getIdleHibernateEnabled
    : readDefaultIdleHibernateSetting;

  /** @type {Set<(event: object, sender: any) => void>} */
  const eventListeners = new Set();
  if (typeof options.onEvent === 'function') {
    eventListeners.add(options.onEvent);
  }

  let _worker = null;
  let _workerReady = false;
  let _workerMetrics = null;
  let _workerBootPromise = null;
  let _idleTimer = null;
  let _reqSeq = 1;
  let _disposing = false;

  /**
   * @type {{
   *   sessionId: string,
   *   sender: any,
   *   pendingAudioQueue: Float32Array[],
   *   pendingAudioSamples: number,
   *   workerInitializedForSession: boolean,
   *   cleanupSenderListener: (() => void) | null,
   * } | null}
   */
  let _activeSession = null;

  /** @type {Map<string, { resolve: Function, reject: Function, timer: NodeJS.Timeout }>} */
  const _pendingRequests = new Map();

  // Serialize session start/stop transitions to prevent preemption races
  let _lifecycleChain = Promise.resolve();

  function _emit(payload, explicitSender = undefined) {
    const targetSender = explicitSender !== undefined
      ? explicitSender
      : (_activeSession && payload.sessionId === _activeSession.sessionId
          ? _activeSession.sender
          : null);
    for (const listener of eventListeners) {
      try {
        listener(payload, targetSender);
      } catch (_) {}
    }
  }

  function _clearIdleTimer() {
    if (_idleTimer) {
      clearTimeout(_idleTimer);
      _idleTimer = null;
    }
  }

  function _scheduleIdleTimer() {
    _clearIdleTimer();
    if (_activeSession || !_worker) return;
    if (!getIdleHibernateEnabled()) return;
    if (idleTimeoutMs <= 0) return;

    _idleTimer = setTimeout(() => {
      _idleTimer = null;
      if (_activeSession || !_worker) return;
      if (!getIdleHibernateEnabled()) return;
      _terminateWorker('idle-hibernate').then(() => {
        _emit({ type: 'hibernated', reason: 'idle-timeout' }, null);
      });
    }, idleTimeoutMs);
    if (typeof _idleTimer.unref === 'function') {
      _idleTimer.unref();
    }
  }

  function _rejectAllPendingRequests(reasonMsg) {
    for (const [reqId, entry] of _pendingRequests.entries()) {
      clearTimeout(entry.timer);
      _pendingRequests.delete(reqId);
      try {
        entry.resolve({
          finalText: '',
          flushedText: '',
          inferMs: 0,
          audioSec: 0,
          interrupted: true,
          reason: reasonMsg,
        });
      } catch (_) {}
    }
  }

  function _drainSessionQueueToWorker(session) {
    if (!session || !_worker || !_workerReady) return;
    if (!session.workerInitializedForSession) {
      const resetMsg = {
        type: 'reset',
        sessionId: session.sessionId,
      };
      if (session.vadConfig && typeof session.vadConfig === 'object') {
        resetMsg.vadConfig = session.vadConfig;
      }
      _worker.postMessage(resetMsg);
      session.workerInitializedForSession = true;
    }
    if (session.pendingAudioQueue.length > 0) {
      const chunks = session.pendingAudioQueue.splice(0);
      session.pendingAudioSamples = 0;
      for (const chunk of chunks) {
        _worker.postMessage(
          {
            type: 'audio',
            sessionId: session.sessionId,
            samples: chunk,
          },
          [chunk.buffer]
        );
      }
    }
  }

  async function _terminateWorker(reason = 'terminate') {
    _clearIdleTimer();
    const w = _worker;
    _worker = null;
    _workerReady = false;
    _workerBootPromise = null;
    if (_activeSession) {
      _activeSession.workerInitializedForSession = false;
    }
    _rejectAllPendingRequests(reason);
    if (!w) return;
    try {
      await w.terminate();
    } catch (_) {}
  }

  function _ensureWorker() {
    if (_disposing) {
      return Promise.reject(new Error('Voice service is disposing'));
    }
    if (_worker && _workerReady) {
      return Promise.resolve(_workerMetrics);
    }
    if (_workerBootPromise) {
      return _workerBootPromise;
    }
    if (!isModelInstalled()) {
      return Promise.reject(new Error('ASR model is not installed'));
    }

    const modelsDir = resolveUnpackedPath(getModelsDir());
    let bootResolve;
    let bootReject;
    let bootSettled = false;

    const bootPromise = new Promise((resolve, reject) => {
      bootResolve = resolve;
      bootReject = reject;
    });
    _workerBootPromise = bootPromise;

    let w;
    try {
      w = createWorker(workerPath, {
        workerData: {
          modelsDir,
          ...(customWorkerData || {}),
        },
      });
    } catch (err) {
      _workerBootPromise = null;
      bootSettled = true;
      bootReject(err);
      return bootPromise;
    }

    _worker = w;
    _workerReady = false;

    w.on('message', (msg) => {
      if (_worker !== w || !msg || typeof msg !== 'object') return;

      if (msg.type === 'ready') {
        _workerReady = true;
        _workerMetrics = msg.metrics || {};
        _workerBootPromise = null;

        // Replay cold-start buffered audio frames BEFORE resolving bootPromise
        if (_activeSession) {
          _drainSessionQueueToWorker(_activeSession);
        } else {
          _scheduleIdleTimer();
        }

        _emit({
          type: 'worker-ready',
          sessionId: _activeSession ? _activeSession.sessionId : null,
          metrics: _workerMetrics,
        });

        if (!bootSettled) {
          bootSettled = true;
          bootResolve(_workerMetrics);
        }
        return;
      }

      if (msg.type === 'flushed' && msg.reqId && _pendingRequests.has(msg.reqId)) {
        const pending = _pendingRequests.get(msg.reqId);
        _pendingRequests.delete(msg.reqId);
        clearTimeout(pending.timer);
        pending.resolve({
          finalText: msg.finalText || '',
          flushedText: msg.flushedText || '',
          inferMs: msg.inferMs || 0,
          audioSec: msg.audioSec || 0,
        });
        return;
      }

      if (msg.type === 'reset_ack' || msg.type === 'offline_result') {
        return;
      }

      if (msg.type === 'error') {
        if (msg.fatal && !bootSettled) {
          bootSettled = true;
          _workerBootPromise = null;
          bootReject(new Error(msg.message || 'ASR worker initialization failed'));
        }
        _emit({
          type: 'error',
          sessionId: msg.sessionId || (_activeSession ? _activeSession.sessionId : null),
          fatal: Boolean(msg.fatal),
          message: msg.message || 'ASR worker error',
        });
        return;
      }

      // Forward streaming events ('vad', 'partial', 'final') only for active session
      if (_activeSession && msg.sessionId === _activeSession.sessionId) {
        _emit(msg, _activeSession.sender);
      }
    });

    w.on('error', (err) => {
      if (_worker !== w) return;
      const errMsg = err?.message || String(err);
      if (!bootSettled) {
        bootSettled = true;
        _workerBootPromise = null;
        bootReject(err);
      }
      _emit({
        type: 'error',
        sessionId: _activeSession ? _activeSession.sessionId : null,
        fatal: true,
        message: errMsg,
      });
    });

    w.on('exit', (code) => {
      if (_worker !== w) return;
      _worker = null;
      _workerReady = false;
      _workerBootPromise = null;
      if (_activeSession) {
        _activeSession.workerInitializedForSession = false;
      }
      _rejectAllPendingRequests(`worker-exit-${code}`);
      if (!bootSettled) {
        bootSettled = true;
        bootReject(new Error(`ASR worker exited during startup with code ${code}`));
      }
    });

    return bootPromise;
  }

  function _sendFlushToWorker(sessionId) {
    if (!_worker || !_workerReady) {
      return Promise.resolve({
        finalText: '',
        flushedText: '',
        inferMs: 0,
        audioSec: 0,
      });
    }

    const reqId = `flush_${_reqSeq++}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        _pendingRequests.delete(reqId);
        resolve({
          finalText: '',
          flushedText: '',
          inferMs: 0,
          audioSec: 0,
          timedOut: true,
        });
      }, FLUSH_TIMEOUT_MS);
      if (typeof timer.unref === 'function') timer.unref();

      _pendingRequests.set(reqId, { resolve, timer });
      try {
        _worker.postMessage({
          type: 'flush',
          sessionId,
          reqId,
        });
      } catch (_) {
        clearTimeout(timer);
        _pendingRequests.delete(reqId);
        resolve({
          finalText: '',
          flushedText: '',
          inferMs: 0,
          audioSec: 0,
        });
      }
    });
  }

  async function _flushSessionInternal(session) {
    if (!session) {
      return {
        finalText: '',
        flushedText: '',
        inferMs: 0,
        audioSec: 0,
      };
    }

    const hasWork = Boolean(_worker || _workerBootPromise || session.pendingAudioQueue.length > 0);
    if (!hasWork) {
      return {
        finalText: '',
        flushedText: '',
        inferMs: 0,
        audioSec: 0,
      };
    }

    if (!_workerReady) {
      try {
        await _ensureWorker();
      } catch (_) {
        return {
          finalText: '',
          flushedText: '',
          inferMs: 0,
          audioSec: 0,
        };
      }
    }

    if (_activeSession === session) {
      _drainSessionQueueToWorker(session);
    }

    return _sendFlushToWorker(session.sessionId);
  }

  function _detachSessionCleanup(session) {
    if (session && typeof session.cleanupSenderListener === 'function') {
      try { session.cleanupSenderListener(); } catch (_) {}
      session.cleanupSenderListener = null;
    }
  }

  async function _endSessionInternal(session, reason, shouldFlush = true) {
    if (!session) {
      return { finalText: '', flushedText: '', inferMs: 0, audioSec: 0 };
    }

    let flushRes = { finalText: '', flushedText: '', inferMs: 0, audioSec: 0 };
    if (shouldFlush) {
      flushRes = await _flushSessionInternal(session);
    } else {
      session.pendingAudioQueue.length = 0;
      session.pendingAudioSamples = 0;
    }

    _detachSessionCleanup(session);
    if (_activeSession === session) {
      _activeSession = null;
    }

    if (_worker && _workerReady && !_activeSession) {
      try {
        _worker.postMessage({ type: 'reset', sessionId: '__idle__' });
      } catch (_) {}
    }

    _emit(
      {
        type: 'stopped',
        sessionId: session.sessionId,
        reason,
        finalText: flushRes.finalText || '',
      },
      session.sender
    );

    if (!_activeSession) {
      _scheduleIdleTimer();
    }

    return flushRes;
  }

  async function warmup() {
    if (!isModelInstalled()) {
      return { ok: false, ready: false, code: 'MODEL_NOT_INSTALLED' };
    }
    try {
      const metrics = await _ensureWorker();
      if (!_activeSession) {
        _scheduleIdleTimer();
      }
      return { ok: true, ready: true, metrics };
    } catch (err) {
      return {
        ok: false,
        ready: false,
        error: err?.message || String(err),
      };
    }
  }

  function startSession(sessionIdOrPayload, sessionOpts = {}) {
    const isObjPayload = Boolean(sessionIdOrPayload && typeof sessionIdOrPayload === 'object');
    const rawId = isObjPayload ? sessionIdOrPayload.sessionId : sessionIdOrPayload;
    const cleanId = typeof rawId === 'string' ? rawId.trim() : '';
    const mergedOpts = isObjPayload
      ? { ...sessionIdOrPayload, ...(sessionOpts || {}) }
      : (sessionOpts || {});

    if (!cleanId) {
      return Promise.resolve({
        ok: false,
        code: 'INVALID_SESSION_ID',
        error: 'sessionId is required',
      });
    }
    if (!isModelInstalled()) {
      return Promise.resolve({
        ok: false,
        code: 'MODEL_NOT_INSTALLED',
        error: 'ASR model is not installed',
      });
    }

    const sender = mergedOpts.sender || null;
    const vadConfig = mergedOpts.vadConfig && typeof mergedOpts.vadConfig === 'object'
      ? { ...mergedOpts.vadConfig }
      : null;

    const op = _lifecycleChain.then(async () => {
      _clearIdleTimer();

      if (_activeSession && _activeSession.sessionId !== cleanId) {
        const prev = _activeSession;
        await _endSessionInternal(prev, 'preempted', true);
      } else if (_activeSession && _activeSession.sessionId === cleanId) {
        _detachSessionCleanup(_activeSession);
        _activeSession.pendingAudioQueue.length = 0;
        _activeSession.pendingAudioSamples = 0;
        _activeSession.sender = sender;
        _activeSession.vadConfig = vadConfig;
        _activeSession.workerInitializedForSession = false;
      }

      const session = _activeSession && _activeSession.sessionId === cleanId
        ? _activeSession
        : {
            sessionId: cleanId,
            sender,
            vadConfig,
            pendingAudioQueue: [],
            pendingAudioSamples: 0,
            workerInitializedForSession: false,
            cleanupSenderListener: null,
          };

      if (sender && typeof sender.once === 'function') {
        const onDestroyed = () => {
          if (_activeSession === session) {
            stopSession(cleanId, { flush: false, reason: 'sender-destroyed' }).catch(() => {});
          }
        };
        sender.once('destroyed', onDestroyed);
        session.cleanupSenderListener = () => {
          if (typeof sender.removeListener === 'function') {
            sender.removeListener('destroyed', onDestroyed);
          }
        };
      }

      _activeSession = session;

      if (_worker && _workerReady) {
        _drainSessionQueueToWorker(session);
      } else {
        // Boot worker asynchronously in background; frames pushed meanwhile queue in session.pendingAudioQueue
        _ensureWorker().catch((err) => {
          if (_activeSession === session) {
            _detachSessionCleanup(session);
            _activeSession = null;
            _emit(
              {
                type: 'stopped',
                sessionId: cleanId,
                reason: 'worker-error',
                error: err?.message || String(err),
              },
              sender
            );
          }
        });
      }

      _emit(
        {
          type: 'started',
          sessionId: cleanId,
          ready: _workerReady,
        },
        sender
      );

      return {
        ok: true,
        sessionId: cleanId,
        ready: _workerReady,
      };
    });

    _lifecycleChain = op.catch(() => {});
    return op;
  }

  function pushAudio(sessionId, rawSamples) {
    if (!_activeSession || _activeSession.sessionId !== sessionId) {
      return false;
    }
    const samples = toFloat32Samples(rawSamples);
    if (samples.length === 0) return false;

    // Own a clean Float32Array buffer so caller reuse or transferable detach is always safe
    const owned = new Float32Array(samples);

    if (_worker && _workerReady && _activeSession.workerInitializedForSession) {
      _worker.postMessage(
        {
          type: 'audio',
          sessionId,
          samples: owned,
        },
        [owned.buffer]
      );
      return true;
    }

    // Worker is cold-waking: buffer frames with zero initial word loss
    const session = _activeSession;
    session.pendingAudioQueue.push(owned);
    session.pendingAudioSamples += owned.length;
    while (session.pendingAudioSamples > MAX_COLD_BUFFER_SAMPLES && session.pendingAudioQueue.length > 1) {
      const dropped = session.pendingAudioQueue.shift();
      session.pendingAudioSamples -= dropped.length;
    }
    return true;
  }

  async function flushSession(sessionId) {
    await _lifecycleChain;
    const targetId = typeof sessionId === 'string' && sessionId.trim()
      ? sessionId.trim()
      : (_activeSession ? _activeSession.sessionId : '');

    if (!_activeSession || _activeSession.sessionId !== targetId) {
      return {
        ok: true,
        sessionId: targetId,
        finalText: '',
        flushedText: '',
        inferMs: 0,
        audioSec: 0,
      };
    }

    const res = await _flushSessionInternal(_activeSession);
    return {
      ok: true,
      sessionId: targetId,
      finalText: res.finalText || '',
      flushedText: res.flushedText || '',
      inferMs: res.inferMs || 0,
      audioSec: res.audioSec || 0,
    };
  }

  function stopSession(sessionId, stopOpts = {}) {
    const shouldFlush = stopOpts.flush !== false;
    const reason = stopOpts.reason || 'stopped';

    const op = _lifecycleChain.then(async () => {
      const targetId = typeof sessionId === 'string' && sessionId.trim()
        ? sessionId.trim()
        : (_activeSession ? _activeSession.sessionId : '');

      if (!_activeSession || _activeSession.sessionId !== targetId) {
        return {
          ok: true,
          sessionId: targetId,
          alreadyStopped: true,
          finalText: '',
          flushedText: '',
          inferMs: 0,
          audioSec: 0,
        };
      }

      const res = await _endSessionInternal(_activeSession, reason, shouldFlush);
      return {
        ok: true,
        sessionId: targetId,
        finalText: res.finalText || '',
        flushedText: res.flushedText || '',
        inferMs: res.inferMs || 0,
        audioSec: res.audioSec || 0,
      };
    });

    _lifecycleChain = op.catch(() => {});
    return op;
  }

  function getStatus() {
    const modelStatus = modelManager.getModelStatus(getUserDataDir());
    return {
      ...modelStatus,
      workerState: _worker ? (_workerReady ? 'ready' : 'warming') : 'hibernated',
      workerReady: _workerReady,
      workerMetrics: _workerMetrics,
      activeSessionId: _activeSession ? _activeSession.sessionId : null,
      idleHibernate: Boolean(getIdleHibernateEnabled()),
    };
  }

  function onEvent(listener) {
    if (typeof listener !== 'function') return () => {};
    eventListeners.add(listener);
    return () => {
      eventListeners.delete(listener);
    };
  }

  function refreshIdlePolicy() {
    if (_activeSession || !_worker) {
      _clearIdleTimer();
      return;
    }
    if (getIdleHibernateEnabled()) {
      _scheduleIdleTimer();
    } else {
      _clearIdleTimer();
    }
  }

  async function dispose(reason = 'dispose') {
    _disposing = true;
    try {
      _clearIdleTimer();
      if (_activeSession) {
        const session = _activeSession;
        _activeSession = null;
        _detachSessionCleanup(session);
        session.pendingAudioQueue.length = 0;
        session.pendingAudioSamples = 0;
        _emit(
          {
            type: 'stopped',
            sessionId: session.sessionId,
            reason,
            finalText: '',
          },
          session.sender
        );
      }
      await _terminateWorker(reason);
    } finally {
      _disposing = false;
    }
  }

  return {
    warmup,
    startSession,
    pushAudio,
    flushSession,
    stopSession,
    getStatus,
    onEvent,
    refreshIdlePolicy,
    dispose,
  };
}

let _defaultService = null;

function getVoiceService(options) {
  if (!_defaultService) {
    _defaultService = createVoiceService(options);
  }
  return _defaultService;
}

function resetVoiceRuntime(reason = 'runtime-reset') {
  try {
    modelManager.cancelModelInstall();
  } catch (_) {}
  if (!_defaultService) return Promise.resolve();
  return _defaultService.dispose(reason).catch(() => {});
}

module.exports = {
  DEFAULT_IDLE_TIMEOUT_MS,
  createVoiceService,
  getVoiceService,
  resetVoiceRuntime,
};
