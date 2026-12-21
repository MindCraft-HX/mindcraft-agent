'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')

const {
  DEFAULT_TURN_IDLE_TIMEOUT_MS,
  normalizeTurnIdleTimeoutMs,
} = require('../packages/agent/electron/shared/turnIdleTimeout')

test('shared turn idle policy is 10 minutes and preserves explicit provider overrides', () => {
  assert.equal(DEFAULT_TURN_IDLE_TIMEOUT_MS, 600000)
  assert.equal(normalizeTurnIdleTimeoutMs(undefined), 600000)
  assert.equal(normalizeTurnIdleTimeoutMs(null), 600000)
  assert.equal(normalizeTurnIdleTimeoutMs(-1), 600000)
  assert.equal(normalizeTurnIdleTimeoutMs(25), 25)
  assert.equal(normalizeTurnIdleTimeoutMs(0), 600000, 'WorkBuddy reset semantics keep zero as fallback-to-default')
  assert.equal(normalizeTurnIdleTimeoutMs(undefined, 1234), 1234)
})

test('AGY, Codex and WorkBuddy share the default while keeping protocol-specific reset loops', () => {
  const agy = fs.readFileSync('packages/agent/electron/antigravity/acpTransport.js', 'utf8')
  const codex = fs.readFileSync('packages/agent/electron/codexAgent.js', 'utf8')
  const wb = fs.readFileSync('packages/agent/electron/codebuddyAgent.js', 'utf8')
  for (const [name, source] of [['AGY', agy], ['Codex', codex], ['WorkBuddy', wb]]) {
    assert.match(source, /DEFAULT_TURN_IDLE_TIMEOUT_MS/, `${name} uses the shared default`)
  }
  assert.doesNotMatch(agy, /turnIdleTimeoutMs\s*=\s*120000/)
  assert.doesNotMatch(codex, /TURN_TIMEOUT_MS\s*=\s*10\s*\*\s*60\s*\*\s*1000/)
  assert.doesNotMatch(wb, /TURN_IDLE_TIMEOUT_MS\s*=\s*10\s*\*\s*60\s*\*\s*1000/)

  // AGY：所有 session/update + 带外权限请求/应答；pending 权限单独暂停，完成/abort 语义不变。
  assert.match(agy, /this\.on\('sessionUpdate', resetIdle\)/)
  assert.match(agy, /this\.on\('permissionRequest', resetIdle\)/)
  assert.match(agy, /this\.on\('permissionSettled', resetIdle\)/)
  assert.match(agy, /this\.pendingPermissionRequests\.size === 0/)
  // Codex：每条 CLI 事件与 transcript 前进都重置；WB：每条流式事件重置。无需改成 ACP 看门狗。
  assert.match(codex, /if \(transcriptAdvanced\) \{\s*resetTurnTimeout\(\)/)
  assert.match(codex, /for await \(const ev of events\) \{[\s\S]{0,180}resetTurnTimeout\(\)/)
  assert.match(wb, /for await \(const cbEvent of events\) \{[\s\S]{0,220}resetTurnTimeout\(\)/)
})
