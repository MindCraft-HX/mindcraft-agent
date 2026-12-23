import test, { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

import {
  DEFAULT_APP_PREFERENCES,
  VOICE_SILENCE_TIMEOUT_OPTIONS,
  VOICE_VAD_PAUSE_OPTIONS,
  VOICE_VAD_THRESHOLD_OPTIONS,
  normalizeAppPreferences,
} from '../packages/agent/src/settings/appPreferences.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const modelManager = require('../packages/agent/electron/voice/modelManager');
const {
  resolveUnpackedPath,
  cleanSenseVoiceText,
  toFloat32Samples,
  PreRollRingBuffer,
} = require('../packages/agent/electron/voice/asrWorker');
const { createVoiceService } = require('../packages/agent/electron/voice/voiceService');
const { registerVoiceIpc } = require('../packages/agent/electron/voice/voiceIpc');
const { CORE_CHANNELS } = require('../packages/agent/shared/ipcChannels');
const { createAgentBridge } = require('../packages/agent/preload/index');

function makeTempDir(prefix = 'mc-voice-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmTempDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (_) {}
}

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function buildFakeOnnxBuffer(byteLength) {
  const buf = Buffer.alloc(byteLength, 0x2a);
  // Valid ONNX ModelProto protobuf header: field 1 varint (0x08) + ir_version 0x09
  buf[0] = 0x08;
  buf[1] = 0x09;
  return buf;
}

function buildFakeTokensBuffer() {
  const lines = [];
  for (let i = 0; i < 60; i++) {
    lines.push(`tok_${i} ${i}`);
  }
  return Buffer.from(lines.join('\n') + '\n', 'utf8');
}

function createSyntheticModelFixtures() {
  const rawMap = {
    'model.int8.onnx': buildFakeOnnxBuffer(64 * 1024),
    'silero_vad.onnx': buildFakeOnnxBuffer(16 * 1024),
    'tokens.txt': buildFakeTokensBuffer(),
  };

  const gzMap = {};
  const manifestFiles = [];
  let totalRawBytes = 0;
  let totalCompressedBytes = 0;

  for (const [name, rawBuf] of Object.entries(rawMap)) {
    const gzBuf = zlib.gzipSync(rawBuf, { level: 6 });
    const archiveName = `${name}.gz`;
    gzMap[archiveName] = gzBuf;
    totalRawBytes += rawBuf.length;
    totalCompressedBytes += gzBuf.length;
    manifestFiles.push({
      name,
      archiveName,
      encoding: 'gzip',
      rawBytes: rawBuf.length,
      compressedBytes: gzBuf.length,
      rawSha256: sha256Hex(rawBuf),
      compressedSha256: sha256Hex(gzBuf),
    });
  }

  const manifest = {
    id: 'sense-voice-v1',
    version: '1.0.0-test',
    title: 'SenseVoice-Small Test Fixture',
    languages: ['zh', 'en'],
    totalRawBytes,
    totalCompressedBytes,
    files: manifestFiles,
  };

  return { rawMap, gzMap, manifest };
}

function startLocalHttpServer(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () =>
          new Promise((res) => {
            server.closeAllConnections?.();
            server.close(() => res());
          }),
      });
    });
  });
}

// ---------------------------------------------------------------------------
// 1. Packaging, Path Unpacking & Pure Helpers
// ---------------------------------------------------------------------------

describe('Packaging asarUnpack, settings, IPC & preload contracts', () => {
  it('verifies sherpa-onnx-node dependency and all 4 electron-builder configs', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    assert.match(pkg.version, /^\d+\.\d+\.\d+/, 'package.json version must be valid semver');
    assert.equal(pkg.dependencies['sherpa-onnx-node'], '2.0.4');
    assert.match(pkg.scripts['test:undef'], /packages\/agent\/electron\/voice\//);

    const winConfigs = [
      { label: 'package.json', cfg: pkg.build },
      { label: 'build/builder.prod.json', cfg: JSON.parse(fs.readFileSync(path.join(ROOT, 'build/builder.prod.json'), 'utf8')) },
      { label: 'build/builder.beta.json', cfg: JSON.parse(fs.readFileSync(path.join(ROOT, 'build/builder.beta.json'), 'utf8')) },
    ];

    for (const { label, cfg } of winConfigs) {
      for (const unpackRule of [
        'node_modules/sherpa-onnx-node/**/*',
        'node_modules/sherpa-onnx-*/**/*',
        'packages/agent/electron/voice/**/*',
      ]) {
        assert.ok(cfg.asarUnpack.includes(unpackRule), `${label} missing asarUnpack: ${unpackRule}`);
      }
      for (const excludeRule of [
        '!node_modules/sherpa-onnx-darwin-*/**',
        '!node_modules/sherpa-onnx-linux-*/**',
        '!node_modules/sherpa-onnx-win-arm64/**',
      ]) {
        assert.ok(cfg.files.includes(excludeRule), `${label} missing files exclusion: ${excludeRule}`);
      }
    }

    const macCfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'build/builder.prod.ios.json'), 'utf8'));
    for (const unpackRule of [
      'node_modules/sherpa-onnx-node/**/*',
      'node_modules/sherpa-onnx-*/**/*',
      'packages/agent/electron/voice/**/*',
    ]) {
      assert.ok(macCfg.asarUnpack.includes(unpackRule), `builder.prod.ios.json missing asarUnpack: ${unpackRule}`);
    }
    for (const excludeRule of [
      '!node_modules/sherpa-onnx-win-*/**',
      '!node_modules/sherpa-onnx-linux-*/**',
    ]) {
      assert.ok(macCfg.files.includes(excludeRule), `builder.prod.ios.json missing files exclusion: ${excludeRule}`);
    }
  });

  it('rewrites app.asar paths to app.asar.unpacked idempotently and handles unaligned Uint8Array audio views', () => {
    assert.equal(
      resolveUnpackedPath('C:\\Program Files\\MindCraft\\resources\\app.asar\\packages\\agent\\electron\\voice\\asrWorker.js'),
      'C:\\Program Files\\MindCraft\\resources\\app.asar.unpacked\\packages\\agent\\electron\\voice\\asrWorker.js'
    );
    assert.equal(
      resolveUnpackedPath('/Applications/MindCraft.app/Contents/Resources/app.asar/packages/agent/electron/voice/asrWorker.js'),
      '/Applications/MindCraft.app/Contents/Resources/app.asar.unpacked/packages/agent/electron/voice/asrWorker.js'
    );
    // Already unpacked path must not be double-replaced
    assert.equal(
      resolveUnpackedPath('C:\\app.asar.unpacked\\packages\\agent\\electron\\voice\\asrWorker.js'),
      'C:\\app.asar.unpacked\\packages\\agent\\electron\\voice\\asrWorker.js'
    );

    assert.equal(cleanSenseVoiceText('<|zh|><|NEUTRAL|><|Speech|><|withitn|>你好，MindCraft！'), '你好，MindCraft！');

    // Unaligned byteOffset (e.g. Node Buffer slab offset = 1)
    const src = new Float32Array([0.25, -0.5, 0.75, -0.125]);
    const backing = new Uint8Array(src.byteLength + 3);
    backing.set(new Uint8Array(src.buffer), 1);
    const unalignedView = backing.subarray(1, 1 + src.byteLength);
    assert.notEqual(unalignedView.byteOffset % 4, 0);
    const converted = toFloat32Samples(unalignedView);
    assert.equal(converted.length, 4);
    assert.ok(Math.abs(converted[0] - 0.25) < 1e-6);
    assert.ok(Math.abs(converted[1] + 0.5) < 1e-6);

    // PreRollRingBuffer wrap-around order check
    const ring = new PreRollRingBuffer(4);
    ring.push(new Float32Array([1, 2, 3]));
    ring.push(new Float32Array([4, 5]));
    assert.deepEqual(Array.from(ring.drain()), [2, 3, 4, 5]);
    assert.deepEqual(Array.from(ring.drain()), []);
  });

  it('normalizes voice preferences in appPreferences.mjs and persists via settingsFacade.js', () => {
    assert.deepEqual(VOICE_SILENCE_TIMEOUT_OPTIONS, [2000, 3500, 5000, 8000, 0]);
    assert.deepEqual(VOICE_VAD_THRESHOLD_OPTIONS, [0.3, 0.45, 0.6, 0.72]);
    assert.deepEqual(VOICE_VAD_PAUSE_OPTIONS, [350, 550, 800, 1200]);
    assert.equal(DEFAULT_APP_PREFERENCES.voiceAutoSend, true);
    assert.equal(DEFAULT_APP_PREFERENCES.voiceSilenceTimeoutMs, 3500);
    assert.equal(DEFAULT_APP_PREFERENCES.voiceVadThreshold, 0.45);
    assert.equal(DEFAULT_APP_PREFERENCES.voiceVadPauseMs, 550);
    assert.equal(DEFAULT_APP_PREFERENCES.voiceDeviceId, '');
    assert.equal(DEFAULT_APP_PREFERENCES.voiceIdleHibernate, true);

    assert.equal(normalizeAppPreferences({ voiceAutoSend: false }).voiceAutoSend, false);
    assert.equal(normalizeAppPreferences({ voiceAutoSend: 'no' }).voiceAutoSend, true);

    assert.equal(normalizeAppPreferences({ voiceSilenceTimeoutMs: 0 }).voiceSilenceTimeoutMs, 0);
    assert.equal(normalizeAppPreferences({ voiceSilenceTimeoutMs: 2000 }).voiceSilenceTimeoutMs, 2000);
    assert.equal(normalizeAppPreferences({ voiceSilenceTimeoutMs: 3500 }).voiceSilenceTimeoutMs, 3500);
    assert.equal(normalizeAppPreferences({ voiceSilenceTimeoutMs: 5000 }).voiceSilenceTimeoutMs, 5000);
    assert.equal(normalizeAppPreferences({ voiceSilenceTimeoutMs: 8000 }).voiceSilenceTimeoutMs, 8000);
    // null / '' / false / invalid numbers must fall back to 3500 (not coerce to 0!)
    assert.equal(normalizeAppPreferences({ voiceSilenceTimeoutMs: null }).voiceSilenceTimeoutMs, 3500);
    assert.equal(normalizeAppPreferences({ voiceSilenceTimeoutMs: '' }).voiceSilenceTimeoutMs, 3500);
    assert.equal(normalizeAppPreferences({ voiceSilenceTimeoutMs: false }).voiceSilenceTimeoutMs, 3500);
    assert.equal(normalizeAppPreferences({ voiceSilenceTimeoutMs: 1234 }).voiceSilenceTimeoutMs, 3500);

    // VAD threshold supports arbitrary valid numbers in [0.2, 0.85] (2 decimals) and falls back to 0.45 otherwise
    assert.equal(normalizeAppPreferences({ voiceVadThreshold: 0.3 }).voiceVadThreshold, 0.3);
    assert.equal(normalizeAppPreferences({ voiceVadThreshold: 0.72 }).voiceVadThreshold, 0.72);
    assert.equal(normalizeAppPreferences({ voiceVadThreshold: 0.526 }).voiceVadThreshold, 0.53);
    assert.equal(normalizeAppPreferences({ voiceVadThreshold: 0.2 }).voiceVadThreshold, 0.2);
    assert.equal(normalizeAppPreferences({ voiceVadThreshold: 0.85 }).voiceVadThreshold, 0.85);
    assert.equal(normalizeAppPreferences({ voiceVadThreshold: 0.15 }).voiceVadThreshold, 0.45);
    assert.equal(normalizeAppPreferences({ voiceVadThreshold: 0.92 }).voiceVadThreshold, 0.45);
    assert.equal(normalizeAppPreferences({ voiceVadThreshold: null }).voiceVadThreshold, 0.45);
    assert.equal(normalizeAppPreferences({ voiceVadThreshold: false }).voiceVadThreshold, 0.45);

    // VAD mid-sentence pause options [350, 550, 800, 1200], invalid falls back to 550
    assert.equal(normalizeAppPreferences({ voiceVadPauseMs: 350 }).voiceVadPauseMs, 350);
    assert.equal(normalizeAppPreferences({ voiceVadPauseMs: 800 }).voiceVadPauseMs, 800);
    assert.equal(normalizeAppPreferences({ voiceVadPauseMs: 1200 }).voiceVadPauseMs, 1200);
    assert.equal(normalizeAppPreferences({ voiceVadPauseMs: 999 }).voiceVadPauseMs, 550);
    assert.equal(normalizeAppPreferences({ voiceVadPauseMs: '' }).voiceVadPauseMs, 550);

    const dir = makeTempDir('mc-voice-facade-');
    try {
      delete require.cache[require.resolve('../packages/agent/electron/settingsFacade')];
      const facade = require('../packages/agent/electron/settingsFacade');
      facade.init(dir);
      assert.deepEqual(facade.getVoiceSettings(), {
        voiceSilenceTimeoutMs: 5000,
        voiceDeviceId: '',
        voiceIdleHibernate: true,
      });

      facade.setVoiceSettings({
        voiceSilenceTimeoutMs: 0,
        voiceDeviceId: 'mic-usb-01',
        voiceIdleHibernate: false,
      });
      facade.flush();
      assert.deepEqual(facade.getVoiceSettings(), {
        voiceSilenceTimeoutMs: 0,
        voiceDeviceId: 'mic-usb-01',
        voiceIdleHibernate: false,
      });
      facade._reset();
    } finally {
      rmTempDir(dir);
    }
  });

  it('exposes all 11 voice IPC channels and preload bridge methods, plus main permission gate', () => {
    const expectedChannels = {
      VOICE_GET_STATUS: 'voice-get-status',
      VOICE_INSTALL_MODEL: 'voice-install-model',
      VOICE_CANCEL_INSTALL: 'voice-cancel-install',
      VOICE_REMOVE_MODEL: 'voice-remove-model',
      VOICE_WARMUP: 'voice-warmup',
      VOICE_START_SESSION: 'voice-start-session',
      VOICE_PUSH_AUDIO: 'voice-push-audio',
      VOICE_FLUSH_SESSION: 'voice-flush-session',
      VOICE_STOP_SESSION: 'voice-stop-session',
      VOICE_EVENT: 'voice-event',
      VOICE_INSTALL_PROGRESS: 'voice-install-progress',
    };
    for (const [k, v] of Object.entries(expectedChannels)) {
      assert.equal(CORE_CHANNELS[k], v);
    }

    const calls = [];
    const listeners = new Map();
    const fakeIpcRenderer = {
      invoke: (ch, ...args) => {
        calls.push({ kind: 'invoke', ch, args });
        return Promise.resolve({ ok: true });
      },
      send: (ch, ...args) => {
        calls.push({ kind: 'send', ch, args });
      },
      sendSync: () => null,
      on: (ch, fn) => {
        listeners.set(ch, fn);
      },
      removeListener: (ch, fn) => {
        if (listeners.get(ch) === fn) listeners.delete(ch);
      },
      removeAllListeners: (ch) => listeners.delete(ch),
    };

    const bridge = createAgentBridge(fakeIpcRenderer);
    bridge.voiceGetStatus();
    bridge.voiceInstallModel();
    bridge.voiceCancelInstall();
    bridge.voiceRemoveModel();
    bridge.voiceWarmup();
    bridge.voiceStartSession('s-1');
    bridge.voicePushAudio('s-1', new Float32Array([0.1, -0.1]));
    bridge.voiceFlushSession('s-1');
    bridge.voiceStopSession('s-1');

    const pushCall = calls.find((c) => c.ch === 'voice-push-audio');
    assert.ok(pushCall, 'voicePushAudio must call ipcRenderer.send');
    assert.equal(pushCall.kind, 'send');
    assert.equal(pushCall.args[0].sessionId, 's-1');

    let receivedEvent = null;
    const offEvent = bridge.onVoiceEvent((ev) => { receivedEvent = ev; });
    listeners.get('voice-event')({}, { type: 'partial', text: 'hi' });
    assert.deepEqual(receivedEvent, { type: 'partial', text: 'hi' });
    offEvent();
    assert.equal(listeners.has('voice-event'), false);

    let receivedProgress = null;
    const offProg = bridge.onVoiceInstallProgress((p) => { receivedProgress = p; });
    listeners.get('voice-install-progress')({}, { state: 'downloading', percent: 42 });
    assert.deepEqual(receivedProgress, { state: 'downloading', percent: 42 });
    offProg();
    assert.equal(listeners.has('voice-install-progress'), false);

    // Check electron/main.js microphone permission gate presence
    const mainJs = fs.readFileSync(path.join(ROOT, 'electron/main.js'), 'utf8');
    assert.match(mainJs, /setPermissionRequestHandler/);
    assert.match(mainJs, /previewWebContents\.has/);
    assert.match(mainJs, /askForMediaAccess\?\.\('microphone'\)|askForMediaAccess\('microphone'\)/);
  });
});

// ---------------------------------------------------------------------------
// 2. COS Streaming Gzip Model Manager Tests (Local HTTP Server)
// ---------------------------------------------------------------------------

describe('modelManager COS streaming gunzip, SHA256 verification, cancel, fallback & remove', () => {
  it('streams & gunzips all model files, reports throttled progress, deduplicates concurrent calls, skips installed subfiles, and removes cleanly', async () => {
    const userDataDir = makeTempDir('mc-model-ok-');
    const { rawMap, gzMap, manifest } = createSyntheticModelFixtures();
    let requestCounts = {};

    const httpSrv = await startLocalHttpServer((req, res) => {
      const name = (req.url || '').replace(/^\/+/, '');
      requestCounts[name] = (requestCounts[name] || 0) + 1;

      if (name === 'manifest.json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(manifest));
        return;
      }
      if (gzMap[name]) {
        const buf = gzMap[name];
        res.writeHead(200, {
          'Content-Type': 'application/gzip',
          'Content-Length': String(buf.length),
        });
        // Stream in two chunks so progress callback fires across chunks
        const mid = Math.floor(buf.length / 2);
        res.write(buf.subarray(0, mid));
        setTimeout(() => {
          res.end(buf.subarray(mid));
        }, 25);
        return;
      }
      res.writeHead(404);
      res.end('Not found');
    });

    try {
      const initialStatus = modelManager.getModelStatus(userDataDir);
      assert.equal(initialStatus.installed, false);
      assert.equal(
        initialStatus.modelDir,
        path.join(userDataDir, 'asr-models', 'sense-voice-v1')
      );

      const progressA = [];
      const progressB = [];

      // Trigger two concurrent installModel calls to verify single-instance deduplication
      const p1 = modelManager.installModel(userDataDir, {
        baseUrl: httpSrv.baseUrl,
        onProgress: (p) => progressA.push(p),
      });
      const p2 = modelManager.installModel(userDataDir, {
        baseUrl: httpSrv.baseUrl,
        onProgress: (p) => progressB.push(p),
      });
      assert.equal(p1, p2, 'concurrent installModel calls must share the exact same Promise');

      const finalStatus = await p1;
      assert.equal(finalStatus.installed, true);
      assert.equal(finalStatus.state, 'ready');
      assert.equal(finalStatus.version, '1.0.0-test');
      assert.equal(finalStatus.totalBytes, manifest.totalRawBytes);

      // Progress assertions
      assert.ok(progressA.length >= 2, 'should emit multiple progress snapshots');
      assert.ok(progressB.length >= 1, 'second subscriber should also receive progress');
      assert.equal(progressA[progressA.length - 1].percent, 100);
      assert.equal(progressA[0].state, 'downloading');

      // Verify decompressed files match exact raw bytes & zero .part files remain
      const modelDir = modelManager.getModelDir(userDataDir);
      for (const [filename, expectedRaw] of Object.entries(rawMap)) {
        const diskBuf = fs.readFileSync(path.join(modelDir, filename));
        assert.ok(diskBuf.equals(expectedRaw), `${filename} decompressed bytes must match original`);
      }
      const leftoverParts = fs.readdirSync(modelDir).filter((f) => f.endsWith('.part'));
      assert.deepEqual(leftoverParts, []);

      // Re-running installModel when already installed must skip all 3 subfile downloads
      requestCounts = {};
      const skippedStatus = await modelManager.installModel(userDataDir, {
        baseUrl: httpSrv.baseUrl,
      });
      assert.equal(skippedStatus.installed, true);
      assert.equal(requestCounts['model.int8.onnx.gz'] || 0, 0, 'verified subfile must be skipped');
      assert.equal(requestCounts['silero_vad.onnx.gz'] || 0, 0, 'verified subfile must be skipped');
      assert.equal(requestCounts['tokens.txt.gz'] || 0, 0, 'verified subfile must be skipped');

      // Remove model and verify beforeRemove hook runs BEFORE directory deletion
      let beforeRemoveCalledWhileExists = false;
      const removeRes = await modelManager.removeModel(userDataDir, {
        beforeRemove: async () => {
          beforeRemoveCalledWhileExists = fs.existsSync(modelDir);
        },
      });
      assert.equal(beforeRemoveCalledWhileExists, true);
      assert.equal(removeRes.ok, true);
      assert.equal(removeRes.installed, false);
      assert.ok(removeRes.freedBytes >= manifest.totalRawBytes);
      assert.equal(fs.existsSync(modelDir), false);
    } finally {
      await httpSrv.close();
      rmTempDir(userDataDir);
    }
  });

  it('rejects on SHA256 mismatch and cleans up all .part temporary files', async () => {
    const userDataDir = makeTempDir('mc-model-badsha-');
    const { gzMap, manifest } = createSyntheticModelFixtures();
    // Corrupt rawSha256 in manifest for the first file
    const tamperedManifest = structuredClone(manifest);
    tamperedManifest.files[0].rawSha256 = '0'.repeat(64);

    const httpSrv = await startLocalHttpServer((req, res) => {
      const name = (req.url || '').replace(/^\/+/, '');
      if (name === 'manifest.json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(tamperedManifest));
        return;
      }
      if (gzMap[name]) {
        res.writeHead(200, { 'Content-Type': 'application/gzip' });
        res.end(gzMap[name]);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    try {
      await assert.rejects(
        () => modelManager.installModel(userDataDir, { baseUrl: httpSrv.baseUrl }),
        /SHA256 mismatch/i
      );

      const modelDir = modelManager.getModelDir(userDataDir);
      if (fs.existsSync(modelDir)) {
        const entries = fs.readdirSync(modelDir);
        assert.deepEqual(
          entries.filter((f) => f.endsWith('.part') || f.endsWith('.onnx')),
          [],
          'tampered file and .part file must be removed immediately'
        );
      }
      assert.equal(modelManager.getModelStatus(userDataDir).installed, false);
    } finally {
      await httpSrv.close();
      rmTempDir(userDataDir);
    }
  });

  it('supports AbortController cancellation mid-download and cleans up .part files', async () => {
    const userDataDir = makeTempDir('mc-model-cancel-');
    const { gzMap, manifest } = createSyntheticModelFixtures();
    let firstChunkSentResolve;
    const firstChunkSent = new Promise((r) => { firstChunkSentResolve = r; });

    const httpSrv = await startLocalHttpServer((req, res) => {
      const name = (req.url || '').replace(/^\/+/, '');
      if (name === 'manifest.json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(manifest));
        return;
      }
      if (gzMap[name]) {
        const buf = gzMap[name];
        res.writeHead(200, {
          'Content-Type': 'application/gzip',
          'Content-Length': String(buf.length),
        });
        // Write first half and hang until client aborts
        res.write(buf.subarray(0, Math.min(256, buf.length)));
        firstChunkSentResolve();
        return;
      }
      res.writeHead(404);
      res.end();
    });

    try {
      const installPromise = modelManager.installModel(userDataDir, {
        baseUrl: httpSrv.baseUrl,
      });

      await firstChunkSent;
      const cancelRes = modelManager.cancelModelInstall();
      assert.equal(cancelRes.cancelled, true);

      await assert.rejects(installPromise, /cancelled|aborted/i);

      const modelDir = modelManager.getModelDir(userDataDir);
      if (fs.existsSync(modelDir)) {
        const parts = fs.readdirSync(modelDir).filter((f) => f.endsWith('.part'));
        assert.deepEqual(parts, [], '.part files must be cleaned on cancel');
      }
      assert.equal(modelManager.getModelStatus(userDataDir).installed, false);
    } finally {
      await httpSrv.close();
      rmTempDir(userDataDir);
    }
  });

  it('falls back to raw direct download mirror when primary COS returns HTTP error', async () => {
    const userDataDir = makeTempDir('mc-model-fallback-');
    const { rawMap } = createSyntheticModelFixtures();

    const httpSrv = await startLocalHttpServer((req, res) => {
      const urlPath = req.url || '';
      if (urlPath.startsWith('/primary/')) {
        res.writeHead(503, { 'Content-Type': 'text/plain' });
        res.end('COS temporarily unavailable');
        return;
      }
      if (urlPath.startsWith('/mirror/')) {
        const filename = urlPath.slice('/mirror/'.length);
        if (rawMap[filename]) {
          res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
          res.end(rawMap[filename]);
          return;
        }
      }
      res.writeHead(404);
      res.end();
    });

    try {
      const fallbackMirrors = {};
      for (const [name, buf] of Object.entries(rawMap)) {
        fallbackMirrors[name] = {
          minBytes: 16,
          maxBytes: 1024 * 1024,
          estimatedBytes: buf.length,
          urls: [`${httpSrv.baseUrl}/mirror/${name}`],
        };
      }

      const status = await modelManager.installModel(userDataDir, {
        baseUrl: `${httpSrv.baseUrl}/primary`,
        allowFallback: true,
        fallbackMirrors,
      });
      assert.equal(status.installed, true);
      for (const [name, expected] of Object.entries(rawMap)) {
        const actual = fs.readFileSync(path.join(status.modelDir, name));
        assert.ok(actual.equals(expected));
      }
    } finally {
      await httpSrv.close();
      rmTempDir(userDataDir);
    }
  });
});

// ---------------------------------------------------------------------------
// 3. voiceService Lifecycle: Cold-Start Buffering, Flush, Preemption & Hibernation
// ---------------------------------------------------------------------------

function writeMockAsrWorkerScript(dir) {
  const scriptPath = path.join(dir, 'mockAsrWorker.cjs');
  const code = `'use strict';
const { parentPort, workerData } = require('worker_threads');

const bootDelayMs = Number(workerData?.bootDelayMs ?? 140);
let currentSessionId = 'default';
let totalSamplesBySession = new Map();
let frameValuesBySession = new Map();

setTimeout(() => {
  parentPort.postMessage({
    type: 'ready',
    metrics: { totalInitMs: bootDelayMs, mock: true },
  });

  parentPort.on('message', (msg) => {
    if (!msg || typeof msg !== 'object') return;
    const sid = msg.sessionId || currentSessionId;

    if (msg.type === 'reset') {
      currentSessionId = sid;
      totalSamplesBySession.set(sid, 0);
      frameValuesBySession.set(sid, []);
      parentPort.postMessage({ type: 'reset_ack', sessionId: sid });
      return;
    }

    if (msg.type === 'audio') {
      currentSessionId = sid;
      const samples = msg.samples instanceof Float32Array
        ? msg.samples
        : new Float32Array(msg.samples.buffer, msg.samples.byteOffset, Math.floor(msg.samples.byteLength / 4));
      const prevLen = totalSamplesBySession.get(sid) || 0;
      totalSamplesBySession.set(sid, prevLen + samples.length);
      const list = frameValuesBySession.get(sid) || [];
      if (samples.length > 0) {
        list.push(Number(samples[0].toFixed(3)));
      }
      frameValuesBySession.set(sid, list);

      parentPort.postMessage({
        type: 'vad',
        sessionId: sid,
        rms: 0.12,
        db: -18.4,
        speaking: true,
        vadSpeaking: true,
        silenceMs: 0,
      });
      parentPort.postMessage({
        type: 'partial',
        sessionId: sid,
        text: 'partial:' + list.join(','),
        audioSec: Number(((prevLen + samples.length) / 16000).toFixed(2)),
        inferMs: 4.5,
        rtf: 0.01,
      });
      return;
    }

    if (msg.type === 'flush') {
      const count = totalSamplesBySession.get(sid) || 0;
      const tags = frameValuesBySession.get(sid) || [];
      const text = count > 0 ? ('final[' + sid + ']:' + tags.join(',') + '#' + count) : '';
      const audioSec = Number((count / 16000).toFixed(2));
      totalSamplesBySession.set(sid, 0);
      frameValuesBySession.set(sid, []);

      if (text) {
        parentPort.postMessage({
          type: 'final',
          sessionId: sid,
          reason: 'flush',
          text,
          audioSec,
          inferMs: 6.2,
          rtf: 0.012,
        });
      }
      parentPort.postMessage({
        type: 'flushed',
        sessionId: sid,
        reqId: msg.reqId,
        finalText: text,
        flushedText: text,
        inferMs: text ? 6.2 : 0,
        audioSec,
      });
    }
  });
}, bootDelayMs);
`;
  fs.writeFileSync(scriptPath, code, 'utf8');
  return scriptPath;
}

describe('voiceService cold-start queue, flush, session preemption, idle hibernation & IPC wiring', () => {
  it('buffers PCM frames pushed during cold wakeup with zero loss, flushes final text, preempts old sessions, and auto-hibernates/wakes up', async () => {
    const tempDir = makeTempDir('mc-voice-svc-');
    const mockWorkerPath = writeMockAsrWorkerScript(tempDir);
    const events = [];
    let idleHibernateEnabled = true;

    const service = createVoiceService({
      userDataDir: tempDir,
      isModelInstalled: () => true,
      workerPath: mockWorkerPath,
      workerData: { bootDelayMs: 140 },
      idleTimeoutMs: 90,
      getIdleHibernateEnabled: () => idleHibernateEnabled,
      onEvent: (ev) => events.push(ev),
    });

    try {
      assert.equal(service.getStatus().workerState, 'hibernated');

      // 1. Start session-A while worker is cold (hibernated)
      const startA = await service.startSession('session-A');
      assert.equal(startA.ok, true);
      assert.equal(startA.ready, false, 'worker should still be cold-booting right after startSession');

      // Push 3 PCM frames IMMEDIATELY before the 140ms worker boot finishes
      const f1 = new Float32Array(1600).fill(0.111);
      const f2 = new Float32Array(1600).fill(0.222);
      const f3 = new Float32Array(1600).fill(0.333);
      assert.equal(service.pushAudio('session-A', f1), true);
      assert.equal(service.pushAudio('session-A', f2), true);
      assert.equal(service.pushAudio('session-A', f3), true);

      // Flush immediately while worker is still booting — must wait for boot, drain all 3 frames in FIFO order, and return final text!
      const flushA = await service.flushSession('session-A');
      assert.equal(flushA.ok, true);
      assert.equal(flushA.finalText, 'final[session-A]:0.111,0.222,0.333#4800');
      assert.equal(flushA.audioSec, 0.3);
      assert.equal(service.getStatus().workerState, 'ready');

      // 2. Push one more frame into session-A, then preempt with session-B
      service.pushAudio('session-A', new Float32Array(1600).fill(0.444));
      const startB = await service.startSession('session-B');
      assert.equal(startB.ok, true);
      assert.equal(service.getStatus().activeSessionId, 'session-B');

      const preemptedEvent = events.find(
        (e) => e.type === 'stopped' && e.sessionId === 'session-A' && e.reason === 'preempted'
      );
      assert.ok(preemptedEvent, 'preempted session-A must receive stopped event with reason=preempted');
      assert.equal(preemptedEvent.finalText, 'final[session-A]:0.444#1600');

      // Stale frames from session-A must be rejected
      assert.equal(service.pushAudio('session-A', new Float32Array(1600).fill(0.999)), false);

      // 3. Stop session-B and verify idle hibernation triggers after ~90ms
      service.pushAudio('session-B', new Float32Array(1600).fill(0.555));
      const stopB = await service.stopSession('session-B');
      assert.equal(stopB.finalText, 'final[session-B]:0.555#1600');
      assert.equal(service.getStatus().activeSessionId, null);

      await new Promise((r) => setTimeout(r, 170));
      assert.equal(service.getStatus().workerState, 'hibernated');
      assert.ok(
        events.some((e) => e.type === 'hibernated' && e.reason === 'idle-timeout'),
        'should emit hibernated event after idle timeout'
      );

      // 4. Re-awaken from hibernation with cold-start frames & disable idleHibernate
      idleHibernateEnabled = false;
      await service.startSession('session-C');
      service.pushAudio('session-C', new Float32Array(1600).fill(0.777));
      const stopC = await service.stopSession('session-C');
      assert.equal(stopC.finalText, 'final[session-C]:0.777#1600');

      await new Promise((r) => setTimeout(r, 150));
      assert.equal(
        service.getStatus().workerState,
        'ready',
        'worker must stay ready when idleHibernate is false'
      );
    } finally {
      await service.dispose('test-cleanup');
      rmTempDir(tempDir);
    }
  });

  it('routes IPC commands and zero-roundtrip audio push via registerVoiceIpc', async () => {
    const tempDir = makeTempDir('mc-voice-ipc-');
    const mockWorkerPath = writeMockAsrWorkerScript(tempDir);
    const service = createVoiceService({
      userDataDir: tempDir,
      isModelInstalled: () => true,
      workerPath: mockWorkerPath,
      workerData: { bootDelayMs: 30 },
      idleTimeoutMs: 60_000,
    });

    const handlers = new Map();
    const listeners = new Map();
    const fakeIpcMain = {
      handle: (ch, fn) => handlers.set(ch, fn),
      on: (ch, fn) => listeners.set(ch, fn),
    };
    const sentEvents = [];
    const fakeSender = {
      isDestroyed: () => false,
      send: (ch, data) => sentEvents.push({ ch, data }),
      once: () => {},
      removeListener: () => {},
    };

    try {
      registerVoiceIpc(fakeIpcMain, { userDataDir: tempDir, voiceService: service });

      const status = await handlers.get(CORE_CHANNELS.VOICE_GET_STATUS)({ sender: fakeSender });
      assert.equal(status.workerState, 'hibernated');

      const started = await handlers.get(CORE_CHANNELS.VOICE_START_SESSION)(
        { sender: fakeSender },
        { sessionId: 'ipc-sess-1' }
      );
      assert.equal(started.ok, true);

      listeners.get(CORE_CHANNELS.VOICE_PUSH_AUDIO)(
        { sender: fakeSender },
        { sessionId: 'ipc-sess-1', samples: new Float32Array(1600).fill(0.321) }
      );

      const flushed = await handlers.get(CORE_CHANNELS.VOICE_FLUSH_SESSION)(
        { sender: fakeSender },
        'ipc-sess-1'
      );
      assert.equal(flushed.finalText, 'final[ipc-sess-1]:0.321#1600');

      await handlers.get(CORE_CHANNELS.VOICE_STOP_SESSION)({ sender: fakeSender }, 'ipc-sess-1');
      assert.ok(
        sentEvents.some((e) => e.ch === CORE_CHANNELS.VOICE_EVENT && e.data.type === 'final'),
        'sender WebContents must receive VOICE_EVENT final push'
      );
    } finally {
      await service.dispose('test-ipc-cleanup');
      rmTempDir(tempDir);
    }
  });
});

// ---------------------------------------------------------------------------
// 4. Optional Real Model Integration Smoke (auto-skipped in CI if not present)
// ---------------------------------------------------------------------------

test('real asrWorker.js + sherpa-onnx-node streaming recognition smoke test', async (t) => {
  const localModelsDir = path.join(ROOT, 'docs', 'local', 'asr-demo', 'models');
  const required = ['model.int8.onnx', 'silero_vad.onnx', 'tokens.txt', 'test-zh-en.wav'];
  const allExist = required.every((name) => fs.existsSync(path.join(localModelsDir, name)));

  if (!allExist) {
    t.skip('Local ignored docs/local/asr-demo/models not present; skipping real ONNX smoke test');
    return;
  }

  const sherpaOnnx = require('sherpa-onnx-node');
  // Electron 36 sandbox contract: enableExternalBuffer = false
  const wave = sherpaOnnx.readWave(path.join(localModelsDir, 'test-zh-en.wav'), false);
  assert.equal(wave.sampleRate, 16000);
  assert.ok(wave.samples.length > 16000);

  const events = [];
  const service = createVoiceService({
    modelsDir: localModelsDir,
    isModelInstalled: () => true,
    idleTimeoutMs: 60_000,
    onEvent: (ev) => events.push(ev),
  });

  try {
    await service.startSession('real-smoke-1');

    // Push first 1.5 seconds immediately while real ONNX worker is still cold-loading (~1.3s),
    // then stream the rest at fast 15ms cadence to exercise VAD + partial + final + flush!
    const chunkSize = 1600; // 100ms @ 16kHz
    const coldChunksEnd = Math.min(wave.samples.length, 16000 * 1.5);
    let offset = 0;
    for (; offset < coldChunksEnd; offset += chunkSize) {
      service.pushAudio('real-smoke-1', wave.samples.subarray(offset, Math.min(wave.samples.length, offset + chunkSize)));
    }

    await service.warmup();

    for (; offset < wave.samples.length; offset += chunkSize) {
      service.pushAudio('real-smoke-1', wave.samples.subarray(offset, Math.min(wave.samples.length, offset + chunkSize)));
      await new Promise((r) => setTimeout(r, 15));
    }

    const flushed = await service.flushSession('real-smoke-1');
    assert.equal(flushed.ok, true);
    assert.ok(flushed.finalText.length >= 10, `expected non-empty recognition text, got: "${flushed.finalText}"`);
    assert.doesNotMatch(flushed.finalText, /<\|[^|]*\|>/, 'SenseVoice tags must be stripped');
    assert.match(flushed.finalText, /MindCraft|Claude|语音|测试|配置/i);

    assert.ok(events.some((e) => e.type === 'vad'), 'should emit vad events');
    assert.ok(events.some((e) => e.type === 'final'), 'should emit final events');

    await service.stopSession('real-smoke-1', { flush: false });
  } finally {
    await service.dispose('real-smoke-cleanup');
  }
});
