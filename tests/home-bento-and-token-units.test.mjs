/**
 * 首页「四大板块 Bento 布局 + 万/亿 & K/M/B 用量统计」重构回归测试。
 *
 * 覆盖：
 *  1. tokenUnitFormat.mjs —— 双轨单位格式化（常规态 / 坐标轴态）、单位体系解析、周期汇总
 *  2. 语言包 —— 中英文递归 key 100% 对称、占位符一致、本次新增词条就位
 *  3. Home.vue / TokenChart.vue —— SFC 模板 / 脚本 / 样式编译；Bento 四板块与更新栏契约
 *  4. TokenChart —— option 被 ECharts 真实消费（图例 / Tooltip 合计 / 关闭缓存后 Y 轴缩放）
 *  5. useHomeData.js —— 内置浏览器卡片数据源（页签 + 历史）、事件刷新、隐私零日志
 *  6. Home.vue —— SSR 渲染与交互（顶栏、四板块、统计面板周期联动、单位 / 图层开关）
 *
 * 运行：node --test tests/home-bento-and-token-units.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire, register } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { inspect } from 'node:util'
import * as echarts from 'echarts'

import * as tokenUnitFormat from '../src/components/Home/tokenUnitFormat.mjs'
import { loadLocales, translateWith, textOf } from './helpers/sfc-ssr.mjs'

const {
  computeHomePeriodSummary,
  formatExactTokens,
  formatTokenCount,
  resolveTokenUnitSystem,
} = tokenUnitFormat

const require = createRequire(import.meta.url)
const { parse, compileScript, compileTemplate, compileStyle } = require('vue/compiler-sfc')
const { createSSRApp, h, ref: vueRef } = require('vue')
const { renderToString } = require('vue/server-renderer')

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const HOME = 'src/views/Home.vue'
const CHART = 'src/components/Home/TokenChart.vue'
const HOME_DATA = 'src/components/Home/useHomeData.js'
const UNIT_PREF_KEY = 'mindcraft_home_token_unit'

const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const count = (haystack, needle) => haystack.split(needle).length - 1
const scriptPart = source => source.slice(source.indexOf('<script setup>'), source.indexOf('</script>'))
const locales = loadLocales()

// ---------------------------------------------------------------------------
// 公共测试设施
// ---------------------------------------------------------------------------

/** 把编译产物（ESM）求值为对象：import 改写为 __m(specifier) 查表，未命中走 require。 */
function evaluateEsm(code, modules, returnExpr) {
  const transformed = code
    .replace(/import\s*\(\s*["']([^"']+)["']\s*\)/g, (_, specifier) => `Promise.resolve(__m(${JSON.stringify(specifier)}))`)
    .replace(/import\s*\*\s*as\s+([A-Za-z_$][\w$]*)\s+from\s*["']([^"']+)["'];?/g, (_, name, specifier) => `const ${name} = __m(${JSON.stringify(specifier)});`)
    .replace(/import\s*\{([^}]*)\}\s*from\s*["']([^"']+)["'];?/g, (_, names, specifier) => `const { ${names.replace(/\s+as\s+/g, ': ').replace(/\s+/g, ' ').trim()} } = __m(${JSON.stringify(specifier)});`)
    .replace(/import\s+([A-Za-z_$][\w$]*)\s+from\s*["']([^"']+)["'];?/g, (_, name, specifier) => `const ${name} = __m(${JSON.stringify(specifier)});`)
    .replace(/export\s+default\s+/, 'const __default__ = ')
    .replace(/export\s+function\s+/, 'function ')
  const factory = new Function('require', '__m', `${transformed}\nreturn ${returnExpr}`)
  return factory(require, specifier => (Object.prototype.hasOwnProperty.call(modules, specifier)
    ? modules[specifier]
    : require(specifier)))
}

function compileSfc(rel, { id, inlineTemplate }) {
  const filename = path.join(ROOT, rel)
  const source = fs.readFileSync(filename, 'utf8')
  const { descriptor, errors } = parse(source, { filename })
  assert.deepEqual(errors, [], `${rel} SFC parse 无错`)
  const script = compileScript(descriptor, { id, inlineTemplate })
  return { source, descriptor, script }
}

function decodeHtml(text) {
  return text.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
}

function captureConsole() {
  const entries = []
  const original = {}
  for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
    original[level] = console[level]
    console[level] = (...args) => {
      // 深序列化：对象 / 数组里的字段也要可见（隐私断言依赖能看见被打印的 URL / 标题）
      entries.push({ level, text: args.map(arg => (arg instanceof Error ? arg.stack || arg.message : inspect(arg, { depth: 6 }))).join(' ') })
    }
  }
  return {
    entries,
    restore() {
      for (const level of Object.keys(original)) console[level] = original[level]
    },
  }
}

/** 临时替换全局变量（window / document / localStorage …），结束后恢复原描述符。 */
async function withGlobals(globals, fn) {
  const originals = {}
  for (const [key, value] of Object.entries(globals)) {
    originals[key] = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
  }
  try {
    return await fn()
  } finally {
    for (const [key, descriptor] of Object.entries(originals)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  }
}

function createFakeEventTarget() {
  const listeners = new Map()
  const dispatched = []
  return {
    dispatched,
    listenerCount(type) {
      return listeners.get(type)?.size ?? 0
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type).add(fn)
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn)
    },
    dispatchEvent(event) {
      dispatched.push(event)
      for (const fn of [...(listeners.get(event.type) || [])]) fn(event)
      return true
    },
  }
}

function createMemoryStorage(initial = []) {
  const store = new Map(initial)
  return {
    store,
    getItem: key => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => { store.set(key, String(value)) },
    removeItem: key => { store.delete(key) },
  }
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

// ---------------------------------------------------------------------------
// 1. tokenUnitFormat.mjs
// ---------------------------------------------------------------------------

const cjk = (value, axis = false) => formatTokenCount(value, { system: 'cjk', axis })
const intl = (value, axis = false) => formatTokenCount(value, { system: 'intl', axis })

test('formatTokenCount · cjk 万级：常规态 1~2 位小数，坐标轴态去尾零', () => {
  assert.equal(cjk(9_999), '9,999', '万以下按个位数千分位')
  assert.equal(cjk(10_000), '1.0万')
  assert.equal(cjk(12_345), '1.23万')
  assert.equal(cjk(486_200), '48.6万')
  assert.equal(cjk(1_420_000), '142.0万')
  assert.equal(cjk(13_140_000), '1314万')
  assert.equal(cjk(13_146_000), '1314.6万')

  assert.equal(cjk(250_000, true), '25万')
  assert.equal(cjk(255_600, true), '25.6万')
  assert.equal(cjk(60_000_000, true), '6000万')
})

test('formatTokenCount · cjk 亿级 / 万亿级', () => {
  assert.equal(cjk(1_220_000_000), '12.20亿')
  assert.equal(cjk(1_400_000_000), '14.00亿')
  assert.equal(cjk(250_000_000), '2.50亿')
  assert.equal(cjk(12_850_000_000), '128.5亿')

  assert.equal(cjk(1_220_000_000, true), '12.2亿')
  assert.equal(cjk(1_400_000_000, true), '14亿')
  assert.equal(cjk(1_200_000_000, true), '12亿')
  assert.equal(cjk(250_000_000, true), '2.5亿')
  assert.equal(cjk(12_850_000_000, true), '128.5亿')

  assert.equal(cjk(1_500_000_000_000), '1.50万亿')
  assert.equal(cjk(1_500_000_000_000, true), '1.5万亿')
  assert.equal(cjk(2_000_000_000_000, true), '2万亿')
})

test('formatTokenCount · intl K/M/B/T：亿级不再输出 1400.0M 式跨级标签', () => {
  assert.equal(intl(999), '999')
  assert.equal(intl(1_500), '1.5K')
  assert.equal(intl(60_000), '60.0K')
  assert.equal(intl(60_000, true), '60K')

  assert.equal(intl(1_420_000), '1.42M')
  assert.equal(intl(13_140_000), '13.14M')
  assert.equal(intl(1_420_000, true), '1.4M')
  assert.equal(intl(1_500_000, true), '1.5M')
  assert.equal(intl(200_000_000, true), '200M')

  assert.equal(intl(1_220_000_000), '1.22B')
  assert.equal(intl(1_220_000_000, true), '1.2B')
  assert.equal(intl(1_400_000_000), '1.40B')
  assert.equal(intl(1_400_000_000, true), '1.4B')
  assert.doesNotMatch(intl(1_400_000_000), /1400/, '常规态不得再出现 1400.0M')
  assert.doesNotMatch(intl(1_400_000_000, true), /1400/, '坐标轴态不得再出现 1400M')

  assert.equal(intl(1_500_000_000_000), '1.50T')
  assert.equal(intl(1_500_000_000_000, true), '1.5T')
})

test('formatTokenCount · 零值 / 非法值统一为 "0"，缺省单位为 intl', () => {
  for (const bad of [null, undefined, 0, -1, NaN, Infinity, '', 'abc', {}]) {
    assert.equal(formatTokenCount(bad), '0', `intl ${String(bad)}`)
    assert.equal(formatTokenCount(bad, { system: 'cjk', axis: true }), '0', `cjk ${String(bad)}`)
  }
  assert.equal(formatTokenCount('486200', { system: 'cjk' }), '48.6万', 'IPC 回传的数字字符串同样可格式化')
  assert.equal(formatTokenCount(1234), '1.2K', '未指定体系时为 intl')
  assert.equal(formatTokenCount(1234, { system: 'unknown' }), '1.2K', '未知体系回落 intl')
})

test('resolveTokenUnitSystem · auto 跟随 locale，显式偏好优先', () => {
  assert.equal(resolveTokenUnitSystem('auto', 'zh'), 'cjk')
  assert.equal(resolveTokenUnitSystem('auto', 'zh-CN'), 'cjk')
  assert.equal(resolveTokenUnitSystem('auto', 'zh-TW'), 'cjk')
  assert.equal(resolveTokenUnitSystem(undefined, 'zh'), 'cjk', '未设置偏好 = auto')
  assert.equal(resolveTokenUnitSystem('auto', 'en'), 'intl')
  assert.equal(resolveTokenUnitSystem('auto', 'en-US'), 'intl')
  assert.equal(resolveTokenUnitSystem('auto', ''), 'intl')
  assert.equal(resolveTokenUnitSystem('auto'), 'intl')
  assert.equal(resolveTokenUnitSystem('cjk', 'en-US'), 'cjk')
  assert.equal(resolveTokenUnitSystem('intl', 'zh-CN'), 'intl')
  assert.equal(resolveTokenUnitSystem('CJK', 'en'), 'cjk', '大小写不敏感')
})

test('formatExactTokens · 精确个位数供悬停查看', () => {
  assert.equal(formatExactTokens(1_234_567), '1,234,567')
  assert.equal(formatExactTokens('1314567.4'), '1,314,567')
  assert.equal(formatExactTokens(-5), '0')
  assert.equal(formatExactTokens(null), '0')
  assert.equal(formatExactTokens('abc'), '0')
})

const trendRow = (date, totalInput, totalOutput, totalCache) => ({ date, dateFull: date, totalInput, totalOutput, totalCache })
const localDateStamp = (offsetDays = 0) => {
  const d = new Date(Date.now() + offsetDays * 86_400_000)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

test('computeHomePeriodSummary · 今天采用 summaryStats，不被趋势数据覆盖', () => {
  const result = computeHomePeriodSummary({
    trendDays: 1,
    summaryStats: { inputTokens: 1200, outputTokens: 300, cacheReadTokens: 8500 },
    trendData: [trendRow(localDateStamp(), 999_999, 999_999, 999_999)],
  })
  assert.deepEqual(result, {
    inputTokens: 1200,
    outputTokens: 300,
    cacheReadTokens: 8500,
    totalTokens: 10_000,
    todayTotal: 10_000,
    cacheSharePercent: 85,
  })
})

test('computeHomePeriodSummary · 今日全 0 时回退到「今天」的趋势末行', () => {
  const empty = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 }
  const expected = { inputTokens: 5, outputTokens: 1, cacheReadTokens: 2, totalTokens: 8, todayTotal: 0, cacheSharePercent: 25 }
  // dateFull（YYYY-MM-DD）：取末行，且仅当末行是今天
  assert.deepEqual(computeHomePeriodSummary({
    trendDays: 1,
    summaryStats: empty,
    trendData: [trendRow(localDateStamp(-1), 50, 50, 50), trendRow(localDateStamp(), 5, 1, 2)],
  }), expected)
  // 仅 date（MM-DD）
  assert.deepEqual(computeHomePeriodSummary({
    trendDays: 1,
    summaryStats: empty,
    trendData: [{ date: localDateStamp().slice(5), totalInput: 5, totalOutput: 1, totalCache: 2 }],
  }), expected)
  // 无日期字段：趋势接口恒以今天收尾，视为当天
  assert.deepEqual(computeHomePeriodSummary({
    trendDays: 1,
    summaryStats: empty,
    trendData: [{ totalInput: 5, totalOutput: 1, totalCache: 2 }],
  }), expected)
})

test('computeHomePeriodSummary · 不满足回退条件时保持为 0', () => {
  const empty = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 }
  const zeros = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, totalTokens: 0, todayTotal: 0, cacheSharePercent: 0 }
  // 末行不是今天
  assert.deepEqual(computeHomePeriodSummary({
    trendDays: 1,
    summaryStats: empty,
    trendData: [trendRow('2020-01-01', 5, 1, 2)],
  }), zeros)
  // 末行是今天但全 0
  assert.deepEqual(computeHomePeriodSummary({
    trendDays: 1,
    summaryStats: empty,
    trendData: [trendRow(localDateStamp(), 0, 0, 0)],
  }), zeros)
  // 无趋势数据
  assert.deepEqual(computeHomePeriodSummary({ trendDays: 1, summaryStats: empty, trendData: [] }), zeros)
  // 完全缺省入参
  assert.deepEqual(computeHomePeriodSummary(), zeros)
})

test('computeHomePeriodSummary · 7 天 / 30 天对趋势各天累加，todayTotal 恒取今日', () => {
  const summaryStats = { inputTokens: 800, outputTokens: 197, cacheReadTokens: 9226 }
  const week = {
    trendDays: 7,
    summaryStats,
    trendData: [trendRow('2026-12-19', 800, 197, 9226), trendRow('2026-12-20', 200, 3, 774)],
  }
  // 周期合计 11200、缓存 10000 → 89.3%；todayTotal = 10223（与周期汇总无关）
  assert.deepEqual(computeHomePeriodSummary(week), {
    inputTokens: 1000,
    outputTokens: 200,
    cacheReadTokens: 10_000,
    totalTokens: 11_200,
    todayTotal: 10_223,
    cacheSharePercent: 89.3,
  })
  // 单日 9226 / 10223 → 90.2%
  assert.equal(computeHomePeriodSummary({ ...week, trendData: [trendRow('2026-12-19', 800, 197, 9226)] }).cacheSharePercent, 90.2)

  const month = Array.from({ length: 30 }, (_, index) => trendRow(`2026-11-${String((index % 28) + 1).padStart(2, '0')}`, 10, 1, 0))
  const monthResult = computeHomePeriodSummary({ trendDays: 30, summaryStats, trendData: month })
  assert.deepEqual(monthResult, {
    inputTokens: 300,
    outputTokens: 30,
    cacheReadTokens: 0,
    totalTokens: 330,
    todayTotal: 10_223,
    cacheSharePercent: 0,
  })
})

test('computeHomePeriodSummary · 脏数据容错且返回字段稳定', () => {
  const result = computeHomePeriodSummary({
    trendDays: 7,
    summaryStats: { inputTokens: '1200', outputTokens: -5, cacheReadTokens: null },
    trendData: [
      { totalInput: '1000', totalOutput: 200, totalCache: '3000' },
      { totalInput: NaN, totalOutput: Infinity, totalCache: -1 },
      null,
      { totalInput: 0, totalOutput: 0, totalCache: 0 },
    ],
  })
  assert.deepEqual(result, {
    inputTokens: 1000,
    outputTokens: 200,
    cacheReadTokens: 3000,
    totalTokens: 4200,
    todayTotal: 1200,
    cacheSharePercent: 71.4,
  })
  assert.deepEqual(Object.keys(result).sort(), ['cacheReadTokens', 'cacheSharePercent', 'inputTokens', 'outputTokens', 'todayTotal', 'totalTokens'])
})

// ---------------------------------------------------------------------------
// 2. 语言包
// ---------------------------------------------------------------------------

function flattenKeys(node, prefix = '') {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return [prefix.slice(0, -1)]
  return Object.entries(node).flatMap(([key, value]) => flattenKeys(value, `${prefix}${key}.`))
}

const lookupKey = (dict, key) => key.split('.').reduce((node, part) => node?.[part], dict)
const placeholders = message => [...message.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort().join(',')

test('中英文语言包递归 key 100% 对称，插值占位符一致', () => {
  const zhKeys = flattenKeys(locales.zh)
  const enKeys = flattenKeys(locales.en)
  assert.deepEqual([...zhKeys].sort(), [...enKeys].sort(), '中英文 key 集合必须完全一致')
  for (const key of zhKeys) {
    const zh = lookupKey(locales.zh, key)
    const en = lookupKey(locales.en, key)
    assert.equal(typeof zh, 'string', `zh-CN.json ${key} 应为字符串`)
    assert.equal(typeof en, 'string', `en.json ${key} 应为字符串`)
    assert.ok(zh.trim().length > 0 && en.trim().length > 0, `${key} 不应有空文案`)
    assert.equal(placeholders(zh), placeholders(en), `${key} 中英文占位符必须一致`)
  }
})

test('本次新增词条就位：home.* + 兄弟会话预约定 codehub.* / workbench.*', () => {
  const homeEntries = [
    ['subtitle', '多智能体研发与创作工作台', 'Multi-Agent Engineering & Creative Workbench'],
    ['sessionsRunningBadge', '{n} 个会话运行中', '{n} sessions running'],
    ['quickNewProject', '打开 / 新建项目', 'Open / New Project'],
    ['browseWeb', '内置浏览器', 'Built-in Browser'],
    ['enterBrowser', '打开浏览器', 'Open Browser'],
    ['browserEmptyHint', '同窗分屏预览本地调试服务与开发文档', 'Preview local dev servers and docs side by side'],
    ['browserTabOpen', '打开中', 'Open'],
    ['days7Range', '近 7 日汇总', 'Last 7 Days'],
    ['days30Range', '近 30 日汇总', 'Last 30 Days'],
    ['totalTokens', '总消耗', 'Total'],
    ['cacheHitRate', '缓存占比 {rate}%', 'Cache {rate}%'],
    ['todayFootnote', '今日 {value}', 'Today {value}'],
    ['chartWithCache', '含缓存', 'With Cache'],
    ['chartInputOutputOnly', '仅输入/输出', 'In/Out Only'],
    ['unitWanYi', '万/亿', '万/亿'],
    ['unitKMB', 'K/M/B', 'K/M/B'],
  ]
  for (const [key, zh, en] of homeEntries) {
    assert.equal(locales.zh.home[key], zh, `zh-CN.json home.${key}`)
    assert.equal(locales.en.home[key], en, `en.json home.${key}`)
  }

  const codehubEntries = [
    ['recentProjectsTitle', '最近与常用项目', 'Recent & Pinned Projects'],
    ['searchRecentProjects', '搜索项目名称或路径...', 'Search project name or path...'],
    ['noMatchingProjects', '未找到匹配的历史项目', 'No matching recent projects'],
    ['newFolderSection', '打开新文件夹 / 新建项目', 'Open New Folder / New Project'],
    ['openWithAgent', '用 {name} 打开', 'Open with {name}'],
    ['alreadyOpenWithAgent', '已在 {name} 中打开（点击切换）', 'Already open in {name} (click to switch)'],
    ['pinProject', '置顶常用项目', 'Pin project'],
    ['unpinProject', '取消置顶', 'Unpin project'],
    ['removeRecentProject', '从最近列表移除', 'Remove from recent list'],
    ['closeIdleOtherTabs', '收起其他闲置项目', 'Close Other Idle Projects'],
    ['closeIdleAllTabs', '收起全部闲置项目', 'Close All Idle Projects'],
    ['openInOtherAgent', '用其他智能体打开此目录', 'Open Folder in Another Agent'],
    ['closeKeepHistoryHint', '收起页签（历史项目保留）', 'Close Tab (kept in recent projects)'],
  ]
  for (const [key, zh, en] of codehubEntries) {
    assert.equal(locales.zh.codehub[key], zh, `zh-CN.json codehub.${key}`)
    assert.equal(locales.en.codehub[key], en, `en.json codehub.${key}`)
  }

  assert.equal(locales.zh.workbench.overflowTabsTitle, '更多已打开项目 ({n})')
  assert.equal(locales.en.workbench.overflowTabsTitle, 'More Open Projects ({n})')
  assert.equal(locales.zh.workbench.searchOpenTabs, '筛选已打开项目...')
  assert.equal(locales.en.workbench.searchOpenTabs, 'Filter open projects...')
})

test('Home.vue / TokenChart.vue / useHomeData.js 引用的 i18n key 在中英文语言包中均存在', () => {
  for (const rel of [HOME, CHART, HOME_DATA]) {
    const used = new Set([...read(rel).matchAll(/\$?\bt\(\s*['"`]([\w.-]+)['"`]/g)].map(match => match[1]))
    assert.ok(used.size > 0, `${rel} 应引用 i18n`)
    for (const key of used) {
      for (const lang of ['zh', 'en']) {
        assert.equal(typeof lookupKey(locales[lang], key), 'string', `${rel} 引用的 ${lang} 词条 ${key} 缺失`)
      }
    }
  }
})

// ---------------------------------------------------------------------------
// 3. SFC 编译 + 静态契约
// ---------------------------------------------------------------------------

test('Home.vue 与 TokenChart.vue 的模板 / 脚本 / 样式均编译通过', () => {
  for (const rel of [HOME, CHART]) {
    // 开发模式（非内联模板）与生产模式（内联模板）两条编译路径都要干净
    for (const inlineTemplate of [false, true]) {
      const inline = compileSfc(rel, { id: `compile-inline-${path.basename(rel)}`, inlineTemplate })
      assert.deepEqual(inline.script.warnings || [], [], `${rel} 内联模板编译无警告`)
    }
    const { descriptor, script } = compileSfc(rel, { id: `compile-${path.basename(rel)}`, inlineTemplate: false })
    const template = compileTemplate({
      source: descriptor.template.content,
      filename: path.join(ROOT, rel),
      id: `compile-${path.basename(rel)}`,
      compilerOptions: { bindingMetadata: script.bindings },
    })
    assert.deepEqual(template.errors, [], `${rel} 模板编译无错`)
    assert.deepEqual(script.warnings || [], [], `${rel} 脚本编译无警告`)
    for (const style of descriptor.styles) {
      const compiled = compileStyle({
        source: style.content,
        filename: path.join(ROOT, rel),
        id: `data-v-${path.basename(rel)}`,
        scoped: Boolean(style.scoped),
        preprocessLang: style.lang || 'css',
        preprocessOptions: { loadPaths: [path.dirname(path.join(ROOT, rel))] },
      })
      assert.deepEqual(compiled.errors, [], `${rel} 样式编译无错`)
      assert.ok(compiled.code.length > 0)
    }
  }
})

/** 编译 Home.vue 的 scoped SCSS，返回可直接断言的 CSS 文本（去注释）。 */
function compiledHomeCss() {
  const { descriptor } = compileSfc(HOME, { id: 'data-v-home-bento', inlineTemplate: false })
  return descriptor.styles
    .map(style => compileStyle({
      source: style.content,
      filename: path.join(ROOT, HOME),
      id: 'data-v-home-bento',
      scoped: Boolean(style.scoped),
      preprocessLang: style.lang || 'css',
    }).code)
    .join('\n')
    .replace(/\/\*[\s\S]*?\*\//g, '')
}

test('Bento 网格：宽屏非对称四列，窄屏（≤1220px）自动折两列且不挤扁', () => {
  const css = compiledHomeCss()
  assert.match(css, /\.home-cards\[data-v-home-bento\]\s*\{[^}]*display:\s*grid;/)
  assert.match(css, /grid-template-columns:\s*minmax\(0, 1\.32fr\) minmax\(0, 1fr\) minmax\(0, 1fr\) minmax\(0, 0\.96fr\);/)
  assert.match(css, /gap:\s*14px;/)
  assert.match(css, /\.home-card\[data-v-home-bento\]\s*\{[^}]*min-width:\s*0;/, '网格单元允许收缩，长文本走省略号而不是撑破格子')

  const narrowStart = css.indexOf('@media (max-width: 1220px)')
  assert.ok(narrowStart >= 0, '必须包含 1220px 断点')
  const narrow = css.slice(narrowStart, css.indexOf('.card-head', narrowStart))
  assert.match(narrow, /\.home-cards\[data-v-home-bento\]\s*\{[^}]*grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\);[^}]*height:\s*auto;/)
  assert.match(narrow, /\.home-card\[data-v-home-bento\]\s*\{[^}]*min-height:\s*220px;/)
})

test('四大板块：DOM 顺序为 项目 / 文档 / 对话 / 内置浏览器，浏览器卡片 data-testid 就位', () => {
  const source = read(HOME)
  assert.equal(count(source, 'class="home-card '), 4, '恰好四个板块')
  const order = ['home-card-project', 'home-card-doc', 'home-card-chat', 'home-card-browser']
    .map(testid => source.indexOf(`data-testid="${testid}"`))
  assert.ok(order.every(index => index >= 0), '四板块 data-testid 齐全')
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'DOM 顺序：项目 → 文档 → 对话 → 浏览器')

  // 浏览器卡片：标题 / 底栏动作 / 头部空白底栏点击打开浏览器 / 单条直达地址 / 空态
  const card = source.slice(source.indexOf('data-testid="home-card-browser"'), source.indexOf('<div class="home-stats">'))
  assert.match(card, /@click="openBrowserHome"/)
  assert.match(card, /\$t\('home\.browseWeb'\)/)
  assert.match(card, /\$t\('home\.enterBrowser'\)/)
  assert.match(card, /@click\.stop="openBrowserUrl\(item\)"/)
  assert.match(card, /\$t\('home\.browserTabOpen'\)/)
  assert.match(card, /<span class="fmt-badge">LOCALHOST<\/span>\s*<span class="fmt-badge">DOCS<\/span>\s*<span class="fmt-badge">WEB<\/span>/)
  assert.match(card, /\$t\('home\.browserEmptyHint'\)/)
  assert.match(card, /:title="item\.url"/, '悬停可见完整地址')
  assert.match(card, /<circle cx="16" cy="16" r="11\.2"\/>/, '地球线性图标')

  const script = scriptPart(source)
  assert.match(script, /const openBrowserHome = \(\) => dispatchNavIntent\(\{ type: 'open-preview', target: 'beside' \}\)/)
  assert.match(script, /dispatchNavIntent\(\{ type: 'open-preview', url: item\.url, target: 'beside' \}\)/)
})

test('「浏览文档」空态徽章更新为真实支持的 MD / CODE / PNG · SVG / PDF', () => {
  const source = read(HOME)
  const docCard = source.slice(source.indexOf('data-testid="home-card-doc"'), source.indexOf('data-testid="home-card-chat"'))
  assert.match(
    docCard,
    /<span class="fmt-badge">MD<\/span>\s*<span class="fmt-badge">CODE<\/span>\s*<span class="fmt-badge">PNG · SVG<\/span>\s*<span class="fmt-badge">PDF<\/span>/,
  )
  assert.doesNotMatch(docCard, /fmt-badge">(DOCX|XLSX|PPTX)</, '不再展示未支持的 Office 徽章')
})

test('顶栏：欢迎语 + 副标题 + 运行会话胶囊 + 快捷新建项目联动事件', () => {
  const source = read(HOME)
  assert.match(source, /\$t\('home\.welcome'\)/)
  assert.match(source, /\$t\('home\.subtitle'\)/)
  assert.match(source, /\$t\('home\.quickNewProject'\)/)
  assert.match(source, /data-testid="home-quick-new-project"/)

  // 运行态胶囊：仅在运行会话数 > 0 时展示，点击回到项目工作区
  assert.match(source, /v-if="runningSessionCount > 0"/)
  const pillStart = source.indexOf('class="hero-running-pill"')
  assert.ok(pillStart >= 0)
  const pill = source.slice(pillStart, source.indexOf('</button>', pillStart))
  assert.match(pill, /\$t\('home\.sessionsRunningBadge'/)
  assert.match(pill, /@click="openAgentHub"/)
  assert.match(pill, /hero-running-dot/)

  const script = scriptPart(source)
  assert.match(script, /inject\('codehubRunningCount', null\)/)
  // 快捷新建项目：先回工作区，60ms 后联动打开项目启动面板
  assert.match(
    script,
    /function quickNewProject\(\) \{\s*openAgentHub\(\)\s*setTimeout\(\(\) => \{\s*window\.dispatchEvent\(new CustomEvent\('mindcraft-open-project-picker'\)\);?\s*\}, 60\)\s*\}/,
  )
})

test('统计面板：图层开关 / 单位切换器 data-testid 与持久化 key', () => {
  const source = read(HOME)
  assert.match(source, /data-testid="home-chart-cache-toggle"/)
  assert.match(source, /data-testid="home-token-unit-toggle"/)
  assert.match(source, /\$t\('home\.chartWithCache'\)/)
  assert.match(source, /\$t\('home\.chartInputOutputOnly'\)/)
  assert.match(source, /\$t\('home\.unitWanYi'\)/)
  assert.match(source, /\$t\('home\.unitKMB'\)/)
  assert.match(source, /:include-cache="includeCache"/)
  assert.match(source, /:unit-system="activeUnitSystem"/)

  const script = scriptPart(source)
  assert.match(script, /const includeCache = ref\(true\)/, '默认含缓存')
  assert.match(script, /'mindcraft_home_token_unit'/, '单位偏好持久化 key')
  assert.match(script, /const unitPreference = ref\(readUnitPreference\(\)\)/)
  assert.match(script, /const activeUnitSystem = computed\(\(\) => resolveTokenUnitSystem\(unitPreference\.value, locale\.value\)\)/)
  assert.match(script, /localStorage\.setItem\(TOKEN_UNIT_PREF_KEY, system\)/)
  assert.match(script, /computeHomePeriodSummary\(\{\s*trendDays: trendDays\.value,\s*summaryStats: summaryStats\.value,\s*trendData: trendData\.value,\s*\}\)/)
  assert.match(script, /t\('home\.todayRange'\)/)
  assert.match(script, /t\('home\.days7Range'\)/)
  assert.match(script, /t\('home\.days30Range'\)/)
  // 今日脚注仅当 trendDays > 1 且 todayTotal > 0
  assert.match(source, /v-if="showTodayFootnote"[^>]*>\s*\{\{ \$t\('home\.todayFootnote'/)
  assert.match(script, /const showTodayFootnote = computed\(\(\) => trendDays\.value > 1 && periodSummary\.value\.todayTotal > 0\)/)
  assert.match(script, /const showCacheShare = computed\(\(\) => periodSummary\.value\.cacheReadTokens > 0\)/)
  assert.match(source, /\$t\('home\.totalTokens'\)/)
  assert.match(source, /\$t\('home\.cacheHitRate', \{ rate: periodSummary\.cacheSharePercent \}\)/)
})

test('底部更新状态栏既有 data-testid 与更新逻辑原样保留', () => {
  const source = read(HOME)
  assert.equal(count(source, 'data-testid="home-footer"'), 1)
  assert.equal(count(source, 'data-testid="home-app-version"'), 1)
  assert.equal(count(source, 'data-testid="home-update-status"'), 4, 'not-available(dev) / up-to-date / available / error')
  assert.equal(count(source, 'data-testid="home-check-update-btn"'), 5, 'idle|not-available / checking / available / downloaded / error')
  for (const fragment of [
    /v-if="updateState === 'idle' \|\| updateState === 'not-available'"/,
    /v-else-if="updateState === 'checking'"/,
    /v-else-if="updateState === 'available'"/,
    /v-else-if="updateState === 'downloading'"/,
    /v-else-if="updateState === 'downloaded'"/,
    /v-else-if="updateState === 'error'"/,
    /v-if="updateState === 'not-available' && isDevMode"/,
    /v-else-if="updateState === 'not-available' && manualCheckFeedback === 'up-to-date'"/,
    /class="footer-spinner"/,
    /footer-progress-indeterminate/,
    /@click="checkForUpdate"/,
    /@click="handleDownloadUpdate"/,
    /@click="handleInstallUpdate"/,
    /startUpdater\(\)/,
    /stopUpdater\(\)/,
  ]) {
    assert.match(source, fragment)
  }
})

// 改造前 Home.vue 既有的三个无限循环 keyframes（更新检查 spinner / 下载进度脉冲 / 骨架屏微光）
const BASELINE_INFINITE_KEYFRAMES = ['footer-spin', 'footer-progress-pulse', 'skeleton-shimmer']

test('红线：零新增无限循环 @keyframes，运行态圆点为静态翠绿高亮', () => {
  const source = read(HOME)
  const keyframes = [...source.matchAll(/@keyframes\s+([\w-]+)/g)].map(match => match[1]).sort()
  assert.deepEqual(keyframes, [...BASELINE_INFINITE_KEYFRAMES].sort(), '@keyframes 集合不得超出改造前基线')

  const infiniteDeclarations = [...source.matchAll(/animation(?:-name)?:\s*([^;]+);/g)]
    .map(match => match[1].trim())
    .filter(declaration => /\binfinite\b/.test(declaration))
  assert.equal(infiniteDeclarations.length, BASELINE_INFINITE_KEYFRAMES.length, 'infinite 动画声明数量不得增加')
  for (const declaration of infiniteDeclarations) {
    assert.ok(BASELINE_INFINITE_KEYFRAMES.includes(declaration.split(/\s+/)[0]), `新增的无限循环动画：${declaration}`)
  }

  assert.match(source, /\.hero-running-dot\s*\{[^}]*background:\s*var\(--cc-success[^}]*\}/)
  assert.doesNotMatch(source, /\.hero-running-(?:dot|pill)\s*\{[^}]*animation/, '运行态胶囊 / 圆点不得带动画')
  assert.doesNotMatch(read(CHART), /@keyframes/, 'TokenChart 不引入 keyframes')
})

test('红线：浏览器预览历史 / 页签相关代码不输出任何 console 日志', () => {
  for (const rel of [HOME, HOME_DATA, CHART]) {
    assert.doesNotMatch(read(rel), /console\.(log|info|debug|warn|error)\s*\(/, `${rel} 不得包含 console 输出`)
  }
})

// ---------------------------------------------------------------------------
// 4. TokenChart.vue：option 被 ECharts 真实消费
// ---------------------------------------------------------------------------

const PALETTE = {
  colInput: '#4a9eff', colOutput: '#d4a84b', colCache: '#6db86d',
  textDim: '#888', legendText: '#999',
  gridLine: 'rgba(255,255,255,0.04)', axisLine: 'rgba(255,255,255,0.06)',
  tooltipBg: '#1a1a1a', tooltipBorder: '#2a2a2a', tooltipText: '#e0e0e0',
}
const LABELS = { cache: '缓存', output: '输出', input: '输入', total: '总消耗' }
const TREND = [
  { date: '12-19', totalInput: 1_200_000, totalOutput: 200_000, totalCache: 9_800_000 },
  { date: '12-20', totalInput: 5_000_000, totalOutput: 300_000, totalCache: 22_000_000 },
  { date: '12-21', totalInput: 1_220_000_000, totalOutput: 60_000_000, totalCache: 140_000_000 },
]

let chartModule = null
/** 取出 TokenChart.vue 普通 <script> 具名导出的 option 构建器（经 SFC 编译产物求值）。 */
function loadChartModule() {
  if (!chartModule) {
    const { script } = compileSfc(CHART, { id: 'token-chart-option', inlineTemplate: false })
    chartModule = evaluateEsm(script.content, {
      './tokenUnitFormat.mjs': tokenUnitFormat,
      vue: require('vue'),
      'vue-i18n': { useI18n: () => ({ t: key => key }) },
      echarts: { init: () => { throw new Error('仅取具名导出 buildTokenChartOption 时不应初始化图表') } },
      '@mindcraft/agent': { useClaudeThemeStore: () => ({ theme: 'dark' }) },
    }, '{ buildTokenChartOption, component: __default__ }')
  }
  return chartModule
}

const buildOption = (overrides = {}) => loadChartModule().buildTokenChartOption({
  data: TREND,
  unitSystem: 'intl',
  includeCache: true,
  palette: PALETTE,
  labels: LABELS,
  ...overrides,
})

test('TokenChart.vue：新增 unitSystem / includeCache props，数据 / 单位 / 图层 / 主题变化全量重绘', () => {
  const source = read(CHART)
  assert.match(source, /unitSystem:\s*\{\s*type:\s*String,\s*default:\s*'intl'\s*\}/)
  assert.match(source, /includeCache:\s*\{\s*type:\s*Boolean,\s*default:\s*true\s*\}/)
  assert.match(source, /grid:\s*\{\s*left:\s*58,/, 'grid.left 留足 "12.5亿" / "6000万" 标签宽度')
  assert.match(source, /watch\(\[\(\) => props\.data, \(\) => props\.unitSystem, \(\) => props\.includeCache, palette\], renderChart\)/)
  assert.match(source, /instance\.setOption\(currentOption\(\), true\)/, 'notMerge 全量重绘，关闭缓存后旧序列被彻底移除')

  const { component } = loadChartModule()
  assert.deepEqual(Object.keys(component.props).sort(), ['data', 'includeCache', 'unitSystem'])
  assert.equal(component.props.unitSystem.default, 'intl')
  assert.equal(component.props.includeCache.default, true)
})

test('TokenChart option · Y 轴与 Tooltip 统一走 formatTokenCount（万/亿 与 K/M/B）', () => {
  const cjkOption = buildOption({ unitSystem: 'cjk' })
  assert.equal(cjkOption.yAxis.axisLabel.formatter(60_000_000), '6000万')
  assert.equal(cjkOption.yAxis.axisLabel.formatter(1_400_000_000), '14亿')
  assert.equal(cjkOption.yAxis.axisLabel.formatter(0), '0')
  assert.equal(cjkOption.tooltip.valueFormatter(1_220_000_000), '12.20亿')
  assert.equal(cjkOption.tooltip.valueFormatter(250_000), '25.0万')

  const intlOption = buildOption({ unitSystem: 'intl' })
  assert.equal(intlOption.yAxis.axisLabel.formatter(200_000_000), '200M')
  assert.equal(intlOption.yAxis.axisLabel.formatter(1_400_000_000), '1.4B')
  assert.equal(intlOption.tooltip.valueFormatter(1_400_000_000), '1.40B')
  assert.equal(intlOption.tooltip.valueFormatter(0), '0')
  assert.equal(intlOption.tooltip.trigger, 'axis')
})

test('TokenChart option · 含缓存：缓存→输出→输入 堆叠 + 透明合计序列（不进图例）', () => {
  const option = buildOption()
  assert.deepEqual(option.series.map(series => [series.name, series.type]), [
    ['缓存', 'bar'], ['输出', 'bar'], ['输入', 'bar'], ['总消耗', 'line'],
  ])
  const [cache, output, input, total] = option.series
  assert.ok([cache, output, input].every(series => series.stack === 'total'), '三根柱同属一堆叠')
  assert.deepEqual(input.itemStyle.borderRadius, [3, 3, 0, 0], '输入柱位于堆叠顶部带圆角')
  assert.equal(output.itemStyle.borderRadius, undefined)
  assert.deepEqual(cache.data, [9_800_000, 22_000_000, 140_000_000])
  assert.deepEqual(input.data, [1_200_000, 5_000_000, 1_220_000_000])

  // 合计行：逐日 输入 + 输出 + 缓存，仅供 Tooltip 展示，图上不可见、不响应鼠标
  assert.deepEqual(total.data, [11_200_000, 27_300_000, 1_420_000_000])
  assert.equal(total.showSymbol, false)
  assert.equal(total.silent, true)
  assert.equal(total.lineStyle.opacity, 0)

  assert.deepEqual(option.legend.data, ['缓存', '输出', '输入'], '图例不含合计行')
  assert.equal(option.legend.selectedMode, false, '图层显隐统一由「含缓存」开关控制')
  assert.deepEqual(option.xAxis.data, ['12-19', '12-20', '12-21'])
})

test('TokenChart option · 仅输入/输出：移除缓存柱，合计不含缓存，输入柱带顶部圆角', () => {
  const option = buildOption({ includeCache: false })
  assert.deepEqual(option.series.map(series => [series.name, series.type]), [
    ['输出', 'bar'], ['输入', 'bar'], ['总消耗', 'line'],
  ])
  const [output, input, total] = option.series
  assert.equal(output.itemStyle.borderRadius, undefined, '输出柱在底部')
  assert.deepEqual(input.itemStyle.borderRadius, [3, 3, 0, 0], '输入柱在顶部带圆角')
  assert.deepEqual(total.data, [1_400_000, 5_300_000, 1_280_000_000])
  assert.deepEqual(option.legend.data, ['输出', '输入'])
})

test('TokenChart option · 脏数据容错', () => {
  const option = buildOption({
    data: [{ date: '12-19', totalInput: '1200', totalOutput: null, totalCache: -5 }, null, { date: '12-20' }],
  })
  assert.deepEqual(option.xAxis.data, ['12-19', undefined, '12-20'])
  assert.deepEqual(option.series[0].data, [0, 0, 0], '缓存列非法值归零')
  assert.deepEqual(option.series[3].data, [1200, 0, 0])
  assert.doesNotThrow(() => buildOption({ data: undefined }))
})

function mountSsrChart(option) {
  const chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width: 640, height: 220 })
  chart.setOption(option)
  return chart
}

test('TokenChart option · ECharts 真实消费：图例不含合计、合计进入轴 Tooltip、关闭缓存后 Y 轴缩放', () => {
  // 缓存占绝对多数的典型数据：含缓存时 Y 轴被缓存撑大，关闭后缩到真实的输入 + 输出量级
  const cacheHeavy = [
    { date: '12-19', totalInput: 1_200_000, totalOutput: 200_000, totalCache: 98_000_000 },
    { date: '12-20', totalInput: 5_000_000, totalOutput: 300_000, totalCache: 220_000_000 },
    { date: '12-21', totalInput: 30_000_000, totalOutput: 2_000_000, totalCache: 130_000_000 },
  ]
  let yMaxWithCache
  const withCache = mountSsrChart(buildOption({ data: cacheHeavy }))
  try {
    const model = withCache.getModel()
    assert.deepEqual(model.getComponent('legend').getData().map(item => item.get('name')), ['缓存', '输出', '输入'])
    assert.deepEqual(model.getSeries().map(series => series.get('name')), ['缓存', '输出', '输入', '总消耗'], '合计序列未被图例过滤')
    // 轴 Tooltip 的序列集合来自 ECharts collectSeriesInfo（不看 silent）→ 合计行出现在 Tooltip 底部
    const axisPointer = model.getComponent('axisPointer')
    assert.ok(axisPointer?.coordSysAxesInfo?.axesInfo, 'ECharts 内部结构变化：请复核合计行是否仍进入轴 Tooltip')
    const tooltipSeries = Object.values(axisPointer.coordSysAxesInfo.axesInfo)
      .flatMap(info => info.seriesModels.map(series => series.get('name')))
    assert.deepEqual([...new Set(tooltipSeries)], ['缓存', '输出', '输入', '总消耗'])
    yMaxWithCache = model.getComponent('yAxis').axis.scale.getExtent()[1]
    assert.equal(typeof yMaxWithCache, 'number')
  } finally {
    withCache.dispose()
  }

  const withoutCache = mountSsrChart(buildOption({ data: cacheHeavy, includeCache: false }))
  try {
    const model = withoutCache.getModel()
    assert.deepEqual(model.getSeries().map(series => series.get('name')), ['输出', '输入', '总消耗'])
    const yMaxWithoutCache = model.getComponent('yAxis').axis.scale.getExtent()[1]
    assert.ok(yMaxWithoutCache < yMaxWithCache / 4, `仅输入/输出的 Y 轴上限应缩到真实量级：${yMaxWithoutCache} vs ${yMaxWithCache}`)
    assert.ok(yMaxWithoutCache >= 32_000_000, `Y 轴上限仍需容纳最大的输入 + 输出堆叠：${yMaxWithoutCache}`)
  } finally {
    withoutCache.dispose()
  }
})

// ---------------------------------------------------------------------------
// 5. useHomeData.js：内置浏览器卡片数据源
// ---------------------------------------------------------------------------
// useHomeData.js 依赖 '@/i18n'（别名 + 浏览器端 i18n 单例）与 vue 生命周期钩子。Node 下经
// loader 钩子注入桩：'@/i18n' → 文案桩；'vue'（仅该文件）→ 真实响应式 + 可捕获的生命周期钩子。
const dataUrl = code => `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`
const ROOT_URL = pathToFileURL(`${ROOT}${path.sep}`).href
const I18N_STUB_URL = dataUrl("export const i18n = { global: { t: (key, params = {}) => key.split('.').pop() + (params.n != null ? ':' + params.n : '') } };")
const VUE_LIFECYCLE_STUB_URL = dataUrl([
  `import * as vue from ${JSON.stringify(pathToFileURL(path.join(ROOT, 'node_modules', 'vue', 'index.mjs')).href)};`,
  'export const lifecycle = { mounted: [], unmounted: [], activated: [] };',
  'export const { ref, watch, computed, nextTick, effectScope } = vue;',
  'export const onMounted = fn => { lifecycle.mounted.push(fn); };',
  'export const onUnmounted = fn => { lifecycle.unmounted.push(fn); };',
  'export const onActivated = fn => { lifecycle.activated.push(fn); };',
].join('\n'))
const LOADER_HOOKS_URL = dataUrl([
  `const I18N_STUB = ${JSON.stringify(I18N_STUB_URL)};`,
  `const VUE_STUB = ${JSON.stringify(VUE_LIFECYCLE_STUB_URL)};`,
  `const ROOT = ${JSON.stringify(ROOT_URL)};`,
  'export async function resolve(specifier, context, nextResolve) {',
  "  const parent = context.parentURL || '';",
  "  if (specifier === '@/i18n') return { url: I18N_STUB, shortCircuit: true };",
  "  if (specifier === 'vue' && parent.endsWith('/src/components/Home/useHomeData.js')) {",
  '    return { url: VUE_STUB, shortCircuit: true };',
  '  }',
  "  if (specifier.startsWith('@/')) return nextResolve(new URL('src/' + specifier.slice(2), ROOT).href, context);",
  '  return nextResolve(specifier, context);',
  '}',
].join('\n'))

await register(LOADER_HOOKS_URL, import.meta.url)
const homeData = await import(pathToFileURL(path.join(ROOT, HOME_DATA)).href)
// 与 useHomeData.js 同一份桩模块实例（同一 data URL）：真实响应式 + 可捕获的生命周期钩子
const { lifecycle, effectScope } = await import(VUE_LIFECYCLE_STUB_URL)
const { migratePreviewHistoryPayload, migratePreviewTabsPayload } =
  await import(pathToFileURL(path.join(ROOT, 'src/workbench/preview/browserPreviewPersistence.mjs')).href)

test('browserHostLabel · localhost / 127.0.0.1 → LOCAL，其余取精简 hostname', () => {
  const { browserHostLabel } = homeData
  for (const url of ['http://localhost:5173/', 'http://127.0.0.1:8080/docs', 'http://[::1]:3000/', 'http://myapp.localhost:5173/']) {
    assert.equal(browserHostLabel(url), 'LOCAL', url)
  }
  assert.equal(browserHostLabel('https://github.com/anthropics/claude-code'), 'github.com')
  assert.equal(browserHostLabel('https://www.github.com/'), 'github.com')
  assert.equal(browserHostLabel('https://developer.mozilla.org/zh-CN/docs'), 'mozilla.org')
  assert.equal(browserHostLabel('https://docs.example.co.uk/guide'), 'example.co.uk', '二级公共后缀保留三段')
  assert.equal(browserHostLabel('http://192.168.1.5:8080/'), '192.168.1.5')
  assert.equal(browserHostLabel('not a url'), 'WEB')
  assert.equal(browserHostLabel(''), 'WEB')
  assert.equal(browserHostLabel(undefined), 'WEB')
})

test('browserDisplayUrl · 去掉协议头的精简 URL，超长截断', () => {
  const { browserDisplayUrl } = homeData
  assert.equal(browserDisplayUrl('https://github.com/a/b?c=d'), 'github.com/a/b?c=d')
  assert.equal(browserDisplayUrl('http://localhost:5173/'), 'localhost:5173')
  assert.equal(browserDisplayUrl(''), '')
  const long = `https://example.com/${'segment/'.repeat(30)}`
  const display = browserDisplayUrl(long)
  assert.equal(display.length, 73, '72 字符 + 省略号')
  assert.ok(display.endsWith('…'))
})

test('mergeRecentBrowserItems · 打开中的页签优先，历史按 URL 去重后并入，最多 4 条', () => {
  const now = Date.now()
  const items = homeData.mergeRecentBrowserItems({
    tabsPayload: {
      tabs: [
        { url: 'https://a.test/one', title: 'A One' },
        { url: 'http://localhost:5173/', title: '' },
        { url: '', title: 'invalid' },
        null,
      ],
      activeIndex: 1,
    },
    historyPayload: {
      entries: [
        { url: 'https://a.test/one', title: 'duplicate of open tab', visitedAt: now },
        { url: 'https://b.test/two', title: '', visitedAt: now - 5 * 60_000 },
        { url: 'https://b.test/two', title: 'duplicate in history', visitedAt: now - 60_000 },
        { url: 'https://c.test/three', title: 'C', visitedAt: 0 },
        { url: 'https://d.test/four', title: 'D', visitedAt: now },
        { url: 'https://e.test/five', title: 'E', visitedAt: now },
      ],
    },
  })
  assert.deepEqual(items.map(item => [item.hostLabel, item.displayTitle, item.isOpenTab, item.statusText]), [
    ['a.test', 'A One', true, ''],
    ['LOCAL', 'localhost:5173', true, ''],
    ['b.test', 'b.test/two', false, `minAgo:${Math.floor((Date.now() - (now - 5 * 60_000)) / 60_000)}`],
    ['c.test', 'C', false, ''],
  ])
  assert.ok(items.every(item => item.url && typeof item.isLocal === 'boolean' && item.visitedAt >= 0))
  assert.equal(items[1].isLocal, true)
})

test('mergeRecentBrowserItems · 关闭「记录浏览历史」时只展示打开中的页签', () => {
  const payload = {
    tabsPayload: { tabs: [{ url: 'https://a.test/one', title: 'A' }] },
    historyPayload: { entries: [{ url: 'https://b.test/two', title: 'B', visitedAt: Date.now() }] },
  }
  assert.deepEqual(homeData.mergeRecentBrowserItems({ ...payload, historyEnabled: false }).map(item => item.url), ['https://a.test/one'])
  assert.deepEqual(homeData.mergeRecentBrowserItems({ ...payload, historyEnabled: true }).map(item => item.url), ['https://a.test/one', 'https://b.test/two'])
  // 开关缺省（未设置过）视为开启
  assert.deepEqual(homeData.mergeRecentBrowserItems({ ...payload, historyEnabled: undefined }).map(item => item.url), ['https://a.test/one', 'https://b.test/two'])
})

test('mergeRecentBrowserItems · 与契约层 migrate* 串接：legacy v0 可读、未来版本拒绝、非法 URL 被策略过滤', () => {
  const items = homeData.mergeRecentBrowserItems({
    tabsPayload: migratePreviewTabsPayload({ tabs: [{ url: 'http://localhost:5173/', title: 'dev' }] }),
    historyPayload: migratePreviewHistoryPayload({ entries: [{ url: 'https://github.com/', title: 'GitHub', visitedAt: 1 }] }),
  })
  assert.deepEqual(items.map(item => item.url), ['http://localhost:5173/', 'https://github.com/'])

  // 未来版本 payload：migrate 返回 null → 视为空，不猜测结构
  const future = homeData.mergeRecentBrowserItems({
    tabsPayload: migratePreviewTabsPayload({ version: 99, tabs: [{ url: 'https://a.test/', title: 'A' }] }),
    historyPayload: migratePreviewHistoryPayload({ version: 99, entries: [{ url: 'https://b.test/', title: 'B' }] }),
  })
  assert.deepEqual(future, [])

  // 非 http(s) / 内嵌凭证 URL 经策略过滤，不会进入首页列表与 open-preview intent
  const filtered = homeData.mergeRecentBrowserItems({
    tabsPayload: migratePreviewTabsPayload({ tabs: [
      { url: 'javascript:alert(1)', title: 'xss' },
      { url: 'file:///C:/secret.txt', title: 'file' },
      { url: 'https://user:pass@example.com/', title: 'cred' },
      { url: 'https://ok.test/', title: 'ok' },
    ] }),
    historyPayload: migratePreviewHistoryPayload({ entries: [{ url: 'data:text/html,1', title: 'data' }] }),
  })
  assert.deepEqual(filtered.map(item => item.url), ['https://ok.test/'])

  assert.deepEqual(homeData.mergeRecentBrowserItems({}), [])
  assert.deepEqual(homeData.mergeRecentBrowserItems({ tabsPayload: null, historyPayload: null }), [])
})

/**
 * 真实挂载 useHomeData（捕获生命周期钩子 + 伪造 window / document / electronAPI），返回可交互句柄。
 * 全局 window / document 在 unmount() 前一直有效（卸载钩子需要它们移除监听）。
 */
async function mountHomeData({ settings = {}, api = {}, withApi = true } = {}) {
  const win = createFakeEventTarget()
  const doc = createFakeEventTarget()
  const calls = []
  if (withApi) {
    win.electronAPI = {
      getSetting: async key => {
        calls.push(`getSetting:${key}`)
        return Object.prototype.hasOwnProperty.call(settings, key) ? settings[key] : null
      },
      setSetting: async () => {},
      loadRecentProject: async () => ({ hasRecent: false }),
      loadTodayStats: async () => ({ combined: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 } }),
      loadTokenTrend: async days => { calls.push(`loadTokenTrend:${days}`); return [] },
      ...api,
    }
  }
  const globals = { window: win, document: doc, requestAnimationFrame: cb => setTimeout(cb, 0) }
  const originals = {}
  for (const [key, value] of Object.entries(globals)) {
    originals[key] = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
  }
  const restore = () => {
    for (const [key, descriptor] of Object.entries(originals)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  }
  const scope = effectScope()
  let state
  try {
    state = scope.run(() => homeData.useHomeData())
    const hooks = Object.fromEntries(['mounted', 'unmounted', 'activated'].map(kind => [kind, lifecycle[kind].splice(0)]))
    assert.equal(hooks.mounted.length, 1, 'useHomeData 恰好注册一个 onMounted')
    for (const fn of hooks.mounted) fn()
    await sleep(15)
    return {
      state, win, doc, calls, settings,
      hooks,
      flush: () => sleep(15),
      unmount() {
        for (const fn of hooks.unmounted) fn()
        scope.stop()
        restore()
      },
    }
  } catch (error) {
    scope.stop()
    restore()
    throw error
  }
}

test('useHomeData · 挂载时读取页签会话与浏览历史（三个 settings 键），页签在前历史在后', async () => {
  const visitedAt = Date.now() - 3_600_000
  const handle = await mountHomeData({
    settings: {
      openPreviewTabs: { version: 1, tabs: [{ url: 'http://localhost:5173/', title: '' }], activeIndex: 0 },
      previewHistoryEnabled: true,
      previewHistory: { version: 1, entries: [{ url: 'https://github.com/', title: 'GitHub', visitedAt }, { url: 'http://localhost:5173/', title: 'dup', visitedAt }] },
    },
  })
  try {
    for (const key of ['getSetting:openPreviewTabs', 'getSetting:previewHistoryEnabled', 'getSetting:previewHistory']) {
      assert.ok(handle.calls.includes(key), `应读取 ${key}`)
    }
    assert.deepEqual(handle.state.recentBrowserItems.value.map(item => [item.displayTitle, item.isOpenTab]), [
      ['localhost:5173', true],
      ['GitHub', false],
    ])
    assert.equal(handle.state.browserLoading.value, false)
    assert.equal(handle.win.listenerCount('mindcraft-preview-history-changed'), 1, '监听浏览历史变更事件')
    assert.equal(handle.win.listenerCount('focus'), 1)
    assert.equal(handle.doc.listenerCount('visibilitychange'), 1)
  } finally {
    handle.unmount()
  }
})

test('useHomeData · 监听 mindcraft-preview-history-changed 及时刷新；关闭历史开关后只剩页签', async () => {
  const handle = await mountHomeData({
    settings: {
      openPreviewTabs: { tabs: [{ url: 'http://localhost:5173/', title: '' }] },
      previewHistoryEnabled: true,
      previewHistory: { entries: [{ url: 'https://old.test/', title: 'Old', visitedAt: Date.now() }] },
    },
  })
  try {
    assert.deepEqual(handle.state.recentBrowserItems.value.map(item => item.url), ['http://localhost:5173/', 'https://old.test/'])

    // 新开一个页签、历史更新 → 设置页派发事件 → 列表即时刷新
    handle.settings.openPreviewTabs = { version: 1, tabs: [{ url: 'http://localhost:5173/', title: '' }, { url: 'https://docs.test/api', title: 'Docs' }], activeIndex: 1 }
    handle.settings.previewHistory = { version: 1, entries: [{ url: 'https://docs.test/api', title: 'Docs', visitedAt: Date.now() }] }
    const readsBefore = handle.calls.length
    handle.win.dispatchEvent({ type: 'mindcraft-preview-history-changed' })
    await handle.flush()
    assert.ok(handle.calls.slice(readsBefore).includes('getSetting:openPreviewTabs'), '事件触发后重新读取页签')
    assert.deepEqual(handle.state.recentBrowserItems.value.map(item => [item.displayTitle, item.isOpenTab]), [
      ['localhost:5173', true],
      ['Docs', true],
    ])

    // 关闭「记录浏览历史」：只保留打开中的页签
    handle.settings.previewHistoryEnabled = false
    handle.settings.previewHistory = { version: 1, entries: [{ url: 'https://secret.test/', title: 'Secret', visitedAt: Date.now() }] }
    handle.win.dispatchEvent({ type: 'mindcraft-preview-history-changed' })
    await handle.flush()
    assert.deepEqual(handle.state.recentBrowserItems.value.map(item => item.url), ['http://localhost:5173/', 'https://docs.test/api'])
  } finally {
    handle.unmount()
  }
})

test('useHomeData · 无数据 / 无 electronAPI / 读取失败：静默降级，不抛错、不落日志', async () => {
  // settings 全空 → 空列表（展示空态）
  const empty = await mountHomeData()
  try {
    assert.deepEqual(empty.state.recentBrowserItems.value, [])
    assert.equal(empty.state.browserLoading.value, false)
  } finally {
    empty.unmount()
  }

  // electronAPI 缺失：不抛错，列表为空
  const noApi = await mountHomeData({ withApi: false })
  try {
    assert.deepEqual(noApi.state.recentBrowserItems.value, [])
    assert.equal(noApi.state.browserLoading.value, false)
  } finally {
    noApi.unmount()
  }

  // getSetting 全部 reject：保持空列表，且任何路径都不输出 URL / 标题
  const captured = captureConsole()
  try {
    const failing = await mountHomeData({
      api: {
        getSetting: async key => {
          if (key === 'recentDocs') return null
          throw new Error(`boom for ${key}`)
        },
      },
    })
    try {
      assert.deepEqual(failing.state.recentBrowserItems.value, [])
      assert.equal(failing.state.browserLoading.value, false)
    } finally {
      failing.unmount()
    }
  } finally {
    captured.restore()
  }
  assert.equal(captured.entries.length, 0, '读取失败不得产生任何 console 输出')
})

test('useHomeData · 隐私红线：页签 / 历史的 URL 与标题绝不进日志；卸载后移除监听', async () => {
  const secretUrl = 'https://private-intranet.corp/secret-path?token=abc'
  const secretTitle = '机密设计文档标题'
  const captured = captureConsole()
  let handle
  try {
    handle = await mountHomeData({
      settings: {
        openPreviewTabs: { tabs: [{ url: secretUrl, title: secretTitle }] },
        previewHistoryEnabled: true,
        previewHistory: { entries: [{ url: 'https://github.com/', title: 'GitHub', visitedAt: Date.now() }] },
      },
    })
    handle.win.dispatchEvent({ type: 'mindcraft-preview-history-changed' })
    await handle.flush()
    handle.win.dispatchEvent({ type: 'focus' })
    handle.doc.dispatchEvent({ type: 'visibilitychange' })
    for (const fn of handle.hooks.activated) fn()
    await handle.flush()
    assert.deepEqual(handle.state.recentBrowserItems.value.map(item => item.url), [secretUrl, 'https://github.com/'])
  } finally {
    handle?.unmount()
    captured.restore()
  }
  const logged = captured.entries.map(entry => entry.text).join('\n')
  assert.ok(!logged.includes('private-intranet'), `日志不得包含 URL：${logged}`)
  assert.ok(!logged.includes(secretTitle), `日志不得包含页面标题：${logged}`)
  assert.equal(handle.win.listenerCount('mindcraft-preview-history-changed'), 0)
  assert.equal(handle.win.listenerCount('focus'), 0)
  assert.equal(handle.doc.listenerCount('visibilitychange'), 0)
})

test('useHomeData · 卸载后在途的读取不再回写；trendDays 变化触发趋势重载', async () => {
  let release
  const pending = new Promise(resolve => { release = resolve })
  const handle = await mountHomeData({
    api: { getSetting: async key => (key === 'openPreviewTabs' ? pending : null) },
  })
  assert.equal(handle.state.browserLoading.value, true, '首读未返回前保持骨架')
  handle.unmount()
  release({ tabs: [{ url: 'https://stale.test/', title: 'Stale' }] })
  await sleep(15)
  assert.deepEqual(handle.state.recentBrowserItems.value, [], '卸载后迟到的结果不得回写')
  assert.equal(handle.state.browserLoading.value, true, '卸载后不再触碰状态')

  const live = await mountHomeData()
  try {
    live.calls.length = 0
    live.state.setTrendDays(30)
    await live.flush()
    assert.deepEqual(live.calls, ['loadTokenTrend:30'])
  } finally {
    live.unmount()
  }
})

// ---------------------------------------------------------------------------
// 6. Home.vue：SSR 渲染与交互
// ---------------------------------------------------------------------------

const TokenChartStub = {
  props: {
    data: { type: Array, default: () => [] },
    unitSystem: { type: String, default: 'intl' },
    includeCache: { type: Boolean, default: true },
  },
  render() {
    return h('div', {
      class: 'token-chart-stub',
      'data-unit-system': this.unitSystem,
      'data-include-cache': String(this.includeCache),
      'data-points': String(this.data.length),
    })
  },
}

let compiledHome = null
function getCompiledHome() {
  if (!compiledHome) {
    const { source, descriptor, script } = compileSfc(HOME, { id: 'home-bento', inlineTemplate: false })
    const template = compileTemplate({
      source: descriptor.template.content,
      filename: path.join(ROOT, HOME),
      id: 'home-bento',
      compilerOptions: { bindingMetadata: script.bindings },
    })
    assert.deepEqual(template.errors, [], 'Home.vue 模板编译无错')
    compiledHome = { source, scriptCode: script.content, templateCode: template.code }
  }
  return compiledHome
}

function createHomeState(overrides = {}) {
  const state = {
    recentProject: vueRef({ hasRecent: false }),
    recentDocs: vueRef([]),
    recentBrowserItems: vueRef([]),
    browserLoading: vueRef(false),
    summaryStats: vueRef({ inputTokens: 1_000_000, outputTokens: 100_000, cacheReadTokens: 7_000_000 }),
    // 周期合计：输入 1.2M / 输出 150K / 缓存 8.3M → 9.65M；今日 8.1M；缓存占比 86%
    trendData: vueRef([
      { date: '12-19', dateFull: '2026-12-19', totalInput: 200_000, totalOutput: 50_000, totalCache: 1_300_000 },
      { date: '12-20', dateFull: '2026-12-20', totalInput: 1_000_000, totalOutput: 100_000, totalCache: 7_000_000 },
    ]),
    trendDays: vueRef(7),
    projectLoading: vueRef(false),
    docsLoading: vueRef(false),
    statsLoading: vueRef(false),
    trendLoading: vueRef(false),
  }
  state.setTrendDays = days => { state.trendDays.value = days }
  return Object.assign(state, overrides)
}

/**
 * 装配 Home.vue：应用级依赖（i18n / 更新状态机 / 导航 / 数据 composable）以桩注入，
 * 纯函数与响应式用真实实现。afterSetup 在 setup 之后、渲染之前执行，可改写组件内局部状态。
 */
function assembleHome({ state, lang = 'zh', storedUnit = null, afterSetup, updateState = {} }) {
  const { scriptCode, templateCode } = getCompiledHome()
  const dispatched = []
  const storage = createMemoryStorage(storedUnit ? [[UNIT_PREF_KEY, storedUnit]] : [])
  const locale = vueRef(lang)
  const modules = {
    'vue-i18n': { useI18n: () => ({ t: translateWith(locales, lang), locale }) },
    '@mindcraft/agent': {
      useClaudeThemeStore: () => ({ theme: 'dark' }),
      useAppUpdater: () => ({
        appVersion: vueRef('1.5.7'),
        updateState: vueRef('not-available'),
        newVersion: vueRef(''),
        downloadProgress: vueRef(0),
        releaseNotes: vueRef(''),
        isDevMode: vueRef(false),
        errorMessage: vueRef(''),
        checkedAt: vueRef(0),
        manualCheckFeedback: vueRef(''),
        start() {}, stop() {}, checkForUpdate() {}, downloadUpdate() {}, installUpdate() {},
        ...updateState,
      }),
      formatUpdateCheckTime: () => '',
    },
    '@/components/Home/useHomeData.js': { useHomeData: () => state, formatTime: () => '刚刚' },
    '@/components/Home/tokenUnitFormat.mjs': tokenUnitFormat,
    '@/workbench/navigationIntent.mjs': {
      createIntentDispatcher: () => intent => { dispatched.push(intent) },
    },
    '@/workbench/navigationCoordinatorInstance.mjs': { getNavigationCoordinator: () => ({}) },
    '@/workbench/workbenchFeatureFlag.mjs': { isWorkbenchUiEnabled: () => true },
    '@/components/Home/TokenChart.vue': TokenChartStub,
  }
  const render = evaluateEsm(templateCode, { vue: require('vue') }, 'render')
  const Base = evaluateEsm(scriptCode, modules, '__default__')
  let bindings = null
  const Home = {
    ...Base,
    render,
    setup(props, ctx) {
      bindings = Base.setup(props, ctx)
      afterSetup?.(bindings)
      return bindings
    },
  }
  return { Home, dispatched, storage, locale, get bindings() { return bindings } }
}

async function renderHome(options = {}, { runningCount } = {}) {
  const harness = assembleHome(options)
  const html = await withGlobals({ localStorage: harness.storage }, async () => {
    const app = createSSRApp(harness.Home)
    app.config.globalProperties.$t = translateWith(locales, options.lang || 'zh')
    if (runningCount != null) app.provide('codehubRunningCount', vueRef(runningCount))
    return (await renderToString(app)).replace(/<!--.*?-->/gs, '')
  })
  const text = decodeHtml(textOf(html))
  return { html, text, ...harness }
}

const escapeRegExp = text => text.replace(/[|\\{}()[\]^$+*?.]/g, '\\$&')

/** 断言分段开关（data-testid 定位）中：activeLabel 处于选中态、inactiveLabel 处于未选中态。 */
function assertToggle(html, testid, activeLabel, inactiveLabel) {
  const start = html.indexOf(`data-testid="${testid}"`)
  assert.ok(start >= 0, `缺少 data-testid="${testid}"`)
  const block = html.slice(start, html.indexOf('</div>', start))
  assert.match(
    block,
    new RegExp(`<button[^>]*class="active"[^>]*aria-pressed="true"[^>]*>${escapeRegExp(activeLabel)}</button>`),
    `${testid} 中「${activeLabel}」应为选中态：${block}`,
  )
  assert.match(
    block,
    new RegExp(`<button(?![^>]*class="[^"]*\\bactive\\b)[^>]*aria-pressed="false"[^>]*>${escapeRegExp(inactiveLabel)}</button>`),
    `${testid} 中「${inactiveLabel}」应为未选中态：${block}`,
  )
}

test('Home 渲染 · 四大板块 Bento + 顶栏（副标题 / 运行胶囊 / 快捷新建项目）+ 文档徽章', async () => {
  const state = createHomeState({
    recentBrowserItems: vueRef([
      { url: 'http://localhost:5173/', title: '', displayTitle: 'localhost:5173', hostLabel: 'LOCAL', isLocal: true, isOpenTab: true, visitedAt: 0, statusText: '' },
      { url: 'https://github.com/x', title: 'GitHub', displayTitle: 'GitHub', hostLabel: 'github.com', isLocal: false, isOpenTab: false, visitedAt: 0, statusText: '3分钟前' },
    ]),
  })
  const { html, text } = await renderHome({ state }, { runningCount: 2 })
  assert.match(text, /^欢迎使用 MindCraft\s+多智能体研发与创作工作台/, '欢迎语 + 轻量副标题')
  assert.match(text, /2 个会话运行中/, '运行会话数 > 0 时展示状态胶囊')
  assert.match(text, /\+ 打开 \/ 新建项目/, '快捷按钮')
  assert.match(html, /class="hero-running-pill"\s+data-testid="home-running-sessions"/)
  assert.match(html, /<span class="hero-running-dot" aria-hidden="true"><\/span>/, '静态圆点（无动画）')

  const order = ['home-card-project', 'home-card-doc', 'home-card-chat', 'home-card-browser'].map(testid => html.indexOf(`data-testid="${testid}"`))
  assert.ok(order.every(index => index >= 0))
  assert.deepEqual([...order].sort((a, b) => a - b), order, '渲染顺序：项目 → 文档 → 对话 → 浏览器')
  assert.equal(count(html, 'class="home-card '), 4)

  // 文档空态徽章
  assert.match(html, /<span class="fmt-badge">MD<\/span><span class="fmt-badge">CODE<\/span><span class="fmt-badge">PNG · SVG<\/span><span class="fmt-badge">PDF<\/span>/)
  assert.doesNotMatch(html, /DOCX|XLSX/)

  // 浏览器卡片：域名徽章 + 标题 + 打开中 / 时间
  assert.match(text, /内置浏览器[\s\S]*LOCAL\s+localhost:5173\s+打开中[\s\S]*github\.com\s+GitHub\s+3分钟前[\s\S]*打开浏览器/)
  assert.match(html, /<span class="browser-host-badge is-local"[^>]*>LOCAL<\/span>/)
  assert.match(html, /<span class="browser-entry-status is-open">打开中<\/span>/)
  assert.match(html, /title="https:\/\/github\.com\/x"/, '悬停可见完整地址')

  // 未运行时不出胶囊
  const idle = await renderHome({ state }, { runningCount: 0 })
  assert.doesNotMatch(idle.html, /home-running-sessions/)
  const none = await renderHome({ state })
  assert.doesNotMatch(none.html, /home-running-sessions/)
})

test('Home 渲染 · 内置浏览器空态 / 加载态与英文文案', async () => {
  const empty = await renderHome({ state: createHomeState() })
  assert.match(empty.html, /<span class="fmt-badge">LOCALHOST<\/span><span class="fmt-badge">DOCS<\/span><span class="fmt-badge">WEB<\/span>/)
  assert.match(empty.text, /同窗分屏预览本地调试服务与开发文档/)

  const loading = await renderHome({ state: createHomeState({ browserLoading: vueRef(true) }) })
  assert.match(loading.html, /home-card-browser[\s\S]*?card-skeleton/)
  assert.doesNotMatch(loading.html, /browserEmptyHint|同窗分屏预览|LOCALHOST/, '加载中不闪现空态')

  const en = await renderHome({ state: createHomeState(), lang: 'en' }, { runningCount: 1 })
  assert.match(en.text, /^Welcome to MindCraft\s+Multi-Agent Engineering & Creative Workbench/)
  assert.match(en.text, /\+ Open \/ New Project/)
  assert.match(en.text, /1 sessions running/)
  assert.match(en.text, /Built-in Browser/)
  assert.match(en.text, /Open Browser/)
})

test('Home 渲染 · 汇总列与周期联动：标题 / 总消耗 + 缓存占比 / 输入输出缓存 / 今日脚注', async () => {
  const state = createHomeState()
  // 近 7 日（中文 + auto → 万/亿）
  const week = await renderHome({ state })
  assert.match(week.html, /<div class="stats-period-label">近 7 日汇总<\/div>/)
  assert.match(week.html, /title="9,650,000"[^>]*>[\s\S]*?data-testid="home-total-tokens">965\.0万</, '主指标悬停给出精确值')
  assert.match(week.html, /data-testid="home-cache-share"[^>]*>缓存占比 86%</, '缓存读取 > 0 时展示占比胶囊')
  assert.match(week.text, /输入\s+120\.0万\s+输出\s+15\.0万\s+缓存\s+830\.0万/)
  assert.match(week.html, /<p class="stats-today-footnote"[^>]*>\s*今日 810\.0万\s*<\/p>/, '周期 > 1 天且今日有量时附脚注')
  assert.match(week.html, /class="token-chart-stub" data-unit-system="cjk" data-include-cache="true" data-points="2"/)

  // 今天：标题切换、合计取今日、不显示脚注
  const today = await renderHome({ state: createHomeState({ trendDays: vueRef(1) }) })
  assert.match(today.html, /<div class="stats-period-label">当日汇总<\/div>/)
  assert.match(today.html, /data-testid="home-total-tokens">810\.0万</)
  assert.doesNotMatch(today.html, /stats-today-footnote/)

  const month = await renderHome({ state: createHomeState({ trendDays: vueRef(30) }) })
  assert.match(month.html, /<div class="stats-period-label">近 30 日汇总<\/div>/)

  // 无缓存读取：不展示占比胶囊
  const noCache = await renderHome({
    state: createHomeState({
      summaryStats: vueRef({ inputTokens: 1000, outputTokens: 100, cacheReadTokens: 0 }),
      trendData: vueRef([{ date: '12-19', dateFull: '2026-12-19', totalInput: 1000, totalOutput: 100, totalCache: 0 }]),
    }),
  })
  assert.doesNotMatch(noCache.html, /home-cache-share/)
  assert.match(noCache.html, /data-testid="home-total-tokens">1,100</, '万以下按个位数千分位')

  // 英文 + auto → K/M/B
  const en = await renderHome({ state, lang: 'en' })
  assert.match(en.html, /<div class="stats-period-label">Last 7 Days<\/div>/)
  assert.match(en.html, /data-testid="home-total-tokens">9\.65M</)
  assert.match(en.html, /data-testid="home-cache-share"[^>]*>Cache 86%</)
  assert.match(en.text, /Input\s+1\.20M\s+Output\s+150\.0K\s+Cache\s+8\.30M/)
  assert.match(en.html, /<p class="stats-today-footnote"[^>]*>\s*Today 8\.10M\s*<\/p>/)
})

test('Home 渲染 · 单位切换器跟随语言 / 显式偏好高亮，图层开关把 includeCache 透传给图表', async () => {
  // auto：中文高亮「万/亿」
  const zh = await renderHome({ state: createHomeState() })
  assertToggle(zh.html, 'home-token-unit-toggle', '万/亿', 'K/M/B')
  assertToggle(zh.html, 'home-chart-cache-toggle', '含缓存', '仅输入/输出')
  assert.match(zh.html, /data-unit-system="cjk" data-include-cache="true"/)

  // auto：英文高亮「K/M/B」
  const en = await renderHome({ state: createHomeState(), lang: 'en' })
  assertToggle(en.html, 'home-token-unit-toggle', 'K/M/B', '万/亿')
  assertToggle(en.html, 'home-chart-cache-toggle', 'With Cache', 'In/Out Only')
  assert.match(en.html, /data-unit-system="intl"/)

  // 显式偏好优先于语言：中文界面下持久化为 intl → K/M/B
  const pinned = await renderHome({ state: createHomeState(), storedUnit: 'intl' })
  assertToggle(pinned.html, 'home-token-unit-toggle', 'K/M/B', '万/亿')
  assert.match(pinned.html, /data-testid="home-total-tokens">9\.65M</)
  assert.match(pinned.html, /data-unit-system="intl"/)

  // 关闭缓存图层：图表收到 includeCache=false，Y 轴按输入 + 输出缩放；汇总列仍展示缓存
  const noCache = await renderHome({ state: createHomeState(), afterSetup: bindings => { bindings.includeCache.value = false } })
  assertToggle(noCache.html, 'home-chart-cache-toggle', '仅输入/输出', '含缓存')
  assert.match(noCache.html, /data-include-cache="false"/)
  assert.match(noCache.html, /data-testid="home-cache-share"[^>]*>缓存占比 86%/, '汇总列不受图层开关影响')
})

test('Home 渲染 · 加载骨架与图表空态', async () => {
  const statsLoading = await renderHome({ state: createHomeState({ statsLoading: vueRef(true) }) })
  assert.match(statsLoading.html, /class="stats-today-skeleton"/)
  assert.doesNotMatch(statsLoading.html, /stats-period-label/)

  // 周期 > 1 天：趋势重载期间汇总列同步显示骨架，避免新标题下闪现旧周期数值
  const trendLoading = await renderHome({ state: createHomeState({ trendLoading: vueRef(true) }) })
  assert.match(trendLoading.html, /class="stats-today-skeleton"/)
  assert.match(trendLoading.html, /class="chart-skeleton"/)
  const todayLoading = await renderHome({ state: createHomeState({ trendLoading: vueRef(true), trendDays: vueRef(1) }) })
  assert.match(todayLoading.html, /<div class="stats-period-label">当日汇总<\/div>/, '今天取今日汇总，不随趋势重载闪烁')

  const noTrend = await renderHome({ state: createHomeState({ trendData: vueRef([]) }) })
  assert.match(noTrend.html, /class="chart-empty">暂无用量数据</)
  assert.match(noTrend.html, /data-testid="home-total-tokens">0</, '无趋势数据时周期合计为 0')
})

test('Home 渲染 · 底部更新状态栏沿用既有 data-testid 与各状态', async () => {
  const idle = await renderHome({ state: createHomeState() })
  assert.match(idle.html, /<div class="home-footer" data-testid="home-footer">/)
  assert.match(idle.html, /data-testid="home-app-version">v1\.5\.7</)
  assert.match(idle.html, /data-testid="home-check-update-btn"[^>]*>[^<]*检查应用更新/, 'not-available 仍保留检查入口')
  assert.doesNotMatch(idle.html, /data-testid="home-update-status"/, 'not-available 且无手动检查反馈时不显示状态')

  const available = await renderHome({
    state: createHomeState(),
    updateState: {
      updateState: vueRef('available'),
      newVersion: vueRef('1.5.8'),
      releaseNotes: vueRef('修复若干问题'),
      downloadProgress: vueRef(0),
    },
  })
  assert.match(available.html, /class="footer-new-version" title="修复若干问题" data-testid="home-update-status">[^<]*1\.5\.8/)
  assert.match(available.html, /footer-download-btn" data-testid="home-check-update-btn"/)

  const checking = await renderHome({ state: createHomeState(), updateState: { updateState: vueRef('checking') } })
  assert.match(checking.html, /<span class="footer-spinner"><\/span>[^<]*检查中/)

  const downloading = await renderHome({ state: createHomeState(), updateState: { updateState: vueRef('downloading'), downloadProgress: vueRef(42) } })
  assert.match(downloading.html, /footer-progress-fill"[^>]*style="width:42%;"/)
  assert.match(downloading.html, /footer-progress-text">\s*42%\s*<\/span>/)
})

test('Home 交互 · 内置浏览器 intent、快捷新建项目联动事件、运行会话数', async () => {
  const state = createHomeState()
  const events = []
  const fakeWindow = { dispatchEvent: event => { events.push(event); return true } }
  // setTimeout 回调里会用到 window，整个交互阶段都保持在伪造的全局作用域内
  await withGlobals({ window: fakeWindow, localStorage: createMemoryStorage() }, async () => {
    const harness = assembleHome({ state })
    const app = createSSRApp(harness.Home)
    app.config.globalProperties.$t = translateWith(locales, 'zh')
    app.provide('codehubRunningCount', vueRef('3'))
    await renderToString(app)
    const { bindings, dispatched } = harness

    // 浏览器入口：空白态与指定地址均为 beside 分屏的 open-preview intent
    bindings.openBrowserHome()
    assert.deepEqual(dispatched.pop(), { type: 'open-preview', target: 'beside' })
    bindings.openBrowserUrl({ url: 'https://github.com/x' })
    assert.deepEqual(dispatched.pop(), { type: 'open-preview', url: 'https://github.com/x', target: 'beside' })
    bindings.openBrowserUrl(null)
    assert.deepEqual(dispatched.pop(), { type: 'open-preview', target: 'beside' }, '缺地址时回退为打开浏览器')
    // 既有入口不变
    bindings.openAgentHub()
    assert.deepEqual(dispatched.pop(), { type: 'focus-agent' })
    bindings.openDocBrowser()
    assert.deepEqual(dispatched.pop(), { type: 'open-document', resourceId: 'legacy://document-viewer', target: 'beside' })

    // 快捷新建项目：立即回到项目工作区，60ms 后才派发项目启动面板事件
    bindings.quickNewProject()
    assert.deepEqual(dispatched.pop(), { type: 'focus-agent' })
    await sleep(20)
    assert.equal(events.length, 0, '事件须在工作区挂载后（60ms）才派发')
    await sleep(70)
    assert.equal(events.length, 1)
    assert.equal(events[0].type, 'mindcraft-open-project-picker')
    assert.ok(events[0] instanceof CustomEvent)

    // 运行会话数：inject 到的 ref 为 '3' → 归一为整数 3
    assert.equal(bindings.runningSessionCount.value, 3)
  })
})

test('Home 交互 · 运行会话数归一：非正数 / 缺省注入不展示胶囊', async () => {
  for (const [provided, expected] of [[undefined, 0], [0, 0], [-2, 0], [2.7, 2], ['abc', 0]]) {
    const harness = assembleHome({ state: createHomeState() })
    await withGlobals({ localStorage: createMemoryStorage() }, async () => {
      const app = createSSRApp(harness.Home)
      app.config.globalProperties.$t = translateWith(locales, 'zh')
      if (provided !== undefined) app.provide('codehubRunningCount', vueRef(provided))
      await renderToString(app)
    })
    assert.equal(harness.bindings.runningSessionCount.value, expected, `inject(${String(provided)})`)
  }
})

test('Home 交互 · 单位偏好：auto 跟随语言，点击后显式持久化并即时切换格式', async () => {
  const state = createHomeState()
  const harness = assembleHome({ state })
  await withGlobals({ localStorage: harness.storage }, async () => {
    const app = createSSRApp(harness.Home)
    app.config.globalProperties.$t = translateWith(locales, 'zh')
    await renderToString(app)
    const { bindings, storage, locale } = harness

    // 缺省 auto：跟随当前 locale
    assert.equal(bindings.unitPreference.value, 'auto')
    assert.equal(bindings.activeUnitSystem.value, 'cjk')
    assert.equal(bindings.formatTokens(1_420_000), '142.0万')
    assert.equal(storage.getItem(UNIT_PREF_KEY), null, 'auto 不落盘')

    // 显式选择 K/M/B：持久化 + 格式即时切换
    bindings.setUnitPreference('intl')
    assert.equal(bindings.activeUnitSystem.value, 'intl')
    assert.equal(bindings.formatTokens(1_420_000), '1.42M')
    assert.equal(bindings.formatTokens(0), '0')
    assert.equal(storage.getItem(UNIT_PREF_KEY), 'intl')

    // 显式偏好不再跟随语言切换
    locale.value = 'en'
    assert.equal(bindings.activeUnitSystem.value, 'intl')
    bindings.setUnitPreference('cjk')
    assert.equal(bindings.activeUnitSystem.value, 'cjk')
    assert.equal(bindings.formatTokens(1_400_000_000), '14.00亿')
    assert.equal(storage.getItem(UNIT_PREF_KEY), 'cjk')

    // auto 时跟随语言变化
    bindings.unitPreference.value = 'auto'
    assert.equal(bindings.activeUnitSystem.value, 'intl')
    locale.value = 'zh'
    assert.equal(bindings.activeUnitSystem.value, 'cjk')
  })
})

test('Home 交互 · localStorage 不可用时单位偏好静默降级为 auto', async () => {
  const harness = assembleHome({ state: createHomeState() })
  const broken = { getItem() { throw new Error('blocked') }, setItem() { throw new Error('blocked') } }
  await withGlobals({ localStorage: broken }, async () => {
    const app = createSSRApp(harness.Home)
    app.config.globalProperties.$t = translateWith(locales, 'zh')
    await renderToString(app)
    const { bindings } = harness
    assert.equal(bindings.unitPreference.value, 'auto')
    assert.equal(bindings.activeUnitSystem.value, 'cjk')
    assert.doesNotThrow(() => bindings.setUnitPreference('intl'))
    assert.equal(bindings.activeUnitSystem.value, 'intl', '持久化失败不影响本次会话内切换')
  })
})

test('Home 交互 · 周期标题与汇总加载态随 trendDays 联动；非法持久化值回落 auto', async () => {
  const state = createHomeState()
  const invalid = await renderHome({ state, storedUnit: 'light-years' })
  assertToggle(invalid.html, 'home-token-unit-toggle', '万/亿', 'K/M/B')

  let harness
  await withGlobals({ localStorage: createMemoryStorage() }, async () => {
    harness = assembleHome({ state })
    const app = createSSRApp(harness.Home)
    app.config.globalProperties.$t = translateWith(locales, 'zh')
    await renderToString(app)
  })
  const { bindings } = harness
  assert.equal(bindings.periodTitle.value, '近 7 日汇总')
  assert.equal(bindings.summaryLoading.value, false)
  assert.equal(bindings.showTodayFootnote.value, true)
  assert.equal(bindings.showCacheShare.value, true)

  state.trendDays.value = 30
  assert.equal(bindings.periodTitle.value, '近 30 日汇总')
  state.trendDays.value = 1
  assert.equal(bindings.periodTitle.value, '当日汇总')
  assert.equal(bindings.showTodayFootnote.value, false, '今天不显示「今日」脚注')
  state.trendDays.value = 14
  assert.equal(bindings.periodTitle.value, '近 14 天汇总', '非 1/7/30 的周期回落通用文案')

  state.trendDays.value = 7
  state.trendLoading.value = true
  assert.equal(bindings.summaryLoading.value, true, '周期 > 1 天时趋势重载显示骨架')
  state.trendDays.value = 1
  assert.equal(bindings.summaryLoading.value, false, '今天取今日汇总，不随趋势重载')
  state.statsLoading.value = true
  assert.equal(bindings.summaryLoading.value, true)

  // 汇总数值来自 composable 下发的 trendData（与图表同一份数据）
  state.trendDays.value = 7
  assert.deepEqual(bindings.periodSummary.value, {
    inputTokens: 1_200_000,
    outputTokens: 150_000,
    cacheReadTokens: 8_300_000,
    totalTokens: 9_650_000,
    todayTotal: 8_100_000,
    cacheSharePercent: 86,
  })
})

test('Home 渲染期间无 Vue 运行时警告（模板引用的绑定均已定义）', async () => {
  const captured = captureConsole()
  try {
    await renderHome({ state: createHomeState() }, { runningCount: 2 })
    await renderHome({ state: createHomeState({ trendDays: vueRef(1), statsLoading: vueRef(true) }), lang: 'en' })
  } finally {
    captured.restore()
  }
  const warnings = captured.entries.filter(entry => entry.level === 'warn' || entry.level === 'error')
  assert.deepEqual(warnings.map(entry => entry.text), [])
})
