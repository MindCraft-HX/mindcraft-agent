import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SHELL = path.join(ROOT, 'packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue')
const source = fs.readFileSync(SHELL, 'utf8').replace(/\r\n/g, '\n')
const template = source.slice(0, source.indexOf('<script setup>'))

function cssBlock(selector) {
  const start = source.indexOf(`${selector} {`)
  assert.ok(start >= 0, `CSS block exists: ${selector}`)
  const end = source.indexOf('}', start)
  return source.slice(start, end + 1)
}

test('model pill splits model name and effort suffix so long names ellipsize without dropping · 高', () => {
  const modelStart = template.indexOf('data-testid="composer-model"')
  const runStart = template.indexOf('data-testid="composer-run-mode"')
  assert.ok(modelStart >= 0 && runStart > modelStart)
  const modelMarkup = template.slice(modelStart, runStart)
  assert.match(modelMarkup, /<span class="toolbar-pill-label" :title="modelButtonLabel">/)
  assert.match(modelMarkup, /<span class="toolbar-pill-model">\{\{ modelButtonModelText \}\}<\/span>/)
  assert.match(modelMarkup, /<span v-if="modelButtonEffortText" class="toolbar-pill-effort"> · \{\{ modelButtonEffortText \}\}<\/span>/)
  assert.doesNotMatch(modelMarkup, />\{\{ modelButtonLabel \}\}</, 'full label is not a single clipping text node')

  // The full string stays available for title/aria and downstream feedback.
  assert.match(source, /const modelButtonModelText = computed\(\(\) => \{[\s\S]{0,600}shortModelName\(model\)/)
  assert.match(source, /const modelButtonEffortText = computed\(\(\) => \{[\s\S]{0,220}effortDisplayLabel\(activeTab\.value\?\.effort \|\| ''\)/)
  assert.match(source, /const modelButtonLabel = computed\(\(\) => \{[\s\S]{0,400}effortText \? `\$\{base\} · \$\{effortText\}` : base/)
  // Adjacent permission/run-mode and session-options pills share the same label markup/styles.
  assert.match(template, /data-testid="composer-run-mode"[\s\S]{0,1200}?<span class="toolbar-pill-label">\{\{ currentRunModeLabel \}\}<\/span>/)
  assert.match(template, /data-testid="composer-session-options"[\s\S]{0,1200}?<span class="toolbar-pill-label">\{\{ \$t\('agent\.sessionOptions'\) \}\}<\/span>/)
})

test('toolbar pill label line-height covers glyph ink so descenders/lower strokes are not vertically clipped', () => {
  const label = cssBlock('.cli-toolbar .toolbar-pill-label')
  assert.match(label, /display:\s*flex;/)
  assert.match(label, /align-items:\s*center;/)
  assert.match(label, /gap:\s*4px;/)
  assert.match(label, /min-width:\s*0;/)
  assert.match(label, /white-space:\s*nowrap;/)
  // Base font-size 11px, narrow container 10.5px. Measured glyph ink is ~11-12px and the
  // font box ~15px; line-height: 1.5 gives 15.75-16.5px, never smaller than the ink.
  const lh = label.match(/line-height:\s*([0-9.]+)(px)?;/)
  assert.ok(lh, 'label declares line-height')
  assert.equal(lh[2], undefined, 'line-height is proportional to both 11px and 10.5px font sizes')
  const lineHeight = Number(lh[1])
  assert.ok(lineHeight >= 1.3, `line-height ${lineHeight} leaves enough room for font ascender/descender`)
  // The shared mode-select block is border-box 24px tall with 1px borders (22px content),
  // so a 1.5em (15.75-16.5px) label box still fits and stays vertically centered.
  const modeSelect = cssBlock('.cli-toolbar .mode-select')
  assert.match(modeSelect, /height:\s*24px;/)
  assert.match(modeSelect, /font-size:\s*11px;/)
  // The narrow container only changes height/font-size, not the label's line-height.
  const narrowStart = source.indexOf('@container (max-width: 460px) {')
  const narrowEnd = source.indexOf('\n}\n', narrowStart)
  const narrow = source.slice(narrowStart, narrowEnd + 3)
  assert.match(narrow, /\.cli-toolbar \.mode-select \{[\s\S]{0,180}height:\s*23px;[\s\S]{0,180}font-size:\s*10\.5px;/)
  assert.doesNotMatch(narrow, /\.toolbar-pill-label\s*\{[^}]*line-height:\s*1\b/, 'narrow toolbar must not shrink the label line-height back to 1')
})

test('pill model name ellipsizes while the effort suffix stays fixed and visible', () => {
  const model = cssBlock('.cli-toolbar .toolbar-pill-model')
  assert.match(model, /flex:\s*0 1 auto;/)
  assert.match(model, /min-width:\s*0;/)
  assert.match(model, /overflow:\s*hidden;/)
  assert.match(model, /text-overflow:\s*ellipsis;/)
  assert.match(model, /white-space:\s*nowrap;/)
  const effort = cssBlock('.cli-toolbar .toolbar-pill-effort')
  assert.match(effort, /flex:\s*0 0 auto;/)
  assert.match(effort, /white-space:\s*nowrap;/)
  // Model pill max width still constrains; effort suffix is outside the ellipsis span.
  const modelBtn = cssBlock('.cli-toolbar .cli-model-btn')
  assert.match(modelBtn, /min-width:\s*140px;/)
  assert.match(modelBtn, /max-width:\s*260px;/)
  // Toolbar buttons all share the same 24px height and inline-flex center alignment.
  const btn = cssBlock('.cli-toolbar .toolbar-btn')
  assert.match(btn, /height:\s*24px;/)
  const pills = cssBlock('.cli-toolbar .cli-model-btn,\n.cli-toolbar .run-mode-btn,\n.cli-toolbar .session-options-btn,\n.cli-toolbar .quota-btn')
  assert.match(pills, /display:\s*inline-flex;/)
  assert.match(pills, /align-items:\s*center;/)
  assert.match(pills, /padding:\s*0 8px;/)
})
