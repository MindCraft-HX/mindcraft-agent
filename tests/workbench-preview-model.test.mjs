/**
 * browserPreviewModel（计划 5.1/5.3）单元测试——renderer 侧浏览器预览纯逻辑层。
 *
 * 覆盖：
 * - computePreviewVisibilityFactors（A3-2：因子全部 true 且至少一个才可见）
 * - interpretOpenResult / interpretControlResult（main 应答归一）
 * - projectPreviewTabs（顺序投影 + 8 上限）
 * - pickFallbackActiveTab（关闭后的回退 active）
 * - previewTabTitle / tabFaviconSeed / createPreviewRequestIdFactory
 * - previewErrorKey（错误码 → i18n key）
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  classifyPreviewShortcut,
  computePreviewVisibilityFactors,
  createPreviewRequestIdFactory,
  interpretControlResult,
  interpretOpenResult,
  isBlankPreviewTab,
  pickFallbackActiveTab,
  PREVIEW_LIMITS,
  previewErrorKey,
  previewLoadErrorInfo,
  previewTabTitle,
  projectPreviewTabs,
  tabFaviconSeed,
} from '../src/workbench/preview/browserPreviewModel.mjs'

test('PREVIEW_LIMITS caps preview tabs at 8 (P3)', () => {
  assert.equal(PREVIEW_LIMITS.MAX_TABS_PER_WINDOW, 8)
})

test('computePreviewVisibilityFactors: all-true + empty not-visible (A3-2)', () => {
  const visible = computePreviewVisibilityFactors({ surfaceVisible: true, documentVisible: true, tabActive: true })
  assert.deepEqual(visible, { moduleVisible: true, windowVisible: true, tabActive: true })
  // 任一 false → 对应因子 false（coordinator 全 true 才可见）
  assert.equal(computePreviewVisibilityFactors({ surfaceVisible: false, documentVisible: true, tabActive: true }).moduleVisible, false)
  assert.equal(computePreviewVisibilityFactors({ surfaceVisible: true, documentVisible: false, tabActive: true }).windowVisible, false)
  assert.equal(computePreviewVisibilityFactors({ surfaceVisible: true, documentVisible: true, tabActive: false }).tabActive, false)
  // 空输入：surface/tabActive 缺省 false，documentVisible 缺省 true（非隐藏）——
  // coordinator 侧因子列表含 false 仍不可见（空因子不得可见的语义由
  // 调用方不提交空因子保证）
  assert.deepEqual(computePreviewVisibilityFactors(), { moduleVisible: false, windowVisible: true, tabActive: false })
  assert.deepEqual(computePreviewVisibilityFactors({}), { moduleVisible: false, windowVisible: true, tabActive: false })
})

test('interpretOpenResult: created/revealed carry tab identity; error mapped', () => {
  const created = interpretOpenResult({ status: 'created', tabId: 't1', viewEpoch: 3 })
  assert.deepEqual(created, { ok: true, kind: 'created', tabId: 't1', viewEpoch: 3 })
  const revealed = interpretOpenResult({ status: 'revealed', tabId: 't2', viewEpoch: 5 })
  assert.deepEqual(revealed, { ok: true, kind: 'revealed', tabId: 't2', viewEpoch: 5 })
  // 缺 tab 身份 → 显式拒绝（main 应答异常）
  assert.deepEqual(interpretOpenResult({ status: 'created', viewEpoch: 3 }), { ok: false, code: 'missing-tab-identity' })
  assert.deepEqual(interpretOpenResult({ status: 'created', tabId: 't1' }), { ok: false, code: 'missing-tab-identity' })
  // 错误应答原样归一
  assert.deepEqual(
    interpretOpenResult({ status: 'error', code: 'tabs-limit', message: 'limit' }),
    { ok: false, code: 'tabs-limit', message: 'limit' },
  )
  // 非对象 → no-response
  assert.equal(interpretOpenResult(null).ok, false)
  assert.equal(interpretOpenResult(null).code, 'no-response')
  assert.equal(interpretOpenResult(undefined).ok, false)
})

test('interpretControlResult: applied/error/no-response', () => {
  assert.deepEqual(interpretControlResult({ status: 'applied' }), { ok: true, status: 'applied' })
  assert.deepEqual(interpretControlResult({}), { ok: true, status: 'applied' })
  assert.deepEqual(interpretControlResult({ status: 'error', code: 'tab-absent', message: 'gone' }), { ok: false, code: 'tab-absent', message: 'gone' })
  assert.equal(interpretControlResult(null).ok, false)
  assert.equal(interpretControlResult(null).code, 'no-response')
})

test('projectPreviewTabs: order-preserving projection capped at 8 (P3)', () => {
  const entries = {}
  for (let i = 1; i <= 10; i += 1) entries[`t${i}`] = { tabId: `t${i}`, viewEpoch: i, url: `https://x${i}.example`, title: `T${i}`, loading: false, canGoBack: false, canGoForward: false, error: null }
  const projected = projectPreviewTabs(entries)
  assert.equal(projected.length, PREVIEW_LIMITS.MAX_TABS_PER_WINDOW)
  assert.deepEqual(projected.map(t => t.tabId), ['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8'])
  // 字段投影 + 缺省兜底（blank=false：真实 tab 有原生 view）
  assert.deepEqual(projected[0], {
    tabId: 't1', viewEpoch: 1, blank: false, url: 'https://x1.example', title: 'T1', loading: false, canGoBack: false, canGoForward: false, error: null,
  })
  const sparse = projectPreviewTabs({ a: { tabId: 'a', url: 'https://a.example' } })
  assert.deepEqual(sparse[0], {
    tabId: 'a', viewEpoch: 0, blank: true, url: 'https://a.example', title: '', loading: false, canGoBack: false, canGoForward: false, error: null,
  })
  // 空 tabId 过滤
  assert.deepEqual(projectPreviewTabs({ bad: { url: 'https://x.example' } }), [])
  assert.deepEqual(projectPreviewTabs({}), [])

  // 空白伪 tab（renderer 本地占位，无 viewEpoch）保持原样投影
  const withBlank = projectPreviewTabs({
    blank1: { tabId: 'blank-1', blank: true },
    t9: { tabId: 't9', viewEpoch: 9, url: 'https://x9.example' },
  })
  assert.deepEqual(withBlank.map(t => [t.tabId, t.blank]), [['blank-1', true], ['t9', false]])
})

test('isBlankPreviewTab: 无原生 view 的占位 tab 判定（原始记录与投影记录同口径）', () => {
  // 原始空白记录（无 viewEpoch）→ true
  assert.equal(isBlankPreviewTab({ tabId: 'blank-1', blank: true }), true)
  assert.equal(isBlankPreviewTab({ tabId: 'blank-1' }), true)
  // 原始真实记录（有 viewEpoch）→ false
  assert.equal(isBlankPreviewTab({ tabId: 't1', viewEpoch: 3 }), false)
  // 投影记录：viewEpoch 归一无缺失 → 0 为空白、≥1 为真实
  assert.equal(isBlankPreviewTab(projectPreviewTabs({ b: { tabId: 'b' } })[0]), true)
  assert.equal(isBlankPreviewTab(projectPreviewTabs({ t: { tabId: 't', viewEpoch: 5 } })[0]), false)
  // 空/缺失 → 空白
  assert.equal(isBlankPreviewTab(null), true)
  assert.equal(isBlankPreviewTab(undefined), true)
})

test('pickFallbackActiveTab: rightmost remaining; none → null', () => {
  const record = { t1: {}, t2: {}, t3: {} }
  assert.equal(pickFallbackActiveTab(record, 't3'), 't2')
  assert.equal(pickFallbackActiveTab(record, 't1'), 't3')
  assert.equal(pickFallbackActiveTab(record, 'missing'), 't3')
  assert.equal(pickFallbackActiveTab({ t1: {} }, 't1'), null)
  assert.equal(pickFallbackActiveTab({}), null)
})

test('previewTabTitle: page title → URL host → raw url → ""', () => {
  assert.equal(previewTabTitle({ title: '  Example  ', url: 'https://x.example/a' }), 'Example')
  assert.equal(previewTabTitle({ url: 'https://x.example/a' }), 'x.example')
  assert.equal(previewTabTitle({ url: 'https://x.example:8080/a' }), 'x.example:8080')
  assert.equal(previewTabTitle({ url: 'not a url' }), 'not a url')
  assert.equal(previewTabTitle({}), '')
  assert.equal(previewTabTitle(undefined), '')
})

test('tabFaviconSeed is deterministic and hsl-shaped', () => {
  const a1 = tabFaviconSeed('https://a.example')
  const a2 = tabFaviconSeed('https://a.example')
  assert.equal(a1, a2)
  assert.match(a1, /^hsl\(\d{1,3}, 45%, 55%\)$/)
  assert.equal(tabFaviconSeed(''), tabFaviconSeed(''))
})

test('createPreviewRequestIdFactory: prefix + monotonic instance suffix', () => {
  const now = () => 1750000000000
  const factory = createPreviewRequestIdFactory({ now })
  const r1 = factory('open')
  const r2 = factory('open')
  assert.match(r1, /^open-/)
  assert.notEqual(r1, r2)
  // 不同前缀独立成 ID；同实例序号单调
  const other = createPreviewRequestIdFactory({ now })
  assert.match(other('open'), /^open-/)
})

test('previewErrorKey: 错误码映射 i18n key；未知 → generic', () => {
  assert.equal(previewErrorKey('url-rejected'), 'preview.error.urlRejected')
  assert.equal(previewErrorKey('tabs-limit'), 'preview.error.tabsLimit')
  assert.equal(previewErrorKey('tab-absent'), 'preview.error.noActiveTab')
  assert.equal(previewErrorKey('no-active-tab'), 'preview.error.noActiveTab')
  assert.equal(previewErrorKey('view-crashed'), 'preview.error.viewCrashed')
  assert.equal(previewErrorKey('window-missing'), 'preview.error.hostMissing')
  assert.equal(previewErrorKey('window-id'), 'preview.error.hostMissing')
  assert.equal(previewErrorKey('anything-else'), 'preview.error.generic')
})

test('previewLoadErrorInfo: did-fail-load 数字错误码 → 分态 i18n key（B5 错误态）', () => {
  const dns = previewLoadErrorInfo({ code: -105, description: 'ERR_NAME_NOT_RESOLVED', url: 'https://a.test/' })
  assert.equal(dns.kind, 'dns')
  assert.equal(dns.messageKey, 'preview.error.dnsFailed')
  assert.deepEqual(dns.params, { host: 'a.test' })
  assert.equal(dns.code, 'ERR_NAME_NOT_RESOLVED')
  const refused = previewLoadErrorInfo({ code: -102, description: 'ERR_CONNECTION_REFUSED', url: 'http://localhost:9000/' })
  assert.equal(refused.kind, 'refused')
  assert.equal(refused.messageKey, 'preview.error.connectionRefused')
  assert.deepEqual(refused.params, { host: 'localhost:9000' })
  const timeout = previewLoadErrorInfo({ code: -7, description: 'ERR_TIMED_OUT', url: 'https://slow.test/' })
  assert.equal(timeout.kind, 'timeout')
  assert.equal(timeout.messageKey, 'preview.error.timeout')
  // 未知数字错误码 → 通用加载失败，携带可读码
  const generic = previewLoadErrorInfo({ code: -999, description: 'x', url: 'https://a.test/' })
  assert.equal(generic.kind, 'load')
  assert.equal(generic.messageKey, 'preview.error.loadFailed')
  assert.deepEqual(generic.params, { code: 'ERR_999' })
  // 非法输入 → null
  assert.equal(previewLoadErrorInfo(null), null)
  assert.equal(previewLoadErrorInfo(undefined), null)
  assert.equal(previewLoadErrorInfo('err'), null)
})

test('previewLoadErrorInfo: 字符串错误码（load-url-rejected/view-crashed）', () => {
  const rejected = previewLoadErrorInfo({ code: 'load-url-rejected', description: 'blocked', url: 'https://a.test/' })
  assert.equal(rejected.kind, 'rejected')
  assert.equal(rejected.messageKey, 'preview.error.loadRejected')
  assert.deepEqual(rejected.params, { message: 'blocked' })
  const crashed = previewLoadErrorInfo({ code: 'view-crashed', url: 'https://a.test/' })
  assert.equal(crashed.kind, 'crashed')
  assert.equal(crashed.messageKey, 'preview.error.viewCrashed')
  // 未知字符串 → loadFailed 兜底
  const unknown = previewLoadErrorInfo({ code: 'something-weird', url: 'https://a.test/' })
  assert.equal(unknown.messageKey, 'preview.error.loadFailed')
})

test('classifyPreviewShortcut: Ctrl/Cmd+L/R/W 分派；无 active tab 时 R/W 放行', () => {
  const base = { ctrl: true, alt: false, shift: false }
  assert.deepEqual(classifyPreviewShortcut({ ...base, key: 'l', hasActiveTab: true }), { command: 'focus-address' })
  assert.deepEqual(classifyPreviewShortcut({ ...base, key: 'L', hasActiveTab: false }), { command: 'focus-address' })
  assert.deepEqual(classifyPreviewShortcut({ ...base, key: 'r', hasActiveTab: true }), { command: 'reload' })
  assert.deepEqual(classifyPreviewShortcut({ ...base, key: 'r', hasActiveTab: false }), null)
  assert.deepEqual(classifyPreviewShortcut({ ...base, key: 'w', hasActiveTab: true }), { command: 'close-tab' })
  assert.deepEqual(classifyPreviewShortcut({ ...base, key: 'w', hasActiveTab: false }), null)
  // Cmd（macOS）同样生效
  assert.deepEqual(classifyPreviewShortcut({ meta: true, alt: false, shift: false, key: 'w', hasActiveTab: true }), { command: 'close-tab' })
  // 修饰符门控：alt/shift 不放行、无修饰不放行、非目标键不放行
  assert.equal(classifyPreviewShortcut({ ...base, alt: true, key: 'w', hasActiveTab: true }), null)
  assert.equal(classifyPreviewShortcut({ ...base, shift: true, key: 'r', hasActiveTab: true }), null)
  assert.equal(classifyPreviewShortcut({ ctrl: false, meta: false, alt: false, shift: false, key: 'w', hasActiveTab: true }), null)
  assert.equal(classifyPreviewShortcut({ ...base, key: 't', hasActiveTab: true }), null)
})
