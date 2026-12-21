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
  resolveOrchestratorServerScript,
}
