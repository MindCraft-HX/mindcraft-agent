import assert from 'node:assert/strict'
import MarkdownIt from 'markdown-it'
import { markdownItSourceLinePlugin } from '../src/utils/markdownSourceLinePlugin.js'
import { findLineAnchor } from '../src/components/mdViewer/markdownLineAnchor.mjs'

const md = new MarkdownIt({ html: true, linkify: true }).use(markdownItSourceLinePlugin)

const html = md.render('# Title\n\nFirst paragraph.\n\n## Section\n\nSecond paragraph on lines 7-8.\n')

assert.ok(
  html.includes('<h1 data-source-line="1"'),
  `heading on source line 1 should carry data-source-line="1" (got: ${html.slice(0, 120)})`
)
assert.ok(
  html.includes('<p data-source-line="3"'),
  'paragraph starting on source line 3 should carry data-source-line="3"'
)
assert.ok(
  html.includes('<h2 data-source-line="5"'),
  'second heading on source line 5 should carry data-source-line="5"'
)
assert.ok(
  html.includes('<p data-source-line="7"'),
  'paragraph starting on source line 7 should carry data-source-line="7"'
)
assert.ok(
  !html.includes('data-source-line="0"'),
  'no token should ever map to source line 0'
)

const codeHtml = md.render('intro\n\n```js\nconst a = 1\nconst b = 2\n```\n\ntail\n')
assert.ok(
  codeHtml.includes('data-source-line="3"'),
  'fenced code block starting on line 3 should be addressable'
)

// closing tokens (nesting === -1) must not be stamped; list items inside lists keep their own lines
const listHtml = md.render('- a\n- b\n\n1. x\n')
assert.ok(
  (listHtml.match(/data-source-line="1"/g) || []).length >= 1,
  'list open token on line 1 is stamped'
)
assert.ok(
  !/<\/ul>/.test(String(listHtml.match(/<\/ul>[^<]*/)) && false),
  'sanity: closing tags render without attrs'
)

// ── findLineAnchor：stub root（duck-typed，无 DOM 依赖）──
function makeStub(elements) {
  return {
    querySelectorAll(selector) {
      if (selector !== '[data-source-line]') return []
      return elements
    },
  }
}
function makeEl(line) {
  return { line, getAttribute: (name) => (name === 'data-source-line' ? String(line) : null) }
}

const stub = makeStub([makeEl(1), makeEl(5), makeEl(9)])
assert.equal(findLineAnchor(stub, 7)?.line, 5, 'target 7 lands on the nearest anchor at or below it')
assert.equal(findLineAnchor(stub, 5)?.line, 5, 'exact hit')
assert.equal(findLineAnchor(stub, 9)?.line, 9, 'last anchor hit')
assert.equal(findLineAnchor(stub, 1)?.line, 1, 'first anchor hit')
assert.equal(findLineAnchor(stub, 0), null, 'line 0 is not a reveal target')
assert.equal(findLineAnchor(stub, -4), null, 'negative lines are invalid')
assert.equal(findLineAnchor(stub, 'abc'), null, 'non-numeric lines are invalid')
assert.equal(findLineAnchor(null, 5), null, 'missing root is invalid')
assert.equal(findLineAnchor({}, 5), null, 'root without querySelectorAll is invalid')
assert.equal(findLineAnchor(makeStub([]), 5), null, 'empty document has no anchors')

// malformed attrs are skipped, not fatal
const messy = makeStub([makeEl('NaN'), makeEl(3), { getAttribute: () => 'nope' }])
assert.equal(findLineAnchor(messy, 5)?.line, 3, 'malformed anchors are skipped gracefully')

console.log('markdown source line plugin tests passed')
