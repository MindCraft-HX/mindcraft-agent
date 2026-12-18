import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { EventEmitter } from 'node:events'

import {
  HIDDEN_SLASH_COMMANDS,
  applyMentionAtCaret,
  extractMentionQuery,
  filterFilePaths,
  filterSlashSuggestions,
  insertAtCaret,
  normalizeSlashCommands,
  slashQuery,
  toRelativeFilePaths,
} from '../packages/agent/src/components/agentCommon/utils/composerAssist.mjs'
import { useComposerAssist } from '../packages/agent/src/components/agentCommon/composables/useComposerAssist.js'
import { antigravityPanelProfile } from '../packages/agent/src/components/antigravity/panelProfile.mjs'
import { codeBuddyPanelProfile } from '../packages/agent/src/components/codeBuddy/panelProfile.mjs'
import { normalizeAcpCapabilities } from '../packages/agent/src/components/antigravity/utils/acpRuntime.mjs'
import { buildPersistableCodebuddyChat } from '../packages/agent/src/components/codeBuddy/utils/codebuddyRuntimeState.mjs'

const require = createRequire(import.meta.url)
const { AntigravityAcpTransport } = require('../packages/agent/electron/antigravity/acpTransport')
const { createCodebuddyStreamTransformer } = require('../packages/agent/electron/codebuddy/streamTransform')

const AGENT_COMMON = 'packages/agent/src/components/agentCommon'
const SHELL = `${AGENT_COMMON}/components/CliAgentPanelShell.vue`
const read = file => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')

// ── 纯函数：命令清单与 `@` 引用 ──

test('slash commands come only from the reported list; nothing is built in', () => {
  assert.deepEqual(normalizeSlashCommands([]), [])
  assert.deepEqual(normalizeSlashCommands(null), [])
  const list = normalizeSlashCommands([
    '/compact', 'goal',
    { name: 'plan', description: 'Plan mode', input: 'objective' },
    { command: '/review', desc: 'Review' },
    '/compact', '', '/CLEAR',
  ])
  // `/CLEAR` is dropped as well: the hidden set matches case-insensitively.
  assert.deepEqual(list.map(item => item.cmd), ['/compact', '/goal', '/plan', '/review'])
  assert.deepEqual(list[2], { cmd: '/plan', desc: 'Plan mode', input: 'objective' })
  assert.equal(list[3].desc, 'Review')
})

test('the hidden-command set is pure data: the default hides session-level commands and callers can override it', () => {
  assert.deepEqual([...HIDDEN_SLASH_COMMANDS], ['clear', 'exit', 'quit'])
  assert.deepEqual(Object.isFrozen(HIDDEN_SLASH_COMMANDS), true)
  assert.deepEqual(normalizeSlashCommands(['/clear', '/exit', '/quit', '/compact']).map(item => item.cmd), ['/compact'])
  assert.deepEqual(normalizeSlashCommands(['/clear', '/exit'], { hide: [] }).map(item => item.cmd), ['/clear', '/exit'])
  assert.deepEqual(normalizeSlashCommands(['/compact', '/goal'], { hide: ['goal'] }).map(item => item.cmd), ['/compact'])
})

test('slash suggestions appear only while the whole input is one /word', () => {
  const commands = normalizeSlashCommands(['/compact', '/goal', '/plan'])
  assert.equal(slashQuery('/'), '/')
  assert.equal(slashQuery('/compact done'), '')
  assert.equal(slashQuery('hello /c'), '')
  assert.deepEqual(filterSlashSuggestions(commands, '/'), commands)
  assert.deepEqual(filterSlashSuggestions(commands, '/co').map(item => item.cmd), ['/compact'])
  assert.deepEqual(filterSlashSuggestions(commands, '/compact done'), [])
  assert.deepEqual(filterSlashSuggestions(commands, 'hello /c'), [])
  assert.deepEqual(filterSlashSuggestions(commands, ''), [])
})

test('mention query: @ at line start or after whitespace, up to the caret', () => {
  assert.equal(extractMentionQuery('@src/a', 6), 'src/a')
  assert.equal(extractMentionQuery('see @src', 8), 'src')
  assert.equal(extractMentionQuery('see @', 5), '')
  assert.equal(extractMentionQuery('see @src/a then', 8), 'src', 'the query ends at the caret')
  assert.equal(extractMentionQuery('see @src/a then', 9), 'src/')
  assert.equal(extractMentionQuery('mail@example.com', 17), null)
  assert.equal(extractMentionQuery('see @a@b', 8), null)
  assert.equal(extractMentionQuery('no mention here', 15), null)
})

test('applying a mention replaces the @query at the caret; folders drill in, files close the popup', () => {
  const file = applyMentionAtCaret('read @no later', 8, 'notes/todo.md')
  assert.equal(file.text, 'read @notes/todo.md later')
  assert.equal(file.text.slice(0, file.caret), 'read @notes/todo.md')
  assert.equal(file.text.slice(file.caret), ' later')
  assert.equal(file.dir, false)

  const dir = applyMentionAtCaret('read @no', 8, 'notes/')
  assert.equal(dir.text, 'read @notes/')
  assert.equal(dir.caret, dir.text.length)
  assert.equal(dir.dir, true)
  assert.equal(dir.dirQuery, 'notes/')

  assert.equal(applyMentionAtCaret('no mention here', 15, 'a.txt'), null)
  assert.equal(applyMentionAtCaret('@a', 2, ''), null)
})

test('caret insertion and file path helpers', () => {
  assert.deepEqual(insertAtCaret('ab', 1, 1, '@'), { text: 'a@b', caret: 2 })
  assert.deepEqual(insertAtCaret('ab', 1, 2, 'cd'), { text: 'acd', caret: 3 }, 'a selection is replaced')
  assert.deepEqual(insertAtCaret('ab', undefined, undefined, '!'), { text: 'ab!', caret: 3 })
  assert.deepEqual(toRelativeFilePaths(['src\\a.ts', 'D:\\project\\docs\\x.md', 'D:/project/readme.md', ''], 'D:\\project\\'), ['src/a.ts', 'docs/x.md', 'readme.md'])
  assert.deepEqual(toRelativeFilePaths('not-a-list', '/p'), [])
  assert.deepEqual(filterFilePaths(['src/a.ts', 'src/b.ts', 'docs/a.md'], 'SRC/', 20), ['src/a.ts', 'src/b.ts'])
  assert.deepEqual(filterFilePaths(['a', 'b', 'c'], '', 2), ['a', 'b'])
  assert.deepEqual(filterFilePaths(['a'], 'zzz'), [])
})

// ── 输入框状态：useComposerAssist ──

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function setupAssist({ commands = [], cwd = '/project', canAssist = true, searchResult = {} } = {}) {
  const state = { text: '', caret: 0, searches: [] }
  const previousWindow = globalThis.window
  globalThis.window = {
    electronAPI: {
      localSearchFiles: async payload => {
        state.searches.push(payload)
        return { ok: true, ...searchResult }
      },
    },
  }
  const assist = useComposerAssist({
    commands: () => commands,
    getText: () => state.text,
    setText: (text, caret) => { state.text = text; state.caret = caret },
    getCaret: () => state.caret,
    getCwd: () => cwd,
    canAssist: () => canAssist,
  })
  const type = (text, caret = text.length) => {
    state.text = text
    state.caret = caret
    assist.onInput({ target: { selectionStart: caret } })
  }
  const restore = () => {
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
  return { assist, state, type, restore }
}

function keyEvent(key, extra = {}) {
  return { key, shiftKey: false, prevented: false, preventDefault() { this.prevented = true }, ...extra }
}

test('composer assist: the slash menu lists only reported commands; Enter applies and is consumed', () => {
  const { assist, state, type, restore } = setupAssist({ commands: normalizeSlashCommands(['/compact', '/goal']) })
  try {
    type('/')
    assert.deepEqual(assist.slashSuggestions.value.map(item => item.cmd), ['/compact', '/goal'])
    type('/co')
    assert.deepEqual(assist.slashSuggestions.value.map(item => item.cmd), ['/compact'])
    const down = keyEvent('ArrowDown')
    assert.equal(assist.onKeydown(down), true)
    assert.equal(down.prevented, true)
    const enter = keyEvent('Enter')
    assert.equal(assist.onKeydown(enter), true)
    assert.equal(enter.prevented, true)
    assert.equal(state.text, '/compact ')
    assert.equal(state.caret, '/compact '.length)
    assert.deepEqual(assist.slashSuggestions.value, [])
    // No popup open: keys are left to the panel (history, send).
    assert.equal(assist.onKeydown(keyEvent('Enter')), false)
    assert.equal(assist.onKeydown(keyEvent('ArrowUp')), false)
  } finally {
    restore()
  }
})

test('composer assist: without a reported list there is no slash menu at all', () => {
  const { assist, state, type, restore } = setupAssist({ commands: [] })
  try {
    type('/')
    assert.deepEqual(assist.slashSuggestions.value, [])
    assert.equal(assist.onKeydown(keyEvent('Enter')), false)
    assist.triggerSlash()
    assert.equal(state.text, '/')
    assert.deepEqual(assist.slashSuggestions.value, [])
  } finally {
    restore()
  }
})

test('composer assist: @ lists project files from localSearchFiles; folders drill in, files close the popup', async () => {
  const { assist, state, type, restore } = setupAssist({
    searchResult: { suggestions: ['src/', 'notes/'], files: ['src/a.ts', 'src/b.ts', 'notes/todo.md'] },
  })
  try {
    type('@')
    await sleep(220)
    assert.deepEqual(assist.mentionSuggestions.value, ['src/', 'notes/'])
    assert.equal(state.searches[0].cwd, '/project')
    assert.equal(state.searches[0].query, '')

    state.caret = state.text.length
    assist.applyMention('src/')
    assert.equal(state.text, '@src/')
    await sleep(20)
    assert.equal(state.searches.at(-1).query, 'src/')
    assert.equal(assist.mentionSuggestions.value.length, 2, 'popup stays open inside the folder')

    state.caret = state.text.length
    assist.applyMention('src/a.ts')
    assert.equal(state.text, '@src/a.ts')
    assert.equal(state.caret, state.text.length)
    assert.deepEqual(assist.mentionSuggestions.value, [])

    // Text without an @query closes the popup; Escape closes it too.
    type('see @sr')
    await sleep(220)
    assert.equal(assist.mentionSuggestions.value.length, 2)
    const escape = keyEvent('Escape')
    assert.equal(assist.onKeydown(escape), true)
    assert.deepEqual(assist.mentionSuggestions.value, [])
    type('see sr')
    await sleep(220)
    assert.deepEqual(assist.mentionSuggestions.value, [])
  } finally {
    restore()
  }
})

test('composer assist: flat mode searches the whole file list; mention keys take precedence over slash keys', async () => {
  const { assist, state, restore } = setupAssist({
    commands: normalizeSlashCommands(['/compact']),
    searchResult: { suggestions: ['src/'], files: ['src/a.ts', 'docs/a.md', 'readme.md'] },
  })
  try {
    assist.toggleMentionFlatMode()
    assert.equal(assist.mentionFlatMode.value, true)
    state.text = '@src/'
    state.caret = 5
    assist.onInput({ target: { selectionStart: 5 } })
    await sleep(220)
    assert.equal(state.searches.at(-1).fileEnumLimit > 0, true, 'flat mode enumerates the project files once')
    assert.deepEqual(assist.mentionSuggestions.value, ['src/a.ts'])

    state.text = '@'
    state.caret = 1
    assist.onInput({ target: { selectionStart: 1 } })
    await sleep(220)
    assert.deepEqual(assist.mentionSuggestions.value, ['src/a.ts', 'docs/a.md', 'readme.md'])
    const down = keyEvent('ArrowDown')
    assert.equal(assist.onKeydown(down), true)
    assert.equal(assist.mentionIdx.value, 1)
    assert.equal(assist.onKeydown(keyEvent('Tab')), true)
    assert.equal(state.text, '@docs/a.md')
  } finally {
    restore()
  }
})

test('composer assist: the @ button inserts the query at the caret and needs an unlocked, idle session', async () => {
  const locked = setupAssist({ canAssist: false, searchResult: { suggestions: ['src/'] } })
  try {
    locked.state.text = 'read'
    locked.state.caret = 4
    locked.assist.triggerMention()
    assert.equal(locked.state.text, 'read @')
    await sleep(220)
    assert.deepEqual(locked.assist.mentionSuggestions.value, [], 'a locked session never searches files')
  } finally {
    locked.restore()
  }
  const idle = setupAssist({ searchResult: { suggestions: ['src/'] } })
  try {
    idle.state.text = 'see '
    idle.state.caret = 4
    idle.assist.triggerMention()
    assert.equal(idle.state.text, 'see @')
    await sleep(220)
    assert.deepEqual(idle.assist.mentionSuggestions.value, ['src/'])
  } finally {
    idle.restore()
  }
})

// ── 面板：清单从哪里来 ──

test('Antigravity: slash commands come from the session capabilities or the read-only capability probe', async () => {
  const tab = { _sessionCapabilities: { availableCommands: [{ name: 'goal', description: 'Set a goal', input: 'objective' }] } }
  assert.deepEqual(antigravityPanelProfile.getSessionSlashCommands({ tab }).map(item => item.cmd), ['/goal'])
  assert.deepEqual(antigravityPanelProfile.getSessionSlashCommands({ tab: {} }), [])
  assert.deepEqual(antigravityPanelProfile.getSessionSlashCommands({ tab: null }), [])

  const calls = []
  const list = await antigravityPanelProfile.loadSlashCommands({
    cwd: '/workspace',
    tab: { sessionId: 'chat-1', cliSessionId: 'cli-1' },
    invoke: async (name, payload) => {
      calls.push([name, payload])
      return { ok: true, availableCommands: [{ name: 'goal' }, { name: 'clear' }] }
    },
  })
  assert.deepEqual(calls, [['getSessionCapabilities', { cwd: '/workspace', sessionId: 'chat-1', cliSessionId: 'cli-1' }]])
  assert.deepEqual(list.map(item => item.cmd), ['/goal'])
  assert.deepEqual(await antigravityPanelProfile.loadSlashCommands({ cwd: '/workspace', tab: {}, invoke: async () => ({ ok: false }) }), [])
})

test('WorkBuddy: slash commands come from each turn\'s init message; there is no probe', () => {
  const tab = { _slashCommands: [{ name: 'compact' }, { name: 'clear' }, { name: 'goal', description: 'Set a goal' }] }
  assert.deepEqual(codeBuddyPanelProfile.getSessionSlashCommands({ tab }), [
    { cmd: '/compact', desc: '', input: '' },
    { cmd: '/goal', desc: 'Set a goal', input: '' },
  ])
  assert.deepEqual(codeBuddyPanelProfile.getSessionSlashCommands({ tab: {} }), [])
  assert.equal(codeBuddyPanelProfile.loadSlashCommands, undefined)
  // The list is session memory only: it is never persisted with the chat.
  const persisted = buildPersistableCodebuddyChat({ id: 'c1', sessionId: 's1', messages: [], _slashCommands: tab._slashCommands })
  assert.equal('_slashCommands' in persisted, false)
})

test('ACP capabilities keep the reported command list and never invent one', () => {
  const reported = [{ name: 'goal', description: 'Set a goal' }]
  assert.equal(normalizeAcpCapabilities({ availableCommands: reported }).availableCommands, reported)
  assert.deepEqual(normalizeAcpCapabilities({}).availableCommands, [])
  assert.deepEqual(normalizeAcpCapabilities({ availableCommands: 'nope' }).availableCommands, [])
})

// ── 主进程：AGY 的 ACP 传输与 WorkBuddy 的启动消息 ──

function fakeAcpClient() {
  class FakeClient extends EventEmitter {
    constructor() {
      super()
      this.connection = Object.assign(new EventEmitter(), {
        child: { stderr: new EventEmitter() },
        terminate() { return true },
      })
      this.permission = { cancelAll: () => 0 }
    }
    async initialize() { return { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true } } } }
    async authenticate() { return {} }
    async newSession() { return { sessionId: '11111111-1111-4111-8111-111111111111' } }
    getSessionState() { return {} }
    async close() { this.connection.emit('close', {}) }
  }
  return new FakeClient()
}

function transportWith(client) {
  return new AntigravityAcpTransport({
    executablePath: '/agy',
    runtime: { apiKey: 'test-key', baseUrl: 'https://proxy.invalid/antigravity' },
    clientFactory: () => client,
  })
}

test('ACP transport: available commands are whatever the CLI reports, empty until it reports', async () => {
  const client = fakeAcpClient()
  const transport = transportWith(client)
  const started = await transport.start({ cwd: '/workspace', readiness: { ready: true } })
  assert.deepEqual(transport.getCapabilities().availableCommands, [], 'nothing is fabricated before the CLI reports')

  const waiting = transport.waitForAvailableCommands(2000)
  client.emit('sessionUpdate', {
    sessionId: started.sessionId,
    update: { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'goal', description: 'Set a goal', input: 'objective' }] },
  })
  assert.deepEqual((await waiting).map(item => item.name), ['goal'])
  assert.deepEqual(transport.getCapabilities().availableCommands.map(item => item.name), ['goal'])

  client.emit('sessionUpdate', { sessionId: started.sessionId, update: { sessionUpdate: 'agent_message_chunk' } })
  assert.deepEqual(transport.getCapabilities().availableCommands.map(item => item.name), ['goal'], 'other updates leave the list alone')

  client.emit('sessionUpdate', { sessionId: started.sessionId, update: { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'plan' }] } })
  assert.deepEqual(transport.getCapabilities().availableCommands.map(item => item.name), ['plan'], 'a later report replaces the list')
  assert.deepEqual(await transport.waitForAvailableCommands(50), [{ name: 'plan' }], 'once reported, the known list resolves immediately')
  await transport.close()

  const silent = transportWith(fakeAcpClient())
  await silent.start({ cwd: '/workspace', readiness: { ready: true } })
  assert.deepEqual(await silent.waitForAvailableCommands(20), [], 'a CLI that never reports resolves with an empty list')
  await silent.close()
})

test('main process: AGY forwards the reported list in init and waits for it in the capability probe; WorkBuddy forwards slash_commands', () => {
  const agent = read('packages/agent/electron/antigravityAgent.js')
  assert.match(agent, /availableCommands: capabilities\.availableCommands \|\| \[\],/)
  assert.match(agent, /await transport\.waitForAvailableCommands\(\)/)

  const events = []
  const transformer = createCodebuddyStreamTransformer({ onEvent: msg => events.push(msg), onMetrics() {} })
  transformer.write({
    type: 'system', subtype: 'init', session_id: 's1', model: 'm',
    slash_commands: ['/compact', 'goal', { name: 'review', description: 'Review' }, '/clear', '/exit', '', '/compact'],
  })
  transformer.write({ type: 'system', subtype: 'init', session_id: 's2', model: 'm' })
  // The main process passes the CLI's list through unchanged; which commands enter the menu is renderer-side data.
  assert.deepEqual(events[0].slashCommands, [
    { name: 'compact', description: '' },
    { name: 'goal', description: '' },
    { name: 'review', description: 'Review' },
    { name: 'clear', description: '' },
    { name: 'exit', description: '' },
  ])
  assert.deepEqual(events[1].slashCommands, [])
})

test('stream adapters: a capabilities update merges into the session; the WorkBuddy init keeps its list in memory', () => {
  const antigravity = read('packages/agent/src/components/antigravity/composables/useAntigravityAgentStream.js')
  assert.match(antigravity, /msg\.subtype === 'capabilities'[\s\S]{0,400}availableCommands: msg\.availableCommands/)
  const codebuddy = read('packages/agent/src/components/codeBuddy/composables/useCodebuddyAgentStream.js')
  assert.match(codebuddy, /if \(Array\.isArray\(msg\.slashCommands\)\) tab\._slashCommands = msg\.slashCommands/)
})

// ── 共用壳子的接线（源码断言）──

test('shared shell: @ and / match the Claude Code / Codex toolbar; the / button only exists with a reported list', () => {
  const shell = read(SHELL)
  assert.match(shell, /data-testid="composer-mention"[^>]*:title="\$t\('agent\.refFile'\)" @click="triggerMention"/)
  assert.match(shell, /v-if="slashCommands\.length"[^>]*data-testid="composer-slash"[^>]*:title="\$t\('agent\.command'\)" @click="triggerSlash"/)
  assert.match(shell, /@input="onComposerInput"/)
  assert.match(shell, /@compositionend="onComposerCompositionEnd"/)
  assert.match(shell, /if \(onComposerAssistKeydown\(e\)\) return/, 'suggestions take the keys before history')
  assert.match(shell, /profile\.getSessionSlashCommands\?\.\(\{ tab: activeTab\.value \}\)/)
  assert.match(shell, /if \(!profile\.loadSlashCommands\) return/)
  assert.match(shell, /if \(!canProbeCapabilities\.value\) return/, 'account mode is never probed for commands')
  assert.match(shell, /<ComposerSlashPopup[\s\S]{0,200}@apply="applySlash"/)
  assert.match(shell, /<ComposerMentionPopup[\s\S]{0,300}@toggleFlatMode="toggleMentionFlatMode"/)
  // No command literal is typed anywhere in the shared composer: the menu is the CLI's list or nothing.
  for (const file of [
    SHELL,
    `${AGENT_COMMON}/components/ComposerSlashPopup.vue`,
    `${AGENT_COMMON}/components/ComposerMentionPopup.vue`,
    `${AGENT_COMMON}/composables/useComposerAssist.js`,
  ]) {
    assert.doesNotMatch(read(file), /['"`]\/(?:compact|clear|model|help|goal|plan|review)['"`]/, file)
  }
})
