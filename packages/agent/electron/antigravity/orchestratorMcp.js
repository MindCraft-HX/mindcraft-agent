'use strict'

const path = require('path')
const { resolveMcpNodeRunner } = require('../orchestratorBridge/nodeRunner')

function resolveOrchestratorServerScript() {
  const script = path.join(__dirname, '..', 'orchestratorBridge', 'mcpStdioServer.js')
  return script.replace(/app\.asar(?!\.unpacked)/, 'app.asar.unpacked')
}

function orchestrationAllowsWrite(orchestration) {
  // 任何编排驱动的 worker turn 都默认只读；只有完成汇报唤醒的指挥官决策 turn 恢复写工具。
  return !orchestration || orchestration.report === true
}

// AGY 把 MCP 工具统一暴露成 call_mcp_tool(ServerName, ToolName, Arguments)。
// 注意：AGY CLI 会把每个 MCP server 的 tools/list 缓存到全局共享目录 <appDataDir>\mcp\<serverName>\*.json；
// 若只读编排子会话（allowWrite=false）复用同一个 serverName 'mindcraft-orchestrator'，其裁剪后的
// 2 个工具列表会覆盖并删掉全局目录里指挥官仍在懒加载读取的写工具 schema 文件（orchestrate_send.json 等）！
// 因此只读轮次必须挂载独立 serverName 'mindcraft-orchestrator-readonly'，从物理目录上彻底隔离。
const ORCHESTRATOR_READ_TOOLS = Object.freeze(['orchestrate_list_sessions', 'orchestrate_status'])
const ORCHESTRATOR_WRITE_TOOLS = Object.freeze([
  'orchestrate_send',
  'orchestrate_stop',
  'orchestrate_rename_session',
  'orchestrate_delete_session',
])
const ORCHESTRATOR_TOOL_SET = new Set([...ORCHESTRATOR_READ_TOOLS, ...ORCHESTRATOR_WRITE_TOOLS])
const ORCHESTRATOR_WRITE_TOOL_SET = new Set(ORCHESTRATOR_WRITE_TOOLS)

function isOrchestratorMcpServerName(serverName) {
  const { ORCHESTRATOR_MCP_SERVER_NAME, ORCHESTRATOR_READONLY_MCP_SERVER_NAME } = require('../shared/orchestrator')
  return serverName === ORCHESTRATOR_MCP_SERVER_NAME || serverName === ORCHESTRATOR_READONLY_MCP_SERVER_NAME
}

/**
 * Antigravity ACP 系统提示引导（经 _meta.antigravity.systemPrompt.append 注入 systemInstruction，
 * 不写 ~/.gemini 官方配置目录，也不污染 transcript_full.jsonl 的 USER_INPUT）。
 * 保持单一稳定文本（跨 session/new 与多次 session/load 幂等去重，count=1），按当前 <mcp_servers>
 * 中实际挂载的 serverName（mindcraft-orchestrator vs mindcraft-orchestrator-readonly）区分指挥与只读子会话。
 */
function buildAntigravityOrchestratorSystemPrompt() {
  return [
    '<mindcraft_host_orchestration>',
    'You are running inside the MindCraft-Agent desktop host, which provides multi-session orchestration across MindCraft sessions (ClaudeCode / CodeX / WorkBuddy / Antigravity) via MCP.',
    '- Host Sessions vs Built-in Subagents: When the user asks to open/create/dispatch new sessions, parallel sessions, or subsessions (e.g. "开新会话", "多开几个会话并行处理", "开两个子会话处理", "让某会话执行/停止/重命名/查看状态"), they mean MindCraft host sessions orchestrated through the `mindcraft-orchestrator` MCP tools (`orchestrate_list_sessions`, `orchestrate_send`, `orchestrate_status`, `orchestrate_stop`, `orchestrate_rename_session`, `orchestrate_delete_session`) — NOT Antigravity\'s built-in `invoke_subagent` tool, unless the user explicitly asks for built-in subagents (`invoke_subagent`).',
    '- Lazy MCP Loading in Antigravity: Because MCP tools are listed as `Lazy` under `<mcp_servers>`, check `<mcp_servers>` first:',
    '  1. If `# mindcraft-orchestrator` is listed: read `<appDataDir>/mcp/mindcraft-orchestrator/instructions.md` and the required tool schema `<appDataDir>/mcp/mindcraft-orchestrator/<toolName>.json` (such as `orchestrate_list_sessions.json` and `orchestrate_send.json`), then invoke via `call_mcp_tool(ServerName: "mindcraft-orchestrator", ToolName: ..., Arguments: ...)`. Use `create: true` with `session: "<会话名称>"` in `orchestrate_send` when creating a new named MindCraft session.',
    '  2. If `# mindcraft-orchestrator-readonly` is listed instead: this turn is an orchestrated worker subsession (recursion guard). Only read-only `orchestrate_list_sessions` and `orchestrate_status` are available under `ServerName: "mindcraft-orchestrator-readonly"`; execute your assigned task directly and do not recursively dispatch new sessions.',
    '</mindcraft_host_orchestration>',
  ].join('\n')
}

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
  if (!isOrchestratorMcpServerName(serverName)) return null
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

function readOrchestrationModelControlEnabled() {
  try {
    return require('../settingsFacade').getOrchestrationModelControlEnabled()
  } catch (_) {
    return true
  }
}

function buildAntigravityOrchestratorMcpServers({
  bridge,
  cwd,
  chatKey,
  orchestration = null,
  orchestrationModelControlEnabled,
  serverScript = resolveOrchestratorServerScript(),
  executablePath,
  nodeRunnerOptions,
} = {}) {
  if (!bridge?.port || !bridge?.token) throw new Error('orchestrator bridge is unavailable')
  if (!cwd || !chatKey) throw new Error('orchestrator commander identity is incomplete')
  const { ORCHESTRATOR_MCP_SERVER_NAME, ORCHESTRATOR_READONLY_MCP_SERVER_NAME } = require('../shared/orchestrator')
  const allowWrite = orchestrationAllowsWrite(orchestration)
  const serverName = allowWrite ? ORCHESTRATOR_MCP_SERVER_NAME : ORCHESTRATOR_READONLY_MCP_SERVER_NAME
  const modelControlEnabled = typeof orchestrationModelControlEnabled === 'boolean'
    ? orchestrationModelControlEnabled
    : readOrchestrationModelControlEnabled()
  const runner = resolveMcpNodeRunner({ executablePath, ...(nodeRunnerOptions || {}) })
  const env = {
    ...(runner.useElectronRunAsNode ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
    ORCH_BRIDGE_PORT: String(bridge.port),
    ORCH_BRIDGE_TOKEN: String(bridge.token),
    ORCH_CTX: JSON.stringify({
      provider: 'antigravity',
      cwd,
      commander: { provider: 'antigravity', chatKey },
      allowWrite: orchestrationAllowsWrite(orchestration),
      modelControl: allowWrite && Boolean(modelControlEnabled),
    }),
  }
  return [{
    name: serverName,
    command: runner.command,
    args: [serverScript],
    // ACP McpServerStdio.env 是 EnvVariable[]，不是 Codex 使用的对象 map。
    env: Object.entries(env).map(([name, value]) => ({ name, value })),
  }]
}

module.exports = {
  buildAntigravityOrchestratorMcpServers,
  buildAntigravityOrchestratorSystemPrompt,
  isOrchestratorMcpServerName,
  orchestrationAllowsWrite,
  identifyOrchestratorMcpPermission,
  shouldAutoAllowOrchestratorPermission,
  resolveOrchestratorServerScript,
  ORCHESTRATOR_READ_TOOLS,
  ORCHESTRATOR_WRITE_TOOLS,
}
