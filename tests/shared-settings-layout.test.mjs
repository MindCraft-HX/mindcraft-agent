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

test('shared settings compiles with a left vertical tree nav ("Agents" group first) and right content pane', () => {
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

  // Left sidebar puts the expandable Agents group before platform sections
  const agentsGroupIdx = descriptor.template.content.indexOf('data-testid="settings-nav-group-agents"')
  const platformLoopIdx = descriptor.template.content.indexOf('v-for="item in platformTabs"')
  assert.ok(agentsGroupIdx >= 0 && platformLoopIdx > agentsGroupIdx, 'Agents group must appear first in left navigation')
  assert.match(
    descriptor.template.content,
    /<header class="shared-settings-content-header">[\s\S]*<button[^>]*class="shared-settings-close"/,
    'close button stays pinned in the right content header outside the scrollable body',
  )
})

test('shared settings maintains responsive two-column flex sizing without shrinking sidebar, close, or body', () => {
  assert.match(styleRule('.shared-settings-overlay'), /box-sizing:\s*border-box;\s*padding:\s*16px/)
  const card = styleRule('.shared-settings-card')
  assert.match(card, /width:\s*1100px;\s*max-width:\s*100%/)
  assert.match(card, /max-height:\s*calc\(100vh - 32px\)/)
  assert.match(card, /flex-direction:\s*row/)
  assert.match(card, /min-width:\s*0;\s*min-height:\s*0/)

  const sidebar = styleRule('.shared-settings-sidebar')
  assert.match(sidebar, /width:\s*224px;\s*flex:\s*0 0 224px/)

  const navScroll = styleRule('.shared-settings-nav-scroll')
  assert.match(navScroll, /flex:\s*1;\s*min-height:\s*0/)
  assert.match(navScroll, /overflow-y:\s*auto;\s*overflow-x:\s*hidden/)

  assert.match(styleRule('.shared-settings-close'), /flex:\s*0 0 28px/)

  const body = styleRule('.shared-settings-body')
  assert.match(body, /overflow:\s*auto;\s*min-width:\s*0;\s*min-height:\s*0/)
  assert.match(styleRule('.shared-settings-body :deep(.settings-panel)'), /max-width:\s*100%/)
})
