'use strict';

/**
 * `npm test` 的入口：两段都跑完，核对清单里的每个文件都真的跑了，再给结论。
 *
 * 第一期（2026-12-19）：此前 `npm test` 是 `node --test <第一段> && node --test <第二段>`。第一段只要退出非 0，
 * 第二段就不跑，而输出里只有第一段的数字。现在两段无论各自结果如何都跑完；任何一段退出非 0（含 cancelled）
 * 或没有跑出汇总，整体退出非 0；末尾把两段的数字分别打印出来。
 *
 * 第二期（2026-12-19）：堵“静默少跑”。Node 22.11 的 `node --test` 把位置参数当 glob 模式：某个参数当时解析不到，
 * 只要别的参数能解析到，它就被一声不响地跳过——退出码 0，汇总里只有其余文件的数字，没有任何提示
 * （文件名首尾多一个空格、文件含 `[`，同样如此）。文件在清单解析之后才被清空，或者写了半截却恰好语法合法时，
 * 它被当成“1 个通过的测试”计入 tests / pass。只看退出码与汇总行，这两种情况都发现不了。多会话共享工作区，
 * 测试文件随时可能被另一个会话改写，所以不能再只看那两样。
 *
 * 现在的做法（两段都适用）：
 *   1. 每段运行前把清单里的文件逐个读一遍：读不到或为空，记下来（该段照常跑，最后一起判）；
 *   2. `node --test` 带上本文件导出的 reporter（fileReporter）：终端输出仍由内置的 tap / spec 产出，与原生相同，
 *      同时把“每个文件跑了没有、跑了几条”的结构化结果写进临时文件；
 *   3. 跑完后核对：清单里的每个文件都必须有自己的结果。没有结果、0 个用例（SCRIPT_STYLE_FILES 除外）、
 *      加载失败，都算该段失败，整体退出非 0，末尾列出是哪些文件、什么原因。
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
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { pathToFileURL } = require('node:url');
const testReporters = require('node:test/reporters');

const ROOT = path.resolve(__dirname, '..');
const SEGMENT_SCRIPTS = ['test:segment1', 'test:segment2'];
const SUMMARY_FIELDS = ['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo'];
const ANSI_ESCAPE = /\u001b\[[0-9;]*[A-Za-z]/g;
/** 运行器与 reporter 之间的两个约定：终端输出用哪种内置 reporter、逐文件结果写到哪个文件。 */
const REPORTER_KIND_ENV = 'MINDCRAFT_NPM_TEST_REPORTER';
const REPORTER_RESULTS_ENV = 'MINDCRAFT_NPM_TEST_FILE_RESULTS';
/**
 * 不注册 node:test 用例的测试文件：加载时直接断言，失败时抛错或以非 0 退出，node --test 就会报该文件失败。
 * 除此之外，清单里的每个文件都必须跑出自己的用例——空文件、只有注释、写了半截却恰好语法合法的文件，
 * node --test 都会把“文件本身”当成 1 个通过的测试计入汇总，从数字上看不出来。
 * 2026-12-19 按运行器的逐文件核对清点，两段清单里共 17 个这样的文件；新增脚本式测试文件时要登记在这里。
 */
const SCRIPT_STYLE_FILES = new Set([
  'tests/agent-markdown-render.test.mjs',
  'tests/agent-public-renderer-boundary.test.cjs',
  'tests/agent-runtime-boundary.test.cjs',
  'tests/agent-shared-dual-module.test.cjs',
  'tests/agent-shared-entrypoints.test.cjs',
  'tests/agent-shared-imports.test.cjs',
  'tests/agent-vue-import-boundary.test.cjs',
  'tests/claude-background-task-tracker.test.cjs',
  'tests/claude-dangling-recovery-scope.test.cjs',
  'tests/claude-resume-recovery.test.cjs',
  'tests/codex-aggregate-throttle.test.cjs',
  'tests/codex-empty-draft-parity.test.cjs',
  'tests/codex-subagent-filter.test.cjs',
  'tests/diff-split-view-template.test.cjs',
  'tests/document-link-click-context.test.cjs',
  'tests/session-title-utils.test.cjs',
  'tests/home-metrics.test.cjs',
  'tests/local-path-tokenizer.test.mjs',
  'tests/markdown-it-local-link.test.mjs',
  'tests/markdown-source-line.test.mjs',
]);

/** 路径的比较键：绝对路径，Windows 上不分大小写。清单里是相对路径，node --test 报出来的是绝对路径。 */
function keyPath(file, cwd = ROOT) {
  const resolved = path.resolve(cwd, file);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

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
 * 汇总块：六行数字连在一起，tap 是 `# tests 12`，spec 是 `ℹ tests 12`。取最后一个完整的块。
 * spec 会把测试文件自己的 stdout 原样打出，不加前缀，所以测试里一行 `ℹ tests 99` 会排在真正的汇总前面；
 * 块要完整、且取最后一个，才不会被它带偏。没出现的那一项保持 null（说明没跑到打印汇总那一步）。
 */
const SUMMARY_BLOCK = new RegExp([
  'tests (\\d+)',
  'suites \\d+',
  'pass (\\d+)',
  'fail (\\d+)',
  'cancelled (\\d+)',
  'skipped (\\d+)',
  'todo (\\d+)',
].map(part => `^(?:# |ℹ )${part}$`).join('\\r?\\n'), 'gm');

function parseSummary(text) {
  const output = String(text || '').replace(ANSI_ESCAPE, '');
  let block = null;
  for (let match = SUMMARY_BLOCK.exec(output); match; match = SUMMARY_BLOCK.exec(output)) block = match;
  const summary = {};
  SUMMARY_FIELDS.forEach((field, index) => {
    summary[field] = block ? Number(block[index + 1]) : null;
  });
  return summary;
}

/**
 * 交给 `node --test --test-reporter=<本文件的 file URL>` 的 reporter，跑在 `node --test` 的 runner 进程里。
 * 做两件事：(1) 把事件原样交给内置的 tap / spec，终端输出与原生完全相同；(2) 记下每个文件的结果，
 * 流结束时写进 REPORTER_RESULTS_ENV 指向的文件。没有这个环境变量时只做 (1)。
 *
 * 每个文件在结果里是一条 { file, summary, fileLevel }（Node 22.11 实测）：
 *   - 正常跑完：有一条带 data.file 的 test:summary，counts 是这个文件自己的 tests / passed / failed / …；
 *   - 一条用例都没注册（空文件、只有注释、半截却语法合法）：没有上面的 summary，只有一个以文件路径为名的
 *     test:pass——node --test 把“文件本身”算作 1 个通过的测试；
 *   - 加载失败（语法错误、加载时抛错、清单解析之后才被删）：只有一个以文件路径为名的 test:fail；
 *   - 启动时解析不到的文件：一条事件都没有，结果里没有它。
 */
async function* fileReporter(source) {
  const resultsPath = process.env[REPORTER_RESULTS_ENV];
  const kind = process.env[REPORTER_KIND_ENV] || 'tap';
  const builtin = testReporters[kind];
  if (!builtin) throw new Error(`[npm-test] unsupported reporter "${kind}"`);
  const files = new Map();
  async function* recorded() {
    for await (const event of source) {
      const data = event.data;
      if (resultsPath && data && typeof data.file === 'string') {
        // 同一个文件可能以两种形式出现（子进程报的绝对路径、runner 按参数原样记的相对路径），按归一化后的路径合并。
        const key = keyPath(data.file, process.cwd());
        let entry = files.get(key);
        if (!entry) {
          entry = { file: data.file, summary: null, fileLevel: null };
          files.set(key, entry);
        }
        if (event.type === 'test:summary') {
          entry.summary = data.counts || null;
        } else if (event.type === 'test:pass' || event.type === 'test:fail') {
          // 文件级条目的 name 是这个文件的路径（相对 cwd 或绝对）；用例的 name 是标题。
          if (data.nesting === 0 && typeof data.name === 'string' && keyPath(data.name, process.cwd()) === keyPath(data.file)) {
            entry.fileLevel = event.type === 'test:pass' ? 'pass' : 'fail';
          }
        }
      }
      yield event;
    }
  }
  for await (const chunk of Readable.from(recorded(), { objectMode: true }).compose(builtin)) yield chunk;
  if (resultsPath) fs.writeFileSync(resultsPath, JSON.stringify([...files.values()]));
}

/** 运行前把清单里的文件逐个读一遍。返回 Map<比较键, 'missing (错误码)' | 'empty'>。 */
function readListedFiles(cwd, listed) {
  const problems = new Map();
  for (const { file, key } of listed) {
    let content;
    try {
      content = fs.readFileSync(path.resolve(cwd, file));
    } catch (error) {
      problems.set(key, `missing (${error.code || error.message})`);
      continue;
    }
    if (content.length === 0) problems.set(key, 'empty (0 bytes)');
  }
  return problems;
}

/**
 * 核对清单里的每个文件都真的跑了。返回 { total, ran, withTests, scriptStyle, unavailable, problems }。
 * problems 是 [{ file, reasons: string[] }]；unavailable 表示段跑完了、但 reporter 没有留下逐文件结果，无从核对。
 */
function auditListedFiles({ cwd = ROOT, files, before = new Map(), reported, completed, scriptStyleFiles = SCRIPT_STYLE_FILES }) {
  const listed = [];
  const seen = new Set();
  for (const file of files) {
    const key = keyPath(file, cwd);
    if (!seen.has(key)) {
      seen.add(key);
      listed.push({ file, key });
    }
  }
  const scriptStyle = new Set([...scriptStyleFiles].map(file => keyPath(file)));
  const results = new Map();
  if (Array.isArray(reported)) {
    for (const entry of reported) {
      // reporter 记的 file 多是绝对路径；加载失败的文件也会以“参数原样”的相对路径出现，按这一段的 cwd 解析。
      if (entry && typeof entry.file === 'string') results.set(keyPath(entry.file, cwd), entry);
    }
  }
  const unavailable = Boolean(completed) && !Array.isArray(reported);
  const problems = [];
  let ran = 0;
  let withTests = 0;
  let scriptStyleCount = 0;
  for (const { file, key } of listed) {
    const reasons = [];
    if (before.has(key)) reasons.push(before.get(key));
    const entry = results.get(key);
    if (completed && !unavailable) {
      if (!entry) {
        reasons.push('no results: node --test skipped it without a word');
      } else if (entry.summary) {
        const count = Number(entry.summary.tests);
        if (scriptStyle.has(key)) reasons.push(`is on the script-style list but ran ${count} test${count === 1 ? '' : 's'}; take it off the list`);
        ran += 1;
        withTests += 1;
      } else if (entry.fileLevel === 'pass') {
        if (scriptStyle.has(key)) {
          ran += 1;
          scriptStyleCount += 1;
        } else {
          reasons.push('ran 0 tests (node --test counted the file itself as 1 passing test; script-style files must be listed in SCRIPT_STYLE_FILES in tests/run-npm-test.cjs)');
        }
      } else if (entry.fileLevel === 'fail') {
        reasons.push('failed to load');
      } else {
        reasons.push('started but reported no result');
      }
    }
    if (reasons.length) problems.push({ file, reasons });
  }
  return { total: listed.length, ran, withTests, scriptStyle: scriptStyleCount, unavailable, problems };
}

/**
 * 跑一段。返回 { name, scriptName, fileCount, extraArgCount, exitCode, signal, summary, completed, seconds, audit }。
 * completed 表示 `node --test` 跑到了最后并打印了汇总；被杀掉或崩溃时为 false。
 * audit 是 auditListedFiles 的结果。relay 为 false 时不往终端转发（测试里用）。
 */
function runSegment(segment, { cwd = ROOT, extraArgs = [], reporter = 'tap', relay = true } = {}) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const listed = segment.files.map(file => ({ file, key: keyPath(file, cwd) }));
    const before = readListedFiles(cwd, listed);
    const scratchDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-npm-test-'));
    const resultsPath = path.join(scratchDir, 'per-file-results.json');
    // 这里起的 `node --test` 是顶层 runner。若是被测试文件进程调起来的（例如守卫测试），环境里会带着
    // node:test 给测试子进程的 NODE_TEST_CONTEXT，内层 runner 见到它就把自己当成“测试里递归调用”，
    // 一个文件都不跑并退出 0。必须去掉，否则这种嵌套调用是静默的假通过。
    const env = { ...process.env, [REPORTER_KIND_ENV]: reporter, [REPORTER_RESULTS_ENV]: resultsPath };
    delete env.NODE_TEST_CONTEXT;
    const child = spawn(process.execPath, [
      '--test',
      // reporter 选项必须写在文件参数之前，写在后面会被原样传给测试文件、不生效。
      // reporter 就是本文件：fileReporter 把事件转给内置的 tap / spec，同时记下逐文件结果。
      `--test-reporter=${pathToFileURL(__filename).href}`,
      ...segment.files,
      ...extraArgs,
    ], { cwd, env, stdio: ['inherit', 'pipe', 'inherit'], windowsHide: true });
    let output = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      output += chunk;
      if (relay) process.stdout.write(chunk);
    });
    const cleanup = () => { try { fs.rmSync(scratchDir, { recursive: true, force: true }); } catch (_) {} };
    child.on('error', (error) => { cleanup(); reject(error); });
    child.on('close', (code, signal) => {
      let reported;
      try {
        reported = JSON.parse(fs.readFileSync(resultsPath, 'utf8'));
      } catch (_) {
        reported = undefined;
      }
      cleanup();
      const summary = parseSummary(output);
      const completed = summary.tests !== null;
      resolve({
        name: segment.name,
        scriptName: segment.scriptName,
        fileCount: segment.files.length,
        extraArgCount: extraArgs.length,
        exitCode: code,
        signal,
        summary,
        completed,
        seconds: ((Date.now() - started) / 1000).toFixed(1),
        audit: auditListedFiles({ cwd, files: segment.files, before, reported, completed }),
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

/** 段行下面的逐文件核对：有问题就逐个列出；没问题就一行说明每个清单文件都有结果。 */
function formatFileAuditLines(result) {
  const audit = result.audit;
  if (audit.problems.length) {
    return [
      `  listed files with problems (${audit.problems.length}):`,
      ...audit.problems.map(({ file, reasons }) => `    ${file}: ${reasons.join('; ')}`),
    ];
  }
  if (!result.completed || audit.unavailable) return [];
  const scriptStyle = audit.scriptStyle ? `, ${audit.scriptStyle} script-style` : '';
  return [`  files: ${audit.ran}/${audit.total} produced results (${audit.withTests} with tests${scriptStyle})`];
}

/** 段的失败描述：退出码 / 未完成，加上逐文件核对发现的问题（最多列 5 个文件名，明细在各段行下面）。 */
function describeFailure(result) {
  let text = `${result.name} ${describeOutcome(result)}`;
  if (result.completed && result.audit.unavailable) text += ', per-file results unavailable';
  const { problems } = result.audit;
  if (problems.length) {
    const shown = problems.slice(0, 5).map(problem => problem.file);
    text += `, ${problems.length} listed file${problems.length > 1 ? 's' : ''} with problems (${shown.join(', ')}${problems.length > shown.length ? `, and ${problems.length - shown.length} more` : ''})`;
  }
  return text;
}

/**
 * 依次跑完所有段并打印汇总。返回 Promise<{ exitCode, results }>；由调用方决定如何退出，
 * 这里不 process.exit()，方便被测试直接调用。
 * 一段算失败的条件：退出非 0、没跑出汇总、清单里的文件在运行前读不到或为空、运行后没有结果或 0 个用例。
 */
async function runGate({ segments, extraArgs = [], reporter = 'tap', relay = true, log = console.log } = {}) {
  const results = [];
  // 关键：每一段都跑，前一段的结果不影响后一段是否运行。
  for (const segment of segments) {
    results.push(await runSegment(segment, { extraArgs, reporter, relay }));
  }
  const failed = results.filter(result => result.exitCode !== 0 || !result.completed
    || result.audit.unavailable || result.audit.problems.length > 0);
  log('');
  log('=== npm test summary ===');
  for (const result of results) {
    log(formatSegmentLine(result));
    for (const line of formatFileAuditLines(result)) log(line);
  }
  if (failed.length === 0) {
    log(`result: PASS - ${results.length}/${results.length} segments ran to completion`);
  } else {
    log(`result: FAIL - ${failed.map(describeFailure).join('; ')} (every segment runs regardless of the others)`);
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

// 本文件有两个身份：`node tests/run-npm-test.cjs` 时是运行器；被 `node --test --test-reporter=` 加载时是 reporter
// （Node 取模块的 default 导出，也就是这个函数）。
module.exports = Object.assign(fileReporter, {
  readSegments, parseSummary, auditListedFiles, runSegment, runGate, formatSegmentLine, formatFileAuditLines,
  SCRIPT_STYLE_FILES,
});
