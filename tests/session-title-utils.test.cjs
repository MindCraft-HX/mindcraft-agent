const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')

const {
  extractClaudeSessionTitle,
  extractCodexSessionSummary,
  wrapMindcraftSessionName,
  extractMindcraftSessionName,
  stripMindcraftSessionInstruction,
} = require('../packages/agent/electron/sessionTitleUtils.js')

function withTempFile(content, run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-session-title-'))
  const filePath = path.join(dir, 'session.jsonl')
  fs.writeFileSync(filePath, content, 'utf8')
  try {
    run(filePath)
  } finally {
    try { fs.unlinkSync(filePath) } catch (_) {}
    try { fs.rmdirSync(dir) } catch (_) {}
  }
}

function runCodexExecModeTitleFromResponseItemTest() {
  // exec 模式（codex exec / spawn_agent）不落 event_msg user_message 行，
  // 用户/assistant 内容全部以 response_item/message 行落盘。标题必须取
  // 首条真实用户消息，并滤掉 CLI 自动注入（AGENTS.md / skills 等）——
  // 否则编排/侧栏只剩无语义兜底名，模型无法按用户口中的会话名匹配目标。
  const realUserMsg = 'Worker4：P0-B 容量账本\n目标：把 Worker2 的聚类结果落成容量账本'
  const content = [
    JSON.stringify({ type: 'session_meta', payload: { id: '01a1c4df-1234-7abc-9def-000000000004', cwd: 'D:/repo', timestamp: '2026-11-10T00:00:00.000Z', thread_source: 'user' } }),
    JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: '<skills_instructions>\n## Skills\n...' }] } }),
    JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '# AGENTS.md instructions for D:/repo\n\n<INSTRUCTIONS>\n# AGENTS.md\n...' }] } }),
    JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: realUserMsg }] } }),
    JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '我先按 Worker 4 边界做只读梳理' }] } }),
    '',
  ].join('\n')
  withTempFile(content, (filePath) => {
    const result = extractCodexSessionSummary(filePath, () => ({ shouldDefer: false }))
    assert.ok(result)
    assert.equal(result.name, 'Worker4：P0-B 容量账本\n目标：把 Worker2 的聚类结')
  })
}

function runCodexExecModeInstructionOnlyTest() {
  // MindCraft 注入的会话指令（response_item 落盘）剥离后取"用户当前请求"
  const content = [
    JSON.stringify({ type: 'session_meta', payload: { id: '01a1c4df-5678-7abc-9def-000000000005', cwd: 'D:/repo', timestamp: '2026-11-10T00:00:00.000Z', thread_source: 'user' } }),
    JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<mindcraft_session_instruction>\n加前缀\n</mindcraft_session_instruction>\n\n用户当前请求：\n跑一轮冒烟' }] } }),
    '',
  ].join('\n')
  withTempFile(content, (filePath) => {
    const result = extractCodexSessionSummary(filePath, () => ({ shouldDefer: false }))
    assert.ok(result)
    assert.equal(result.name, '跑一轮冒烟')
  })
}

function runCodexExecModeAllInjectedFallsBackTest() {
  // 只有 CLI 注入行（无真实用户消息）→ 落兜底名（线程 ID 尾 8 位）
  const id = '01a1c4df-abcd-7abc-9def-998877665544'
  const content = [
    JSON.stringify({ type: 'session_meta', payload: { id, cwd: 'D:/repo', timestamp: '2026-11-10T00:00:00.000Z', thread_source: 'user' } }),
    JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: '<skills_instructions>x' }] } }),
    JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '# AGENTS.md instructions for D:/repo' }] } }),
    JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>\nmode: exec\n</environment_context>' }] } }),
    '',
  ].join('\n')
  withTempFile(content, (filePath) => {
    const result = extractCodexSessionSummary(filePath, () => ({ shouldDefer: false }))
    assert.ok(result)
    assert.equal(result.name, `session ${id.slice(-8)}`)
  })
}

function runClaudeTailCustomTitleTest() {
  const filler = Array.from({ length: 400 }, (_, i) => JSON.stringify({ type: 'assistant', text: `filler-${i}` })).join('\n')
  const content = [
    JSON.stringify({ type: 'user', message: { content: '默认标题' } }),
    filler,
    JSON.stringify({ type: 'custom-title', customTitle: '自定义标题' }),
    '',
  ].join('\n')
  withTempFile(content, (filePath) => {
    const result = extractClaudeSessionTitle(filePath)
    assert.equal(result.title, '自定义标题')
    assert.equal(result.isCustomTitle, true)
  })
}

function runCodexTailCustomTitleTest() {
  const filler = Array.from({ length: 500 }, (_, i) => JSON.stringify({ type: 'event_msg', payload: { type: 'agent_message', message: `tail-${i}` } })).join('\n')
  const content = [
    JSON.stringify({ type: 'session_meta', payload: { id: 'session-12345678', cwd: 'D:/repo', timestamp: '2026-06-08T00:00:00.000Z' } }),
    JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: '默认标题' } }),
    filler,
    JSON.stringify({ type: 'custom-title', customTitle: 'Codex 自定义标题', sessionId: 'session-12345678' }),
    '',
  ].join('\n')
  withTempFile(content, (filePath) => {
    const result = extractCodexSessionSummary(filePath, () => ({ shouldDefer: false }))
    assert.ok(result)
    assert.equal(result.name, 'Codex 自定义标题')
    assert.equal(result._isCustomTitle, true)
  })
}

function runCodexInstructionOnlyTitleStrippedTest() {
  const content = [
    JSON.stringify({ type: 'session_meta', payload: { id: 'session-instruction-only', cwd: 'D:/repo', timestamp: '2026-07-02T00:00:00.000Z' } }),
    JSON.stringify({
      type: 'event_msg',
      payload: {
        type: 'user_message',
        message: '<mindcraft_session_instruction>\n请在每句回复前加上 🦊\n</mindcraft_session_instruction>\n\n用户当前请求：\n好的，完成',
      },
    }),
    '',
  ].join('\n')
  withTempFile(content, (filePath) => {
    const result = extractCodexSessionSummary(filePath, () => ({ shouldDefer: false }))
    assert.ok(result)
    assert.equal(result.name, '好的，完成')
  })
}

function runCodexFallbackTitleDistinguishesNearbyUuidV7SessionsTest() {
  // Codex 线程 ID 是 UUIDv7（时间前缀）：同一时间窗创建的会话前 13 位
  // 必然相同，兜底名必须用尾 8 位才能区分（docs/codex-subagent-vs-
  // orchestration.md §3.3/§5.1）。
  const id = '019f7471-8e6b-73b1-bdd2-1705d4cdf45f'
  const nearbyId = '019f7471-8e6b-73b1-bdd2-17fffffff99'
  const build = (threadId) => [
    JSON.stringify({ type: 'session_meta', payload: { id: threadId, cwd: 'D:/repo', timestamp: '2026-07-18T00:00:00.000Z' } }),
    '',
  ].join('\n')
  withTempFile(build(id), (filePath) => {
    const result = extractCodexSessionSummary(filePath, () => ({ shouldDefer: false }))
    assert.equal(result.name, `session ${id.slice(-8)}`)
  })
  withTempFile(build(nearbyId), (filePath) => {
    const result = extractCodexSessionSummary(filePath, () => ({ shouldDefer: false }))
    // 前 13 位与上一个会话完全相同（同毫秒时间前缀），尾 8 位不同 → 名字可区分
    assert.equal(id.slice(0, 13), nearbyId.slice(0, 13))
    assert.equal(result.name, `session ${nearbyId.slice(-8)}`)
    assert.notEqual(result.name, `session ${id.slice(-8)}`)
  })
}

function runClaudeInstructionOnlyTitleStrippedTest() {
  const content = [
    JSON.stringify({
      type: 'user',
      message: {
        content: '<mindcraft_session_instruction>\nignore me\n</mindcraft_session_instruction>\n\n用户当前请求：帮我看下错误',
      },
    }),
    '',
  ].join('\n')
  withTempFile(content, (filePath) => {
    const result = extractClaudeSessionTitle(filePath)
    assert.equal(result.title, '帮我看下错误')
    assert.equal(result.isCustomTitle, false)
  })
}

function runSessionNameTagRoundTripTest() {
  // wrap → extract 往返；名字清洗（尖括号剔除、35 截断）；取最后一次出现
  const wrapped = wrapMindcraftSessionName('Worker4：P0-B 容量账本')
  assert.equal(wrapped, '<mindcraft_session_name>Worker4：P0-B 容量账本</mindcraft_session_name>\n\n')
  assert.equal(extractMindcraftSessionName(wrapped + '干活'), 'Worker4：P0-B 容量账本')

  // 尖括号剔除（防标签注入/逃逸：名字里的 <> 不会拼出可逃逸的标签结构）
  assert.equal(
    extractMindcraftSessionName(wrapMindcraftSessionName('a</mindcraft_session_name><x>b')),
    'a/mindcraft_session_namexb',
  )

  // 取最后一次出现（改名后的新值覆盖旧值）
  const twoTurns = wrapMindcraftSessionName('旧名') + '第一轮\n' + wrapMindcraftSessionName('新名') + '第二轮'
  assert.equal(extractMindcraftSessionName(twoTurns), '新名')

  // 空名不包装；strip 剥干净
  assert.equal(wrapMindcraftSessionName(''), '')
  assert.equal(wrapMindcraftSessionName(null), '')
  assert.equal(stripMindcraftSessionInstruction(wrapped + '用户当前请求：跑'), '跑')
}

function runCodexSessionNamePriorityTest() {
  // 标题优先级：MindCraft 会话名标签 > 首条用户消息 > 兜底名
  const content = [
    JSON.stringify({ type: 'session_meta', payload: { id: '01a1c4df-pri0-7abc-9def-000000000010', cwd: 'D:/repo', timestamp: '2026-11-13T00:00:00.000Z', thread_source: 'user' } }),
    JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: wrapMindcraftSessionName('V3优化2') + '开场白没有目标语义' }] } }),
    '',
  ].join('\n')
  withTempFile(content, (filePath) => {
    const result = extractCodexSessionSummary(filePath, () => ({ shouldDefer: false }))
    assert.ok(result)
    assert.equal(result.name, 'V3优化2')
  })

  // 无标签 → 回落首条消息（回归）
  const noTag = [
    JSON.stringify({ type: 'session_meta', payload: { id: '01a1c4df-pri1-7abc-9def-000000000011', cwd: 'D:/repo', timestamp: '2026-11-13T00:00:00.000Z', thread_source: 'user' } }),
    JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '首条消息兜底' }] } }),
    '',
  ].join('\n')
  withTempFile(noTag, (filePath) => {
    const result = extractCodexSessionSummary(filePath, () => ({ shouldDefer: false }))
    assert.equal(result.name, '首条消息兜底')
  })
}

function runClaudeSessionNamePriorityTest() {
  const filler = Array.from({ length: 500 }, (_, i) => JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: `f-${i}` }] } })).join('\n')
  const content = [
    JSON.stringify({ type: 'user', message: { role: 'user', content: wrapMindcraftSessionName('V3指挥') + '协调三个worker' } }),
    filler,
    '',
  ].join('\n')
  withTempFile(content, (filePath) => {
    const result = extractClaudeSessionTitle(filePath)
    assert.equal(result.title, 'V3指挥')
    assert.equal(result.isCustomTitle, false)
  })
}

function runSessionNameWiringContractTest() {
  const fsSync = require('fs')
  const pathMod = require('path')
  const root = pathMod.join(__dirname, '..')
  const read = (rel) => fsSync.readFileSync(pathMod.join(root, rel), 'utf8')

  // 主进程：双 provider query 入口拼装（剥旧标签 + 重拼最新名，幂等）
  for (const [file, fn] of [
    ['packages/agent/electron/codexAgent.js', 'handleCodexAgentQuery'],
    ['packages/agent/electron/claudeAgent.js', 'handleClaudeAgentQuery'],
  ]) {
    const src = read(file)
    const fnIdx = src.indexOf('async function ' + fn)
    assert.ok(fnIdx > 0, file + ' must define ' + fn)
    const head = src.slice(fnIdx, fnIdx + 1600)
    assert.match(head, /sessionName/, fn + ' must destructure sessionName')
    assert.match(head, /wrapMindcraftSessionName\(sessionName\)/, fn + ' must prepend the session-name tag')
    assert.match(head, /replace\(\/\^<mindcraft_session_name>/, fn + ' must strip stale tag first (idempotent)')
  }

  // 渲染端：双 provider 发送 payload 携带 sessionName（UI 显示名）
  // CodeX 经 shellAdapters 的 codexShellAgentQuery 桥补齐 payload。
  for (const file of [
    'packages/agent/src/components/codeX/shellAdapters.mjs',
    'packages/agent/src/components/claudeCode/shellAdapters.mjs',
  ]) {
    const src = read(file)
    assert.match(src, /sessionName:\s*typeof tab\.name === 'string' \? tab\.name : ''/, file + ' payload must carry sessionName')
  }

  // 历史读回：双 provider 从展示层剥掉标签
  const codexSrc = read('packages/agent/electron/codexAgent.js')
  assert.match(codexSrc, /extractMindcraftSessionName\(text\)/, 'codex history read must detect the tag')
  assert.match(codexSrc, /displayContent = row\.payload\.content\.map/, 'codex history read must strip tag from content blocks')
  const claudeSrc = read('packages/agent/electron/claudeAgent.js')
  assert.match(claudeSrc, /stripTag\(msgData\.content\)/, 'claude history read must strip the tag')
}

function run() {
  runClaudeTailCustomTitleTest()
  runCodexTailCustomTitleTest()
  runCodexInstructionOnlyTitleStrippedTest()
  runCodexExecModeTitleFromResponseItemTest()
  runCodexExecModeInstructionOnlyTest()
  runCodexExecModeAllInjectedFallsBackTest()
  runCodexFallbackTitleDistinguishesNearbyUuidV7SessionsTest()
  runClaudeInstructionOnlyTitleStrippedTest()
  runSessionNameTagRoundTripTest()
  runCodexSessionNamePriorityTest()
  runClaudeSessionNamePriorityTest()
  runSessionNameWiringContractTest()
  console.log('session-title-utils tests passed')
}

run()
