'use strict'

/**
 * WorkBuddy/CodeBuddy 编排 MCP 接线（stdio 子进程经 orchestratorBridge HTTP bridge）。
 *
 * CodeBuddy CLI 2.191.3 实测结论：
 * - `--mcp-config <file>` 读取 `{ mcpServers: { <name>: { type: 'stdio', command, args, env } } }`；
 * - 不传 `--strict-mcp-config` 时，用户自己的 ~/.codebuddy/.mcp.json 与本配置合并加载；
 *   传了会把用户已有 MCP 全部禁用，因此这里绝不生成 strict 参数；
 * - MCP 工具默认 deferred，在无 `-y` 的 readonly headless turn 会被 DeferExecuteTool
 *   的权限门拦截；配置里显式 `defer_loading: false` 让编排工具直接进入 tools 列表。
 *   写工具是否可用由 ORCH_CTX.allowWrite + 编排核心断环共同决定，不靠放宽 CLI 权限。
 * - 配置只承载启动 MCP 子进程所需的 command/args/env（不含模型 API Key）。
 */

const fs = require('fs')
const os = require('os')
const path = require('path')
const { resolveMcpNodeRunner } = require('../orchestratorBridge/nodeRunner')

const DEFAULT_SERVER_NAME = 'mindcraft-orchestrator'
const TEMP_DIR_PREFIX = 'mindcraft-cb-orchestrator-'

function resolveOrchestratorServerScript() {
  const script = path.join(__dirname, '..', 'orchestratorBridge', 'mcpStdioServer.js')
  return script.replace(/app\.asar(?!\.unpacked)/, 'app.asar.unpacked')
}

/**
 * 与 AGY/CodeX 一致的权限矩阵：普通用户 turn 可写；任何编排驱动的 worker turn
 * 默认只读（防止 A 驱动 B、B 再驱动 A 的递归编排）；完成汇报唤醒的 turn 恢复写工具。
 */
function orchestrationAllowsWrite(orchestration) {
  return !orchestration || orchestration.report === true
}

function buildCodebuddyOrchestratorMcpConfig({
  bridge,
  cwd,
  chatKey,
  orchestration = null,
  serverScript = resolveOrchestratorServerScript(),
  executablePath,
  nodeRunnerOptions,
} = {}) {
  if (!bridge?.port || !bridge?.token) throw new Error('orchestrator bridge is unavailable')
  if (!cwd || !chatKey) throw new Error('orchestrator commander identity is incomplete')
  const { ORCHESTRATOR_MCP_SERVER_NAME } = require('../shared/orchestrator')
  const serverName = ORCHESTRATOR_MCP_SERVER_NAME || DEFAULT_SERVER_NAME
  const runner = resolveMcpNodeRunner({ executablePath, ...(nodeRunnerOptions || {}) })
  const env = {
    ...(runner.useElectronRunAsNode ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
    ORCH_BRIDGE_PORT: String(bridge.port),
    ORCH_BRIDGE_TOKEN: String(bridge.token),
    ORCH_CTX: JSON.stringify({
      provider: 'codebuddy',
      cwd,
      commander: { provider: 'codebuddy', chatKey },
      allowWrite: orchestrationAllowsWrite(orchestration),
    }),
  }
  return {
    mcpServers: {
      [serverName]: {
        type: 'stdio',
        command: runner.command,
        args: [serverScript],
        env,
        // 默认 deferred 的 MCP 工具在不带 -y 的 readonly 轮次里会被 DeferExecuteTool
        // 权限拦截；显式关闭延迟加载后工具直接可见，权限仍由 ORCH_CTX 控制。
        defer_loading: false,
      },
    },
  }
}

/**
 * 把本轮 MCP 配置写到私有临时目录；返回的 cleanup 幂等，进程结束/异常/finally 都要调用。
 * Windows 上 chmod 只是尽力而为，目录名本身由 mkdtemp 随机化。
 */
function writeCodebuddyOrchestratorMcpConfig(config, {
  fsImpl = fs,
  osImpl = os,
  pathImpl = path,
  prefix = TEMP_DIR_PREFIX,
} = {}) {
  const dirPath = fsImpl.mkdtempSync(pathImpl.join(osImpl.tmpdir(), prefix))
  const filePath = pathImpl.join(dirPath, 'mcp.json')
  let cleaned = false
  const cleanup = () => {
    if (cleaned) return
    cleaned = true
    try { fsImpl.rmSync(dirPath, { recursive: true, force: true }) } catch (_) {}
  }
  try {
    try { fsImpl.chmodSync?.(dirPath, 0o700) } catch (_) {}
    fsImpl.writeFileSync(filePath, `${JSON.stringify(config, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    try { fsImpl.chmodSync?.(filePath, 0o600) } catch (_) {}
  } catch (error) {
    cleanup()
    throw error
  }
  return { filePath, dirPath, cleanup }
}

module.exports = {
  buildCodebuddyOrchestratorMcpConfig,
  orchestrationAllowsWrite,
  resolveOrchestratorServerScript,
  writeCodebuddyOrchestratorMcpConfig,
  TEMP_DIR_PREFIX,
}
