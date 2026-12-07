'use strict'

/**
 * shared/jsonlScan 单元测试：按字节范围分块读取时的行边界、残行、向前/向后扫描的一致性。
 *
 * 背景（2026-12）：主进程整份读入长会话转录导致 V8 堆耗尽、所有会话同时断开。
 * 这里锁住“有界内存读取原语”自己的正确性——所有调用方（claudeMetrics / homeMetrics /
 * claudeAgent 完整性检查 / codexAgent）都建立在它上面。
 */

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const scan = require('../packages/agent/electron/shared/jsonlScan')

const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-jsonl-scan-'))

function tempFile(name, content) {
  const file = path.join(TMP_ROOT, name)
  fs.writeFileSync(file, content)
  return file
}

/** 向前扫描：收集每个回调的 (行内容, 行首绝对偏移)。 */
function collectForward(file, options = {}, fromOffset = 0) {
  const rows = []
  const result = scan.scanRangesForwardSync(file, fromOffset, (buf, s, e, offset) => {
    rows.push({ line: buf.toString('utf8', s, e), offset })
  }, options)
  return { rows, ...result }
}

/** 向后扫描：按到达顺序记录每一块（块内旧 → 新）。 */
function collectBackwardChunks(file, options = {}, shouldStop = () => false) {
  const chunks = []
  const result = scan.scanRangesBackwardSync(file, (buf, from, to, absFrom) => {
    const lines = []
    for (const [s, e] of scan.lineRanges(buf, from, to)) lines.push({ line: buf.toString('utf8', s, e), offset: absFrom + (s - from) })
    chunks.push({ lines, absFrom })
    return !shouldStop(chunks)
  }, options)
  return { chunks, ...result }
}

/** 把“从后往前到达的块”还原成文件顺序的行列表。 */
function flattenNewestFirst(chunks) {
  const lines = []
  for (const chunk of chunks) lines.unshift(...chunk.lines)
  return lines
}

function byteOffsetsOf(content) {
  // 每个非空行的行首字节偏移，以及每个非空行的文本（不含换行符）
  const offsets = []
  let position = 0
  for (const piece of content.split('\n')) {
    if (piece.length > 0) offsets.push({ line: piece, offset: position })
    position += Buffer.byteLength(piece) + 1
  }
  return offsets
}

function runForwardScanMatchesFileOrderTest() {
  // 含中文 / emoji（多字节字符会落在块边界中间）、空行、较长行
  const lines = [
    '{"type":"user","message":{"role":"user","content":"你好，世界 😀"}}',
    '',
    '{"type":"assistant","message":{"usage":{"input_tokens":1}}}',
    'x'.repeat(300) + '尾部中文',
    '{"type":"api-request-blob","message":"' + 'y'.repeat(40) + '"}',
    '{"type":"system","subtype":"compact_boundary"}',
  ]
  const content = lines.join('\n') + '\n'
  const expected = byteOffsetsOf(content)
  const file = tempFile('forward.jsonl', content)

  for (const chunkBytes of [1, 2, 3, 7, 16, 64, 1024, scan.DEFAULT_CHUNK_BYTES]) {
    const { rows, offset, size, bytesScanned } = collectForward(file, { chunkBytes })
    assert.deepEqual(rows, expected, `chunkBytes=${chunkBytes}: 行内容与行首偏移`)
    assert.equal(offset, size, `chunkBytes=${chunkBytes}: 文件以换行结尾时 offset = 文件大小`)
    assert.equal(bytesScanned, size, `chunkBytes=${chunkBytes}: 读盘量 = 文件大小`)
  }
}

function runForwardPartialTrailingLineTest() {
  const file = tempFile('partial.jsonl', '{"a":1}\n{"b')
  const first = collectForward(file)
  assert.deepEqual(first.rows.map(row => row.line), ['{"a":1}'], '写到一半的残行不回调')
  assert.equal(first.offset, 8, 'offset 停在残行开头')

  // 补完残行并追加新行：之前没处理的半行现在完整出现
  fs.appendFileSync(file, '":2}\n{"c":3}\n')
  const second = collectForward(file, {}, first.offset)
  assert.deepEqual(second.rows.map(row => row.line), ['{"b":2}', '{"c":3}'])
  assert.equal(second.offset, fs.statSync(file).size)

  // 文件没有变化时再读：什么都不发生
  const third = collectForward(file, {}, second.offset)
  assert.deepEqual(third.rows, [])
}

function runForwardSkipsBlankLinesTest() {
  const file = tempFile('blank.jsonl', '\n\n{"a":1}\n\n\n{"b":2}\n\n')
  const { rows, offset } = collectForward(file, { chunkBytes: 2 })
  assert.deepEqual(rows.map(row => row.line), ['{"a":1}', '{"b":2}'])
  assert.equal(offset, fs.statSync(file).size)
}

function runForwardFromOffsetInsideLineTest() {
  // fromOffset 落在一行中间：那一行的后半截会被当成一行交给回调（调用方自己保证从行边界开始）
  const file = tempFile('inside.jsonl', '{"a":1}\n{"b":2}\n')
  const { rows } = collectForward(file, {}, 4)
  assert.deepEqual(rows.map(row => row.line), [':1}', '{"b":2}'])
}

function runForwardToOffsetStopsAtSnapshotTest() {
  const file = tempFile('snapshot.jsonl', '{"a":1}\n{"b":2}\n')
  const { rows, offset } = collectForward(file, { toOffset: 8 })
  assert.deepEqual(rows.map(row => row.line), ['{"a":1}'])
  assert.equal(offset, 8)
}

function runBackwardScanCoversWholeFileTest() {
  const lines = [
    '{"type":"user","message":{"role":"user","content":"第一行 😀"}}',
    '{"type":"assistant","message":{"usage":{"input_tokens":2}}}',
    'x'.repeat(500),
    '{"type":"assistant","message":{"usage":{"input_tokens":4}}}',
    '{"type":"system","subtype":"compact_boundary"}',
  ]
  // 文件末尾没有换行符（最后一行是完整行）
  const content = lines.join('\n')
  const expected = byteOffsetsOf(content)
  const file = tempFile('backward.jsonl', content)

  for (const chunkBytes of [1, 5, 17, 64, 300, 1024]) {
    const { chunks, stopOffset, bytesScanned, reachedStart } = collectBackwardChunks(file, { chunkBytes })
    assert.deepEqual(flattenNewestFirst(chunks), expected, `chunkBytes=${chunkBytes}: 行内容与行首偏移`)
    assert.equal(stopOffset, 0, `chunkBytes=${chunkBytes}: 一直读到文件开头`)
    assert.equal(reachedStart, true)
    assert.ok(bytesScanned >= fs.statSync(file).size, `chunkBytes=${chunkBytes}: 读盘量不少于文件大小`)
    // 块从新到旧到达，块内从旧到新
    for (let i = 1; i < chunks.length; i += 1) assert.ok(chunks[i].absFrom < chunks[i - 1].absFrom, '块按新 → 旧到达')
    for (const chunk of chunks) {
      for (let i = 1; i < chunk.lines.length; i += 1) assert.ok(chunk.lines[i].offset > chunk.lines[i - 1].offset, '块内按旧 → 新')
    }
  }
}

function runBackwardStopAndOffsetsTest() {
  const lines = ['{"a":1}', '{"b":2}', '{"c":3}', '{"d":4}']
  const file = tempFile('stop.jsonl', lines.join('\n') + '\n')
  const whole = collectBackwardChunks(file)
  assert.equal(whole.chunks.length, 1, '小文件一块读完')
  assert.deepEqual(whole.chunks[0].lines.map(row => row.line), lines)

  // 回调返回 false：停在这里，stopOffset = 本块首行偏移
  const stopped = collectBackwardChunks(file, {}, () => true)
  assert.equal(stopped.stopOffset, 0)
  assert.equal(stopped.reachedStart, true)

  // endOffset：只看 [0, endOffset) 的行（每行连换行符 8 字节，24 = 前三行的末尾）
  const size = fs.statSync(file).size
  const partial = collectBackwardChunks(file, { endOffset: size - 8 })
  assert.deepEqual(flattenNewestFirst(partial.chunks).map(row => row.line), ['{"a":1}', '{"b":2}', '{"c":3}'])
  assert.equal(partial.stopOffset, 0)

  // startOffset 落在一行中间：被切断的那一行不出现，窗口里没有可交付的行时停在线索起点
  const window = collectBackwardChunks(file, { startOffset: 3 })
  assert.deepEqual(flattenNewestFirst(window.chunks).map(row => row.line), ['{"b":2}', '{"c":3}', '{"d":4}'])
  assert.equal(window.stopOffset, 3)
  assert.equal(window.reachedStart, true)

  // startOffset 正好落在行开头：这一行完整出现
  const atLineStart = collectBackwardChunks(file, { startOffset: 8 })
  assert.deepEqual(flattenNewestFirst(atLineStart.chunks).map(row => row.line), ['{"b":2}', '{"c":3}', '{"d":4}'])
  assert.equal(atLineStart.stopOffset, 8)

  // startOffset 超过文件大小：什么都不读
  const beyond = collectBackwardChunks(file, { startOffset: size + 100 })
  assert.deepEqual(beyond.chunks, [])
  assert.equal(beyond.bytesScanned, 0)
}

function runBackwardMaxBytesTest() {
  const lines = Array.from({ length: 40 }, (_, index) => JSON.stringify({ i: index, pad: 'z'.repeat(50) }))
  const file = tempFile('max.jsonl', lines.join('\n') + '\n')
  const { chunks, stopOffset, reachedStart, bytesScanned } = collectBackwardChunks(file, { chunkBytes: 256, maxBytes: 700 })
  const seen = flattenNewestFirst(chunks)
  assert.ok(seen.length >= 8 && seen.length < lines.length, '读到上限就停，不会读完整份文件')
  assert.deepEqual(seen.map(row => row.line), lines.slice(lines.length - seen.length), '停下来的部分正好是文件尾部')
  assert.equal(reachedStart, false)
  assert.ok(stopOffset > 0)
  assert.ok(bytesScanned < 700 + 256, '读盘量不超过上限加最后一块')
}

function runBackwardDropsLineCutByChunkStartTest() {
  // 4 行，每行 10 字节；块大小 12 字节时块起点总落在某一行中间
  const lines = ['{"a":111}', '{"b":222}', '{"c":333}', '{"d":444}']
  const file = tempFile('cut.jsonl', lines.join('\n') + '\n')
  const { chunks } = collectBackwardChunks(file, { chunkBytes: 12 })
  assert.deepEqual(flattenNewestFirst(chunks).map(row => row.line), lines)
}

function runLongLineAcrossChunksTest() {
  // 单行比分块大得多：向后扫描要扩大窗口把整行找出来
  const long = '{"message":{"role":"user","content":[{"type":"tool_result","content":"' + 'q'.repeat(2000) + '"}]}}'
  const lines = ['{"a":1}', long, '{"b":2}']
  const file = tempFile('long.jsonl', lines.join('\n') + '\n')
  const { chunks } = collectBackwardChunks(file, { chunkBytes: 64 })
  assert.deepEqual(flattenNewestFirst(chunks).map(row => row.line), lines)
  const forward = collectForward(file, { chunkBytes: 64 })
  assert.deepEqual(forward.rows.map(row => row.line), lines)
}

function runAsyncScansYieldBetweenChunksTest() {
  const lines = Array.from({ length: 3000 }, (_, index) => JSON.stringify({ i: index, pad: 'p'.repeat(80) }))
  const file = tempFile('async.jsonl', lines.join('\n') + '\n')
  const expected = collectForward(file, { chunkBytes: 4096 })
  const expectedBackward = collectBackwardChunks(file, { chunkBytes: 4096 })

  return (async () => {
    // 事件循环计数器：异步扫描每处理一块让出一次，它应该有机会推进
    // （用完必须停下来：一直挂着的 setImmediate 会让测试进程永不退出）
    let ticks = 0
    let counting = true
    const tick = () => {
      if (!counting) return
      ticks += 1
      setImmediate(tick)
    }
    setImmediate(tick)

    const rows = []
    const forward = await scan.scanRangesForward(file, 0, (buf, s, e, offset) => {
      rows.push({ line: buf.toString('utf8', s, e), offset })
    }, { chunkBytes: 4096 })
    assert.deepEqual(rows, expected.rows, '异步向前扫描结果与同步一致')
    assert.equal(forward.offset, expected.offset)
    // 向前扫描每读完一块让出一次（最后一块之后扫描结束，不再让出）
    const forwardChunks = Math.ceil(expected.size / 4096)
    assert.ok(forwardChunks >= 10, `这份文件按 4096 分块应有多块（实际 ${forwardChunks}）`)
    assert.ok(ticks >= forwardChunks - 1, `多块扫描期间让出了事件循环（ticks=${ticks}，块数=${forwardChunks}）`)

    ticks = 0
    const chunks = []
    const backward = await scan.scanRangesBackward(file, (buf, from, to, absFrom) => {
      const chunkLines = []
      for (const [s, e] of scan.lineRanges(buf, from, to)) chunkLines.push(buf.toString('utf8', s, e))
      chunks.push(chunkLines)
      return true
    }, { chunkBytes: 4096 })
    assert.deepEqual(chunks, expectedBackward.chunks.map(chunk => chunk.lines.map(row => row.line)), '异步向后扫描结果与同步一致')
    assert.equal(backward.stopOffset, 0)
    // 首块之后每交付一块让出一次（最后一块之后扫描结束，不再让出）
    assert.ok(expectedBackward.chunks.length >= 3, `这份文件按 4096 分块应有多块（实际 ${expectedBackward.chunks.length}）`)
    assert.ok(ticks >= expectedBackward.chunks.length - 1, `多块扫描期间让出了事件循环（ticks=${ticks}，块数=${expectedBackward.chunks.length}）`)

    counting = false

    // 只有一块时不让出：结果仍然正确
    const small = tempFile('small-async.jsonl', '{"a":1}\n')
    const one = await scan.scanRangesForward(small, 0, () => {}, { chunkBytes: scan.DEFAULT_CHUNK_BYTES })
    assert.equal(one.offset, 8)
  })()
}

function runIterateLinesTest() {
  const lines = ['{"a":1}', '', '{"b":2}', '   ', '{"c":3}']
  const file = tempFile('iterate.jsonl', lines.join('\n') + '\n{"d"')
  return (async () => {
    const seen = []
    for await (const line of scan.iterateLines(file, { chunkBytes: 3 })) seen.push(line)
    assert.deepEqual(seen, ['{"a":1}', '{"b":2}', '{"c":3}'], '空行跳过，残行不产出')

    // 中途 break：文件句柄必须释放（Windows 上句柄未关时删除会失败）
    const early = tempFile('iterate-early.jsonl', Array.from({ length: 2000 }, (_, index) => JSON.stringify({ i: index })).join('\n') + '\n')
    let count = 0
    for await (const line of scan.iterateLines(early, { chunkBytes: 512 })) {
      count += 1
      if (count === 5) break
    }
    assert.equal(count, 5)
    fs.rmSync(early)
  })()
}

function runRangeHelpersTest() {
  const buf = Buffer.from('{"type":"user"}\n{"type":"assistant","timestamp":1700000000000}\n', 'utf8')
  const first = [0, buf.indexOf(10)]
  const second = [first[1] + 1, buf.length - 1]

  assert.equal(scan.rangeHas(buf, first[0], first[1], '"type":"assistant"'), false, '搜索限制在本行内，不会漏到下一行')
  assert.equal(scan.rangeHas(buf, second[0], second[1], '"type":"assistant"'), true)
  assert.equal(scan.rangeHas(buf, 0, buf.length, '"type":"assistant"'), true)
  assert.equal(scan.rangeHasAny(buf, first[0], first[1], ['"type":"user"']), true)
  assert.equal(scan.rangeHasNumericTimestamp(buf, second[0], second[1]), true)
  assert.equal(scan.rangeHasNumericTimestamp(buf, first[0], first[1]), false)
  assert.equal(scan.rangeStartsWith(buf, 0, first[1], '{"type":"user"'), true)
  assert.equal(scan.rangeStartsWith(buf, 0, first[1], '{"type":"assistant"'), false)
  assert.deepEqual(scan.parseRange(buf, first[0], first[1]), { type: 'user' })
  assert.equal(scan.parseRange(buf, second[0], second[1]).timestamp, 1700000000000)
  assert.equal(scan.parseRange(Buffer.from('not json'), 0, 8), null)
  assert.deepEqual([...scan.lineRanges(buf, 0, buf.length)], [first, second], '空行不出现')

  // CRLF：行尾带 \r，JSON.parse 容忍行尾空白
  const crlf = Buffer.from('{"a":1}\r\n\r\n{"b":2}\r\n', 'utf8')
  const rows = [...scan.lineRanges(crlf, 0, crlf.length)].map(([s, e]) => scan.parseRange(crlf, s, e))
  assert.deepEqual(rows, [{ a: 1 }, null, { b: 2 }])
}

function runReadBytesAccountingTest() {
  const file = tempFile('bytes.jsonl', Array.from({ length: 500 }, (_, index) => JSON.stringify({ i: index, pad: 'r'.repeat(100) })).join('\n') + '\n')
  const size = fs.statSync(file).size
  scan.takeReadBytesForTest()
  collectForward(file, { chunkBytes: 8192 })
  const read = scan.takeReadBytesForTest()
  assert.ok(read >= size && read <= size + 8192, `读盘量按实际读取计数（${read} / ${size}）`)
  assert.equal(scan.takeReadBytesForTest(), 0, '取走后清零')
}

function runCallbackErrorClosesFileTest() {
  const file = tempFile('error.jsonl', Array.from({ length: 500 }, (_, index) => JSON.stringify({ i: index, pad: 'e'.repeat(64) })).join('\n') + '\n')
  assert.throws(() => scan.scanRangesForwardSync(file, 0, () => { throw new Error('boom') }, { chunkBytes: 512 }), /boom/)
  assert.throws(() => scan.scanRangesBackwardSync(file, () => { throw new Error('boom') }, { chunkBytes: 512 }), /boom/)
  // 句柄已释放：Windows 上才能删掉
  fs.rmSync(file)
}

async function run() {
  runForwardScanMatchesFileOrderTest()
  runForwardPartialTrailingLineTest()
  runForwardSkipsBlankLinesTest()
  runForwardFromOffsetInsideLineTest()
  runForwardToOffsetStopsAtSnapshotTest()
  runBackwardScanCoversWholeFileTest()
  runBackwardStopAndOffsetsTest()
  runBackwardMaxBytesTest()
  runBackwardDropsLineCutByChunkStartTest()
  runLongLineAcrossChunksTest()
  await runAsyncScansYieldBetweenChunksTest()
  await runIterateLinesTest()
  runRangeHelpersTest()
  runReadBytesAccountingTest()
  runCallbackErrorClosesFileTest()
  console.log('agent shared jsonl scan tests passed')
}

run().then(() => {
  fs.rmSync(TMP_ROOT, { recursive: true, force: true })
}).catch(async error => {
  console.error(error)
  process.exitCode = 1
  try { fs.rmSync(TMP_ROOT, { recursive: true, force: true }) } catch (_) {}
})
