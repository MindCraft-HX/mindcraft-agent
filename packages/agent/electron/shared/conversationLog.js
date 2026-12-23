'use strict';

/**
 * MindCraft-owned JSONL conversation log.
 *
 * The caller chooses a file under Electron userData. Appends are serialized
 * per log instance; tail reads and size truncation use jsonlScan so memory is
 * bounded by the requested window rather than the conversation's total size.
 */

const fs = require('fs');
const path = require('path');
const {
  MAX_LINE_BYTES,
  lineRanges,
  parseRange,
  scanRangesBackward,
} = require('./jsonlScan');

const DEFAULT_TAIL_EVENTS = 200;
const DEFAULT_TAIL_BYTES = 4 * 1024 * 1024;

function positiveInteger(value, fallback) {
  return Number.isInteger(value) && value >= 0 ? value : fallback;
}

function createConversationLog({ filePath, maxEventBytes = 1024 * 1024 } = {}) {
  if (!filePath) throw new Error('Conversation log filePath is required');
  let queue = Promise.resolve();
  let dirEnsured = false;

  async function ensureDirectory() {
    if (dirEnsured) return;
    await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
    dirEnsured = true;
  }

  function enqueue(operation) {
    const result = queue.then(operation, operation);
    queue = result.catch(() => {});
    return result;
  }

  function append(events) {
    return enqueue(async () => {
      const list = Array.isArray(events) ? events : [events];
      if (list.length === 0) return { written: 0, bytes: 0 };
      const payload = list.map((event) => {
        const json = JSON.stringify(event);
        if (json === undefined) throw new TypeError('Conversation events must be JSON serializable');
        if (Buffer.byteLength(json) > maxEventBytes) throw new RangeError('Conversation event exceeds maxEventBytes');
        return `${json}\n`;
      }).join('');
      await ensureDirectory();
      try {
        await fs.promises.appendFile(filePath, payload, 'utf8');
      } catch (error) {
        if (error?.code === 'ENOENT') {
          dirEnsured = false;
          await ensureDirectory();
          await fs.promises.appendFile(filePath, payload, 'utf8');
        } else {
          throw error;
        }
      }
      return { written: list.length, bytes: Buffer.byteLength(payload) };
    });
  }

  function readTail({ maxEvents = DEFAULT_TAIL_EVENTS, maxBytes = DEFAULT_TAIL_BYTES } = {}) {
    return enqueue(async () => {
      const eventLimit = positiveInteger(maxEvents, DEFAULT_TAIL_EVENTS);
      const byteLimit = Math.max(1, positiveInteger(maxBytes, DEFAULT_TAIL_BYTES));
      if (eventLimit === 0) return { events: [], truncated: false, bytesScanned: 0 };
      if (!fs.existsSync(filePath)) return { events: [], truncated: false, bytesScanned: 0 };

      const newestFirst = [];
      let eventLimitReached = false;
      const scan = await scanRangesBackward(filePath, (buffer, from, to) => {
        const ranges = [...lineRanges(buffer, from, to)];
        for (let i = ranges.length - 1; i >= 0; i -= 1) {
          const [start, end] = ranges[i];
          const event = parseRange(buffer, start, end);
          if (event === null) continue;
          newestFirst.push(event);
          if (newestFirst.length >= eventLimit) {
            eventLimitReached = true;
            return false;
          }
        }
        return true;
      }, { maxBytes: byteLimit });
      return {
        events: newestFirst.reverse(),
        truncated: eventLimitReached || !scan.reachedStart,
        bytesScanned: scan.bytesScanned,
      };
    });
  }

  function truncate({ maxEvents, maxBytes = DEFAULT_TAIL_BYTES } = {}) {
    return enqueue(async () => {
      const byteLimit = positiveInteger(maxBytes, DEFAULT_TAIL_BYTES);
      const hasEventLimit = maxEvents !== undefined;
      const eventLimit = hasEventLimit ? positiveInteger(maxEvents, DEFAULT_TAIL_EVENTS) : Infinity;
      let size;
      try { size = (await fs.promises.stat(filePath)).size; } catch (error) {
        if (error?.code === 'ENOENT') return { truncated: false, bytes: 0 };
        throw error;
      }
      if (size <= byteLimit && !hasEventLimit) return { truncated: false, bytes: size };

      const newestFirst = [];
      let retainedBytes = 0;
      const scan = await scanRangesBackward(filePath, (buffer, from, to) => {
        const ranges = [...lineRanges(buffer, from, to)];
        for (let i = ranges.length - 1; i >= 0; i -= 1) {
          const [start, end] = ranges[i];
          const lineBytes = end - start + 1;
          if (retainedBytes + lineBytes > byteLimit) return false;
          if (newestFirst.length >= eventLimit) return false;
          newestFirst.push(Buffer.from(buffer.subarray(start, end)));
          retainedBytes += lineBytes;
        }
        return true;
      }, {
        // One complete maximum-sized event beyond the requested tail is enough
        // to find the suffix boundary without reading the whole log.
        maxBytes: Math.min(size, byteLimit + Math.min(maxEventBytes, MAX_LINE_BYTES) + 1),
      });
      if (size <= byteLimit && scan.reachedStart && newestFirst.length <= eventLimit) {
        return { truncated: false, bytes: size };
      }
      const content = Buffer.concat(newestFirst.reverse().map(line => Buffer.concat([line, Buffer.from('\n')])));
      const temporary = `${filePath}.${process.pid}.${Date.now()}.tmp`;
      try {
        await ensureDirectory();
        await fs.promises.writeFile(temporary, content);
        await fs.promises.rename(temporary, filePath);
      } catch (error) {
        try { await fs.promises.unlink(temporary); } catch (_) { /* best-effort cleanup */ }
        throw error;
      }
      return { truncated: true, bytes: content.length };
    });
  }

  return { filePath, append, readTail, truncate };
}

module.exports = {
  createConversationLog,
  DEFAULT_TAIL_EVENTS,
  DEFAULT_TAIL_BYTES,
};
