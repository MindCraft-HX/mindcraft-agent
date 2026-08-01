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

function buildTerminalEnv({ platform = process.platform, sourceEnv = process.env } = {}) {
  const env = {
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
  }
  if (platform === 'win32') {
    for (const key of ['PATH', 'SystemRoot', 'WINDIR', 'ComSpec', 'PATHEXT']) {
      const [name, value] = pickCaseInsensitive(sourceEnv, key)
      if (name && typeof value === 'string') env[name] = value
    }
    return env
  }
  for (const key of ['PATH', 'HOME', 'LANG', 'SHELL', 'USER', 'LOGNAME', 'TMPDIR']) {
    const value = sourceEnv[key]
    if (typeof value === 'string' && value) env[key] = value
  }
  return env
}

module.exports = {
  resolveShellCandidates,
  buildTerminalEnv,
}
