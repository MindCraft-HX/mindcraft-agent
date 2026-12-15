'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  readJsonlHeadText,
  createJsonlHeadSummary,
} = require('../packages/agent/electron/shared/jsonlHeadSummary');
const { takeReadBytesForTest } = require('../packages/agent/electron/shared/jsonlScan');

function extract(head) {
  for (const line of head.split('\n')) {
    try {
      const row = JSON.parse(line);
      if (row.cwd) return { cwd: row.cwd, title: row.title || '' };
    } catch (_) { /* ignore malformed rows */ }
  }
  return { cwd: '', title: '' };
}

function makeFile() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'jsonl-head-summary-'));
  const filePath = path.join(directory, 'session.jsonl');
  fs.writeFileSync(filePath, `${JSON.stringify({ cwd: 'D:/repo', title: 'first' })}\n`);
  return filePath;
}

test('jsonl head reader returns complete head lines and ignores a truncated residual', () => {
  const filePath = makeFile();
  fs.appendFileSync(filePath, '{"cwd":"cut-off"');
  const head = readJsonlHeadText(filePath);
  assert.deepEqual(extract(head), { cwd: 'D:/repo', title: 'first' });
});

test('head summary caches through localDerivedCache and rereads after mtime+size changes', () => {
  const filePath = makeFile();
  fs.appendFileSync(filePath, `${JSON.stringify({ text: 'x'.repeat(300 * 1024) })}\n`);
  const summaries = createJsonlHeadSummary({ extractSummary: extract, emptySummary: () => ({ cwd: '', title: '' }) });
  let reads = 0;
  const readHeadSync = (target, options) => {
    reads += 1;
    return readJsonlHeadText(target, options);
  };
  takeReadBytesForTest();
  assert.equal(summaries.readHeadSummary(filePath, { readHeadSync }).title, 'first');
  const firstReadBytes = takeReadBytesForTest();
  assert.ok(firstReadBytes <= 64 * 1024, `head-only read was ${firstReadBytes}`);
  summaries.readHeadSummary(filePath, { readHeadSync });
  assert.equal(reads, 1);
  assert.equal(takeReadBytesForTest(), 0);
  fs.appendFileSync(filePath, '{}\n');
  summaries.readHeadSummary(filePath, { readHeadSync });
  assert.equal(reads, 2);
});

test('summary LRU evicts the oldest entry and missing files use the configured empty value', () => {
  const summaries = createJsonlHeadSummary({ extractSummary: extract, cacheLimit: 2, emptySummary: () => ({ cwd: '', title: '' }) });
  const files = [makeFile(), makeFile(), makeFile()];
  for (const filePath of files) summaries.readHeadSummary(filePath);
  assert.equal(summaries.summaryCache.size, 2);
  assert.equal(summaries.summaryCache.has(files[0]), false);
  assert.deepEqual(summaries.readHeadSummary(path.join(files[0], 'missing')), { cwd: '', title: '' });
});
