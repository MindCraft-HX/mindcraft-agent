import test from 'node:test'
import assert from 'node:assert/strict'

import {
  WEBAPP_ITEM_PREFIX,
  isWebappItemId,
  normalizeWebappWorkspaceId,
  parseWebappItemId,
  suggestWorkspaceIdFromName,
  uniquifyWorkspaceId,
  webappItemIdFor,
  webappWorkspaceKeyFor,
  workspaceIdFromKey,
} from '../src/workbench/webapp/protocol/workspaceIdentity.mjs'
import {
  dataMcAnchorSelector,
  normalizeTargetRef,
  targetRefLocateLevel,
} from '../src/workbench/webapp/protocol/targetRef.mjs'
import {
  MANIFEST_LIMITS,
  WORKSPACE_MANIFEST_SCHEMA_VERSION,
  decideManagedNavigation,
  decideManagedWindowOpen,
  isOriginAllowedByManifest,
  navigationAllowlist,
  normalizeWorkspaceManifest,
} from '../src/workbench/webapp/protocol/workspaceManifest.mjs'
import {
  REPORT_DOCUMENT_SCHEMA_VERSION,
  evidenceLocateLevels,
  normalizeReportDocument,
  validateReportEvidenceRefs,
} from '../src/workbench/webapp/protocol/reportDocument.mjs'
import {
  TASK_EVENT_KINDS,
  appendUserInputEvent,
  deriveTaskStatus,
  normalizeTaskEvent,
  projectTaskTimeline,
} from '../src/workbench/webapp/protocol/taskEvent.mjs'

// ---------------------------------------------------------------------------
// workspaceIdentity
// ---------------------------------------------------------------------------

test('webapp workspaceId：slug 校验与 itemId 恒等关系', () => {
  assert.equal(normalizeWebappWorkspaceId('Zhijiang-ERP '), 'zhijiang-erp')
  assert.equal(normalizeWebappWorkspaceId('zhijiang_erp'), '')
  assert.equal(normalizeWebappWorkspaceId(''), '')
  assert.equal(normalizeWebappWorkspaceId('-lead'), '')
  assert.equal(normalizeWebappWorkspaceId('a'.repeat(65)), '')
  assert.equal(normalizeWebappWorkspaceId('a'.repeat(64)), 'a'.repeat(64))
  assert.equal(normalizeWebappWorkspaceId(42), '')

  assert.equal(webappItemIdFor('zhijiang-erp'), 'webapp:zhijiang-erp')
  assert.equal(webappItemIdFor('BAD ID'), '')
  assert.equal(webappWorkspaceKeyFor('zhijiang-erp'), 'webapp:zhijiang-erp')

  assert.equal(parseWebappItemId('webapp:zhijiang-erp'), 'zhijiang-erp')
  assert.equal(parseWebappItemId('webapp:'), null)
  assert.equal(parseWebappItemId('webapp:Under_Score'), null)
  assert.equal(parseWebappItemId('agent:codehub'), null)
  assert.equal(isWebappItemId('webapp:zhijiang-erp'), true)
  assert.equal(isWebappItemId('web-preview'), false)
  assert.equal(workspaceIdFromKey('webapp:zhijiang-erp'), 'zhijiang-erp')
  assert.equal(WEBAPP_ITEM_PREFIX, 'webapp:')
})

test('webapp workspaceId 建议与防碰撞：仅用于创建入口', () => {
  assert.equal(suggestWorkspaceIdFromName('智匠 ERP 平台'), 'erp')
  assert.equal(suggestWorkspaceIdFromName('  Customer  Ops  Web '), 'customer-ops-web')
  assert.equal(suggestWorkspaceIdFromName('___'), '')
  assert.equal(suggestWorkspaceIdFromName('a--b'), 'a-b')
  assert.equal(suggestWorkspaceIdFromName(undefined), '')

  const first = uniquifyWorkspaceId('erp', ['zhijiang'])
  assert.equal(first, 'erp')
  const second = uniquifyWorkspaceId('erp', ['erp'])
  assert.match(second, /^erp-[a-z0-9]{1,4}$/)
  assert.notEqual(second, 'erp')
})

// ---------------------------------------------------------------------------
// targetRef
// ---------------------------------------------------------------------------

test('normalizeTargetRef：必填字段与非法锚点拒绝', () => {
  const ok = normalizeTargetRef({
    workspaceId: 'zhijiang-erp',
    route: '/customers?region=华南',
    anchor: 'customer-list-table',
    note: '客户列表表格',
  })
  assert.ok(ok)
  assert.equal(ok.workspaceId, 'zhijiang-erp')
  assert.equal(ok.anchor, 'customer-list-table')

  // workspaceId/route 必填
  assert.equal(normalizeTargetRef({ route: '/x' }), null)
  assert.equal(normalizeTargetRef({ workspaceId: 'zhijiang-erp' }), null)
  assert.equal(normalizeTargetRef(null), null)
  assert.equal(normalizeTargetRef('str'), null)
  // 原型污染载体不可能通过 slug 校验（__proto__ 不匹配 [a-z0-9-] 形态）
  assert.equal(normalizeTargetRef({ __proto__: null, workspaceId: '__proto__', route: '/x' }), null)
  // 非法锚点字符（空格/引号）
  assert.equal(normalizeTargetRef({ workspaceId: 'a', route: '/x', anchor: 'bad anchor' }), null)
  assert.equal(normalizeTargetRef({ workspaceId: 'a', route: '/x', anchor: 'a"b' }), null)
})

test('dataMcAnchorSelector：属性值转义，拒绝非法锚点', () => {
  assert.equal(dataMcAnchorSelector('customer-list'), '[data-mc-anchor="customer-list"]')
  assert.equal(dataMcAnchorSelector(''), '')
  assert.equal(dataMcAnchorSelector('bad anchor'), '')
  assert.equal(dataMcAnchorSelector('quote"id'), '')
})

test('targetRefLocateLevel：anchor > selector > deeplink 降级链', () => {
  assert.equal(targetRefLocateLevel({ workspaceId: 'a', route: '/x', anchor: 'tbl' }), 'anchor')
  assert.equal(targetRefLocateLevel({ workspaceId: 'a', route: '/x', selector: '.tbl' }), 'selector')
  assert.equal(targetRefLocateLevel({ workspaceId: 'a', route: '/x' }), 'deeplink')
  assert.equal(targetRefLocateLevel({}), 'none')
  assert.equal(targetRefLocateLevel(null), 'none')
})

// ---------------------------------------------------------------------------
// workspaceManifest
// ---------------------------------------------------------------------------

function sampleManifestInput() {
  return {
    schemaVersion: WORKSPACE_MANIFEST_SCHEMA_VERSION,
    workspaceId: 'zhijiang-erp',
    displayName: '智匠ERP',
    startUrl: 'https://erp.example.com/customers',
    allowedOrigins: ['https://erp.example.com', 'https://api.example.com'],
    ssoOrigins: ['https://sso.example.com'],
    deepLinks: [{ name: '客户列表', route: '/customers', anchor: 'customer-list-table' }],
    anchors: [{ id: 'customer-list-table', route: '/customers', description: '客户列表表格' }],
    connectors: [{ id: 'mindcraft_customer_search', kind: 'mcp', scope: 'customer.read' }],
    capabilities: ['report', 'evidence-locate'],
  }
}

test('normalizeWorkspaceManifest：合法样本与关键一致性', () => {
  const manifest = normalizeWorkspaceManifest(sampleManifestInput())
  assert.ok(manifest)
  assert.equal(manifest.workspaceId, 'zhijiang-erp')
  assert.deepEqual(manifest.allowedOrigins, ['https://erp.example.com', 'https://api.example.com'])
  assert.deepEqual(manifest.ssoOrigins, ['https://sso.example.com'])
  assert.equal(manifest.startUrl, 'https://erp.example.com/customers')

  // startUrl 的 origin 必须在 allowedOrigins 内
  const drifted = sampleManifestInput()
  drifted.startUrl = 'https://other.example.com/'
  assert.equal(normalizeWorkspaceManifest(drifted), null)

  // schemaVersion/必填字段缺失
  assert.equal(normalizeWorkspaceManifest({ ...sampleManifestInput(), schemaVersion: 2 }), null)
  assert.equal(normalizeWorkspaceManifest({ ...sampleManifestInput(), displayName: '' }), null)
  assert.equal(normalizeWorkspaceManifest({ ...sampleManifestInput(), allowedOrigins: [] }), null)
  assert.equal(normalizeWorkspaceManifest(null), null)

  // 非法/重复 origin 被丢弃；startUrl 带内嵌凭证直接拒绝
  const dirty = sampleManifestInput()
  dirty.allowedOrigins = ['https://erp.example.com', 'https://erp.example.com/', 'javascript:alert(1)', 'https://api.example.com']
  const cleaned = normalizeWorkspaceManifest(dirty)
  assert.ok(cleaned)
  assert.deepEqual(cleaned.allowedOrigins, ['https://erp.example.com', 'https://api.example.com'])
  const credentialed = sampleManifestInput()
  credentialed.startUrl = 'https://user:pass@erp.example.com/'
  assert.equal(normalizeWorkspaceManifest(credentialed), null)
})

test('manifest 导航白名单：SSO 合并、白名单外转系统浏览器、非 http(s) 拒绝', () => {
  const manifest = normalizeWorkspaceManifest(sampleManifestInput())
  assert.ok(manifest)

  assert.deepEqual(navigationAllowlist(manifest), [
    'https://erp.example.com',
    'https://api.example.com',
    'https://sso.example.com',
  ])
  assert.equal(isOriginAllowedByManifest(manifest, 'https://sso.example.com/login?next=/x'), true)
  assert.equal(isOriginAllowedByManifest(manifest, 'https://evil.example.com/x'), false)

  assert.deepEqual(
    decideManagedNavigation({ manifest, targetUrl: 'https://erp.example.com/orders' }),
    { action: 'allow', url: 'https://erp.example.com/orders' },
  )
  assert.deepEqual(
    decideManagedNavigation({ manifest, targetUrl: 'https://docs.example.com/manual' }),
    { action: 'open-external', url: 'https://docs.example.com/manual' },
  )
  assert.deepEqual(decideManagedNavigation({ manifest, targetUrl: 'file:///C:/Windows' }), { action: 'deny' })
  assert.deepEqual(decideManagedNavigation({ manifest, targetUrl: 'javascript:alert(1)' }), { action: 'deny' })
  assert.deepEqual(decideManagedNavigation({ manifest, targetUrl: '' }), { action: 'deny' })

  // window.open 一律不在 APP 内开子窗口
  assert.deepEqual(
    decideManagedWindowOpen({ targetUrl: 'https://erp.example.com/report.pdf' }),
    { action: 'open-external', url: 'https://erp.example.com/report.pdf' },
  )
  assert.deepEqual(decideManagedWindowOpen({ targetUrl: 'file:///etc/passwd' }), { action: 'deny' })

  // 上限：allowedOrigins 最多 8 条
  const many = sampleManifestInput()
  many.allowedOrigins = ['https://erp.example.com', ...Array.from({ length: 10 }, (_, i) => `https://host-${i}.example.com`)]
  const trimmed = normalizeWorkspaceManifest(many)
  assert.equal(trimmed.allowedOrigins.length, MANIFEST_LIMITS.MAX_ALLOWED_ORIGINS)
})

// ---------------------------------------------------------------------------
// reportDocument
// ---------------------------------------------------------------------------

function sampleReportInput() {
  return {
    schemaVersion: REPORT_DOCUMENT_SCHEMA_VERSION,
    taskId: 'task-001',
    workspaceKey: 'webapp:zhijiang-erp',
    title: '华南区客户跟进周报',
    status: 'awaiting-confirmation',
    generatedAt: '2026-10-26T09:30:00.000Z',
    dataAsOf: '2026-10-26T09:00:00.000Z',
    summary: {
      conclusion: '华南区 30 家重点客户整体健康，2 项异常需要处理。',
      basis: '客户搜索数据包 + 回款台账',
      nextStep: '确认后生成回款异常清单草稿',
    },
    metrics: [
      { id: 'm1', label: '重点客户', value: 30, unit: '家' },
      { id: 'm2', label: '回款逾期', value: 2, unit: '笔', trend: 'up' },
    ],
    findings: [
      {
        id: 'f1',
        severity: 'critical',
        title: '回款逾期超 30 天',
        detail: '广深科技（合同 MC-2026-0417）逾期 34 天',
        targetRef: { workspaceId: 'zhijiang-erp', route: '/customers/c-1024', anchor: 'receivable-panel' },
        evidenceRefs: ['ev1'],
      },
    ],
    details: [
      { id: 'd1', title: '逾期明细', kind: 'table', headers: ['客户', '逾期天数'], rows: [['广深科技', 34]] },
    ],
    proposal: {
      id: 'p1',
      type: 'batch-update',
      title: '标记回款异常并发送提醒',
      description: '为 2 笔逾期回款标记异常状态',
      itemCount: 2,
      requiresHumanConfirmation: true,
      status: 'pending',
    },
    evidence: [
      {
        id: 'ev1',
        packId: 'customer.search.v1',
        count: 30,
        targetRef: { workspaceId: 'zhijiang-erp', route: '/customers', anchor: 'customer-list-table' },
        note: '客户列表（华南区过滤）',
      },
    ],
    artifacts: [{ id: 'a1', name: '回款异常清单.xlsx', kind: 'xlsx' }],
  }
}

test('normalizeReportDocument：合法样本全字段保真', () => {
  const doc = normalizeReportDocument(sampleReportInput())
  assert.ok(doc)
  assert.equal(doc.taskId, 'task-001')
  assert.equal(doc.status, 'awaiting-confirmation')
  assert.equal(doc.summary.conclusion.length > 0, true)
  assert.equal(doc.findings[0].targetRef.anchor, 'receivable-panel')
  assert.equal(doc.proposal.requiresHumanConfirmation, true)
  assert.equal(doc.evidence[0].packId, 'customer.search.v1')

  // 必填缺失 / 非法枚举
  assert.equal(normalizeReportDocument({ ...sampleReportInput(), taskId: '' }), null)
  assert.equal(normalizeReportDocument({ ...sampleReportInput(), status: 'draft' }), null)
  assert.equal(normalizeReportDocument({ ...sampleReportInput(), generatedAt: 'yesterday' }), null)
  assert.equal(normalizeReportDocument({ ...sampleReportInput(), summary: { conclusion: '' } }), null)
  assert.equal(normalizeReportDocument(null), null)
})

test('reportDocument：Proposal 必须显式人工确认（红线钉死）', () => {
  const withoutFlag = sampleReportInput()
  withoutFlag.proposal.requiresHumanConfirmation = false
  // 缺确认标记时 proposal 被丢弃，报告本身仍然合法
  const doc = normalizeReportDocument(withoutFlag)
  assert.ok(doc)
  assert.equal(doc.proposal, undefined)

  const missingFlag = sampleReportInput()
  delete missingFlag.proposal.requiresHumanConfirmation
  assert.equal(normalizeReportDocument(missingFlag).proposal, undefined)

  const badStatus = sampleReportInput()
  badStatus.proposal.status = 'shipped'
  assert.equal(normalizeReportDocument(badStatus).proposal.status, 'pending')
})

test('reportDocument：证据引用完整性与定位能力投影', () => {
  const doc = normalizeReportDocument(sampleReportInput())
  assert.deepEqual(validateReportEvidenceRefs(doc), [])

  const dangling = normalizeReportDocument({
    ...sampleReportInput(),
    findings: [
      { ...sampleReportInput().findings[0], evidenceRefs: ['ev-missing'] },
    ],
  })
  assert.ok(dangling)
  assert.deepEqual(validateReportEvidenceRefs(dangling), ['finding:f1:evidence-ref:ev-missing'])
  assert.deepEqual(validateReportEvidenceRefs(null), ['report:missing'])

  const levels = evidenceLocateLevels(doc)
  assert.equal(levels.get('ev1'), 'anchor')
})

// ---------------------------------------------------------------------------
// taskEvent
// ---------------------------------------------------------------------------

function event(partial) {
  return normalizeTaskEvent({
    id: partial.id,
    taskId: 'task-001',
    workspaceKey: 'webapp:zhijiang-erp',
    at: partial.at ?? '2026-10-26T09:00:00.000Z',
    ...partial,
  })
}

test('normalizeTaskEvent：字段校验与 data 白名单（拒绝 __proto__ 载体）', () => {
  const ok = event({ id: 'e1', kind: 'tool-call', text: 'customer.search.v1', data: { tool: 'mindcraft_customer_search', rows: 30 } })
  assert.ok(ok)
  assert.equal(ok.data.tool, 'mindcraft_customer_search')

  assert.equal(normalizeTaskEvent(null), null)
  assert.equal(event({ id: 'e1', kind: 'not-a-kind' }), null)
  assert.equal(event({ id: 'e1', kind: 'task-done', at: 'nope' }), null)
  assert.equal(event({ id: '', kind: 'task-done' }), null)
  // data 键必须匹配 id 形态（__proto__ 被丢弃），不会污染 Object.prototype
  const polluted = event({ id: 'e2', kind: 'tool-result', data: JSON.parse('{"__proto__":{"polluted":true},"ok":true}') })
  assert.ok(polluted)
  assert.equal(polluted.data.ok, true)
  assert.equal(Object.hasOwn(polluted.data, '__proto__'), false)
  assert.equal(({}).polluted, undefined)
  assert.equal(Object.prototype.polluted, undefined)
})

test('projectTaskTimeline：时间升序稳定排序与计数', () => {
  const later = event({ id: 'e2', kind: 'assistant-message', at: '2026-10-26T09:00:02.000Z' })
  const earlier = event({ id: 'e1', kind: 'task-created', at: '2026-10-26T09:00:01.000Z' })
  const sameTick = event({ id: 'e0', kind: 'user-input', at: '2026-10-26T09:00:01.000Z' })
  const timeline = projectTaskTimeline([later, earlier, sameTick])
  assert.deepEqual(timeline.events.map(e => e.id), ['e1', 'e0', 'e2'])
  assert.equal(timeline.counts['task-created'], 1)
  assert.equal(timeline.counts['user-input'], 1)
  // 非法条目被过滤而不是抛错
  assert.equal(projectTaskTimeline([null, 'x', later]).events.length, 1)
  // 空输入返回全零计数
  assert.equal(projectTaskTimeline(null).events.length, 0)
})

test('deriveTaskStatus：事件流推导终态（顺序敏感）', () => {
  assert.equal(deriveTaskStatus([]), 'none')
  assert.equal(deriveTaskStatus([event({ id: 'e1', kind: 'task-created' })]), 'created')
  assert.equal(deriveTaskStatus([
    event({ id: 'e1', kind: 'task-created' }),
    event({ id: 'e2', kind: 'user-input' }),
    event({ id: 'e3', kind: 'tool-call' }),
  ]), 'running')
  assert.equal(deriveTaskStatus([
    event({ id: 'e1', kind: 'task-created' }),
    event({ id: 'e2', kind: 'report-generated' }),
    event({ id: 'e3', kind: 'awaiting-confirmation' }),
  ]), 'awaiting')
  assert.equal(deriveTaskStatus([
    event({ id: 'e1', kind: 'task-created' }),
    event({ id: 'e2', kind: 'awaiting-confirmation' }),
    event({ id: 'e3', kind: 'confirmation-decision' }),
  ]), 'running')
  assert.equal(deriveTaskStatus([
    event({ id: 'e1', kind: 'task-created' }),
    event({ id: 'e2', kind: 'error' }),
  ]), 'failed')
  assert.equal(deriveTaskStatus([
    event({ id: 'e1', kind: 'task-created' }),
    event({ id: 'e2', kind: 'error' }),
    event({ id: 'e3', kind: 'task-done' }),
  ]), 'done')
  assert.equal(deriveTaskStatus([
    event({ id: 'e1', kind: 'task-created' }),
    event({ id: 'e2', kind: 'task-done' }),
    event({ id: 'e3', kind: 'user-input' }),
  ]), 'running')
  assert.equal(deriveTaskStatus([
    event({ id: 'e1', kind: 'task-created' }),
    event({ id: 'e2', kind: 'task-cancelled' }),
  ]), 'cancelled')
})

test('appendUserInputEvent：追加不撞 id、越限截断', () => {
  const base = [
    event({ id: 'evt-1', kind: 'task-created' }),
    event({ id: 'evt-2', kind: 'user-input' }),
  ]
  const appended = appendUserInputEvent(base, {
    taskId: 'task-001',
    workspaceKey: 'webapp:zhijiang-erp',
    text: '检查华南区回款异常',
    at: '2026-10-26T09:05:00.000Z',
  })
  assert.equal(appended.length, 3)
  const ids = appended.map(e => e.id)
  assert.equal(new Set(ids).size, 3, '追加后 id 不得重复')
  assert.equal(appended[2].kind, 'user-input')
  assert.equal(appended[2].text, '检查华南区回款异常')
  // 原列表不被变异
  assert.equal(base.length, 2)
  // 非法输入（空文本）不追加
  const noop = appendUserInputEvent(base, {
    taskId: 'task-001',
    workspaceKey: 'webapp:zhijiang-erp',
    text: '',
    at: '2026-10-26T09:05:00.000Z',
  })
  assert.equal(noop.length, 2)

  // 超上限截断到 MAX_EVENTS
  const many = Array.from({ length: 500 }, (_, i) =>
    event({ id: `evt-${i + 1}`, kind: 'assistant-message', at: `2026-10-26T09:00:00.000Z` }),
  )
  const capped = appendUserInputEvent(many, {
    taskId: 'task-001',
    workspaceKey: 'webapp:zhijiang-erp',
    text: '再来一条',
    at: '2026-10-26T10:00:00.000Z',
  })
  assert.equal(capped.length, 500)
  assert.equal(capped[capped.length - 1].kind, 'user-input')

  assert.equal(TASK_EVENT_KINDS.includes('authorization'), true)
})
