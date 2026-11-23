const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')

const {
  getCodebuddyProjectsDir,
  scanCodebuddySessions,
  buildCodebuddySessionSummaries,
  readCodebuddySessionHeadSummary,
  isCodebuddyTranscriptPath,
  HEAD_MAX_BYTES,
  SUMMARY_CACHE_LIMIT,
  clearCodebuddySummaryCacheForTest,
  _internal,
} = require('../packages/agent/electron/codebuddy/sessionScan')

// 同级补全项 1：摘要扫描只读头部 + 缓存 + cwd 预筛。缓存是模块级状态，
// 每个用例前清空，避免用例间相互污染断言
test('summary scan setup', () => { clearCodebuddySummaryCacheForTest() })

function makeTempHome() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-scan-test-'))
  return dir
}

test('projects dir resolves under ~/.codebuddy/projects', () => {
  const dir = getCodebuddyProjectsDir('C:/Users/demo')
  assert.equal(dir.replaceAll('\\', '/'), 'C:/Users/demo/.codebuddy/projects')
})

test('missing projects dir yields an empty session list without throwing', () => {
  const home = makeTempHome()
  const result = scanCodebuddySessions({ homeDir: home })
  assert.deepEqual(result.sessions, [])
  assert.equal(result.projectsDir, path.join(home, '.codebuddy', 'projects'))
})

test('scan discovers jsonl transcripts ordered by mtime with metadata', () => {
  const home = makeTempHome()
  const projectsDir = path.join(home, '.codebuddy', 'projects', 'D--company-temp-codebuddy-p0')
  fs.mkdirSync(projectsDir, { recursive: true })
  const older = path.join(projectsDir, 'aaa-old.jsonl')
  const newer = path.join(projectsDir, 'zzz-new.jsonl')
  fs.writeFileSync(older, '{"type":"message"}\n')
  fs.writeFileSync(newer, '{"type":"message"}\n')
  const now = Date.now()
  fs.utimesSync(older, new Date(now - 5000), new Date(now - 5000))
  fs.utimesSync(newer, new Date(now), new Date(now))
  // 非会话文件应被忽略
  fs.writeFileSync(path.join(projectsDir, 'readme.txt'), 'x')
  fs.mkdirSync(path.join(projectsDir, 'subdir.jsonl.d'), { recursive: true })

  const result = scanCodebuddySessions({ homeDir: home })
  assert.equal(result.sessions.length, 2)
  assert.equal(result.sessions[0].cliSessionId, 'zzz-new', 'newest first')
  assert.equal(result.sessions[1].cliSessionId, 'aaa-old')
  assert.equal(result.sessions[0].projectDir, 'D--company-temp-codebuddy-p0')
  assert.equal(result.sessions[0].size, fs.statSync(newer).size)
  assert.ok(result.sessions[0].mtimeMs >= result.sessions[1].mtimeMs)
})

test('limit caps the returned session count', () => {
  const home = makeTempHome()
  const projectsDir = path.join(home, '.codebuddy', 'projects', 'proj')
  fs.mkdirSync(projectsDir, { recursive: true })
  for (let i = 0; i < 5; i++) fs.writeFileSync(path.join(projectsDir, `s${i}.jsonl`), '{}')
  const result = scanCodebuddySessions({ homeDir: home, limit: 2 })
  assert.equal(result.sessions.length, 2)
})

// ===========================================================================
// 同级补全项 1：会话摘要扫描性能（只读头部 + 摘要缓存 + cwd 目录预筛）
// ===========================================================================

function makeTranscriptHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-summary-test-'))
  return home
}

function writeTranscript(filePath, { cwd = '', firstUser = '', tailPadBytes = 0 } = {}) {
  const lines = []
  if (cwd) lines.push(JSON.stringify({ type: 'session-meta', sessionId: 'meta-1', cwd }))
  if (firstUser) {
    lines.push(JSON.stringify({ type: 'message', role: 'user', content: [{ type: 'input_text', text: firstUser }] }))
  }
  fs.writeFileSync(filePath, lines.map(l => `${l}\n`).join(''))
  if (tailPadBytes > 0) {
    // 尾部追加大块内容（模拟真实长会话）：标题/cwd 已在头部，尾部无关
    const chunk = '{"type":"reasoning","content":[{"type":"text","text":"x".repeat(512)}]}\n'
    let written = 0
    const fd = fs.openSync(filePath, 'a')
    try {
      while (written < tailPadBytes) {
        fs.writeSync(fd, chunk)
        written += chunk.length
      }
    } finally { fs.closeSync(fd) }
  }
}

test('项1a: 摘要只读头部固定字节——尾部 2MB 垃圾不影响 title/cwd 提取', () => {
  clearCodebuddySummaryCacheForTest()
  const home = makeTranscriptHome()
  const dir = path.join(home, '.codebuddy', 'projects', 'd-proj-a')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 's-big.jsonl')
  writeTranscript(file, { cwd: 'D:\\proj-a', firstUser: '帮我实现功能X', tailPadBytes: 2 * 1024 * 1024 })
  const summaries = buildCodebuddySessionSummaries({ homeDir: home })
  assert.equal(summaries.length, 1)
  assert.equal(summaries[0].title, '帮我实现功能X')
  assert.equal(summaries[0].cwd, 'D:\\proj-a')
  assert.equal(summaries[0].size, fs.statSync(file).size, 'size 反映真实文件大小（含尾部）')
  // 读的是头部字节而非整文件：HEAD_MAX_BYTES 以内的头部覆盖了标题
  assert.ok(fs.statSync(file).size > HEAD_MAX_BYTES)
})

test('项1a: 首条 user 消息超出头部时标题降级为空，cwd 仍提取', () => {
  clearCodebuddySummaryCacheForTest()
  const home = makeTranscriptHome()
  const dir = path.join(home, '.codebuddy', 'projects', 'd-proj-b')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 's-deep.jsonl')
  // cwd 行在头部，user 消息推到 64KB 头部之外
  const filler = JSON.stringify({ type: 'reasoning', content: [{ type: 'text', text: 'f'.repeat(600) }] }) + '\n'
  const head = JSON.stringify({ type: 'session-meta', sessionId: 'm', cwd: 'D:\\proj-b' }) + '\n'
  let padded = head
  while (padded.length < HEAD_MAX_BYTES) padded += filler
  fs.writeFileSync(file, padded + JSON.stringify({ type: 'message', role: 'user', content: [{ type: 'input_text', text: '藏在深处的首条消息' }] }) + '\n')
  const summaries = buildCodebuddySessionSummaries({ homeDir: home })
  assert.equal(summaries[0].cwd, 'D:\\proj-b')
  assert.equal(summaries[0].title, '', '头部之外的首条 user 允许降级为空')
})

test('项1b: 同一批文件第二次扫描不再读盘（摘要缓存命中）', () => {
  clearCodebuddySummaryCacheForTest()
  const home = makeTranscriptHome()
  const dir = path.join(home, '.codebuddy', 'projects', 'd-proj-c')
  fs.mkdirSync(dir, { recursive: true })
  for (const name of ['s1.jsonl', 's2.jsonl', 's3.jsonl']) {
    writeTranscript(path.join(dir, name), { cwd: 'D:\\proj-c', firstUser: `任务 ${name}` })
  }
  const spyReads = []
  const spyHead = (filePath, opts) => { spyReads.push(filePath); return _internal.readTranscriptHead(filePath, opts) }
  const first = buildCodebuddySessionSummaries({ homeDir: home, readHeadSync: spyHead })
  assert.equal(first.length, 3)
  assert.equal(spyReads.length, 3, '首轮每文件读一次头部')
  const second = buildCodebuddySessionSummaries({ homeDir: home, readHeadSync: spyHead })
  assert.equal(spyReads.length, 3, '文件未变化：第二轮 0 次读取')
  assert.equal(second.length, 3)
  assert.deepEqual(second.map(s => s.title), first.map(s => s.title), '缓存命中结果一致')
})

test('项1b: 尾部追加大块内容（mtime/size 变化）触发重读', () => {
  clearCodebuddySummaryCacheForTest()
  const home = makeTranscriptHome()
  const dir = path.join(home, '.codebuddy', 'projects', 'd-proj-d')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 's-grow.jsonl')
  writeTranscript(file, { cwd: 'D:\\proj-d', firstUser: '第一轮任务' })
  const spyReads = []
  const spyHead = (filePath, opts) => { spyReads.push(filePath); return _internal.readTranscriptHead(filePath, opts) }
  buildCodebuddySessionSummaries({ homeDir: home, readHeadSync: spyHead })
  assert.equal(spyReads.length, 1)
  // 追加内容 → mtimeMs/size 变化 → 缓存失效重读
  fs.appendFileSync(file, '{"type":"message","role":"user","content":[{"type":"input_text","text":"继续"}]}\n')
  const now = Date.now()
  fs.utimesSync(file, new Date(now), new Date(now))
  const second = buildCodebuddySessionSummaries({ homeDir: home, readHeadSync: spyHead })
  assert.equal(spyReads.length, 2, 'mtime/size 变化后重读')
  assert.equal(second[0].size, fs.statSync(file).size)
})

test('项1b: 缓存上限淘汰最旧条目（删除的会话不撑爆缓存）', () => {
  clearCodebuddySummaryCacheForTest()
  const { summaryCache } = _internal
  for (let i = 0; i < SUMMARY_CACHE_LIMIT; i++) {
    summaryCache.set(`f-${i}.jsonl`, { mtimeMs: i, size: 1, cwd: '', title: '' })
  }
  assert.equal(summaryCache.size, SUMMARY_CACHE_LIMIT)
  // 再加一个真实文件触发淘汰（走真实入口）
  const home = makeTranscriptHome()
  const dir = path.join(home, '.codebuddy', 'projects', 'd-proj-e')
  fs.mkdirSync(dir, { recursive: true })
  writeTranscript(path.join(dir, 's-new.jsonl'), { cwd: 'D:\\proj-e', firstUser: '最新会话' })
  const summaries = buildCodebuddySessionSummaries({ homeDir: home })
  assert.equal(summaries.length, 1)
  assert.ok(summaryCache.size <= SUMMARY_CACHE_LIMIT, `缓存不超上限（当前 ${summaryCache.size}）`)
  assert.ok(!summaryCache.has('f-0.jsonl'), '最旧条目被淘汰')
  assert.ok(summaryCache.has(path.join(dir, 's-new.jsonl')), '新条目在缓存')
})

test('项1c: 给定 cwd 时按映射目录预筛——其余目录的文件不读', () => {
  clearCodebuddySummaryCacheForTest()
  const home = makeTranscriptHome()
  const dirA = path.join(home, '.codebuddy', 'projects', 'd-proj-a')
  const dirB = path.join(home, '.codebuddy', 'projects', 'd-proj-b')
  fs.mkdirSync(dirA, { recursive: true })
  fs.mkdirSync(dirB, { recursive: true })
  writeTranscript(path.join(dirA, 's-a.jsonl'), { cwd: 'D:\\proj-a', firstUser: 'A 项目任务' })
  writeTranscript(path.join(dirB, 's-b.jsonl'), { cwd: 'D:\\proj-b', firstUser: 'B 项目任务' })
  const spyReads = []
  const spyHead = (filePath, opts) => { spyReads.push(filePath); return _internal.readTranscriptHead(filePath, opts) }
  const summaries = buildCodebuddySessionSummaries({ homeDir: home, cwd: 'D:\\proj-b', readHeadSync: spyHead })
  assert.equal(summaries.length, 1)
  assert.equal(summaries[0].cwd, 'D:\\proj-b')
  assert.ok(spyReads.every(p => p.includes('d-proj-b')), '预筛：只读映射目录内的文件')
})

test('项1c: cwd → 目录名映射规则（真实样例锁定）', () => {
  const { mappedProjectDirName } = _internal
  // 本机真实样例（~/.codebuddy/projects 对照）：冒号删除 + 分隔符折叠 + 盘符小写 + 大小写保留
  assert.equal(mappedProjectDirName('c:\\Users\\hanso\\AppData\\Local\\Temp\\cb-p1-smoke-Yy3VVu'), 'c-Users-hanso-AppData-Local-Temp-cb-p1-smoke-Yy3VVu')
  assert.equal(mappedProjectDirName('D:\\公司资料\\智匠MindCraft\\RD开发资料\\mindcraft-agent'), 'd-公司资料-智匠MindCraft-RD开发资料-mindcraft-agent')
  assert.equal(mappedProjectDirName(''), '')
})

test('项1c: 映射目录不存在时回退全扫（行内 cwd 精筛兜底）', () => {
  clearCodebuddySummaryCacheForTest()
  const home = makeTranscriptHome()
  // 目录名与 cwd 映射值不符（模拟 CLI 规则差异）：预筛失效但不得丢数据
  const dir = path.join(home, '.codebuddy', 'projects', 'unmapped-dir-name')
  fs.mkdirSync(dir, { recursive: true })
  writeTranscript(path.join(dir, 's-x.jsonl'), { cwd: 'D:\\proj-x', firstUser: 'X 任务' })
  const summaries = buildCodebuddySessionSummaries({ homeDir: home, cwd: 'D:\\proj-x' })
  assert.equal(summaries.length, 1, '回退全扫仍扫出')
  assert.equal(summaries[0].cwd, 'D:\\proj-x', '行内 cwd 精筛')
})

test('项1: UI 与编排共用入口——单文件标题提取走同一缓存', () => {
  clearCodebuddySummaryCacheForTest()
  const home = makeTranscriptHome()
  const dir = path.join(home, '.codebuddy', 'projects', 'd-proj-f')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 's-t.jsonl')
  writeTranscript(file, { cwd: 'D:\\proj-f', firstUser: '标题来自首条消息' })
  const spyReads = []
  const spyHead = (filePath, opts) => { spyReads.push(filePath); return _internal.readTranscriptHead(filePath, opts) }
  const direct = readCodebuddySessionHeadSummary(file, { readHeadSync: spyHead })
  assert.equal(direct.title, '标题来自首条消息')
  assert.equal(direct.cwd, 'D:\\proj-f')
  // SCAN 入口先跑后，单文件提取命中同一缓存
  buildCodebuddySessionSummaries({ homeDir: home, readHeadSync: spyHead })
  const before = spyReads.length
  const again = readCodebuddySessionHeadSummary(file, { readHeadSync: spyHead })
  assert.equal(spyReads.length, before, '缓存跨入口复用（UI/编排/单文件同一份）')
  assert.equal(again.title, '标题来自首条消息')
})

test('项1: 多行 user content 与 80 字符截断规则保持（GET_SESSION_TITLE 同规则）', () => {
  clearCodebuddySummaryCacheForTest()
  const home = makeTranscriptHome()
  const dir = path.join(home, '.codebuddy', 'projects', 'd-proj-g')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 's-clip.jsonl')
  const long = '这是一段非常长的首条消息'.repeat(20)
  fs.writeFileSync(file, [
    JSON.stringify({ cwd: 'D:\\proj-g' }),
    JSON.stringify({ type: 'message', role: 'user', content: [{ type: 'input_text', text: long }, { type: 'input_text', text: '第二段' }] }),
  ].map(l => `${l}\n`).join(''))
  const summaries = buildCodebuddySessionSummaries({ homeDir: home })
  const expect = `${(long + ' 第二段').slice(0, 80)}…`
  assert.equal(summaries[0].title, expect)
})

// ===========================================================================
// 上线前审查 D4：SCAN_SESSIONS 的全局 top-N 会把当前项目的会话挤掉
// ===========================================================================

function writeAndReturn(filePath, cwd, firstUser) {
  writeTranscript(filePath, { cwd, firstUser })
  return filePath
}

test('D4: without cwd the global limit is taken by the newest project; with cwd the project keeps its own sessions', () => {
  clearCodebuddySummaryCacheForTest()
  const home = makeTranscriptHome()
  const dirA = path.join(home, '.codebuddy', 'projects', _internal.mappedProjectDirName('D:\\proj-a'))
  const dirB = path.join(home, '.codebuddy', 'projects', _internal.mappedProjectDirName('D:\\proj-b'))
  fs.mkdirSync(dirA, { recursive: true })
  fs.mkdirSync(dirB, { recursive: true })
  const base = Date.now() - 10 * 60 * 1000
  let tick = 0
  const stamp = (file) => {
    tick += 1000
    fs.utimesSync(file, new Date(base + tick), new Date(base + tick))
  }
  // A 项目 3 条较旧、B 项目 3 条较新
  for (const id of ['a1', 'a2', 'a3']) stamp(writeAndReturn(path.join(dirA, `${id}.jsonl`), 'D:\\proj-a', id))
  for (const id of ['b1', 'b2', 'b3']) stamp(writeAndReturn(path.join(dirB, `${id}.jsonl`), 'D:\\proj-b', id))

  // 不带 cwd：全局 top-3 全是 B 的（渲染端再按 A 的 cwd 过滤 → 0 条）
  const global = buildCodebuddySessionSummaries({ homeDir: home, limit: 3 })
  assert.deepEqual(global.map(x => x.cliSessionId), ['b3', 'b2', 'b1'])
  assert.equal(global.filter(x => x.cwd === 'D:\\proj-a').length, 0, '修复前：A 的会话被挤出前 N 条')

  // 带 cwd：先按映射目录预筛再截断，A 的 3 条都在
  const scoped = buildCodebuddySessionSummaries({ homeDir: home, limit: 3, cwd: 'D:\\proj-a' })
  assert.deepEqual(scoped.map(x => x.cliSessionId), ['a3', 'a2', 'a1'])
  assert.ok(scoped.every(x => x.cwd === 'D:\\proj-a'))
  // 截断仍然生效（只是范围变成了本项目）
  assert.deepEqual(
    buildCodebuddySessionSummaries({ homeDir: home, limit: 2, cwd: 'D:\\proj-a' }).map(x => x.cliSessionId),
    ['a3', 'a2'],
  )
})

// ===========================================================================
// 上线前审查 D5：DELETE_SESSION 只能删 ~/.codebuddy/projects/ 之内的 .jsonl
// ===========================================================================

test('D5: isCodebuddyTranscriptPath accepts only absolute .jsonl paths inside ~/.codebuddy/projects', () => {
  const home = makeTempHome()
  const projectDir = path.join(home, '.codebuddy', 'projects', 'd-proj')
  const nestedDir = path.join(projectDir, 'nested')
  fs.mkdirSync(nestedDir, { recursive: true })
  const inside = path.join(projectDir, 'abc.jsonl')
  const deeper = path.join(nestedDir, 'deeper.jsonl')
  fs.writeFileSync(inside, '{}')
  fs.writeFileSync(deeper, '{}')

  assert.equal(isCodebuddyTranscriptPath(inside, { homeDir: home }), true)
  assert.equal(isCodebuddyTranscriptPath(deeper, { homeDir: home }), true, '子目录内的也算')
  assert.equal(isCodebuddyTranscriptPath(path.join(projectDir, 'not-yet-written.jsonl'), { homeDir: home }), true, '尚不存在的合法路径（字面比较）')
  assert.equal(isCodebuddyTranscriptPath(inside.replace(/\\/g, '/'), { homeDir: home }), true, '正斜杠形态')

  for (const bad of [
    path.join(home, 'outside.jsonl'),
    path.join(home, '.codebuddy', 'projects.jsonl'), // 与 projects 同级的文件，不在目录内
    path.join(home, '.codebuddy', 'sessions', 'x.jsonl'),
    path.join(projectDir, 'notes.txt'),
    path.join(projectDir, 'abc.jsonl.txt'),
    path.join(projectDir, 'abc.jsonl.'),
    `${inside}::$DATA`, // NTFS 备用数据流
    path.join(projectDir, '..', '..', 'outside.jsonl'), // .. 穿越到 home 下
    path.join(projectDir, 'sub.jsonl', '..', '..', '..', 'outside.jsonl'),
    path.join(home, '.codebuddy', 'projects'), // 目录本身
    path.join(home, '.codebuddy', 'projects-evil', 'x.jsonl'), // 前缀相似的兄弟目录（projects-evil 不是 projects/ 之内）
    'projects/abc.jsonl', // 相对路径
    path.join(projectDir, 'abc.JSONL.bak'),
  ]) {
    assert.equal(isCodebuddyTranscriptPath(bad, { homeDir: home }), false, `rejected: ${bad}`)
  }
  for (const bad of ['', null, undefined, 42, {}, []]) {
    assert.equal(isCodebuddyTranscriptPath(bad, { homeDir: home }), false, `rejected: ${String(bad)}`)
  }
})

test('D5: path containment is case-insensitive on Windows and case-sensitive on Linux', () => {
  // 用不存在的路径：存在时 realpath 会把大小写规范成磁盘上的真实形态，测不到比较规则本身
  const home = path.join(os.tmpdir(), 'cb-scan-case-home-nonexistent')
  const upperHome = path.join(os.tmpdir(), 'CB-SCAN-CASE-HOME-NONEXISTENT')
  const file = path.join(home, '.codebuddy', 'projects', 'D-Proj', 'abc.jsonl')
  // 把能翻转的字母大小写都翻过来（目录名 + 文件名）
  const swapped = file.replace(/[a-zA-Z]/g, (ch) => (ch === ch.toLowerCase() ? ch.toUpperCase() : ch.toLowerCase()))
  const backSlashed = swapped.replace(/\\/g, '/')

  assert.equal(isCodebuddyTranscriptPath(swapped, { homeDir: home, platform: 'win32' }), true)
  assert.equal(isCodebuddyTranscriptPath(backSlashed, { homeDir: upperHome, platform: 'win32' }), true, 'home 与路径大小写、分隔符不同也算在内')
  assert.equal(isCodebuddyTranscriptPath(swapped, { homeDir: home, platform: 'linux' }), false)
  assert.equal(isCodebuddyTranscriptPath(file, { homeDir: home, platform: 'linux' }), true)
  assert.equal(isCodebuddyTranscriptPath(file, { homeDir: home, platform: 'darwin' }), true)

  // 真实存在的文件：本机 win32 下大小写不同的写法也认（realpath 规范化）
  const realHome = makeTempHome()
  const realFile = path.join(realHome, '.codebuddy', 'projects', 'd-proj', 'abc.jsonl')
  fs.mkdirSync(path.dirname(realFile), { recursive: true })
  fs.writeFileSync(realFile, '{}')
  if (process.platform === 'win32') {
    assert.equal(isCodebuddyTranscriptPath(realFile.toUpperCase(), { homeDir: realHome }), true)
  }
})

test('D5: a junction inside projects/ pointing elsewhere is not a codebuddy transcript location', () => {
  const home = makeTempHome()
  const elsewhere = path.join(home, 'elsewhere')
  const projectDir = path.join(home, '.codebuddy', 'projects', 'd-proj')
  fs.mkdirSync(elsewhere, { recursive: true })
  fs.mkdirSync(projectDir, { recursive: true })
  fs.writeFileSync(path.join(elsewhere, 'victim.jsonl'), 'keep me')
  const link = path.join(projectDir, 'link')
  try {
    fs.symlinkSync(elsewhere, link, process.platform === 'win32' ? 'junction' : 'dir')
  } catch (error) {
    // 环境不允许建链接：跳过（不代表失败）
    assert.ok(error)
    return
  }
  try {
    assert.equal(isCodebuddyTranscriptPath(path.join(link, 'victim.jsonl'), { homeDir: home }), false, '字面上在 projects/ 里，实际在别处')
  } finally {
    try { fs.rmSync(link, { recursive: false, force: true }) } catch (_) {}
  }
})

test('D5: isCodebuddyTranscriptPath follows the injected home (not the real ~/.codebuddy)', () => {
  const homeA = makeTempHome()
  const homeB = makeTempHome()
  const file = path.join(homeB, '.codebuddy', 'projects', 'd', 'x.jsonl')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, '{}')
  assert.equal(isCodebuddyTranscriptPath(file, { homeDir: homeB }), true)
  assert.equal(isCodebuddyTranscriptPath(file, { homeDir: homeA }), false, '别的 home 下的 projects 不算')
})
