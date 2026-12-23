import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRenderer, h, nextTick, reactive, ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'

import { useChatSession } from '../packages/agent/src/composables/useChatSession.js'
import { useChatStream } from '../packages/agent/src/composables/useChatStream.js'
import {
  SIDE_ASK_EVENT,
  clearPendingSideAsks,
  dispatchSideAskRequest,
  resetLinkedSideAskThreads,
} from '../packages/agent/src/components/agentCommon/utils/sideAskBus.mjs'
import { checkStyle, checkTemplate, loadLocales, loadSfc, translateWith } from './helpers/sfc-ssr.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function createDeferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function flushAsync(ms = 0) {
  if (ms > 0) {
    await new Promise(r => setTimeout(r, ms))
  }
  await nextTick()
  await Promise.resolve()
  await nextTick()
}

// ---------------------------------------------------------------------------
// Minimal Vue 3 custom renderer + mock browser environment for SFC integration
// ---------------------------------------------------------------------------

function createVNodeElement(tag) {
  return {
    nodeType: 1,
    tag,
    props: {},
    propListeners: {},
    domListeners: {},
    style: {},
    value: '',
    scrollTop: 0,
    scrollHeight: 600,
    clientHeight: 300,
    children: [],
    parentNode: null,
    focus() {},
    select() {},
    setSelectionRange() {},
    scrollTo(opts) {
      if (opts && typeof opts.top === 'number') this.scrollTop = opts.top
    },
    querySelectorAll() {
      return []
    },
    contains(target) {
      let cur = target
      while (cur) {
        if (cur === this) return true
        cur = cur.parentNode
      }
      return false
    },
    getBoundingClientRect() {
      return { top: 100, bottom: 128, left: 40, right: 200, width: 160, height: 28 }
    },
    addEventListener(type, fn) {
      if (!this.domListeners[type]) this.domListeners[type] = new Set()
      this.domListeners[type].add(fn)
    },
    removeEventListener(type, fn) {
      this.domListeners[type]?.delete(fn)
    },
  }
}

function createTestVueRenderer(teleportBody) {
  return createRenderer({
    createElement: createVNodeElement,
    createText: text => ({ nodeType: 3, text: String(text ?? ''), parentNode: null }),
    createComment: text => ({ nodeType: 8, text: String(text ?? ''), parentNode: null }),
    setText(node, text) { node.text = String(text ?? '') },
    setElementText(el, text) {
      el.children = text ? [{ nodeType: 3, text: String(text), parentNode: el }] : []
    },
    insert(child, parent, anchor = null) {
      if (!child || !parent) return
      if (child.parentNode) {
        const oldIdx = child.parentNode.children.indexOf(child)
        if (oldIdx >= 0) child.parentNode.children.splice(oldIdx, 1)
      }
      child.parentNode = parent
      if (anchor) {
        const idx = parent.children.indexOf(anchor)
        if (idx >= 0) {
          parent.children.splice(idx, 0, child)
          return
        }
      }
      parent.children.push(child)
    },
    remove(child) {
      if (!child?.parentNode) return
      const idx = child.parentNode.children.indexOf(child)
      if (idx >= 0) child.parentNode.children.splice(idx, 1)
      child.parentNode = null
    },
    parentNode: node => node?.parentNode || null,
    nextSibling(node) {
      const p = node?.parentNode
      if (!p) return null
      const idx = p.children.indexOf(node)
      return idx >= 0 && idx + 1 < p.children.length ? p.children[idx + 1] : null
    },
    querySelector: sel => (sel === 'body' ? teleportBody : null),
    setScopeId(el, id) { el.props[id] = '' },
    cloneNode(el) {
      const copy = createVNodeElement(el.tag || 'div')
      copy.props = { ...el.props }
      copy.style = { ...el.style }
      copy.value = el.value
      return copy
    },
    insertStaticContent(content, parent) {
      const staticEl = createVNodeElement('static')
      const cleanText = String(content || '').replace(/<[^>]+>/g, ' ').trim()
      if (cleanText) staticEl.children.push({ nodeType: 3, text: cleanText, parentNode: staticEl })
      staticEl.parentNode = parent
      parent?.children.push(staticEl)
      return [staticEl, staticEl]
    },
    patchProp(el, key, _prev, next) {
      if (key.startsWith('on') && key.length > 2) {
        const evName = key.slice(2).toLowerCase()
        el.propListeners[evName] = next ? new Set(Array.isArray(next) ? next : [next]) : new Set()
        el.props[key] = next
      } else if (key === 'innerHTML') {
        el.props.innerHTML = next
        el.children = next ? [{ nodeType: 3, text: String(next), parentNode: el }] : []
      } else if (key === 'value') {
        el.value = next == null ? '' : String(next)
        el.props.value = next
      } else if (key === 'class') {
        el.props.class = Array.isArray(next)
          ? next.filter(Boolean).join(' ')
          : (typeof next === 'object' && next
              ? Object.entries(next).filter(([, v]) => v).map(([k]) => k).join(' ')
              : String(next || ''))
      } else if (key === 'style' && next && typeof next === 'object') {
        Object.assign(el.style, next)
      } else {
        el.props[key] = next
      }
    },
  })
}

function getText(node) {
  if (!node) return ''
  if (node.nodeType === 3) return node.text || ''
  if (node.nodeType !== 1) return ''
  return (node.children || []).map(getText).join('')
}

function findAllNodes(root, predicate, out = []) {
  if (!root || root.nodeType !== 1) return out
  if (predicate(root)) out.push(root)
  for (const child of root.children || []) {
    findAllNodes(child, predicate, out)
  }
  return out
}

function hasClass(node, cls) {
  return String(node?.props?.class || '').split(/\s+/).includes(cls)
}

function dispatchNodeEvent(node, type, extra = {}) {
  const event = {
    type,
    target: node,
    currentTarget: node,
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true },
    stopPropagation() {},
    ...extra,
  }
  for (const fn of node.domListeners?.[type] || []) {
    if (typeof fn === 'function') fn(event)
  }
  for (const fn of node.propListeners?.[type] || []) {
    if (typeof fn === 'function') fn(event)
  }
  return event
}

function withMockEnvironment(fn) {
  return async () => {
    const winListeners = new Map()
    const docListeners = new Map()
    const storage = new Map()
    const teleportBody = createVNodeElement('body')

    const fakeWindow = {
      innerWidth: 1280,
      innerHeight: 800,
      electronAPI: {},
      addEventListener(type, cb) {
        if (!winListeners.has(type)) winListeners.set(type, new Set())
        winListeners.get(type).add(cb)
      },
      removeEventListener(type, cb) {
        winListeners.get(type)?.delete(cb)
      },
      dispatchEvent(ev) {
        for (const cb of winListeners.get(ev?.type) || []) cb(ev)
        return true
      },
    }
    const fakeDocument = {
      body: teleportBody,
      addEventListener(type, cb) {
        if (!docListeners.has(type)) docListeners.set(type, new Set())
        docListeners.get(type).add(cb)
      },
      removeEventListener(type, cb) {
        docListeners.get(type)?.delete(cb)
      },
      querySelector: sel => (sel === 'body' ? teleportBody : null),
    }
    const fakeLocalStorage = {
      getItem: k => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: k => storage.delete(k),
    }
    class FakeCustomEvent {
      constructor(type, init = {}) {
        this.type = type
        this.detail = init.detail
      }
    }

    const saved = {
      window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
      document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
      localStorage: Object.getOwnPropertyDescriptor(globalThis, 'localStorage'),
      CustomEvent: Object.getOwnPropertyDescriptor(globalThis, 'CustomEvent'),
      requestAnimationFrame: Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame'),
      cancelAnimationFrame: Object.getOwnPropertyDescriptor(globalThis, 'cancelAnimationFrame'),
    }

    Object.defineProperty(globalThis, 'window', { value: fakeWindow, configurable: true, writable: true })
    Object.defineProperty(globalThis, 'document', { value: fakeDocument, configurable: true, writable: true })
    Object.defineProperty(globalThis, 'localStorage', { value: fakeLocalStorage, configurable: true, writable: true })
    Object.defineProperty(globalThis, 'CustomEvent', { value: FakeCustomEvent, configurable: true, writable: true })
    Object.defineProperty(globalThis, 'requestAnimationFrame', {
      value: cb => setTimeout(cb, 0),
      configurable: true,
      writable: true,
    })
    Object.defineProperty(globalThis, 'cancelAnimationFrame', {
      value: id => clearTimeout(id),
      configurable: true,
      writable: true,
    })

    try {
      await fn({ teleportBody })
    } finally {
      for (const [k, desc] of Object.entries(saved)) {
        if (desc) Object.defineProperty(globalThis, k, desc)
        else delete globalThis[k]
      }
    }
  }
}

/** Create an interactive mock Electron chat harness supporting multi-chatId concurrent streams */
function createMockChatBackend(initialSessions = []) {
  const diskSessions = new Map()
  for (const s of initialSessions) {
    diskSessions.set(s.id, JSON.parse(JSON.stringify(s)))
  }

  const saveLog = []
  const deletedIds = []
  const abortedChatIds = []
  const streamControllers = new Map()
  const chunkListeners = new Set()
  const thinkingListeners = new Set()
  const toolStartListeners = new Set()
  const toolDeltaListeners = new Set()

  let listDelayMs = 0
  let getDelayMs = 0
  let channelsDelayMs = 0
  let streamHook = null
  let titleGenerator = null

  const electronAPI = {
    chatListChannels: async () => {
      if (channelsDelayMs > 0) await new Promise(r => setTimeout(r, channelsDelayMs))
      return {
        channels: [
          {
            id: 'ch-claude-main',
            agentType: 'claude',
            name: 'Main Claude',
            defaultModel: 'claude-sonnet-4-6',
            models: ['claude-sonnet-4-6', 'claude-opus-4-6'],
            isActive: true,
            hasApiKey: true,
          },
        ],
        totalProviders: 1,
      }
    },
    chatListSessions: async () => {
      if (listDelayMs > 0) await new Promise(r => setTimeout(r, listDelayMs))
      const sessions = [...diskSessions.values()]
        .map(s => ({
          id: s.id,
          title: s.title || '',
          createdAt: s.createdAt || 0,
          updatedAt: s.updatedAt || 0,
          provider: s.provider || 'claude',
          providerId: s.providerId || '',
          model: s.model || '',
          pinned: !!s.pinned,
          sourceMeta: s.sourceMeta || null,
        }))
        .sort((a, b) => (Number(b.pinned) - Number(a.pinned)) || ((b.updatedAt || 0) - (a.updatedAt || 0)))
      return { sessions }
    },
    chatGetSession: async (id) => {
      if (getDelayMs > 0) await new Promise(r => setTimeout(r, getDelayMs))
      const found = diskSessions.get(id)
      return found ? JSON.parse(JSON.stringify(found)) : null
    },
    chatSaveSession: async (id, data) => {
      const copy = JSON.parse(JSON.stringify(data))
      diskSessions.set(id, copy)
      saveLog.push({ id, snapshot: copy })
      return true
    },
    chatDeleteSession: async (id) => {
      deletedIds.push(id)
      diskSessions.delete(id)
      return true
    },
    chatDirectStream: async (payload) => {
      const deferred = createDeferred()
      streamControllers.set(payload.chatId, { payload, ...deferred })
      if (typeof streamHook === 'function') {
        streamHook({ payload, ...deferred })
      }
      return deferred.promise
    },
    chatDirectAbort: async ({ chatId }) => {
      abortedChatIds.push(chatId)
      const ctrl = streamControllers.get(chatId)
      if (ctrl) {
        ctrl.resolve({
          text: '',
          thinking: '',
          toolCalls: [],
          stopReason: 'aborted',
          aborted: true,
        })
      }
      return true
    },
    chatGenerateTitle: async (payload) => {
      if (typeof titleGenerator === 'function') {
        return titleGenerator(payload)
      }
      return ''
    },
    onChatStreamChunk: (cb) => {
      chunkListeners.add(cb)
      return () => chunkListeners.delete(cb)
    },
    onChatStreamThinking: (cb) => {
      thinkingListeners.add(cb)
      return () => thinkingListeners.delete(cb)
    },
    onChatStreamToolStart: (cb) => {
      toolStartListeners.add(cb)
      return () => toolStartListeners.delete(cb)
    },
    onChatStreamToolDelta: (cb) => {
      toolDeltaListeners.add(cb)
      return () => toolDeltaListeners.delete(cb)
    },
  }

  return {
    electronAPI,
    diskSessions,
    saveLog,
    deletedIds,
    abortedChatIds,
    streamControllers,
    setDelays({ list = 0, get = 0, channels = 0 } = {}) {
      listDelayMs = list
      getDelayMs = get
      channelsDelayMs = channels
    },
    setStreamHook(fn) { streamHook = fn },
    setTitleGenerator(fn) { titleGenerator = fn },
    emitChunk(chatId, text) {
      for (const cb of chunkListeners) cb({ chatId, text })
    },
    emitThinking(chatId, text) {
      for (const cb of thinkingListeners) cb({ chatId, text })
    },
  }
}

async function mountFullChatView({ teleportBody, routeState }) {
  const locales = loadLocales()
  const t = translateWith(locales, 'zh')
  const te = key => key.split('.').reduce((n, p) => (n == null ? undefined : n[p]), locales.zh) !== undefined
  const pinia = createPinia()
  setActivePinia(pinia)

  const StubChild = { render: () => h('div') }
  const VoiceMicButtonStub = {
    props: ['textarea', 'getText', 'setText', 'scopeKey', 'onCommitScopeDraft', 'priority'],
    setup(_props, { expose }) {
      expose({
        isListening: ref(false),
        flushBeforeSend: async () => '',
        flushAndStopOnScopeChange() {},
      })
      return () => h('div', { 'data-testid': 'voice-mic-btn' })
    },
  }
  const ConfirmDialogStub = {
    setup(_props, { expose }) {
      expose({ open: async () => true })
      return () => h('div')
    },
  }
  const ApiErrorCardStub = {
    props: ['msg', 'explicitError'],
    setup(props) {
      return () => h('div', { class: 'api-error-card-stub' }, String(props.msg || ''))
    },
  }
  const UserMessageBubbleStub = {
    props: ['msg'],
    setup(props) {
      return () => {
        const blocks = Array.isArray(props.msg?.content) ? props.msg.content : []
        const txt = blocks.filter(b => b?.type === 'text').map(b => b.text).join(' ')
        return h('div', { class: 'user-msg-stub' }, txt)
      }
    },
  }

  const vueI18nStub = { useI18n: () => ({ t, te, locale: { value: 'zh-CN' } }) }
  const vueRouterStub = { useRoute: () => routeState }
  const elPlusStub = { ElMessage: { warning() {}, success() {}, info() {}, error() {} } }

  const chatPresetsMod = await import('../packages/agent/src/components/chat/chatPresets.mjs')
  const attachmentsMod = await import('../packages/agent/src/components/agentCommon/composables/useImageAttachments.js')
  const inputHistoryMod = await import('../packages/agent/src/components/agentCommon/composables/useInputHistory.js')
  const autosizeMod = await import('../packages/agent/src/components/agentCommon/composables/useTextareaAutosize.js')
  const sideAskBusMod = await import('../packages/agent/src/components/agentCommon/utils/sideAskBus.mjs')
  const appPrefsStoreMod = await import('../packages/agent/src/stores/useAppPreferencesStore.js')
  const appPrefsMod = await import('../packages/agent/src/settings/appPreferences.mjs')
  const claudeThemeMod = await import('../packages/agent/src/stores/claudeTheme.js')
  const useChatSessionMod = await import('../packages/agent/src/composables/useChatSession.js')
  const useChatStreamMod = await import('../packages/agent/src/composables/useChatStream.js')
  const chatAdapterMod = await import('../packages/agent/src/workbench/chatAdapter.mjs')
  const surfaceStateMod = await import('../packages/agent/src/workbench/surfaceState.mjs')
  const streamingTextMod = await import('../packages/agent/src/components/agentCommon/composables/useStreamingText.js')

  const { component: SessionList } = loadSfc(
    'packages/agent/src/components/chat/SessionList.vue',
    'lc-session-list',
    { './chatPresets.mjs': chatPresetsMod },
  )

  const { component: MessageBubble } = loadSfc(
    'packages/agent/src/components/chat/MessageBubble.vue',
    'lc-msg-bubble',
    {
      '../agentCommon/render.js': {
        renderContent: text => String(text || ''),
        handleCodeBlockActionClick: async () => {},
      },
      '../agentCommon/markdown.css': {},
      '../agentCommon/components/messages/UserMessageBubble.vue': UserMessageBubbleStub,
      '../agentCommon/components/TokenMetaRow.vue': StubChild,
      '../agentCommon/composables/useStreamingText.js': streamingTextMod,
      '../agentCommon/composables/useRichMarkdownEnhancer.js': { useRichMarkdownEnhancer() {} },
    },
  )

  const { component: MessageList } = loadSfc(
    'packages/agent/src/components/chat/MessageList.vue',
    'lc-msg-list',
    {
      './MessageBubble.vue': MessageBubble,
      './chatPresets.mjs': chatPresetsMod,
      '../agentCommon/components/messages/ApiErrorCard.vue': ApiErrorCardStub,
      '../agentCommon/components/ScrollToBottom.vue': StubChild,
      '../agentCommon/components/ScrollToPrevMsg.vue': StubChild,
      '../agentCommon/components/SelectionCopyBtn.vue': StubChild,
      '../agentCommon/composables/useSelectionCopy.js': {
        useSelectionCopy: () => ({
          showBtn: ref(false),
          btnStyle: ref({}),
          copied: ref(false),
          copySelection() {},
        }),
      },
    },
  )

  const { component: InputArea } = loadSfc(
    'packages/agent/src/components/chat/InputArea.vue',
    'lc-input-area',
    {
      'vue-i18n': vueI18nStub,
      'element-plus': elPlusStub,
      '../agentCommon/components/ImageAttachmentBar.vue': StubChild,
      '../agentCommon/components/VoiceMicButton.vue': VoiceMicButtonStub,
      '../agentCommon/components/ModelPalette.vue': StubChild,
      '../agentCommon/components/ComposerQuotaPopover.vue': StubChild,
      '../agentCommon/composables/useImageAttachments.js': attachmentsMod,
      '../agentCommon/composables/useInputHistory.js': inputHistoryMod,
      '../agentCommon/composables/useTextareaAutosize.js': autosizeMod,
      '../agentCommon/utils/sideAskBus.mjs': sideAskBusMod,
      '../../stores/useAppPreferencesStore.js': appPrefsStoreMod,
      '../../settings/appPreferences.mjs': appPrefsMod,
      './chatPresets.mjs': chatPresetsMod,
    },
  )

  const { component: ChatView } = loadSfc(
    'packages/agent/src/views/ChatView.vue',
    'lc-chat-view',
    {
      'vue-router': vueRouterStub,
      'vue-i18n': vueI18nStub,
      'element-plus': elPlusStub,
      '../stores/claudeTheme.js': claudeThemeMod,
      '../composables/useChatSession.js': useChatSessionMod,
      '../composables/useChatStream.js': useChatStreamMod,
      '../workbench/chatAdapter.mjs': chatAdapterMod,
      '../workbench/surfaceState.mjs': surfaceStateMod,
      '../components/chat/chatPresets.mjs': chatPresetsMod,
      '../components/agentCommon/utils/sideAskBus.mjs': sideAskBusMod,
      '../components/agentCommon/components/ImageLightbox.vue': StubChild,
      '../components/agentCommon/components/ConfirmDialog.vue': ConfirmDialogStub,
      '../components/chat/SessionList.vue': SessionList,
      '../components/chat/MessageList.vue': MessageList,
      '../components/chat/InputArea.vue': InputArea,
    },
  )

  const chatViewRef = ref(null)
  const renderer = createTestVueRenderer(teleportBody)
  const root = createVNodeElement('div')
  const app = renderer.createApp({
    render: () => h(ChatView, { ref: chatViewRef }),
  })
  app.use(pinia)
  app.config.globalProperties.$t = t
  app.component('VoiceMicButton', VoiceMicButtonStub)
  app.component('ModelPalette', StubChild)
  app.component('ComposerQuotaPopover', StubChild)
  app.mount(root)

  return { app, root, chatViewRef }
}

// ---------------------------------------------------------------------------
// 0. SFC Compile & CSS Performance Rule Verification
// ---------------------------------------------------------------------------

test('ChatView, SessionList, MessageList, MessageBubble, and InputArea compile cleanly and obey pure-opacity streaming dot rule', () => {
  for (const [rel, id] of [
    ['packages/agent/src/views/ChatView.vue', 'chk-lc-chat-view'],
    ['packages/agent/src/components/chat/SessionList.vue', 'chk-lc-session-list'],
    ['packages/agent/src/components/chat/MessageList.vue', 'chk-lc-msg-list'],
    ['packages/agent/src/components/chat/MessageBubble.vue', 'chk-lc-msg-bubble'],
    ['packages/agent/src/components/chat/InputArea.vue', 'chk-lc-input-area'],
  ]) {
    const { descriptor } = checkTemplate(rel, id)
    checkStyle(descriptor, path.join(ROOT, rel), id)
  }

  const sessionListSrc = fs.readFileSync(path.join(ROOT, 'packages/agent/src/components/chat/SessionList.vue'), 'utf8')
  assert.match(sessionListSrc, /class="session-streaming-dot"/)
  const keyframesMatch = sessionListSrc.match(/@keyframes\s+session-dot-breathe\s*\{([\s\S]*?)\}\s*\}/)
  assert.ok(keyframesMatch, 'SessionList must define @keyframes session-dot-breathe')
  assert.match(keyframesMatch[1], /opacity\s*:/)
  assert.doesNotMatch(keyframesMatch[1], /box-shadow|background/, 'Streaming dot animation must be pure opacity only')

  const messageListSrc = fs.readFileSync(path.join(ROOT, 'packages/agent/src/components/chat/MessageList.vue'), 'utf8')
  assert.match(messageListSrc, /:key="`\$\{sessionId\}:\$\{idx\}`"/, 'MessageBubble key must be scoped by sessionId')
})

// ---------------------------------------------------------------------------
// Scenario A: Background uninterrupted streaming & multi-session concurrent streams
// ---------------------------------------------------------------------------

test('Scenario A: switching away never aborts active stream; Session A and Session B stream concurrently without cross-session bleed and auto-title in background', withMockEnvironment(async ({ teleportBody }) => {
  const backend = createMockChatBackend()
  window.electronAPI = backend.electronAPI

  const titleDeferredA = createDeferred()
  backend.setTitleGenerator(async ({ messages }) => {
    const firstUser = messages?.[0]?.content?.[0]?.text || ''
    if (firstUser.includes('cos是什么')) return titleDeferredA.promise
    return '神经网络资源评估'
  })

  const routeState = reactive({ path: '/main/codeHub', query: {} })
  const { app, root } = await mountFullChatView({ teleportBody, routeState })
  await flushAsync(20)

  // Session A starts streaming ("cos是什么")
  const sessionAId = backend.saveLog[0]?.id
  assert.ok(sessionAId, 'Initial session A created')

  const textarea = findAllNodes(root, n => hasClass(n, 'chat-textarea'))[0]
  const sendBtn = findAllNodes(root, n => n.props?.['data-testid'] === 'chat-send-btn')[0]
  textarea.value = 'cos是什么'
  dispatchNodeEvent(textarea, 'input')
  await flushAsync()
  dispatchNodeEvent(sendBtn, 'click')
  await flushAsync(10)

  assert.equal(backend.streamControllers.size, 1)
  const [chatIdA, ctrlA] = [...backend.streamControllers.entries()][0]

  // Emit partial chunk to Session A BEFORE switching away
  backend.emitThinking(chatIdA, '思考三角函数定义...')
  backend.emitChunk(chatIdA, 'cos 是')
  await flushAsync()

  // Immediately click "+ 新对话" to create & switch to Session B while Session A is still streaming!
  const newChatBtn = findAllNodes(root, n => hasClass(n, 'new-chat-btn'))[0]
  dispatchNodeEvent(newChatBtn, 'click')
  await flushAsync(15)

  // Session A must NOT be aborted!
  assert.deepEqual(backend.abortedChatIds, [], 'Switching to a new session must NEVER abort Session A')

  // SessionList must display .session-streaming-dot on background-streaming Session A
  const streamingDotsAfterSwitch = findAllNodes(root, n => hasClass(n, 'session-streaming-dot'))
  assert.equal(streamingDotsAfterSwitch.length, 1, 'Background-streaming Session A shows streaming indicator dot')

  // Session B is NOT streaming, so user can immediately send a concurrent message in Session B!
  const sendBtnInB = findAllNodes(root, n => n.props?.['data-testid'] === 'chat-send-btn')[0]
  assert.ok(sendBtnInB, 'Session B must show Send button (not blocked by Session A background stream)')

  textarea.value = '这个神经网络占用电脑资源多吗'
  dispatchNodeEvent(textarea, 'input')
  await flushAsync()
  dispatchNodeEvent(sendBtnInB, 'click')
  await flushAsync(10)

  assert.equal(backend.streamControllers.size, 2, 'Both Session A and Session B have active concurrent streams')
  const [chatIdB, ctrlB] = [...backend.streamControllers.entries()].find(([id]) => id !== chatIdA)
  const sessionBItems = findAllNodes(root, n => hasClass(n, 'session-item') && hasClass(n, 'active'))
  assert.equal(sessionBItems.length, 1)
  assert.equal(
    findAllNodes(root, n => hasClass(n, 'session-streaming-dot')).length,
    2,
    'Both concurrent streaming sessions display .session-streaming-dot',
  )

  // Interleave chunks across Session A (in background) and Session B (in foreground)
  backend.emitChunk(chatIdA, '余弦函数（Cosine）。')
  backend.emitChunk(chatIdB, '显存占用取决于参数量')
  backend.emitChunk(chatIdA, '在直角三角形中等于邻边比斜边。')
  backend.emitChunk(chatIdB, '与量化精度。')
  await flushAsync()

  // Complete Session A while user is STILL viewing Session B!
  ctrlA.resolve({
    text: 'cos 是余弦函数（Cosine）。在直角三角形中等于邻边比斜边。',
    thinking: '思考三角函数定义...',
    stopReason: 'end_turn',
    usage: { inputTokens: 18, outputTokens: 26, cacheReadTokens: 0, cacheCreationTokens: 0 },
  })
  await flushAsync(15)

  // Resolve background title generation for Session A while still on Session B
  titleDeferredA.resolve('余弦函数概念解析')
  await flushAsync(15)

  // Complete Session B
  ctrlB.resolve({
    text: '显存占用取决于参数量与量化精度。',
    stopReason: 'end_turn',
    usage: { inputTokens: 22, outputTokens: 16, cacheReadTokens: 0, cacheCreationTokens: 0 },
  })
  await flushAsync(20)

  // Verify on-disk persistence for both sessions: zero cross-session bleed, sanitized isStreaming: false
  const diskA = backend.diskSessions.get(sessionAId)
  const allIds = [...backend.diskSessions.keys()]
  const sessionBId = allIds.find(id => id !== sessionAId)
  const diskB = backend.diskSessions.get(sessionBId)

  assert.equal(diskA.title, '余弦函数概念解析', 'Background auto-title persisted cleanly to Session A')
  assert.equal(diskA.messages.length, 2)
  assert.equal(diskA.messages[0].content[0].text, 'cos是什么')
  assert.equal(diskA.messages[1].content[0].text, 'cos 是余弦函数（Cosine）。在直角三角形中等于邻边比斜边。')
  assert.equal(diskA.messages[1].thinkingText, '思考三角函数定义...')
  assert.equal(diskA.messages[1].isStreaming, false)
  assert.equal(diskA.messages[1]._turnTokens.outputTokens, 26)

  assert.equal(diskB.title, '神经网络资源评估')
  assert.equal(diskB.messages.length, 2)
  assert.equal(diskB.messages[0].content[0].text, '这个神经网络占用电脑资源多吗')
  assert.equal(diskB.messages[1].content[0].text, '显存占用取决于参数量与量化精度。')
  assert.equal(diskB.messages[1].isStreaming, false)

  // Every single intermediate save snapshot on disk must have sanitized isStreaming === false
  for (const entry of backend.saveLog) {
    for (const m of entry.snapshot.messages || []) {
      assert.notEqual(m.isStreaming, true, 'Persisted disk snapshot must never store transient isStreaming: true')
    }
  }

  // Switch back to Session A in UI and verify full reply renders immediately
  const sessionNodes = findAllNodes(root, n => hasClass(n, 'session-item'))
  const nodeA = sessionNodes.find(n => getText(n).includes('余弦函数概念解析'))
  assert.ok(nodeA, 'Session A appears in sidebar with generated title')
  dispatchNodeEvent(nodeA, 'click')
  await flushAsync(15)
  assert.ok(getText(root).includes('余弦函数（Cosine）'), 'Session A renders full background reply on return')
  assert.ok(!getText(root).includes('显存占用取决于参数量'), 'Session A contains zero text from Session B')

  app.unmount()
}))

// ---------------------------------------------------------------------------
// Scenario B: Cold-start Side-Ask & activateSession race protection
// ---------------------------------------------------------------------------

test('Scenario B: cold-start slow loadList + incoming Side-Ask never gets clobbered by sessionList[0] ("测试对话") and releases nav lock immediately', withMockEnvironment(async ({ teleportBody }) => {
  const existingTestDialog = {
    id: 'existing-test-dialog',
    title: '测试对话',
    createdAt: 1000,
    updatedAt: 5000,
    provider: 'claude',
    providerId: 'ch-claude-main',
    model: 'claude-sonnet-4-6',
    messages: [
      { role: 'user', content: [{ type: 'text', text: '旧会话第一句' }] },
      { role: 'assistant', content: [{ type: 'text', text: '旧会话回复' }] },
    ],
  }

  const backend = createMockChatBackend([existingTestDialog])
  // Slow loadList (60ms) + slow channels (35ms) reproduces exact cold-boot race window
  backend.setDelays({ list: 60, get: 25, channels: 35 })
  window.electronAPI = backend.electronAPI

  resetLinkedSideAskThreads()
  clearPendingSideAsks()

  const routeState = reactive({ path: '/main/codeHub', query: {} })
  const { app, root, chatViewRef } = await mountFullChatView({ teleportBody, routeState })
  const adapter = chatViewRef.value.createWorkbenchAdapter()

  // While onMounted's loadList() (60ms) is still in-flight, user fires a Side-Ask ("cos是什么")!
  await flushAsync(10)
  const sideAskReq = dispatchSideAskRequest({
    chatKey: 'codex::proj-tab-1',
    question: 'cos是什么',
    preferredProvider: 'claude',
    preferredModel: 'claude-sonnet-4-6',
    sourceMeta: {
      agentKey: 'codex',
      projectId: 'p-1',
      projectName: 'demo-proj',
      chatKey: 'codex::proj-tab-1',
      sessionTitle: '数学公式推导',
    },
    contextSnapshot: '### 上下文快照',
  })

  window.dispatchEvent(new CustomEvent(SIDE_ASK_EVENT, { detail: sideAskReq }))

  // Note: the LLM stream will NOT finish yet (simulating a 30s response),
  // yet activate() MUST resolve quickly once the thread + userMsg are persisted!
  const activateStart = Date.now()
  await adapter.activate({ sessionId: sideAskReq.threadId })
  const activateElapsed = Date.now() - activateStart
  assert.ok(activateElapsed < 500, `activate() must release navigation lock immediately (${activateElapsed}ms) without waiting for 30s LLM stream`)

  // Let all cold-boot promises settle completely
  await flushAsync(80)

  // Verify active session is the new Side-Ask thread, NOT clobbered by sessionList[0] ("测试对话")!
  assert.equal(adapter.getSnapshot().sessionId, sideAskReq.threadId)

  // Verify "测试对话" was NEVER polluted with "cos是什么"
  const savedOld = backend.diskSessions.get('existing-test-dialog')
  assert.equal(savedOld.messages.length, 2)
  assert.equal(savedOld.messages[0].content[0].text, '旧会话第一句')

  // Verify new Side-Ask thread already persisted user question "cos是什么" even before LLM finishes!
  const savedSideAskBeforeReply = backend.diskSessions.get(sideAskReq.threadId)
  assert.ok(savedSideAskBeforeReply, 'New Side-Ask session persisted immediately')
  assert.equal(savedSideAskBeforeReply.messages.length, 1)
  assert.equal(savedSideAskBeforeReply.messages[0].content[0].text, 'cos是什么')

  // While Side-Ask stream is still running, user clicks "测试对话" in sidebar -> freely switches without aborting Side-Ask!
  const oldItemNode = findAllNodes(root, n => hasClass(n, 'session-item') && getText(n).includes('测试对话'))[0]
  assert.ok(oldItemNode, 'Existing session "测试对话" listed in sidebar')
  dispatchNodeEvent(oldItemNode, 'click')
  await flushAsync(35)
  assert.equal(adapter.getSnapshot().sessionId, 'existing-test-dialog')
  assert.deepEqual(backend.abortedChatIds, [], 'Browsing "测试对话" during Side-Ask stream must not abort Side-Ask')

  // Stream finishes in background into the Side-Ask thread
  const [sideAskChatId, sideAskCtrl] = [...backend.streamControllers.entries()][0]
  backend.emitChunk(sideAskChatId, 'cos 是余弦函数。')
  sideAskCtrl.resolve({
    text: 'cos 是余弦函数。',
    stopReason: 'end_turn',
  })
  await flushAsync(20)

  assert.equal(backend.diskSessions.get('existing-test-dialog').messages.length, 2, '"测试对话" untouched')
  assert.equal(backend.diskSessions.get(sideAskReq.threadId).messages.length, 2, 'Side-Ask thread received assistant reply in background')
  assert.equal(backend.diskSessions.get(sideAskReq.threadId).messages[1].content[0].text, 'cos 是余弦函数。')

  app.unmount()
  resetLinkedSideAskThreads()
  clearPendingSideAsks()
}))

// ---------------------------------------------------------------------------
// Scenario C: Route query isolation (/main/codeHub?sessionId=... vs /main/chat?sessionId=...)
// ---------------------------------------------------------------------------

test('Scenario C: /main/codeHub?agent=codex&sessionId=proj-cli-uuid never triggers ChatView switchSession; /main/chat?sessionId=... still works', withMockEnvironment(async ({ teleportBody }) => {
  const backend = createMockChatBackend([
    {
      id: 'chat-thread-1',
      title: '对话一',
      createdAt: 1000,
      updatedAt: 3000,
      provider: 'claude',
      providerId: 'ch-claude-main',
      model: 'claude-sonnet-4-6',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Hi 1' }] }],
    },
    {
      id: 'chat-thread-2',
      title: '对话二',
      createdAt: 1000,
      updatedAt: 2000,
      provider: 'claude',
      providerId: 'ch-claude-main',
      model: 'claude-sonnet-4-6',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Hi 2' }] }],
    },
  ])

  const getSessionCalls = []
  const origGet = backend.electronAPI.chatGetSession
  backend.electronAPI.chatGetSession = async (id) => {
    getSessionCalls.push(id)
    return origGet(id)
  }
  window.electronAPI = backend.electronAPI

  // Cold mount while already on /main/codeHub with a project CLI sessionId in route.query!
  const routeState = reactive({
    path: '/main/codeHub',
    query: { agent: 'codex', sessionId: 'proj-cli-uuid-001' },
  })
  const { app, chatViewRef } = await mountFullChatView({ teleportBody, routeState })
  await flushAsync(25)

  const adapter = chatViewRef.value.createWorkbenchAdapter()
  assert.equal(adapter.getSnapshot().sessionId, 'chat-thread-1', 'Must load chat-thread-1, ignoring /main/codeHub query.sessionId')
  assert.ok(!getSessionCalls.includes('proj-cli-uuid-001'), 'Must never call chatGetSession with CodeHub CLI sessionId')

  // Clicking another project session card on Home updates /main/codeHub?sessionId=...
  routeState.query = { agent: 'claude', sessionId: 'proj-cli-uuid-002' }
  await flushAsync(20)
  assert.equal(adapter.getSnapshot().sessionId, 'chat-thread-1')
  assert.ok(!getSessionCalls.includes('proj-cli-uuid-002'))

  // Even if a CodeHub query accidentally coincided with 'chat-thread-2', /main/codeHub must NOT switch ChatView
  routeState.query = { agent: 'codex', sessionId: 'chat-thread-2' }
  await flushAsync(20)
  assert.equal(adapter.getSnapshot().sessionId, 'chat-thread-1')

  // Direct legacy /main/chat?sessionId=chat-thread-2 route DOES switch ChatView cleanly
  routeState.path = '/main/chat'
  routeState.query = { sessionId: 'chat-thread-2' }
  await flushAsync(25)
  assert.equal(adapter.getSnapshot().sessionId, 'chat-thread-2')

  app.unmount()
}))

// ---------------------------------------------------------------------------
// Scenario D: Immediate user message persistence, per-session error retention,
// manual stop empty-placeholder cleanup vs partial text retention, and targeted delete abort
// ---------------------------------------------------------------------------

test('Scenario D: immediate user-msg disk save before stream returns, per-session streamError retention, and clean manual stop behavior', withMockEnvironment(async () => {
  const backend = createMockChatBackend()
  window.electronAPI = backend.electronAPI

  const chatSession = useChatSession()
  const chatStream = useChatStream(chatSession)

  const idA = await chatSession.createSession({ title: '', provider: 'claude', providerId: 'ch-claude-main', model: 'claude-sonnet-4-6' })
  const idB = await chatSession.createSession({ title: '会话B', provider: 'claude', providerId: 'ch-claude-main', model: 'claude-sonnet-4-6' })

  // 1) Immediate user-message persistence BEFORE chatDirectStream returns
  await chatSession.switchSession(idA)
  let diskAtStreamStart = null
  backend.setStreamHook(({ payload }) => {
    if (payload.messages?.[0]?.content?.[0]?.text === '第一问：立即落盘') {
      diskAtStreamStart = JSON.parse(JSON.stringify(backend.diskSessions.get(idA)))
    }
  })

  const sendPromise1 = chatStream.sendMessage('第一问：立即落盘')
  await flushAsync(10)

  assert.ok(diskAtStreamStart, 'chatDirectStream was invoked')
  assert.equal(diskAtStreamStart.title, '第一问：立即落盘', 'Auto-title already saved to disk BEFORE chatDirectStream returned')
  assert.equal(diskAtStreamStart.messages.length, 1, 'User message already saved to disk BEFORE chatDirectStream returned')
  assert.equal(diskAtStreamStart.messages[0].role, 'user')
  assert.equal(diskAtStreamStart.messages[0].content[0].text, '第一问：立即落盘')

  // Simulate manual stop BEFORE any chunk or thinking arrives -> must remove empty trailing assistant placeholder!
  await chatStream.stopStreaming(idA)
  await sendPromise1
  assert.equal(chatSession.getSessionRecord(idA).messages.length, 1, 'Manual stop before first token must remove empty assistant placeholder')
  assert.equal(chatSession.getSessionRecord(idA).messages[0].role, 'user')

  // 2) Manual stop AFTER partial text arrives -> must preserve partial assistant text!
  backend.setStreamHook(null)
  const sendPromise2 = chatStream.sendMessage('第二问：生成一半停止')
  await flushAsync(10)
  const [chatId2] = [...backend.streamControllers.keys()].slice(-1)
  backend.emitChunk(chatId2, '这是已经输出的一半回答')
  await chatStream.stopStreaming(idA)
  await sendPromise2

  const msgsAfterPartialStop = chatSession.getSessionRecord(idA).messages
  assert.equal(msgsAfterPartialStop.length, 3) // first user + second user + partial assistant
  assert.equal(msgsAfterPartialStop[2].role, 'assistant')
  assert.equal(msgsAfterPartialStop[2].content[0].text, '这是已经输出的一半回答')
  assert.equal(msgsAfterPartialStop[2].isStreaming, false)
  assert.equal(backend.diskSessions.get(idA).messages[2].content[0].text, '这是已经输出的一半回答')

  // 3) Per-session streamError retention across session switches
  const sendPromiseErr = chatStream.sendMessage('第三问：触发 429')
  await flushAsync(10)
  const [, ctrlErr] = [...backend.streamControllers.entries()].at(-1)
  ctrlErr.reject(new Error("Error invoking remote method 'chat-direct-stream': HTTP 429: Rate limit exceeded"))
  await sendPromiseErr

  assert.equal(chatStream.streamError.value, 'HTTP 429: Rate limit exceeded')
  assert.equal(
    chatSession.getSessionRecord(idA).messages.at(-1).role,
    'user',
    'Failed turn with empty assistant output removes trailing blank assistant bubble',
  )

  // Switch to Session B -> streamError must be null on Session B
  await chatSession.switchSession(idB)
  assert.equal(chatStream.streamError.value, null, 'Session B must not display Session A error')

  // Switch back to Session A -> streamError is STILL retained on Session A!
  await chatSession.switchSession(idA)
  assert.equal(chatStream.streamError.value, 'HTTP 429: Rate limit exceeded', 'Session A retains its streamError on return')

  // 4) Deleting streaming Session A aborts ONLY Session A while Session B keeps streaming uninterrupted
  backend.abortedChatIds.length = 0
  const streamA = chatStream.sendMessage('A 再次流式', [], [], { sessionId: idA })
  const streamB = chatStream.sendMessage('B 并发流式', [], [], { sessionId: idB })
  await flushAsync(10)

  const activeEntries = [...backend.streamControllers.entries()].slice(-2)
  const [liveChatIdA] = activeEntries[0]
  const [liveChatIdB, liveCtrlB] = activeEntries[1]

  await chatStream.stopStreaming(idA)
  await chatSession.deleteSession(idA)
  await streamA

  assert.deepEqual(backend.abortedChatIds, [liveChatIdA], 'Deleting Session A aborts ONLY Session A chatId')
  assert.equal(chatStream.isSessionStreaming(idB), true, 'Session B continues streaming unaffected')
  assert.equal(backend.diskSessions.has(idA), false, 'Deleted Session A is not resurrected on disk')

  backend.emitChunk(liveChatIdB, 'B 正常完成')
  liveCtrlB.resolve({ text: 'B 正常完成', stopReason: 'end_turn' })
  await streamB
  assert.equal(backend.diskSessions.get(idB).messages.at(-1).content[0].text, 'B 正常完成')
}))

// ---------------------------------------------------------------------------
// Scenario E: Slow out-of-order switchSession race, MessageBubble instance isolation,
// and per-session metadata update isolation on rapid switch
// ---------------------------------------------------------------------------

test('Scenario E: switchSeq blocks stale chatGetSession overwrite, MessageBubble instances reset across same-length sessions, and metadata updates bind to originating sessionId', withMockEnvironment(async ({ teleportBody }) => {
  const slowDef = createDeferred()
  const backend = createMockChatBackend([
    {
      id: 'sess-fast',
      title: '快会话',
      createdAt: 1000,
      updatedAt: 3000,
      provider: 'claude',
      providerId: 'ch-claude-main',
      model: 'claude-sonnet-4-6',
      messages: [
        { role: 'user', content: [{ type: 'text', text: '快会话提问' }] },
        { role: 'assistant', content: [{ type: 'text', text: '快会话回答' }] },
      ],
    },
    {
      id: 'sess-slow',
      title: '慢会话',
      createdAt: 1000,
      updatedAt: 2000,
      provider: 'claude',
      providerId: 'ch-claude-main',
      model: 'claude-sonnet-4-6',
      messages: [
        { role: 'user', content: [{ type: 'text', text: '慢会话提问' }] },
        { role: 'assistant', content: [{ type: 'text', text: '慢会话回答' }] },
      ],
    },
  ])

  const origGet = backend.electronAPI.chatGetSession
  backend.electronAPI.chatGetSession = async (id) => {
    if (id === 'sess-slow') await slowDef.promise
    return origGet(id)
  }
  window.electronAPI = backend.electronAPI

  // 1) switchSeq out-of-order IPC protection
  const cs = useChatSession()
  await cs.loadList()
  const slowSwitch = cs.switchSession('sess-slow')
  const fastSwitch = await cs.switchSession('sess-fast')
  assert.equal(fastSwitch, true)
  assert.equal(cs.currentSessionId.value, 'sess-fast')

  // Now let slow IPC resolve late -> must NOT hijack currentSessionId back to 'sess-slow'!
  slowDef.resolve()
  const slowWon = await slowSwitch
  assert.equal(slowWon, false, 'Stale slow switchSession must return false')
  assert.equal(cs.currentSessionId.value, 'sess-fast', 'currentSessionId remains on fast session')

  // 2) Full UI check: MessageBubble inline-edit state isolation & scroll snap on same-length session switch
  const routeState = reactive({ path: '/main/codeHub', query: {} })
  const { app, root } = await mountFullChatView({ teleportBody, routeState })
  await flushAsync(25)

  // Open inline user-message edit box on sess-fast (message count === 2)
  const editBtns = findAllNodes(root, n => hasClass(n, 'hover-action-btn') && getText(n).includes('编辑'))
  assert.ok(editBtns.length >= 1)
  dispatchNodeEvent(editBtns[0], 'click')
  await flushAsync()
  assert.equal(findAllNodes(root, n => hasClass(n, 'user-edit-box')).length, 1, 'Inline edit box open on sess-fast')

  // Scroll away from bottom, then switch to sess-slow (also message count === 2)
  const msgListEl = findAllNodes(root, n => hasClass(n, 'chat-msg-list'))[0]
  msgListEl.scrollTop = 10
  msgListEl.scrollHeight = 960

  const slowSidebarNode = findAllNodes(root, n => hasClass(n, 'session-item') && getText(n).includes('慢会话'))[0]
  dispatchNodeEvent(slowSidebarNode, 'click')
  await flushAsync(20)

  assert.equal(
    findAllNodes(root, n => hasClass(n, 'user-edit-box')).length,
    0,
    'Switching to same-length session mounts fresh MessageBubble without stale inline edit box',
  )
  assert.equal(msgListEl.scrollTop, 960, 'Switching session snaps MessageList scroll position to bottom')

  // Toggle webSearch on sess-slow and immediately click sess-fast in the same tick -> metadata writes only to sess-slow
  const webSearchBtn = findAllNodes(root, n => n.props?.['data-testid'] === 'chat-web-search-btn')[0]
  const fastSidebarNode = findAllNodes(root, n => hasClass(n, 'session-item') && getText(n).includes('快会话'))[0]
  dispatchNodeEvent(webSearchBtn, 'click')
  dispatchNodeEvent(fastSidebarNode, 'click')
  await flushAsync(20)

  assert.equal(backend.diskSessions.get('sess-slow').webSearchEnabled, true, 'Originating sess-slow saved webSearchEnabled=true')
  assert.equal(Boolean(backend.diskSessions.get('sess-fast').webSearchEnabled), false, 'Destination sess-fast was not cross-written')
  assert.equal(
    backend.saveLog.some(e => e.id === 'sess-fast'),
    false,
    'Switching to sess-fast performed zero spurious disk saves on sess-fast',
  )

  app.unmount()
}))

