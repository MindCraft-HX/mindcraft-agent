import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { EventEmitter } from 'node:events'
import { computed, reactive, ref } from 'vue'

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
import { resolveComposerOptions, resolveEffortOptions } from '../packages/agent/src/components/agentCommon/components/cliAgentPanelProfile.mjs'
import { isConfigurationSendRejection } from '../packages/agent/src/components/agentCommon/components/cliAgentPanelProfile.mjs'
import { useComposerAssist } from '../packages/agent/src/components/agentCommon/composables/useComposerAssist.js'
import { antigravityPanelProfile } from '../packages/agent/src/components/antigravity/panelProfile.mjs'
import { codeBuddyPanelProfile } from '../packages/agent/src/components/codeBuddy/panelProfile.mjs'
import { normalizeAcpCapabilities } from '../packages/agent/src/components/antigravity/utils/acpRuntime.mjs'
import { buildPersistableCodebuddyChat } from '../packages/agent/src/components/codeBuddy/utils/codebuddyRuntimeState.mjs'
import { buildPersistableAntigravityChat } from '../packages/agent/src/components/antigravity/utils/runtimeState.mjs'
import {
  findTurnAuthFailure,
  isAuthFailureSystemHint,
  isAuthFailureText,
  isErrorShapedMessage,
} from '../packages/agent/src/components/agentCommon/utils/turnFailureModel.mjs'
import { useCodebuddyAgentStream } from '../packages/agent/src/components/codeBuddy/composables/useCodebuddyAgentStream.js'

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
    assert.equal(state.text, '/', 'triggerSlash never rewrites the text the user typed')
    assert.deepEqual(assist.slashSuggestions.value, [])
  } finally {
    restore()
  }
})

test('composer assist: clicking / or picking a command never overwrites an existing draft', () => {
  const { assist, state, restore } = setupAssist({
    commands: normalizeSlashCommands(['/model', '/compact', '/goal']),
  })
  const immediate = []
  // 额外带 immediate 回调的实例用来锁定 /model 走回调且原文不动。
  const state2 = { text: 'hello draft', caret: 11 }
  const previousWindow = globalThis.window
  const assist2 = useComposerAssist({
    commands: () => [
      { cmd: '/model', desc: '', input: '', immediate: true },
      ...normalizeSlashCommands(['/compact', '/goal']),
    ],
    getText: () => state2.text,
    setText: (text, caret) => { state2.text = text; state2.caret = caret },
    getCaret: () => state2.caret,
    getCwd: () => '/project',
    canAssist: () => true,
    onImmediateCommand: item => immediate.push(item),
  })
  try {
    // 有草稿时点 `/`：不替换成只含 `/` 的文本，也不丢草稿；菜单照常打开。
    state.text = 'hello draft'
    state.caret = state.text.length
    assist.triggerSlash()
    assert.equal(state.text, 'hello draft')
    assert.equal(state.caret, 11)
    assert.deepEqual(assist.slashSuggestions.value.map(item => item.cmd), ['/model', '/compact', '/goal'])

    // Esc 取消菜单：草稿原封不动。
    const esc = keyEvent('Escape')
    assert.equal(assist.onKeydown(esc), true)
    assert.deepEqual(assist.slashSuggestions.value, [])
    assert.equal(state.text, 'hello draft')

    // 选择普通命令：在光标处插入（必要时补空格），草稿保留。
    assist.applySlash({ cmd: '/compact' })
    assert.equal(state.text, 'hello draft /compact ')
    assert.equal(state.caret, state.text.length)

    // 已有 `/查询` 时按现有文本过滤，选择后只替换这个查询 token。
    state.text = 'hello /co'
    state.caret = state.text.length
    assist.triggerSlash()
    assert.deepEqual(assist.slashSuggestions.value.map(item => item.cmd), ['/compact'])
    assist.applySlash(assist.slashSuggestions.value[0])
    assert.equal(state.text, 'hello /compact ')
    assert.equal(state.caret, 'hello /compact '.length)

    // 光标在草稿中间：命令插入在光标处，前后原文都保留。
    state.text = 'before after'
    state.caret = 6
    assist.applySlash({ cmd: '/goal' })
    assert.equal(state.text, 'before /goal after')
    assert.equal(state.caret, 'before /goal'.length)

    // 有草稿时点 / 再选 /model：触发 immediate 回调，不覆盖、不清空草稿。
    state2.caret = state2.text.length
    assist2.triggerSlash()
    assert.equal(state2.text, 'hello draft')
    assert.deepEqual(assist2.slashSuggestions.value.map(item => item.cmd), ['/model', '/compact', '/goal'])
    assist2.applySlash(assist2.slashSuggestions.value[0])
    assert.deepEqual(immediate.map(item => item.cmd), ['/model'])
    assert.equal(state2.text, 'hello draft')
    assert.equal(state2.caret, 'hello draft'.length)
  } finally {
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
    restore()
  }
})

test('shared shell: selecting /model or cancelling the palette keeps the draft intact and resizes on input', () => {
  const shell = read(SHELL)
  const applySlash = shell.slice(shell.indexOf('function applySlash(item) {'), shell.indexOf('\nfunction onComposerInput('))
  assert.match(applySlash, /if \(bare === 'model'\)/)
  assert.match(applySlash, /void openModelPalette\(\)/)
  assert.doesNotMatch(applySlash, /inputText\.value\s*=\s*''/)
  assert.doesNotMatch(applySlash, /inputEl\.value\.value\s*=\s*''/)
  // 取消（cancel）只关闭弹窗，不碰输入框。
  const cancel = shell.slice(shell.indexOf('function onModelPaletteCancel() {'), shell.indexOf('\n}', shell.indexOf('function onModelPaletteCancel() {')) + 2)
  assert.match(cancel, /modelPaletteCtrl\.cancel\(\)/)
  assert.doesNotMatch(cancel, /inputText|inputEl/)
  // 键盘选中 immediate 命令同样只回调、不清空草稿。
  const assistBlock = shell.slice(shell.indexOf('} = useComposerAssist({'), shell.indexOf('function applySlash(item) {'))
  assert.match(assistBlock, /onImmediateCommand:/)
  assert.match(assistBlock, /clearComposerAssist\(\)/)
  assert.match(assistBlock, /void openModelPalette\(\)/)
  assert.doesNotMatch(assistBlock, /inputText\.value\s*=\s*''/)
})

test('shared shell: composer input, composition end and programmatic text changes schedule textarea resize', () => {
  const shell = read(SHELL)
  const inputBlock = shell.slice(shell.indexOf('function onComposerInput(event) {'), shell.indexOf('\nfunction triggerMention('))
  assert.match(inputBlock, /textareaAutosize\.scheduleResize\(\)/)
  const composeBlock = shell.slice(shell.indexOf('function onComposerCompositionEnd(event) {'), shell.indexOf('\nfunction onKeydown('))
  assert.match(composeBlock, /textareaAutosize\.scheduleResize\(\)/)
  const watcherStart = shell.indexOf('watch(inputText, () => {')
  const inputWatcher = shell.slice(watcherStart, shell.indexOf('const canSend = computed', watcherStart))
  assert.match(inputWatcher, /nextTick\(\(\) => textareaAutosize\.scheduleResize\(\)\)/)
  assert.match(shell, /@input="onComposerInput"/)
  assert.match(shell, /@compositionend="onComposerCompositionEnd"/)
})

test('useTextareaAutosize schedules rAF-coalesced resizes and clamps to maxHeight', async () => {
  const { useTextareaAutosize } = await import('../packages/agent/src/components/agentCommon/composables/useTextareaAutosize.js')
  const frames = []
  const previousRaf = globalThis.requestAnimationFrame
  const previousCancel = globalThis.cancelAnimationFrame
  globalThis.requestAnimationFrame = callback => { frames.push(callback); return frames.length }
  globalThis.cancelAnimationFrame = () => {}
  try {
    let api = null
    const { createSSRApp } = await import('vue')
    const { renderToString } = await import('vue/server-renderer')
    const app = createSSRApp({
      setup() {
        api = useTextareaAutosize({ maxHeight: 80 })
        return () => null
      },
    })
    await renderToString(app)
    const style = { height: '' }
    let scrollHeight = 120
    const el = { style, get scrollHeight() { return scrollHeight } }
    api.bindTextarea(el)
    assert.equal(style.height, '80px', 'existing draft is sized on bind and capped at maxHeight')

    scrollHeight = 46
    api.scheduleResize()
    api.scheduleResize()
    assert.equal(frames.length, 1, 'multiple calls inside one frame coalesce into one rAF')
    frames.shift()()
    assert.equal(style.height, '46px')

    api.resizeNow()
    assert.equal(style.height, '46px')
  } finally {
    if (previousRaf === undefined) delete globalThis.requestAnimationFrame
    else globalThis.requestAnimationFrame = previousRaf
    if (previousCancel === undefined) delete globalThis.cancelAnimationFrame
    else globalThis.cancelAnimationFrame = previousCancel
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

test('shared shell: account-ready capability probe is opt-in by profile and command probing stays API-only', () => {
  const shell = read(SHELL)
  assert.match(shell, /const canProbeAccountCapabilities = computed\(\(\) => \(\s*composerAuthState\.value === 'account-ready'\s*&& profile\.capabilities\?\.accountRuntimeProbe === true/)
  assert.match(shell, /if \(!canProbeCapabilities\.value && !canProbeAccountCapabilities\.value\) return/)
  const slashBlock = shell.slice(shell.indexOf('async function loadPanelSlashCommands('), shell.indexOf('watch(', shell.indexOf('async function loadPanelSlashCommands(')))
  assert.match(slashBlock, /if \(!canProbeCapabilities\.value\) return/, 'account mode is still never probed for slash commands')
  assert.equal(antigravityPanelProfile.capabilities.accountRuntimeProbe, true)
  assert.notEqual(codeBuddyPanelProfile.capabilities.accountRuntimeProbe, true, 'WB uses its own account catalog, not ACP probing')
})

test('shared shell: @ and / match the Claude Code / Codex toolbar; / stays visible and disables until input is usable', () => {
  const shell = read(SHELL)
  assert.match(shell, /data-testid="composer-mention"[^>]*:title="\$t\('agent\.refFile'\)" @click="triggerMention"/)
  assert.match(shell, /data-testid="composer-slash"[^>]*:disabled="!composerAssistEnabled \|\| !inputUsableForSlash"[^>]*:title="\$t\('agent\.command'\)" @click="triggerSlash"/)
  assert.doesNotMatch(shell, /v-if="slashCommands\.length"[^>]*data-testid="composer-slash"/)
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

// ── 输入框辅助的三个缺陷（2026-12-18，wb.5 实测截图）──

const SLASH_POPUP = `${AGENT_COMMON}/components/ComposerSlashPopup.vue`
const PANEL_SOURCES = [
  'packages/agent/src/components/claudeCode/index.vue',
  'packages/agent/src/components/codeX/index.vue',
]
const { parse, compileScript, compileTemplate } = require('vue/compiler-sfc')

function compileVue(file, id) {
  const source = read(file)
  const { descriptor, errors } = parse(source, { filename: file })
  assert.deepEqual(errors, [])
  const script = compileScript(descriptor, { id })
  const template = compileTemplate({
    source: descriptor.template.content,
    filename: file,
    id,
    compilerOptions: { bindingMetadata: script.bindings },
  })
  assert.deepEqual(template.errors, [])
  return { source, template: descriptor.template.content }
}

/** 某个选择器自己的 CSS 声明块（`.x {` 到第一个 `}`）。 */
function cssBlock(source, selector) {
  const start = source.indexOf(`\n${selector} {`)
  assert.ok(start >= 0, `${selector} keeps its own CSS block`)
  return source.slice(start, source.indexOf('}', start))
}

test('shared `/` popup: a long command name is cut with an ellipsis in its own column and keeps its full name in title', () => {
  const { source, template } = compileVue(SLASH_POPUP, 'composer-slash-popup')
  // 两个列各有自己的 title：被省略的命令名与说明都能看全；行上的 title（说明或命令名）不变。
  assert.match(template, /<span class="composer-slash-cmd" :title="item\.cmd">/)
  assert.match(template, /<span class="composer-slash-desc" :title="item\.desc">/)
  assert.match(template, /:title="item\.desc \|\| item\.cmd"/)

  const cmd = cssBlock(source, '.composer-slash-cmd')
  const desc = cssBlock(source, '.composer-slash-desc')
  // 命令列：有最大宽度，占不满整行；不换行，超出用省略号。此前是 min-width:80px 加 nowrap：flex 项
  // 被压到 80px，文字却溢出到说明列上。短命令仍共用同一个说明列起点。
  assert.match(cmd, /max-width:\s*\d+%/)
  assert.match(cmd, /flex:\s*0 1 auto/)
  assert.match(cmd, /min-width:\s*80px/)
  assert.match(cmd, /overflow:\s*hidden/)
  assert.match(cmd, /text-overflow:\s*ellipsis/)
  assert.match(cmd, /white-space:\s*nowrap/)
  // 说明列：占满剩余宽度，并允许收缩到小于自身文字（flex 项默认的 min-width:auto 会让省略号失效）。
  assert.match(desc, /flex:\s*1 1 0/)
  assert.match(desc, /min-width:\s*0/)
  assert.match(desc, /overflow:\s*hidden/)
  assert.match(desc, /text-overflow:\s*ellipsis/)
  assert.match(desc, /white-space:\s*nowrap/)
})

const { renderToString } = require('vue/server-renderer')
const { createSSRApp } = require('vue')

/** 把弹层模板真正编译并渲染一次（服务端渲染），拿到 Vue 实际生成的 HTML；去掉 SSR 的占位注释。 */
async function renderSlashPopup(props) {
  const { descriptor } = parse(read(SLASH_POPUP), { filename: SLASH_POPUP })
  const script = compileScript(descriptor, { id: 'composer-slash-popup' })
  const { code, errors } = compileTemplate({
    source: descriptor.template.content,
    filename: SLASH_POPUP,
    id: 'composer-slash-popup',
    compilerOptions: { bindingMetadata: script.bindings },
  })
  assert.deepEqual(errors, [])
  // 编译产物是 ES 模块（`import { openBlock as _openBlock } from "vue"`）：改写成可直接求值的 CommonJS。
  const body = code
    .replace(/^import \{([^}]*)\} from ["']vue["'];?/m, (_, names) => `const { ${names.replace(/(\w+) as (\w+)/g, '$1: $2')} } = require("vue");`)
    .replace('export function render', 'function render')
  const render = new Function('require', `${body}\nreturn render;`)(require)
  const app = createSSRApp({ render, props: ['suggestions', 'activeIdx', 'loading'], emits: ['apply'] }, props)
  // 弹窗文案走 $t；这里只验证 DOM 结构，直接用键名替身。
  app.config.globalProperties.$t = key => key
  return (await renderToString(app)).replace(/<!--.*?-->/gs, '')
}

test('shared `/` popup: the parameter hint is its own dim, spaced element after the command; the inserted text is unchanged', async () => {
  // 此前模板写成「空格 + 参数」：编译器会去掉元素开头的空白，等宽字体里读成 /goalobjective（wb.5 截图）。
  const html = await renderSlashPopup({
    suggestions: normalizeSlashCommands([
      { name: 'goal', description: 'Set a goal', input: 'objective' },
      { name: 'compact', description: 'Summarize' },
      { name: 'review', description: 'Review', input: '<file>' },
    ]),
    activeIdx: 0,
  })
  assert.match(html, /title="\/goal">\/goal<span class="composer-slash-input">objective<\/span><\/span>/)
  assert.match(html, /title="\/compact">\/compact<\/span>/, 'a command without a hint has no hint element')
  assert.match(html, /title="\/review">\/review<span class="composer-slash-input">&lt;file&gt;<\/span>/, 'the hint is text, never markup')
  assert.doesNotMatch(html, /\/goal\s+<span|>\s+objective</, 'the gap is not made of template whitespace: it would not survive the compiler')

  const { source, template } = compileVue(SLASH_POPUP, 'composer-slash-popup')
  assert.doesNotMatch(template, /composer-slash-input">\s/, 'no whitespace-only text inside the hint element: the compiler drops it')
  const hint = cssBlock(source, '.composer-slash-input')
  assert.match(hint, /color:\s*var\(--cc-text-dim\)/, 'dim colour')
  assert.match(hint, /margin-left:\s*[1-9]\d*px/, 'a clear gap from the command name')

  // 选中后插入输入框的内容不变：/命令名 加一个空格，不带参数提示。
  const { assist, state, type, restore } = setupAssist({ commands: normalizeSlashCommands([{ name: 'goal', description: 'Set a goal', input: 'objective' }]) })
  try {
    type('/go')
    assert.equal(assist.onKeydown(keyEvent('Enter')), true)
    assert.equal(state.text, '/goal ')
    assert.equal(state.caret, '/goal '.length)
  } finally {
    restore()
  }
})

/** 取出某家面板自己的 applyMention，在最小的输入框替身上执行，返回插入后的文本与光标。 */
function panelApplyMention(file) {
  const source = read(file)
  const start = source.indexOf('function applyMention(item) {')
  const end = source.indexOf('\nfunction ', start + 1)
  assert.ok(start >= 0 && end > start, `${file} keeps applyMention inspectable`)
  const inputEl = {
    value: {
      _pos: 0,
      get selectionStart() { return this._pos },
      setSelectionRange(from) { this._pos = from },
    },
  }
  const inputText = { value: '' }
  const applyMention = new Function(
    'inputText', 'inputEl', 'nextTick', 'focusChatInput', 'textareaAutosize',
    'refreshMentionSuggestions', 'clearMentionSuggestions',
    `${source.slice(start, end)}\nreturn applyMention;`,
  )(inputText, inputEl, fn => fn(), () => {}, { resizeNow() {} }, () => {}, () => {})
  return (text, caret, item) => {
    inputText.value = text
    inputEl.value._pos = caret
    applyMention(item)
    return { text: inputText.value, caret: inputEl.value.selectionStart }
  }
}

test('shared `@` insertion is identical to Claude Code and Codex: a file reference gets no trailing space, a folder drills in', () => {
  // wb.5 实测看到“@notes/probe-word.txt这个文件…”。Claude Code / Codex 的 applyMention 同样不补空格，
  // ui-contract §3.3 写的也是“选中后插入 @相对路径”（`/` 命令那一行才带尾随空格）。
  // CodeX 已切到共用壳：壳的 useComposerAssist.applyMention 直接走 applyMentionAtCaret；
  // Claude Code 面板仍有自己的 applyMention，插入结果必须与公共实现一致。
  const sharedAssistSource = read('packages/agent/src/components/agentCommon/composables/useComposerAssist.js')
  assert.match(sharedAssistSource, /function applyMention\(item\) \{[\s\S]*?applyMentionAtCaret\(/)
  const codexWrapper = read('packages/agent/src/components/codeX/index.vue')
  assert.match(codexWrapper, /<CliAgentPanelShell/)
  // Claude Code 也已切到共用壳：wrapper 只渲染 CliAgentPanelShell，@ 插入由壳统一走 applyMentionAtCaret。
  const claudeWrapper = read('packages/agent/src/components/claudeCode/index.vue')
  assert.match(claudeWrapper, /<CliAgentPanelShell/)
  assert.doesNotMatch(claudeWrapper, /function applyMention\(/)
  const panels = []
  const cases = [
    ['@not', 4, 'notes/probe-word.txt'],
    ['看 @not 这个文件', 6, 'notes/probe-word.txt'],
    ['@sr', 3, 'src/'],
  ]
  for (const [text, caret, item] of cases) {
    const shared = applyMentionAtCaret(text, caret, item)
    for (const [file, applyMention] of panels) {
      const own = applyMention(text, caret, item)
      assert.equal(own.text, shared.text, `${file} must insert the same text as the shared shell`)
      assert.equal(own.caret, shared.caret, `${file} must leave the caret at the same place`)
    }
  }
  const file = applyMentionAtCaret('@not', 4, 'notes/probe-word.txt')
  assert.equal(file.text, '@notes/probe-word.txt')
  assert.equal(file.text.slice(0, file.caret), file.text, 'the caret sits right after the path; nothing is appended')
  assert.equal(applyMentionAtCaret('看 @not 这个文件', 6, 'notes/probe-word.txt').text, '看 @notes/probe-word.txt 这个文件')
})

/** 共用壳输入区这一段的派生状态（与 cli-agent-composer-fallback.test.mjs 取同一段源码，这里多取几个状态量）。 */
function shellComposerState(profile, { defaults = {}, loadFailed = false, tab = {}, rejected = false, loginState } = {}) {
  const source = read(SHELL)
  const start = source.indexOf('const panelCapabilities = ref(null)')
  const end = source.indexOf('async function sendMessage(', start)
  assert.ok(start >= 0 && end > start, 'composer option declarations must remain inspectable')
  // 替身最里层的 invoke（profile 的逻辑名在这里直接收到）；loginState 是主进程只读接口的回答。
  // Antigravity 走登录状态接口；WorkBuddy 的登录态随公开配置（getApiConfig）回来，替身按同一个形状回答。
  const loginCalls = []
  const invoke = async name => {
    loginCalls.push(name)
    if (loginState === undefined) throw new Error(`unexpected invoke(${name})`)
    const answer = typeof loginState === 'function' ? loginState() : loginState
    return name === 'getApiConfig' ? { authMode: defaults.authMode, ...answer } : answer
  }
  const state = new Function(
    'profile', 'activeTab', 'providerDefaults', 'defaultModel', 'modelDefaultsLoadFailed',
    'computed', 'ref', 'resolveEffortOptions', 'resolveComposerOptions', 't', 'invoke',
    `${source.slice(start, end)}\nreturn {
      composerAuthState, availableModelOptions, availableEffortOptions,
      modelSelectorPlaceholder, effortSelectorPlaceholder, modelSelectValue, effortSelectValue,
      composerStatus, showSendConfigurationHint, providerDefaults, accountLoginState, loadAccountLoginState,
      accountEffortOptions, accountEffortUnsupported,
    };`,
  )(
    profile, ref(tab), ref(defaults), ref(defaults.model || ''), ref(loadFailed),
    computed, ref, resolveEffortOptions, resolveComposerOptions, key => key, invoke,
  )
  state.showSendConfigurationHint.value = rejected
  state.loginCalls = loginCalls
  return state
}

test('shared shell: without a usable API Key channel, model and reasoning effort say "not configured" and the configure entry is always there', () => {
  for (const profile of [antigravityPanelProfile, codeBuddyPanelProfile]) {
    // 渠道删掉之后会话里还留着以前的默认值：它们不再冒充可选项，静态档位也一样（ui-contract §3.2 第一行）。
    const state = shellComposerState(profile, {
      defaults: { authMode: 'apiKey', hasApiKey: false, model: 'old-model', modelOptions: ['old-model'], thoughtLevel: 'high', effort: 'high' },
      tab: { model: 'old-model', effort: 'high' },
    })
    assert.equal(state.composerAuthState.value, 'unconfigured')
    assert.deepEqual(state.availableModelOptions.value, [])
    assert.deepEqual(state.availableEffortOptions.value, [])
    assert.equal(state.modelSelectorPlaceholder.value, 'agent.composerNotConfigured')
    assert.equal(state.effortSelectorPlaceholder.value, 'agent.composerNotConfigured')
    assert.equal(state.modelSelectValue.value, '', 'the placeholder option is the selected one')
    assert.equal(state.effortSelectValue.value, '', 'a stale tab value must not leave the select blank')
    assert.deepEqual(state.composerStatus.value, { key: 'agent.composerNotConfiguredHint', action: 'settings' }, 'the entry is there before any send is rejected')
  }
  // 发送被拦截后换成拦截说明，入口不变。
  const rejected = shellComposerState(codeBuddyPanelProfile, { defaults: { authMode: 'apiKey', hasApiKey: false }, rejected: true })
  assert.deepEqual(rejected.composerStatus.value, { key: 'agent.composerConfigureBeforeSend', action: 'settings' })
})

/** 仿 session/new 的返回：当前值、可选项与「基名-档位」清单（与 applyAcpRuntimeCapabilities 存进会话的结构一致）。 */
const LIVE_SESSION_CAPABILITIES = {
  models: {
    currentModelId: 'gemini-live-low',
    availableModels: [{ modelId: 'gemini-live-low' }, { modelId: 'gemini-live-high' }],
  },
  configOptions: [
    { id: 'model', currentValue: 'gemini-live', options: [{ value: 'gemini-live' }] },
    { id: 'thought_level', currentValue: 'low', options: [{ value: 'low' }, { value: 'high' }] },
  ],
}

test('shared shell: a signed-out account keeps model and reasoning effort at "sign in to select" and offers a sign-in entry', async () => {
  for (const profile of [antigravityPanelProfile, codeBuddyPanelProfile]) {
    // ui-contract §3.2 第二行：模型与思考强度显示“登录后可选”，禁止用静态列表冒充。
    const state = shellComposerState(profile, {
      defaults: { authMode: 'account', hasApiKey: false, model: 'account-pref', thoughtLevel: 'high', effort: 'high' },
      tab: { model: '', effort: 'high' },
      loginState: { loggedIn: false },
    })
    assert.equal(state.composerAuthState.value, 'account', 'until main answers, account mode counts as not signed in')
    assert.equal(state.modelSelectorPlaceholder.value, 'agent.composerLoginToSelect')
    assert.deepEqual(state.composerStatus.value, null, 'no sign-in entry before the login state is known')
    const pending = state.loadAccountLoginState()
    assert.equal(state.accountLoginState.value, 'pending')
    assert.equal(state.modelSelectorPlaceholder.value, 'chat.loading', 'the read-only check is on its way')
    await pending
    assert.deepEqual(
      state.loginCalls,
      [profile === antigravityPanelProfile ? 'getLoginState' : 'getApiConfig'],
      'main is asked through the profile, once; the panel never starts a login or a probing CLI',
    )
    assert.equal(state.accountLoginState.value, 'loggedOut')
    assert.equal(state.composerAuthState.value, 'account')
    assert.deepEqual(state.availableModelOptions.value, [])
    assert.deepEqual(state.availableEffortOptions.value, [], `${profile.title}: a static list must not pose as runtime levels`)
    assert.equal(state.modelSelectorPlaceholder.value, 'agent.composerLoginToSelect')
    assert.equal(state.effortSelectorPlaceholder.value, 'agent.composerLoginToSelect')
    assert.equal(state.modelSelectValue.value, '')
    assert.equal(state.effortSelectValue.value, '')
    assert.deepEqual(state.composerStatus.value, { key: 'agent.composerLoginHint', action: 'login' })
  }
  // 主进程没给出明确答案（CLI 未安装、读取失败、没有读取器）：一律按未登录，不猜测。
  for (const loginState of [{ loggedIn: false, status: 'cli_not_found' }, null, new Error('probe failed')]) {
    const state = shellComposerState(codeBuddyPanelProfile, {
      defaults: { authMode: 'account', hasApiKey: false },
      loginState: () => { if (loginState instanceof Error) throw loginState; return loginState },
    })
    await state.loadAccountLoginState()
    assert.equal(state.accountLoginState.value, 'loggedOut')
    assert.equal(state.modelSelectorPlaceholder.value, 'agent.composerLoginToSelect')
    assert.deepEqual(state.composerStatus.value, { key: 'agent.composerLoginHint', action: 'login' })
  }
  const noReader = shellComposerState({ ...codeBuddyPanelProfile, loadLoginState: undefined }, { defaults: { authMode: 'account', hasApiKey: false } })
  await noReader.loadAccountLoginState()
  assert.deepEqual(noReader.loginCalls, [], 'nothing is asked without a reader')
  assert.equal(noReader.accountLoginState.value, '')
  assert.equal(noReader.modelSelectorPlaceholder.value, 'agent.composerLoginToSelect')
})

test('shared shell: a signed-in account drops "sign in to select"; choices come from real sources only', async () => {
  for (const profile of [antigravityPanelProfile, codeBuddyPanelProfile]) {
    const state = shellComposerState(profile, {
      defaults: { authMode: 'account', hasApiKey: false, model: 'account-pref', thoughtLevel: 'high', effort: 'high' },
      tab: { model: '', effort: 'high' },
      loginState: { loggedIn: true },
    })
    await state.loadAccountLoginState()
    assert.equal(state.accountLoginState.value, 'loggedIn')
    assert.equal(state.composerAuthState.value, 'account-ready')
    assert.equal(state.modelSelectorPlaceholder.value, 'agent.composerNotConfigured', 'no real source yet: not configured, never "sign in to select"')
    assert.equal(state.effortSelectorPlaceholder.value, 'agent.composerNotConfigured')
    assert.deepEqual(state.availableModelOptions.value, [], 'a configured value does not pose as a choice')
    assert.deepEqual(state.availableEffortOptions.value, [], `${profile.title}: no static levels without a real source`)
    assert.equal(state.modelSelectValue.value, '')
    assert.equal(state.composerStatus.value, null, 'neither the configure entry nor the sign-in entry')
  }
  // 会话自己报告过的运行时数据仍然可选：账号模式下已经发过一轮的会话带着 ACP 能力。
  const session = shellComposerState(antigravityPanelProfile, {
    defaults: { authMode: 'account' },
    tab: { model: 'gemini-live', _sessionCapabilities: LIVE_SESSION_CAPABILITIES },
    loginState: { loggedIn: true },
  })
  await session.loadAccountLoginState()
  assert.equal(session.composerAuthState.value, 'account-ready')
  assert.deepEqual(session.availableModelOptions.value.map(option => option.id), ['gemini-live'])
  assert.deepEqual(session.availableEffortOptions.value.map(option => option.id), ['low', 'high'])

  // 刚读到的结果短时间内复用，不重复询问；切到 API Key 渠道模式后登录态清空，旧状态不再生效。
  const state = shellComposerState(codeBuddyPanelProfile, {
    defaults: { authMode: 'account', hasApiKey: false },
    loginState: { loggedIn: true },
  })
  await state.loadAccountLoginState()
  await state.loadAccountLoginState()
  assert.deepEqual(state.loginCalls, ['getApiConfig'], 'a fresh answer is reused instead of asking again')
  state.providerDefaults.value = { authMode: 'apiKey', hasApiKey: false }
  await state.loadAccountLoginState()
  assert.equal(state.accountLoginState.value, '')
  assert.equal(state.composerAuthState.value, 'unconfigured')
})

test('shared shell: signed-in WorkBuddy account lists every CLI catalog model; signed-out keeps it unavailable', async () => {
  const MODELS = ['hy4flash-free', 'hy4std', 'hy4flash', 'minimax-m4', 'glm-5.3']
  const state = shellComposerState(codeBuddyPanelProfile, {
    defaults: {
      authMode: 'account', hasApiKey: false, loggedIn: true,
      model: 'hy4flash-free', modelOptions: MODELS,
      modelDetails: [
        { id: 'hy4flash-free', name: 'Hy4 Flash Free', credits: 'x0.00', free: true },
        { id: 'glm-5.3', name: 'GLM 5.3', credits: 'x2.00', free: false },
      ],
    },
    tab: { model: '' },
    loginState: { loggedIn: true },
  })
  await state.loadAccountLoginState()
  assert.equal(state.composerAuthState.value, 'account-ready')
  assert.deepEqual(state.availableModelOptions.value.map(option => option.id), MODELS)
  assert.equal(state.availableModelOptions.value[0].name, 'Hy4 Flash Free')
  assert.equal(state.availableModelOptions.value[4].name, 'GLM 5.3')
  assert.equal(state.modelSelectorPlaceholder.value, 'agent.composerSelect', 'signed-in with real catalog is selectable')
  assert.equal(state.modelSelectValue.value, 'hy4flash-free', 'defaults to the CLI catalog account default')

  const picked = shellComposerState(codeBuddyPanelProfile, {
    defaults: {
      authMode: 'account', hasApiKey: false, loggedIn: true,
      model: 'hy4flash-free', modelOptions: MODELS,
    },
    tab: { model: 'glm-5.3', _modelExplicit: true },
    loginState: { loggedIn: true },
  })
  await picked.loadAccountLoginState()
  assert.equal(picked.modelSelectValue.value, 'glm-5.3', 'an explicit pick stays selected')

  const signedOut = shellComposerState(codeBuddyPanelProfile, {
    defaults: { authMode: 'account', hasApiKey: false, loggedIn: false, model: 'hy4flash-free', modelOptions: MODELS },
    tab: { model: 'hy4flash-free' },
    loginState: { loggedIn: false },
  })
  await signedOut.loadAccountLoginState()
  assert.equal(signedOut.composerAuthState.value, 'account')
  assert.deepEqual(signedOut.availableModelOptions.value, [], 'signed out never offers catalog models')
  assert.equal(signedOut.modelSelectorPlaceholder.value, 'agent.composerLoginToSelect')
  assert.equal(signedOut.modelSelectValue.value, '')

  // 账号模式登录后没有目录（配置读失败 / 旧目录缺失）：保持“未配置”，不退回静态列表
  const emptyCatalog = shellComposerState(codeBuddyPanelProfile, {
    defaults: { authMode: 'account', hasApiKey: false, loggedIn: true, model: '', modelOptions: [] },
    loginState: { loggedIn: true },
  })
  await emptyCatalog.loadAccountLoginState()
  assert.equal(emptyCatalog.composerAuthState.value, 'account-ready')
  assert.deepEqual(emptyCatalog.availableModelOptions.value, [])
  assert.equal(emptyCatalog.modelSelectorPlaceholder.value, 'agent.composerNotConfigured')
})

test('shared shell: WorkBuddy account mode never shows the six static levels or the API-Key note; only a Responses channel exposes them', async () => {
  const LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']
  const signedOut = shellComposerState(codeBuddyPanelProfile, {
    defaults: { authMode: 'account', hasApiKey: false, effort: 'high', effortOptions: LEVELS },
    tab: { effort: 'high' },
    loginState: { loggedIn: false },
  })
  await signedOut.loadAccountLoginState()
  assert.equal(signedOut.composerAuthState.value, 'account')
  assert.deepEqual(signedOut.availableEffortOptions.value, [], 'account mode has no per-model source yet: do not fabricate levels')
  assert.equal(signedOut.effortSelectorPlaceholder.value, 'agent.composerLoginToSelect')

  const signedIn = shellComposerState(codeBuddyPanelProfile, {
    defaults: { authMode: 'account', hasApiKey: false, effort: 'high', effortOptions: LEVELS },
    tab: { effort: 'high' },
    loginState: { loggedIn: true },
  })
  await signedIn.loadAccountLoginState()
  assert.equal(signedIn.composerAuthState.value, 'account-ready')
  assert.deepEqual(signedIn.availableEffortOptions.value, [], 'signed-in account still has no real catalog source in this panel')
  assert.equal(signedIn.effortSelectorPlaceholder.value, 'agent.composerNotConfigured')
  assert.equal(signedIn.effortSelectValue.value, '')

  const responses = shellComposerState(codeBuddyPanelProfile, {
    defaults: { authMode: 'apiKey', hasApiKey: true, model: 'glm-x', effort: 'high', effortOptions: LEVELS, api: 'openai-responses' },
    tab: { model: 'glm-x', effort: 'high' },
  })
  assert.deepEqual(responses.availableEffortOptions.value.map(option => option.id), LEVELS)
  assert.equal(responses.effortSelectorPlaceholder.value, 'agent.composerSelect')

  const chat = shellComposerState(codeBuddyPanelProfile, {
    defaults: { authMode: 'apiKey', hasApiKey: true, model: 'glm-x', effortOptions: [], api: 'openai-completions' },
    tab: { model: 'glm-x', effort: 'high' },
  })
  assert.deepEqual(chat.availableEffortOptions.value, [])
  assert.equal(chat.effortSelectorPlaceholder.value, 'agent.effortDecidedByServer')
})

test('shared shell: signed-in WorkBuddy account lists efforts supported by the selected catalog model and notes unsupported models', async () => {
  const MODELS = ['hy4flash-free', 'minimax-m4', 'glm-5.2']
  const modelDetails = [
    { id: 'hy4flash-free', name: 'Hy4 Flash Free', credits: 'x0.00', free: true, supportedEfforts: ['high'], defaultEffort: 'high' },
    { id: 'minimax-m4', name: 'MiniMax-M4', credits: 'x0.35', free: false, supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'high' },
    { id: 'glm-5.2', name: 'GLM-5.2', credits: 'x0.79', free: false, supportedEfforts: [], defaultEffort: '' },
  ]
  const state = shellComposerState(codeBuddyPanelProfile, {
    defaults: {
      authMode: 'account', hasApiKey: false, loggedIn: true,
      model: 'hy4flash-free', modelOptions: MODELS, modelDetails,
    },
    tab: { model: '' },
    loginState: { loggedIn: true },
  })
  await state.loadAccountLoginState()
  assert.equal(state.composerAuthState.value, 'account-ready')
  assert.deepEqual(state.availableEffortOptions.value.map(option => option.id), ['high'])
  assert.equal(state.effortSelectValue.value, '', 'no effort yet, but the control is selectable')
  assert.equal(state.effortSelectorPlaceholder.value, 'agent.composerSelect')
  assert.equal(state.accountEffortUnsupported.value, false)

  // 切换模型后档位按新模型真实支持收窄
  const forModel = async model => {
    const next = shellComposerState(codeBuddyPanelProfile, {
      defaults: { authMode: 'account', hasApiKey: false, loggedIn: true, model, modelOptions: MODELS, modelDetails },
      tab: { model },
      loginState: { loggedIn: true },
    })
    await next.loadAccountLoginState()
    return next
  }
  const minimax = await forModel('minimax-m4')
  assert.deepEqual(minimax.availableEffortOptions.value.map(option => option.id), ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.equal(minimax.effortSelectorPlaceholder.value, 'agent.composerSelect')

  // 当前模型不支持思考强度：不提供档位，并给出明确说明而不是静默禁用
  const unsupported = await forModel('glm-5.2')
  assert.deepEqual(unsupported.availableEffortOptions.value, [])
  assert.equal(unsupported.accountEffortUnsupported.value, true)
  assert.equal(unsupported.effortSelectorPlaceholder.value, 'agent.cbModelNoEffort')
  assert.equal(unsupported.effortSelectValue.value, '')

  // 未登录：仍登录后可选，不暴露目录档位
  const signedOut = shellComposerState(codeBuddyPanelProfile, {
    defaults: { authMode: 'account', hasApiKey: false, loggedIn: false, model: 'minimax-m4', modelOptions: MODELS, modelDetails },
    tab: { model: 'minimax-m4' },
    loginState: { loggedIn: false },
  })
  await signedOut.loadAccountLoginState()
  assert.deepEqual(signedOut.availableEffortOptions.value, [])
  assert.equal(signedOut.accountEffortUnsupported.value, false)
  assert.equal(signedOut.effortSelectorPlaceholder.value, 'agent.composerLoginToSelect')

  // 选中的档位发送给主进程（effort 字段）；原始英文 id 不变
  const picked = shellComposerState(codeBuddyPanelProfile, {
    defaults: { authMode: 'account', hasApiKey: false, loggedIn: true, model: 'minimax-m4', modelOptions: MODELS, modelDetails },
    tab: { model: 'minimax-m4', effort: 'xhigh', _effortExplicit: true },
    loginState: { loggedIn: true },
  })
  await picked.loadAccountLoginState()
  assert.equal(picked.effortSelectValue.value, 'xhigh')
})

test('shared shell: a late login-state answer is discarded after the mode changed or a newer read started', async () => {
  // 读取期间切到 API Key 渠道模式：旧回答到达后不得把登录态写成已登录。
  const resolvers = []
  let firstResolver = null
  const switched = shellComposerState(codeBuddyPanelProfile, {
    defaults: { authMode: 'account', hasApiKey: false },
    loginState: () => new Promise(resolve => { firstResolver = resolve }),
  })
  const first = switched.loadAccountLoginState()
  assert.equal(switched.accountLoginState.value, 'pending')
  switched.providerDefaults.value = { authMode: 'apiKey', hasApiKey: false }
  await switched.loadAccountLoginState()
  firstResolver({ loggedIn: true })
  await first
  assert.equal(switched.accountLoginState.value, '')
  assert.equal(switched.composerAuthState.value, 'unconfigured')

  // 强制重读（设置页刚登录成功）时另起一次读取，前一次的回答晚到：只认最后一次。
  const forced = shellComposerState(antigravityPanelProfile, {
    defaults: { authMode: 'account', hasApiKey: false },
    loginState: () => new Promise(resolve => resolvers.push(resolve)),
  })
  const older = forced.loadAccountLoginState()
  const newer = forced.loadAccountLoginState({ force: true })
  assert.equal(resolvers.length, 2, 'a forced read starts a new request instead of joining the older one')
  assert.equal(forced.accountLoginState.value, 'pending')
  assert.equal(forced.composerStatus.value, null, 'no sign-in entry while the answer is pending')
  resolvers[1]({ loggedIn: true })
  await newer
  assert.equal(forced.accountLoginState.value, 'loggedIn')
  resolvers[0]({ loggedIn: false })
  await older
  assert.equal(forced.accountLoginState.value, 'loggedIn', 'the older answer is discarded')

  // 不带 force 的重复调用并到进行中的那一次，不再多问主进程。
  const joined = shellComposerState(codeBuddyPanelProfile, {
    defaults: { authMode: 'account', hasApiKey: false },
    loginState: () => new Promise(resolve => resolvers.push(resolve)),
  })
  const one = joined.loadAccountLoginState()
  const two = joined.loadAccountLoginState()
  assert.equal(joined.loginCalls.length, 1, 'the pair shares one request to main')
  assert.equal(resolvers.length, 3)
  resolvers[2]({ loggedIn: false })
  await Promise.all([one, two])
  assert.equal(joined.accountLoginState.value, 'loggedOut')
})

test('shared shell: a configured channel and a failed configuration load keep what they offered before', () => {
  const configured = shellComposerState(antigravityPanelProfile, {
    defaults: { authMode: 'apiKey', hasApiKey: true, model: 'gemini-configured', thoughtLevel: 'high' },
  })
  assert.equal(configured.composerAuthState.value, '')
  assert.deepEqual(configured.availableModelOptions.value.map(option => option.id), ['gemini-configured'])
  assert.deepEqual(configured.availableEffortOptions.value.map(option => option.id), ['high'])
  assert.equal(configured.composerStatus.value, null)

  // WorkBuddy 配置读取失败：模型和推理强度都说“加载失败”、不列档位（2026-12-18 用户决定：API Key 渠道下六档到不了请求，
  // 按型号配置落地前不再列出，migration-plan 附录 I.4）；原来断言的是静态档位照常可选。
  const failed = shellComposerState(codeBuddyPanelProfile, { loadFailed: true })
  assert.equal(failed.modelSelectorPlaceholder.value, 'agent.composerLoadFailed')
  assert.equal(failed.effortSelectorPlaceholder.value, 'agent.composerLoadFailed')
  assert.deepEqual(failed.availableEffortOptions.value, [])
  assert.equal(failed.composerStatus.value, null)
})

test('shared shell: on an API Key channel a profile whose static levels never reach the request offers none and says the model service decides', () => {
  // WorkBuddy：配好的渠道里存着 effort，会话里也留着以前 explicitly 选过的档位——都不冒充可选项（ui-contract §3.2）。
  const workBuddy = shellComposerState(codeBuddyPanelProfile, {
    defaults: { authMode: 'apiKey', hasApiKey: true, model: 'glm-x', effort: 'high', thoughtLevel: 'high' },
    tab: { model: 'glm-x', effort: 'max', _effortExplicit: true },
  })
  assert.equal(workBuddy.composerAuthState.value, '')
  assert.deepEqual(workBuddy.availableModelOptions.value.map(option => option.id), ['glm-x'], 'the model control is not affected')
  assert.deepEqual(workBuddy.availableEffortOptions.value, [], 'no hard-coded levels')
  assert.equal(workBuddy.effortSelectorPlaceholder.value, 'agent.effortDecidedByServer')
  assert.equal(workBuddy.effortSelectValue.value, '', 'the stale session level is not shown')
  assert.equal(workBuddy.composerStatus.value, null, 'a configured channel needs no configure entry')

  // 未配置渠道 / 账号模式未登录 / 账号模式已登录：仍是各自原来的说明，不被这句话盖掉。
  assert.equal(shellComposerState(codeBuddyPanelProfile, { defaults: { authMode: 'apiKey', hasApiKey: false } }).effortSelectorPlaceholder.value, 'agent.composerNotConfigured')

  // Antigravity 没有声明：运行时档位照旧（低 / 中 / 高来自会话能力），配置里的档位在没有会话数据时照旧可选。
  assert.equal(antigravityPanelProfile.effort.apiKeyModeNote, undefined)
  const live = shellComposerState(antigravityPanelProfile, {
    defaults: { authMode: 'apiKey', hasApiKey: true },
    tab: { model: 'gemini-live', _sessionCapabilities: LIVE_SESSION_CAPABILITIES },
  })
  assert.deepEqual(live.availableEffortOptions.value.map(option => option.id), ['low', 'high'])
  assert.equal(live.effortSelectorPlaceholder.value, 'agent.composerSelect')

  // 规则写在 profile 里，共用壳不认识任何一家：模板仍是同一个控件，禁用并显示说明。
  const shell = read(SHELL)
  assert.doesNotMatch(shell, /codebuddy-session-|agent\.codebuddy|CodeBuddy|WorkBuddy|agent\.effortDecidedByServer/)
  assert.match(shell, /const effortDecidedByServer = computed\(\(\) => Boolean\(profile\.effort\.apiKeyModeNote\)\r?\n\s*&& profile\.effort\.source === 'static' && !composerAuthState\.value\r?\n\s*&& !channelEffortOptions\.value\.length\)/)
  assert.match(shell, /runtime: \(composerAuthState\.value \|\| effortDecidedByServer\.value\) && profile\.effort\.source === 'static' \? \[\] : selectableEffortOptions\.value/)
  assert.match(shell, /unavailable: Boolean\(composerAuthState\.value\) \|\| effortDecidedByServer\.value/)
  assert.match(shell, /const effortSelectorPlaceholder = computed\(\(\) => \(effortDecidedByServer\.value && !modelDefaultsLoadFailed\.value\r?\n\s*\? t\(profile\.effort\.apiKeyModeNote\)/)
  for (const locale of ['zh-CN', 'en']) {
    const message = JSON.parse(read(`src/locales/${locale}.json`)).agent.effortDecidedByServer
    assert.match(message, /\S/, `${locale}: agent.effortDecidedByServer`)
  }
})

test('shared shell: a channel that declares its effort levels offers them even on a profile whose static levels otherwise do not reach the request', () => {
  // WorkBuddy 的渠道选了 OpenAI Responses：主进程在渠道的型号配置里声明了档位，--effort 到得了请求（附录 I.4），
  // GET_API_CONFIG 把它们作为 effortOptions 回传。这是渠道的数据，输入框照常列出、可选；
  // 列出的名字仍来自 profile 的清单，顺序按渠道声明的来。
  const LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']
  const responses = shellComposerState(codeBuddyPanelProfile, {
    defaults: { authMode: 'apiKey', hasApiKey: true, model: 'glm-x', effort: 'high', effortOptions: LEVELS, api: 'openai-responses' },
    tab: { model: 'glm-x', effort: 'high' },
  })
  assert.equal(responses.composerAuthState.value, '')
  assert.deepEqual(responses.availableEffortOptions.value.map(option => option.id), LEVELS)
  assert.equal(responses.availableEffortOptions.value[0].name, 'minimal', 'name comes from the profile list')
  assert.equal(responses.effortSelectorPlaceholder.value, 'agent.composerSelect', 'the "decided by the model service" note does not apply')
  assert.equal(responses.effortSelectValue.value, 'high')

  // 渠道只声明了一部分：只列那一部分；清单里没有的档位只给 id，不凭空造名字
  const partial = shellComposerState(codeBuddyPanelProfile, {
    defaults: { authMode: 'apiKey', hasApiKey: true, effortOptions: ['low', 'ultra', ' high '] },
  })
  assert.deepEqual(partial.availableEffortOptions.value, [{ id: 'low', name: 'low' }, { id: 'ultra' }, { id: 'high', name: 'high' }])

  // 同一个 profile、渠道没有声明档位（Chat Completions）：仍是“由模型服务端决定”（上一个用例的行为不变）
  const chat = shellComposerState(codeBuddyPanelProfile, {
    defaults: { authMode: 'apiKey', hasApiKey: true, effortOptions: [], api: 'openai-completions' },
    tab: { effort: 'max' },
  })
  assert.deepEqual(chat.availableEffortOptions.value, [])
  assert.equal(chat.effortSelectorPlaceholder.value, 'agent.effortDecidedByServer')

  // 声明了档位也不能越过“不可选”的状态：没有可用渠道、账号模式未登录
  // （配置读取失败时主进程的配置根本到不了这里：providerDefaults 是空的，见上一个用例）
  assert.equal(shellComposerState(codeBuddyPanelProfile, { defaults: { authMode: 'apiKey', hasApiKey: false, effortOptions: LEVELS } }).effortSelectorPlaceholder.value, 'agent.composerNotConfigured')
  assert.equal(shellComposerState(codeBuddyPanelProfile, { defaults: { authMode: 'account', hasApiKey: false, effortOptions: LEVELS } }).effortSelectorPlaceholder.value, 'agent.composerLoginToSelect')

  // 运行时档位的 profile（Antigravity）不看渠道声明：档位只来自会话
  const acp = shellComposerState(antigravityPanelProfile, {
    defaults: { authMode: 'apiKey', hasApiKey: true, effortOptions: LEVELS },
    tab: { model: 'gemini-live', _sessionCapabilities: LIVE_SESSION_CAPABILITIES },
  })
  assert.deepEqual(acp.availableEffortOptions.value.map(option => option.id), ['low', 'high'])
})

test('shared shell: a reasoning level a conversation picked is offered again only where the channel declares levels; a Chat channel keeps the control off', () => {
  const LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']
  // Responses 渠道上选过 high 的会话（面板状态里带着 effort / _effortExplicit，重开后这样恢复出来）：控件可选，显示 high。
  const picked = { model: 'glm-x', effort: 'high', _effortExplicit: true }
  const responses = shellComposerState(codeBuddyPanelProfile, {
    defaults: { authMode: 'apiKey', hasApiKey: true, model: 'glm-x', api: 'openai-responses', effortOptions: LEVELS },
    tab: picked,
  })
  assert.deepEqual(responses.availableEffortOptions.value.map(option => option.id), LEVELS)
  assert.equal(responses.effortSelectValue.value, 'high')

  // 同一个会话换到 Chat 渠道，或者本来就是 Chat 渠道上的会话：控件照旧没有可选项、显示“由模型服务端决定”，
  // 不显示会话里存着的档位。模板里这个下拉的 disabled 只看可选项（见上一个用例对模板的断言）。
  const chatChannel = { authMode: 'apiKey', hasApiKey: true, model: 'glm-x', api: 'openai-completions', effortOptions: [] }
  for (const tab of [picked, { model: 'glm-x', effort: 'medium' }, { model: 'glm-x', effort: null, _effortExplicit: false }]) {
    const chat = shellComposerState(codeBuddyPanelProfile, { defaults: chatChannel, tab })
    assert.deepEqual(chat.availableEffortOptions.value, [])
    assert.equal(chat.effortSelectorPlaceholder.value, 'agent.effortDecidedByServer')
    assert.equal(chat.effortSelectValue.value, '')
  }

  // Chat 渠道上没有可选项：在控件上“选”不会把会话标成“选过”，也就不会有档位落盘。
  const source = read(SHELL)
  const start = source.indexOf('function setEffort(')
  const end = source.indexOf('\n}', start)
  assert.ok(start >= 0 && end > start)
  const setEffortWith = (options) => {
    const tab = { model: 'glm-x', effort: 'medium' }
    const setEffort = new Function(
      'activeTab', 'availableEffortOptions', 'profile', 'saveHistory', 'invoke',
      `${source.slice(start, end + 2)}\nreturn setEffort`,
    )({ value: tab }, { value: options }, codeBuddyPanelProfile, () => {}, () => {})
    return { tab, setEffort }
  }
  const onChat = setEffortWith([])
  onChat.setEffort('high')
  assert.equal(onChat.tab.effort, 'medium')
  assert.equal(onChat.tab._effortExplicit, undefined)
  const onResponses = setEffortWith(LEVELS.map(id => ({ id })))
  onResponses.setEffort('high')
  assert.equal(onResponses.tab.effort, 'high')
  assert.equal(onResponses.tab._effortExplicit, true)
})

test('resolveComposerOptions: an unavailable composer offers session data only', () => {
  assert.deepEqual(resolveComposerOptions({ configured: ['configured-model'], fallback: [{ id: '' }], unavailable: true }), [])
  assert.deepEqual(
    resolveComposerOptions({ runtime: ['session-model'], configured: ['configured-model'], unavailable: true }).map(option => option.id),
    ['session-model'],
  )
})

test('shared shell template: the status row, its copy and the select values follow the composer state', () => {
  const shell = read(SHELL)
  assert.match(shell, /v-if="activeTab && composerStatus"/)
  assert.match(shell, /\{\{ \$t\(composerStatus\.key\) \}\}/)
  // 两个入口都只打开设置页（登录入口在那里），不发起登录。
  assert.match(shell, /composerStatus\.action === 'login' \? \$t\('agent\.composerOpenLogin'\) : \$t\('agent\.composerOpenSettings'\)/)
  assert.match(shell, /<button type="button" class="cli-composer-settings" @click="openSettings">/)
  assert.match(shell, /data-testid="composer-model"/)
  assert.match(shell, /<ModelPalette[\s\S]{0,600}:models="modelPaletteModels"/)
  assert.match(shell, /:efforts="modelPaletteEfforts"/)
  assert.doesNotMatch(shell, /:value="modelSelectValue"/)
  assert.doesNotMatch(shell, /:value="effortSelectValue"/)
  // 登录态在默认值读完读一次（挂载时只有这一处）；设置页变更（可能刚登录成功）后强制重读。
  assert.match(shell, /onMounted\(async \(\) => \{\r?\n  await loadModelDefaults\(\)\r?\n  void loadAccountLoginState\(\)\r?\n/)
  assert.doesNotMatch(shell, /\.then\(\(\) => \{\r?\n\s*void loadAccountLoginState\(\)/, 'no second read on mount')
  assert.match(shell, /void loadAccountLoginState\(\{ force: true \}\)/)
  for (const locale of ['zh-CN', 'en']) {
    const dict = JSON.parse(read(`src/locales/${locale}.json`))
    for (const key of [
      'composerNotConfiguredHint', 'composerLoginHint', 'composerOpenLogin', 'composerConfigureBeforeSend',
      'composerOpenSettings', 'composerNotConfigured', 'composerLoginToSelect',
    ]) {
      assert.ok(dict.agent[key], `${locale}: agent.${key}`)
    }
  }
})

/**
 * 取出共用壳的 channelConfigured、providerRuntimeKey 与 handleProviderActivated，在最小的替身上执行
 * （设置页变更通知之后做的事）。before 是通知前面板手里的配置，defaults 是重新读回来的配置。
 */
function shellProviderActivated({
  profile, before = {}, defaults = {}, chats = [{ id: 'c1' }, { id: 'c2' }], tab = { id: 'tab-1' },
} = {}) {
  const source = read(SHELL)
  const pick = (from, to) => {
    const start = source.indexOf(from)
    const end = source.indexOf(to, start)
    assert.ok(start >= 0 && end > start, `${from} must remain inspectable`)
    return source.slice(start, end)
  }
  const pushed = []
  const applied = []
  const calls = { saved: 0, scrolled: [] }
  const showSendConfigurationHint = ref(true)
  const activeTab = ref(tab)
  const providerDefaults = ref({ ...before })
  const defaultModel = ref(String(before.model || 'model-a'))
  const handle = new Function(
    'computed', 'ref', 'providerDefaults', 'defaultModel', 'showSendConfigurationHint', 'activeTab', 'projects', 'profile',
    'loadModelDefaults', 'loadAccountLoginState', 'applyCliAgentDefaultSelections', 'runtime', 'nextMsgId', 'pushTabMessage',
    'smartScrollToBottom', 'saveHistory', 't',
    `${pick('const channelConfigured = computed(', '\nconst canProbeCapabilities')}\n`
      + `${pick('function providerRuntimeKey(defaults, tab) {', 'function onMindCraftProviderActivated(')}\nreturn handleProviderActivated;`,
  )(
    computed, ref, providerDefaults, defaultModel, showSendConfigurationHint, activeTab,
    ref([{ chats }]), profile,
    // 重新读默认值：面板手里的配置被主进程的新结果替换
    async () => {
      providerDefaults.value = { ...defaults }
      defaultModel.value = String(defaults.model || '')
    },
    async () => {},
    (chat, values, options) => applied.push({ chat, model: values.model, options }),
    { isTurnLocked: () => false }, () => 'm1',
    (target, message) => pushed.push({ target, text: message.text }),
    id => calls.scrolled.push(id),
    () => { calls.saved += 1 },
    key => key,
  )
  return { handle, pushed, applied, calls, showSendConfigurationHint, activeTab }
}

test('shared shell: "API config switched" is announced only with a usable API Key channel; without one the status row keeps one consistent line', async () => {
  for (const profile of [antigravityPanelProfile, codeBuddyPanelProfile]) {
    const title = profile.title
    const channel = { authMode: 'apiKey', hasApiKey: true, providerId: 'ch-a', baseUrl: 'https://a.invalid', model: 'model-a' }

    // API Key 渠道模式、有带 Key 的渠道、渠道或型号变了：照常提示，默认选择照常传给各个会话。
    const configured = shellProviderActivated({ profile, before: {}, defaults: channel })
    await configured.handle()
    assert.deepEqual(configured.pushed.map(item => item.text), ['agent.switchedApi'], `${title}`)
    assert.equal(configured.pushed[0].target, configured.activeTab.value, `${title}: announced in the active conversation`)
    assert.deepEqual(configured.applied.map(item => [item.chat.id, item.model]), [['c1', 'model-a'], ['c2', 'model-a']], `${title}`)
    assert.equal(configured.applied[0].options.sessionModel, Boolean(profile.capabilities.sessionModel), `${title}`)
    assert.deepEqual(configured.calls, { saved: 1, scrolled: ['tab-1'] }, `${title}`)
    assert.equal(configured.showSendConfigurationHint.value, false, `${title}`)

    // 没有带 Key 的可用渠道（全新环境，或删光了渠道）：不提“已切换 API 配置…继续使用新模型”，
    // 状态区只留“尚未配置可用的 API Key 渠道…+ 去配置”这一行（ui-contract §3.2）。
    for (const defaults of [{ authMode: 'apiKey', hasApiKey: false }, { authMode: 'account', hasApiKey: false }]) {
      const bare = shellProviderActivated({ profile, before: channel, defaults })
      await bare.handle()
      assert.deepEqual(bare.pushed, [], `${title} ${JSON.stringify(defaults)}: no contradictory line`)
      assert.equal(bare.applied.length, 2, `${title}: default selections still propagate`)
      assert.equal(bare.calls.saved, 1, `${title}: history is still saved`)
    }

    // 账号模式但另有带 Key 的渠道：配置确实变了，照常提示。旧主进程不带存在性标记时按既有判断当作已配置。
    for (const defaults of [
      { ...channel, providerId: 'ch-b', authMode: 'account' },
      { providerId: 'ch-b', baseUrl: 'https://b.invalid', model: 'model-b' },
    ]) {
      const withChannel = shellProviderActivated({ profile, before: channel, defaults })
      await withChannel.handle()
      assert.deepEqual(withChannel.pushed.map(item => item.text), ['agent.switchedApi'], `${title} ${JSON.stringify(defaults)}`)
    }

    // 没有活动会话：不提示，也不报错。
    const idle = shellProviderActivated({ profile, before: {}, defaults: channel, tab: null })
    await idle.handle()
    assert.deepEqual(idle.pushed, [], `${title}`)
    assert.deepEqual(idle.calls.scrolled, [], `${title}`)
  }
})

test('shared shell: the "API config switched" line appears only when the channel or model the conversation uses actually changed', async () => {
  // 真机回归第 6 节第 5 条：添加、复制、删除、启用任何渠道都会在当前对话里插一句；恢复出来的会话末尾连着两句。
  const channel = { authMode: 'apiKey', hasApiKey: true, providerId: 'ch-a', baseUrl: 'https://a.invalid', model: 'model-a', name: '一号' }
  for (const profile of [antigravityPanelProfile, codeBuddyPanelProfile]) {
    const title = profile.title
    const run = async (before, defaults, tab) => {
      const state = shellProviderActivated({ profile, before, defaults, tab })
      await state.handle()
      return state
    }

    // 添加、复制、删除无关的渠道；只改名字、备注、档位、候选型号：会话在用的渠道和型号都没变，不提示。
    for (const defaults of [
      { ...channel },
      { ...channel, name: '一号-已改名', effort: 'high', thoughtLevel: 'high', modelOptions: ['model-a', 'model-x'], hasApiKey: true },
      { ...channel, providerId: ` ${channel.providerId} `, baseUrl: `${channel.baseUrl} `, model: ` ${channel.model} ` },
    ]) {
      const state = await run(channel, defaults, { id: 'tab-1' })
      assert.deepEqual(state.pushed, [], `${title} ${JSON.stringify(defaults)}: nothing in use changed`)
      assert.equal(state.applied.length, 2, `${title}: defaults still propagate to the conversations`)
      assert.equal(state.calls.saved, 1, `${title}: history is still saved`)
    }

    // 恢复出来的会话重读配置：前后相同，不再多出一句。
    const restored = await run(channel, { ...channel }, { id: 'tab-1' })
    assert.deepEqual(restored.pushed, [], `${title}: a restored conversation is not told it switched`)

    // 启用另一条渠道、改当前渠道的地址或默认型号：提示。
    for (const defaults of [
      { ...channel, providerId: 'ch-b' },
      { ...channel, baseUrl: 'https://a2.invalid' },
      { ...channel, model: 'model-b' },
    ]) {
      const state = await run(channel, defaults, { id: 'tab-1' })
      assert.deepEqual(state.pushed.map(item => item.text), ['agent.switchedApi'], `${title} ${JSON.stringify(defaults)}`)
    }

    // 会话自己固定了型号：渠道没变、只换了默认型号时，这个会话仍用它固定的型号，不提示；换了渠道才提示。
    const pinned = { id: 'tab-1', _modelExplicit: true, model: 'model-pinned' }
    assert.deepEqual((await run(channel, { ...channel, model: 'model-b' }, pinned)).pushed, [], `${title}: pinned model keeps its own`)
    assert.deepEqual((await run(channel, { ...channel, providerId: 'ch-b' }, pinned)).pushed.map(item => item.text), ['agent.switchedApi'], `${title}`)
  }
})

test('account login state comes from the existing read-only checks: Antigravity `agy login --status`, WorkBuddy local_storage', async () => {
  // Antigravity 用现成的只读登录状态接口；profile 把回答归一成 { loggedIn }，只有明确的 true 才算已登录。
  const normalize = (profile, answer) => profile.loadLoginState({ invoke: async () => answer })
  assert.deepEqual(await normalize(antigravityPanelProfile, { loggedIn: true }), { loggedIn: true }, 'an explicit true is signed in')
  for (const answer of [{ loggedIn: false }, { loggedIn: false, status: 'cli_not_found' }, { loggedIn: 'yes' }, undefined, null]) {
    assert.deepEqual(await normalize(antigravityPanelProfile, answer), { loggedIn: false }, `anything else counts as signed out (${JSON.stringify(answer)})`)
  }
  assert.equal(antigravityPanelProfile.ipc.getLoginState, 'antigravityGetLoginStatus')
  assert.match(read('packages/agent/shared/channels/antigravity.js'), /GET_LOGIN_STATUS: \{ api: 'antigravityGetLoginStatus' \}/)

  // WorkBuddy 不新增 IPC，面板也不调用会真实启动一次 CLI 的 LOGIN_GET_STATUS：登录态由公开配置（getApiConfig）只读带回。
  for (const [config, expected] of [
    [{ authMode: 'account', loggedIn: true }, true],
    [{ authMode: 'account', loggedIn: false }, false],
    [{ authMode: 'account' }, false],
    [{ authMode: 'apiKey', loggedIn: true }, false],
    [undefined, false],
    [null, false],
  ]) {
    const calls = []
    assert.deepEqual(
      await codeBuddyPanelProfile.loadLoginState({ invoke: async name => { calls.push(name); return config } }),
      { loggedIn: expected },
      `${JSON.stringify(config)}`,
    )
    assert.deepEqual(calls, ['getApiConfig'])
  }
  assert.equal(codeBuddyPanelProfile.ipc.getLoginState, undefined, 'no composer login-state bridge: the read-only login state rides on the public config')
  assert.doesNotMatch(read('packages/agent/shared/ipcChannels.js'), /login-get-state/i)
  // 设置页账号区按契约 §2.7 声明自己的登录桥（LOGIN_GET_STATUS 只在设置页由用户触发的刷新/登录时调用）；
  // 共用壳输入的只读登录态仍只读 getApiConfig，绝不调用会启动 CLI 的 LOGIN_GET_STATUS。
  assert.equal(codeBuddyPanelProfile.settings.accountLogin.ipc.getStatus, 'codebuddyLoginGetStatus')
  assert.equal(codeBuddyPanelProfile.settings.accountLogin.ipc.onState, 'onCodebuddyLoginState')
  // 主进程只在账号模式附带这个字段，并且只看 local_storage 的登录标志条目（不启动 CLI、不发起登录）。
  assert.match(read('packages/agent/electron/codebuddyAgent.js'), /\.\.\.\(rt\.authMode === 'account' \? \{[\s\S]*?loggedIn: Boolean\(accountState\?\.loggedIn\)[\s\S]*?\} : \{\}\)/)
})

// ── 鉴权失败（401 / 403）说人话（2026-12-18 真机回归第 6 节第 2 条）──

const AGY_RAW_401 = '⚠ agent executor error: generating and executing: Error 401, Message: {"error":"Invalid API key"}, Status: 401 Unauthorized, Details: []'

test('auth failures are recognised on error text only: 401 / 403 with an auth hint, or explicit invalid-key / unauthorized wording', () => {
  for (const text of [
    AGY_RAW_401,
    '401 Unauthorized',
    'HTTP 403: {"error":"Forbidden"}',
    '{"error":{"code":"1000","message":"身份验证失败。"}}',
    'API key not valid. Please pass a valid API key.',
    'invalid_api_key',
    // 靠状态码加提示词认出来的两种（Anthropic 风格、国产端点的中文 403）
    'Error 401: {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}',
    'HTTP 403: {"error":{"code":"1002","message":"没有权限访问该资源"}}',
  ]) {
    assert.equal(isAuthFailureText(text), true, text)
  }
  for (const text of [
    'Error 500, Message: Internal Server Error',
    '429 Too Many Requests',
    'ECONNREFUSED 127.0.0.1:47988',
    'context window exceeded',
    'HTTP 404: {"error":"not found"}',
    '⚠ request cancelled after 401 ms',
    '',
    null,
    undefined,
  ]) {
    assert.equal(isAuthFailureText(text), false, String(text))
  }
})

/** 取出共用壳的 noteTurnAuthFailure，在最小的替身上执行。 */
function shellNoteAuthFailure() {
  const source = read(SHELL)
  const start = source.indexOf('function noteTurnAuthFailure(tab) {')
  const end = source.indexOf('\n}', start) + 2
  assert.ok(start >= 0 && end > start, 'noteTurnAuthFailure must remain inspectable')
  const pushed = []
  const calls = { scrolled: [], saved: 0 }
  const note = new Function(
    'findTurnAuthFailure', 'pushTabMessage', 'nextMsgId', 't', 'smartScrollToBottom', 'saveHistory',
    `${source.slice(start, end)}\nreturn noteTurnAuthFailure;`,
  )(
    findTurnAuthFailure,
    (tab, message) => { tab.messages.push(message); pushed.push(message) },
    () => 'm-auth',
    key => key,
    id => calls.scrolled.push(id),
    () => { calls.saved += 1 },
  )
  return { note, pushed, calls }
}

test('shared shell: a 401 / 403 in a turn adds one plain explanation with a configure entry; the raw error stays as it was', () => {
  // Antigravity：CLI 把执行错误当成助手文字吐出来，原文保留，后面补一句说明。
  const agy = {
    id: 't1',
    messages: [{ id: 'u1', role: 'user', text: '只回复 OK' }, { id: 'a1', role: 'assistant', text: AGY_RAW_401 }],
  }
  const agyShell = shellNoteAuthFailure()
  assert.equal(agyShell.note(agy), true)
  assert.deepEqual(agyShell.pushed, [{ id: 'm-auth', role: 'system', text: 'agent.authFailureHint', _action: 'settings', _authFailure: true }])
  assert.equal(agy.messages[1].text, AGY_RAW_401, 'the raw error is not rewritten')
  assert.deepEqual(agyShell.calls, { scrolled: ['t1'], saved: 1 })
  assert.equal(agyShell.note(agy), false, 'once per turn')
  assert.equal(agy.messages.length, 3)

  // WorkBuddy：助手文字加一张出错的工具卡片。
  const wb = {
    id: 't2',
    messages: [
      { id: 'u1', role: 'user', text: '只回复 OK' },
      { id: 'a1', role: 'assistant', text: '401 Unauthorized' },
      { id: 'c1', role: 'tool', toolName: 'error', status: 'error', text: '401 Unauthorized' },
    ],
  }
  const wbShell = shellNoteAuthFailure()
  assert.equal(wbShell.note(wb), true)
  assert.deepEqual(wbShell.pushed.map(message => [message.role, message.text, message._action]), [['system', 'agent.authFailureHint', 'settings']])

  // 系统报错（⚠️ 开头）里的鉴权失败同样认。
  const system = { id: 't3', messages: [{ id: 'u1', role: 'user', text: 'x' }, { id: 's1', role: 'system', text: '⚠️ request failed: 403 Forbidden' }] }
  assert.equal(shellNoteAuthFailure().note(system), true)

  // 只认报错性质的消息：正常回复里提到 401、别的错误、任何工作区工具（shell/bash/mcp_tool 等）非零退出、
  // 本轮中途瞬时 401 但后续已正常吐出助手回复、之前那一轮的鉴权失败，都不触发。
  for (const messages of [
    [{ id: 'u1', role: 'user', text: '401 是什么意思？' }, { id: 'a1', role: 'assistant', text: 'HTTP 401 Unauthorized 表示没有提供有效的身份凭证。' }],
    [{ id: 'u1', role: 'user', text: 'x' }, { id: 'a1', role: 'assistant', text: '⚠ agent executor error: Error 500, Status: 500 Internal Server Error' }],
    [{ id: 'u1', role: 'user', text: 'x' }, { id: 'a1', role: 'assistant', text: AGY_RAW_401 }, { id: 'u2', role: 'user', text: '再试' }, { id: 'a2', role: 'assistant', text: 'OK' }],
    [{ id: 'u1', role: 'user', text: 'x' }, { id: 'c1', role: 'tool', toolName: 'shell', status: 'error', text: 'command not found' }],
    // 真机复现回归（Codex 18:23 部署轮）：工作区 shell 工具 exit_code=1，命令含 response.status==401 与 unauthorized=[]
    [
      { id: 'u1', role: 'user', text: '部署并验收' },
      {
        id: 'c1',
        role: 'tool',
        toolName: 'shell',
        rawType: 'command_execution',
        status: 'error',
        text: JSON.stringify({
          command: "unauthorized=[]; if response.status==401:unauthorized.append(path); browser.close()",
          status: 'failed',
          exit_code: 1,
        }),
        toolError: '401 Unauthorized AssertionError',
      },
      { id: 'a1', role: 'assistant', text: '已部署到生产环境。线上资源和页面验证均已通过。' },
    ],
    // 即使工作区工具出错后还没有后续助手文字，shell / bash / mcp_tool / read 也绝不能算渠道鉴权报错
    [{ id: 'u1', role: 'user', text: 'x' }, { id: 'c1', role: 'tool', toolName: 'shell', status: 'error', text: '401 Unauthorized', toolError: '403 Forbidden invalid_api_key' }],
    [{ id: 'u1', role: 'user', text: 'x' }, { id: 'c1', role: 'tool', toolName: 'bash', status: 'error', text: 'HTTP 401 Unauthorized' }],
    [{ id: 'u1', role: 'user', text: 'x' }, { id: 'c1', role: 'tool', toolName: 'mcp_tool', status: 'error', toolError: '401 Unauthorized' }],
    // 本轮中途曾出现协议 error / ⚠ 系统瞬时 401 重试告警，但随后恢复并正常吐出非报错助手回复
    [
      { id: 'u1', role: 'user', text: 'x' },
      { id: 'e1', role: 'tool', toolName: 'error', status: 'error', text: 'Reconnecting... 1/5 (401 Unauthorized)' },
      { id: 'a1', role: 'assistant', text: '已部署到生产环境。' },
    ],
    [
      { id: 'u1', role: 'user', text: 'x' },
      { id: 's1', role: 'system', text: '⚠️ transient upstream 403 Forbidden, retrying...' },
      { id: 'a1', role: 'assistant', text: '重试成功，任务已完成。' },
    ],
    [{ id: 'u1', role: 'user', text: 'x' }, { id: 'c1', role: 'tool', toolName: 'error', status: 'done', text: '401 Unauthorized' }],
    [],
  ]) {
    const tab = { id: 't', messages }
    const shell = shellNoteAuthFailure()
    assert.equal(shell.note(tab), false, JSON.stringify(messages.map(message => message.text)))
    assert.deepEqual(shell.pushed, [])
  }

  // WorkBuddy 真实鉴权报错即使 error 卡片排在 assistant('401 Unauthorized') 前面，同样能识别
  assert.equal(isErrorShapedMessage({ role: 'tool', toolName: 'shell', status: 'error', text: '401 Unauthorized' }), false)
  assert.equal(isErrorShapedMessage({ role: 'tool', toolName: 'error', status: 'error', text: '401 Unauthorized' }), true)
  assert.equal(isErrorShapedMessage({ role: 'tool', rawType: 'error', status: 'error', text: '401 Unauthorized' }), true)
  const wbReverse = {
    id: 't-wb-rev',
    messages: [
      { id: 'u1', role: 'user', text: '只回复 OK' },
      { id: 'c1', role: 'tool', toolName: 'error', status: 'error', text: '401 Unauthorized' },
      { id: 'a1', role: 'assistant', text: '401 Unauthorized' },
    ],
  }
  assert.equal(shellNoteAuthFailure().note(wbReverse), true)

  // 连续两轮都真实 401 时：推入新一轮提示前先去重旧条目，不跨轮堆叠两条横幅
  const stacked = {
    id: 't-stack',
    messages: [
      { id: 'u1', role: 'user', text: '第一次' },
      { id: 'a1', role: 'assistant', text: AGY_RAW_401 },
      { id: 'm-old', role: 'system', text: 'agent.authFailureHint', _action: 'settings', _authFailure: true },
      { id: 'u2', role: 'user', text: '第二次' },
      { id: 'a2', role: 'assistant', text: AGY_RAW_401 },
    ],
  }
  assert.equal(shellNoteAuthFailure().note(stacked), true)
  assert.equal(stacked.messages.filter(m => m._authFailure).length, 1, 'deduplicates prior turn auth hint')
  assert.equal(stacked.messages.at(-1)?._authFailure, true)

  // 入口在回合结束时检查；用户主动停止的那一轮不看。
  const shell = read(SHELL)
  const start = shell.indexOf('function onOrderedAgentDone(payload) {')
  const end = shell.indexOf('\nfunction ', start + 1)
  const done = shell.slice(start, end)
  assert.match(done, /^function onOrderedAgentDone\(payload\) \{\r?\n {2}if \(heldStream\.done\(payload\)\) return[\s\S]{0,260}?onAgentDone\(payload\)/)
  assert.match(done, /if \(payload\?\.reason !== 'aborted'\) \{[\s\S]{0,160}noteTurnAuthFailure\(failedChat\)/)
})

/** 取出共用壳的 noteTurnAborted，在最小的替身上执行。 */
function shellNoteTurnAborted() {
  const source = read(SHELL)
  const start = source.indexOf('function noteTurnAborted(payload) {')
  const end = source.indexOf('\n}', start) + 2
  assert.ok(start >= 0 && end > start, 'noteTurnAborted must remain inspectable')
  const chats = new Map()
  const pushed = []
  const calls = { scrolled: [], saved: 0 }
  const note = new Function(
    'findChatBySessionKey', 'pushTabMessage', 'nextMsgId', 't', 'smartScrollToBottom', 'saveHistory',
    `${source.slice(start, end)}\nreturn noteTurnAborted;`,
  )(
    sessionId => chats.get(sessionId) || null,
    (tab, message) => { tab.messages.push(message); pushed.push(message) },
    () => 'm-stop',
    key => key,
    id => calls.scrolled.push(id),
    () => { calls.saved += 1 },
  )
  return { note, chats, pushed, calls }
}

test('shared shell: a turn the user stopped leaves an "aborted" line after the partial reply, once, and it is saved with the conversation', () => {
  // 真机回归（regression-report 第 6 节第 3 条）：停止后 Antigravity 留着半截回复、没有标记；WorkBuddy 那一轮
  // 还没收到完整的文字块就被停掉了，看起来什么都不剩。两种情况都在对话里留一条“已中断”。
  for (const partial of ['146\n147\n', '']) {
    const shell = shellNoteTurnAborted()
    const tab = { id: 't1', messages: [{ id: 'u1', role: 'user', text: '数到 1000' }, { id: 'a1', role: 'assistant', text: partial }] }
    shell.chats.set('s1', tab)
    assert.equal(shell.note({ sessionId: 's1', reason: 'aborted' }), true)
    assert.deepEqual(shell.pushed, [{ id: 'm-stop', role: 'system', text: 'agent.aborted' }])
    assert.equal(tab.messages[1].text, partial, 'the reply received so far is neither rewritten nor removed')
    assert.equal(tab.messages.length, 3)
    assert.deepEqual(shell.calls, { scrolled: ['t1'], saved: 1 }, 'the line is saved with the rest of the conversation')
    // 同一个回合的 done 重复到达：不重复记
    assert.equal(shell.note({ sessionId: 's1', reason: 'aborted' }), false)
    assert.equal(shell.pushed.length, 1)
    // 下一轮再被停止：照常再记一条
    tab.messages.push({ id: 'u2', role: 'user', text: '再数一次' })
    assert.equal(shell.note({ sessionId: 's1', reason: 'aborted' }), true)
    assert.equal(shell.pushed.length, 2)
  }
  // 找不到对应的会话：不记
  assert.equal(shellNoteTurnAborted().note({ sessionId: 'missing', reason: 'aborted' }), false)
  assert.equal(shellNoteTurnAborted().note({ reason: 'aborted' }), false)

  // 入口在回合结束时：只有以“被停止”收尾才记（出错的回合另有鉴权失败的检查）。
  const shell = read(SHELL)
  const start = shell.indexOf('function onOrderedAgentDone(payload) {')
  const done = shell.slice(start, shell.indexOf('\nfunction ', start + 1))
  assert.match(done, /if \(payload\?\.reason === 'aborted'\) noteTurnAborted\(payload\)/)
  assert.equal((done.match(/noteTurnAborted\(/g) || []).length, 1, 'a completed or failed turn leaves no such line')
  // 标记就是一条普通系统消息：不带新字段，照常存盘、恢复——不涉及历史格式。
  const noteSource = shell.slice(shell.indexOf('function noteTurnAborted(payload) {'), shell.indexOf('\n}', shell.indexOf('function noteTurnAborted(payload) {')) + 2)
  assert.doesNotMatch(noteSource, /_[a-zA-Z]+\s*:/, 'no new persisted field on the marker')
  const chat = { id: 'c1', sessionId: 's1', messages: [{ id: 'u1', role: 'user', text: 'x' }, { id: 'm-stop', role: 'system', text: '已中断' }] }
  for (const build of [buildPersistableAntigravityChat, buildPersistableCodebuddyChat]) {
    assert.deepEqual(build(chat).messages, chat.messages, `${build.name}: the marker persists with the messages`)
  }
  for (const locale of ['zh-CN', 'en']) {
    assert.equal(typeof JSON.parse(read(`src/locales/${locale}.json`)).agent.aborted, 'string', `${locale}: agent.aborted (already used by Claude Code)`)
  }
})

test('WorkBuddy: an error card whose text is an auth failure is titled as such instead of "Tool"', () => {
  let n = 0
  const errorCard = (itemText, options = {}) => {
    const tab = {
      id: 'c1', sessionId: 's1', cwd: '', messages: [], thinking: true, _awaitingDone: true,
      currentAssistantId: null, metrics: null, model: null, cliSessionId: '', filePath: '',
    }
    const stream = useCodebuddyAgentStream({
      tabs: { value: [tab] }, projects: { value: [{ id: 'p1', chats: [tab] }] }, getActiveProjectId: () => 'p1',
      isPanelActive: { value: true }, onBackgroundTaskDone() {}, scrollBottom() {}, saveHistory() {},
      nextMsgId: () => `m${++n}`,
      isWriteTool: () => false, isEditTool: () => false, isBashTool: () => false, isReadTool: () => false,
      inferToolFailureFromText: () => false,
      createToolMessage: item => ({ id: `m${++n}`, role: 'tool', ...item }),
      onNewMessage() {}, trimMessages() {},
      ...options,
    })
    stream.onAgentMessage({ sessionId: 's1', msg: { _runId: 'r1', type: 'item.completed', item: { type: 'error', call_id: 'cb-error-1', text: itemText } } })
    return tab.messages[tab.messages.length - 1]
  }
  const labelled = { authFailureLabel: () => 'AUTH_FAILED_LABEL' }
  assert.equal(errorCard('401 Unauthorized', labelled).activityLabel, 'AUTH_FAILED_LABEL')
  assert.equal(errorCard('{"error":{"code":"1000","message":"身份验证失败。"}}', labelled).activityLabel, 'AUTH_FAILED_LABEL')
  assert.equal(errorCard('tool execution failed', labelled).activityLabel, '', 'other failures fall back to localized tool.error via toolMeta')
  assert.equal(errorCard('401 Unauthorized').activityLabel, '', 'without an auth override label the card uses localized tool.error')
  assert.equal(errorCard('401 Unauthorized', labelled).status, 'error')
})

test('the explanation carries a configure entry and a manual dismiss button across all 4 providers', () => {
  const card = read(`${AGENT_COMMON}/components/messages/SystemMessageCard.vue`)
  const claudeCard = read('packages/agent/src/components/claudeCode/components/messages/SystemMessageCard.vue')
  for (const [label, sfc] of [['agentCommon', card], ['claudeCode', claudeCard]]) {
    assert.match(sfc, /v-else-if="msg\._action && runAction" class="msg-system msg-system--action"/, label)
    assert.match(sfc, /@click="runAction\(msg\._action\)"/, label)
    assert.match(sfc, /\{\{ \$t\(ACTION_LABELS\[msg\._action\] \|\| 'agent\.composerOpenSettings'\) \}\}/, label)
    assert.match(sfc, /inject\('agentMessageAction', null\)/, label)
    assert.match(sfc, /inject\('agentMessageDismiss', null\)/, label)
    assert.match(sfc, /v-if="\(msg\._authFailure \|\| msg\._dismissible\) && dismissMessage"/, label)
    assert.match(sfc, /@click="dismissMessage\(msg\)"/, label)
    assert.match(sfc, /\$t\('common\.close'\)/, label)
  }
  assert.match(card, /v-else class="msg-system">\{\{ msg\.text \}\}<\/div>/, 'a system line without an action is unchanged')

  const shell = read(SHELL)
  assert.match(shell, /provide\('agentMessageAction', action => \{\r?\n {2}if \(action === 'settings'\) openSettings\(\)\r?\n\}\)/)
  assert.match(shell, /provide\('agentMessageDismiss', msg => \{\r?\n {2}dismissTabSystemMessage\(msg\)\r?\n\}\)/)
  assert.match(shell, /authFailureLabel: \(\) => t\('agent\.authFailureCardLabel'\)/)
  assert.match(read(`${AGENT_COMMON}/composables/createAgentStreamComposable.mjs`), /activityLabel: handler\.activityLabel\?\.\(item\) \|\| getActivityLabel\(toolName\)/)
  for (const locale of ['zh-CN', 'en']) {
    const dict = JSON.parse(read(`src/locales/${locale}.json`))
    for (const key of ['authFailureHint', 'authFailureCardLabel', 'probeAuthFailed', 'composerOpenSettings']) {
      assert.ok(dict.agent[key], `${locale}: agent.${key}`)
    }
    assert.ok(dict.common?.close, `${locale}: common.close`)
  }
})

test('shared shell: auth failure hints self-heal across restore, channel save/switch, new send, normal stream output, clean turn done, and manual dismiss', async () => {
  const source = read(SHELL)
  const sliceFn = decl => {
    const start = source.indexOf(decl)
    const end = source.indexOf('\n}', start) + 2
    assert.ok(start >= 0 && end > start, `${decl} must remain inspectable`)
    return source.slice(start, end)
  }

  // ⑤ makeRestoredChat：冷启动从 panel-state.json 恢复历史消息时自动洗净新旧形态残留提示，正常系统消息保留
  const makeRestored = new Function(
    'MAX_MESSAGES', 'runtime', 'resolveRunMode', 'profile', 'providerDefaults', 'history', 't',
    `${sliceFn('function markMessagesFromHistory(messages) {')}\n${sliceFn('function makeRestoredChat(c, messages) {')}\nreturn makeRestoredChat;`,
  )(
    60,
    codeBuddyPanelProfile.runtime,
    (prof, mode) => ({ id: mode || prof.defaultRunMode }),
    codeBuddyPanelProfile,
    { value: {} },
    codeBuddyPanelProfile.history,
    key => (key === 'agent.authFailureHint' ? 'API Key 无效或没有权限，请检查当前渠道。' : key),
  )
  const restored = makeRestored({ id: 'chat-1', name: '会话', sessionId: 's1' }, [
    { id: 'u1', role: 'user', text: '部署' },
    { id: 'a1', role: 'assistant', text: '已部署到生产环境。' },
    { id: 'm-flagged', role: 'system', text: 'API Key 无效或没有权限，请检查当前渠道。', _action: 'settings', _authFailure: true },
    { id: 'm-legacy', role: 'system', text: 'API Key 无效或没有权限，请检查当前渠道。', _action: 'settings' },
    { id: 'm-aborted', role: 'system', text: '已中断' },
  ])
  assert.deepEqual(restored.messages.map(m => m.id), ['u1', 'a1', 'm-aborted'])

  // ④ handleProviderActivated：保存/切换到有效 API Key 渠道（含同渠道原位改好 Key）时自动清除残留
  const staleChat = {
    id: 'c1',
    messages: [
      { id: 'u1', role: 'user', text: 'hi' },
      { id: 'm-auth', role: 'system', text: 'agent.authFailureHint', _action: 'settings', _authFailure: true },
    ],
  }
  const activeWithStale = {
    id: 'tab-1',
    messages: [
      { id: 'u2', role: 'user', text: 'test' },
      { id: 'm-legacy', role: 'system', text: 'agent.authFailureHint', _action: 'settings' },
    ],
  }
  const sameChannelFixedKey = { authMode: 'apiKey', hasApiKey: true, providerId: 'ch-a', baseUrl: 'https://a.invalid', model: 'model-a' }
  const activated = shellProviderActivated({
    profile: codeBuddyPanelProfile,
    before: sameChannelFixedKey,
    defaults: sameChannelFixedKey,
    chats: [staleChat],
    tab: activeWithStale,
  })
  await activated.handle()
  assert.deepEqual(staleChat.messages.map(m => m.id), ['u1'], 'background chat auth hint cleared on valid channel save')
  assert.deepEqual(activeWithStale.messages.map(m => m.id), ['u2'], 'active tab legacy auth hint cleared even when runtime key unchanged')

  // ② 流式正常非报错助手输出与 turn.completed 自愈清除（报错流式文字 ⚠ 401 不误清）
  const chatsBySession = new Map()
  let savedCount = 0
  const streamHelpers = new Function(
    'findChatBySessionKey', 'findTurnAuthFailure', 'isAuthFailureSystemHint',
    'isAuthFailureText', 'isErrorShapedMessage', 'saveHistory', 't',
    `${sliceFn('function clearTabAuthFailureHints(')}\n`
      + `${sliceFn('function hasPotentialAuthFailureHint(')}\n`
      + `${sliceFn('function extractNormalStreamAssistantText(')}\n`
      + `${sliceFn('function healTabAuthFailureOnStreamMessage(')}\n`
      + 'return { clearTabAuthFailureHints, healTabAuthFailureOnStreamMessage };',
  )(
    sid => chatsBySession.get(sid) || null,
    findTurnAuthFailure,
    isAuthFailureSystemHint,
    isAuthFailureText,
    isErrorShapedMessage,
    () => { savedCount += 1 },
    key => key,
  )

  const streamTab = {
    id: 'c-stream',
    messages: [
      { id: 'u1', role: 'user', text: '前序失败轮' },
      { id: 'm-auth', role: 'system', text: 'agent.authFailureHint', _action: 'settings', _authFailure: true },
      { id: 'u2', role: 'user', text: '新轮次' },
      { id: 'a2', role: 'assistant', text: AGY_RAW_401 },
    ],
  }
  chatsBySession.set('s-stream', streamTab)
  assert.equal(
    streamHelpers.healTabAuthFailureOnStreamMessage({
      sessionId: 's-stream',
      msg: { type: 'assistant', message: { content: [{ type: 'text', text: AGY_RAW_401 }] } },
    }),
    false,
    'error-shaped 401 assistant text must not prematurely clear the hint',
  )
  assert.equal(streamTab.messages.some(m => m._authFailure), true)

  // 正常流式助手文字到达 → 立即自愈清除并落盘
  streamTab.messages[3] = { id: 'a2', role: 'assistant', text: '已部署到生产环境。' }
  assert.equal(
    streamHelpers.healTabAuthFailureOnStreamMessage({
      sessionId: 's-stream',
      msg: { type: 'item.completed', item: { type: 'agent_message', text: '已部署到生产环境。' } },
    }),
    true,
  )
  assert.equal(streamTab.messages.some(m => m._authFailure), false)
  assert.equal(savedCount, 1)

  // ① sendMessage 含发送前自愈清除，③ onOrderedAgentDone 含无鉴权报错收尾自愈清除，手动关闭 dismissTabSystemMessage 可精确移除
  const sendFnSource = source.slice(source.indexOf('async function sendMessage('), source.indexOf('\nfunction sendFromStatusBar('))
  assert.match(sendFnSource, /clearTabAuthFailureHints\(tab\)/)
  const doneFnSource = source.slice(source.indexOf('function onOrderedAgentDone(payload) {'), source.indexOf('\n// 输入法组字期间'))
  assert.match(doneFnSource, /if \(!findTurnAuthFailure\(withoutHints\)\) \{\r?\n {8}clearTabAuthFailureHints\(failedChat, \{ save: true \}\)/)

  let dismissSaves = 0
  const dismissMsg = { id: 'm-dismiss', role: 'system', text: 'agent.authFailureHint', _action: 'settings', _authFailure: true }
  const dismissTab = { id: 't-dismiss', messages: [{ id: 'u1', role: 'user', text: 'hi' }, dismissMsg] }
  const dismissFn = new Function(
    'activeTab', 'projects', 'saveHistory',
    `${sliceFn('function dismissTabSystemMessage(')}\nreturn dismissTabSystemMessage;`,
  )(ref(dismissTab), ref([{ chats: [dismissTab] }]), () => { dismissSaves += 1 })
  assert.equal(dismissFn({ id: 'm-dismiss' }), true)
  assert.deepEqual(dismissTab.messages.map(m => m.id), ['u1'])
  assert.equal(dismissSaves, 1)
})

// ── 发送被拦截的消息不伪装成已发送；拦截原因按真实原因说（2026-12-18 真机回归第 6 节第 6 条）──

test('shared shell: a blocked send keeps the bubble but marks it "not sent", and the marker really re-renders', () => {
  const shell = read(SHELL)
  const start = shell.indexOf('// 非 queueable 拒绝：')
  const end = shell.indexOf('runtime.markIdle(tab)', start)
  const rejected = shell.slice(start, end)
  // 标记写在会话数组里取出来的那一份上（storedMsg），不是入栈前的原始对象：原始对象不经过响应式代理。
  assert.match(rejected, /const storedMsg = tab\.messages\[tab\.messages\.indexOf\(userMsg\)\] \|\| userMsg\r?\n {4}storedMsg\.notSent = true\r?\n {4}(?:\/\/[^\n]*\r?\n {4})*storedMsg\[history\.notAcceptedField\] = true/, 'marked before the bubble is left in place')
  assert.doesNotMatch(shell, /userMsg\.notSent = true|userMsg\[history\.notAcceptedField\] = true/, 'the raw object pushed earlier is not the one the list renders')
  // 排队的那种拒绝（之后还会自动发出）不标记：标记只出现在非排队的分支里。
  assert.equal((shell.match(/storedMsg\.notSent = true/g) || []).length, 1)

  // 真的会重新渲染：真机验证时发现改原始对象不触发更新，气泡上一直不出现“未发送”。
  // 这里的会话是响应式的，与面板里一样；从数组里取出来再改，依赖它的渲染就会重跑。
  const tab = reactive({ id: 't1', messages: [] })
  const userMsg = { id: 'u1', role: 'user', text: '只回复 OK' }
  tab.messages.push(userMsg)
  let renders = 0
  const shown = computed(() => { renders += 1; return tab.messages.map(message => message.notSent === true) })
  assert.deepEqual(shown.value, [false])
  const markStart = shell.indexOf('const storedMsg = tab.messages[tab.messages.indexOf(userMsg)] || userMsg')
  const mark = new Function('tab', 'userMsg', 'history', `${shell.slice(markStart, end)}\nreturn true`)
  mark(tab, userMsg, { notAcceptedField: '_stubRejected' })
  assert.deepEqual(shown.value, [true], 'the row the list renders shows the marker')
  assert.equal(renders, 2, 'and the row is rendered again')
  assert.equal(userMsg.notSent, true, 'the same message object is what gets saved')
  assert.equal(userMsg._stubRejected, true)
  // 不在数组里了（比如已被裁掉）：退回原始对象，不报错。
  const trimmed = reactive({ id: 't2', messages: [] })
  assert.doesNotThrow(() => mark(trimmed, { id: 'gone' }, { notAcceptedField: '_stubRejected' }))

  // 气泡上的标记：v-memo 的依赖里有 notSent，否则拦截回来时这一行不会重新渲染。
  assert.match(read(`${AGENT_COMMON}/components/messages/MessageList.vue`), /v-memo="[^\n]*\bblock\.msg\.notSent\b[^\n]*"/)
  const bubble = read(`${AGENT_COMMON}/components/messages/UserMessageBubble.vue`)
  assert.match(bubble, /<div v-if="msg\.notSent" class="not-sent-tag">\{\{ \$t\('agent\.messageNotSent'\) \}\}<\/div>/)
  assert.match(bubble, /class="user-bubble"\r?\n\s*:class="\{\r?\n\s*'not-sent': msg\.notSent,/)
  for (const locale of ['zh-CN', 'en']) {
    assert.ok(JSON.parse(read(`src/locales/${locale}.json`)).agent.messageNotSent, `${locale}: agent.messageNotSent`)
  }
})

test('the reason for a blocked send is the real one: no channel in use is no longer reported as a missing API Key', () => {
  // 没有任何渠道被启用 → no_active_channel（两家的主进程都给出可以照着做的说明）；启用中的渠道没填 Key → api_key_missing。
  const workbuddy = read('packages/agent/electron/codebuddyAgent.js')
  assert.match(workbuddy, /launchFailure = runtime\.providerId\s*\r?\n\s*\? \{ reason: 'api_key_missing', error: lt\('codebuddy\.apiKeyMissing'\) \}\s*\r?\n\s*: \{ reason: 'no_active_channel', error: lt\('codebuddy\.noActiveChannel'\) \}/)
  const antigravity = read('packages/agent/electron/antigravityAgent.js')
  assert.match(antigravity, /readiness\.reason === 'no_active_channel'\s*\r?\n\s*\? lt\('antigravity\.noActiveChannel'\)/)
  const readiness = read('packages/agent/electron/antigravity/readiness.js')
  // 只看有没有使用中的渠道：全新环境连渠道列表都还没有（source 是 runtime），同样说“没有启用中的渠道”
  // （真机验证：只认 source=provider 时全新环境仍然报 api_key_missing）。
  assert.match(readiness, /const hasChannel = Boolean\(String\(providerId \|\| ''\)\.trim\(\)\)/)
  assert.match(readiness, /reason: hasChannel \? 'api_key_missing' : 'no_active_channel'/)
  assert.doesNotMatch(readiness, /source === 'provider'/)
  // 主进程两份语言里都有这句说明。
  const mainLocale = read('packages/agent/electron/localeHelper.js')
  assert.match(mainLocale, /'codebuddy\.noActiveChannel': '[^']*WorkBuddy[^']*'/)
  assert.match(mainLocale, /'antigravity\.noActiveChannel': '[^']*Antigravity[^']*'/)
  assert.equal((mainLocale.match(/codebuddy\.noActiveChannel/g) || []).length, 2, 'zh-CN and en')
  assert.equal((mainLocale.match(/antigravity\.noActiveChannel/g) || []).length, 2, 'zh-CN and en')

  // “没有渠道被启用”属于配置问题：输入框下方照旧给出“去配置”。
  assert.equal(isConfigurationSendRejection({ reason: 'no_active_channel', detail: '没有启用中的 WorkBuddy 渠道，请先在设置里启用或添加一条渠道。' }), true)
  assert.equal(isConfigurationSendRejection({ reason: 'AGY_NOT_READY', detail: '没有启用中的 Antigravity 渠道，请先在设置里启用或添加一条渠道。' }), true)
  assert.equal(isConfigurationSendRejection({ reason: 'session_already_running', detail: '' , busy: true }), false)
  assert.equal(isConfigurationSendRejection({ reason: 'missing_session_id', detail: 'missing_session_id' }), false, 'unrelated reasons keep their classification')
})
