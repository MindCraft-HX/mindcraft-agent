import test from 'node:test'
import assert from 'node:assert/strict'

import { createRenderer, h, nextTick, reactive } from 'vue'
import {
  checkStyle,
  checkTemplate,
  loadLocales,
  loadSfc,
  read,
  translateWith,
} from './helpers/sfc-ssr.mjs'
import { parseAgentAskQuestions } from '../packages/agent/src/components/agentCommon/utils/askQuestion.js'
import { useClaudeAskQuestion } from '../packages/agent/src/components/claudeCode/composables/useClaudeAskQuestion.js'
import { useClaudePlanReview } from '../packages/agent/src/components/claudeCode/composables/useClaudePlanReview.js'

const locales = loadLocales()
globalThis.document = globalThis.document || { activeElement: null }
const translate = translateWith(locales, 'zh')
const askLoaded = loadSfc(
  'packages/agent/src/components/agentCommon/components/messages/tools/ToolAskQuestion.vue',
  'claude-inline-ask-test',
  { '../../../utils/askQuestion.js': { parseAgentAskQuestions } },
)
const planLoaded = loadSfc(
  'packages/agent/src/components/claudeCode/components/messages/tools/ToolPlan.vue',
  'claude-inline-plan-test',
  {
    '../../../../agentCommon/render.js': {
      renderContent: value => `<div class="markdown-stub">${String(value)}</div>`,
    },
    '../../../../agentCommon/composables/useRichMarkdownEnhancer.js': {
      useRichMarkdownEnhancer: () => ({}),
    },
  },
)
checkStyle(askLoaded.descriptor, askLoaded.filename, 'claude-inline-ask-test')
checkStyle(planLoaded.descriptor, planLoaded.filename, 'claude-inline-plan-test')

function walkNodes(node, out = []) {
  if (!node) return out
  out.push(node)
  for (const child of node.children || []) walkNodes(child, out)
  return out
}
function matches(node, selector) {
  if (!node?.props) return false
  if (selector.startsWith('.')) return JSON.stringify(node.props.class || '').includes(selector.slice(1))
  const attr = selector.match(/^\[([^=]+)="([^"]*)"\]$/)
  if (attr) return String(node.props[attr[1]] ?? '') === attr[2]
  return node.tag === selector
}
function nodeText(node) {
  return `${node?.text || ''}${(node?.children || []).map(nodeText).join('')}`.replace(/\s+/g, ' ').trim()
}
class NodeWrapper {
  constructor(node) { this.node = node }
  exists() { return Boolean(this.node) }
  text() { return nodeText(this.node) }
  attributes(name) { return this.node?.props?.[name] }
  async trigger(name, event = {}) {
    const key = `on${name.charAt(0).toUpperCase()}${name.slice(1)}`
    const handler = this.node?.props?.[key]
    assert.ok(handler, `缺少事件 ${key}`)
    const payload = { stopPropagation() {}, preventDefault() {}, ...event }
    for (const fn of Array.isArray(handler) ? handler : [handler]) await fn(payload)
    await flush()
  }
  async setValue(value) {
    const handler = this.node?.props?.['onUpdate:modelValue']
    assert.equal(typeof handler, 'function', '缺少 v-model 更新事件')
    await handler(value)
    await flush()
  }
}
async function flush() {
  await Promise.resolve()
  await Promise.resolve()
  await nextTick()
  await Promise.resolve()
  await nextTick()
}
function mountInline(component, props, provides = {}) {
  const renderer = createRenderer({
    createElement: tag => ({
      tag, children: [], props: {}, parent: null, text: '', innerHTML: '', style: {},
      addEventListener() {}, removeEventListener() {},
    }),
    createText: text => ({ text: String(text ?? ''), children: [], props: {}, parent: null }),
    createComment: text => ({ comment: text, children: [], props: {}, parent: null }),
    setText: (node, text) => { node.text = String(text ?? '') },
    setElementText: (node, text) => { node.text = String(text ?? '') },
    insert: (child, parent, anchor) => {
      if (!parent?.children) return
      child.parent = parent
      const current = parent.children.indexOf(child)
      if (current >= 0) parent.children.splice(current, 1)
      const anchorIndex = anchor ? parent.children.indexOf(anchor) : -1
      if (anchorIndex >= 0) parent.children.splice(anchorIndex, 0, child)
      else parent.children.push(child)
    },
    remove: child => {
      const siblings = child?.parent?.children
      const index = siblings ? siblings.indexOf(child) : -1
      if (index >= 0) siblings.splice(index, 1)
    },
    patchProp: (el, key, _previous, next) => {
      if (key === 'innerHTML') el.innerHTML = next
      else el.props[key] = next
    },
    parentNode: node => node?.parent || null,
    nextSibling: node => {
      const siblings = node?.parent?.children
      const index = siblings ? siblings.indexOf(node) : -1
      return index >= 0 ? siblings[index + 1] || null : null
    },
  })
  const root = { tag: 'root', children: [], props: {} }
  const hostProps = reactive({ ...props })
  const app = renderer.createApp({ render: () => h(component, hostProps) })
  app.config.globalProperties.$t = translate
  for (const [key, value] of Object.entries(provides)) app.provide(key, value)
  app.mount(root)
  return {
    find(selector) { return new NodeWrapper(walkNodes(root).find(node => matches(node, selector)) || null) },
    get(selector) {
      const found = this.find(selector)
      assert.equal(found.exists(), true, `找不到 ${selector}`)
      return found
    },
    findAll(selector) { return walkNodes(root).filter(node => matches(node, selector)).map(node => new NodeWrapper(node)) },
    async setProps(patch) { Object.assign(hostProps, patch); await flush() },
    unmount() { app.unmount() },
  }
}

function makeAskHarness(questions) {
  const msg = reactive({
    id: 'ask-1',
    role: 'tool',
    toolName: 'AskUserQuestion',
    status: 'pending',
    sessionId: 'chat-1',
    requestId: 'request-1',
    text: JSON.stringify({ questions }),
  })
  const tab = { sessionId: 'chat-1', thinking: true, messages: [msg] }
  const payloads = []
  const state = useClaudeAskQuestion({
    getActiveTab: () => tab,
    sendResponse: async payload => { payloads.push(payload); return { ok: true } },
  })
  const actions = {
    updateDraft: (target, question, option, index) => state.setDraftAnswer(target, question, option, index),
    submitAnswer: (target, answers) => state.submit(target, answers),
    skipQuestion: target => state.cancel(target),
    openZoomDialog: target => state.reopen(target),
  }
  return { msg, tab, payloads, state, actions }
}
function mountAsk(harness) {
  return mountInline(askLoaded.component, { msg: harness.msg }, { claudeAskActions: harness.actions })
}
function makePlanHarness(planInput = '{}') {
  const msg = reactive({
    id: 'plan-1',
    role: 'tool',
    toolName: 'ExitPlanMode',
    status: 'pending',
    planReview: true,
    sessionId: 'chat-1',
    requestId: 'request-plan',
    text: planInput,
  })
  const tab = reactive({
    sessionId: 'chat-1',
    thinking: true,
    runMode: 'plan_mode',
    messages: [{ role: 'assistant', text: '# Implementation plan\n\n1. Inspect\n2. Change' }, msg],
  })
  const payloads = []
  const state = useClaudePlanReview({
    getActiveTab: () => tab,
    sendResponse: async payload => { payloads.push(payload); return { ok: true } },
    onAccepted: () => { tab.runMode = 'edit_automatically' },
  })
  const actions = {
    getPlanData: target => state.getPlanData(target),
    acceptPlan: target => state.finish({ type: 'accept' }, target),
    rejectPlan: target => state.finish({ type: 'reject' }, target),
    submitFeedback: (target, feedback) => state.finish({ type: 'feedback', feedback }, target),
    openZoomPlan: target => state.reopen(target),
  }
  return { msg, tab, payloads, state, actions }
}
function mountPlan(harness) {
  return mountInline(planLoaded.component, { msg: harness.msg }, { claudePlanActions: harness.actions })
}

test('question and plan events prepare pending inline cards without automatically opening overlays', () => {
  const ask = makeAskHarness([{ question: 'Continue?', options: [{ label: 'Yes' }] }])
  assert.equal(ask.state.show(ask.msg), true)
  assert.equal(ask.state.visible.value, false)
  ask.state.syncActiveTab()
  ask.state.activate()
  assert.equal(ask.state.visible.value, false)
  assert.equal(ask.msg.status, 'pending')

  const plan = makePlanHarness()
  assert.equal(plan.state.show(plan.msg), true)
  assert.equal(plan.state.visible.value, false)
  plan.state.syncActiveTab()
  plan.state.activate()
  assert.equal(plan.state.visible.value, false)
  assert.equal(plan.msg.status, 'pending')

  assert.equal(ask.state.reopen(ask.msg), true)
  assert.equal(ask.state.visible.value, true)
  ask.state.close()
  assert.equal(ask.state.visible.value, false)
  assert.equal(plan.state.reopen(plan.msg), true)
  assert.equal(plan.state.visible.value, true)
  plan.state.close()
  assert.equal(plan.state.visible.value, false)
})

test('single-select inline question submits the exact SDK answer and collapses to a decision summary', async () => {
  const harness = makeAskHarness([{ question: 'Continue?', options: [{ label: 'Yes' }, { label: 'No' }] }])
  harness.state.show(harness.msg)
  const wrapper = mountAsk(harness)
  await wrapper.get('[data-testid="ask-option-0-0"]').trigger('click')
  assert.deepEqual(harness.msg.askDraftAnswers, { 'Continue?': 'Yes' })
  await wrapper.get('[data-testid="ask-submit"]').trigger('click')
  assert.deepEqual(harness.payloads, [{
    sessionId: 'chat-1', requestId: 'request-1', answers: { 'Continue?': 'Yes' },
  }])
  assert.equal(harness.msg.status, 'done')
  assert.equal(wrapper.find('[data-testid="ask-submit"]').exists(), false)
  assert.match(wrapper.get('[data-testid="ask-decision-summary"]').text(), /Continue\?.*已选择[：:]\s*Yes/)
  wrapper.unmount()
})

test('multi-select inline options preserve comma-separated answer protocol', async () => {
  const harness = makeAskHarness([{
    question: 'Features?', header: 'Features', multiSelect: true,
    options: [{ label: 'A' }, { label: 'B' }, { label: 'C' }],
  }])
  const wrapper = mountAsk(harness)
  await wrapper.get('[data-testid="ask-option-0-0"]').trigger('click')
  await wrapper.get('[data-testid="ask-option-0-1"]').trigger('click')
  assert.deepEqual(harness.msg.askDraftAnswers, { 'Features?': 'A, B' })
  await wrapper.get('[data-testid="ask-submit"]').trigger('click')
  assert.deepEqual(harness.payloads[0].answers, { 'Features?': 'A, B' })
  wrapper.unmount()
})

test('multiple questions auto-advance and custom answers use the original question keys', async () => {
  const harness = makeAskHarness([
    { header: 'Architecture', question: 'Architecture direction?', options: [{ label: 'Local', description: 'Offline' }] },
    { header: 'Storage', question: 'Storage strategy?', options: [{ label: 'SQLite', preview: 'CREATE TABLE item' }] },
  ])
  const wrapper = mountAsk(harness)
  await wrapper.get('[data-testid="ask-option-0-0"]').trigger('click')
  assert.equal(wrapper.find('[data-testid="ask-option-1-0"]').exists(), true, '自动切到第二题')
  await wrapper.get('[data-testid="ask-custom-input"]').setValue('Use IndexedDB with encryption')
  await wrapper.get('[data-testid="ask-custom-apply"]').trigger('click')
  await wrapper.get('[data-testid="ask-submit"]').trigger('click')
  assert.deepEqual(harness.payloads[0].answers, {
    'Architecture direction?': 'Local',
    'Storage strategy?': 'Use IndexedDB with encryption',
  })
  assert.match(wrapper.get('[data-testid="ask-decision-summary"]').text(), /Architecture direction\?.*Local/)
  assert.match(wrapper.get('[data-testid="ask-decision-summary"]').text(), /Storage strategy\?.*Use IndexedDB with encryption/)
  wrapper.unmount()
})

test('skip sends cancellation without fabricating answers and renders a compact skipped state', async () => {
  const harness = makeAskHarness([{ question: 'Continue?', options: [{ label: 'Yes' }] }])
  const wrapper = mountAsk(harness)
  await wrapper.get('[data-testid="ask-skip"]').trigger('click')
  assert.deepEqual(harness.payloads, [{ sessionId: 'chat-1', requestId: 'request-1', cancelled: true }])
  assert.equal(harness.msg.status, 'denied')
  assert.equal(harness.msg.askAnswered, undefined)
  assert.match(wrapper.get('[data-testid="ask-decision-summary"]').text(), /已跳过/)
  wrapper.unmount()
})

test('plan inline card falls back to assistant text, approves execution, and updates run mode', async () => {
  const harness = makePlanHarness()
  harness.state.show(harness.msg)
  const wrapper = mountPlan(harness)
  assert.match(wrapper.get('.exit-plan-markdown').node.innerHTML, /Implementation plan/)
  await wrapper.get('[data-testid="plan-accept"]').trigger('click')
  assert.deepEqual(harness.payloads, [{ sessionId: 'chat-1', requestId: 'request-plan', action: { type: 'accept' } }])
  assert.equal(harness.msg.status, 'done')
  assert.equal(harness.msg.planAction, 'accept')
  assert.equal(harness.tab.runMode, 'edit_automatically')
  assert.match(wrapper.get('.plan-action-accept').text(), /已批准执行/)
  wrapper.unmount()
})

test('plan feedback expands inline and Ctrl+Enter submits the original feedback action', async () => {
  const harness = makePlanHarness(JSON.stringify({ plan: '# Ship it', planFilePath: 'D:/repo/PLAN.md' }))
  const wrapper = mountPlan(harness)
  await wrapper.get('[data-testid="plan-feedback-toggle"]').trigger('click')
  await wrapper.get('[data-testid="plan-feedback-input"]').setValue('Add migration tests')
  await wrapper.get('[data-testid="plan-feedback-input"]').trigger('keydown', { key: 'Enter', ctrlKey: true })
  assert.deepEqual(harness.payloads[0].action, { type: 'feedback', feedback: 'Add migration tests' })
  assert.equal(harness.msg.planFeedback, 'Add migration tests')
  assert.match(wrapper.get('.plan-feedback-summary').text(), /Add migration tests/)
  wrapper.unmount()
})

test('plan rejection and zoom are independent inline actions', async () => {
  const rejected = makePlanHarness()
  const rejectWrapper = mountPlan(rejected)
  await rejectWrapper.get('[data-testid="plan-reject"]').trigger('click')
  assert.deepEqual(rejected.payloads[0].action, { type: 'reject' })
  assert.equal(rejected.msg.status, 'denied')
  rejectWrapper.unmount()

  const zoomed = makePlanHarness()
  const zoomWrapper = mountPlan(zoomed)
  assert.equal(zoomed.state.visible.value, false)
  await zoomWrapper.get('[data-testid="plan-zoom"]').trigger('click')
  assert.equal(zoomed.state.visible.value, true)
  zoomWrapper.unmount()
})

test('zoom dialogs support Escape and backdrop close, while cards and locator remain non-blocking', () => {
  for (const relative of [
    'packages/agent/src/components/claudeCode/components/messages/AskQuestionDialog.vue',
    'packages/agent/src/components/claudeCode/components/messages/PlanReviewDialog.vue',
  ]) {
    const source = read(relative)
    assert.match(source, /@click\.self="(?:handleClose|emit\('close'\))"/)
    assert.match(source, /event\.key === 'Escape'/)
    assert.match(source, /window\.removeEventListener\('keydown', onDialogKeydown\)/)
    checkTemplate(relative, `inline-dialog-${relative.split('/').at(-1)}`)
  }

  const index = read('packages/agent/src/components/claudeCode/index.vue')
  assert.match(index, /<template #above-dock>/)
  assert.match(index, /v-if="pendingInteraction"/)
  assert.match(index, /panelRef\.value\?\.jumpToMessage\?\.\(msg\.id, \{ behavior: 'smooth' \}\)/)
  assert.match(index, /provide\('claudeAskActions'/)
  assert.match(index, /provide\('claudePlanActions'/)

  const shell = read('packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue')
  assert.match(shell, /<slot name="above-dock" \/>/)
  assert.match(shell, /jumpToMessage,/)
  for (const relative of [
    'packages/agent/src/components/claudeCode/components/messages/ToolMessageCard.vue',
    'packages/agent/src/components/agentCommon/components/messages/ToolMessageCard.vue',
  ]) {
    const source = read(relative)
    assert.match(source, /needsInlineDecision\.value && !props\.msg\._userToggledExpanded/)
    assert.match(source, /msg-tool--awaiting-decision/)
    assert.match(source, /tool-decision-badge/)
  }
})
