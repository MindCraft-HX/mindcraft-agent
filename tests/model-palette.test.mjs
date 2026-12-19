import test from 'node:test'
import assert from 'node:assert/strict'

import {
  EFFORT_LABEL_KEYS,
  effortLabelKey,
  shortModelName,
} from '../packages/agent/src/components/agentCommon/utils/modelDisplay.mjs'
import {
  createModelPaletteController,
  normalizePalettePayload,
  normalizePaletteSelection,
  useModelPalette,
} from '../packages/agent/src/components/agentCommon/composables/useModelPalette.js'
import {
  checkStyle,
  loadLocales,
  loadSfc,
  read,
  renderComponent,
  textOf,
} from './helpers/sfc-ssr.mjs'

const locales = loadLocales()
const COMPONENT = 'packages/agent/src/components/agentCommon/components/ModelPalette.vue'
const modelDisplayModule = await import('../packages/agent/src/components/agentCommon/utils/modelDisplay.mjs')
const modelPalette = loadSfc(COMPONENT, 'a1-model-palette', {
  '../utils/modelDisplay.mjs': modelDisplayModule,
})

// ── pure helpers ──

test('shortModelName strips provider prefixes and date suffixes, keeps short names intact', () => {
  assert.equal(shortModelName('claude-opus-4-1-20250805'), 'opus-4-1')
  assert.equal(shortModelName(' claude-sonnet-4-5-20250929 '), 'sonnet-4-5')
  assert.equal(shortModelName('claude_fable-5-20260101'), 'fable-5')
  assert.equal(shortModelName('gpt-5.2-codex'), 'gpt-5.2-codex')
  assert.equal(shortModelName('gemini-3.1-pro-preview'), 'gemini-3.1-pro-preview')
  assert.equal(shortModelName('a'.repeat(30)), 'a'.repeat(20))
  assert.equal(shortModelName(''), '')
  assert.equal(shortModelName(null), '')
})

test('effort ids map to the shared slashCmd labels', () => {
  assert.deepEqual(Object.keys(EFFORT_LABEL_KEYS), ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'])
  assert.equal(effortLabelKey('xhigh'), 'slashCmd.effortXHigh')
  assert.equal(effortLabelKey('high', 'fallback.key'), 'slashCmd.effortHigh')
  assert.equal(effortLabelKey('custom', 'fallback.key'), 'fallback.key')
  assert.equal(effortLabelKey('custom'), '')
})

// ── controller state machine ──

test('createModelPaletteController opens, resolves confirm, cancel and re-open', async () => {
  const controller = createModelPaletteController()
  assert.equal(controller.visible.value, false)
  assert.deepEqual(controller.options.value, [])
  const first = controller.open({
    models: [{ id: 'm1' }, { id: 'm2' }],
    efforts: [{ id: 'low' }, { id: 'high' }],
    currentModel: 'm1',
    currentEffort: 'low',
    showThinking: true,
    thinking: true,
  })
  assert.equal(controller.visible.value, true)
  assert.deepEqual(controller.options.value.map(model => model.id), ['m1', 'm2'])
  assert.equal(controller.payload.value.currentModel, 'm1')
  assert.equal(controller.payload.value.showThinking, true)
  controller.confirm({ model: 'm2', effort: 'high' })
  assert.equal(controller.visible.value, false)
  assert.deepEqual(await first, { model: 'm2', effort: 'high' })

  const second = controller.open()
  assert.equal(controller.visible.value, true)
  controller.cancel()
  assert.equal(await second, null)

  // Re-opening resolves the previous promise with null instead of leaking it.
  const third = controller.open({ models: [{ id: 'a' }] })
  const fourth = controller.open({ models: [{ id: 'b' }] })
  assert.equal(await third, null)
  controller.resolve({ model: 'b', effort: '' })
  assert.deepEqual(await fourth, { model: 'b', effort: '' })
})

test('useModelPalette merges getPayload with per-open overrides and normalizes payloads', async () => {
  const palette = useModelPalette({
    getPayload: () => ({ models: [{ id: 'live', name: 'Live' }], currentModel: 'live' }),
  })
  const pending = palette.open({ currentEffort: 'high' })
  assert.deepEqual(palette.payload.value.models.map(model => model.id), ['live'])
  assert.equal(palette.payload.value.currentModel, 'live')
  assert.equal(palette.payload.value.currentEffort, 'high')
  palette.cancel()
  assert.equal(await pending, null)

  assert.deepEqual(normalizePaletteSelection(null), null)
  assert.deepEqual(normalizePaletteSelection({ model: 7, effort: 3 }), { model: '7', effort: '3' })
  const normalized = normalizePalettePayload({ models: [{ id: 1 }, null], efforts: [{ id: '' }, { id: 'low' }] })
  assert.deepEqual(normalized.models.map(m => m.id), ['1'])
  assert.deepEqual(normalized.efforts.map(e => e.id), ['low'])
})

test('ModelPalette and useModelPalette stay presentation-only (no IPC, no window access)', () => {
  const source = read(COMPONENT)
  const composable = read('packages/agent/src/components/agentCommon/composables/useModelPalette.js')
  for (const text of [source, composable]) {
    assert.doesNotMatch(text, /window\.electronAPI|ipcRenderer|electron|fetch\(/)
    assert.doesNotMatch(text, /claude|codex|codebuddy|antigravity/i)
  }
  assert.match(source, /<script setup>/)
  assert.match(source, /defineEmits\(\['confirm', 'cancel', 'toggle-thinking', 'hover'\]\)/)
})

// ── rendered component states ──

test('ModelPalette compiles and renders models, current check, cumulative effort dots and thinking toggle', async () => {
  const { descriptor, filename } = modelPalette
  checkStyle(descriptor, filename, 'a1-model-palette')
  const html = await renderComponent(modelPalette.component, {
    visible: true,
    models: [
      { id: 'm-sonnet', name: 'Sonnet', desc: 'balanced' },
      { id: 'm-opus', labelKey: 'agent.model', desc: 'deep' },
    ],
    currentModel: 'm-sonnet',
    efforts: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }],
    currentEffort: 'medium',
    showThinking: true,
    thinking: true,
  }, { locales })

  assert.match(html, /data-testid="model-palette"/)
  assert.match(html, new RegExp(`data-model-id="m-sonnet"`))
  assert.match(html, /model-palette-name">Sonnet</)
  assert.match(html, /model-palette-model">balanced</)
  assert.match(html, /model-palette-check/)
  // 只有当前模型行有 ✓
  assert.equal((html.match(/model-palette-check/g) || []).length, 1)
  // 累积高亮：medium（索引 1）及之前的 low 都是 active
  assert.equal((html.match(/model-palette-dot active/g) || []).length, 2)
  assert.match(textOf(html), /推理强度 中/)
  assert.match(html, /model-palette-thinking-toggle[^>]*active/)
  assert.match(html, /aria-checked="true"/)
  // 公共档位文案来自 slashCmd.effort*
  assert.match(html, /title="低"/)
  assert.match(html, /title="高"/)
})

test('ModelPalette shows the disabled reason when empty, the effort note instead of dots, and the version hint', async () => {
  const empty = await renderComponent(modelPalette.component, {
    visible: true,
    models: [],
    disabledReasonKey: 'agent.composerLoginToSelect',
  }, { locales })
  assert.match(empty, /data-testid="model-palette-empty"/)
  assert.match(textOf(empty), /登录后可选/)
  assert.equal(empty.includes('model-palette-row'), false)

  const noted = await renderComponent(modelPalette.component, {
    visible: true,
    models: [{ id: 'gpt-x' }],
    efforts: [{ id: 'low' }],
    effortNoteKey: 'agent.effortDecidedByServer',
    versionHintKey: 'agent.maxUltraVersionHint',
  }, { locales })
  assert.match(noted, /model-palette-effort-note/)
  assert.equal((noted.match(/model-palette-dot/g) || []).length, 0)
  assert.match(textOf(noted), /当前渠道的推理强度由模型服务端决定/)
  assert.match(noted, /model-palette-version-hint/)
  assert.match(textOf(noted), /需要 Codex CLI/)

  const hidden = await renderComponent(modelPalette.component, {
    visible: true,
    models: [],
    emptyKey: 'agent.composerNotConfigured',
  }, { locales })
  assert.match(textOf(hidden), /未配置/)
  const closed = await renderComponent(modelPalette.component, { visible: false }, { locales })
  assert.equal(closed.trim(), '')
})

test('ModelPalette keeps the English labels in the en locale', async () => {
  const html = await renderComponent(modelPalette.component, {
    visible: true,
    titleKey: 'agent.modelPaletteTitle',
    models: [{ id: 'gpt-5.2-codex', name: 'Codex 5.2' }],
    currentModel: 'gpt-5.2-codex',
    efforts: [{ id: 'high' }],
    currentEffort: 'high',
    showThinking: true,
  }, { locales, lang: 'en' })
  assert.match(textOf(html), /Model &amp; reasoning effort/)
  assert.match(textOf(html), /Thinking/)
  assert.match(textOf(html), /High/)
})
