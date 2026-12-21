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
  assert.match(source, /defineEmits\(\['confirm', 'cancel', 'toggle-thinking', 'hover', 'effort-change'\]\)/)
  assert.match(source, /emit\('effort-change', effort\.id\)/, 'effort changes apply immediately through the shell')
  assert.match(source, /key === 'ArrowLeft' \|\| key === 'ArrowRight'/)
  assert.match(source, /type="range"/)
  assert.match(source, /function onSliderChange\(event\)[\s\S]{0,420}emitEffortChange\(index\)/)
  assert.match(source, /function selectEffort\(index\)[\s\S]{0,120}commitEffort\(index\)/)
  assert.match(source, /if \(key === 'Escape'\)[\s\S]{0,120}emit\('cancel'\)/)
  assert.match(source, /if \(key === 'Enter'\)[\s\S]{0,260}confirmHovered\(\)/)
})

// ── rendered component states ──

test('ModelPalette compiles and renders models, current check, effort slider with ticks and thinking toggle', async () => {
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
  // 思考强度是离散滑块（可点击/拖动/键盘左右），不再是圆点。
  assert.equal((html.match(/model-palette-dot/g) || []).length, 0)
  assert.match(html, /type="range"/)
  assert.match(html, /data-testid="model-palette-slider"/)
  assert.match(html, /class="model-palette-slider"[^>]*min="0"[^>]*max="2"[^>]*value="1"/)
  assert.match(html, /data-testid="model-palette-effort-value">中</)
  // 推理强度标签使用中性线性脑图标（currentColor，浅/深主题跟随文字色）。
  assert.match(html, /class="model-palette-effort-icon"[^>]*stroke="currentColor"/)
  // 刻度使用公共档位文案，当前档位之前的刻度为已填充状态。
  assert.equal((html.match(/class="model-palette-tick active/g) || []).length, 2)
  assert.match(html, /data-effort-id="medium"/)
  assert.match(html, /class="model-palette-tick active current"[^>]*data-effort-id="medium"/)
  assert.match(html, /title="低"/)
  assert.match(html, /title="高"/)
  assert.match(html, /model-palette-slider-fill[^>]*width:\s*50%/)
  assert.match(html, /model-palette-thinking-toggle[^>]*active/)
  assert.match(html, /aria-checked="true"/)
})

test('ModelPalette keeps the model list internally scrollable with a sticky footer and thin custom scrollbar', async () => {
  const source = read(COMPONENT)
  const template = source.slice(0, source.indexOf('<script setup>'))
  const style = source.slice(source.indexOf('<style scoped>'))
  const listIndex = template.indexOf('data-testid="model-palette-list"')
  const footerIndex = template.indexOf('data-testid="model-palette-footer"')
  assert.ok(listIndex >= 0 && footerIndex > listIndex, 'footer follows the scrollable model list')
  const footerMarkup = template.slice(footerIndex, template.indexOf('</template>', footerIndex))
  assert.match(footerMarkup, /model-palette-effort/)
  assert.match(footerMarkup, /model-palette-version-hint/)
  assert.match(footerMarkup, /model-palette-thinking/)
  assert.match(template, /v-if="hasFooter" class="model-palette-footer"/)

  // Panel is a flex column constrained to the viewport; only the list scrolls.
  const panelBlock = style.slice(style.indexOf('.model-palette {'), style.indexOf('}', style.indexOf('.model-palette {')))
  assert.match(panelBlock, /max-height:\s*min\(calc\(100vh - 32px\), 480px\)/)
  assert.match(panelBlock, /display:\s*flex/)
  assert.match(panelBlock, /flex-direction:\s*column/)
  assert.match(panelBlock, /overflow:\s*hidden/)
  assert.doesNotMatch(panelBlock, /overflow-y:\s*auto/, 'the whole panel should not be the scroll container')
  assert.doesNotMatch(panelBlock, /(?:^|\s)height:\s*\d/, 'no fixed height: short model lists leave no extra blank space')

  const listBlock = style.slice(style.indexOf('.model-palette-list {'), style.indexOf('}', style.indexOf('.model-palette-list {')))
  assert.match(listBlock, /flex:\s*0 1 auto/)
  assert.match(listBlock, /min-height:\s*0/)
  assert.match(listBlock, /max-height:\s*min\(44vh, 320px\)/)
  assert.match(listBlock, /overflow-y:\s*auto/)
  assert.match(listBlock, /overscroll-behavior:\s*contain/)
  assert.match(listBlock, /scrollbar-width:\s*auto/)
  assert.match(listBlock, /scrollbar-color:\s*auto/, 'overrides the shell-wide standard properties so WebKit pseudo styles apply in Chromium')

  // Thin themed scrollbar matching settings-page.scss; WebKit rules stay active in Chromium.
  assert.match(style, /\.model-palette-list::-webkit-scrollbar \{ width: 6px; height: 6px; \}/)
  assert.match(style, /\.model-palette-list::-webkit-scrollbar-track \{ background: transparent; \}/)
  assert.match(style, /\.model-palette-list::-webkit-scrollbar-thumb \{[^}]*background: var\(--cc-scrollbar-thumb\);[^}]*border-radius: 3px;/)
  assert.match(style, /\.model-palette-list::-webkit-scrollbar-thumb:hover \{ background: var\(--cc-scrollbar-thumb-hover\); \}/)
  assert.match(style, /@supports \(-moz-appearance: none\) \{[\s\S]{0,220}scrollbar-width: thin;[\s\S]{0,140}scrollbar-color: var\(--cc-scrollbar-thumb\) transparent;/)

  const footerBlock = style.slice(style.indexOf('.model-palette-footer {'), style.indexOf('}', style.indexOf('.model-palette-footer {')))
  assert.match(footerBlock, /flex:\s*0 0 auto/)
  assert.match(footerBlock, /position:\s*sticky/)
  assert.match(footerBlock, /bottom:\s*0/)
  assert.match(footerBlock, /background:\s*var\(--cc-bg-elevated\)/)
})

test('ModelPalette renders a long account model catalog inside the list with the effort controls in the footer', async () => {
  const models = [
    'MiniMax-M4-Highspeed', 'DeepSeek-V4.1-Flash', 'GLM-5.4', 'GLM-5.3', 'GLM-5.3-Flash',
    'GLM-5.2', 'Space-Bunny', 'MiniMax-M3.1-Flash', 'Kimi-K3.1-Pro', 'Kimi-K3',
    'Kimi-K2.8-Preview', 'DeepSeek-V4-Pro', 'Step-5', 'Xiaomi MiMo-V2.6-Pro', 'hy4flash-free',
  ].map((name, index) => ({ id: name, name, desc: `x${(index + 1) / 10} credits` }))
  const html = await renderComponent(modelPalette.component, {
    visible: true,
    models,
    currentModel: 'MiniMax-M4-Highspeed',
    efforts: [
      { id: 'low', labelKey: 'slashCmd.effortLow' },
      { id: 'medium', labelKey: 'slashCmd.effortMedium' },
      { id: 'high', labelKey: 'slashCmd.effortHigh' },
      { id: 'xhigh', labelKey: 'slashCmd.effortXHigh' },
      { id: 'max', labelKey: 'slashCmd.effortMax' },
    ],
    currentEffort: 'high',
  }, { locales })
  assert.equal((html.match(/data-model-id=/g) || []).length, 15, 'all models stay in the internally scrollable list')
  assert.equal((html.match(/model-palette-row active/g) || []).length, 1, 'the current model keeps hover/selected highlight')
  const listAt = html.indexOf('data-testid="model-palette-list"')
  const footerAt = html.indexOf('data-testid="model-palette-footer"')
  assert.ok(listAt >= 0 && footerAt > listAt)
  assert.ok(html.indexOf('MiniMax-M4-Highspeed') > listAt && html.indexOf('MiniMax-M4-Highspeed') < footerAt)
  const footerHtml = html.slice(footerAt)
  assert.match(footerHtml, /data-testid="model-palette-effort"/)
  assert.match(footerHtml, /data-testid="model-palette-slider"/)
  assert.match(footerHtml, /data-testid="model-palette-effort-value">高</)
  for (const label of ['低', '中', '高', '超高', '最大']) assert.match(footerHtml, new RegExp(`>${label}<`))

  const noFooter = await renderComponent(modelPalette.component, {
    visible: true,
    models: [{ id: 'only', name: 'Only' }],
    currentModel: 'only',
  }, { locales })
  assert.equal(noFooter.includes('model-palette-footer'), false, 'no empty footer/whitespace when there are no effort controls')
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

test('ModelPalette only renders the offered effort subset while keeping raw English ids and localized labels', async () => {
  const html = await renderComponent(modelPalette.component, {
    visible: true,
    models: [{ id: 'claude-haiku-4-5', name: 'Haiku' }],
    currentModel: 'claude-haiku-4-5',
    efforts: [{ id: 'low', labelKey: 'slashCmd.effortLow' }, { id: 'medium', labelKey: 'slashCmd.effortMedium' }],
    currentEffort: 'medium',
  }, { locales })
  assert.equal((html.match(/data-effort-id=/g) || []).length, 2)
  assert.match(html, /data-effort-id="low"/)
  assert.match(html, /data-effort-id="medium"/)
  for (const absent of ['high', 'xhigh', 'max', 'ultra']) {
    assert.equal(html.includes(`data-effort-id="${absent}"`), false, `${absent} must not be offered by this model`)
  }
  assert.match(html, /title="低"/)
  assert.match(html, /title="中"/)
  assert.doesNotMatch(html, /title="高"/)
  assert.match(html, /data-testid="model-palette-effort-value">中</)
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

test('ModelPalette renders real disabled model ids with an unavailable badge, tooltip and native disabled semantics', async () => {
  const html = await renderComponent(modelPalette.component, {
    visible: true,
    models: [
      { id: 'gemini-4-carbon', name: 'Gemini 4 Carbon', desc: 'gemini-4-carbon' },
      {
        id: 'claude-sonnet-5-5',
        name: 'claude-sonnet-5-5',
        desc: 'claude-sonnet-5-5',
        disabled: true,
        disabledLabelKey: 'agent.modelSessionSwitchUnavailable',
        disabledTitleKey: 'agent.antigravityModelSessionUnavailable',
      },
    ],
    currentModel: 'gemini-4-carbon',
    efforts: [{ id: 'low' }, { id: 'high' }],
    currentEffort: 'high',
  }, { locales })

  const rowStart = html.indexOf('data-model-id="claude-sonnet-5-5"')
  const buttonStart = html.lastIndexOf('<button', rowStart)
  const row = html.slice(buttonStart, html.indexOf('</button>', rowStart))
  assert.match(row, /aria-disabled="true"/)
  assert.match(row, /\sdisabled(?:\s|=|>)/, 'native disabled blocks pointer and Enter activation')
  assert.match(row, /title="当前 AGY ACP 会话未提供此模型"/)
  assert.match(row, /model-palette-name">claude-sonnet-5-5</)
  assert.match(row, /model-palette-disabled-badge[^>]*>当前会话不可切换</)
  assert.doesNotMatch(row, /model-palette-name">当前会话不支持/)

  const currentRowStart = html.indexOf('data-model-id="gemini-4-carbon"')
  const currentButtonStart = html.lastIndexOf('<button', currentRowStart)
  const currentRow = html.slice(currentButtonStart, html.indexOf('</button>', currentRowStart))
  assert.match(currentRow, /class="model-palette-row active current"/)
  assert.match(currentRow, /aria-selected="true"/)
  assert.match(currentRow, /aria-disabled="false"/)
  assert.doesNotMatch(currentRow, /\sdisabled(?:\s|=|>)/)

  const source = read(COMPONENT)
  assert.match(source, /function confirmModel\(item\) \{[\s\S]{0,130}isModelDisabled\(item\)\) return/, 'click/confirm guard rejects disabled options')
  assert.match(source, /props\.models\.find\(candidate => !isModelDisabled\(candidate\)\)/, 'Enter falls back only to an enabled option')
  assert.match(source, /if \(isModelDisabled\(props\.models\[next\]\)\) continue/, 'ArrowUp/ArrowDown skip disabled options')
  assert.match(source, /currentIndex >= 0 && !isModelDisabled\(props\.models\[currentIndex\]\)/, 'opening never puts keyboard hover on a disabled current model')
})

test('ModelPalette row, slider and tick styling has selected/hover/focus feedback without excessive motion', () => {
  const source = read(COMPONENT)
  const style = source.slice(source.indexOf('<style scoped>'))
  assert.match(style, /\.model-palette-row:hover:not\(:disabled\),[\s\S]{0,180}background: color-mix\(in srgb, var\(--cc-bg-hover\)/)
  assert.match(style, /\.model-palette-row\.current \{[^}]*background: color-mix\(in srgb, var\(--cc-primary\) 14%, transparent\);[^}]*box-shadow: inset 3px 0 0 var\(--cc-primary\);/)
  assert.match(style, /\.model-palette-row:focus-visible \{[^}]*outline: 2px solid color-mix\(in srgb, var\(--cc-primary\) 65%, transparent\)/)
  assert.match(style, /\.model-palette-row:disabled \{[^}]*cursor: not-allowed;[^}]*opacity: 0\.52;/)
  assert.match(style, /\.model-palette-row \{[^}]*transition: background-color 0\.12s ease, box-shadow 0\.12s ease, color 0\.12s ease;/)

  // Thicker inset track, gradient fill, 16px bordered thumb with hover/drag shadows.
  assert.match(style, /\.model-palette-slider-rail,[\s\S]{0,180}height: 6px;/)
  assert.match(style, /\.model-palette-slider-rail \{[^}]*box-shadow:[^}]*inset 0 1px 2px/)
  assert.match(style, /\.model-palette-slider-fill \{[^}]*background: linear-gradient\(/)
  assert.match(style, /::-webkit-slider-thumb \{[^}]*width: 16px;[^}]*height: 16px;[^}]*border: 2px solid var\(--cc-bg-elevated\)/)
  assert.match(style, /\.model-palette-slider:hover:not\(:disabled\)::-webkit-slider-thumb \{[^}]*box-shadow:/)
  assert.match(style, /\.model-palette-slider:active:not\(:disabled\)::-webkit-slider-thumb \{[^}]*cursor: grabbing;[^}]*box-shadow:/)
  assert.match(style, /\.model-palette-slider:disabled::-webkit-slider-thumb \{[^}]*background: var\(--cc-text-dim\)/)

  assert.match(style, /\.model-palette-tick\.current \.model-palette-tick-mark \{[^}]*width: 3px;[^}]*height: 7px;[^}]*background: var\(--cc-primary\)/)
  assert.match(style, /\.model-palette-tick:disabled \{[^}]*cursor: not-allowed;[^}]*opacity: 0\.42;/)
  assert.match(style, /@media \(prefers-reduced-motion: reduce\) \{[\s\S]{0,500}transition: none;/)

  // Keep the existing thin themed scrollbar and sticky footer intact.
  assert.match(style, /\.model-palette-list::-webkit-scrollbar-thumb \{[^}]*background: var\(--cc-scrollbar-thumb\)/)
  assert.match(style, /\.model-palette-footer \{[^}]*position: sticky;[^}]*bottom: 0;/)
})

test('ModelPalette re-syncs selected effort index when runtime effort options expand while open, and shell avoids false explicit-lock', async () => {
  const { createRequire } = await import('node:module')
  const req = createRequire(import.meta.url)
  const { compileScript } = req('vue/compiler-sfc')
  const { reactive, nextTick, effectScope } = req('vue')

  const scriptBlock = compileScript(modelPalette.descriptor, { id: 'a1-model-palette-bindings' })
  const code = scriptBlock.content
    .replace(/import\s*\{([^}]+)\}\s*from\s*['"]vue['"]/, 'const {$1} = require("vue");')
    .replace(/import\s*\{([^}]+)\}\s*from\s*['"]\.\.\/utils\/modelDisplay\.mjs['"]/, 'const {$1} = __modelDisplay;')
    .replace(/export default/, 'module.exports =')
  const mod = { exports: {} }
  new Function('require', 'module', '__modelDisplay', `${code}\nreturn module.exports;`)(req, mod, modelDisplayModule)
  const SetupOnlyPalette = mod.exports

  const state = reactive({
    visible: true,
    models: [
      { id: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
      { id: 'gemini-4-neon', name: 'Gemini 4 Neon' },
    ],
    currentModel: 'gemini-4-neon',
    efforts: [{ id: 'high', labelKey: 'slashCmd.effortHigh' }],
    currentEffort: 'high',
  })
  const confirmed = []
  let bindings = null
  const scope = effectScope()
  try {
    scope.run(() => {
      bindings = SetupOnlyPalette.setup(state, {
        emit: (event, payload) => {
          if (event === 'confirm') confirmed.push(payload)
        },
        expose: () => {},
      })
    })
    assert.equal(bindings.selectedEffortIndex.value, 0)
    state.efforts = [
      { id: 'low', labelKey: 'slashCmd.effortLow' },
      { id: 'medium', labelKey: 'slashCmd.effortMedium' },
      { id: 'high', labelKey: 'slashCmd.effortHigh' },
      { id: 'xhigh', labelKey: 'slashCmd.effortXHigh' },
    ]
    await nextTick()
    assert.equal(bindings.selectedEffortIndex.value, 2, 'expanding runtime efforts keeps high selected instead of leaving index 0 (low)')
    bindings.confirmModel(state.models[1])
    assert.deepEqual(confirmed.at(-1), { model: 'gemini-4-neon', effort: 'high' })
  } finally {
    scope.stop()
  }

  // Confirming a model row without changing effort must not mark _effortExplicit=true; narrowing model clamps immediately.
  const shell = read('packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue')
  const start = shell.indexOf('function setEffort(')
  const end = shell.indexOf('\n}', start) + 2
  assert.ok(start >= 0 && end > start)
  const tab = { model: 'gemini-4-neon', effort: 'high' }
  const setEffort = new Function(
    'activeTab', 'availableEffortOptions', 'profile', 'saveHistory', 'invoke',
    `${shell.slice(start, end)}\nreturn setEffort;`,
  )({ value: tab }, { value: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }, { id: 'xhigh' }] }, {}, () => {}, () => {})
  setEffort('high')
  assert.equal(tab._effortExplicit, undefined, 'confirming an unchanged default effort keeps following channel defaults')
  setEffort('xhigh')
  assert.equal(tab.effort, 'xhigh')
  assert.equal(tab._effortExplicit, true)
  assert.match(shell, /await setModel\(selection\.model\)[\s\S]{0,160}await setEffort\(selection\.effort\)/)
})

test('ModelPalette dynamically updates effort ticks when hovering across models and converts to nearest legal effort', async () => {
  const { createRequire } = await import('node:module')
  const req = createRequire(import.meta.url)
  const { compileScript } = req('vue/compiler-sfc')
  const { reactive, nextTick, effectScope } = req('vue')

  const scriptBlock = compileScript(modelPalette.descriptor, { id: 'a1-model-palette-per-model-efforts' })
  const code = scriptBlock.content
    .replace(/import\s*\{([^}]+)\}\s*from\s*['"]vue['"]/, 'const {$1} = require("vue");')
    .replace(/import\s*\{([^}]+)\}\s*from\s*['"]\.\.\/utils\/modelDisplay\.mjs['"]/, 'const {$1} = __modelDisplay;')
    .replace(/export default/, 'module.exports =')
  const mod = { exports: {} }
  new Function('require', 'module', '__modelDisplay', `${code}\nreturn module.exports;`)(req, mod, modelDisplayModule)
  const SetupOnlyPalette = mod.exports

  const carbonEfforts = [{ id: 'low' }, { id: 'medium' }, { id: 'high' }]
  const neonEfforts = [{ id: 'low' }, { id: 'medium' }, { id: 'high' }, { id: 'xhigh' }]
  const proEfforts = [{ id: 'low' }, { id: 'high' }]

  const state = reactive({
    visible: true,
    models: [
      { id: 'gemini-4-carbon', name: 'Gemini 4 Carbon', efforts: carbonEfforts },
      { id: 'gemini-4-neon', name: 'Gemini 4 Neon', efforts: neonEfforts },
      { id: 'gemini-3.1-pro', name: 'Gemini 3.1 Pro', efforts: proEfforts },
    ],
    currentModel: 'gemini-4-neon',
    efforts: neonEfforts,
    currentEffort: 'xhigh',
  })
  const confirmed = []
  const hovered = []
  let bindings = null
  const scope = effectScope()
  try {
    scope.run(() => {
      bindings = SetupOnlyPalette.setup(state, {
        emit: (event, payload) => {
          if (event === 'confirm') confirmed.push(payload)
          if (event === 'hover') hovered.push(payload)
        },
        expose: () => {},
      })
    })
    assert.equal(bindings.activeEfforts.value.length, 4)
    assert.equal(bindings.selectedEffortIndex.value, 3, 'starts on Neon xhigh')

    // Hover Carbon ([low, medium, high]) -> clamps preview to nearest legal effort ('high', index 2)
    bindings.onModelHover(0, state.models[0])
    await nextTick()
    assert.equal(hovered.at(-1), 'gemini-4-carbon')
    assert.deepEqual(bindings.activeEfforts.value.map(e => e.id), ['low', 'medium', 'high'])
    assert.equal(bindings.selectedEffortIndex.value, 2, 'xhigh maps to nearest offered high on Carbon')

    // Hover back to Neon without clicking slider -> restores desired xhigh (index 3)
    bindings.onModelHover(1, state.models[1])
    await nextTick()
    assert.deepEqual(bindings.activeEfforts.value.map(e => e.id), ['low', 'medium', 'high', 'xhigh'])
    assert.equal(bindings.selectedEffortIndex.value, 3)

    // Confirming Carbon commits converted nearest legal effort 'high'
    bindings.onModelHover(0, state.models[0])
    await nextTick()
    bindings.confirmModel(state.models[0])
    assert.deepEqual(confirmed.at(-1), { model: 'gemini-4-carbon', effort: 'high' })

    // Selecting medium on Carbon, hovering 3.1-pro ([low, high]) tie-breaks upward to 'high', or hovering Neon + clicking xhigh commits xhigh
    bindings.selectEffort(3) // no-op on 3-item Carbon
    bindings.onModelHover(1, state.models[1])
    await nextTick()
    bindings.selectEffort(3) // select xhigh on Neon
    bindings.confirmModel(state.models[1])
    assert.deepEqual(confirmed.at(-1), { model: 'gemini-4-neon', effort: 'xhigh' })
  } finally {
    scope.stop()
  }
})
