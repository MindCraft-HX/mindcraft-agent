import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { parse, compileScript, compileTemplate, compileStyle } = require('vue/compiler-sfc')
const filename = 'packages/agent/src/components/codeHub/SharedSettings.vue'
const source = fs.readFileSync(filename, 'utf8')

function styleRule(selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = source.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`))
  assert.ok(match, `missing style rule: ${selector}`)
  return match[1]
}

test('shared settings compiles with a scrollable tab track and a sibling close button', () => {
  const { descriptor, errors } = parse(source, { filename })
  assert.deepEqual(errors, [])
  const script = compileScript(descriptor, { id: 'shared-settings-layout' })
  const template = compileTemplate({
    source: descriptor.template.content,
    filename,
    id: 'shared-settings-layout',
    compilerOptions: { bindingMetadata: script.bindings },
  })
  assert.deepEqual(template.errors, [])
  const style = compileStyle({
    source: descriptor.styles[0].content,
    filename,
    id: 'shared-settings-layout',
    scoped: true,
  })
  assert.deepEqual(style.errors, [])

  assert.match(descriptor.template.content,
    /<div class="shared-settings-tabs">\s*<div class="shared-settings-tabs-scroll">[\s\S]*v-for="t in tabs"[\s\S]*<\/div>\s*<button class="shared-settings-close"/,
    'close stays outside the horizontally scrolling tab track')
})

test('shared settings remains responsive without shrinking tabs, close, or body', () => {
  assert.match(styleRule('.shared-settings-overlay'), /box-sizing:\s*border-box;\s*padding:\s*16px/)
  const card = styleRule('.shared-settings-card')
  assert.match(card, /width:\s*1080px;\s*max-width:\s*100%/)
  assert.match(card, /max-height:\s*calc\(100vh - 32px\)/)
  assert.match(card, /min-width:\s*0;\s*min-height:\s*0/)

  const track = styleRule('.shared-settings-tabs-scroll')
  assert.match(track, /flex:\s*1;\s*min-width:\s*0/)
  assert.match(track, /overflow-x:\s*auto;\s*overflow-y:\s*hidden/)
  assert.match(styleRule('.shared-settings-tab'), /flex:\s*0 0 auto/)
  assert.match(styleRule('.shared-settings-close'), /flex:\s*0 0 28px/)

  const body = styleRule('.shared-settings-body')
  assert.match(body, /overflow:\s*auto;\s*min-width:\s*0;\s*min-height:\s*0/)
  assert.match(styleRule('.shared-settings-body :deep(.settings-panel)'), /max-width:\s*100%/)
})
