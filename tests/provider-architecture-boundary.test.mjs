/**
 * T1 架构边界契约测试（codeHub 底座平台化 P0.5a）
 *
 * 依据 docs/provider-onboarding-guide.md 第 7 节 T1、第 8 节边界，断言三件事：
 *   a. 共享设施目录（agentCommon/**、electron/shared/**、packages/agent/shared/**）
 *      不 import 任何 provider 目录（渲染端 claudeCode / codeX / codeBuddy；
 *      主进程 electron/claude、electron/codex、electron/codebuddy 与各 *Agent.js）。
 *   b. provider 目录之间不互相 import（含模板组件引用）。
 *   c. 共享设施的文件名与导出名不含 provider 名（claude / codex / codebuddy 等）。
 *   e. 例外登记（P0.5c）：packages/agent/electron/providers/ 的注册项按设计以 provider 命名
 *      （指南 4.1，文件名即 provider id），不受 c 项约束；作为交换，注册项只能引用自己
 *      provider 的实现，注册项之间不互相引用。
 *
 * 解析方式（不是粗糙正则）：
 *   - .vue 经 vue/compiler-sfc 的 parse() 切出 script / script setup / template 块；
 *     script 与 .js/.mjs/.cjs 一律经 babelParse（@babel/parser，与 Vue 同源）得到真 AST，
 *     从 AST 提取 ImportDeclaration / ExportNamedDeclaration(source) / ExportAllDeclaration /
 *     ImportExpression / import() / require('...')。注释、字符串字面量、模板文本不产生引用。
 *   - 模板组件引用：编译器 AST 的组件 tag 按 PascalCase 映射回 script 的 import 绑定名。
 *     已核实全仓无 app.component() 全局注册、无 resolveComponent()/字符串 :is，故 import
 *     绑定即模板引用的唯一来源；遇到无法归属的组件 tag 会作为「无法追踪」报错（不是放过）。
 *
 * 已知缺口基线（baseline 模式）：
 *   现状存在跨 provider 引用（codeBuddy → codeX 等），直接断言「零缺口」会让门禁变红。
 *   这里断言「实际缺口集合 == 基线集合」：新增缺口 → 测试失败并报出位置；缺口被修掉 →
 *   测试同样失败，提示把基线同步缩小。基线只减不增。
 *   逐项登记在 docs/provider-onboarding-guide.md「现状缺口登记表」。
 *
 * 环境变量 PROVIDER_GAP_REPORT=1 时打印当前缺口清单（遵循 CLAUDE.md：默认无控制台噪音）。
 *
 * 变异验证（2026-12-15，已执行并撤销）：
 *   在 agentCommon/utils/helpers.js 临时加 import '../../codeX/utils/sessionRouting.mjs'
 *   （agentCommon/utils → codeX 需上两级），a 项失败并准确报出 helpers.js:211 与目标
 *   provider codex；撤销后恢复全绿。首次用 '../codeX'（只上一级）做变异时路径不存在、
 *   未触发缺口——说明本测试只统计能解析到真实文件的引用，变异验证必须用真实路径。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, it } from 'node:test'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// vue 是项目直接依赖，vue/compiler-sfc 是其公开 exports 子路径（node_modules/vue/package.json
// 的 exports 含 "./compiler-sfc"）。babeParse 即 @babel/parser.parse（vue/compiler-sfc 的
// dist 里 exports.babelParse = parser.parse）。不用 createRequire 链到传递依赖的内部路径。
const require = createRequire(import.meta.url)
const sfc = require('vue/compiler-sfc')
const { AGENT_DEFINITIONS } = await import(
  pathToFileURL(path.join(ROOT, 'packages/agent/src/registry/agentRegistry.js')).href
)

const GAP_REPORT = process.env.PROVIDER_GAP_REPORT === '1'
const SCRIPT_EXTS = ['.vue', '.js', '.mjs', '.cjs']
const SHARED_DIRS = [
  'packages/agent/src/components/agentCommon',
  'packages/agent/electron/shared',
  'packages/agent/shared',
]

// ── 文件遍历 ──
function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) {
      if (e.name !== 'node_modules' && !e.name.startsWith('__')) walk(full, out)
    } else if (SCRIPT_EXTS.includes(path.extname(e.name))) out.push(full)
  }
  return out
}
const rel = (f) => path.relative(ROOT, f).replace(/\\/g, '/')

// ── provider 目录从渲染端注册表派生（不写死三家）──
// 注意 Windows 大小写不敏感：渲染端 key 是 codex 的目录真实名是 codeX。
// existsSync('.../codex') 会命中 codeX（同一 inode），所以 zoneOf 的比较必须
// 大小写不敏感（lower），但目录根的路径一律用真实大小写生成，扫描出来的文件
// 路径（readdir 返回真实名）与 provider 根路径在 lower 之后一致才能匹配上。
const PROVIDERS = AGENT_DEFINITIONS.map((d) => ({
  key: d.key,
  id: d.runtime.provider,
  mainDir: path.join(ROOT, 'packages/agent/electron', d.runtime.provider),
  agentFile: path.join(ROOT, 'packages/agent/electron', `${d.runtime.provider}Agent.js`),
  rendererDir: path.join(ROOT, 'packages/agent/src/components', d.key),
}))
const PROVIDER_NAMES = PROVIDERS.map((p) => p.id.toLowerCase())
const hasProviderName = (s) => PROVIDER_NAMES.some((n) => String(s).toLowerCase().includes(n))
const lower = (p) => p.replace(/\\/g, '/').toLowerCase()

function zoneOf(file) {
  const r = lower(rel(file))
  for (const d of SHARED_DIRS) {
    if (r === lower(d) || r.startsWith(lower(d) + '/')) return { zone: 'shared', root: d }
  }
  for (const p of PROVIDERS) {
    for (const [kind, root] of [['agentFile', p.agentFile], ['mainDir', p.mainDir], ['rendererDir', p.rendererDir]]) {
      if (!fs.existsSync(root)) continue
      const rr = lower(rel(root))
      if (r === rr || (kind !== 'agentFile' && r.startsWith(rr + '/'))) {
        return { zone: 'provider', provider: p.id, root: rr }
      }
    }
  }
  return { zone: 'other' }
}

// ── 脚本解析：.vue 切块，其余整块 ──
function parseScripts(file, source) {
  const parse = (code) => sfc.babelParse(code, { sourceType: 'unambiguous', plugins: ['jsx'] })
  if (path.extname(file) !== '.vue') {
    return [{ code: source, lineOffset: 0, ast: parse(source), templateAst: null }]
  }
  const { descriptor, errors } = sfc.parse(source, { filename: file })
  if (errors?.length) throw new Error(`SFC parse errors: ${errors.map((e) => e.message).join('; ')}`)
  const out = []
  for (const block of [descriptor.script, descriptor.scriptSetup]) {
    if (!block) continue
    out.push({
      code: block.content,
      lineOffset: block.loc.start.line - 1, // block.loc.start.line 是内容首行在 SFC 中的行号
      ast: parse(block.content),
    })
  }
  if (out.length) out[0].templateAst = descriptor.template?.ast ?? null
  return out
}

// ── 通用 AST 遍历（Babel AST 是 plain object；跳过 loc/comments 等元数据）──
function walkAst(node, visit) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) { for (const n of node) walkAst(n, visit); return }
  if (typeof node.type === 'string') visit(node)
  for (const k of Object.keys(node)) {
    if (k === 'loc' || k === 'range' || k === 'extra' || k === 'errors' || k === 'tokens'
      || k === 'comments' || k === 'leadingComments' || k === 'trailingComments' || k === 'innerComments') continue
    const v = node[k]
    if (v && typeof v === 'object') walkAst(v, visit)
  }
}

function extractRefs(script) {
  const refs = []
  const importedNames = new Map() // local 绑定名 -> specifier（模板组件归属用）
  const add = (node, kind, specifier) => refs.push({ kind, specifier, line: node.loc.start.line + script.lineOffset })
  walkAst(script.ast, (node) => {
    switch (node.type) {
      case 'ImportDeclaration':
        add(node, 'import', node.source.value)
        for (const s of node.specifiers) importedNames.set(s.local.name, node.source.value)
        break
      case 'ExportNamedDeclaration':
      case 'ExportAllDeclaration':
        if (node.source) add(node, 'export-from', node.source.value)
        break
      case 'ImportExpression':
        add(node, 'dynamic-import', node.source?.type === 'StringLiteral' ? node.source.value : null)
        break
      case 'CallExpression': {
        const c = node.callee
        if (c.type === 'Import') {
          const a = node.arguments[0]
          add(node, 'dynamic-import', a?.type === 'StringLiteral' ? a.value : null)
        } else if (c.type === 'Identifier' && c.name === 'require') {
          const a = node.arguments[0]
          add(node, 'require', a?.type === 'StringLiteral' ? a.value : null)
        } else if (c.type === 'MetaProperty' && c.meta?.name === 'import') {
          add(node, `import-meta-${c.property?.name}`, null) // import.meta.glob 等，非字面量可解析
        }
        break
      }
      default: break
    }
  })
  return { refs, importedNames }
}

// 相对路径解析到真实文件（含扩展名补全与 index 文件）。包内无别名 import（已核实）。
function resolveSpecifier(fromFile, spec) {
  if (!spec || !spec.startsWith('.')) return null
  const base = path.resolve(path.dirname(fromFile), spec.split('?')[0])
  const candidates = [base,
    ...['.js', '.mjs', '.cjs', '.vue', '.json'].map((e) => base + e),
    ...['index.js', 'index.mjs', 'index.vue'].map((f) => path.join(base, f))]
  for (const c of candidates) {
    try { if (fs.statSync(c).isFile()) return c } catch { /* try next */ }
  }
  return null
}

// 模板组件 tag → script import 绑定（PascalCase / 原名）。未归属的 tag 报「无法追踪」。
function templateComponentRefs(script) {
  const out = []
  if (!script.templateAst) return out
  const tags = []
  walkAst(script.templateAst, (n) => {
    if (n.type === 1 /* ELEMENT */ && n.tagType === 1 /* COMPONENT */) {
      tags.push({ tag: n.tag, line: n.loc.start.line })
    }
  })
  const localNames = new Set(script.importedNames.keys())
  for (const st of script.ast.program.body) {
    if (st.type === 'VariableDeclaration') {
      for (const d of st.declarations) if (d.id.type === 'Identifier') localNames.add(d.id.name)
    }
    if ((st.type === 'FunctionDeclaration' || st.type === 'ClassDeclaration') && st.id) localNames.add(st.id.name)
  }
  for (const t of tags) {
    const pascal = t.tag.charAt(0).toUpperCase() + t.tag.slice(1).replace(/-([a-z])/g, (_, c) => c.toUpperCase())
    if (localNames.has(t.tag) || localNames.has(pascal)) continue
    // 内置 / 全局组件（element-plus 经 app.use 全局注册；router-view 等）
    if (/^(component|transition|transition-group|keep-alive|teleport|suspense|template|slot|router-view|router-link)$/i.test(t.tag)) continue
    if (/^El[A-Z]/.test(t.tag) || t.tag.startsWith('el-')) continue
    out.push({ tag: t.tag, line: t.line })
  }
  return out
}

// 导出名提取：ESM export 声明 + CJS module.exports / exports.xxx
function extractExportNames(script) {
  const names = []
  const push = (node, name) => { if (name) names.push({ name, line: node.loc.start.line + script.lineOffset }) }
  for (const st of script.ast.program.body) {
    if (st.type === 'ExportNamedDeclaration') {
      const d = st.declaration
      if (d?.type === 'VariableDeclaration') for (const dec of d.declarations) push(dec, dec.id.name)
      else if (d?.id) push(d, d.id.name)
      for (const sp of st.specifiers || []) push(sp, sp.exported.name ?? sp.exported.value)
    } else if (st.type === 'ExportDefaultDeclaration' && st.declaration?.id) {
      push(st, st.declaration.id.name)
    } else if (st.type === 'ExpressionStatement' && st.expression.type === 'AssignmentExpression') {
      const { left, right } = st.expression
      const isModuleExports = (o) => o?.type === 'MemberExpression' && !o.computed
        && o.object.type === 'Identifier' && o.object.name === 'module'
        && o.property.type === 'Identifier' && o.property.name === 'exports'
      if (isModuleExports(left)) {
        // module.exports = { a, b } / module.exports = identifier
        if (right.type === 'ObjectExpression') {
          for (const prop of right.properties) {
            if (prop.type === 'ObjectProperty') push(prop, prop.key.name ?? prop.key.value)
          }
        } else if (right.type === 'Identifier') push(right, right.name)
      } else if (left.type === 'MemberExpression' && !left.computed) {
        // exports.foo = ... / module.exports.foo = ...
        const isExports = (left.object.type === 'Identifier' && left.object.name === 'exports') || isModuleExports(left.object)
        if (isExports) push(left, left.property.name)
      }
    }
  }
  return names
}

// ── 主扫描（模块加载期同步执行：before 挂 describe 外会在多文件 TAP 顶层按序交错，
//    导致扫描晚于测试执行；扫描是纯同步 CPU 工作，放模块顶层最简单可靠）──
const gaps = (() => {
  const files = [
    ...SHARED_DIRS.map((d) => path.join(ROOT, d)),
    ...PROVIDERS.flatMap((p) => [p.mainDir, p.agentFile, p.rendererDir]),
  ].filter((p) => fs.existsSync(p))
    .flatMap((p) => (fs.statSync(p).isDirectory() ? walk(p) : [p]))

  const gaps = { sharedToProvider: [], crossProvider: [], sharedNames: [], untraceable: [] }

  for (const file of files) {
    const zone = zoneOf(file)
    const scripts = parseScripts(file, fs.readFileSync(file, 'utf8'))
    for (const script of scripts) {
      const { refs, importedNames } = extractRefs(script)
      script.importedNames = importedNames
      for (const r of refs) {
        if (r.specifier === null) {
          gaps.untraceable.push(`${rel(file)}:${r.line} ${r.kind}（非字面量，无法静态解析）`)
          continue
        }
        const target = resolveSpecifier(file, r.specifier)
        if (!target) continue // 裸模块名（vue 等）或不存在的路径，与边界无关
        const tz = zoneOf(target)
        if (zone.zone === 'shared' && tz.zone === 'provider') {
          gaps.sharedToProvider.push(`${rel(file)}:${r.line} import '${r.specifier}' → ${tz.provider}（${rel(target)}）`)
        } else if (zone.zone === 'provider' && tz.zone === 'provider' && tz.provider !== zone.provider) {
          gaps.crossProvider.push(`${zone.provider} → ${tz.provider}: ${rel(file)}:${r.line} import '${r.specifier}'（${rel(target)}）`)
        }
      }
      if (zone.zone === 'shared') {
        for (const { name, line } of extractExportNames(script)) {
          if (hasProviderName(name)) gaps.sharedNames.push(`${rel(file)}:${line} 导出名 '${name}' 含 provider 名`)
        }
      }
      for (const t of templateComponentRefs(script)) {
        gaps.untraceable.push(`${rel(file)}:${t.line} 模板组件 <${t.tag}> 未归属到任何 import 绑定`)
      }
    }
    if (zone.zone === 'shared' && hasProviderName(path.basename(file))) {
      gaps.sharedNames.push(`${rel(file)} 文件名含 provider 名`)
    }
  }

  if (GAP_REPORT) {
    for (const [kind, list] of Object.entries(gaps)) {
      console.log(`\n[T1 gap report] ${kind}: ${list.length}`)
      for (const g of list) console.log('  ' + g)
    }
  }
  return gaps
})()

// ── 已知缺口基线（只减不增；修复后必须同步缩小）──
// 逐项见 docs/provider-onboarding-guide.md「现状缺口登记表」。
const BASELINE = {
  // a. 共享目录 → provider 目录：现状为零，必须保持为零。
  sharedToProvider: [],
  // b. provider 目录互相 import。共 16 条 import 语句、14 个被引用的目标文件。
  //    （P0.5c 已清零 B1/B2：编排核心上提为 electron/shared/orchestrator.js，
  //    codex / codebuddy 不再反向引用 claude/。）
  crossProvider: [
    // ── codeX → claudeCode：ManagePlugins / ManageSkills / ToolAgent。
    //    清零阶段：P5（随「Claude 面板是否纳入壳」决策，方案 5.3 第 1/8 项）。
    "codex → claude: packages/agent/src/components/codex/index.vue:295 import '../claudeCode/components/ManagePlugins.vue'（packages/agent/src/components/claudeCode/components/ManagePlugins.vue）",
    "codex → claude: packages/agent/src/components/codex/index.vue:296 import '../claudeCode/components/ManageSkills.vue'（packages/agent/src/components/claudeCode/components/ManageSkills.vue）",
    "codex → claude: packages/agent/src/components/codex/components/messages/ToolMessageCard.vue:65 import '../../../claudeCode/components/messages/tools/ToolAgent.vue'（packages/agent/src/components/claudeCode/components/messages/tools/ToolAgent.vue）",
    // ── codeBuddy → codeX：面板与 composable 借用 10 个文件。
    //    清零阶段：P0.5d（ProjectTabs/HistorySidebar/MessageList 与 codeX utils 上提 agentCommon）。
    "codebuddy → codex: packages/agent/src/components/codeBuddy/index.vue:235 import '../codeX/components/ProjectTabs.vue'（packages/agent/src/components/codeX/components/ProjectTabs.vue）",
    "codebuddy → codex: packages/agent/src/components/codeBuddy/index.vue:236 import '../codeX/components/HistorySidebar.vue'（packages/agent/src/components/codeX/components/HistorySidebar.vue）",
    "codebuddy → codex: packages/agent/src/components/codeBuddy/index.vue:237 import '../codeX/components/messages/MessageList.vue'（packages/agent/src/components/codeX/components/messages/MessageList.vue）",
    "codebuddy → codex: packages/agent/src/components/codeBuddy/index.vue:262 import '../codeX/utils/queuedInputFlush.mjs'（packages/agent/src/components/codeX/utils/queuedInputFlush.mjs）",
    "codebuddy → codex: packages/agent/src/components/codeBuddy/index.vue:286 import '../codeX/utils/sessionRouting.mjs'（packages/agent/src/components/codeX/utils/sessionRouting.mjs）",
    "codebuddy → codex: packages/agent/src/components/codeBuddy/index.vue:288 import '../codeX/utils/toolNameMatchers.mjs'（packages/agent/src/components/codeX/utils/toolNameMatchers.mjs）",
    "codebuddy → codex: packages/agent/src/components/codeBuddy/index.vue:297 import '../codeX/utils/codexMetricsMerge.mjs'（packages/agent/src/components/codeX/utils/codexMetricsMerge.mjs）",
    "codebuddy → codex: packages/agent/src/components/codeBuddy/index.vue:300 import '../codeX/utils/visibleUserMessages.mjs'（packages/agent/src/components/codeX/utils/visibleUserMessages.mjs）",
    "codebuddy → codex: packages/agent/src/components/codeBuddy/composables/useCodebuddyAgentStream.js:5 import '../../codeX/utils/sessionRouting.mjs'（packages/agent/src/components/codeX/utils/sessionRouting.mjs）",
    "codebuddy → codex: packages/agent/src/components/codeBuddy/composables/useCodebuddyAgentStream.js:6 import '../../codeX/utils/functionCallToolPreview.mjs'（packages/agent/src/components/codeX/utils/functionCallToolPreview.mjs）",
    "codebuddy → codex: packages/agent/src/components/codeBuddy/composables/useCodebuddyHistory.js:5 import '../../codeX/utils/visibleUserMessages.mjs'（packages/agent/src/components/codeX/utils/visibleUserMessages.mjs）",
    "codebuddy → codex: packages/agent/src/components/codeBuddy/utils/codebuddyHistoryEvents.mjs:1 import '../../codeX/utils/functionCallToolPreview.mjs'（packages/agent/src/components/codeX/utils/functionCallToolPreview.mjs）",
    "codebuddy → codex: packages/agent/src/components/codeBuddy/utils/codebuddyHistoryHydration.mjs:1 import '../../codeX/utils/visibleUserMessages.mjs'（packages/agent/src/components/codeX/utils/visibleUserMessages.mjs）",
  ],
  // c. 共享设施命名带 provider 名。清零阶段：P0.5b/P0.5c（adapter 参数化工厂、模型守卫按注册项派生）。
  sharedNames: [
    // ── 渲染端 adapter 命名工厂：P0.5d 参数化工厂取代后清零。
    'packages/agent/src/components/agentCommon/composables/tabProviderAdapter.mjs 导出名含 provider 名（createClaudeTabAdapter / createCodexTabAdapter / createCodebuddyTabAdapter）',
    'packages/agent/src/components/agentCommon/composables/historyProviderAdapter.mjs 导出名含 provider 名（createClaudeHistoryAdapter / createCodexHistoryAdapter / createCodebuddyHistoryAdapter）',
    // ── codex 专属草稿工具放在共享目录（文件+导出双命名）：P0.5d 随 codeX utils 上提一并改名。
    'packages/agent/src/components/agentCommon/utils/codexEmptyDraft.cjs 文件名含 provider 名',
    'packages/agent/src/components/agentCommon/utils/codexEmptyDraft.mjs 文件名含 provider 名',
    'packages/agent/src/components/agentCommon/utils/codexEmptyDraft.{cjs,mjs} 导出名含 provider 名（isDefaultCodexDraftTitle / isMeaningfulCodexLocalDraft / isEmptyCodexLocalDraft）',
    // ── 模型守卫的 provider 专属导出：P0.5c 按注册项派生后清零。
    'packages/agent/shared/providerModelGuard.{cjs,mjs} 导出名含 provider 名（CLAUDE_MODEL_TIERS / CODEX_MODEL_SLOT_FALLBACKS / buildCodexActiveModelSet / resolveClaudeSessionModel / resolveCodexSessionModel）',
    // ── 通道组常量带 provider 前缀：CLAUDE_CHANNELS / CODEX_CHANNELS / CODEBUDDY_CHANNELS
    //    是「每组一个命名导出」的手写结构。P0.5c 通道组工厂落地后保留既有常量名作为
    //    兼容别名（改名会破坏 preload fallback 与既有契约），届时重新评估本条基线。
    'packages/agent/shared/ipcChannels.js 导出名含 provider 名（CLAUDE_CHANNELS / CODEX_CHANNELS / CODEBUDDY_CHANNELS）',
  ],
  untraceable: [],
}

describe('T1 架构边界（基线模式）', () => {
  it('a. 共享设施目录不 import 任何 provider 目录', () => {
    assert.deepEqual(gaps.sharedToProvider, BASELINE.sharedToProvider,
      '共享目录 → provider 目录的引用集合与基线不一致（新增即违规；清零后请保持基线为空）')
  })

  it('b. provider 目录之间不互相 import（实际缺口 == 已知基线）', () => {
    const actual = [...gaps.crossProvider].sort()
    const expected = [...BASELINE.crossProvider].sort()
    const added = actual.filter((g) => !expected.includes(g))
    const removed = expected.filter((g) => !actual.includes(g))
    const lines = []
    if (added.length) lines.push('【新增跨 provider 引用，违反架构边界】', ...added.map((g) => '  + ' + g))
    if (removed.length) lines.push('【以下基线缺口已不存在，请把基线同步缩小】', ...removed.map((g) => '  - ' + g))
    assert.ok(added.length === 0 && removed.length === 0, lines.join('\n') || '缺口集合与基线不一致')
  })

  it('c. 共享设施的文件名与导出名不含 provider 名（缺口文件集合 == 基线文件集合）', () => {
    // 按文件聚合：同一文件的多个导出名归为一个缺口文件；基线里的 {cjs,mjs} 展开为两个文件。
    const expectedFiles = [
      'packages/agent/src/components/agentCommon/composables/tabProviderAdapter.mjs',
      'packages/agent/src/components/agentCommon/composables/historyProviderAdapter.mjs',
      'packages/agent/src/components/agentCommon/utils/codexEmptyDraft.cjs',
      'packages/agent/src/components/agentCommon/utils/codexEmptyDraft.mjs',
      'packages/agent/shared/providerModelGuard.cjs',
      'packages/agent/shared/providerModelGuard.mjs',
      'packages/agent/shared/ipcChannels.js',
    ]
    const filesWithGap = new Set(gaps.sharedNames.map((g) => g.split(' ')[0].replace(/:\d+$/, '')))
    const added = [...filesWithGap].filter((f) => !expectedFiles.includes(f))
    const removed = expectedFiles.filter((f) => !filesWithGap.has(f))
    const lines = []
    if (added.length) lines.push('【新增命名缺口文件】', ...added.map((f) => '  + ' + f))
    if (removed.length) lines.push('【以下文件的命名缺口已修复，请把基线同步缩小】', ...removed.map((f) => '  - ' + f))
    if (lines.length) lines.push('实际明细：', ...gaps.sharedNames.map((g) => '    ' + g))
    assert.ok(added.length === 0 && removed.length === 0, lines.join('\n'))
  })

  it('d. 所有模块引用与模板组件都可静态追踪（无解析逃逸口）', () => {
    assert.deepEqual(gaps.untraceable, BASELINE.untraceable,
      '出现无法静态解析的引用或模板组件，需要扩展解析器而不是放过')
  })

  it('e. 注册项目录按设计以 provider 命名（登记为 c 项命名规则的豁免），注册项只引用自己的 provider 实现', () => {
    // 指南 4.1：每个 provider 一个注册项文件，文件名即 provider id——注册项本来就该以 provider 命名。
    // packages/agent/electron/providers 不在 SHARED_DIRS 内，本就不受 c 项「共享设施命名」约束；
    // 这里显式登记这条例外，并用一条真实边界守住它：注册项之间不互相引用，注册项只引用
    // 自己 provider 的实现（平台文件 registry.js / index.js 不得引用任何 provider 实现）。
    const dir = path.join(ROOT, 'packages/agent/electron/providers')
    assert.ok(fs.existsSync(dir), 'providers/ 注册项目录应存在')
    const files = walk(dir)
    const violations = []
    for (const file of files) {
      const ownId = path.basename(file, path.extname(file))
      for (const script of parseScripts(file, fs.readFileSync(file, 'utf8'))) {
        for (const ref of extractRefs(script).refs) {
          if (ref.specifier === null) continue
          const target = resolveSpecifier(file, ref.specifier)
          if (!target) continue // 裸模块名或共享模块，与 provider 边界无关
          const tz = zoneOf(target)
          if (tz.zone === 'provider' && tz.provider !== ownId) {
            violations.push(`${rel(file)}:${ref.line} import '${ref.specifier}' → ${tz.provider}`)
          }
        }
      }
    }
    assert.deepEqual(violations, [],
      '注册项只能引用自己 provider 的实现；需要跨 provider 共用的东西上提到 agentCommon 或 electron/shared')
    // 豁免只对注册项目录生效：共享设施目录里出现以 provider 命名的文件仍由 c 项报出。
    assert.ok(!SHARED_DIRS.includes('packages/agent/electron/providers'))
  })
})
