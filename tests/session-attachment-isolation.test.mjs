import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { createRenderer, h, nextTick, reactive, ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'

import {
  DEFAULT_ATTACHMENT_SCOPE_KEY,
  useImageAttachments,
} from '../packages/agent/src/components/agentCommon/composables/useImageAttachments.js'
import {
  clearPendingSideAsks,
  dispatchSideAskRequest,
  resetLinkedSideAskThreads,
} from '../packages/agent/src/components/agentCommon/utils/sideAskBus.mjs'
import { checkStyle, checkTemplate, loadLocales, loadSfc, translateWith } from './helpers/sfc-ssr.mjs'

const require = createRequire(import.meta.url)

function makeFakeImageFile(name, content = 'png-bytes', type = 'image/png') {
  const base64 = Buffer.from(content).toString('base64')
  return {
    name,
    type,
    size: content.length,
    path: `/mock/${name}`,
    dataUrl: `data:${type};base64,${base64}`,
  }
}

function makeFakeTextFile(name, text = '# hello', type = 'text/markdown') {
  return {
    name,
    type,
    size: Buffer.byteLength(text),
    async text() {
      return text
    },
  }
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
// Zero-dependency Vue 3 custom renderer for interactive SFC lifecycle testing
// (avoids jsdom@27 CJS/ESM conflict on Node 22.11 while running real setup/onMounted/watch/refs)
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
    scrollHeight: 24,
    children: [],
    parentNode: null,
    focus() {},
    setSelectionRange() {},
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
    createElement(tag) {
      return createVNodeElement(tag)
    },
    createText(text) {
      return { nodeType: 3, text: String(text ?? ''), parentNode: null }
    },
    createComment(text) {
      return { nodeType: 8, text: String(text ?? ''), parentNode: null }
    },
    setText(node, text) {
      node.text = String(text ?? '')
    },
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
      if (!child || !child.parentNode) return
      const idx = child.parentNode.children.indexOf(child)
      if (idx >= 0) child.parentNode.children.splice(idx, 1)
      child.parentNode = null
    },
    parentNode(node) {
      return node?.parentNode || null
    },
    nextSibling(node) {
      const p = node?.parentNode
      if (!p) return null
      const idx = p.children.indexOf(node)
      return idx >= 0 && idx + 1 < p.children.length ? p.children[idx + 1] : null
    },
    querySelector(sel) {
      if (sel === 'body') return teleportBody
      return null
    },
    setScopeId(el, id) {
      el.props[id] = ''
    },
    cloneNode(el) {
      const copy = createVNodeElement(el.tag || 'div')
      copy.props = { ...el.props }
      copy.style = { ...el.style }
      copy.value = el.value
      return copy
    },
    insertStaticContent(content, parent, anchor) {
      const staticEl = createVNodeElement('static')
      const cleanText = String(content || '').replace(/<[^>]+>/g, ' ').trim()
      if (cleanText) {
        staticEl.children.push({ nodeType: 3, text: cleanText, parentNode: staticEl })
      }
      staticEl.parentNode = parent
      if (parent) {
        if (anchor) {
          const idx = parent.children.indexOf(anchor)
          if (idx >= 0) parent.children.splice(idx, 0, staticEl)
          else parent.children.push(staticEl)
        } else {
          parent.children.push(staticEl)
        }
      }
      return [staticEl, staticEl]
    },
    patchProp(el, key, _prevValue, nextValue) {
      if (key.startsWith('on') && key.length > 2) {
        const evName = key.slice(2).toLowerCase()
        el.propListeners[evName] = nextValue ? new Set(Array.isArray(nextValue) ? nextValue : [nextValue]) : new Set()
        el.props[key] = nextValue
      } else if (key === 'value') {
        el.value = nextValue == null ? '' : String(nextValue)
        el.props.value = nextValue
      } else if (key === 'class') {
        el.props.class = Array.isArray(nextValue)
          ? nextValue.filter(Boolean).join(' ')
          : (typeof nextValue === 'object' && nextValue
              ? Object.entries(nextValue).filter(([, v]) => v).map(([k]) => k).join(' ')
              : String(nextValue || ''))
      } else if (key === 'style' && nextValue && typeof nextValue === 'object') {
        Object.assign(el.style, nextValue)
      } else {
        el.props[key] = nextValue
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
  const raw = String(node?.props?.class || '')
  return raw.split(/\s+/).includes(cls)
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

function withMockBrowserGlobals(fn) {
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
      querySelector(sel) {
        return sel === 'body' ? teleportBody : null
      },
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

// ---------------------------------------------------------------------------
// 0. SFC template & style compile verification for modified Vue files
// ---------------------------------------------------------------------------

test('modified Vue SFCs (SideAskComposer, InputArea, ChatView, CliAgentPanelShell) compile cleanly', () => {
  for (const [rel, id] of [
    ['packages/agent/src/components/agentCommon/components/SideAskComposer.vue', 'chk-side-ask'],
    ['packages/agent/src/components/chat/InputArea.vue', 'chk-chat-input'],
    ['packages/agent/src/views/ChatView.vue', 'chk-chat-view'],
    ['packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue', 'chk-panel-shell'],
  ]) {
    const { descriptor } = checkTemplate(rel, id)
    checkStyle(descriptor, path.resolve(rel), id)
  }
})

// ---------------------------------------------------------------------------
// 1. useImageAttachments: per-session isolation, target-tab send clear, in-flight read isolation, close memory release
// ---------------------------------------------------------------------------

test('useImageAttachments isolates pendingImages per active tab, supports standard array ops, and respects per-session cap', async () => {
  const activeTab = ref({ id: 'tab-alpha', sessionId: 's-alpha' })
  const attachments = useImageAttachments({
    getActiveTab: () => activeTab.value,
    maxPerScope: 3,
  })

  await attachments.addImages([
    makeFakeImageFile('alpha-1.png', 'alpha-one'),
    makeFakeImageFile('alpha-2.png', 'alpha-two'),
  ])
  assert.equal(attachments.pendingImages.value.length, 2)
  assert.equal(attachments.pendingImages.value[0].name, 'alpha-1.png')

  // Switch to tab-beta: must NOT inherit tab-alpha's images
  activeTab.value = { id: 'tab-beta', sessionId: 's-beta' }
  assert.equal(attachments.pendingImages.value.length, 0)

  await attachments.addImages([makeFakeImageFile('beta-1.png', 'beta-one')])
  assert.equal(attachments.pendingImages.value.length, 1)
  assert.equal(attachments.pendingImages.value[0].name, 'beta-1.png')

  // Switch back to tab-alpha: original 2 images remain intact
  activeTab.value = { id: 'tab-alpha', sessionId: 's-alpha' }
  assert.equal(attachments.pendingImages.value.length, 2)

  // Per-session cap (3) applies independently to tab-alpha
  await attachments.addImages([
    makeFakeImageFile('alpha-3.png', 'alpha-three'),
    makeFakeImageFile('alpha-4.png', 'alpha-four'),
  ])
  assert.equal(attachments.pendingImages.value.length, 3)

  // removeAt / splice mutates only active tab
  attachments.removeAt(0)
  assert.equal(attachments.pendingImages.value.length, 2)
  assert.equal(attachments.pendingImages.value[0].name, 'alpha-2.png')

  // Fallback to __default__ when activeTab is null without touching tab-alpha or tab-beta
  activeTab.value = null
  assert.equal(attachments.pendingImages.value.length, 0)
  attachments.pendingImages.value = []
  assert.equal(attachments.getImagesForScope('tab-alpha').length, 2)
  assert.equal(attachments.getImagesForScope('tab-beta').length, 1)
  assert.equal(attachments.getImagesForScope(DEFAULT_ATTACHMENT_SCOPE_KEY).length, 0)

  attachments.dispose()
  assert.equal(attachments.getTrackedScopeCount(), 0)
})

test('useImageAttachments clears ONLY the sending target tab and guards in-flight async reads against tab switch or deletion', async () => {
  const activeTab = ref({ id: 'tab-sending' })
  const attachments = useImageAttachments({
    getActiveTab: () => activeTab.value,
  })

  await attachments.addImages([makeFakeImageFile('send-me.png', 'payload-send')])
  activeTab.value = { id: 'tab-other' }
  await attachments.addImages([makeFakeImageFile('keep-me.png', 'payload-keep')])

  // Simulate sendMessage capturing targetTab = 'tab-sending' while user already switched to 'tab-other'
  const capturedForSend = [...attachments.getImagesForScope('tab-sending')]
  assert.equal(capturedForSend.length, 1)
  assert.equal(capturedForSend[0].name, 'send-me.png')

  attachments.clearScope('tab-sending')
  assert.equal(attachments.getImagesForScope('tab-sending').length, 0)
  assert.equal(attachments.pendingImages.value.length, 1, 'currently active tab-other must keep its attachment')
  assert.equal(attachments.pendingImages.value[0].name, 'keep-me.png')

  // Simulate slow async image read started on tab-slow, while user switches to tab-other
  let resolveSlowBuffer
  const slowFile = {
    name: 'slow.png',
    type: 'image/png',
    size: 16,
    arrayBuffer: () => new Promise(resolve => { resolveSlowBuffer = resolve }),
  }
  activeTab.value = { id: 'tab-slow' }
  const addPromise = attachments.addImages([slowFile])
  activeTab.value = { id: 'tab-other' }
  resolveSlowBuffer(Buffer.from('slow-image-bytes'))
  await addPromise

  assert.equal(attachments.getImagesForScope('tab-slow').length, 1, 'slow read lands in originating tab-slow')
  assert.equal(attachments.getImagesForScope('tab-other').length, 1, 'slow read never bleeds into tab-other')

  // Closing/deleting tab-slow releases its memory immediately; in-flight read on a deleted tab cannot resurrect it
  let resolveDeletedBuffer
  const deletedTabFile = {
    name: 'ghost.png',
    type: 'image/png',
    size: 16,
    arrayBuffer: () => new Promise(resolve => { resolveDeletedBuffer = resolve }),
  }
  const ghostPromise = attachments.addImages([deletedTabFile], 'tab-slow')
  attachments.releaseScope('tab-slow')
  assert.equal(attachments.hasScope('tab-slow'), false)
  resolveDeletedBuffer(Buffer.from('ghost-bytes'))
  await ghostPromise
  assert.equal(attachments.hasScope('tab-slow'), false, 'deleted tab bucket must not be recreated by late FileReader completion')
  assert.equal(attachments.getImagesForScope('tab-slow').length, 0)

  attachments.dispose()
})

// ---------------------------------------------------------------------------
// 2. SideAskComposer & ChatView/InputArea interactive component tests
// ---------------------------------------------------------------------------

function createVoiceDictationStub() {
  const isListening = ref(false)
  const isInstalling = ref(false)
  const speaking = ref(false)
  const rms = ref(0)
  const silenceCountdownRatio = ref(0)
  return {
    modelInstalled: ref(false),
    isInstalling,
    installProgress: ref(null),
    installError: ref(''),
    isListening,
    speaking,
    rms,
    silenceCountdownRatio,
    downloadPopoverOpen: ref(false),
    permissionDenied: ref(false),
    shortcutLabel: ref('Alt+V'),
    triggerWarmup() {},
    toggleDictation: async () => {},
    startDownloadAndAutoListen: async () => {},
    cancelDownload: async () => {},
    openSystemMicrophoneSettings() {},
    startListening: async () => ({ ok: true }),
    stop: async () => '',
    flushAndStop: async () => '',
    flushBeforeSend: async () => '',
    flushAndStopOnScopeChange() {
      isListening.value = false
    },
    dispose() {
      isListening.value = false
    },
  }
}

const VoiceMicButtonStub = {
  name: 'VoiceMicButton',
  props: [
    'dictation',
    'textarea',
    'getText',
    'setText',
    'scopeKey',
    'onCommitScopeDraft',
    'disabled',
    'active',
    'priority',
  ],
  setup(props, { expose }) {
    const controller = props.dictation || createVoiceDictationStub()
    expose({
      isListening: controller.isListening,
      isInstalling: controller.isInstalling,
      speaking: controller.speaking,
      rms: controller.rms,
      silenceCountdownRatio: controller.silenceCountdownRatio,
      startListening: controller.startListening,
      stop: controller.flushAndStop,
      flushAndStop: controller.flushAndStop,
      flushBeforeSend: controller.flushBeforeSend,
      flushAndStopOnScopeChange: controller.flushAndStopOnScopeChange,
      toggleDictation: controller.toggleDictation,
      controller,
    })
    return () => h('div', { class: 'voice-mic-wrap', 'data-testid': 'voice-mic-btn' })
  },
}

const voiceDictationModStub = {
  useVoiceDictation: () => createVoiceDictationStub(),
}

test('SideAskComposer isolates pasted images and draft text across project session tabs and releases on tab close', withMockBrowserGlobals(async ({ teleportBody }) => {
  const locales = loadLocales()
  const t = translateWith(locales, 'zh')
  const pinia = createPinia()
  setActivePinia(pinia)

  const imageBarMod = loadSfc('packages/agent/src/components/agentCommon/components/ImageAttachmentBar.vue', 'sa-img-bar')
  const attachmentsMod = await import('../packages/agent/src/components/agentCommon/composables/useImageAttachments.js')
  const autosizeMod = await import('../packages/agent/src/components/agentCommon/composables/useTextareaAutosize.js')
  const appPrefsStoreMod = await import('../packages/agent/src/stores/useAppPreferencesStore.js')
  const appPrefsMod = await import('../packages/agent/src/settings/appPreferences.mjs')

  const { component: SideAskComposer } = loadSfc(
    'packages/agent/src/components/agentCommon/components/SideAskComposer.vue',
    'test-side-ask-composer',
    {
      './ImageAttachmentBar.vue': imageBarMod.component,
      './VoiceMicButton.vue': VoiceMicButtonStub,
      '../composables/useImageAttachments.js': attachmentsMod,
      '../composables/useTextareaAutosize.js': autosizeMod,
      '../composables/useVoiceDictation.js': voiceDictationModStub,
      '../../../stores/useAppPreferencesStore.js': appPrefsStoreMod,
      '../../../settings/appPreferences.mjs': appPrefsMod,
    },
  )

  const state = reactive({ scopeKey: 'proj-chat-1', hasActiveTab: true })
  const compRef = ref(null)
  const renderer = createTestVueRenderer(teleportBody)
  const root = createVNodeElement('div')
  const app = renderer.createApp({
    render: () => h(SideAskComposer, {
      ref: compRef,
      scopeKey: state.scopeKey,
      hasActiveTab: state.hasActiveTab,
    }),
  })
  app.use(pinia)
  app.config.globalProperties.$t = t
  app.mount(root)
  await flushAsync()

  // Paste image + type question in proj-chat-1
  const textarea = findAllNodes(root, n => n.tag === 'textarea')[0]
  textarea.value = '问题一'
  dispatchNodeEvent(textarea, 'input')
  const imgFile = makeFakeImageFile('chat1-shot.png', 'chat1-img')
  dispatchNodeEvent(textarea, 'paste', {
    clipboardData: {
      items: [{ kind: 'file', type: 'image/png', getAsFile: () => imgFile }],
    },
  })
  await flushAsync()
  assert.equal(findAllNodes(root, n => hasClass(n, 'img-wrap')).length, 1)
  assert.equal(textarea.value, '问题一')

  // Switch project session tab -> proj-chat-2: must be completely clean
  state.scopeKey = 'proj-chat-2'
  await flushAsync()
  assert.equal(findAllNodes(root, n => hasClass(n, 'img-wrap')).length, 0)
  assert.equal(textarea.value, '')

  // Switch back to proj-chat-1 -> draft text & image restored
  state.scopeKey = 'proj-chat-1'
  await flushAsync()
  assert.equal(findAllNodes(root, n => hasClass(n, 'img-wrap')).length, 1)
  assert.equal(textarea.value, '问题一')

  // Closing proj-chat-1 releases its attachments & draft
  compRef.value.releaseScope('proj-chat-1')
  await flushAsync()
  assert.equal(findAllNodes(root, n => hasClass(n, 'img-wrap')).length, 0)
  assert.equal(textarea.value, '')

  app.unmount()
}))

test('ChatView + InputArea: cold-mount sideAsk awaits real getDb({ userDataDir }) channels, syncs AGY claude-sonnet-5-5 selector UI, refreshes on settings save, and isolates thread attachments', withMockBrowserGlobals(async ({ teleportBody }) => {
  const locales = loadLocales()
  const t = translateWith(locales, 'zh')
  const pinia = createPinia()
  setActivePinia(pinia)

  const tmpUserDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-chatview-sideask-'))
  const { getDb, closeMindCraftDb } = require('../packages/agent/electron/db/index.js')
  const { upsertProviders } = require('../packages/agent/electron/db/dao/providers.js')
  const { registerChatDirectIpc } = require('../packages/agent/electron/chat/chatDirectIpc.js')

  let realDb = null
  try {
    realDb = await getDb({ userDataDir: tmpUserDataDir })
    upsertProviders(realDb, [
      {
        id: 'ch-claude-other',
        agentType: 'claude',
        name: 'Backup Claude',
        config: { key: 'sk-ant-backup-key-111111', url: 'https://api.anthropic.com' },
        metadata: { model: 'claude-sonnet-4-20250514' },
        isActive: true,
      },
      {
        id: 'ch-agy-main',
        agentType: 'antigravity',
        name: 'AGY CodingPlan',
        config: {
          key: 'AIzaSyAgyTestKey_22222222222',
          url: 'https://api.mindcraft.com.cn/codingplan_v1',
          model: 'gemini-4-carbon',
          models: ['gemini-4-carbon'],
        },
        isActive: true,
      },
    ])

    const ipcHandlers = new Map()
    const streamedUrls = []
    registerChatDirectIpc(
      { handle: (ch, fn) => ipcHandlers.set(ch, fn) },
      {
        getDb,
        userDataDir: tmpUserDataDir,
        fetchImpl: async (url) => {
          streamedUrls.push(url)
          const encoder = new TextEncoder()
          const body = new ReadableStream({
            start(controller) {
              controller.enqueue(encoder.encode('data: {"candidates":[{"content":{"parts":[{"text":"AGY SideAsk Reply"}]},"finishReason":"STOP"}]}\n\n'))
              controller.close()
            },
          })
          return { ok: true, status: 200, statusText: 'OK', body, async text() { return '' } }
        },
      },
    )

    const savedSessions = new Map()
    window.electronAPI = {
      chatListChannels: async () => {
        // Delay 25ms to exercise cold-mount race where ChatView mounts before channels resolve
        await new Promise(r => setTimeout(r, 25))
        return ipcHandlers.get('chat-list-channels')()
      },
      chatDirectStream: payload => ipcHandlers.get('chat-direct-stream')({ sender: { isDestroyed: () => false, send() {} } }, payload),
      chatDirectAbort: payload => ipcHandlers.get('chat-direct-abort')(null, payload),
      chatListSessions: async () => ({
        sessions: [...savedSessions.values()].map(s => ({
          id: s.id,
          title: s.title,
          createdAt: s.createdAt,
          updatedAt: s.updatedAt,
          provider: s.provider,
          providerId: s.providerId,
          model: s.model,
        })),
      }),
      chatGetSession: async id => savedSessions.get(id) || null,
      chatSaveSession: async (id, data) => {
        savedSessions.set(id, JSON.parse(JSON.stringify(data)))
        return true
      },
      chatDeleteSession: async id => {
        savedSessions.delete(id)
        return true
      },
    }

    resetLinkedSideAskThreads()
    clearPendingSideAsks()
    const dispatched = dispatchSideAskRequest({
      chatKey: 'antigravity::proj-1',
      question: '这段状态机为什么竞态？',
      preferredProvider: 'antigravity',
      preferredModel: 'claude-sonnet-5-5',
      sourceMeta: {
        agentKey: 'antigravity',
        projectId: 'p1',
        projectName: 'mindcraft-agent',
        chatKey: 'antigravity::proj-1',
        sessionTitle: '修复单独问',
      },
      contextSnapshot: '### 基本信息\n- 项目：mindcraft-agent',
    })

    const imageBarMod = loadSfc('packages/agent/src/components/agentCommon/components/ImageAttachmentBar.vue', 'cv-img-bar')
    const attachmentsMod = await import('../packages/agent/src/components/agentCommon/composables/useImageAttachments.js')
    const inputHistoryMod = await import('../packages/agent/src/components/agentCommon/composables/useInputHistory.js')
    const autosizeMod = await import('../packages/agent/src/components/agentCommon/composables/useTextareaAutosize.js')
    const sideAskBusMod = await import('../packages/agent/src/components/agentCommon/utils/sideAskBus.mjs')
    const appPrefsStoreMod = await import('../packages/agent/src/stores/useAppPreferencesStore.js')
    const appPrefsMod = await import('../packages/agent/src/settings/appPreferences.mjs')
    const chatPresetsMod = await import('../packages/agent/src/components/chat/chatPresets.mjs')

    const vueI18nStub = { useI18n: () => ({ t }) }
    const vueRouterStub = { useRoute: () => ({ query: {} }) }
    const elPlusStub = { ElMessage: { warning() {}, success() {}, info() {}, error() {} } }
    const StubChild = { render: () => h('div') }

    const { component: InputArea } = loadSfc(
      'packages/agent/src/components/chat/InputArea.vue',
      'test-chat-input-area',
      {
        'vue-i18n': vueI18nStub,
        'element-plus': elPlusStub,
        '../agentCommon/components/ImageAttachmentBar.vue': imageBarMod.component,
        '../agentCommon/components/VoiceMicButton.vue': VoiceMicButtonStub,
        '../agentCommon/components/ModelPalette.vue': StubChild,
        '../agentCommon/components/ComposerQuotaPopover.vue': StubChild,
        '../agentCommon/composables/useImageAttachments.js': attachmentsMod,
        '../agentCommon/composables/useInputHistory.js': inputHistoryMod,
        '../agentCommon/composables/useTextareaAutosize.js': autosizeMod,
        '../agentCommon/composables/useVoiceDictation.js': voiceDictationModStub,
        '../agentCommon/utils/sideAskBus.mjs': sideAskBusMod,
        '../../stores/useAppPreferencesStore.js': appPrefsStoreMod,
        '../../settings/appPreferences.mjs': appPrefsMod,
        './chatPresets.mjs': chatPresetsMod,
      },
    )

    const claudeThemeMod = await import('../packages/agent/src/stores/claudeTheme.js')
    const useChatSessionMod = await import('../packages/agent/src/composables/useChatSession.js')
    const useChatStreamMod = await import('../packages/agent/src/composables/useChatStream.js')
    const chatAdapterMod = await import('../packages/agent/src/workbench/chatAdapter.mjs')
    const surfaceStateMod = await import('../packages/agent/src/workbench/surfaceState.mjs')

    let sessionListHandlers = null
    const SessionListStub = {
      props: ['sessions', 'currentId', 'collapsed'],
      emits: ['create', 'select', 'delete'],
      setup(props, { emit }) {
        sessionListHandlers = { props, emit }
        return () => h('div', { class: 'session-list-stub' })
      },
    }
    const ConfirmDialogStub = {
      setup(_props, { expose }) {
        expose({ open: async () => true })
        return () => h('div')
      },
    }

    const { component: ChatView } = loadSfc(
      'packages/agent/src/views/ChatView.vue',
      'test-chat-view',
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
        '../components/chat/SessionList.vue': SessionListStub,
        '../components/chat/MessageList.vue': StubChild,
        '../components/chat/InputArea.vue': InputArea,
      },
    )

    let mountedApp = null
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
    mountedApp = app

    // Simulate ChatSurface concurrently calling workbenchAdapter.activate({ sessionId }) during cold mount
    const adapter = chatViewRef.value.createWorkbenchAdapter()
    const activatePromise = adapter.activate({ sessionId: dispatched.threadId })

    await flushAsync(90)
    await activatePromise
    await flushAsync()

    // 1) Must have streamed through AGY codingplan_v1 -> /antigravity/v1beta/models/claude-sonnet-5-5-high:streamGenerateContent?alt=sse
    assert.equal(streamedUrls.length, 1)
    assert.equal(
      streamedUrls[0],
      'https://api.mindcraft.com.cn/antigravity/v1beta/models/claude-sonnet-5-5-high:streamGenerateContent?alt=sse',
    )

    // 2) Bottom channel/model picker button in InputArea must reflect auto-selected AGY channel + model (never stuck on "去设置配置渠道")
    const pickerLabelNode = findAllNodes(root, n => hasClass(n, 'model-picker-text'))[0]
    assert.equal(getText(pickerLabelNode).trim(), 'AGY CodingPlan · claude-sonnet-5-5')

    // 3) Verify multi-thread attachment isolation inside ChatView (image + .md text file + draft text)
    const chatTextarea = findAllNodes(root, n => hasClass(n, 'chat-textarea'))[0]
    const chatInputRoot = findAllNodes(root, n => hasClass(n, 'chat-input-area'))[0]
    chatTextarea.value = '话题1未发草稿'
    dispatchNodeEvent(chatTextarea, 'input')
    const thread1Img = makeFakeImageFile('t1.png', 'thread1-image')
    dispatchNodeEvent(chatTextarea, 'paste', {
      clipboardData: {
        items: [{ kind: 'file', type: 'image/png', getAsFile: () => thread1Img }],
      },
    })
    dispatchNodeEvent(chatInputRoot, 'drop', {
      dataTransfer: { files: [makeFakeTextFile('notes.md', '# Spec')] },
    })
    await flushAsync(20)
    assert.equal(findAllNodes(root, n => hasClass(n, 'img-wrap')).length, 1)
    assert.equal(findAllNodes(root, n => hasClass(n, 'file-chip')).length, 1)
    assert.equal(chatTextarea.value, '话题1未发草稿')

    // Click "+ 新对话" -> switches to a brand-new threadId
    sessionListHandlers.emit('create')
    await flushAsync(20)
    const secondThreadId = sessionListHandlers.props.currentId
    assert.notEqual(secondThreadId, dispatched.threadId)
    assert.equal(findAllNodes(root, n => hasClass(n, 'img-wrap')).length, 0, 'new thread must not inherit pending images')
    assert.equal(findAllNodes(root, n => hasClass(n, 'file-chip')).length, 0, 'new thread must not inherit pending text files')
    assert.equal(chatTextarea.value, '', 'new thread must not inherit draft text')

    // Switch back to first thread -> image + .md file + draft text are all preserved
    sessionListHandlers.emit('select', dispatched.threadId)
    await flushAsync(20)
    assert.equal(sessionListHandlers.props.currentId, dispatched.threadId)
    assert.equal(findAllNodes(root, n => hasClass(n, 'img-wrap')).length, 1)
    assert.equal(findAllNodes(root, n => hasClass(n, 'file-chip')).length, 1)
    assert.equal(chatTextarea.value, '话题1未发草稿')

    // Delete first thread -> releases its pending attachments & switches away cleanly
    sessionListHandlers.emit('delete', dispatched.threadId)
    await flushAsync(20)
    assert.equal(findAllNodes(root, n => hasClass(n, 'img-wrap')).length, 0)
    assert.equal(findAllNodes(root, n => hasClass(n, 'file-chip')).length, 0)

    // 4) Saving a new channel in Settings and dispatching mindcraft-channels-changed refreshes InputArea catalog
    upsertProviders(realDb, [
      {
        id: 'ch-codex-new',
        agentType: 'codex',
        name: 'Fresh Codex',
        config: { key: 'sk-codex-fresh-33333333', url: 'https://api.openai.com/v1', model: 'gpt-5.4' },
        isActive: true,
      },
    ])
    window.dispatchEvent(new CustomEvent('mindcraft-channels-changed'))
    await flushAsync(50)

    const pickerBtn = findAllNodes(root, n => hasClass(n, 'model-picker-btn'))[0]
    dispatchNodeEvent(pickerBtn, 'click')
    await flushAsync(50)
    assert.ok(getText(teleportBody).includes('Fresh Codex'), 'newly saved channel must appear after settings change event')

    mountedApp.unmount()
    mountedApp = null
    await flushAsync(35)
  } finally {
    if (realDb) closeMindCraftDb(realDb)
    try { fs.rmSync(tmpUserDataDir, { recursive: true, force: true }) } catch (_) {}
    resetLinkedSideAskThreads()
    clearPendingSideAsks()
  }
}))
