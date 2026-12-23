'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  SAMPLE_RATE,
  ENERGY_ONSET_RMS,
  ENERGY_ACTIVE_RMS,
  normalizeVadConfig,
  deriveVadRuntimeParams,
  startWorkerLoop,
} = require('../packages/agent/electron/voice/asrWorker');
const { createVoiceService } = require('../packages/agent/electron/voice/voiceService');
const { registerVoiceIpc } = require('../packages/agent/electron/voice/voiceIpc');
const { CORE_CHANNELS } = require('../packages/agent/shared/ipcChannels');

function createMockSherpaOnnx() {
  const stats = {
    recognizerCreations: 0,
    vadCreations: [],
    vadClearCalls: 0,
    vadResetCalls: 0,
    decodedWaveforms: [],
  };

  class FakeOfflineRecognizer {
    constructor(cfg) {
      stats.recognizerCreations += 1;
      this.cfg = cfg;
    }

    createStream() {
      const stream = {
        samples: null,
        acceptWaveform({ samples }) {
          stream.samples = samples;
        },
      };
      return stream;
    }

    decode() {}

    getResult() {
      return { text: '' };
    }

    async decodeAsync(stream) {
      const len = stream.samples ? stream.samples.length : 0;
      stats.decodedWaveforms.push(len);
      return { text: `<|zh|><|NEUTRAL|><|Speech|>识别片段(${len})` };
    }
  }

  class FakeVad {
    constructor(cfg) {
      stats.vadCreations.push(cfg);
      this.cfg = cfg;
      this._detected = false;
      this._segments = [];
    }

    acceptWaveform() {
      // Pure silence from Silero VAD's perspective unless externally queued,
      // allowing direct verification of dynamic RMS energy guard & fallback silence samples.
    }

    isDetected() {
      return this._detected;
    }

    isEmpty() {
      return this._segments.length === 0;
    }

    front() {
      return this._segments[0];
    }

    pop() {
      this._segments.shift();
    }

    flush() {}

    clear() {
      stats.vadClearCalls += 1;
      this._segments.length = 0;
    }

    reset() {
      stats.vadResetCalls += 1;
      this._detected = false;
    }
  }

  return {
    sherpaOnnx: {
      version: '2.0.4-mock',
      onnxruntimeVersion: '1.18.0-mock',
      OfflineRecognizer: FakeOfflineRecognizer,
      Vad: FakeVad,
    },
    stats,
  };
}

function createFakeWorkerPort() {
  const emitter = new EventEmitter();
  const outbound = [];
  return {
    outbound,
    port: {
      on: (ev, fn) => emitter.on(ev, fn),
      postMessage: (msg) => outbound.push(msg),
    },
    sendToWorker: (msg) => emitter.emit('message', msg),
  };
}

describe('asrWorker dynamic VAD configuration, lightweight hot-rebuild, and energy threshold scaling', () => {
  it('clamps vadConfig bounds and scales dual-guard RMS & fallback silence samples proportionally', () => {
    // Defaults: 0.45 / 550ms
    const def = deriveVadRuntimeParams();
    assert.equal(def.activeVadThreshold, 0.45);
    assert.equal(def.activeVadPauseMs, 550);
    assert.equal(def.minSilenceDuration, 0.55);
    assert.equal(def.activeEnergyOnsetRms, ENERGY_ONSET_RMS);
    assert.equal(def.activeEnergyActiveRms, ENERGY_ACTIVE_RMS);
    assert.equal(def.activeFallbackSilenceSamples, Math.round(SAMPLE_RATE * 0.55));

    // Clamping out-of-range inputs
    assert.deepEqual(normalizeVadConfig({ threshold: 0.05, minSilenceDurationMs: 80 }), {
      threshold: 0.2,
      minSilenceDurationMs: 250,
      minSilenceDuration: 0.25,
    });
    assert.deepEqual(normalizeVadConfig({ threshold: 0.99, minSilenceDurationMs: 5000 }), {
      threshold: 0.85,
      minSilenceDurationMs: 2000,
      minSilenceDuration: 2,
    });
    assert.deepEqual(normalizeVadConfig({ threshold: null, minSilenceDurationMs: 'bad' }), {
      threshold: 0.45,
      minSilenceDurationMs: 550,
      minSilenceDuration: 0.55,
    });

    // Strong noise resistance (0.72 -> scale 1.6) + 1200ms thinking pause
    const strong = deriveVadRuntimeParams({ threshold: 0.72, minSilenceDurationMs: 1200 });
    assert.equal(strong.activeVadThreshold, 0.72);
    assert.equal(strong.activeVadPauseMs, 1200);
    assert.equal(strong.activeEnergyOnsetRms, Number((0.015 * (0.72 / 0.45)).toFixed(5))); // 0.024
    assert.equal(strong.activeEnergyActiveRms, Number((0.011 * (0.72 / 0.45)).toFixed(5))); // 0.0176
    assert.equal(strong.activeFallbackSilenceSamples, SAMPLE_RATE * 1.2); // 19200
  });

  it('hot-rebuilds only lightweight Silero VAD when vadConfig changes, without reloading OfflineRecognizer, and enforces scaled RMS/pause gates', async () => {
    const { sherpaOnnx, stats } = createMockSherpaOnnx();
    const { port, outbound, sendToWorker } = createFakeWorkerPort();

    const handle = startWorkerLoop({
      port,
      modelsDir: '/fake/models',
      sherpaOnnx,
      exitOnFatal: false,
    });

    assert.ok(handle);
    assert.equal(stats.recognizerCreations, 1, 'SenseVoice OfflineRecognizer loaded once');
    assert.equal(stats.vadCreations.length, 1, 'Silero VAD created once at startup');
    assert.equal(stats.vadCreations[0].sileroVad.threshold, 0.45);
    assert.equal(stats.vadCreations[0].sileroVad.minSilenceDuration, 0.55);
    assert.equal(outbound[0]?.type, 'ready');

    // 1. Reset with IDENTICAL default vadConfig -> zero-overhead vad.clear() + vad.reset(), no createVad()!
    sendToWorker({
      type: 'reset',
      sessionId: 'sess-1',
      reqId: 'r-same',
      vadConfig: { threshold: 0.45, minSilenceDurationMs: 550 },
    });
    const ackSame = outbound.find((m) => m.type === 'reset_ack' && m.reqId === 'r-same');
    assert.equal(ackSame.vadRecreated, false);
    assert.equal(stats.vadCreations.length, 1, 'Silero VAD instance reused when config unchanged');
    assert.equal(stats.recognizerCreations, 1);

    // 2. Reset with UPDATED vadConfig (0.72 strong noise resistance + 1200ms pause) -> lightweight createVad()!
    sendToWorker({
      type: 'reset',
      sessionId: 'sess-2',
      reqId: 'r-updated',
      vadConfig: { threshold: 0.72, minSilenceDurationMs: 1200 },
    });
    const ackUpdated = outbound.find((m) => m.type === 'reset_ack' && m.reqId === 'r-updated');
    assert.equal(ackUpdated.vadRecreated, true);
    assert.equal(stats.vadCreations.length, 2, 'Silero VAD lightly recreated with new parameters');
    assert.equal(stats.recognizerCreations, 1, 'SenseVoice 228MB recognizer NEVER reloaded');
    assert.equal(stats.vadCreations[1].sileroVad.threshold, 0.72);
    assert.equal(stats.vadCreations[1].sileroVad.minSilenceDuration, 1.2);
    assert.deepEqual(handle.getActiveVadState(), {
      activeVadThreshold: 0.72,
      activeVadPauseMs: 1200,
      activeEnergyOnsetRms: 0.024,
      activeEnergyActiveRms: 0.0176,
      activeFallbackSilenceSamples: 19200,
    });

    // 3. Idle reset without vadConfig preserves active (0.72, 1200) without redundant rebuild
    sendToWorker({ type: 'reset', sessionId: '__idle__', reqId: 'r-idle' });
    assert.equal(stats.vadCreations.length, 2);

    // 4. Keyboard noise frame at RMS = 0.019 (> old 0.015 onset, but < scaled 0.024 onset) MUST NOT leak in!
    sendToWorker({ type: 'reset', sessionId: 'sess-noise', vadConfig: { threshold: 0.72, minSilenceDurationMs: 1200 } });
    const keyboardNoise = new Float32Array(4800).fill(0.019); // 300ms @ RMS 0.019
    sendToWorker({ type: 'audio', sessionId: 'sess-noise', samples: keyboardNoise });
    sendToWorker({ type: 'flush', sessionId: 'sess-noise', reqId: 'f-noise' });
    await new Promise((r) => setTimeout(r, 20));
    const noiseFlush = outbound.find((m) => m.type === 'flushed' && m.reqId === 'f-noise');
    assert.equal(noiseFlush.finalText, '', 'keyboard noise below scaled 0.024 RMS onset must be rejected');

    // 5. Real speech at RMS = 0.06 followed by 700ms pause (< 1200ms configured pause) must NOT cut early,
    //    then cuts cleanly once trailing silence reaches >= 1200ms!
    sendToWorker({ type: 'reset', sessionId: 'sess-pause', vadConfig: { threshold: 0.72, minSilenceDurationMs: 1200 } });
    const finalsBefore = outbound.filter((m) => m.type === 'final' && m.sessionId === 'sess-pause').length;
    // 300ms active voice
    sendToWorker({ type: 'audio', sessionId: 'sess-pause', samples: new Float32Array(4800).fill(0.06) });
    // 700ms silence (would have cut at default 550ms, must NOT cut at 1200ms!)
    sendToWorker({ type: 'audio', sessionId: 'sess-pause', samples: new Float32Array(11200).fill(0) });
    await new Promise((r) => setTimeout(r, 20));
    const finalsAt700ms = outbound.filter((m) => m.type === 'final' && m.sessionId === 'sess-pause').length;
    assert.equal(finalsAt700ms, finalsBefore, '700ms pause must not cut utterance when voiceVadPauseMs=1200');

    // Additional 600ms silence -> total 1300ms >= 1200ms -> finalizes utterance!
    sendToWorker({ type: 'audio', sessionId: 'sess-pause', samples: new Float32Array(9600).fill(0) });
    await new Promise((r) => setTimeout(r, 25));
    const finalsAt1300ms = outbound.filter((m) => m.type === 'final' && m.sessionId === 'sess-pause');
    assert.equal(finalsAt1300ms.length, 1, '1300ms pause >= 1200ms finalizes utterance');
    assert.match(finalsAt1300ms[0].text, /^识别片段\(/);
  });

  it('forwards vadConfig end-to-end from registerVoiceIpc -> voiceService.startSession -> worker reset message', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-vad-ipc-'));
    const workerScript = path.join(tempDir, 'vadSpyWorker.cjs');
    fs.writeFileSync(
      workerScript,
      `'use strict';
const { parentPort } = require('worker_threads');
parentPort.postMessage({ type: 'ready', metrics: { mock: true } });
parentPort.on('message', (msg) => {
  if (msg.type === 'reset') {
    parentPort.postMessage({
      type: 'vad',
      sessionId: msg.sessionId,
      rms: 0,
      db: -96,
      speaking: false,
      echoedVadConfig: msg.vadConfig || null,
    });
  }
  if (msg.type === 'flush') {
    parentPort.postMessage({
      type: 'flushed',
      sessionId: msg.sessionId,
      reqId: msg.reqId,
      finalText: '',
      flushedText: '',
      inferMs: 0,
      audioSec: 0,
    });
  }
});
`,
      'utf8'
    );

    const events = [];
    const service = createVoiceService({
      userDataDir: tempDir,
      isModelInstalled: () => true,
      workerPath: workerScript,
      idleTimeoutMs: 60_000,
      onEvent: (ev) => events.push(ev),
    });

    const handlers = new Map();
    const fakeIpcMain = {
      handle: (ch, fn) => handlers.set(ch, fn),
      on: () => {},
    };
    const fakeSender = {
      isDestroyed: () => false,
      send: () => {},
      once: () => {},
      removeListener: () => {},
    };

    try {
      registerVoiceIpc(fakeIpcMain, { userDataDir: tempDir, voiceService: service });

      await handlers.get(CORE_CHANNELS.VOICE_START_SESSION)(
        { sender: fakeSender },
        {
          sessionId: 'vad-sess-1',
          vadConfig: { threshold: 0.6, minSilenceDurationMs: 800 },
        }
      );
      await service.warmup();
      await new Promise((r) => setTimeout(r, 30));

      const echoed = events.find((e) => e.sessionId === 'vad-sess-1' && e.echoedVadConfig);
      assert.ok(echoed, 'worker received reset message with vadConfig');
      assert.deepEqual(echoed.echoedVadConfig, {
        threshold: 0.6,
        minSilenceDurationMs: 800,
      });

      // Also support direct object signature service.startSession({ sessionId, vadConfig })
      await service.startSession({
        sessionId: 'vad-sess-2',
        vadConfig: { threshold: 0.3, minSilenceDurationMs: 350 },
      });
      await new Promise((r) => setTimeout(r, 30));
      const echoed2 = events.find((e) => e.sessionId === 'vad-sess-2' && e.echoedVadConfig);
      assert.ok(echoed2);
      assert.deepEqual(echoed2.echoedVadConfig, {
        threshold: 0.3,
        minSilenceDurationMs: 350,
      });
    } finally {
      await service.dispose('test-vad-ipc');
      try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch (_) {}
    }
  });
});
