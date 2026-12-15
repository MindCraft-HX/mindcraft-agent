/**
 * 有界内存的 JSONL 行扫描原语。
 *
 * 背景（2026-12）：会话转录长到几百 MB 后，主进程用 readFileSync + split('\n') 整份读入
 * 并把行数组常驻缓存，V8 堆被撑到 4 GB 上限后进程瞬间退出（所有会话同时断开）。
 * 官方转录是只追加的 JSONL，指标只需要“尾部 + 新增字节”，本模块提供按字节范围分块
 * 读取、逐行回调的原语，任何时刻内存占用只与一个块（默认 4 MB）成正比。
 *
 * 约定：
 *   - 行 = 两个换行符之间的非空字节范围 [s, e)，不含换行符；回调用 Buffer 下标，由调用方决定是否解码；
 *   - 文件末尾没有换行符的残行视为“尚未写完”：向前扫描不处理它，向后扫描照常交给回调
 *     （JSON.parse 失败自然忽略）；
 *   - 行首/行尾落在多字节字符中间时，被切断的那一行不解码成合法 JSON，自然忽略；
 *   - 同步版（*Sync）一次跑完；异步版每处理一块让出一次事件循环（只有一块时不让出）。
 *
 * @module jsonlScan
 */

'use strict'

const fs = require('fs')

const DEFAULT_CHUNK_BYTES = 4 * 1024 * 1024
const FIRST_CHUNK_BYTES = 256 * 1024
const MAX_LINE_BYTES = 64 * 1024 * 1024
const NEWLINE = 0x0a
const EMPTY_BUFFER = Buffer.alloc(0)

function yieldToEventLoop() {
  return new Promise(resolve => setImmediate(resolve))
}

// 读盘量计数：每次 read 加一次，供测试断言“没有整份读入”
let readBytesTotal = 0

function readExact(fd, position, length) {
  const buf = Buffer.allocUnsafe(length)
  let read = 0
  while (read < length) {
    const n = fs.readSync(fd, buf, read, length - read, position + read)
    if (n <= 0) break
    read += n
    readBytesTotal += n
  }
  return read === length ? buf : buf.subarray(0, read)
}

/** 取回并清零本模块累计读盘字节数（测试用）。 */
function takeReadBytesForTest() {
  const value = readBytesTotal
  readBytesTotal = 0
  return value
}

/** 枚举 buf 的 [from, to) 内所有非空行范围，旧 → 新。 */
function* lineRanges(buf, from, to) {
  let s = from
  for (;;) {
    const idx = buf.indexOf(NEWLINE, s)
    const atEnd = idx < 0 || idx >= to
    const end = atEnd ? to : idx
    if (end > s) yield [s, end]
    if (atEnd) break
    s = idx + 1
  }
}

/** 在字节范围 [s, e) 内找 needle（ASCII）。用子视图把搜索限制在行内，避免一路扫到块尾。 */
function rangeIndexOf(buf, s, e, needle) {
  const i = buf.subarray(s, e).indexOf(needle)
  return i < 0 ? -1 : s + i
}

function rangeHas(buf, s, e, needle) {
  return rangeIndexOf(buf, s, e, needle) >= 0
}

function rangeHasAny(buf, s, e, needles) {
  for (const needle of needles) {
    if (rangeHas(buf, s, e, needle)) return true
  }
  return false
}

/** 行内是否出现数字时间戳（"timestamp": 后面直接跟数字）。 */
function rangeHasNumericTimestamp(buf, s, e) {
  let from = s
  for (;;) {
    const i = rangeIndexOf(buf, from, e, '"timestamp":')
    if (i < 0) return false
    const c = buf[i + 12]
    if (c >= 0x30 && c <= 0x39) return true
    from = i + 12
  }
}

function rangeStartsWith(buf, s, e, text) {
  return buf.toString('utf8', s, Math.min(e, s + text.length)) === text
}

/** 行内是否只有空白字节（空格、制表、回车等；多字节字符的每个字节都大于 0x20）。 */
function rangeIsBlank(buf, s, e) {
  for (let i = s; i < e; i += 1) {
    if (buf[i] > 0x20) return false
  }
  return true
}

/** 解码并解析一行；不是合法 JSON 时返回 null。 */
function parseRange(buf, s, e) {
  try {
    return JSON.parse(buf.toString('utf8', s, e))
  } catch (_) {
    return null
  }
}

/**
 * 向前扫描器：从 fromOffset 读到 toOffset（默认文件开始扫描时的大小）。
 * 每调用一次 next() 最多处理一块并回调 onRange(buf, s, e, 行首绝对偏移)；返回 true 表示还有更多。
 * result().offset 是最后一个完整行之后的位置（残行留到下次）。
 */
function createForwardScanner(filePath, fromOffset, onRange, { toOffset = null, chunkBytes = DEFAULT_CHUNK_BYTES } = {}) {
  let fd = null
  let size = 0
  let end = 0
  let pos = 0
  let carry = EMPTY_BUFFER
  let carryStart = 0
  let bytesScanned = 0
  let dropping = false
  let opened = false
  let closed = false

  function open() {
    fd = fs.openSync(filePath, 'r')
    size = fs.fstatSync(fd).size
    end = toOffset === null || toOffset < 0 ? size : Math.min(size, toOffset)
    pos = Math.max(0, Math.min(fromOffset, end))
    carryStart = pos
    opened = true
  }

  function close() {
    if (fd !== null) {
      try { fs.closeSync(fd) } catch (_) { /* 文件已不可用 */ }
      fd = null
    }
    closed = true
  }

  return {
    next() {
      if (closed) return false
      if (!opened) open()
      if (pos >= end) {
        close()
        return false
      }
      const buf = readExact(fd, pos, Math.min(chunkBytes, end - pos))
      if (buf.length <= 0) {
        close()
        return false
      }
      pos += buf.length
      bytesScanned += buf.length
      const data = carry.length ? Buffer.concat([carry, buf]) : buf
      let start = 0
      for (;;) {
        const idx = data.indexOf(NEWLINE, start)
        if (idx < 0) break
        // 空行不回调（与 lineRanges 一致）
        if (!dropping && idx > start) onRange(data, start, idx, carryStart + start)
        dropping = false
        start = idx + 1
      }
      if (start < data.length) {
        carry = Buffer.from(data.subarray(start))
        if (carry.length > MAX_LINE_BYTES) {
          // 单行超过上限：放弃这一行，从当前位置重新按行切分（残片不是合法 JSON，会被忽略）
          carry = EMPTY_BUFFER
          dropping = true
          carryStart = pos
        }
      } else {
        carry = EMPTY_BUFFER
      }
      if (!dropping) carryStart += start
      if (pos >= end) {
        close()
        return false
      }
      return true
    },
    close,
    result() {
      return { offset: carryStart, size, bytesScanned }
    },
  }
}

/**
 * 向后扫描器：从文件末尾（或 endOffset）往前读，直到文件开头、startOffset、读满 maxBytes，
 * 或 onChunk 返回 false。每块按“旧 → 新”把完整行所在区域交给 onChunk(buf, from, to, 区域首行绝对偏移)。
 * 首块较小（常见情况：要找的行就在末尾），不够时逐级放大到 chunkBytes。
 */
function createBackwardScanner(filePath, onChunk, { chunkBytes = DEFAULT_CHUNK_BYTES, startOffset = 0, endOffset = null, maxBytes = Infinity } = {}) {
  let fd = null
  let fileSize = 0
  let floor = 0
  let end = 0
  let step = 0
  let bytesScanned = 0
  let opened = false
  let closed = false

  function open() {
    fd = fs.openSync(filePath, 'r')
    fileSize = fs.fstatSync(fd).size
    floor = Math.max(0, Math.min(startOffset, fileSize))
    end = endOffset === null || endOffset < 0 ? fileSize : Math.max(floor, Math.min(endOffset, fileSize))
    step = Math.min(chunkBytes, FIRST_CHUNK_BYTES)
    opened = true
  }

  function close() {
    if (fd !== null) {
      try { fs.closeSync(fd) } catch (_) { /* 文件已不可用 */ }
      fd = null
    }
    closed = true
  }

  return {
    next() {
      if (closed) return false
      if (!opened) open()
      if (end <= floor || bytesScanned >= maxBytes) {
        close()
        return false
      }
      let start = Math.max(floor, end - step)
      let buf = EMPTY_BUFFER
      let first = -1
      let probe = start
      for (;;) {
        // 多读 start 前面的一个字节：它是不是换行符，决定块的第一行是完整行还是被切断的半行
        probe = start > 0 ? start - 1 : start
        buf = readExact(fd, probe, end - probe)
        bytesScanned += buf.length
        if (start <= 0) {
          first = 0
        } else if (buf[0] === NEWLINE) {
          first = 1
        } else {
          // 窗口最后一个字节是换行符不算：它后面是空区域，需要继续向前找上一行的结尾
          const nl = buf.indexOf(NEWLINE, 1)
          first = nl >= 0 && nl < buf.length - 1 ? nl + 1 : -1
        }
        if (first >= 0) break
        // 窗口里一个换行符都没有（单行比窗口还长）：向前扩大窗口；超过单行上限就整段当一行
        if (end - start >= MAX_LINE_BYTES) {
          first = start > 0 ? 1 : 0
          break
        }
        if (start <= floor) {
          // 到了窗口起点仍然没有完整行：起点被 startOffset 切在单行中间，没有可交付的行
          end = floor
          close()
          return false
        }
        start = Math.max(floor, start - Math.max(step, end - start))
      }
      // buf 从 probe 开始：first 之前是被切断的半行（或那个探测字节），不交给回调
      const absFirst = probe + first
      const cont = onChunk(buf, first, buf.length, absFirst)
      end = absFirst
      const more = cont !== false && absFirst > floor && bytesScanned < maxBytes
      if (!more) close()
      step = Math.min(chunkBytes, step * 4)
      return more
    },
    close,
    result() {
      return { fileSize, stopOffset: end, bytesScanned, reachedStart: end <= floor }
    },
  }
}

/** 同步跑完一个扫描器（回调抛错时也会关闭文件句柄）。 */
function runSync(scanner) {
  try {
    let guard = 0
    // 防御性上限：单文件最多处理 1<<24 块，避免异常输入下死循环
    while (scanner.next()) {
      guard += 1
      if (guard > 1 << 24) break
    }
  } finally {
    scanner.close()
  }
  return scanner.result()
}

/** 异步跑完一个扫描器：每处理一块让出一次事件循环。 */
async function runYielding(scanner) {
  try {
    let guard = 0
    while (scanner.next()) {
      guard += 1
      if (guard > 1 << 24) break
      await yieldToEventLoop()
    }
  } finally {
    scanner.close()
  }
  return scanner.result()
}

function scanRangesForwardSync(filePath, fromOffset, onRange, options = {}) {
  return runSync(createForwardScanner(filePath, fromOffset, onRange, options))
}

function scanRangesBackwardSync(filePath, onChunk, options = {}) {
  return runSync(createBackwardScanner(filePath, onChunk, options))
}

function scanRangesForward(filePath, fromOffset, onRange, options = {}) {
  return runYielding(createForwardScanner(filePath, fromOffset, onRange, options))
}

function scanRangesBackward(filePath, onChunk, options = {}) {
  return runYielding(createBackwardScanner(filePath, onChunk, options))
}

/**
 * 异步逐行迭代（旧 → 新）：用于“必须从头到尾顺序处理”的聚合。不累积行。
 * 空行跳过；行内容不含换行符。
 */
async function* iterateLines(filePath, { fromOffset = 0, toOffset = null, chunkBytes = DEFAULT_CHUNK_BYTES } = {}) {
  let pending = []
  let done = false
  const scanner = createForwardScanner(filePath, fromOffset, (buf, s, e) => {
    pending.push(buf.toString('utf8', s, e))
  }, { toOffset, chunkBytes })
  try {
    while (true) {
      pending = []
      done = !scanner.next()
      for (const line of pending) {
        if (line.trim()) yield line
      }
      if (done) break
      await yieldToEventLoop()
    }
  } finally {
    scanner.close()
  }
}

module.exports = {
  DEFAULT_CHUNK_BYTES,
  MAX_LINE_BYTES,
  lineRanges,
  parseRange,
  rangeHas,
  rangeHasAny,
  rangeIndexOf,
  rangeHasNumericTimestamp,
  rangeStartsWith,
  rangeIsBlank,
  createForwardScanner,
  createBackwardScanner,
  runSync,
  runYielding,
  scanRangesForwardSync,
  scanRangesBackwardSync,
  scanRangesForward,
  scanRangesBackward,
  iterateLines,
  takeReadBytesForTest,
}
