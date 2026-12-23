'use strict';

const os = require('os');
const path = require('path');
const { performance } = require('perf_hooks');
const { parentPort, workerData } = require('worker_threads');

const SAMPLE_RATE = 16000;
const PRE_ROLL_MS = 250;
const PRE_ROLL_SAMPLES = Math.round((SAMPLE_RATE * PRE_ROLL_MS) / 1000); // 4000 samples (250ms)
const PARTIAL_INTERVAL_MS = 280;
const VAD_EVENT_THROTTLE_MS = 50;
const MAX_UTTERANCE_SAMPLES = SAMPLE_RATE * 18; // 18s max single utterance
const FALLBACK_SILENCE_SAMPLES = Math.round(SAMPLE_RATE * 0.55); // ~550ms pause fallback
const TAIL_KEEP_SILENCE_SAMPLES = Math.round(SAMPLE_RATE * 0.18); // keep at most 180ms tail silence on final

const DEFAULT_VAD_THRESHOLD = 0.45;
const MIN_VAD_THRESHOLD = 0.2;
const MAX_VAD_THRESHOLD = 0.85;
const DEFAULT_VAD_PAUSE_MS = 550;
const MIN_VAD_PAUSE_MS = 250;
const MAX_VAD_PAUSE_MS = 2000;

// Dual energy guard alongside Silero VAD to protect initial plosives/consonants
const ENERGY_ONSET_RMS = 0.015;
const ENERGY_ACTIVE_RMS = 0.011;

function clampVadNumber(val, min, max, fallback) {
  if (val === '' || val === null || val === undefined || typeof val === 'boolean') {
    return fallback;
  }
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

function normalizeVadConfig(vadConfig = {}) {
  const raw = vadConfig && typeof vadConfig === 'object' ? vadConfig : {};
  const threshold = Number(
    clampVadNumber(raw.threshold, MIN_VAD_THRESHOLD, MAX_VAD_THRESHOLD, DEFAULT_VAD_THRESHOLD).toFixed(2)
  );
  const minSilenceDurationMs = Math.round(
    clampVadNumber(raw.minSilenceDurationMs, MIN_VAD_PAUSE_MS, MAX_VAD_PAUSE_MS, DEFAULT_VAD_PAUSE_MS)
  );
  const minSilenceDuration = Number((minSilenceDurationMs / 1000).toFixed(3));
  return {
    threshold,
    minSilenceDurationMs,
    minSilenceDuration,
  };
}

function deriveVadRuntimeParams(vadConfig = {}) {
  const normalized = normalizeVadConfig(vadConfig);
  const activeVadThreshold = normalized.threshold;
  const activeVadPauseMs = normalized.minSilenceDurationMs;
  const scale = activeVadThreshold / DEFAULT_VAD_THRESHOLD;
  const activeEnergyOnsetRms = Number((ENERGY_ONSET_RMS * scale).toFixed(5));
  const activeEnergyActiveRms = Number((ENERGY_ACTIVE_RMS * scale).toFixed(5));
  const activeFallbackSilenceSamples = Math.round(SAMPLE_RATE * (activeVadPauseMs / 1000));
  return {
    activeVadThreshold,
    activeVadPauseMs,
    minSilenceDuration: normalized.minSilenceDuration,
    scale,
    activeEnergyOnsetRms,
    activeEnergyActiveRms,
    activeFallbackSilenceSamples,
  };
}

function resolveUnpackedPath(targetPath) {
  return String(targetPath || '').replace(/app\.asar(?!\.unpacked)([\\/])/, 'app.asar.unpacked$1');
}

function loadSherpaOnnx() {
  try {
    const resolved = require.resolve('sherpa-onnx-node');
    return require(resolveUnpackedPath(resolved));
  } catch (_) {
    return require('sherpa-onnx-node');
  }
}

/**
 * Strip SenseVoice tags such as <|zh|>, <|en|>, <|HAPPY|>, <|Speech|>, <|withitn|> if present.
 * @param {string} rawText
 * @returns {string}
 */
function cleanSenseVoiceText(rawText) {
  if (!rawText || typeof rawText !== 'string') return '';
  return rawText.replace(/<\|[^|]*\|>/g, '').trim();
}

function joinRecognizedTexts(segments) {
  let acc = '';
  for (const part of segments) {
    const t = typeof part === 'string' ? part.trim() : '';
    if (!t) continue;
    if (!acc) {
      acc = t;
      continue;
    }
    const needSpace = /[A-Za-z0-9]$/.test(acc) && /^[A-Za-z0-9]/.test(t);
    acc += (needSpace ? ' ' : '') + t;
  }
  return acc;
}

/**
 * Concatenate Float32Array chunks into a single contiguous Float32Array.
 * @param {Float32Array[]} chunks
 * @param {number} [totalLen]
 * @returns {Float32Array}
 */
function concatFloat32(chunks, totalLen) {
  if (!chunks || chunks.length === 0) return new Float32Array(0);
  if (chunks.length === 1) return chunks[0];
  const len = totalLen !== undefined ? totalLen : chunks.reduce((acc, c) => acc + c.length, 0);
  const out = new Float32Array(len);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

/**
 * Fixed-capacity circular ring buffer for 250ms audio pre-roll.
 */
class PreRollRingBuffer {
  constructor(capacity) {
    this.capacity = capacity;
    this.buf = new Float32Array(capacity);
    this.writePos = 0;
    this.filled = 0;
  }

  push(samples) {
    const n = samples.length;
    if (n === 0) return;
    if (n >= this.capacity) {
      const tail = samples.subarray(n - this.capacity);
      this.buf.set(tail, 0);
      this.writePos = 0;
      this.filled = this.capacity;
      return;
    }

    const firstPart = Math.min(n, this.capacity - this.writePos);
    this.buf.set(samples.subarray(0, firstPart), this.writePos);
    if (firstPart < n) {
      this.buf.set(samples.subarray(firstPart), 0);
    }
    this.writePos = (this.writePos + n) % this.capacity;
    this.filled = Math.min(this.capacity, this.filled + n);
  }

  drain() {
    if (this.filled === 0) return new Float32Array(0);
    const out = new Float32Array(this.filled);
    if (this.filled < this.capacity) {
      out.set(this.buf.subarray(0, this.filled), 0);
    } else {
      const firstLen = this.capacity - this.writePos;
      out.set(this.buf.subarray(this.writePos), 0);
      if (this.writePos > 0) {
        out.set(this.buf.subarray(0, this.writePos), firstLen);
      }
    }
    this.clear();
    return out;
  }

  clear() {
    this.writePos = 0;
    this.filled = 0;
  }
}

/**
 * Safely convert Float32Array / Uint8Array / Buffer / Int16Array / ArrayBuffer to Float32Array,
 * handling unaligned Node Buffer pool byteOffsets cleanly.
 */
function toFloat32Samples(raw) {
  if (!raw) return new Float32Array(0);
  if (raw instanceof Float32Array) {
    return raw;
  }
  if (raw instanceof Int16Array) {
    const out = new Float32Array(raw.length);
    for (let i = 0; i < raw.length; i++) {
      out[i] = raw[i] / 32768.0;
    }
    return out;
  }
  if (raw instanceof ArrayBuffer) {
    const floatLen = Math.floor(raw.byteLength / 4);
    return new Float32Array(raw, 0, floatLen);
  }
  if (ArrayBuffer.isView(raw)) {
    const floatLen = Math.floor(raw.byteLength / 4);
    if (floatLen <= 0) return new Float32Array(0);
    if (raw.byteOffset % 4 === 0) {
      return new Float32Array(raw.buffer, raw.byteOffset, floatLen);
    }
    const byteLen = floatLen * 4;
    const aligned = new Uint8Array(byteLen);
    aligned.set(new Uint8Array(raw.buffer, raw.byteOffset, byteLen));
    return new Float32Array(aligned.buffer);
  }
  if (Array.isArray(raw)) {
    return Float32Array.from(raw);
  }
  return new Float32Array(0);
}

function computeFrameStats(samples) {
  const n = samples.length;
  if (n === 0) return { rms: 0, peak: 0, db: -96 };
  let sumSq = 0;
  let peak = 0;
  for (let i = 0; i < n; i++) {
    const v = samples[i];
    const av = v < 0 ? -v : v;
    if (av > peak) peak = av;
    sumSq += v * v;
  }
  const rms = Math.sqrt(sumSq / n);
  const db = rms > 1e-5 ? Math.max(-96, 20 * Math.log10(rms)) : -96;
  return { rms, peak, db };
}

function createRecognizerAndVad(modelsDir, sherpaOnnx, initialVadConfig = {}) {
  const modelPath = path.join(modelsDir, 'model.int8.onnx');
  const tokensPath = path.join(modelsDir, 'tokens.txt');
  const vadPath = path.join(modelsDir, 'silero_vad.onnx');
  const cpuCount = (os.cpus() || []).length || 4;
  const numThreads = Math.min(4, Math.max(2, cpuCount >> 1));

  const t0 = performance.now();
  const recognizer = new sherpaOnnx.OfflineRecognizer({
    featConfig: {
      sampleRate: SAMPLE_RATE,
      featureDim: 80,
    },
    modelConfig: {
      senseVoice: {
        model: modelPath,
        useInverseTextNormalization: 1,
        useItn: 1,
        language: 'auto',
      },
      tokens: tokensPath,
      numThreads,
      debug: 0,
      provider: 'cpu',
    },
  });
  const t1 = performance.now();

  const createVad = (vadConfig = {}) => {
    const cfg = normalizeVadConfig(vadConfig);
    return new sherpaOnnx.Vad(
      {
        sileroVad: {
          model: vadPath,
          threshold: cfg.threshold,
          minSilenceDuration: cfg.minSilenceDuration,
          minSpeechDuration: 0.18,
          windowSize: 512,
          maxSpeechDuration: 18,
        },
        sampleRate: SAMPLE_RATE,
        numThreads: 1,
        provider: 'cpu',
        debug: 0,
      },
      60
    );
  };

  const vad = createVad(initialVadConfig);
  const t2 = performance.now();

  // Warmup ONNX Runtime memory arena & kernels once so first user sentence has zero cold-start jitter
  const warmStream = recognizer.createStream();
  warmStream.acceptWaveform({
    sampleRate: SAMPLE_RATE,
    samples: new Float32Array(Math.round(SAMPLE_RATE * 2.0)),
  });
  recognizer.decode(warmStream);
  recognizer.getResult(warmStream);
  const t3 = performance.now();

  return {
    recognizer,
    vad,
    createVad,
    metrics: {
      numThreads,
      recognizerLoadMs: Number((t1 - t0).toFixed(1)),
      vadLoadMs: Number((t2 - t1).toFixed(1)),
      warmupMs: Number((t3 - t2).toFixed(1)),
      totalInitMs: Number((t3 - t0).toFixed(1)),
      sherpaVersion: sherpaOnnx.version,
      onnxruntimeVersion: sherpaOnnx.onnxruntimeVersion,
    },
  };
}

function startWorkerLoop(runtimeOpts = {}) {
  const port = runtimeOpts.port || parentPort;
  const initialWorkerData = runtimeOpts.workerData !== undefined ? runtimeOpts.workerData : workerData;
  const modelsDir = resolveUnpackedPath(
    runtimeOpts.modelsDir || initialWorkerData?.modelsDir || path.join(__dirname, 'models')
  );

  let vadParams = deriveVadRuntimeParams(initialWorkerData?.vadConfig);
  let activeVadThreshold = vadParams.activeVadThreshold;
  let activeVadPauseMs = vadParams.activeVadPauseMs;
  let activeEnergyOnsetRms = vadParams.activeEnergyOnsetRms;
  let activeEnergyActiveRms = vadParams.activeEnergyActiveRms;
  let activeFallbackSilenceSamples = vadParams.activeFallbackSilenceSamples;

  let sherpaOnnx;
  let engine;
  try {
    sherpaOnnx = runtimeOpts.sherpaOnnx || loadSherpaOnnx();
    engine = runtimeOpts.engine || createRecognizerAndVad(modelsDir, sherpaOnnx, {
      threshold: activeVadThreshold,
      minSilenceDurationMs: activeVadPauseMs,
    });
  } catch (err) {
    port.postMessage({
      type: 'error',
      fatal: true,
      message: `ASR worker initialization failed: ${err?.message || String(err)}`,
    });
    if (runtimeOpts.exitOnFatal !== false) {
      process.exit(1);
    }
    return null;
  }

  const { recognizer } = engine;
  let vad = engine.vad;

  let currentSessionId = 'default';
  let utteranceId = 0;
  let inSpeech = false;
  const preRollRing = new PreRollRingBuffer(PRE_ROLL_SAMPLES);
  let utteranceChunks = [];
  let utteranceSamplesLen = 0;
  let speechSamplesLen = 0;
  let activeEnergySamples = 0;
  let trailingSilenceSamples = 0;
  let continuousSilenceSamples = 0;
  let peakRms = 0;
  let vadConfirmedSpeech = false;
  let lastPartialText = '';
  let lastPartialAt = 0;
  let lastVadEmitAt = 0;
  let lastEmittedSpeaking = false;

  // Unflushed finalized segments within the current session (returned & cleared on flush)
  let pendingFinalTexts = [];
  let pendingFinalAudioSec = 0;
  let pendingFinalInferMs = 0;

  // Inference concurrency control:
  // - Single slot: partial decodes skip when an inference is already in flight.
  // - Final / flush decodes chain onto inferChain so they never drop.
  let inferInFlight = false;
  let inferChain = Promise.resolve();

  function post(msg) {
    port.postMessage(msg);
  }

  async function decodeFloat32(samples) {
    const audioSec = samples.length / SAMPLE_RATE;
    const t0 = performance.now();
    const stream = recognizer.createStream();
    stream.acceptWaveform({
      sampleRate: SAMPLE_RATE,
      samples,
    });
    const result = await recognizer.decodeAsync(stream);
    const inferMs = performance.now() - t0;
    const rtf = audioSec > 0 ? inferMs / 1000 / audioSec : 0;
    const rawText = result?.text || '';
    const text = cleanSenseVoiceText(rawText);
    return {
      text,
      audioSec: Number(audioSec.toFixed(2)),
      inferMs: Number(inferMs.toFixed(1)),
      rtf: Number(rtf.toFixed(4)),
    };
  }

  function resetUtteranceState(seedTailSamples = null) {
    inSpeech = false;
    utteranceId += 1;
    utteranceChunks = [];
    utteranceSamplesLen = 0;
    speechSamplesLen = 0;
    activeEnergySamples = 0;
    trailingSilenceSamples = 0;
    peakRms = 0;
    vadConfirmedSpeech = false;
    lastPartialText = '';
    preRollRing.clear();
    if (seedTailSamples && seedTailSamples.length > 0) {
      preRollRing.push(seedTailSamples);
    }
  }

  function resetFullSession(sessionId, nextVadConfig = undefined) {
    if (sessionId) currentSessionId = sessionId;
    resetUtteranceState();
    continuousSilenceSamples = 0;
    lastVadEmitAt = 0;
    lastEmittedSpeaking = false;
    pendingFinalTexts = [];
    pendingFinalAudioSec = 0;
    pendingFinalInferMs = 0;

    let vadRecreated = false;
    if (nextVadConfig && typeof nextVadConfig === 'object') {
      const nextParams = deriveVadRuntimeParams(nextVadConfig);
      const changed =
        nextParams.activeVadThreshold !== activeVadThreshold ||
        nextParams.activeVadPauseMs !== activeVadPauseMs;
      if (changed) {
        vadParams = nextParams;
        activeVadThreshold = nextParams.activeVadThreshold;
        activeVadPauseMs = nextParams.activeVadPauseMs;
        activeEnergyOnsetRms = nextParams.activeEnergyOnsetRms;
        activeEnergyActiveRms = nextParams.activeEnergyActiveRms;
        activeFallbackSilenceSamples = nextParams.activeFallbackSilenceSamples;
        vad = engine.createVad({
          threshold: activeVadThreshold,
          minSilenceDurationMs: activeVadPauseMs,
        });
        vadRecreated = true;
        return vadRecreated;
      }
    }

    try {
      vad.clear();
      vad.reset();
    } catch (_) {
      vad = engine.createVad({
        threshold: activeVadThreshold,
        minSilenceDurationMs: activeVadPauseMs,
      });
      vadRecreated = true;
    }
    return vadRecreated;
  }

  function drainVadSegments() {
    const segs = [];
    while (!vad.isEmpty()) {
      // CRITICAL for Electron 36 V8 Memory Cage: enableExternalBuffer MUST be false
      const seg = vad.front(false);
      vad.pop();
      if (seg?.samples?.length > 0) {
        segs.push(seg.samples);
      }
    }
    return segs;
  }

  function emitVadStatus(sessionId, rms, db, vadSpeaking, force = false) {
    const now = performance.now();
    const speakingChanged = inSpeech !== lastEmittedSpeaking;
    if (!force && !speakingChanged && lastVadEmitAt > 0 && now - lastVadEmitAt < VAD_EVENT_THROTTLE_MS) {
      return;
    }
    lastVadEmitAt = now;
    lastEmittedSpeaking = inSpeech;
    post({
      type: 'vad',
      sessionId,
      rms: Number(rms.toFixed(5)),
      db: Number(db.toFixed(1)),
      speaking: inSpeech,
      vadSpeaking: Boolean(vadSpeaking),
      silenceMs: Math.round((continuousSilenceSamples / SAMPLE_RATE) * 1000),
    });
  }

  function schedulePartialDecode(sessionId, targetUtteranceId, snapshotSamples) {
    if (inferInFlight || snapshotSamples.length === 0) return;
    inferInFlight = true;
    lastPartialAt = performance.now();

    inferChain = inferChain
      .then(async () => {
        if (!inSpeech || utteranceId !== targetUtteranceId || sessionId !== currentSessionId) {
          return;
        }
        const decoded = await decodeFloat32(snapshotSamples);
        lastPartialAt = performance.now();
        if (!inSpeech || utteranceId !== targetUtteranceId || sessionId !== currentSessionId) {
          return;
        }
        if (decoded.text || lastPartialText) {
          lastPartialText = decoded.text;
          post({
            type: 'partial',
            sessionId,
            utteranceId: targetUtteranceId,
            text: decoded.text,
            audioSec: decoded.audioSec,
            inferMs: decoded.inferMs,
            rtf: decoded.rtf,
          });
        }
      })
      .catch((err) => {
        post({
          type: 'error',
          sessionId,
          fatal: false,
          message: `Partial inference error: ${err?.message || String(err)}`,
        });
      })
      .finally(() => {
        inferInFlight = false;
      });
  }

  function scheduleFinalDecode(sessionId, finishedUtteranceId, finalSamples, reason, hadPartial) {
    let lastDecoded = null;
    inferChain = inferChain
      .then(async () => {
        if (sessionId !== currentSessionId) return null;
        inferInFlight = true;
        try {
          const decoded = await decodeFloat32(finalSamples);
          if (sessionId !== currentSessionId) return null;
          lastDecoded = decoded;
          if (decoded.text) {
            pendingFinalTexts.push(decoded.text);
            pendingFinalAudioSec += decoded.audioSec;
            pendingFinalInferMs += decoded.inferMs;
            post({
              type: 'final',
              sessionId,
              utteranceId: finishedUtteranceId,
              reason,
              text: decoded.text,
              audioSec: decoded.audioSec,
              inferMs: decoded.inferMs,
              rtf: decoded.rtf,
            });
          } else if (hadPartial) {
            post({
              type: 'partial',
              sessionId,
              utteranceId: finishedUtteranceId,
              text: '',
              audioSec: 0,
              inferMs: 0,
              rtf: 0,
            });
          }
          return decoded;
        } finally {
          inferInFlight = false;
        }
      })
      .catch((err) => {
        post({
          type: 'error',
          sessionId,
          fatal: false,
          message: `Final inference error: ${err?.message || String(err)}`,
        });
        return null;
      });
    return inferChain.then(() => lastDecoded);
  }

  function finalizeCurrentUtterance(sessionId, reason, vadSegments = []) {
    const finishedUtteranceId = utteranceId;
    const hadPartial = Boolean(lastPartialText);
    const scale = activeVadThreshold / DEFAULT_VAD_THRESHOLD;
    const scaledPeakRms = Number((0.014 * scale).toFixed(5));
    const hasValidVoice =
      vadConfirmedSpeech ||
      vadSegments.length > 0 ||
      (activeEnergySamples >= Math.round(SAMPLE_RATE * 0.12) && peakRms >= scaledPeakRms) ||
      (reason === 'flush' && activeEnergySamples >= Math.round(SAMPLE_RATE * 0.06) && peakRms >= activeEnergyActiveRms);

    let fullSamples = concatFloat32(utteranceChunks, utteranceSamplesLen);
    if (fullSamples.length === 0 && vadSegments.length > 0) {
      fullSamples = concatFloat32(vadSegments);
    }

    let nextPreRoll = null;
    let trimExcess = 0;
    if (
      reason !== 'flush' &&
      trailingSilenceSamples > TAIL_KEEP_SILENCE_SAMPLES &&
      fullSamples.length > trailingSilenceSamples
    ) {
      trimExcess = trailingSilenceSamples - TAIL_KEEP_SILENCE_SAMPLES;
      const tailStart = Math.max(0, fullSamples.length - PRE_ROLL_SAMPLES);
      nextPreRoll = fullSamples.slice(tailStart);
    }

    const trimmedSamples =
      trimExcess > 0 && fullSamples.length > trimExcess
        ? fullSamples.subarray(0, fullSamples.length - trimExcess)
        : fullSamples;

    const finalSamples = new Float32Array(trimmedSamples);
    resetUtteranceState(nextPreRoll);
    emitVadStatus(sessionId, 0, -96, false, true);

    if (!hasValidVoice || finalSamples.length < Math.round(SAMPLE_RATE * 0.06)) {
      if (hadPartial) {
        post({
          type: 'partial',
          sessionId,
          utteranceId: finishedUtteranceId,
          text: '',
          audioSec: 0,
          inferMs: 0,
          rtf: 0,
        });
      }
      return Promise.resolve(null);
    }

    return scheduleFinalDecode(sessionId, finishedUtteranceId, finalSamples, reason, hadPartial);
  }

  function processAudioFrame(sessionId, frame) {
    if (frame.length === 0) return;

    const { rms, db } = computeFrameStats(frame);
    vad.acceptWaveform(frame);
    const vadSpeaking = vad.isDetected();
    const vadHasFinishedSeg = !vad.isEmpty();

    if (vadSpeaking || rms >= activeEnergyActiveRms) {
      continuousSilenceSamples = 0;
    } else {
      continuousSilenceSamples += frame.length;
    }

    if (!inSpeech) {
      if (vadSpeaking || vadHasFinishedSeg || rms >= activeEnergyOnsetRms) {
        const preRoll = preRollRing.drain();
        const copy = new Float32Array(frame);
        inSpeech = true;
        utteranceId += 1;
        utteranceChunks = preRoll.length > 0 ? [preRoll, copy] : [copy];
        utteranceSamplesLen = preRoll.length + copy.length;
        speechSamplesLen = copy.length;
        activeEnergySamples = rms >= activeEnergyActiveRms ? copy.length : 0;
        trailingSilenceSamples = vadSpeaking || rms >= activeEnergyActiveRms ? 0 : copy.length;
        peakRms = rms;
        vadConfirmedSpeech = vadSpeaking || vadHasFinishedSeg;
        lastPartialText = '';
      } else {
        preRollRing.push(frame);
      }
    } else {
      const copy = new Float32Array(frame);
      utteranceChunks.push(copy);
      utteranceSamplesLen += copy.length;
      speechSamplesLen += copy.length;
      if (rms > peakRms) peakRms = rms;

      if (vadSpeaking || vadHasFinishedSeg) {
        vadConfirmedSpeech = true;
      }

      if (vadSpeaking || rms >= activeEnergyActiveRms) {
        trailingSilenceSamples = 0;
        if (rms >= activeEnergyActiveRms) {
          activeEnergySamples += copy.length;
        }
      } else {
        trailingSilenceSamples += copy.length;
      }
    }

    emitVadStatus(sessionId, rms, db, vadSpeaking, false);

    if (!inSpeech) return;

    // 1. Silero VAD segment completion (configured minSilenceDuration or 18s maxSpeechDuration)
    if (!vad.isEmpty()) {
      const segs = drainVadSegments();
      finalizeCurrentUtterance(sessionId, 'vad_pause', segs);
      return;
    }

    // 2. Hard cap single utterance at 18s
    if (speechSamplesLen >= MAX_UTTERANCE_SAMPLES) {
      vad.flush();
      const segs = drainVadSegments();
      vad.reset();
      finalizeCurrentUtterance(sessionId, 'max_duration', segs);
      return;
    }

    // 3. Fallback pause detector when energy triggered onset or VAD already went quiet for >= activeVadPauseMs
    if (!vadSpeaking && trailingSilenceSamples >= activeFallbackSilenceSamples) {
      vad.flush();
      const segs = drainVadSegments();
      finalizeCurrentUtterance(sessionId, 'silence_timeout', segs);
      return;
    }

    // 4. Streaming partial preview every >= 280ms while speaking (single-slot, no queue buildup)
    const now = performance.now();
    const enoughAudioForPartial =
      speechSamplesLen >= Math.round(SAMPLE_RATE * 0.25) &&
      (vadConfirmedSpeech || (activeEnergySamples >= Math.round(SAMPLE_RATE * 0.15) && peakRms >= activeEnergyOnsetRms));

    if (enoughAudioForPartial && !inferInFlight && now - lastPartialAt >= PARTIAL_INTERVAL_MS) {
      const snapshot = concatFloat32(utteranceChunks, utteranceSamplesLen);
      schedulePartialDecode(sessionId, utteranceId, snapshot);
    }
  }

  port.on('message', (msg) => {
    if (!msg || typeof msg !== 'object') return;
    const sessionId = msg.sessionId || currentSessionId;

    if (msg.type === 'reset') {
      const vadRecreated = resetFullSession(sessionId, msg.vadConfig);
      post({
        type: 'reset_ack',
        sessionId,
        reqId: msg.reqId,
        vadRecreated,
        vadConfig: {
          threshold: activeVadThreshold,
          minSilenceDurationMs: activeVadPauseMs,
          energyOnsetRms: activeEnergyOnsetRms,
          energyActiveRms: activeEnergyActiveRms,
          fallbackSilenceSamples: activeFallbackSilenceSamples,
        },
      });
      return;
    }

    if (msg.type === 'audio') {
      if (sessionId !== currentSessionId) {
        resetFullSession(sessionId);
      }
      const samples = toFloat32Samples(msg.samples);
      const step = 1600; // 100ms slices @ 16kHz
      for (let offset = 0; offset < samples.length; offset += step) {
        processAudioFrame(sessionId, samples.subarray(offset, Math.min(samples.length, offset + step)));
      }
      return;
    }

    if (msg.type === 'flush') {
      if (sessionId !== currentSessionId) {
        post({
          type: 'flushed',
          sessionId,
          reqId: msg.reqId,
          finalText: '',
          flushedText: '',
          inferMs: 0,
          audioSec: 0,
        });
        return;
      }

      let segs = [];
      try {
        vad.flush();
        segs = drainVadSegments();
        vad.reset();
      } catch (_) {
        vad = engine.createVad({
          threshold: activeVadThreshold,
          minSilenceDurationMs: activeVadPauseMs,
        });
      }

      let tailPromise = inferChain.then(() => null);
      if (inSpeech && utteranceSamplesLen > 0) {
        tailPromise = finalizeCurrentUtterance(sessionId, 'flush', segs);
      } else if (segs.length > 0) {
        inSpeech = true;
        vadConfirmedSpeech = true;
        tailPromise = finalizeCurrentUtterance(sessionId, 'flush', segs);
      } else if (preRollRing.filled >= Math.round(SAMPLE_RATE * 0.08)) {
        const preRollSamples = preRollRing.drain();
        const stats = computeFrameStats(preRollSamples);
        const scaledPreRollPeak = Number((0.02 * (activeVadThreshold / DEFAULT_VAD_THRESHOLD)).toFixed(5));
        if (stats.rms >= activeEnergyActiveRms && stats.peak >= scaledPreRollPeak) {
          utteranceId += 1;
          tailPromise = scheduleFinalDecode(sessionId, utteranceId, preRollSamples, 'flush', false);
        }
      } else {
        preRollRing.clear();
      }

      tailPromise.finally(() => {
        const combinedText = joinRecognizedTexts(pendingFinalTexts);
        const totalInferMs = Number(pendingFinalInferMs.toFixed(1));
        const totalAudioSec = Number(pendingFinalAudioSec.toFixed(2));
        const lastTailText = pendingFinalTexts.length > 0
          ? pendingFinalTexts[pendingFinalTexts.length - 1]
          : '';
        pendingFinalTexts = [];
        pendingFinalInferMs = 0;
        pendingFinalAudioSec = 0;

        post({
          type: 'flushed',
          sessionId,
          reqId: msg.reqId,
          finalText: combinedText,
          flushedText: lastTailText,
          inferMs: totalInferMs,
          audioSec: totalAudioSec,
        });
      });
      return;
    }

    if (msg.type === 'decode_offline') {
      const samples = toFloat32Samples(msg.samples);
      inferChain = inferChain
        .then(async () => {
          inferInFlight = true;
          try {
            const decoded = await decodeFloat32(samples);
            post({
              type: 'offline_result',
              reqId: msg.reqId,
              ...decoded,
            });
          } finally {
            inferInFlight = false;
          }
        })
        .catch((err) => {
          post({
            type: 'error',
            reqId: msg.reqId,
            fatal: false,
            message: `Offline decode error: ${err?.message || String(err)}`,
          });
        });
    }
  });

  post({
    type: 'ready',
    metrics: engine.metrics,
  });

  return {
    getActiveVadState: () => ({
      activeVadThreshold,
      activeVadPauseMs,
      activeEnergyOnsetRms,
      activeEnergyActiveRms,
      activeFallbackSilenceSamples,
    }),
  };
}

if (parentPort) {
  startWorkerLoop();
}

module.exports = {
  SAMPLE_RATE,
  PRE_ROLL_SAMPLES,
  PARTIAL_INTERVAL_MS,
  FALLBACK_SILENCE_SAMPLES,
  DEFAULT_VAD_THRESHOLD,
  DEFAULT_VAD_PAUSE_MS,
  ENERGY_ONSET_RMS,
  ENERGY_ACTIVE_RMS,
  resolveUnpackedPath,
  cleanSenseVoiceText,
  joinRecognizedTexts,
  toFloat32Samples,
  computeFrameStats,
  normalizeVadConfig,
  deriveVadRuntimeParams,
  createRecognizerAndVad,
  startWorkerLoop,
  PreRollRingBuffer,
};
