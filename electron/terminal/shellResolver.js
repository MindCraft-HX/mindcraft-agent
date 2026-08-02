'use strict'

/**
 * 固定 shell profile + 最小 PTY 环境 allowlist（设计 5.2 / 6.1 / 6.3）。
 *
 * - shell 只来自固定 profile：V1 不接受 renderer 传任意 executable/args。
 *   存在性检查不可靠（PATH 查找在 node-pty spawn 时才真正解析），因此
 *   提供有序候选列表，由 terminalHost 按顺序尝试 spawn（spike 已验证
 *   pwsh.exe 不存在时回退 powershell.exe 的链路真实可用）。
 * - PTY env 由 allowlist 从 sourceEnv 摘取：只含终端必需字段；绝不合并
 *   Claude/CodeX provider 配置、单次 query env、API key 或认证对象。
 * - 纯逻辑，node:test 直接测。
 */

function resolveShellCandidates({ platform = process.platform, env = process.env } = {}) {
  if (platform === 'win32') {
    return [
      { shell: 'pwsh.exe', label: 'pwsh', args: [] },
      { shell: 'powershell.exe', label: 'PowerShell', args: [] },
    ]
  }
  const candidates = []
  const seen = new Set()
  for (const shell of [env && env.SHELL, '/bin/zsh', '/bin/bash']) {
    if (typeof shell !== 'string' || !shell || seen.has(shell)) continue
    seen.add(shell)
    const label = shell.split('/').filter(Boolean).pop() || shell
    candidates.push({ shell, label, args: [] })
  }
  return candidates
}

/**
 * Windows 的 env 键大小写不敏感且各机器写法不一（PATH/Path），按
 * 大小写不敏感匹配摘取，保留源键名。
 */
function pickCaseInsensitive(sourceEnv, key) {
  for (const name of Object.keys(sourceEnv)) {
    if (name.toLowerCase() === key.toLowerCase()) return [name, sourceEnv[name]]
  }
  return [null, undefined]
}

// T5b：Windows allowlist 从"能 spawn"放宽到"profile 能正常跑"。
// 初版只有 PATH/SystemRoot/WINDIR/ComSpec/PATHEXT——PowerShell profile
// 里的 conda hook 等因缺 USERPROFILE/TEMP 直接崩溃（验收反馈）。放宽的
// 全部是 Windows 标准系统/路径变量，不含任何密钥；红线不变：provider
// 配置、API key、认证对象、单次 query env 一律不进 PTY。
const WIN_ENV_ALLOWLIST = [
  // 进程解析与 spawn 必需
  'PATH', 'SystemRoot', 'WINDIR', 'SystemDrive', 'ComSpec', 'PATHEXT', 'OS',
  'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE',
  // 用户/机器定位（profile 加载、~ 展开、conda/nvm 等 hook 依赖）
  'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'USERNAME', 'USERDOMAIN',
  'COMPUTERNAME', 'LOGONSERVER',
  // 标准目录（安装器/工具链定位）
  'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'TEMP', 'TMP',
  'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432',
  'CommonProgramFiles', 'CommonProgramFiles(x86)', 'CommonProgramW6432',
  // PowerShell 模块发现
  'PSModulePath',
]

// POSIX：基础定位 + locale（UTF-8 输出宽度/中文路径显示依赖 LC_*/LANG）
const POSIX_ENV_ALLOWLIST = [
  'PATH', 'HOME', 'LANG', 'LC_ALL', 'LC_CTYPE', 'SHELL', 'USER', 'LOGNAME',
  'TMPDIR', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME', 'TERM_PROGRAM',
]

function buildTerminalEnv({ platform = process.platform, sourceEnv = process.env } = {}) {
  const env = {
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    // D2：dev server 不自动弹系统浏览器（验收：不要无关紧要的系统浏览器弹窗，
    // 而是由终端 URL 点击后在 app 内浏览器模块打开）。BROWSER=none 是 Vite/
    // create-react-app 等 Web 工具遵守的"禁用自动 open"约定；原生客户端
    //（Tauri/Electron dev 等）不走 BROWSER，不受影响。allowlist 从不透传宿主
    // BROWSER 值，故此处固定注入 none 为 app 内开发语义。
    BROWSER: 'none',
  }
  if (platform === 'win32') {
    for (const key of WIN_ENV_ALLOWLIST) {
      const [name, value] = pickCaseInsensitive(sourceEnv, key)
      if (name && typeof value === 'string') env[name] = value
    }
    return env
  }
  for (const key of POSIX_ENV_ALLOWLIST) {
    const value = sourceEnv[key]
    if (typeof value === 'string' && value) env[key] = value
  }
  return env
}

module.exports = {
  resolveShellCandidates,
  buildTerminalEnv,
}
