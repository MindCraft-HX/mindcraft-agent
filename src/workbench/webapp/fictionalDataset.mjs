/**
 * 虚拟数据集（交接 §6 第2步）：镜像 docs/tmp/webapp-agent-workbench-v2.html
 * 原型的演示内容，用于先立起单主舞台 UI；真实 ERP 数据接入（Phase 4）
 * 之前它是 webapp 工作区的默认舞台数据。
 *
 * 约定：
 * - 所有域名用 *.mindcraft.example（保留 TLD），绝不指向真实环境；
 * - 所有记录在导出前过 W1 协议归一化（normalize*），种子数据契约破损
 *   会在加载时立刻抛错（由契约测试兜底），不会静默渲染坏数据；
 * - 任务/报告文案全部为虚构演示内容。
 */

import { normalizeWorkspaceManifest } from './protocol/workspaceManifest.mjs'
import { normalizeReportDocument } from './protocol/reportDocument.mjs'
import { normalizeTaskEvent } from './protocol/taskEvent.mjs'

/** 虚拟时间基线：2026-10-26 上午（原型"生成时间 10:26 · 数据截至 10 月 25 日"）。 */
const T = stamp => `2026-10-26T${stamp}.000Z`

function mustNormalize(label, normalize, raw) {
  const normalized = normalize(raw)
  if (!normalized) throw new Error(`fictional dataset broken: ${label}`)
  return normalized
}

// ---------------------------------------------------------------------------
// 工作区清单（manifest 种子）
// ---------------------------------------------------------------------------

const ERP_MANIFEST = mustNormalize('zhijiang-erp manifest', normalizeWorkspaceManifest, {
  schemaVersion: 1,
  workspaceId: 'zhijiang-erp',
  displayName: '智匠 ERP',
  appVersion: 'test-1.0',
  startUrl: 'https://erp-test.mindcraft.example/customers',
  allowedOrigins: [
    'https://erp-test.mindcraft.example',
    'https://erp-api-test.mindcraft.example',
  ],
  ssoOrigins: ['https://sso-test.mindcraft.example'],
  deepLinks: [
    { name: '客户列表', route: '/customers', anchor: 'customer-list-table' },
    { name: '回款台账', route: '/receipts', anchor: 'receivable-panel' },
    { name: '合同列表', route: '/contracts', anchor: 'contract-panel' },
  ],
  anchors: [
    { id: 'customer-list-table', route: '/customers', description: '客户列表表格' },
    { id: 'receivable-panel', route: '/receipts', description: '回款台账面板' },
    { id: 'contract-panel', route: '/contracts', description: '合同列表面板' },
    { id: 'customer-detail-follow', route: '/customers', description: '客户详情·跟进记录' },
  ],
  connectors: [
    { id: 'mindcraft_customer_search', kind: 'mcp', scope: 'customer.read' },
    { id: 'mindcraft_contract_summary', kind: 'mcp', scope: 'contract.read' },
    { id: 'mindcraft_receipt_summary', kind: 'mcp', scope: 'receipt.read' },
  ],
  capabilities: ['report', 'evidence-locate', 'proposal-draft'],
})

const OPS_MANIFEST = mustNormalize('customer-ops manifest', normalizeWorkspaceManifest, {
  schemaVersion: 1,
  workspaceId: 'customer-ops',
  displayName: '客户运营平台',
  appVersion: 'test-0.9',
  startUrl: 'https://ops-test.mindcraft.example/campaigns',
  allowedOrigins: ['https://ops-test.mindcraft.example'],
  ssoOrigins: [],
  deepLinks: [{ name: '活动看板', route: '/campaigns', anchor: 'campaign-board' }],
  anchors: [{ id: 'campaign-board', route: '/campaigns', description: '活动看板' }],
  connectors: [{ id: 'ops_campaign_stats', kind: 'mcp', scope: 'campaign.read' }],
  capabilities: ['report'],
})

// ---------------------------------------------------------------------------
// 智匠 ERP：任务事件 + 结构化报告（原型主演示）
// ---------------------------------------------------------------------------

const ERP_WORKSPACE_KEY = 'webapp:zhijiang-erp'

function erpTaskEvent(id, taskId, kind, at, text, data) {
  return mustNormalize(`erp event ${id}`, normalizeTaskEvent, {
    id,
    taskId,
    workspaceKey: ERP_WORKSPACE_KEY,
    kind,
    at,
    text,
    data,
  })
}

const ERP_TASK_001_EVENTS = [
  erpTaskEvent('e001', 'task-001', 'task-created', T('10:26:03'), '任务创建：华南区重点客户经营分析'),
  erpTaskEvent('e002', 'task-001', 'user-input', T('10:26:03'), '分析华南区重点客户最近的合同与回款，整理需要优先跟进的对象。'),
  erpTaskEvent(
    'e003',
    'task-001',
    'authorization',
    T('10:26:10'),
    '加载 customer.search.v1、contract.summary.v1、receipt.summary.v1；未加载 CRM 工具。',
    { packs: 'customer.search.v1,contract.summary.v1,receipt.summary.v1', crm: false },
  ),
  erpTaskEvent(
    'e004',
    'task-001',
    'tool-result',
    T('10:26:18'),
    '读取数据包：客户 24 条、合同 18 条、回款授权范围摘要；每次调用均有 request_id。',
    { customers: 24, contracts: 18, receipts: 'scoped' },
  ),
  erpTaskEvent('e005', 'task-001', 'report-generated', T('10:26:22'), '生成结构化报告：结论、指标、异常、Proposal 与证据引用，而不是自由 Markdown。'),
  erpTaskEvent('e006', 'task-001', 'awaiting-confirmation', T('10:26:23'), '3 条跟进草稿待确认；确认后进入 ERP 草稿流，拒绝则仅保留审计记录。', { drafts: 3 }),
]

const ERP_TASK_002_EVENTS = [
  erpTaskEvent('e101', 'task-002', 'task-created', T('10:31:00'), '任务创建：回款异常核对'),
  erpTaskEvent('e102', 'task-002', 'user-input', T('10:31:00'), '核对华南区上月回款异常记录，列出逾期客户与金额。'),
  erpTaskEvent(
    'e103',
    'task-002',
    'authorization',
    T('10:31:06'),
    '加载 receipt.summary.v1（只读）；不加载写入类工具。',
    { packs: 'receipt.summary.v1', write: false },
  ),
]

const ERP_TASK_003_EVENTS = [
  erpTaskEvent('e201', 'task-003', 'task-created', T('09:40:00'), '任务创建：合同风险摘要'),
  erpTaskEvent('e202', 'task-003', 'user-input', T('09:40:00'), '汇总本季度到期合同的风险点。'),
  erpTaskEvent('e203', 'task-003', 'report-generated', T('09:47:12'), '生成结构化报告：3 份合同 30 天内到期，1 份无续约跟进。'),
  erpTaskEvent('e204', 'task-003', 'task-done', T('09:47:13'), '任务完成：报告已存档。'),
]

const ERP_REPORT_001 = mustNormalize('erp report task-001', normalizeReportDocument, {
  schemaVersion: 1,
  taskId: 'task-001',
  workspaceKey: ERP_WORKSPACE_KEY,
  title: '华南区客户经营分析',
  status: 'awaiting-confirmation',
  generatedAt: T('10:26:22'),
  dataAsOf: '2026-10-25T22:00:00.000Z',
  summary: {
    conclusion: '华南区整体回款稳定，但 2 个重点客户存在跟进滞后；建议优先处理 C-001 与 C-026。',
    basis: '读取 24 个客户、18 份合同与授权范围内回款记录；每项结论均保留 request_id 与字段来源。',
    nextStep: '生成 3 条跟进草稿；由人工确认后再进入 ERP 编辑，不自动发送消息。',
  },
  metrics: [
    { id: 'm-key-customers', label: '重点客户', value: 24, unit: '家' },
    { id: 'm-followup-risk', label: '异常跟进', value: 2, unit: '项', trend: 'up' },
    { id: 'm-contract-expiry', label: '合同到期', value: 3, unit: '份' },
    { id: 'm-pending-drafts', label: '待确认草稿', value: 3, unit: '条' },
  ],
  findings: [
    {
      id: 'f-c001',
      severity: 'critical',
      title: 'C-001 · 华南示例科技有限公司',
      detail: '两个合同进入验收节点，但最近 21 天无跟进记录；年度回款 ¥260,000，风险优先级高。',
      targetRef: { workspaceId: 'zhijiang-erp', route: '/customers?focus=C-001', anchor: 'customer-detail-follow' },
      evidenceRefs: ['ev-customers', 'ev-contracts'],
    },
    {
      id: 'f-c026',
      severity: 'warning',
      title: 'C-026 · 广州演示服务有限公司',
      detail: '回款日期延迟 12 天，客户联系人最近一次沟通未形成下一步任务。',
      targetRef: { workspaceId: 'zhijiang-erp', route: '/receipts?focus=R-026', anchor: 'receivable-panel' },
      evidenceRefs: ['ev-receipts'],
    },
  ],
  details: [],
  proposal: {
    id: 'p-followup-drafts',
    type: 'draft-document',
    title: '生成 3 条客户跟进草稿',
    description: '草稿保留客户、合同、回款与建议理由；确认后仅创建待编辑记录，不发送消息、不直接修改业务表。',
    itemCount: 3,
    requiresHumanConfirmation: true,
    status: 'pending',
  },
  evidence: [
    {
      id: 'ev-customers',
      packId: 'customer.search.v1',
      count: 24,
      targetRef: { workspaceId: 'zhijiang-erp', route: '/customers', anchor: 'customer-list-table' },
      note: '华南区重点客户列表',
    },
    {
      id: 'ev-contracts',
      packId: 'contract.summary.v1',
      count: 18,
      targetRef: { workspaceId: 'zhijiang-erp', route: '/contracts', anchor: 'contract-panel' },
      note: '合同摘要（授权范围）',
    },
    {
      id: 'ev-receipts',
      packId: 'receipt.summary.v1',
      targetRef: { workspaceId: 'zhijiang-erp', route: '/receipts', anchor: 'receivable-panel' },
      note: '回款授权范围摘要',
    },
  ],
  artifacts: [],
})

const ERP_REPORT_003 = mustNormalize('erp report task-003', normalizeReportDocument, {
  schemaVersion: 1,
  taskId: 'task-003',
  workspaceKey: ERP_WORKSPACE_KEY,
  title: '合同风险摘要',
  status: 'final',
  generatedAt: T('09:47:12'),
  dataAsOf: '2026-10-25T22:00:00.000Z',
  summary: {
    conclusion: '3 份合同 30 天内到期，其中 MC-2026-0417 无续约跟进记录。',
    basis: '合同摘要数据包（18 份，授权范围）。',
    nextStep: '为无跟进合同安排续约评估。',
  },
  metrics: [
    { id: 'm-expiry-30d', label: '30 天内到期', value: 3, unit: '份' },
    { id: 'm-no-renewal', label: '无续约跟进', value: 1, unit: '份', trend: 'up' },
  ],
  findings: [
    {
      id: 'f-0417',
      severity: 'warning',
      title: 'MC-2026-0417 无续约跟进',
      detail: '合同 11 月 20 日到期，近 30 天无续约沟通记录。',
      targetRef: { workspaceId: 'zhijiang-erp', route: '/contracts?focus=MC-2026-0417', anchor: 'contract-panel' },
      evidenceRefs: ['ev-contracts'],
    },
  ],
  details: [],
  evidence: [
    {
      id: 'ev-contracts',
      packId: 'contract.summary.v1',
      count: 18,
      targetRef: { workspaceId: 'zhijiang-erp', route: '/contracts', anchor: 'contract-panel' },
      note: '合同摘要（授权范围）',
    },
  ],
  artifacts: [],
})

// ---------------------------------------------------------------------------
// 客户运营平台：轻量演示数据
// ---------------------------------------------------------------------------

const OPS_WORKSPACE_KEY = 'webapp:customer-ops'

function opsTaskEvent(id, kind, at, text, data) {
  return mustNormalize(`ops event ${id}`, normalizeTaskEvent, {
    id,
    taskId: 'task-101',
    workspaceKey: OPS_WORKSPACE_KEY,
    kind,
    at,
    text,
    data,
  })
}

const OPS_TASK_101_EVENTS = [
  opsTaskEvent('o001', 'task-created', T('10:05:00'), '任务创建：双 11 活动复盘'),
  opsTaskEvent('o002', 'user-input', T('10:05:00'), '复盘上季度客户活动转化，找出低效渠道。'),
  opsTaskEvent('o003', 'report-generated', T('10:12:40'), '生成结构化报告：两个渠道 ROI 低于均值。'),
  opsTaskEvent('o004', 'task-done', T('10:12:41'), '任务完成：报告已存档。'),
]

const OPS_REPORT_101 = mustNormalize('ops report task-101', normalizeReportDocument, {
  schemaVersion: 1,
  taskId: 'task-101',
  workspaceKey: OPS_WORKSPACE_KEY,
  title: '客户活动复盘',
  status: 'final',
  generatedAt: T('10:12:40'),
  dataAsOf: '2026-10-25T22:00:00.000Z',
  summary: {
    conclusion: '活动整体转化 4.2%，两个投放渠道 ROI 低于均值，建议下调预算。',
  },
  metrics: [
    { id: 'm-conv', label: '整体转化', value: '4.2', unit: '%' },
    { id: 'm-low-roi', label: '低效渠道', value: 2, unit: '个', trend: 'flat' },
  ],
  findings: [],
  details: [],
  evidence: [
    {
      id: 'ev-campaigns',
      packId: 'ops_campaign_stats',
      count: 12,
      targetRef: { workspaceId: 'customer-ops', route: '/campaigns', anchor: 'campaign-board' },
      note: '活动看板数据',
    },
  ],
  artifacts: [],
})

// ---------------------------------------------------------------------------
// 目录装配
// ---------------------------------------------------------------------------

function erpTask(id, title, subtitle, events, order) {
  return { id, title, subtitle, events, order }
}

export function buildFictionalWebappDataset() {
  return {
    workspaces: [
      {
        manifest: ERP_MANIFEST,
        stage: {
          // 顶部身份徽标（原型：受管应用 · MCP 已连接）
          badge: '受管应用 · MCP 已连接',
          env: 'ERP 测试环境',
          modeChips: ['只读 + Proposal'],
          // 授权审计抽屉页脚（原型：授权 / 写入 两行）
          authSummary: { read: '客户 / 合同 / 回款读取', write: '仅 Proposal 草稿' },
          tasks: [
            erpTask('task-001', '华南区客户跟进', '任务完成 · 2 个异常 · 3 条草稿待确认', ERP_TASK_001_EVENTS, 1),
            erpTask('task-002', '回款异常核对', '执行中 · 读取授权数据包', ERP_TASK_002_EVENTS, 2),
            erpTask('task-003', '合同风险摘要', '昨天 · 已生成报告', ERP_TASK_003_EVENTS, 3),
          ],
          reports: { 'task-001': ERP_REPORT_001, 'task-003': ERP_REPORT_003 },
        },
      },
      {
        manifest: OPS_MANIFEST,
        stage: {
          badge: '受管应用 · 连接器隔离',
          env: '运营测试环境',
          modeChips: ['只读'],
          authSummary: { read: '活动数据读取', write: '无写入权限' },
          tasks: [
            { id: 'task-101', title: '双 11 活动复盘', subtitle: '昨天 · 已生成报告', events: OPS_TASK_101_EVENTS, order: 1 },
          ],
          reports: { 'task-101': OPS_REPORT_101 },
        },
      },
    ],
  }
}

/** dataset → workspaceId 索引；未知 id 返回 null（渲染层显示空态）。 */
export function findFictionalWorkspace(dataset, workspaceId) {
  const list = dataset?.workspaces || []
  const entry = list.find(item => item.manifest.workspaceId === workspaceId) || null
  // 标记虚拟来源：舞台据此决定用假页还是原生 view（交接 §6 第2步）
  return entry ? { ...entry, fictional: true } : entry
}

/**
 * 作业视图 ERP 假页摘要（原型中"客户管理"卡片的统计位）：真实接入前
 * 由舞台组件静态渲染，不进报告契约。全部虚构。
 */
export const ERP_WORK_VIEW_STATS = Object.freeze([
  { label: '客户总数', value: '128' },
  { label: '重点客户', value: '24' },
  { label: '待跟进', value: '8' },
  { label: '年度回款', value: '¥860k' },
])

/** 作业视图虚构客户行（原型客户列表；仅演示渲染，非业务数据）。 */
export const ERP_WORK_VIEW_ROWS = Object.freeze([
  { code: 'C-001', name: '华南示例科技有限公司', region: '华南', owner: '陈经理', project: '智能制造一期', receipt: '¥260,000', status: '待跟进' },
  { code: 'C-008', name: '深圳样例智能制造有限公司', region: '华南', owner: '陈经理', project: '产线升级', receipt: '¥412,000', status: '正常' },
  { code: 'C-026', name: '广州演示服务有限公司', region: '华南', owner: '林经理', project: '运维托管', receipt: '¥96,000', status: '待跟进' },
  { code: 'C-031', name: '珠海测试实业有限公司', region: '华南', owner: '林经理', project: '园区改造', receipt: '¥158,000', status: '正常' },
])
