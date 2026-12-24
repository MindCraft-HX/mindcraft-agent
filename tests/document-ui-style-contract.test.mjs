import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { parse, compileStyle } = require('vue/compiler-sfc')
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8')

function declarationAfter(source, selector, { last = false } = {}) {
  const start = last ? source.lastIndexOf(selector) : source.indexOf(selector)
  assert.notEqual(start, -1, `missing selector: ${selector}`)
  const open = source.indexOf('{', start + selector.length)
  const close = source.indexOf('}', open + 1)
  assert.ok(open > start && close > open, `missing declaration block: ${selector}`)
  return source.slice(open + 1, close)
}

test('document preview keeps the scroll container full-width and centers only the reading measure', () => {
  const source = read('src/documents/DocumentItemView.vue')
  const body = declarationAfter(source, '.doc-body')
  assert.match(body, /width:\s*100%;/)
  assert.match(body, /max-width:\s*none;/)
  assert.match(body, /margin:\s*0;/)
  assert.match(body, /padding:\s*28px max\(28px, calc\(\(100% - 1160px\) \/ 2\)\) 40px;/)
  assert.match(body, /background:\s*var\(--doc-paper\);/)
  assert.doesNotMatch(body, /max-width:\s*1200px|margin:\s*0 auto/)

  // 不增加包裹层，shell 的 bodyRef / getBodyElement / 滚动记忆契约保持不变。
  assert.match(source, /ref="bodyRef"\s+class="doc-body"/)
  assert.match(source, /getBodyElement:\s*\(\)\s*=>\s*bodyRef\.value/)
})

test('document markdown tables use real table layout and fill the available frame', () => {
  const source = read('src/components/mdViewer/viewers/MarkdownViewer.vue')
  const table = declarationAfter(source, '.viewer-markdown:deep(table)', { last: true })
  assert.match(table, /display:\s*table;/)
  assert.match(table, /width:\s*100%;/)
  assert.match(table, /max-width:\s*100%;/)
  assert.match(table, /box-sizing:\s*border-box;/)
  assert.doesNotMatch(table, /display:\s*block;/)
  const cells = declarationAfter(source, '.viewer-markdown:deep(td)')
  assert.match(cells, /overflow-wrap:\s*anywhere;/)

  const editor = read('src/components/mdViewer/editors/MarkdownEditor.vue')
  const editorRoot = declarationAfter(editor, '.md-editor')
  const splitPane = declarationAfter(editor, '.md-split-pane')
  for (const declarations of [editorRoot, splitPane]) {
    assert.match(declarations, /width:\s*100%;/)
    assert.match(declarations, /min-width:\s*0;/)
  }
  assert.match(splitPane, /box-sizing:\s*border-box;/)
  assert.doesNotMatch(editor, /::-webkit-scrollbar/, 'editor panes must consume the global scrollbar baseline')
})

test('global scrollbar baseline covers body teleports, removes arrows, and follows theme text tokens', () => {
  const source = read('src/App.vue')
  assert.match(source, /<style lang="scss">/, 'baseline must be in the non-scoped global style block')
  assert.match(source, /--mc-scrollbar-size:\s*6px;/)

  const standard = declarationAfter(source, '\n*')
  assert.match(standard, /scrollbar-width:\s*auto\s*!important;/)
  assert.match(standard, /scrollbar-color:\s*auto\s*!important;/)
  assert.doesNotMatch(source, /:root body \*/, 'global scrollbar rules must not use descendant backtracking chains')

  const scrollbar = declarationAfter(source, '\n::-webkit-scrollbar')
  assert.match(scrollbar, /width:\s*var\(--mc-scrollbar-size, 6px\)\s*!important;/)
  assert.match(scrollbar, /height:\s*var\(--mc-scrollbar-size, 6px\)\s*!important;/)

  const buttons = declarationAfter(source, '\n::-webkit-scrollbar-button')
  assert.match(buttons, /display:\s*none;/)
  assert.match(buttons, /width:\s*0;/)
  assert.match(buttons, /height:\s*0;/)

  const track = declarationAfter(source, '\n::-webkit-scrollbar-track,')
  const corner = declarationAfter(source, '\n::-webkit-scrollbar-corner')
  const thumb = declarationAfter(source, '\n::-webkit-scrollbar-thumb')
  const hover = declarationAfter(source, '\n::-webkit-scrollbar-thumb:hover')
  const active = declarationAfter(source, '\n::-webkit-scrollbar-thumb:active')
  assert.match(track, /background:\s*transparent\s*!important;/)
  assert.match(corner, /background:\s*transparent\s*!important;/)
  assert.match(thumb, /border-radius:\s*999px\s*!important;/)
  assert.match(thumb, /var\(--cc-text-muted, #8b949e\) 28%, transparent/)
  assert.match(hover, /var\(--cc-text-muted, #8b949e\) 48%, transparent/)
  assert.match(active, /var\(--cc-text-muted, #8b949e\) 60%, transparent/)

  // 已裸露出原生滚动条的高频容器均由全局基线覆盖，不再各写一套白色/粗轨样式。
  for (const rel of [
    'src/documents/DocumentItemView.vue',
    'src/components/mdViewer/editors/CodeMirrorEditor.vue',
    'src/components/mdViewer/editors/MarkdownEditor.vue',
    'packages/agent/src/components/chat/MessageBubble.vue',
    'packages/agent/src/components/chat/MessageList.vue',
    'packages/agent/src/components/chat/SessionList.vue',
    'packages/agent/src/views/ChatView.vue',
  ]) {
    assert.doesNotMatch(read(rel), /::-webkit-scrollbar/, `${rel} must inherit the global scrollbar baseline`)
  }
})

test('all chat markdown tables track appearance font size without provider overrides', () => {
  const source = read('packages/agent/src/components/agentCommon/markdown.css')
  const table = declarationAfter(source, '.agent-markdown .md-table-scroll .md-table-wrap .md-table')
  assert.match(table, /font-size:\s*calc\(var\(--mc-chat-font-size, 13px\) - 0\.5px\);/)
  assert.match(table, /line-height:\s*1\.55;/)
  assert.doesNotMatch(table, /font-size:\s*11px;/)

  const cells = declarationAfter(source, '.agent-markdown .md-table td')
  assert.match(cells, /padding:\s*0\.42em 0\.72em;/)

  // 四家 Provider 复用 agentCommon；这两处历史 scoped 覆盖必须移除。
  for (const rel of [
    'packages/agent/src/components/agentCommon/components/messages/AssistantMessageBubble.vue',
    'packages/agent/src/components/claudeCode/components/messages/AssistantMessageBubble.vue',
  ]) {
    const providerTable = declarationAfter(read(rel), '.assistant-content :deep(.md-table)')
    assert.doesNotMatch(providerTable, /font-size\s*:/, `${rel} must not pin table font size`)
  }
})

test('modified Vue style blocks compile without CSS or SCSS errors', () => {
  for (const rel of [
    'src/App.vue',
    'src/documents/DocumentItemView.vue',
    'src/documents/DocumentHome.vue',
    'src/components/mdViewer/viewers/MarkdownViewer.vue',
    'src/components/mdViewer/editors/MarkdownEditor.vue',
    'src/components/mdViewer/editors/CodeMirrorEditor.vue',
    'packages/agent/src/components/agentCommon/components/messages/AssistantMessageBubble.vue',
    'packages/agent/src/components/claudeCode/components/messages/AssistantMessageBubble.vue',
  ]) {
    const { descriptor, errors } = parse(read(rel), { filename: rel })
    assert.deepEqual(errors, [], `${rel} parse errors`)
    for (const style of descriptor.styles) {
      const result = compileStyle({
        source: style.content,
        filename: rel,
        id: `data-v-${Buffer.from(rel).toString('hex').slice(0, 8)}`,
        scoped: Boolean(style.scoped),
        preprocessLang: style.lang || 'css',
        preprocessOptions: { loadPaths: [path.dirname(path.join(ROOT, rel))] },
      })
      assert.deepEqual(result.errors, [], `${rel} style compile errors`)
    }
  }
})
