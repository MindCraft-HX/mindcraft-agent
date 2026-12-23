import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Linter } from 'eslint'

// 渲染端「未声明的标识符」门禁（独立验收 B.1 之后补的洞）。
//
// 背景：仓库的 eslint 配置只覆盖 packages/agent/electron/**/*.js，渲染端的 .js/.mjs
// 没有任何规则，.vue 被忽略；vite build 也不检查未声明的标识符。结果
// useCodebuddyHistory.js 里一个写错的依赖名在 <script setup> 顶层一执行就
// ReferenceError、整个面板打不开，却四轮审查 + 全量单测 + 构建全部通过。
//
// 做法：用仓库已有的 eslint（不新增依赖）的 Linter，对 CodeBuddy 面板自己的渲染端
// 源码和它用到的共享层（agentCommon）只跑 no-undef。.vue 抽出 <script> 块按 ES 模块
// 解析（不解析模板）。全局名白名单写在本文件里（浏览器标准全局 + Vue 编译宏 +
// 当前 Node 版本的 ES 内建），不依赖 globals 包（它不是直接依赖，换包管理器就可能找不到）。

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SCOPED_DIRS = [
  'packages/agent/src/components/codeBuddy',
  'packages/agent/src/components/agentCommon',
]
const MIN_FILES = 60

// Node 才有的全局：渲染端代码不该用（electron 渲染进程里即便有也不该依赖）
const NODE_ONLY = new Set([
  'process', 'Buffer', 'global', 'require', 'module', 'exports', 'GLOBAL', 'root',
  'setImmediate', 'clearImmediate',
])

// 浏览器标准全局（够用即可：遇到确属浏览器全局而这里没列的，加进来）
const BROWSER_GLOBALS = [
  'window', 'document', 'navigator', 'location', 'history', 'screen', 'name', 'status',
  'localStorage', 'sessionStorage', 'indexedDB', 'caches',
  'requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback',
  'getComputedStyle', 'matchMedia', 'scrollTo', 'scrollBy', 'scroll', 'scrollX', 'scrollY',
  'innerWidth', 'innerHeight', 'outerWidth', 'outerHeight', 'devicePixelRatio',
  'alert', 'confirm', 'prompt', 'open', 'close', 'print', 'focus', 'blur', 'getSelection',
  'postMessage', 'addEventListener', 'removeEventListener', 'dispatchEvent',
  'HTMLElement', 'Element', 'Node', 'Text', 'Comment', 'DocumentFragment', 'ShadowRoot',
  'SVGElement', 'MathMLElement', 'HTMLImageElement', 'HTMLInputElement', 'HTMLTextAreaElement',
  'HTMLCanvasElement', 'HTMLVideoElement', 'HTMLAnchorElement', 'HTMLIFrameElement',
  'CustomEvent', 'KeyboardEvent', 'MouseEvent', 'PointerEvent', 'FocusEvent', 'InputEvent',
  'WheelEvent', 'DragEvent', 'ClipboardEvent', 'CompositionEvent', 'MessageEvent',
  'ResizeObserver', 'IntersectionObserver', 'MutationObserver', 'PerformanceObserver',
  'DOMParser', 'XMLSerializer', 'DOMRect', 'DOMRectReadOnly', 'DOMPoint', 'DOMMatrix',
  'DOMTokenList', 'CSS', 'CSSStyleDeclaration', 'Range', 'Selection', 'Image', 'Option',
  'ImageBitmap', 'createImageBitmap', 'closeImageBitmap', 'OffscreenCanvas', 'Audio',
  'AudioContext', 'AudioWorkletNode',
  'FileReader', 'FileReaderSync', 'WebSocket', 'Worker', 'SharedWorker', 'EventSource',
  'XMLHttpRequest', 'FontFace', 'MediaSource', 'MediaStream', 'Notification', 'speechSynthesis',
]

// <script setup> 编译宏：编译期由 Vue 提供，不需要 import
const VUE_COMPILER_MACROS = [
  'defineProps', 'defineEmits', 'defineExpose', 'defineOptions', 'defineSlots',
  'defineModel', 'withDefaults',
]

function buildGlobals() {
  const realmBuiltins = Object.getOwnPropertyNames(globalThis).filter(n => !NODE_ONLY.has(n))
  return new Set([...realmBuiltins, ...BROWSER_GLOBALS, ...VUE_COMPILER_MACROS])
}

function walk(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name)
    if (ent.isDirectory()) walk(p, out)
    else if (/\.(js|mjs|vue)$/.test(ent.name)) out.push(p)
  }
  return out
}

const SCRIPT_BLOCK_RE = /<script\b([^>]*)>([\s\S]*?)<\/script>/g

/** 把 .vue 拆成可按模块解析的代码块，带原始起始行号 */
function extractScriptBlocks(relFile, raw) {
  if (!relFile.endsWith('.vue')) return [{ code: raw, startLine: 1, skip: false }]
  const blocks = []
  for (const m of raw.matchAll(SCRIPT_BLOCK_RE)) {
    const attrs = m[1]
    const contentStart = m.index + m[0].indexOf('>') + 1
    const startLine = raw.slice(0, contentStart).split('\n').length
    // 外链脚本（src=）与非 JS 类型（JSON 等）不解析；TS 块 espree 解析不了 → 显式报出来
    const skip = /\bsrc\s*=/.test(attrs) || (/\btype\s*=/.test(attrs) && !/\btype\s*=\s*["']module["']/.test(attrs))
    const unsupported = /\blang\s*=\s*["'](?!js["'])/.test(attrs) ? attrs.trim() : ''
    blocks.push({ code: m[2], startLine, skip, unsupported })
  }
  return blocks
}

/** 粗略收集一个块顶层声明的名字（import + 顶层 const/let/var/function/class） */
function collectDeclaredNames(code) {
  const names = new Set()
  const pushAlias = (spec) => {
    const parts = spec.split(/\s+as\s+/).map(s => s.trim()).filter(Boolean)
    if (parts.length) names.add(parts[parts.length - 1])
  }
  for (const m of code.matchAll(/^\s*import\s+(?:([\w$]+)\s*,?\s*)?(?:\{([^}]*)\}|\*\s+as\s+([\w$]+))?/gm)) {
    if (m[1]) names.add(m[1])
    if (m[3]) names.add(m[3])
    if (m[2]) m[2].split(',').map(s => s.trim()).filter(Boolean).forEach(pushAlias)
  }
  for (const m of code.matchAll(/^(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:const|let|var|function\*?|class)\s+([\w$]+)/gm)) {
    names.add(m[1])
  }
  for (const m of code.matchAll(/^(?:export\s+)?(?:const|let|var)\s*[{[]([^}\]]*)[}\]]/gm)) {
    m[1].split(',').map(s => s.trim()).filter(Boolean).forEach(pushAlias)
  }
  return names
}

/** 扫描一段代码：返回 [{ line, column, id }] */
function lintUndef(code, globals, filename) {
  const linter = new Linter()
  const messages = linter.verify(code, [{
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module', globals },
    rules: { 'no-undef': ['error', { typeof: false }] },
  }], { filename })
  const out = []
  for (const msg of messages) {
    if (msg.fatal) {
      out.push({ line: msg.line, column: msg.column, id: `解析失败：${msg.message}` })
      continue
    }
    out.push({ line: msg.line, column: msg.column, id: /'([^']+)' is not defined/.exec(msg.message)?.[1] || msg.message })
  }
  return out
}

function scanFiles(absFiles) {
  const globals = buildGlobals()
  const globalsRecord = Object.fromEntries([...globals].map(n => [n, 'readonly']))
  const findings = []
  for (const abs of absFiles) {
    const rel = path.relative(ROOT, abs).split(path.sep).join('/')
    const raw = fs.readFileSync(abs, 'utf8')
    // 禁止用 eslint-disable 绕过本门禁
    for (const m of raw.matchAll(/eslint-disable[A-Za-z-]*[^\n]*\bno-undef\b/g)) {
      findings.push({ file: rel, line: raw.slice(0, m.index).split('\n').length, id: '不许用 eslint-disable 关掉 no-undef（本门禁唯一的开关是这个测试文件）' })
    }
    const blocks = extractScriptBlocks(rel, raw)
    // 多个 <script> 块的 SFC：块之间共享顶层绑定（Vue 编译时合并），互相把对方声明的名字当全局
    const shared = blocks.length > 1
      ? new Set(blocks.flatMap(b => [...collectDeclaredNames(b.code)]))
      : new Set()
    const fileGlobals = { ...globalsRecord, ...Object.fromEntries([...shared].map(n => [n, 'readonly'])) }
    for (const b of blocks) {
      if (b.skip || !b.code.trim()) continue
      if (b.unsupported) {
        findings.push({ file: rel, line: b.startLine, id: `本门禁不支持的 <script ${b.unsupported}>：要么去掉 lang，要么在本文件里补上对应的解析` })
        continue
      }
      for (const f of lintUndef(b.code, fileGlobals, `${rel}.mjs`)) {
        findings.push({ file: rel, line: b.startLine + f.line - 1, column: f.column, id: f.id })
      }
    }
  }
  return findings
}

function formatFindings(findings) {
  return findings.map(f => `  ${f.file}:${f.line}${f.column ? ':' + f.column : ''}  ${f.id}`).join('\n')
}

describe('CodeBuddy 渲染端源码：未声明的标识符（no-undef）', () => {
  it('门禁自己能抓到「写了但不存在的标识符」（B.1 的原始形态）', () => {
    const globals = Object.fromEntries([...buildGlobals()].map(n => [n, 'readonly']))
    const buggy = [
      "import { isMeaningfulCodexLocalDraft } from './codexEmptyDraft.mjs'",
      "import { createAdapter } from './historyProviderAdapter.mjs'",
      'export function useHistory({ filterMessage }) {',
      '  const adapter = createAdapter({',
      '    filterMessage,',
      '    isMeaningfulCodebuddyLocalDraft,',
      '  })',
      '  window.electronAPI?.save?.(adapter)',
      '  return adapter',
      '}',
    ].join('\n')
    const findings = lintUndef(buggy, globals, 'probe.mjs')
    assert.deepEqual(findings.map(f => f.id), ['isMeaningfulCodebuddyLocalDraft'])
    assert.equal(findings[0].line, 6, '行号是块内行号（.vue 外层会加上块的起始行）')
    // 关掉规则后应当什么都抓不到——证明上面那条确实是 no-undef 报的
    assert.deepEqual(lintUndef(buggy, { ...globals, isMeaningfulCodebuddyLocalDraft: 'readonly' }, 'probe.mjs'), [])
  })

  it('白名单不含 Node 专有全局', () => {
    const globals = buildGlobals()
    for (const name of NODE_ONLY) {
      assert.equal(globals.has(name), false, `${name} 是 Node 专有全局，渲染端不该用`)
    }
    for (const name of ['window', 'document', 'setTimeout', ...VUE_COMPILER_MACROS]) {
      assert.equal(globals.has(name), true)
    }
  })

  it('.vue 抽取：保留原始行号，多块共享顶层名字，外链 / 非 JS 块跳过', () => {
    const raw = [
      '<template><div /></template>',
      '<script>',
      "import shared from './a.js'",
      'export const helper = () => shared',
      'export default { name: "X" }',
      '</script>',
      '<script setup>',
      'const msg = defineProps({ text: String })',
      'const value = helper(msg.text)',
      'const broken = notDeclaredAnywhere',
      '</script>',
      '<script src="./external.js"></script>',
      '<script type="application/json">{ "a": 1 }</script>',
    ].join('\n')
    const blocks = extractScriptBlocks('Probe.vue', raw)
    assert.deepEqual(blocks.map(b => [b.startLine, b.skip]), [[2, false], [7, false], [12, true], [13, true]])

    const globalsRecord = Object.fromEntries([...buildGlobals()].map(n => [n, 'readonly']))
    const shared = new Set(blocks.flatMap(b => [...collectDeclaredNames(b.code)]))
    assert.ok(shared.has('helper') && shared.has('shared') && shared.has('msg'), [...shared].join(','))
    const fileGlobals = { ...globalsRecord, ...Object.fromEntries([...shared].map(n => [n, 'readonly'])) }
    // 块内容以换行开头，所以块内第 4 行 = 文件第 10 行（const broken）
    assert.deepEqual(lintUndef(blocks[1].code, fileGlobals, 'Probe.vue.mjs'), [
      { line: 4, column: 16, id: 'notDeclaredAnywhere' },
    ])
  })

  it('CodeBuddy 面板与共享层渲染端源码里没有未声明的标识符', () => {
    const files = SCOPED_DIRS.flatMap(d => walk(path.join(ROOT, d))).sort()
    assert.ok(files.length >= MIN_FILES, `只扫到 ${files.length} 个文件（预期至少 ${MIN_FILES}），目录是不是挪走了？`)
    assert.ok(files.some(f => f.endsWith(path.join('codeBuddy', 'composables', 'useCodebuddyHistory.js'))), 'useCodebuddyHistory.js 应当在扫描范围内')
    assert.ok(files.some(f => f.endsWith(path.join('codeBuddy', 'index.vue'))), 'codeBuddy/index.vue 应当在扫描范围内')

    const findings = scanFiles(files)
    assert.equal(findings.length, 0, `发现 ${findings.length} 处未声明的标识符（在真实界面里就是 ReferenceError）：\n${formatFindings(findings)}`)
  })
})
