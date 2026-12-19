import test from 'node:test'
import assert from 'node:assert/strict'

import {
  checkStyle,
  loadLocales,
  loadSfc,
  read,
  renderComponent,
  textOf,
} from './helpers/sfc-ssr.mjs'

const locales = loadLocales()
const COMPONENT = 'packages/agent/src/components/agentCommon/components/PanelTopBar.vue'
const topBar = loadSfc(COMPONENT, 'a1-panel-top-bar')

test('PanelTopBar compiles and has no switch-agent action, slots or provider names', () => {
  checkStyle(topBar.descriptor, topBar.filename, 'a1-panel-top-bar')
  const source = topBar.source
  assert.doesNotMatch(source, /<slot|switchAgent|switch-agent|emit\('switchAgent'\)/)
  assert.doesNotMatch(source, /claude|codex|codebuddy|antigravity/i)
  assert.doesNotMatch(source, /window\.electronAPI|ipcRenderer/)
  assert.match(source, /defineProps\(\{[\s\S]*cwd: \{ type: String, default: '' \}/)
  assert.match(source, /locked: \{ type: Boolean, default: false \}/)
  assert.match(source, /placeholderKey: \{ type: String, default: 'agent\.clickSelectFolder' \}/)
  assert.match(source, /defineEmits\(\['select-dir', 'open-dir'\]\)/)
  assert.match(source, /class="cc-toolbar"/)
  assert.match(source, /class="cwd-text"/)
})

test('PanelTopBar renders the placeholder when no folder is chosen and the path when chosen', async () => {
  const empty = await renderComponent(topBar.component, { cwd: '', locked: false }, { locales })
  assert.match(empty, /data-testid="panel-top-bar"/)
  assert.match(empty, /class="cc-toolbar"/)
  assert.match(empty, /cwd-text placeholder/)
  assert.doesNotMatch(empty, /cwd-text[^"]*clickable/)
  assert.match(textOf(empty), /点击选择工作目录/)
  assert.equal(empty.includes('title=""'), false)

  const chosen = await renderComponent(topBar.component, { cwd: 'D:/work/demo', locked: true }, { locales })
  assert.match(textOf(chosen), /D:\/work\/demo/)
  assert.match(chosen, /title="D:\/work\/demo"/)
  assert.match(chosen, /cwd-text clickable/)
  assert.equal(chosen.includes('placeholder'), false)

  const lockedEmpty = await renderComponent(topBar.component, {
    cwd: '',
    locked: true,
    placeholderKey: 'agent.selectFolder',
  }, { locales })
  assert.match(textOf(lockedEmpty), /选择文件夹/)
})

test('PanelTopBar click logic emits open-dir for a chosen path and select-dir only when unlocked', async () => {
  const source = read(COMPONENT)
  // The handler is presentation-only: it never calls electronAPI itself (shell handles openFolder).
  const handler = source.slice(source.indexOf('function handleCwdClick()'), source.indexOf('</script>'))
  assert.match(handler, /if \(props\.cwd\) \{\s*\r?\n\s*emit\('open-dir', props\.cwd\)/)
  assert.match(handler, /else if \(!props\.locked\) \{\s*\r?\n\s*emit\('select-dir'\)/)
  assert.doesNotMatch(handler, /electronAPI|openFolder/)
})

test('PanelTopBar uses only --cc-* theme tokens and keeps the shared toolbar class names', () => {
  const source = read(COMPONENT)
  const style = source.slice(source.indexOf('<style'))
  const customProps = [...style.matchAll(/var\((--[a-z0-9-]+)/gi)].map(match => match[1])
  assert.ok(customProps.length > 0)
  for (const name of customProps) assert.match(name, /^--cc-/, name)
  assert.match(style, /\.cc-toolbar\s*\{/)
  assert.match(style, /\.cwd-text\s*\{/)
})
