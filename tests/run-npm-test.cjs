'use strict';

/**
 * `npm test` 的入口：两段都跑完，再给结论。
 *
 * 此前 `npm test` 是 `node --test <第一段> && node --test <第二段>`。第一段只要退出非 0，第二段就不跑，
 * 而输出里只有第一段的数字。2026-12-19 打包 1.4.9-wb.6 时连续三轮都是这样：第一段各有两项 cancelled，
 * 第二段的 500 项被 `&&` 跳过，报告里只写了第一段的数字，没人发现第二段缺失。
 *
 * 现在的做法：
 *   1. 两段无论各自结果如何都跑完；
 *   2. 任何一段退出非 0（含 cancelled）或没有跑出汇总，整体退出非 0；
 *   3. 末尾把两段的数字分别打印出来（tests / pass / fail / cancelled / skipped / todo / 退出码）。
 *
 * 文件清单的单一来源仍是 package.json：`test:segment1` 与 `test:segment2` 各带一段 `node --test <files>`，
 * 这里只读取，不另存一份。单独重跑某一段用 `npm run test:segment1` / `npm run test:segment2`。
 *
 * 实现：每段起一个 `node --test` 子进程，stdout 经这里原样转发到终端（与原先一样边跑边出），同时在内存里
 * 旁路留一份，跑完后从末尾的汇总行读出数字。汇总行取自 `node --test` 自己的输出，不是这里另算的。
 * 终端是 TTY 时用 spec reporter，否则用 tap（与原先的默认一致）。因为子进程的 stdout 是经这里转发的管道，
 * Node 22.11 没有办法在这种情况下给 spec 输出着色：交互终端里 `npm test` 的输出不再有颜色，重定向到日志时
 * 与原先完全相同。stderr 直接继承。
 *
 * `npm test -- <args>` 的参数原样转给两段的 `node --test`。本脚本是纯 Node 实现，Windows 的 cmd、PowerShell
 * 与 POSIX shell 下行为一致。
 */

const { spawn } = require('node:child_process');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const SEGMENT_SCRIPTS = ['test:segment1', 'test:segment2'];
const SUMMARY_FIELDS = ['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo'];
const ANSI_ESCAPE = /\u001b\[[0-9;]*[A-Za-z]/g;

/** 从 package.json 读出两段的文件清单。只接受 `node --test <files>` 这一种形态，避免脚本里再混入 shell 结构。 */
function readSegments(pkg = require('../package.json')) {
  return SEGMENT_SCRIPTS.map((scriptName, index) => {
    const script = pkg && pkg.scripts && pkg.scripts[scriptName];
    if (typeof script !== 'string') throw new Error(`package.json is missing scripts.${scriptName}`);
    const tokens = script.trim().split(/\s+/);
    if (tokens[0] !== 'node' || tokens[1] !== '--test') {
      throw new Error(`scripts.${scriptName} must start with "node --test" (got: ${script.slice(0, 60)})`);
    }
    const files = tokens.slice(2);
    if (!files.length) throw new Error(`scripts.${scriptName} lists no test files`);
    return { name: `segment ${index + 1}`, scriptName, files };
  });
}

/**
 * 从一段 `node --test` 的完整输出里读汇总数字。tap 的汇总是 `# tests 12`，spec 的是 `ℹ tests 12`；
 * 没出现的那一项保持 null（说明没跑到打印汇总那一步）。
 */
function parseSummary(text) {
  const output = String(text || '').replace(ANSI_ESCAPE, '');
  const summary = {};
  for (const field of SUMMARY_FIELDS) {
    const match = output.match(new RegExp(`^(?:# |ℹ )${field} (\\d+)$`, 'm'));
    summary[field] = match ? Number(match[1]) : null;
  }
  return summary;
}

/**
 * 跑一段。返回 { name, scriptName, fileCount, exitCode, signal, summary, completed, seconds }。
 * completed 表示 `node --test` 跑到了最后并打印了汇总；被杀掉或崩溃时为 false。
 * relay 为 false 时不往终端转发（测试里用）。
 */
function runSegment(segment, { cwd = ROOT, extraArgs = [], reporter = 'tap', relay = true } = {}) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    // 这里起的 `node --test` 是顶层 runner。若是被测试文件进程调起来的（例如守卫测试），环境里会带着
    // node:test 给测试子进程的 NODE_TEST_CONTEXT，内层 runner 见到它就把自己当成“测试里递归调用”，
    // 一个文件都不跑并退出 0。必须去掉，否则这种嵌套调用是静默的假通过。
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const child = spawn(process.execPath, [
      '--test',
      // reporter 选项必须写在文件参数之前，写在后面会被原样传给测试文件、不生效。
      `--test-reporter=${reporter}`,
      ...segment.files,
      ...extraArgs,
    ], { cwd, env, stdio: ['inherit', 'pipe', 'inherit'], windowsHide: true });
    let output = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      output += chunk;
      if (relay) process.stdout.write(chunk);
    });
    child.on('error', reject);
    child.on('close', (code, signal) => {
      const summary = parseSummary(output);
      resolve({
        name: segment.name,
        scriptName: segment.scriptName,
        fileCount: segment.files.length,
        extraArgCount: extraArgs.length,
        exitCode: code,
        signal,
        summary,
        completed: summary.tests !== null,
        seconds: ((Date.now() - started) / 1000).toFixed(1),
      });
    });
  });
}

function describeOutcome(result) {
  if (!result.completed) {
    const end = result.exitCode === null ? `signal ${result.signal}` : `exit ${result.exitCode}`;
    return `did not complete (no test summary printed) - ${end}`;
  }
  return `exit ${result.exitCode}`;
}

function formatSegmentLine(result) {
  const numbers = result.completed
    ? SUMMARY_FIELDS.map(field => `${field} ${result.summary[field]}`).join(' | ')
    : 'tests n/a (no summary)';
  // 追加给 node --test 的参数（npm test -- <args>）单独列出，让这里的文件数如实反映实际跑了什么。
  const extra = result.extraArgCount ? ` + ${result.extraArgCount} extra arg${result.extraArgCount > 1 ? 's' : ''}` : '';
  return `${result.name} (${result.scriptName}, ${result.fileCount} files${extra}, ${result.seconds}s): ${numbers} | ${describeOutcome(result)}`;
}

/**
 * 依次跑完所有段并打印汇总。返回 Promise<{ exitCode, results }>；由调用方决定如何退出，
 * 这里不 process.exit()，方便被测试直接调用。
 */
async function runGate({ segments, extraArgs = [], reporter = 'tap', relay = true, log = console.log } = {}) {
  const results = [];
  // 关键：每一段都跑，前一段的结果不影响后一段是否运行。
  for (const segment of segments) {
    results.push(await runSegment(segment, { extraArgs, reporter, relay }));
  }
  const failed = results.filter(result => result.exitCode !== 0 || !result.completed);
  log('');
  log('=== npm test summary ===');
  for (const result of results) log(formatSegmentLine(result));
  if (failed.length === 0) {
    log(`result: PASS - ${results.length}/${results.length} segments ran to completion`);
  } else {
    log(`result: FAIL - ${failed.map(result => `${result.name} ${describeOutcome(result)}`).join('; ')} (every segment runs regardless of the others)`);
  }
  log('=== end of npm test summary ===');
  return { exitCode: failed.length === 0 ? 0 : 1, results };
}

if (require.main === module) {
  runGate({
    segments: readSegments(),
    extraArgs: process.argv.slice(2),
    reporter: process.stdout.isTTY ? 'spec' : 'tap',
  }).then(({ exitCode }) => { process.exitCode = exitCode; })
    .catch((error) => {
      console.error(`[npm-test] ${error.message}`);
      process.exitCode = 1;
    });
}

module.exports = { readSegments, parseSummary, runSegment, runGate, formatSegmentLine };
