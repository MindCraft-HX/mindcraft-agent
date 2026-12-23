'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');
const { performance } = require('perf_hooks');
const { getMindCraftUserDataDir } = require('../userDataPath');

const MODEL_ID = 'sense-voice-v1';
const DEFAULT_COS_BASE_URL = 'https://download.mindcraft.com.cn/MindCraft-Agent/models/asr/sense-voice-v1';
const DEFAULT_EXPECTED_DOWNLOAD_BYTES = 157225135;
const PROGRESS_THROTTLE_MS = 120;

const REQUIRED_FILES = Object.freeze([
  'model.int8.onnx',
  'silero_vad.onnx',
  'tokens.txt',
]);

const FALLBACK_MODEL_SPECS = Object.freeze({
  'model.int8.onnx': Object.freeze({
    name: 'model.int8.onnx',
    kind: 'onnx',
    minBytes: 100 * 1024 * 1024,
    maxBytes: 350 * 1024 * 1024,
    estimatedBytes: 239233841,
    urls: Object.freeze([
      'https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/model.int8.onnx',
      'https://modelscope.cn/models/pengzhendong/sherpa-onnx-sense-voice-zh-en-ja-ko-yue/resolve/master/model.int8.onnx',
      'https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/model.int8.onnx',
    ]),
  }),
  'silero_vad.onnx': Object.freeze({
    name: 'silero_vad.onnx',
    kind: 'onnx',
    minBytes: 400 * 1024,
    maxBytes: 10 * 1024 * 1024,
    estimatedBytes: 1807522,
    urls: Object.freeze([
      'https://hf-mirror.com/csukuangfj/vad/resolve/main/silero_vad.onnx',
      'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx',
      'https://huggingface.co/csukuangfj/vad/resolve/main/silero_vad.onnx',
    ]),
  }),
  'tokens.txt': Object.freeze({
    name: 'tokens.txt',
    kind: 'tokens',
    minBytes: 50 * 1024,
    maxBytes: 5 * 1024 * 1024,
    estimatedBytes: 315894,
    urls: Object.freeze([
      'https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/tokens.txt',
      'https://modelscope.cn/models/pengzhendong/sherpa-onnx-sense-voice-zh-en-ja-ko-yue/resolve/master/tokens.txt',
      'https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/tokens.txt',
    ]),
  }),
});

/** @type {{ promise: Promise<any>, abortController: AbortController, modelDir: string, listeners: Set<Function>, lastProgress: object|null } | null} */
let _activeInstall = null;

function resolveUserDataDir(userDataDir) {
  if (typeof userDataDir === 'string' && userDataDir.trim()) {
    return userDataDir.trim();
  }
  return getMindCraftUserDataDir();
}

function getModelDir(userDataDir) {
  return path.join(resolveUserDataDir(userDataDir), 'asr-models', MODEL_ID);
}

function getInstalledMetaPath(modelDir) {
  return path.join(modelDir, 'installed.json');
}

function readInstalledMeta(modelDir) {
  const metaPath = getInstalledMetaPath(modelDir);
  try {
    if (!fs.existsSync(metaPath)) return null;
    const raw = fs.readFileSync(metaPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed;
    }
  } catch (_) {}
  return null;
}

function writeInstalledMeta(modelDir, meta) {
  fs.mkdirSync(modelDir, { recursive: true });
  const metaPath = getInstalledMetaPath(modelDir);
  const tmpPath = `${metaPath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(meta, null, 2), 'utf8');
  fs.renameSync(tmpPath, metaPath);
}

function cleanupPartFiles(modelDir) {
  try {
    if (!fs.existsSync(modelDir)) return;
    const entries = fs.readdirSync(modelDir);
    for (const name of entries) {
      if (name.endsWith('.part') || name.endsWith('.tmp')) {
        try {
          fs.rmSync(path.join(modelDir, name), { force: true });
        } catch (_) {}
      }
    }
  } catch (_) {}
}

/**
 * Validate raw fallback file (used when downloading raw files without manifest SHA256).
 */
function validateRawModelFile(filePath, spec) {
  if (!fs.existsSync(filePath)) {
    return { ok: false, reason: 'file does not exist' };
  }
  const stat = fs.statSync(filePath);
  if (stat.size <= 0) {
    return { ok: false, reason: 'file is empty', size: 0 };
  }
  const minBytes = typeof spec?.minBytes === 'number' ? spec.minBytes : 1;
  const maxBytes = typeof spec?.maxBytes === 'number' ? spec.maxBytes : Number.MAX_SAFE_INTEGER;
  if (stat.size < minBytes || stat.size > maxBytes) {
    return {
      ok: false,
      reason: `size ${stat.size} out of expected range [${minBytes}, ${maxBytes}]`,
      size: stat.size,
    };
  }

  const fd = fs.openSync(filePath, 'r');
  try {
    const head = Buffer.alloc(Math.min(512, stat.size));
    fs.readSync(fd, head, 0, head.length, 0);
    const asciiPrefix = head.subarray(0, 64).toString('utf8').trimStart();
    if (
      asciiPrefix.startsWith('<!DOCTYPE') ||
      asciiPrefix.startsWith('<html') ||
      asciiPrefix.startsWith('{"error"')
    ) {
      return { ok: false, reason: 'file appears to be an HTML/JSON error response', size: stat.size };
    }

    if (spec?.kind === 'onnx') {
      if (head.length < 2 || head[0] !== 0x08 || head[1] === 0x00 || head[1] > 0x30) {
        return {
          ok: false,
          reason: `invalid ONNX protobuf magic header: 0x${head.subarray(0, 4).toString('hex')}`,
          size: stat.size,
        };
      }
    } else if (spec?.kind === 'tokens' && minBytes >= 50 * 1024) {
      const content = fs.readFileSync(filePath, 'utf8');
      const lines = content.trim().split(/\r?\n/);
      if (lines.length < 5000) {
        return {
          ok: false,
          reason: `tokens.txt line count too small (${lines.length})`,
          size: stat.size,
        };
      }
    }
  } finally {
    fs.closeSync(fd);
  }

  return { ok: true, size: stat.size };
}

function isSubfileAlreadyVerified(modelDir, filename, expectedRawBytes, installedMeta) {
  const filePath = path.join(modelDir, filename);
  if (!fs.existsSync(filePath)) return { verified: false, size: 0 };
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch (_) {
    return { verified: false, size: 0 };
  }
  if (!stat.isFile() || stat.size <= 0) return { verified: false, size: 0 };

  const recorded = installedMeta?.files?.[filename];
  if (recorded && typeof recorded.rawBytes === 'number' && recorded.rawBytes > 0) {
    if (stat.size !== recorded.rawBytes) return { verified: false, size: stat.size };
    if (typeof expectedRawBytes === 'number' && expectedRawBytes > 0 && stat.size !== expectedRawBytes) {
      return { verified: false, size: stat.size };
    }
    return { verified: true, size: stat.size };
  }

  return { verified: false, size: stat.size };
}

function getModelStatus(userDataDir) {
  const modelDir = getModelDir(userDataDir);
  const installedMeta = readInstalledMeta(modelDir);
  const files = {};
  let totalBytes = 0;
  let allReady = true;

  for (const name of REQUIRED_FILES) {
    const fp = path.join(modelDir, name);
    let exists = false;
    let size = 0;
    try {
      if (fs.existsSync(fp)) {
        const st = fs.statSync(fp);
        if (st.isFile() && st.size > 0) {
          exists = true;
          size = st.size;
        }
      }
    } catch (_) {}

    let fileValid = false;
    if (exists) {
      const recordedBytes = installedMeta?.files?.[name]?.rawBytes;
      if (typeof recordedBytes === 'number' && recordedBytes > 0) {
        fileValid = size === recordedBytes;
      } else {
        const fallbackSpec = FALLBACK_MODEL_SPECS[name];
        fileValid = fallbackSpec ? validateRawModelFile(fp, fallbackSpec).ok : size > 0;
      }
    }

    if (exists) totalBytes += size;
    if (!fileValid) allReady = false;
    files[name] = { name, exists, valid: fileValid, size };
  }

  const installing = Boolean(_activeInstall && _activeInstall.modelDir === modelDir);
  const installed = allReady && REQUIRED_FILES.length > 0;

  return {
    modelId: MODEL_ID,
    modelDir,
    installed,
    installing,
    state: installing ? 'downloading' : (installed ? 'ready' : 'not_installed'),
    totalBytes: installed ? totalBytes : 0,
    diskBytes: totalBytes,
    expectedDownloadBytes: installedMeta?.totalCompressedBytes || DEFAULT_EXPECTED_DOWNLOAD_BYTES,
    version: installed ? (installedMeta?.version || '1.0.0') : null,
    installedAt: installed ? (installedMeta?.installedAt || null) : null,
    files,
    progress: installing ? _activeInstall.lastProgress : null,
  };
}

function toNodeReadable(body) {
  if (!body) {
    throw new Error('Empty HTTP response body');
  }
  if (typeof body.pipe === 'function') {
    return body;
  }
  if (typeof Readable.fromWeb === 'function' && typeof body.getReader === 'function') {
    return Readable.fromWeb(body);
  }
  return Readable.from(body);
}

function createAbortError(message = 'Model installation cancelled') {
  const err = new Error(message);
  err.name = 'AbortError';
  err.code = 'ABORT_ERR';
  return err;
}

function isAbortError(err, signal) {
  if (signal?.aborted) return true;
  if (!err) return false;
  return (
    err.name === 'AbortError' ||
    err.code === 'ABORT_ERR' ||
    /aborted|cancelled|canceled/i.test(String(err.message || ''))
  );
}

class IntegrityError extends Error {
  constructor(message) {
    super(message);
    this.name = 'IntegrityError';
    this.code = 'EINTEGRITY';
  }
}

async function fetchManifest(baseUrl, fetchFn, signal) {
  const url = `${baseUrl.replace(/\/+$/, '')}/manifest.json`;
  const res = await fetchFn(url, {
    method: 'GET',
    signal,
    headers: { 'Cache-Control': 'no-cache' },
  });
  if (!res || !res.ok) {
    const status = res ? `${res.status} ${res.statusText || ''}`.trim() : 'no response';
    throw new Error(`Manifest HTTP ${status}`);
  }
  const manifest = await res.json();
  if (!manifest || !Array.isArray(manifest.files) || manifest.files.length === 0) {
    throw new Error('Invalid manifest.json format: missing files array');
  }
  return manifest;
}

async function streamGzipAndVerify({
  url,
  destPath,
  fileSpec,
  fetchFn,
  signal,
  onChunkBytes,
}) {
  const partPath = `${destPath}.part`;
  try {
    fs.rmSync(partPath, { force: true });
  } catch (_) {}

  const res = await fetchFn(url, { method: 'GET', signal });
  if (!res || !res.ok) {
    const status = res ? `${res.status} ${res.statusText || ''}`.trim() : 'no response';
    throw new Error(`Download failed (${fileSpec.archiveName || fileSpec.name}): HTTP ${status}`);
  }

  const sourceStream = toNodeReadable(res.body);
  const compressedHash = crypto.createHash('sha256');
  const rawHash = crypto.createHash('sha256');
  let compressedBytes = 0;
  let rawBytes = 0;

  const compressedTap = new Transform({
    transform(chunk, _enc, cb) {
      if (signal?.aborted) {
        cb(createAbortError());
        return;
      }
      compressedHash.update(chunk);
      compressedBytes += chunk.length;
      if (onChunkBytes) onChunkBytes(chunk.length);
      cb(null, chunk);
    },
  });

  const isGzip = String(fileSpec.encoding || 'gzip').toLowerCase() === 'gzip';
  const decodeStream = isGzip
    ? zlib.createGunzip()
    : new Transform({
        transform(chunk, _enc, cb) {
          cb(null, chunk);
        },
      });

  const rawTap = new Transform({
    transform(chunk, _enc, cb) {
      rawHash.update(chunk);
      rawBytes += chunk.length;
      cb(null, chunk);
    },
  });

  const fileOut = fs.createWriteStream(partPath, { flags: 'w' });

  try {
    await pipeline(sourceStream, compressedTap, decodeStream, rawTap, fileOut, { signal });
  } catch (err) {
    try { fs.rmSync(partPath, { force: true }); } catch (_) {}
    if (isAbortError(err, signal)) {
      throw createAbortError();
    }
    throw err;
  }

  try {
    const actualCompressedSha256 = compressedHash.digest('hex').toLowerCase();
    const actualRawSha256 = rawHash.digest('hex').toLowerCase();

    if (typeof fileSpec.compressedBytes === 'number' && fileSpec.compressedBytes > 0) {
      if (compressedBytes !== fileSpec.compressedBytes) {
        throw new IntegrityError(
          `Compressed size mismatch for ${fileSpec.archiveName || fileSpec.name}: expected ${fileSpec.compressedBytes}, got ${compressedBytes}`
        );
      }
    }

    if (fileSpec.compressedSha256) {
      const expectedCompSha = String(fileSpec.compressedSha256).toLowerCase();
      if (actualCompressedSha256 !== expectedCompSha) {
        throw new IntegrityError(
          `SHA256 mismatch for ${fileSpec.archiveName || fileSpec.name}: expected ${expectedCompSha}, got ${actualCompressedSha256}`
        );
      }
    }

    if (typeof fileSpec.rawBytes === 'number' && fileSpec.rawBytes > 0) {
      if (rawBytes !== fileSpec.rawBytes) {
        throw new IntegrityError(
          `Raw size mismatch for ${fileSpec.name}: expected ${fileSpec.rawBytes}, got ${rawBytes}`
        );
      }
    }

    if (fileSpec.rawSha256) {
      const expectedRawSha = String(fileSpec.rawSha256).toLowerCase();
      if (actualRawSha256 !== expectedRawSha) {
        throw new IntegrityError(
          `SHA256 mismatch for ${fileSpec.name}: expected ${expectedRawSha}, got ${actualRawSha256}`
        );
      }
    }

    if (rawBytes <= 0) {
      throw new IntegrityError(`Decompressed file ${fileSpec.name} is empty`);
    }

    fs.renameSync(partPath, destPath);
    return {
      rawBytes,
      compressedBytes,
      rawSha256: actualRawSha256,
      compressedSha256: actualCompressedSha256,
    };
  } catch (err) {
    try { fs.rmSync(partPath, { force: true }); } catch (_) {}
    throw err;
  }
}

async function streamRawFallbackAndVerify({
  urls,
  destPath,
  fallbackSpec,
  fetchFn,
  signal,
  onAttemptReset,
  onChunkBytes,
}) {
  const partPath = `${destPath}.part`;
  let lastErr = null;

  for (const url of urls) {
    if (signal?.aborted) throw createAbortError();
    if (onAttemptReset) onAttemptReset();

    try { fs.rmSync(partPath, { force: true }); } catch (_) {}

    try {
      const res = await fetchFn(url, { method: 'GET', signal, redirect: 'follow' });
      if (!res || !res.ok) {
        const status = res ? `${res.status} ${res.statusText || ''}`.trim() : 'no response';
        throw new Error(`HTTP ${status}`);
      }

      const sourceStream = toNodeReadable(res.body);
      const rawHash = crypto.createHash('sha256');
      let rawBytes = 0;

      const tap = new Transform({
        transform(chunk, _enc, cb) {
          if (signal?.aborted) {
            cb(createAbortError());
            return;
          }
          rawHash.update(chunk);
          rawBytes += chunk.length;
          if (onChunkBytes) onChunkBytes(chunk.length);
          cb(null, chunk);
        },
      });

      const fileOut = fs.createWriteStream(partPath, { flags: 'w' });
      await pipeline(sourceStream, tap, fileOut, { signal });

      const validation = validateRawModelFile(partPath, fallbackSpec);
      if (!validation.ok) {
        throw new IntegrityError(`Fallback validation failed for ${fallbackSpec.name}: ${validation.reason}`);
      }

      const rawSha256 = rawHash.digest('hex').toLowerCase();
      fs.renameSync(partPath, destPath);
      return {
        rawBytes,
        compressedBytes: rawBytes,
        rawSha256,
        compressedSha256: null,
        source: url,
      };
    } catch (err) {
      try { fs.rmSync(partPath, { force: true }); } catch (_) {}
      if (isAbortError(err, signal)) {
        throw createAbortError();
      }
      lastErr = err;
    }
  }

  throw lastErr || new Error(`All fallback mirrors failed for ${fallbackSpec.name}`);
}

/**
 * Download & install SenseVoice + Silero VAD models on demand.
 * Single-instance deduplicated: concurrent callers share the active Promise.
 */
function installModel(userDataDir, options = {}) {
  const modelDir = getModelDir(userDataDir);
  const {
    onProgress,
    fetchImpl,
    baseUrl = DEFAULT_COS_BASE_URL,
    fallbackMirrors = null,
    allowFallback = baseUrl === DEFAULT_COS_BASE_URL || Boolean(fallbackMirrors),
  } = options;

  if (_activeInstall && _activeInstall.modelDir === modelDir) {
    if (typeof onProgress === 'function') {
      _activeInstall.listeners.add(onProgress);
      if (_activeInstall.lastProgress) {
        try { onProgress(_activeInstall.lastProgress); } catch (_) {}
      }
    }
    return _activeInstall.promise;
  }

  const fetchFn = fetchImpl || globalThis.fetch;
  if (typeof fetchFn !== 'function') {
    return Promise.reject(new Error('No fetch implementation available'));
  }

  const abortController = new AbortController();
  const { signal } = abortController;
  const listeners = new Set();
  if (typeof onProgress === 'function') {
    listeners.add(onProgress);
  }

  const installState = {
    promise: null,
    abortController,
    modelDir,
    listeners,
    lastProgress: null,
  };
  _activeInstall = installState;

  let lastEmitAt = 0;
  const startedAt = performance.now();
  let downloadedThisSession = 0;

  function emitProgress(payload, force = false) {
    const now = performance.now();
    if (!force && lastEmitAt > 0 && now - lastEmitAt < PROGRESS_THROTTLE_MS) {
      return;
    }
    lastEmitAt = now;
    const elapsedSec = Math.max(0.05, (now - startedAt) / 1000);
    const speedBps = payload.speedBps !== undefined
      ? payload.speedBps
      : Math.round(downloadedThisSession / elapsedSec);
    const totalBytes = Math.max(0, Number(payload.totalBytes) || 0);
    const transferredBytes = Math.max(0, Number(payload.transferredBytes) || 0);
    const percent = totalBytes > 0
      ? Math.min(100, Number(((transferredBytes / totalBytes) * 100).toFixed(1)))
      : 0;

    const snapshot = {
      state: 'downloading',
      percent,
      transferredBytes,
      totalBytes,
      speedBps,
      currentFile: payload.currentFile || '',
    };
    installState.lastProgress = snapshot;
    for (const cb of installState.listeners) {
      try { cb(snapshot); } catch (_) {}
    }
  }

  const run = async () => {
    fs.mkdirSync(modelDir, { recursive: true });
    cleanupPartFiles(modelDir);

    let installedMeta = readInstalledMeta(modelDir) || {
      id: MODEL_ID,
      version: '1.0.0',
      complete: false,
      files: {},
    };
    if (!installedMeta.files || typeof installedMeta.files !== 'object') {
      installedMeta.files = {};
    }

    let manifest = null;
    let manifestErr = null;
    try {
      manifest = await fetchManifest(baseUrl, fetchFn, signal);
    } catch (err) {
      if (isAbortError(err, signal)) throw createAbortError();
      manifestErr = err;
      if (!allowFallback) {
        throw err;
      }
    }

    const resolveFallbackSpec = (filename) => {
      const base = FALLBACK_MODEL_SPECS[filename] || {
        name: filename,
        kind: filename.endsWith('.onnx') ? 'onnx' : 'other',
        minBytes: 1,
        maxBytes: Number.MAX_SAFE_INTEGER,
        estimatedBytes: 0,
        urls: [],
      };
      const customEntry = fallbackMirrors && fallbackMirrors[filename];
      if (!customEntry) return base;
      if (Array.isArray(customEntry)) {
        return { ...base, urls: customEntry };
      }
      return { ...base, ...customEntry };
    };

    const planFiles = manifest
      ? manifest.files
      : REQUIRED_FILES.map((name) => {
          const fb = resolveFallbackSpec(name);
          return {
            name,
            archiveName: null,
            encoding: 'identity',
            rawBytes: fb.estimatedBytes || 0,
            compressedBytes: fb.estimatedBytes || 0,
            fallbackOnly: true,
          };
        });

    let totalDownloadBytes = 0;
    for (const item of planFiles) {
      totalDownloadBytes += Number(item.compressedBytes || item.rawBytes || 0);
    }
    if (totalDownloadBytes <= 0) {
      totalDownloadBytes = Number(manifest?.totalCompressedBytes) || DEFAULT_EXPECTED_DOWNLOAD_BYTES;
    }

    let completedTransferBytes = 0;

    for (const fileSpec of planFiles) {
      if (signal.aborted) throw createAbortError();
      const filename = fileSpec.name;
      const destPath = path.join(modelDir, filename);
      const expectedTransferForFile = Number(fileSpec.compressedBytes || fileSpec.rawBytes || 0);

      // Fast skip already-verified subfiles (breakpoint resume across subfiles)
      const checkExisting = isSubfileAlreadyVerified(
        modelDir,
        filename,
        fileSpec.fallbackOnly ? undefined : fileSpec.rawBytes,
        installedMeta
      );
      if (checkExisting.verified) {
        completedTransferBytes += expectedTransferForFile || checkExisting.size;
        emitProgress({
          transferredBytes: completedTransferBytes,
          totalBytes: Math.max(totalDownloadBytes, completedTransferBytes),
          currentFile: filename,
        }, true);
        continue;
      }

      emitProgress({
        transferredBytes: completedTransferBytes,
        totalBytes: totalDownloadBytes,
        currentFile: filename,
      }, true);

      let result = null;

      if (!fileSpec.fallbackOnly) {
        const archiveRel = fileSpec.archiveName || filename;
        const fileUrl = `${baseUrl.replace(/\/+$/, '')}/${archiveRel.replace(/^\/+/, '')}`;
        let fileTransferred = 0;

        try {
          result = await streamGzipAndVerify({
            url: fileUrl,
            destPath,
            fileSpec,
            fetchFn,
            signal,
            onChunkBytes(delta) {
              fileTransferred += delta;
              downloadedThisSession += delta;
              emitProgress({
                transferredBytes: completedTransferBytes + fileTransferred,
                totalBytes: Math.max(totalDownloadBytes, completedTransferBytes + fileTransferred),
                currentFile: filename,
              }, false);
            },
          });
        } catch (primaryErr) {
          // Roll back session counter for failed partial attempt
          downloadedThisSession = Math.max(0, downloadedThisSession - fileTransferred);
          if (isAbortError(primaryErr, signal)) {
            throw createAbortError();
          }
          // Integrity / SHA256 mismatch is an explicit verification failure; only network/HTTP failures fallback
          if (primaryErr instanceof IntegrityError || !allowFallback) {
            throw primaryErr;
          }
          const fbSpec = resolveFallbackSpec(filename);
          if (!fbSpec.urls || fbSpec.urls.length === 0) {
            throw primaryErr;
          }
          let fbTransferred = 0;
          try {
            result = await streamRawFallbackAndVerify({
              urls: fbSpec.urls,
              destPath,
              fallbackSpec: fbSpec,
              fetchFn,
              signal,
              onAttemptReset() {
                downloadedThisSession = Math.max(0, downloadedThisSession - fbTransferred);
                fbTransferred = 0;
              },
              onChunkBytes(delta) {
                fbTransferred += delta;
                downloadedThisSession += delta;
                emitProgress({
                  transferredBytes: completedTransferBytes + Math.min(expectedTransferForFile || fbTransferred, fbTransferred),
                  totalBytes: Math.max(totalDownloadBytes, completedTransferBytes + fbTransferred),
                  currentFile: filename,
                }, false);
              },
            });
          } catch (fbErr) {
            if (isAbortError(fbErr, signal)) throw createAbortError();
            throw new Error(`Primary download failed (${primaryErr.message}); fallback failed (${fbErr.message})`);
          }
        }
      } else {
        const fbSpec = resolveFallbackSpec(filename);
        if (!fbSpec.urls || fbSpec.urls.length === 0) {
          throw manifestErr || new Error(`No fallback URLs configured for ${filename}`);
        }
        let fbTransferred = 0;
        result = await streamRawFallbackAndVerify({
          urls: fbSpec.urls,
          destPath,
          fallbackSpec: fbSpec,
          fetchFn,
          signal,
          onAttemptReset() {
            downloadedThisSession = Math.max(0, downloadedThisSession - fbTransferred);
            fbTransferred = 0;
          },
          onChunkBytes(delta) {
            fbTransferred += delta;
            downloadedThisSession += delta;
            emitProgress({
              transferredBytes: completedTransferBytes + fbTransferred,
              totalBytes: Math.max(totalDownloadBytes, completedTransferBytes + fbTransferred),
              currentFile: filename,
            }, false);
          },
        });
      }

      completedTransferBytes += expectedTransferForFile || result.compressedBytes || result.rawBytes;

      // Persist subfile progress immediately so interrupted multi-file downloads resume cleanly
      installedMeta.files[filename] = {
        rawBytes: result.rawBytes,
        rawSha256: result.rawSha256,
        compressedBytes: result.compressedBytes,
        compressedSha256: result.compressedSha256,
        installedAt: new Date().toISOString(),
      };
      installedMeta.version = manifest?.version || installedMeta.version || '1.0.0';
      installedMeta.complete = false;
      writeInstalledMeta(modelDir, installedMeta);

      emitProgress({
        transferredBytes: completedTransferBytes,
        totalBytes: Math.max(totalDownloadBytes, completedTransferBytes),
        currentFile: filename,
      }, true);
    }

    let totalRawBytes = 0;
    for (const name of REQUIRED_FILES) {
      const fp = path.join(modelDir, name);
      if (!fs.existsSync(fp)) {
        throw new Error(`Missing required model file after install: ${name}`);
      }
      totalRawBytes += fs.statSync(fp).size;
    }

    installedMeta.id = manifest?.id || MODEL_ID;
    installedMeta.version = manifest?.version || '1.0.0';
    installedMeta.complete = true;
    installedMeta.totalRawBytes = totalRawBytes;
    installedMeta.totalCompressedBytes = totalDownloadBytes;
    installedMeta.installedAt = new Date().toISOString();
    writeInstalledMeta(modelDir, installedMeta);

    emitProgress({
      transferredBytes: totalDownloadBytes,
      totalBytes: totalDownloadBytes,
      currentFile: '',
    }, true);

    if (_activeInstall === installState) {
      _activeInstall = null;
    }
    return getModelStatus(userDataDir);
  };

  const promise = run()
    .catch((err) => {
      cleanupPartFiles(modelDir);
      throw err;
    })
    .finally(() => {
      if (_activeInstall === installState) {
        _activeInstall = null;
      }
    });

  installState.promise = promise;
  return promise;
}

function cancelModelInstall() {
  if (!_activeInstall) {
    return { cancelled: false };
  }
  const { abortController, modelDir } = _activeInstall;
  try {
    abortController.abort(createAbortError());
  } catch (_) {}
  cleanupPartFiles(modelDir);
  return { cancelled: true };
}

async function removeDirectoryWithRetry(dirPath, maxRetries = 4, delayMs = 60) {
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      if (fs.existsSync(dirPath)) {
        fs.rmSync(dirPath, { recursive: true, force: true });
      }
      return;
    } catch (err) {
      const retryable = err && (err.code === 'EBUSY' || err.code === 'EPERM' || err.code === 'ENOTEMPTY');
      if (!retryable || attempt === maxRetries) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, delayMs * (attempt + 1)));
    }
  }
}

async function removeModel(userDataDir, options = {}) {
  const modelDir = getModelDir(userDataDir);
  const { beforeRemove } = options;

  if (_activeInstall && _activeInstall.modelDir === modelDir) {
    const activePromise = _activeInstall.promise;
    cancelModelInstall();
    try {
      await activePromise;
    } catch (_) {}
  }

  if (typeof beforeRemove === 'function') {
    await beforeRemove();
  }

  let freedBytes = 0;
  try {
    if (fs.existsSync(modelDir)) {
      for (const entry of fs.readdirSync(modelDir)) {
        try {
          const st = fs.statSync(path.join(modelDir, entry));
          if (st.isFile()) freedBytes += st.size;
        } catch (_) {}
      }
    }
  } catch (_) {}

  await removeDirectoryWithRetry(modelDir);
  const status = getModelStatus(userDataDir);
  return {
    ok: true,
    freedBytes,
    ...status,
  };
}

module.exports = {
  MODEL_ID,
  DEFAULT_COS_BASE_URL,
  REQUIRED_FILES,
  FALLBACK_MODEL_SPECS,
  IntegrityError,
  getModelDir,
  getModelStatus,
  installModel,
  cancelModelInstall,
  removeModel,
  validateRawModelFile,
};
