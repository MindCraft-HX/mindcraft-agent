'use strict';

/**
 * 手动真实冒烟（不进 CI）：node tests/e2e/acp-real-smoke.cjs
 * 只执行 acp，不执行 login/logout。凭据从本地文件读入环境，绝不打印。
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { AcpClient, PERMISSION_POLICIES } = require('../../packages/agent/electron/shared/acp');

const ROOT = path.resolve(__dirname, '../..');
const KEY_FILE = path.join(ROOT, 'docs/local/antigravity-proxy/proxy.key');
const BASE_URL = 'http://127.0.0.1:8317';
const executable = process.env.ACP_SMOKE_EXECUTABLE
  || path.join(process.env.LOCALAPPDATA || '', 'agy', 'bin', 'agy.exe');

function probeProxy() {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port: 8317 });
    const timer = setTimeout(() => socket.destroy(new Error('proxy probe timed out')), 2_000);
    socket.once('connect', () => {
      clearTimeout(timer);
      socket.destroy();
      resolve();
    });
    socket.once('error', error => {
      clearTimeout(timer);
      reject(new Error(`Local proxy is unavailable: ${error.message}`));
    });
  });
}

async function main() {
  const apiKey = fs.readFileSync(KEY_FILE, 'utf8').trim();
  if (!apiKey) throw new Error('Local proxy credential file is empty');
  if (!fs.existsSync(executable)) throw new Error(`ACP executable not found: ${executable}`);
  await probeProxy();
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-acp-smoke-'));
  const client = new AcpClient({
    command: executable,
    args: ['acp'],
    cwd,
    env: {
      ...process.env,
      GEMINI_API_KEY: apiKey,
      GOOGLE_GEMINI_BASE_URL: BASE_URL,
      AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
    },
    secrets: [apiKey],
    permissionPolicy: PERMISSION_POLICIES.DENY,
    startupTimeoutMs: 10_000,
    requestTimeoutMs: 60_000,
    shutdownGraceMs: 500,
    killWaitMs: 1_500,
  });
  let oauthTriggered = false;
  const oauthGuard = chunk => {
    const text = chunk.toString('utf8');
    if (!/Authentication required|Please visit the URL/i.test(text)) return;
    oauthTriggered = true;
    client.connection.terminate();
  };
  client.connection.child.stderr.on('data', oauthGuard);
  const updates = [];
  let sessionId = '';
  try {
    const initialized = await client.initialize({
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'mindcraft-acp-smoke', version: '1' },
    });
    const created = await client.newSession({ cwd, mcpServers: [] });
    sessionId = created.sessionId;
    client.onSessionUpdate(sessionId, event => updates.push(event));
    const prompting = client.prompt({
      sessionId,
      prompt: [{ type: 'text', text: '请用中文写一份至少 2000 字的详细说明，介绍本地优先桌面应用的数据安全设计。' }],
    });
    const cancelTimer = setTimeout(() => {
      client.cancelSession(sessionId).catch(() => {});
    }, 1_000);
    const completed = await prompting;
    clearTimeout(cancelTimer);
    if (oauthTriggered) throw new Error('OAuth guard terminated the ACP process');
    if (completed.stopReason !== 'cancelled') {
      throw new Error(`Expected cancelled stopReason, received ${completed.stopReason}`);
    }
    console.log(JSON.stringify({
      ok: true,
      protocolVersion: initialized.protocolVersion,
      agentVersion: initialized.agentInfo?.version || 'unknown',
      sessionCreated: Boolean(sessionId),
      updateCount: updates.length,
      sawPartialOutput: updates.some(event => event.update?.sessionUpdate === 'agent_message_chunk'),
      stopReason: completed.stopReason,
      usagePresent: Boolean(completed.usage),
      oauthTriggered,
    }, null, 2));
  } finally {
    client.connection.child.stderr.removeListener('data', oauthGuard);
    await client.close();
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

main().catch(error => {
  // 连接层已对 stderr 做打码；这里不输出环境、参数、响应正文或 key 文件内容。
  console.error(`ACP real smoke failed: ${error.message}`);
  process.exitCode = 1;
});
