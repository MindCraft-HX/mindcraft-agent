import assert from 'node:assert/strict'
import MarkdownIt from 'markdown-it'
import {
  markdownItLocalPathPlugin,
  splitLocalPathText,
} from '../packages/agent/src/components/agentCommon/render.js'

const windowsPath = 'E:\\work\\Timer_manager\\XRADIO_Flash_Developer_Guide-CN.pdf'
const segments = splitLocalPathText(`实际路径 ${windowsPath}。`)

assert.deepEqual(
  segments,
  [
    { type: 'text', content: '实际路径 ' },
    { type: 'path', content: windowsPath, candidate: windowsPath, line: 0 },
    { type: 'text', content: '。' },
  ],
  'tokenizer should split windows paths while keeping trailing Chinese punctuation outside the candidate'
)

assert.equal(
  splitLocalPathText('he/she.go').some((segment) => segment.type === 'path'),
  false,
  'short phrase-like path candidates should not be treated as local files'
)

assert.deepEqual(
  splitLocalPathText('\\\\server\\share[readonly]'),
  [
    { type: 'path', content: '\\\\server\\share[readonly', candidate: '\\\\server\\share[readonly', line: 0 },
    { type: 'text', content: ']' },
  ],
  'current UNC bracket behavior should stay visible until tokenizer support is widened explicitly'
)

assert.equal(
  splitLocalPathText('file:///D:/repo/docs/index.md').some((segment) => segment.type === 'path'),
  true,
  'file:// windows absolute paths should be recognized as local candidates'
)

assert.equal(
  splitLocalPathText('/home/user/My Documents/spec.md').some((segment) => segment.type === 'path'),
  true,
  'unix absolute paths containing spaces should be recognized as one local candidate'
)

assert.equal(
  splitLocalPathText('./docs/index.md').some((segment) => segment.type === 'path'),
  true,
  './ relative paths should be recognized as local candidates'
)

assert.equal(
  splitLocalPathText('../notes/plan.md').some((segment) => segment.type === 'path'),
  true,
  '../ relative paths should be recognized as local candidates'
)

assert.equal(
  splitLocalPathText('/home/user/file.txt').some((segment) => segment.type === 'path'),
  true,
  'unix absolute paths should be recognized as local candidates'
)

const md = new MarkdownIt({ html: true, linkify: true }).use(markdownItLocalPathPlugin)

const html = md.render(`实际路径 ${windowsPath}

请看 docs/index.md。

[打开 TODO](docs/index.md)

\`packages/agent/electron/claudeAgent.js\`

<code>src/main.js</code>`)

assert.ok(
  html.includes('data-path-candidate="E:\\work\\Timer_manager\\XRADIO_Flash_Developer_Guide-CN.pdf"') ||
    html.includes('data-path-candidate="E:\\work\\Timer_manager\\XRADIO_Flash_Developer_Guide-CN.pdf"'.replace(/\\/g, '&#x5C;')),
  'plugin should linkify plain windows paths with underscores'
)
assert.ok(
  html.includes('data-path-candidate="docs/index.md"'),
  'plugin should linkify plain project paths'
)
assert.ok(
  !html.includes('data-path-candidate="docs/index.md。"'),
  'plugin should exclude trailing Chinese punctuation from candidates'
)
assert.equal(
  (html.match(/data-path-candidate="docs\/index\.md"/g) || []).length,
  2,
  'plain path and markdown local link should both route through data-path-candidate'
)
assert.ok(
  html.includes('<code>packages/agent/electron/claudeAgent.js</code>'),
  'inline code should not be linkified by the markdown-it plugin by default'
)
assert.ok(
  html.includes('<code>src/main.js</code>'),
  'raw HTML code content should not be linkified'
)
assert.ok(
  !html.includes('<em>manager\\XRADIO</em>'),
  'underscores inside local paths should not become emphasis'
)

// ── 行号后缀剥离：`path:line` / `path:line:col` / `path:line-end` ──
import {
  splitLocalPathLineSuffix,
  stripLocalPathLineSuffix,
} from '../packages/agent/src/components/agentCommon/markdown/localPathTokenizer.js'

assert.deepEqual(
  splitLocalPathLineSuffix('src/app.js:42'),
  { path: 'src/app.js', lineSuffix: ':42', line: 42 },
  'line suffix should split from path'
)
assert.deepEqual(
  splitLocalPathLineSuffix('src/app.js'),
  { path: 'src/app.js', lineSuffix: '', line: 0 },
  'path without line suffix should return untouched'
)
assert.equal(
  splitLocalPathLineSuffix('D:\\work\\app.js:42:10').path,
  'D:\\work\\app.js',
  'windows drive prefix must survive line:col strip'
)

const withLine = splitLocalPathText('see src/app.js:42 for details')
assert.ok(
  withLine.some((segment) => segment.type === 'path' && segment.candidate === 'src/app.js'),
  'relative path with :line should linkify with clean candidate'
)
assert.ok(
  withLine.some((segment) => segment.type === 'text' && segment.content === ':42'),
  ':line suffix should remain as plain text'
)

const absWithLine = splitLocalPathText('E:\\work\\Timer_manager\\guide.pdf:12')
assert.ok(
  absWithLine.some((segment) => segment.type === 'path' && segment.candidate === 'E:\\work\\Timer_manager\\guide.pdf'),
  'absolute path with :line should produce clean candidate'
)

const inlineMd = md.render('[跳转](docs/index.md:42)')
assert.ok(
  inlineMd.includes('data-path-candidate="docs/index.md"'),
  'markdown link href with :line should resolve to clean path'
)

// ── 行号定位（data-line）：token 化路径 / md 链接 / 行内代码 / 列忽略 ──
const lineSegments = splitLocalPathText('看 src/app.js:42 的实现')
assert.equal(
  lineSegments.find((segment) => segment.type === 'path')?.line,
  42,
  'path segment with :line suffix should carry numeric line'
)
assert.equal(
  splitLocalPathText('看 src/app.js').find((segment) => segment.type === 'path')?.line,
  0,
  'path segment without line suffix should carry line 0'
)

const lineAnchorHtml = md.render('请看 docs/index.md:120。')
assert.ok(
  lineAnchorHtml.includes('data-path-candidate="docs/index.md" data-line="120"'),
  'linkified path anchor should carry data-line for viewer reveal'
)

const mdLinkColHtml = md.render('[x](src/app.js:42:10)')
assert.ok(
  mdLinkColHtml.includes('data-path-candidate="src/app.js"') && mdLinkColHtml.includes('data-line="42"') && !mdLinkColHtml.includes('data-line="42:10"'),
  'markdown link with :line:col should carry line only (column ignored)'
)

import { linkifyStrongLocalPaths } from '../packages/agent/src/components/agentCommon/render.js'
const strongHtml = linkifyStrongLocalPaths('<p>fix in src/app.js:42 now</p>')
assert.ok(
  strongHtml.includes('data-path-candidate="src/app.js"') && strongHtml.includes('data-line="42"'),
  'linkifyStrongLocalPaths output anchor should carry data-line'
)
const strongNoLine = linkifyStrongLocalPaths('<p>fix in src/app.js now</p>')
assert.ok(
  strongNoLine.includes('data-path-candidate="src/app.js"') && !strongNoLine.includes('data-line='),
  'linkifyStrongLocalPaths without line suffix must not emit data-line attr'
)

console.log('local path tokenizer/plugin tests passed')
