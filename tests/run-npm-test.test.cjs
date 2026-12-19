'use strict';

/**
 * `npm test` 入口（tests/run-npm-test.cjs）的行为守卫。
 *
 * 背景：`npm test` 以前是「第一段 && 第二段」，第一段只要退出非 0，第二段就不跑，输出里也只有第一段的
 * 数字（2026-12-19 打包 1.4.9-wb.6 时连续三轮如此）。这里用真实的 `node --test` 子进程锁住三件事：
 *   1. 两段无论各自结果都跑完；
 *   2. 任何一段失败、被取消或没跑出汇总，整体退出非 0；
 *   3. 汇总里两段的数字分别列出。
 * 同日第二期：`node --test` 对解析不到的文件路径不报错、静默跳过——退出码 0、汇总一切正常；文件被清空，
 * 或写了半截却恰好语法合法时，它把「文件本身」算成 1 个通过的测试。所以再锁住：
 *   4. 清单里缺文件、文件为空、文件在却没有产出结果，都判失败，并列出是哪个文件、什么原因；
 *   5. 文件是半截内容（语法错误）时，如实列为加载失败；
 *   6. 全部正常时退出 0，并说明每个清单文件都有结果；
 *   7. 汇总数字取最后一个完整的汇总块，测试里打印的假汇总行带不偏它；
 *   8. 运行器转发出的终端输出与原生 reporter 一致（tap、spec）。
 * 子进程跑的是临时目录里的一次性测试文件，不碰仓库里的任何测试。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const {
  readSegments, parseSummary, auditListedFiles, runGate, formatSegmentLine, formatFileAuditLines, SCRIPT_STYLE_FILES,
} = require('./run-npm-test.cjs');

const ROOT = path.resolve(__dirname, '..');
const REPORTER_URL = pathToFileURL(require.resolve('./run-npm-test.cjs')).href;

function writeTempTest(name, body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-npm-test-guard-'));
  const file = path.join(dir, name);
  fs.writeFileSync(file, body);
  process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} });
  return file;
}

async function gate(segments, options = {}) {
  const lines = [];
  const outcome = await runGate({ segments, relay: false, ...options, log: line => lines.push(line) });
  return { ...outcome, lines };
}

const segment = (name, files) => ({ name, scriptName: `guard:${name}`, files });

/** 不经运行器直接起 `node --test`，拿原始输出（对比 reporter 时用）。 */
function runRaw(args, extraEnv = {}) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, ...extraEnv };
    delete env.NODE_TEST_CONTEXT;
    const child = spawn(process.execPath, ['--test', ...args], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', code => resolve({ code, stdout, stderr }));
  });
}

/** 去掉颜色与各项耗时（两次运行必然不同），其余逐字节比较。 */
function comparable(text) {
  return String(text)
    .replace(/\u001b\[[0-9;]*[A-Za-z]/g, '')
    .replace(/duration_ms: [\d.]+/g, 'duration_ms: X')
    .replace(/\([\d.]+ms\)/g, '(Xms)')
    .replace(/^(?:# |ℹ )duration_ms [\d.]+$/gm, '$1duration_ms X')
    .replace(/\r\n/g, '\n');
}

const PASSING = "const test = require('node:test'); test('passes', () => {});\n";
const FAILING = "const test = require('node:test'); const assert = require('node:assert/strict');\ntest('fails', () => { assert.equal(1, 2); });\n";
// 复刻 2026-12-19 的形态：Promise 永不 settle 且事件循环为空，node:test 把它和后面没轮到的用例都记为 cancelled。
const CANCELLED = "const test = require('node:test');\ntest('never settles', () => new Promise(() => {}));\ntest('after it', () => {});\n";
// 第二期的几种文件状态。空文件与半截却语法合法的文件，node --test 都算作 1 个通过的测试；半截语法错误则报该文件失败。
const EMPTY = '';
const COMMENT_ONLY = '// 还没有写任何用例\n';
const TRUNCATED_SYNTAX_ERROR = "const test = require('node:te";
// 测试文件往 stdout 打印一整块 spec 形态的假汇总：spec reporter 把子进程输出原样写出，排在真正的汇总之前。
const NOISY = "const test = require('node:test');\ntest('prints a look-alike summary', () => {\n  for (const line of ['tests 99', 'suites 0', 'pass 99', 'fail 0', 'cancelled 0', 'skipped 0', 'todo 0']) console.log(`ℹ ${line}`);\n});\n";
const NO_SUCH_FILE = path.join(os.tmpdir(), 'mindcraft-no-such-file-for-the-guard.test.cjs');

test('package.json: npm test goes through the runner and the two segment lists are plain file lists', () => {
  const pkg = require('../package.json');
  assert.equal(pkg.scripts.test, 'node tests/run-npm-test.cjs');
  assert.doesNotMatch(pkg.scripts.test, /&&|\|\|/, 'npm test 本身不应再带 shell 串联结构');
  const segments = readSegments(pkg);
  assert.equal(segments.length, 2);
  for (const { files } of segments) {
    assert.ok(files.length > 0);
    for (const file of files) {
      assert.doesNotMatch(file, /&&|\|\|;|[<>"']/, `不是纯文件路径：${file}`);
      assert.ok(fs.existsSync(path.join(ROOT, file)), `清单里的测试文件不存在：${file}`);
    }
  }
});

test('parseSummary reads node:test counters from tap and spec output; missing counters stay null', () => {
  assert.deepEqual(
    parseSummary('TAP version 13\n1..3\n# tests 3\n# suites 1\n# pass 2\n# fail 1\n# cancelled 4\n# skipped 5\n# todo 6\n# duration_ms 1\n'),
    { tests: 3, pass: 2, fail: 1, cancelled: 4, skipped: 5, todo: 6 },
  );
  assert.deepEqual(
    parseSummary('ℹ tests 3\nℹ suites 1\nℹ pass 2\nℹ fail 1\nℹ cancelled 4\nℹ skipped 5\nℹ todo 6\nℹ duration_ms 1\n'),
    { tests: 3, pass: 2, fail: 1, cancelled: 4, skipped: 5, todo: 6 },
  );
  assert.deepEqual(parseSummary(''), { tests: null, pass: null, fail: null, cancelled: null, skipped: null, todo: null });
});

test('汇总行如实列出追加给 node --test 的参数个数', () => {
  const base = { name: 'segment 2', scriptName: 'test:segment2', fileCount: 50, exitCode: 0, completed: true, seconds: '9.0',
    summary: { tests: 517, pass: 516, fail: 1, cancelled: 0, skipped: 0, todo: 0 } };
  assert.match(formatSegmentLine({ ...base, extraArgCount: 0 }), /^segment 2 \(test:segment2, 50 files, 9\.0s\): tests 517 \| pass 516/);
  assert.match(formatSegmentLine({ ...base, extraArgCount: 1 }), /^segment 2 \(test:segment2, 50 files \+ 1 extra arg, 9\.0s\): /);
  assert.match(formatSegmentLine({ ...base, extraArgCount: 3 }), /50 files \+ 3 extra args, /);
});

test('第二段在第一段失败之后照常跑完，整体退出非 0，汇总里两段的数字都在', async () => {
  const { exitCode, results, lines } = await gate([
    segment('segment 1', [writeTempTest('fails.test.cjs', FAILING)]),
    segment('segment 2', [writeTempTest('passes.test.cjs', PASSING)]),
  ]);
  assert.equal(results[0].summary.fail, 1);
  assert.equal(results[0].exitCode, 1);
  assert.equal(results[1].completed, true, '第一段失败后第二段仍然要跑');
  assert.equal(results[1].summary.pass, 1);
  assert.equal(results[1].summary.fail, 0);
  assert.equal(results[1].exitCode, 0);
  assert.equal(exitCode, 1);
  assert.ok(lines.some(line => /^segment 1 \(/.test(line) && /\| fail 1 \|/.test(line) && /exit 1$/.test(line)), lines.join('\n'));
  assert.ok(lines.some(line => /^segment 2 \(/.test(line) && /\| pass 1 \|/.test(line) && /\| fail 0 \|/.test(line)), lines.join('\n'));
  assert.ok(lines.some(line => /^result: FAIL - segment 1 exit 1/.test(line)), lines.join('\n'));
});

test('两段都通过时整体退出 0', async () => {
  const { exitCode, results, lines } = await gate([
    segment('segment 1', [writeTempTest('ok1.test.cjs', PASSING)]),
    segment('segment 2', [writeTempTest('ok2.test.cjs', PASSING)]),
  ]);
  assert.equal(exitCode, 0);
  assert.deepEqual(results.map(r => r.summary.pass), [1, 1]);
  assert.ok(lines.some(line => /^result: PASS - 2\/2 segments ran to completion$/.test(line)), lines.join('\n'));
});

test('终端（TTY）走 spec reporter 时读到的数字一致', async () => {
  const { exitCode, results } = await gate(
    [segment('segment 1', [writeTempTest('spec.test.cjs', PASSING)])],
    { reporter: 'spec' },
  );
  assert.equal(exitCode, 0);
  assert.deepEqual(results[0].summary, { tests: 1, pass: 1, fail: 0, cancelled: 0, skipped: 0, todo: 0 });
});

test('cancelled 让该段与整体都算失败，且汇总里的 cancelled 数量如实列出', async () => {
  const { exitCode, results, lines } = await gate([
    segment('segment 1', [writeTempTest('cancelled.test.cjs', CANCELLED)]),
    segment('segment 2', [writeTempTest('after.test.cjs', PASSING)]),
  ]);
  assert.equal(results[0].exitCode, 1);
  assert.ok(results[0].summary.cancelled >= 1, `应报告 cancelled：${JSON.stringify(results[0].summary)}`);
  assert.equal(results[0].summary.fail, 0, 'cancelled 不是 fail，不能被算进失败数');
  assert.equal(results[1].summary.pass, 1);
  assert.equal(exitCode, 1);
  assert.ok(lines.some(line => /^segment 1 \(/.test(line) && /\| cancelled [1-9]\d* \|/.test(line)), lines.join('\n'));
});

test('某段没跑出汇总时如实报“未完成”并判失败，另一段照常跑', async () => {
  const { exitCode, results, lines } = await gate([
    segment('segment 1', [path.join(os.tmpdir(), 'mindcraft-no-such-test-file.test.cjs')]),
    segment('segment 2', [writeTempTest('still-runs.test.cjs', PASSING)]),
  ]);
  assert.equal(results[0].completed, false);
  assert.notEqual(results[0].exitCode, 0);
  assert.equal(results[1].completed, true);
  assert.equal(results[1].summary.pass, 1);
  assert.equal(exitCode, 1);
  assert.ok(lines.some(line => /^segment 1 \(/.test(line) && /tests n\/a \(no summary\)/.test(line) && /did not complete/.test(line)), lines.join('\n'));
});

// ---------------------------------------------------------------- 第二期：清单里的每个文件都真的跑了

test('清单里缺一个文件：node --test 自己退出 0、汇总一切正常，运行器判失败并列出这个文件', async () => {
  fs.rmSync(NO_SUCH_FILE, { force: true });
  const { exitCode, results, lines } = await gate([
    segment('segment 1', [writeTempTest('ok.test.cjs', PASSING), NO_SUCH_FILE]),
  ]);
  // 这就是那个洞：没有逐文件核对，这一段看起来完全正常。
  assert.equal(results[0].exitCode, 0, 'node --test 对解析不到的文件不报错');
  assert.deepEqual(results[0].summary, { tests: 1, pass: 1, fail: 0, cancelled: 0, skipped: 0, todo: 0 });
  assert.equal(exitCode, 1, '运行器必须判失败');
  assert.deepEqual(results[0].audit.problems.map(problem => problem.file), [NO_SUCH_FILE]);
  const reasons = results[0].audit.problems[0].reasons.join('; ');
  assert.match(reasons, /missing \(ENOENT\)/, reasons);
  assert.match(reasons, /no results: node --test skipped it without a word/, reasons);
  assert.ok(lines.some(line => line.includes(NO_SUCH_FILE) && /no results/.test(line)), lines.join('\n'));
  assert.ok(lines.some(line => /^result: FAIL - segment 1 exit 0, 1 listed file with problems \(/.test(line)), lines.join('\n'));
});

test('文件为空：node --test 把空文件算成 1 个通过的测试，运行器判失败并列出它', async () => {
  const empty = writeTempTest('empty.test.cjs', EMPTY);
  const { exitCode, results, lines } = await gate([
    segment('segment 1', [writeTempTest('ok.test.cjs', PASSING), empty]),
  ]);
  assert.equal(results[0].exitCode, 0);
  // tests 2 / pass 2：其中 1 个不是用例，是「空文件本身」。
  assert.deepEqual(results[0].summary, { tests: 2, pass: 2, fail: 0, cancelled: 0, skipped: 0, todo: 0 });
  assert.equal(exitCode, 1);
  assert.deepEqual(results[0].audit.problems.map(problem => problem.file), [empty]);
  const reasons = results[0].audit.problems[0].reasons.join('; ');
  assert.match(reasons, /empty \(0 bytes\)/, reasons);
  assert.match(reasons, /ran 0 tests/, reasons);
  assert.ok(lines.some(line => line.includes(empty) && /ran 0 tests/.test(line)), lines.join('\n'));
});

test('文件存在、非空、语法也没问题，却没有产出结果（文件名带 [ ，被 node --test 当成 glob 模式）：判失败并列出', async () => {
  const bracket = writeTempTest('g[1].test.cjs', PASSING);
  assert.ok(fs.statSync(bracket).size > 0);
  const { exitCode, results, lines } = await gate([
    segment('segment 1', [writeTempTest('ok.test.cjs', PASSING), bracket]),
  ]);
  assert.equal(results[0].exitCode, 0, 'node --test 对匹配不到的模式不报错');
  assert.equal(results[0].summary.tests, 1, '只有另一个文件的 1 条用例');
  assert.equal(exitCode, 1);
  assert.deepEqual(results[0].audit.problems, [{ file: bracket, reasons: ['no results: node --test skipped it without a word'] }]);
  assert.ok(lines.some(line => /^result: FAIL - segment 1 exit 0, 1 listed file with problems \(/.test(line)), lines.join('\n'));
});

test('半截内容（语法错误）：node --test 自己报失败，运行器把该文件列为加载失败', async () => {
  const truncated = writeTempTest('truncated.test.cjs', TRUNCATED_SYNTAX_ERROR);
  const { exitCode, results, lines } = await gate([
    segment('segment 1', [writeTempTest('ok.test.cjs', PASSING), truncated]),
  ]);
  assert.equal(results[0].exitCode, 1);
  assert.equal(results[0].summary.fail, 1);
  assert.equal(exitCode, 1);
  assert.deepEqual(results[0].audit.problems, [{ file: truncated, reasons: ['failed to load'] }]);
  assert.ok(lines.some(line => line.includes(truncated) && /failed to load/.test(line)), lines.join('\n'));
});

test('只有注释、没有任何用例的文件同样被判失败', async () => {
  const commentOnly = writeTempTest('comment-only.test.cjs', COMMENT_ONLY);
  const { exitCode, results } = await gate([segment('segment 1', [commentOnly])]);
  assert.equal(results[0].exitCode, 0);
  assert.equal(results[0].summary.pass, 1, 'node --test 把它算成 1 个通过');
  assert.equal(exitCode, 1);
  assert.match(results[0].audit.problems[0].reasons.join('; '), /ran 0 tests/);
});

test('全部正常时退出 0，两段都说明每个清单文件都有结果', async () => {
  const { exitCode, results, lines } = await gate([
    segment('segment 1', [writeTempTest('fine-a.test.cjs', PASSING), writeTempTest('fine-b.test.cjs', PASSING)]),
    segment('segment 2', [writeTempTest('fine-c.test.cjs', PASSING)]),
  ]);
  assert.equal(exitCode, 0);
  assert.deepEqual(results.map(result => result.audit.problems), [[], []]);
  assert.deepEqual(results[0].audit, { total: 2, ran: 2, withTests: 2, scriptStyle: 0, unavailable: false, problems: [] });
  assert.deepEqual(lines.filter(line => /^  files: \d+\/\d+ produced results/.test(line)), [
    '  files: 2/2 produced results (2 with tests)',
    '  files: 1/1 produced results (1 with tests)',
  ]);
  assert.ok(lines.some(line => /^result: PASS - 2\/2 segments ran to completion$/.test(line)), lines.join('\n'));
});

test('auditListedFiles：逐文件核对只认运行结果，清单里的文件少一个结果就不行', () => {
  const a = path.join(ROOT, 'tests', 'a.test.cjs');
  const b = path.join(ROOT, 'tests', 'b.test.cjs');
  const ran = file => ({ file, summary: { tests: 2, passed: 2, failed: 0 }, fileLevel: null });
  const clean = auditListedFiles({ files: [a, b], reported: [ran(a), ran(b)], completed: true });
  assert.equal(clean.problems.length, 0);
  assert.equal(clean.total, 2);
  assert.equal(clean.ran, 2);
  const oneMissing = auditListedFiles({ files: [a, b], reported: [ran(a)], completed: true });
  assert.deepEqual(oneMissing.problems, [{ file: b, reasons: ['no results: node --test skipped it without a word'] }]);
  // 同一文件列两次只算一个；结果按归一化路径对上（Windows 上不分大小写、分隔符写法不同）。
  const repeated = auditListedFiles({ files: [a, a, b], reported: [ran(a), ran(b)], completed: true });
  assert.equal(repeated.total, 2);
  assert.equal(repeated.problems.length, 0);
  // 结果按归一化路径对上清单：同一个文件在事件里有绝对路径、也有 runner 按参数原样记的相对路径。
  const mixed = auditListedFiles({ cwd: ROOT, files: ['tests/a.test.cjs', 'tests/b.test.cjs'], reported: [{ file: a, summary: { tests: 1 }, fileLevel: null }, { file: path.join('tests', 'b.test.cjs'), summary: null, fileLevel: 'pass' }], completed: true, scriptStyleFiles: [path.join('tests', 'b.test.cjs')] });
  assert.equal(mixed.problems.length, 0);
  assert.equal(mixed.scriptStyle, 1);
  if (process.platform === 'win32') {
    // Windows 上路径不分大小写：node --test 报回来的写法与清单不同也认。
    const cased = auditListedFiles({ cwd: ROOT, files: ['tests/a.test.cjs'], reported: [ran(path.join(ROOT, 'TESTS', 'A.TEST.CJS'))], completed: true });
    assert.equal(cased.problems.length, 0, JSON.stringify(cased.problems));
  }
  // 段没跑出汇总时不逐文件下结论；跑完了却没有逐文件结果，则整段算无从核对。
  const incomplete = auditListedFiles({ files: [a], reported: undefined, completed: false });
  assert.equal(incomplete.problems.length, 0);
  assert.equal(incomplete.unavailable, false);
  const unavailable = auditListedFiles({ files: [a], reported: undefined, completed: true });
  assert.equal(unavailable.unavailable, true);
  assert.equal(unavailable.problems.length, 0, '无从核对是整段的问题，不摊到每个文件上');
  const before = auditListedFiles({ files: [a, b], reported: [ran(a)], completed: false, before: new Map([[keyOf(b), 'missing (ENOENT)']]) });
  assert.deepEqual(before.problems, [{ file: b, reasons: ['missing (ENOENT)'] }]);
});

// auditListedFiles 内部按 platform 归一化路径；测试里造比较键时照它的规则来。
function keyOf(file) {
  const resolved = path.resolve(file);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

test('脚本式文件（加载即断言、0 个用例）只有列在 SCRIPT_STYLE_FILES 里才放行；列了却跑了用例也算问题', () => {
  const script = path.join(ROOT, 'tests', 'script-style.test.cjs');
  const normal = path.join(ROOT, 'tests', 'normal.test.cjs');
  const ran = file => ({ file, summary: { tests: 3, passed: 3, failed: 0 }, fileLevel: null });
  const silent = { file: script, summary: null, fileLevel: 'pass' };
  // 不在名单里：0 个用例就是问题（空文件、半截却语法合法，都长这样）。
  const stranger = auditListedFiles({ files: [script], reported: [silent], completed: true, scriptStyleFiles: [] });
  const whyZero = 'ran 0 tests (node --test counted the file itself as 1 passing test; script-style files must be listed in SCRIPT_STYLE_FILES in tests/run-npm-test.cjs)';
  assert.deepEqual(stranger.problems, [{ file: script, reasons: [whyZero] }]);
  // 在名单里：放行，并在数字里如实计为 script-style。
  const listed = auditListedFiles({ files: [script, normal], reported: [silent, ran(normal)], completed: true, scriptStyleFiles: [script] });
  assert.deepEqual(listed, { total: 2, ran: 2, withTests: 1, scriptStyle: 1, unavailable: false, problems: [] });
  // 在名单里却跑出了用例：名单过期，要摘掉。
  const stale = auditListedFiles({ files: [script], reported: [ran(script)], completed: true, scriptStyleFiles: [script] });
  assert.deepEqual(stale.problems, [{ file: script, reasons: ['is on the script-style list but ran 3 tests; take it off the list'] }]);
  // 加载失败的脚本式文件照样是失败，名单不是免死金牌。
  const broken = auditListedFiles({ files: [script], reported: [{ file: script, summary: null, fileLevel: 'fail' }], completed: true, scriptStyleFiles: [script] });
  assert.deepEqual(broken.problems, [{ file: script, reasons: ['failed to load'] }]);
  // 名单里的路径按仓库根解析，与清单条目的写法（相对路径）对得上。
  const byName = auditListedFiles({ files: ['tests/script-style.test.cjs'], reported: [silent], completed: true, scriptStyleFiles: ['tests/script-style.test.cjs'] });
  assert.equal(byName.problems.length, 0);
  assert.equal(byName.scriptStyle, 1);
});

test('SCRIPT_STYLE_FILES 里的文件都登记在 npm test 的清单里', () => {
  const listed = new Set(readSegments().flatMap(({ files }) => files));
  for (const file of SCRIPT_STYLE_FILES) {
    assert.ok(listed.has(file), `SCRIPT_STYLE_FILES 里的文件不在 package.json 的两段清单里，应删掉：${file}`);
  }
  assert.ok(SCRIPT_STYLE_FILES.size > 0);
});

test('汇总数字取最后一个完整的汇总块：测试里打印的假汇总带不偏它', async () => {
  // 纯函数：假块在前、真块在后 → 取真块；只有残缺的块 → 全部 null。
  const fake = 'ℹ tests 99\nℹ suites 0\nℹ pass 99\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0\n';
  const real = '# tests 3\n# suites 0\n# pass 2\n# fail 1\n# cancelled 0\n# skipped 0\n# todo 0\n';
  assert.deepEqual(parseSummary(`${fake}✔ noisy (1ms)\n${real}# duration_ms 1\n`), { tests: 3, pass: 2, fail: 1, cancelled: 0, skipped: 0, todo: 0 });
  assert.deepEqual(parseSummary('# tests 3\n# suites 0\n# pass 2\n'), { tests: null, pass: null, fail: null, cancelled: null, skipped: null, todo: null });
  assert.deepEqual(parseSummary('# tests 3\n# pass 2\n# fail 1\n# cancelled 0\n# skipped 0\n# todo 0\n'), { tests: null, pass: null, fail: null, cancelled: null, skipped: null, todo: null });
  // 真实子进程：spec 把测试文件的 stdout 原样打出，读到的仍是 node --test 自己的 1 条。
  for (const reporter of ['spec', 'tap']) {
    const { exitCode, results } = await gate([segment('segment 1', [writeTempTest('noisy.test.cjs', NOISY)])], { reporter });
    assert.equal(exitCode, 0);
    assert.deepEqual(results[0].summary, { tests: 1, pass: 1, fail: 0, cancelled: 0, skipped: 0, todo: 0 }, reporter);
  }
});

test('运行器转发出的终端输出与原生 reporter 一致（tap、spec）', async () => {
  const files = [
    writeTempTest('relay-ok.test.cjs', PASSING),
    writeTempTest('relay-empty.test.cjs', EMPTY),
    writeTempTest('relay-truncated.test.cjs', TRUNCATED_SYNTAX_ERROR),
    writeTempTest('relay-fails.test.cjs', FAILING),
    writeTempTest('relay-noisy.test.cjs', NOISY),
    NO_SUCH_FILE,
  ];
  const resultsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-npm-test-relay-'));
  process.on('exit', () => { try { fs.rmSync(resultsDir, { recursive: true, force: true }); } catch (_) {} });
  for (const reporter of ['tap', 'spec']) {
    const [native, relayed] = await Promise.all([
      runRaw([`--test-reporter=${reporter}`, ...files]),
      runRaw([`--test-reporter=${REPORTER_URL}`, ...files], {
        MINDCRAFT_NPM_TEST_REPORTER: reporter,
        MINDCRAFT_NPM_TEST_FILE_RESULTS: path.join(resultsDir, `${reporter}.json`),
      }),
    ]);
    assert.equal(relayed.code, native.code, `${reporter}：退出码应与原生一致`);
    assert.equal(relayed.stderr, native.stderr, `${reporter}：stderr 应与原生一致`);
    assert.equal(comparable(relayed.stdout), comparable(native.stdout), `${reporter}：stdout 应与原生 reporter 逐行一致`);
    const reported = JSON.parse(fs.readFileSync(path.join(resultsDir, `${reporter}.json`), 'utf8'));
    assert.equal(reported.length, 5, `${reporter}：六个清单文件里，不存在的那个没有任何结果`);
    assert.ok(!reported.some(entry => entry.file === NO_SUCH_FILE));
  }
});
