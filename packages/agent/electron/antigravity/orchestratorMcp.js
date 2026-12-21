'use strict'

const path = require('path')

function resolveOrchestratorServerScript() {
  const script = path.join(__dirname, '..', 'orchestratorBridge', 'mcpStdioServer.js')
  return script.replace(/app\.asar(?!\.unpacked)/, 'app.asar.unpacked')
}

function orchestrationAllowsWrite(orchestration) {
  // 任何编排驱动的 worker turn 都默认只读；只有完成汇报唤醒的指挥官决策 turn 恢复写工具。
  return !orchestration || orchestration.report === true
}

// AGY 把 MCP 工具统一暴露成 call_mcp_tool(ServerName, ToolName, Arguments)。
// 只有同时命中内置 server 名与本表工具名才算“我们自己的编排工具”；不使用宽松后缀/正则兜底。
const ORCHESTRATOR_READ_TOOLS = Object.freeze(['orchestrate_list_sessions', 'orchestrate_status'])
const ORCHESTRATOR_WRITE_TOOLS = Object.freeze([
  'orchestrate_send',
  'orchestrate_stop',
  'orchestrate_rename_session',
  'orchestrate_delete_session',
])
const ORCHESTRATOR_TOOL_SET = new Set([...ORCHESTRATOR_READ_TOOLS, ...ORCHESTRATOR_WRITE_TOOLS])
const ORCHESTRATOR_WRITE_TOOL_SET = new Set(ORCHESTRATOR_WRITE_TOOLS)

/** 从 ACP session/request_permission 的 request 里识别内置编排 MCP 调用；识别不了返回 null。 */
function identifyOrchestratorMcpPermission(request = {}) {
  const toolCall = request?.toolCall || {}
  if (String(toolCall.name || '') !== 'call_mcp_tool') return null
  const input = toolCall.rawInput && typeof toolCall.rawInput === 'object'
    ? toolCall.rawInput
    : (toolCall.args && typeof toolCall.args === 'object' ? toolCall.args : null)
  if (!input) return null
  const serverName = typeof input.ServerName === 'string' ? input.ServerName : ''
  const toolName = typeof input.ToolName === 'string' ? input.ToolName : ''
  const { ORCHESTRATOR_MCP_SERVER_NAME } = require('../shared/orchestrator')
  if (serverName !== ORCHESTRATOR_MCP_SERVER_NAME) return null
  if (!ORCHESTRATOR_TOOL_SET.has(toolName)) return null
  return { serverName, toolName, write: ORCHESTRATOR_WRITE_TOOL_SET.has(toolName) }
}

/**
 * 是否自动放行内置编排 MCP 工具：
 * - 仅当本 turn 确实注入了内置编排 MCP（orchestrationMcpInjected=true）；
 * - 只读 list/status：普通 turn 与 worker turn 都自动允许（无副作用）；
 * - 写工具 send/stop/rename/delete：仅在 allowWrite=true 的用户正常/汇报 turn 自动允许；
 *   worker turn（allowWrite=false）隐藏写工具，若仍被直接调用则不放行。
 * 第三方 MCP、run_command、文件写入等绝不命中此函数。
 */
function shouldAutoAllowOrchestratorPermission(request = {}, { orchestrationMcpInjected = false, allowWrite = false } = {}) {
  if (orchestrationMcpInjected !== true) return false
  const identified = identifyOrchestratorMcpPermission(request)
  if (!identified) return false
  if (!identified.write) return true
  return allowWrite === true
}

function buildAntigravityOrchestratorMcpServers({
  bridge,
  cwd,
  chatKey,
  orchestration = null,
  serverScript = resolveOrchestratorServerScript(),
  executablePath = process.execPath,
} = {}) {
  if (!bridge?.port || !bridge?.token) throw new Error('orchestrator bridge is unavailable')
  if (!cwd || !chatKey) throw new Error('orchestrator commander identity is incomplete')
  const { ORCHESTRATOR_MCP_SERVER_NAME } = require('../shared/orchestrator')
  const env = {
    ELECTRON_RUN_AS_NODE: '1',
    ORCH_BRIDGE_PORT: String(bridge.port),
    ORCH_BRIDGE_TOKEN: String(bridge.token),
    ORCH_CTX: JSON.stringify({
      provider: 'antigravity',
      cwd,
      commander: { provider: 'antigravity', chatKey },
      allowWrite: orchestrationAllowsWrite(orchestration),
    }),
  }
  return [{
    name: ORCHESTRATOR_MCP_SERVER_NAME,
    command: executablePath,
    args: [serverScript],
    // ACP McpServerStdio.env 是 EnvVariable[]，不是 Codex 使用的对象 map。
    env: Object.entries(env).map(([name, value]) => ({ name, value })),
  }]
}

module.exports = {
  buildAntigravityOrchestratorMcpServers,
  orchestrationAllowsWrite,
  identifyOrchestratorMcpPermission,
  shouldAutoAllowOrchestratorPermission,
  resolveOrchestratorServerScript,
  ORCHESTRATOR_READ_TOOLS,
  ORCHESTRATOR_WRITE_TOOLS,
}
