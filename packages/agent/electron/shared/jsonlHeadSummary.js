'use strict';

/** Bounded JSONL head summaries with mtime+size invalidation and an LRU index. */

const fs = require('fs');
const { scanRangesForwardSync } = require('./jsonlScan');
const { createFileDerivedCache } = require('./localDerivedCache');

const DEFAULT_HEAD_MAX_BYTES = 64 * 1024;
const MAX_HEAD_READ_BYTES = 1024 * 1024;
const DEFAULT_SUMMARY_CACHE_LIMIT = 500;

function readJsonlHeadText(filePath, { maxBytes = DEFAULT_HEAD_MAX_BYTES } = {}) {
  try {
    const limit = Math.min(Math.max(0, maxBytes), MAX_HEAD_READ_BYTES);
    if (limit <= 0) return '';
    const lines = [];
    scanRangesForwardSync(filePath, 0, (buffer, start, end) => {
      lines.push(buffer.toString('utf8', start, end));
    }, { toOffset: limit, chunkBytes: limit });
    return lines.join('\n');
  } catch (_) {
    return '';
  }
}

function createJsonlHeadSummary({
  extractSummary,
  emptySummary = () => ({}),
  readHeadSync = readJsonlHeadText,
  maxBytes = DEFAULT_HEAD_MAX_BYTES,
  cacheLimit = DEFAULT_SUMMARY_CACHE_LIMIT,
} = {}) {
  if (typeof extractSummary !== 'function') throw new Error('JSONL extractSummary is required');
  const derivedCache = createFileDerivedCache({ signature: 'mtimeMs+size' });
  // Public for diagnostics and compatibility with consumers that inspect LRU
  // eviction. derivedCache remains the source of truth for file signatures.
  const summaryCache = new Map();

  function cacheMetadata(filePath, value, mtimeMs, size) {
    let stat = null;
    if (!Number.isFinite(mtimeMs) || !Number.isFinite(size)) {
      try { stat = fs.statSync(filePath); } catch (_) { /* cache.set handles disappearance */ }
    }
    return {
      mtimeMs: Number.isFinite(mtimeMs) ? mtimeMs : stat?.mtimeMs,
      size: Number.isFinite(size) ? size : stat?.size,
      ...value,
    };
  }

  function cachedSummaryFor(filePath) {
    const hit = derivedCache.get(filePath);
    if (!hit) {
      summaryCache.delete(filePath);
      return null;
    }
    const previous = summaryCache.get(filePath);
    summaryCache.delete(filePath);
    summaryCache.set(filePath, { ...previous, ...hit });
    return hit;
  }

  function rememberSummary(filePath, mtimeMs, size, value) {
    derivedCache.set(filePath, value);
    summaryCache.delete(filePath);
    summaryCache.set(filePath, cacheMetadata(filePath, value, mtimeMs, size));
    while (summaryCache.size > cacheLimit) {
      const oldestKey = summaryCache.keys().next().value;
      summaryCache.delete(oldestKey);
      derivedCache.delete(oldestKey);
    }
  }

  function readHeadSummary(filePath, options = {}) {
    try {
      const stat = fs.statSync(filePath);
      const cached = cachedSummaryFor(filePath);
      if (cached) return cached;
      const readHead = typeof options.readHeadSync === 'function' ? options.readHeadSync : readHeadSync;
      const head = readHead(filePath, { maxBytes: options.maxBytes ?? maxBytes });
      const extracted = extractSummary(typeof head === 'string' ? head : '');
      rememberSummary(filePath, stat.mtimeMs, stat.size, extracted);
      return extracted;
    } catch (_) {
      return emptySummary();
    }
  }

  function clearCache() {
    derivedCache.clear();
    summaryCache.clear();
  }

  return { readHeadSummary, cachedSummaryFor, rememberSummary, clearCache, summaryCache };
}

module.exports = {
  readJsonlHeadText,
  createJsonlHeadSummary,
  DEFAULT_HEAD_MAX_BYTES,
  MAX_HEAD_READ_BYTES,
  DEFAULT_SUMMARY_CACHE_LIMIT,
};
