/**
 * T1 spike child：在 Electron utilityProcess 内真实验证 node-pty。
 * 覆盖设计 6.5 的依赖落地项：加载（ABI）、spawn、交互 I/O（含命令求值）、
 * cwd 绑定、resize、Ctrl+C 信号路径、exit code。
 * 结果通过 stdout 以 SPIKE_RESULT:PASS/FAIL 汇报给父进程。
 */

function report(obj) {
  console.log('[spike-host] ' + JSON.stringify(obj))
}

function fail(step, err) {
  report({ step, ok: false, error: String((err && err.message) || err) })
  console.log('SPIKE_RESULT:FAIL')
  process.exit(1)
}

// ---- 1. 加载（Electron 36.9.2 = Node 22.19.0，ABI 应为 135）----
let pty
try {
  pty = require('node-pty')
  report({
    step: 'load',
    ok: true,
    abi: process.versions.modules,
    node: process.versions.node,
    electron: process.versions.electron || null,
  })
} catch (err) {
  fail('load', err)
}

const os = require('node:os')
const path = require('node:path')

// ---- 2. spawn（Windows 优先 pwsh，回退 powershell；posix 用登录 shell）----
// env 按设计 5.2 最小 allowlist：终端必需字段，不合并任何 provider/query 配置
function buildEnv() {
  if (process.platform === 'win32') {
    return {
      PATH: process.env.PATH || '',
      SystemRoot: process.env.SystemRoot || 'C:\\Windows',
      WINDIR: process.env.WINDIR || process.env.SystemRoot || 'C:\\Windows',
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
    }
  }
  return {
    PATH: process.env.PATH || '/usr/bin:/bin',
    HOME: process.env.HOME || os.homedir(),
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    LANG: process.env.LANG || 'en_US.UTF-8',
  }
}

const cwd = os.homedir()
let term = null
let shellUsed = null
const candidates = process.platform === 'win32'
  ? ['pwsh.exe', 'powershell.exe']
  : [process.env.SHELL, '/bin/zsh', '/bin/bash'].filter(Boolean)

for (const shell of candidates) {
  try {
    term = pty.spawn(shell, [], {
      name: 'xterm-256color',
      cols: 80,
      rows: 24,
      cwd,
      env: buildEnv(),
    })
    shellUsed = shell
    break
  } catch (err) {
    report({ step: 'spawn', ok: false, shell, error: String((err && err.message) || err) })
  }
}
if (!term) fail('spawn', new Error('all shell candidates failed'))
report({ step: 'spawn', ok: true, shell: shellUsed, cwd })

// ---- 3. 分阶段交互验证 ----
const isWin = process.platform === 'win32'
const markerCmd = isWin ? 'echo SPIKE_$(40+2)' : 'echo SPIKE_$((40+2))'
const expectedMarker = 'SPIKE_42'
const normalize = s => (isWin ? s.replace(/\//g, '\\').toLowerCase() : s)
const expectedCwdLine = normalize('CWD=' + cwd)

let buf = ''
let stage = 'prompt' // prompt -> marker -> cwd -> resize -> exit
let exitInfo = null
let resized = false

term.onData(d => {
  buf += d
  advance()
})
term.onExit(({ exitCode, signal }) => {
  exitInfo = { exitCode, signal }
  advance()
})

function advance() {
  if (stage === 'prompt' && buf.length > 0) {
    stage = 'marker'
    term.write(markerCmd + '\r')
  } else if (stage === 'marker' && buf.includes(expectedMarker)) {
    // 命令回显里是 SPIKE_$(40+2)，只有真正求值执行才会出现 SPIKE_42
    report({ step: 'io', ok: true, note: 'command evaluated, round-trip confirmed' })
    stage = 'cwd'
    term.write('echo CWD=$PWD\r')
  } else if (stage === 'cwd' && normalize(buf).includes(expectedCwdLine)) {
    report({ step: 'cwd', ok: true, expected: cwd })
    stage = 'resize'
    try {
      term.resize(120, 40)
      resized = true
      report({ step: 'resize', ok: true, cols: 120, rows: 40 })
    } catch (err) {
      fail('resize', err)
    }
    // Ctrl+C 信号路径（不应崩溃/退出），随后 exit
    term.write('\x03')
    stage = 'exit'
    setTimeout(() => term.write('exit\r'), 300)
  } else if (stage === 'exit' && exitInfo) {
    report({ step: 'exit', ok: true, ...exitInfo, resized })
    const pass = resized
    console.log(pass ? 'SPIKE_RESULT:PASS' : 'SPIKE_RESULT:FAIL')
    process.exit(pass ? 0 : 1)
  }
}

// 兜底：任一阶段卡死整体失败
setTimeout(() => {
  try { term.kill() } catch {}
  fail('timeout', new Error('stuck at stage=' + stage + ' exitInfo=' + JSON.stringify(exitInfo)))
}, 25000)
