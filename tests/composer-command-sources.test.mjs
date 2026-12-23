import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { computed, ref } from 'vue'

import {
  findUnsupportedCommand,
  isHiddenSlashCommand,
  mergeSlashCommands,
  normalizeCommandName,
  normalizeDispatchResult,
  parseSlashInput,
} from '../packages/agent/src/components/agentCommon/utils/slashCommandSources.mjs'
import { useComposerCommands } from '../packages/agent/src/components/agentCommon/composables/useComposerCommands.js'
import { useComposerAssist } from '../packages/agent/src/components/agentCommon/composables/useComposerAssist.js'
import { useSessionInstruction } from '../packages/agent/src/components/agentCommon/composables/useSessionInstruction.js'

const read = file => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
const AGENT_COMMON = 'packages/agent/src/components/agentCommon'

// ── 纯函数：命令名、解析、合并与分派结果 ──

test('normalizeCommandName strips whitespace and leading slashes only', () => {
  assert.equal(normalizeCommandName('/memory'), 'memory')
  assert.equal(normalizeCommandName('  ///model:lite  '), 'model:lite')
  assert.equal(normalizeCommandName('  Review '), 'Review')
  assert.equal(normalizeCommandName(null), '')
  assert.equal(normalizeCommandName(undefined), '')
})

test('parseSlashInput splits the command, argument tokens and the raw remainder', () => {
  assert.deepEqual(parseSlashInput('/review'), {
    cmd: '/review', name: 'review', args: [], rest: '', text: '/review',
  })
  assert.deepEqual(parseSlashInput('  /review  fix the bug  please '), {
    cmd: '/review',
    name: 'review',
    args: ['fix', 'the', 'bug', 'please'],
    rest: 'fix the bug  please',
    text: '/review  fix the bug  please',
  })
  assert.deepEqual(parseSlashInput('/model gpt-5.2-codex').args, ['gpt-5.2-codex'])
  assert.equal(parseSlashInput('/'), null)
  assert.equal(parseSlashInput('hello /model'), null)
  assert.equal(parseSlashInput(''), null)
  assert.equal(parseSlashInput(null), null)
})

test('mergeSlashCommands orders common → local → cli, dedups first-come and only filters CLI for hidden/unsupported', () => {
  const merged = mergeSlashCommands({
    common: [{ cmd: '/model', descKey: 'slashCmd.model', desc: 'Model', immediate: true }],
    local: [
      { cmd: '/memory', desc: 'Memory' },
      { cmd: '/model', desc: 'shadowed local model' },
      { cmd: '/review', desc: 'Local review' },
    ],
    cli: [
      { name: 'model', description: 'CLI model' },
      { name: 'model:lite', description: 'Lite' },
      { name: 'clear', description: 'Clear' },
      { name: 'exit', description: 'Exit' },
      { name: 'review', description: 'CLI review' },
      { name: 'goal', description: 'Set a goal', input: 'objective' },
      '/exit',
      { command: '/compact', desc: 'Compact' },
    ],
    hidden: ['compact'],
    unsupported: [{ cmd: '/model:lite', messageKey: 'agent.commandUnsupported' }],
  })
  assert.deepEqual(merged.map(item => item.cmd), ['/model', '/memory', '/review', '/goal'])
  assert.equal(merged[0].source, 'common')
  assert.equal(merged[0].immediate, true)
  assert.equal(merged[0].descKey, 'slashCmd.model')
  assert.equal(merged[1].source, 'local')
  assert.equal(merged[2].source, 'local', 'local beats CLI for the same command name')
  assert.equal(merged[2].desc, 'Local review')
  assert.equal(merged[3].source, 'cli')
  assert.deepEqual(merged[3], { cmd: '/goal', desc: 'Set a goal', input: 'objective', source: 'cli' })

  // 公共隐藏集合默认含 clear/exit/quit，CLI 同名被过滤；本地声明 ever 同名不受影响。
  const defaults = mergeSlashCommands({
    common: [],
    local: [],
    cli: ['/clear', '/exit', '/quit', '/status'],
  })
  assert.deepEqual(defaults.map(item => item.cmd), ['/status'])
  // CLI 来源接受字符串 / ACP 形状 / 自带斜杠变体，统一归一成 cmd 带 /。
  const acp = mergeSlashCommands({ cli: [{ name: 'plan', description: 'Plan mode', input: 'objective' }] })
  assert.deepEqual(acp, [{ cmd: '/plan', desc: 'Plan mode', input: 'objective', source: 'cli' }])
  // 参数不是数组时不报错。
  assert.deepEqual(mergeSlashCommands(null), [])
  assert.deepEqual(mergeSlashCommands({ cli: 'nope' }).map(item => item.cmd), [])
})

test('unsupported / hidden helpers match names case-insensitively and ignore leading slash', () => {
  const unsupported = [{ cmd: '/model:lite', messageKey: 'agent.commandUnsupported' }, { cmd: '/model:reasoning' }]
  assert.deepEqual(findUnsupportedCommand(unsupported, 'model:lite'), { cmd: '/model:lite', messageKey: 'agent.commandUnsupported' })
  assert.deepEqual(findUnsupportedCommand(unsupported, '/Model:Reasoning'), { cmd: '/model:reasoning', messageKey: 'agent.commandUnsupported' })
  assert.equal(findUnsupportedCommand(unsupported, 'model'), null)
  assert.equal(findUnsupportedCommand(null, 'model:lite'), null)

  assert.equal(isHiddenSlashCommand([], '/clear'), true)
  assert.equal(isHiddenSlashCommand([], 'exit'), true)
  assert.equal(isHiddenSlashCommand(['model'], '/MODEL'), true)
  assert.equal(isHiddenSlashCommand(['model'], '/status'), false)
  assert.equal(isHiddenSlashCommand([], ''), false)
})

test('normalizeDispatchResult accepts the four outcomes, treats null as unhandled and rejects malformed results', () => {
  assert.equal(normalizeDispatchResult(null), null)
  assert.equal(normalizeDispatchResult(undefined), null)
  assert.deepEqual(normalizeDispatchResult({ outcome: 'done' }), { outcome: 'done' })
  assert.deepEqual(
    normalizeDispatchResult({ outcome: 'done', toastKey: 'agent.commandUnsupported', toastParams: { cmd: '/x' }, message: 'text' }),
    { outcome: 'done', toastKey: 'agent.commandUnsupported', toastParams: { cmd: '/x' }, message: 'text' },
  )
  assert.deepEqual(normalizeDispatchResult({ outcome: 'passthrough' }), { outcome: 'passthrough' })
  assert.deepEqual(normalizeDispatchResult({ outcome: 'passthrough', text: '/rewritten' }), { outcome: 'passthrough', text: '/rewritten' })
  assert.deepEqual(normalizeDispatchResult({ outcome: 'inject', prompt: 'INIT' }), { outcome: 'inject', prompt: 'INIT' })
  const handler = async () => 'PROMPT'
  assert.deepEqual(normalizeDispatchResult({ outcome: 'inject_async', handler }), { outcome: 'inject_async', handler })

  assert.throws(() => normalizeDispatchResult('done'), /Invalid command result/)
  assert.throws(() => normalizeDispatchResult({ outcome: 'nope' }), /Unknown command result outcome/)
  assert.throws(() => normalizeDispatchResult({ outcome: 'inject' }), /prompt/)
  assert.throws(() => normalizeDispatchResult({ outcome: 'inject_async', handler: 'x' }), /handler/)
})

// ── useComposerCommands：合并与分派 ──

function setupCommands({
  profile = {},
  cli = [],
  t = key => key,
  openModelPalette = () => {},
  message,
} = {}) {
  const commands = useComposerCommands({
    profile,
    getCliCommands: () => cli,
    getActiveTab: () => ({ id: 'tab-1', sessionId: 's1' }),
    getActiveProject: () => ({ cwd: '/project' }),
    openModelPalette,
    invoke: async () => ({}),
    message,
    t,
    saveHistory: () => {},
    getCtx: () => ({ defaults: { model: 'm' } }),
  })
  return commands
}

test('useComposerCommands: common /model is always first and opens the palette without ever passing through', async () => {
  const opened = []
  const { mergedCommands, execute } = setupCommands({
    profile: { commands: { local: [], hidden: ['model'], unsupported: [] } },
    cli: [{ name: 'status', description: 'Status' }],
    openModelPalette: ctx => { opened.push(ctx) },
  })
  assert.equal(mergedCommands.value[0].cmd, '/model')
  assert.equal(mergedCommands.value[0].descKey, 'slashCmd.model')
  assert.equal(mergedCommands.value[0].desc, 'slashCmd.model', 'descKey resolved through t')
  assert.equal(mergedCommands.value[0].immediate, true)
  assert.equal(mergedCommands.value[0].source, 'common')
  assert.deepEqual(mergedCommands.value.map(item => item.cmd), ['/model', '/btw', '/status'], 'hidden applies to CLI only, even if listed')

  for (const input of ['/model', '  /model gpt-5 ', '/MODEL']) {
    assert.deepEqual(await execute(input), { outcome: 'done' }, input)
  }
  assert.equal(opened.length, 3)
  assert.equal(opened[0].defaults.model, 'm', 'ctx from getCtx reaches openModelPalette')
  assert.equal(opened[0].tab.sessionId, 's1')
})

test('useComposerCommands: local commands may declare descKey; resolved through t and kept after common before CLI', () => {
  const { mergedCommands } = setupCommands({
    profile: {
      commands: {
        local: [
          { cmd: '/memory', descKey: 'slashCmd.memory' },
          { cmd: '/plugins', descKey: 'slashCmd.plugins', input: '[name]' },
        ],
      },
    },
    cli: [{ cmd: '/memory', desc: 'CLI memory' }, { cmd: '/goal', desc: 'Goal' }],
    t: (key, params) => params ? `${key}:${JSON.stringify(params)}` : `T:${key}`,
  })
  assert.deepEqual(mergedCommands.value.map(item => item.cmd), ['/model', '/btw', '/memory', '/plugins', '/goal'])
  assert.equal(mergedCommands.value[0].desc, 'T:slashCmd.model')
  assert.equal(mergedCommands.value[1].desc, 'T:slashCmd.btw')
  assert.equal(mergedCommands.value[1].source, 'common')
  assert.equal(mergedCommands.value[2].desc, 'T:slashCmd.memory')
  assert.equal(mergedCommands.value[2].source, 'local')
  assert.equal(mergedCommands.value[3].desc, 'T:slashCmd.plugins')
  assert.equal(mergedCommands.value[3].input, '[name]')
})

test('useComposerCommands: mergedCommands reacts to a ref-backed CLI list', () => {
  const cli = ref([{ cmd: '/status', desc: 'Status' }])
  const commands = useComposerCommands({
    profile: { commands: { local: [{ cmd: '/new', desc: 'New' }] } },
    getCliCommands: computed(() => cli.value),
    t: key => key,
  })
  assert.deepEqual(commands.mergedCommands.value.map(item => item.cmd), ['/model', '/btw', '/new', '/status'])
  cli.value = [{ cmd: '/goal', desc: 'Goal' }]
  assert.deepEqual(commands.mergedCommands.value.map(item => item.cmd), ['/model', '/btw', '/new', '/goal'])
})

test('useComposerCommands: hidden and unsupported commands are intercepted locally; plain CLI commands pass through', async () => {
  const { execute, isLocalCommand } = setupCommands({
    profile: {
      commands: {
        local: [{ cmd: '/plugins', desc: 'Plugins' }],
        hidden: ['clear', 'model'],
        unsupported: [{ cmd: '/model:lite', messageKey: 'agent.commandUnsupported' }, { cmd: '/model:reasoning' }],
      },
    },
    cli: ['/model', '/model:lite', '/model:reasoning', '/goal'],
  })

  assert.deepEqual(await execute('/model:lite'), {
    outcome: 'done',
    toastKey: 'agent.commandUnsupported',
    toastParams: { cmd: '/model:lite' },
  })
  assert.deepEqual(await execute('  /MODEL:REASONING  now '), {
    outcome: 'done',
    toastKey: 'agent.commandUnsupported',
    toastParams: { cmd: '/MODEL:REASONING' },
  })
  assert.deepEqual(await execute('/clear'), {
    outcome: 'done',
    toastKey: 'agent.commandUnsupported',
    toastParams: { cmd: '/clear' },
  })
  assert.deepEqual(await execute('/exit'), {
    outcome: 'done',
    toastKey: 'agent.commandUnsupported',
    toastParams: { cmd: '/exit' },
  })
  assert.deepEqual(await execute('/goal build it'), { outcome: 'passthrough' })
  assert.deepEqual(await execute('hello'), { outcome: 'passthrough' })

  assert.equal(isLocalCommand('/model'), true)
  assert.equal(isLocalCommand('/plugins'), true)
  assert.equal(isLocalCommand('/model:lite'), true)
  assert.equal(isLocalCommand('/clear'), true)
  assert.equal(isLocalCommand('/goal'), false)
  assert.equal(isLocalCommand(''), false)
  // 没有声明 commands 的 profile：仍只有公共 /model、/btw 与默认隐藏集合。
  const bare = setupCommands({ profile: {}, cli: ['/goal', '/clear'] })
  assert.deepEqual(bare.mergedCommands.value.map(item => item.cmd), ['/model', '/btw', '/goal'])
  assert.equal(bare.isLocalCommand('/model'), true)
  assert.equal(bare.isLocalCommand('/exit'), true)
  assert.equal(bare.isLocalCommand('/goal'), false)
})

test('useComposerCommands: profile.commands.dispatch runs before unsupported/hidden and returns the four outcomes', async () => {
  const seen = []
  const dispatch = async (input, ctx) => {
    seen.push({ input, ctx })
    switch (input.cmd) {
      case '/done': return { outcome: 'done', toastKey: 'agent.commandUnsupported', toastParams: { cmd: input.cmd } }
      case '/inject': return { outcome: 'inject', prompt: 'INIT_PROMPT' }
      case '/inject_async': return { outcome: 'inject_async', handler: async () => 'REVIEW_PROMPT' }
      case '/rewrite': return { outcome: 'passthrough', text: '/rewritten' }
      case '/commands': return null
      default: return null
    }
  }
  const { execute, isLocalCommand } = setupCommands({
    profile: { commands: { dispatch, hidden: ['clear'], unsupported: [{ cmd: '/clear', messageKey: 'agent.commandUnsupported' }] } },
    openModelPalette: () => { throw new Error('should not open') },
  })
  // 分派返回 null 时继续走后续拦截：hidden/unsupported 生效。
  assert.deepEqual(await execute('/clear'), {
    outcome: 'done',
    toastKey: 'agent.commandUnsupported',
    toastParams: { cmd: '/clear' },
  })
  assert.equal(seen[0].input.cmd, '/clear')
  assert.equal(seen[0].input.rest, '')
  assert.equal(seen[0].ctx.profile.commands.dispatch, dispatch)
  assert.equal(isLocalCommand('/clear'), true)

  assert.deepEqual(await execute('/done now'), { outcome: 'done', toastKey: 'agent.commandUnsupported', toastParams: { cmd: '/done' } })
  assert.equal(seen.at(-1).input.rest, 'now')
  assert.equal(seen.at(-1).input.args[0], 'now')
  assert.deepEqual(await execute('/inject'), { outcome: 'inject', prompt: 'INIT_PROMPT' })
  const asyncResult = await execute('/inject_async')
  assert.equal(asyncResult.outcome, 'inject_async')
  assert.equal(await asyncResult.handler(), 'REVIEW_PROMPT')
  assert.deepEqual(await execute('/rewrite'), { outcome: 'passthrough', text: '/rewritten' })
  assert.deepEqual(await execute('/unknown'), { outcome: 'passthrough' })

  // /model 永远先于 dispatch，不会进入 profile 分派。
  const before = seen.length
  assert.deepEqual(await execute('/model gpt-5'), { outcome: 'done' })
  assert.equal(seen.length, before, 'dispatch is not called for /model')
})

test('useComposerCommands: dispatch errors become done + toast and never leak the error text to the CLI', async () => {
  const toasts = []
  const profile = {
    commands: {
      dispatch: async () => { throw new Error('boom') },
    },
  }
  const withToast = setupCommands({ profile, message: payload => toasts.push(payload) })
  assert.deepEqual(await withToast.execute('/anything'), { outcome: 'done' })
  assert.deepEqual(toasts, [{ type: 'error', message: 'boom' }])

  const withoutToast = setupCommands({ profile })
  const result = await withoutToast.execute('/anything')
  assert.equal(result.outcome, 'done')
  assert.equal(result.message, 'boom')
  assert.equal('prompt' in result, false)

  // dispatch 返回畸形结果同样按错误处理。
  const malformedToasts = []
  const malformed = setupCommands({
    profile: { commands: { dispatch: () => ({ outcome: 'bogus' }) } },
    message: payload => malformedToasts.push(payload),
  })
  assert.deepEqual(await malformed.execute('/x'), { outcome: 'done' })
  assert.equal(malformedToasts.length, 1)
  assert.match(malformedToasts[0].message, /Unknown command result outcome/)
})

// ── useComposerAssist 与合并清单配合 ──

test('useComposerAssist: merged list drives the slash menu; immediate commands call back without inserting text', () => {
  const profile = {
    commands: {
      local: [{ cmd: '/memory', descKey: 'slashCmd.memory' }],
    },
  }
  const commands = useComposerCommands({
    profile,
    getCliCommands: () => [{ cmd: '/goal', desc: 'Goal' }],
    t: key => `T:${key}`,
  })
  const state = { text: '', caret: 0 }
  const immediate = []
  const previousWindow = globalThis.window
  globalThis.window = {}
  try {
    const assist = useComposerAssist({
      commands: commands.mergedCommands,
      getText: () => state.text,
      setText: (text, caret) => { state.text = text; state.caret = caret },
      getCaret: () => state.caret,
      getCwd: () => '',
      canAssist: () => true,
      onImmediateCommand: item => immediate.push(item),
    })
    state.text = '/'
    state.caret = 1
    assist.onInput({ target: { selectionStart: 1 } })
    assert.deepEqual(assist.slashSuggestions.value.map(item => item.cmd), ['/model', '/btw', '/memory', '/goal'])

    // 选中 /model：回调打开弹窗，不写入输入框。
    assist.applySlash(assist.slashSuggestions.value[0])
    assert.equal(immediate.length, 1)
    assert.equal(immediate[0].cmd, '/model')
    assert.equal(state.text, '/')
    assert.deepEqual(assist.slashSuggestions.value, [])

    // 其他本地命令照常插入 `/cmd `。
    assist.applySlash(commands.mergedCommands.value[2])
    assert.equal(state.text, '/memory ')
    assert.equal(state.caret, '/memory '.length)

    // 未提供 onImmediateCommand：退化为插入 /model ，由发送时的 execute 打开弹窗。
    state.text = ''
    state.caret = 0
    const plain = useComposerAssist({
      commands: commands.mergedCommands.value,
      getText: () => state.text,
      setText: (text, caret) => { state.text = text; state.caret = caret },
      getCaret: () => state.caret,
      getCwd: () => '',
      canAssist: () => true,
    })
    plain.applySlash(commands.mergedCommands.value[0])
    assert.equal(state.text, '/model ')
    assert.equal(state.caret, '/model '.length)
  } finally {
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
})

// ── useSessionInstruction ──

test('useSessionInstruction: refresh/load read through the injected bridge; disabled or empty content is null', async () => {
  let current = { enabled: true, content: 'follow the rules', description: 'd' }
  const getCalls = []
  const setCalls = []
  const tab = { sessionId: 'chat-1' }
  const si = useSessionInstruction({
    getActiveTab: () => tab,
    invoke: async (name, payload) => {
      if (name === 'getSessionInstruction') { getCalls.push(payload); return current }
      if (name === 'setSessionInstruction') { setCalls.push(payload); return { ok: true } }
      throw new Error(`unexpected ${name}`)
    },
    ipc: { getSessionInstruction: 'bridgeGet', setSessionInstruction: 'bridgeSet' },
  })

  assert.equal(await si.refreshActiveSessionInstructionState(), true)
  assert.equal(si.activeSessionInstructionEnabled.value, true)
  assert.deepEqual(getCalls, ['chat-1'])

  const loaded = await si.loadSessionInstructionForTab(tab)
  assert.equal(loaded.content, 'follow the rules')
  assert.equal(await si.loadSessionInstructionForTab({}), null, 'no sessionId → null')
  current = { enabled: false, content: 'follow the rules' }
  assert.equal(await si.loadSessionInstructionForTab(tab), null, 'disabled → null')
  current = { enabled: true, content: '   ' }
  assert.equal(await si.loadSessionInstructionForTab(tab), null, 'blank content → null')
})

test('useSessionInstruction: toggling merges the current record, writes through the bridge and refreshes', async () => {
  let stored = { enabled: false, content: 'x', description: 'keep me', attachments: [{ path: 'a' }] }
  const writes = []
  const si = useSessionInstruction({
    getActiveTab: () => ({ sessionId: 'chat-2' }),
    getInstruction: async () => stored,
    setInstruction: async payload => {
      writes.push(payload)
      stored = { ...payload.instruction }
      return { ok: true, instruction: stored }
    },
  })
  assert.equal(si.activeSessionInstructionEnabled.value, false)
  await si.setActiveSessionInstructionEnabled(true)
  assert.deepEqual(writes, [{
    chatKey: 'chat-2',
    instruction: { enabled: true, content: 'x', description: 'keep me', attachments: [{ path: 'a' }] },
  }])
  assert.equal(si.activeSessionInstructionEnabled.value, true)

  await si.setActiveSessionInstructionEnabled(false)
  assert.equal(writes[1].instruction.enabled, false)
  assert.equal(si.activeSessionInstructionEnabled.value, false)

  // 读取失败：状态归零，不抛错。
  const broken = useSessionInstruction({
    getActiveTab: () => ({ sessionId: 'chat-3' }),
    getInstruction: async () => { throw new Error('ipc') },
    setInstruction: async () => { throw new Error('ipc') },
  })
  si.activeSessionInstructionEnabled.value = true
  assert.equal(await broken.refreshActiveSessionInstructionState(), false)
  assert.equal(broken.activeSessionInstructionEnabled.value, false)
  await broken.setActiveSessionInstructionEnabled(true)
  assert.equal(broken.activeSessionInstructionEnabled.value, false)

  // 没有活动会话：不发请求，保持 false。
  const none = useSessionInstruction({ getActiveTab: () => null, getInstruction: async () => { throw new Error('should not be called') } })
  assert.equal(await none.refreshActiveSessionInstructionState(), false)
  assert.equal(await none.setActiveSessionInstructionEnabled(true), false)
  assert.equal(await none.loadSessionInstructionForTab(null), null)
})

test('useSessionInstruction: falls back to window.electronAPI when no invoke/ipc is supplied', async () => {
  const calls = []
  const previousWindow = globalThis.window
  globalThis.window = {
    electronAPI: {
      getSessionInstruction: async key => { calls.push(['get', key]); return { enabled: true, content: 'hi' } },
      setSessionInstruction: async payload => { calls.push(['set', payload.chatKey, payload.instruction.enabled]); return { ok: true } },
    },
  }
  try {
    const si = useSessionInstruction({ getActiveTab: () => ({ sessionId: 'chat-4' }) })
    await si.refreshActiveSessionInstructionState()
    assert.equal(si.activeSessionInstructionEnabled.value, true)
    await si.setActiveSessionInstructionEnabled(false)
    assert.deepEqual(calls, [
      ['get', 'chat-4'],
      ['get', 'chat-4'],
      ['set', 'chat-4', false],
      ['get', 'chat-4'],
    ])
  } finally {
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
})

// ── 公共件边界：A2 新文件不出现 provider 名字 ──

test('A2 shared composer files carry no provider names', () => {
  const files = [
    `${AGENT_COMMON}/components/ComposerPlusMenu.vue`,
    `${AGENT_COMMON}/components/ComposerSlashPopup.vue`,
    `${AGENT_COMMON}/components/ComposerMentionPopup.vue`,
    `${AGENT_COMMON}/composables/useComposerAssist.js`,
    `${AGENT_COMMON}/composables/useComposerCommands.js`,
    `${AGENT_COMMON}/composables/useSessionInstruction.js`,
    `${AGENT_COMMON}/utils/composerAssist.mjs`,
    `${AGENT_COMMON}/utils/slashCommandSources.mjs`,
  ]
  const names = /claude\s*code|codex|antigravity|workbuddy|codebuddy|claudecode|codebuddyagent/i
  const stripComments = source => source
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
  for (const file of files) {
    assert.doesNotMatch(stripComments(read(file)), names, file)
  }
})
