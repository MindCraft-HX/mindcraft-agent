'use strict';

/**
 * `npm test` 入口（tests/run-npm-test.cjs）的行为守卫。
 *
 * 背景：`npm test` 以前是「第一段 && 第二段」，第一段只要退出非 0，第二段就不跑，输出里也只有第一段的
 * 数字（2026-12-19 打包 1.4.9-wb.6 时连续三轮如此）。这里用真实的 `node --test` 子进程锁住三件事：
 *   1. 两段无论各自结果都跑完；
 *   2. 任何一段失败、被取消或没跑出汇总，整体退出非 0；
 *   3. 汇总里两段的数字分别列出。
 * 子进程跑的是临时目录里的一次性测试文件，不碰仓库里的任何测试。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readSegments, parseSummary, runGate, formatSegmentLine } = require('./run-npm-test.cjs');

const ROOT = path.resolve(__dirname, '..');

function writeTempTest(name, body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-npm-test-guard-'));
  const file = path.join(dir, name);
  fs.writeFileSync(file, body);
  process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} });
  return file;
}

const PASSING = "const test = require('node:test'); test('passes', () => {});\n";
const FAILING = "const test = require('node:test'); const assert = require('node:assert/strict');\ntest('fails', () => { assert.equal(1, 2); });\n";
// 复刻 2026-12-19 的形态：Promise 永不 settle 且事件循环为空，node:test 把它和后面没轮到的用例都记为 cancelled。
const CANCELLED = "const test = require('node:test');\ntest('never settles', () => new Promise(() => {}));\ntest('after it', () => {});\n";

async function gate(segments, options = {}) {
  const lines = [];
  const outcome = await runGate({ segments, relay: false, ...options, log: line => lines.push(line) });
  return { ...outcome, lines };
}

const segment = (name, files) => ({ name, scriptName: `guard:${name}`, files });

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
