import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

function readRenameHandler(relativePath, nextFunctionName) {
  const source = fs.readFileSync(new URL(relativePath, import.meta.url), 'utf8')
  const start = source.indexOf('async function handleRenameChat')
  const end = source.indexOf(`\n${nextFunctionName}`, start)
  assert.ok(start >= 0 && end > start)
  return source.slice(start, end)
}

for (const [name, relativePath, nextFunctionName] of [
  ['Claude', '../packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue', 'function selectDir'],
  ['Codex', '../packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue', 'function selectDir'],
]) {
  test(`${name} drafts can be renamed before a provider transcript exists`, () => {
    const source = fs.readFileSync(new URL(relativePath, import.meta.url), 'utf8')
    const start = source.indexOf('async function handleRenameChat')
    const end = source.indexOf(`\n${nextFunctionName}`, start)
    assert.ok(start >= 0 && end > start)
    const handler = source.slice(start, end)
    if (name === 'Claude') {
      // Claude 经共用壳：profile.ipc.renameSession 直传 claudeShellIpc.renameSession 函数适配器（补 cwd）。
      const wrapper = fs.readFileSync(new URL('../packages/agent/src/components/claudeCode/index.vue', import.meta.url), 'utf8')
      assert.match(wrapper, /<CliAgentPanelShell/)
      const profile = fs.readFileSync(new URL('../packages/agent/src/components/claudeCode/panelProfile.mjs', import.meta.url), 'utf8')
      assert.match(profile, /renameSession:\s*claudeShellIpc\.renameSession/)
      assert.match(handler, /invoke\('renameSession'/)
    } else {
      // CodeX 经共用壳：已绑定会话走 profile.ipc.renameSession（codexRenameSession），草稿直接改名落盘。
      assert.match(handler, /invoke\('renameSession'/)
      const profile = fs.readFileSync(new URL('../packages/agent/src/components/codeX/panelProfile.mjs', import.meta.url), 'utf8')
      assert.match(profile, /renameSession:\s*'codexRenameSession'/)
    }
    assert.match(handler, /chat\._userRenamed = true/)
    assert.match(handler, /chat\.titleSource = 'user'/)
    assert.doesNotMatch(handler, /!chat\.cliSessionId\s*&&\s*!chat\.filePath/)
    assert.doesNotMatch(handler, /renameFirst/)
  })
}

test('Antigravity and draft sessions persist sidebar manual rename to SQLite via setSessionTitle and block stream session_info overwrite', () => {
  const handler = readRenameHandler(
    '../packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue',
    'function selectDir',
  )
  const agyProfile = fs.readFileSync(
    new URL('../packages/agent/src/components/antigravity/panelProfile.mjs', import.meta.url),
    'utf8',
  )
  assert.doesNotMatch(agyProfile, /renameSession:/, 'AGY must not write MindCraft user titles into official AGY storage')
  assert.match(handler, /window\.electronAPI\.setSessionTitle\(\{/)
  assert.match(handler, /agent:\s*profile\.provider/)
  assert.match(handler, /cliSessionId:\s*String\(chat\.cliSessionId \|\| ''\)/)

  const agyStream = fs.readFileSync(
    new URL('../packages/agent/src/components/antigravity/composables/useAntigravityAgentStream.js', import.meta.url),
    'utf8',
  )
  assert.match(
    agyStream,
    /if \(msg\.subtype === 'session_info'\) \{\s*if \(msg\.title && !tab\._userRenamed && tab\.titleSource !== 'user'\) tab\.name = String\(msg\.title\)/,
    'AGY stream session_info must allow auto-title for unrenamed tabs while blocking both _userRenamed and titleSource==="user"',
  )
})
