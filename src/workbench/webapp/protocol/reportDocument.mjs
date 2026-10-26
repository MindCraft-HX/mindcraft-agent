/**
 * ReportDocument——结构化任务报告契约（交接 §5）：
 * 面向"报告"主舞台视图的可渲染数据结构，与聊天流解耦；证据
 * （evidence）携带 TargetRef 以支持"定位页面"，Proposal 必须显式
 * requiresHumanConfirmation，生成式动作只能落草稿（draft → 待确认）。
 *
 * 纯逻辑（无 Vue/DOM/electron），node 下可直接测试。
 */

import { normalizeTargetRef, targetRefLocateLevel } from './targetRef.mjs'

export const REPORT_DOCUMENT_SCHEMA_VERSION = 1

export const REPORT_LIMITS = Object.freeze({
  MAX_TITLE_CHARS: 200,
  MAX_SUMMARY_CHARS: 2000,
  MAX_METRICS: 24,
  MAX_FINDINGS: 32,
  MAX_DETAILS: 16,
  MAX_EVIDENCE: 32,
  MAX_ARTIFACTS: 16,
  MAX_TEXT_CHARS: 20000,
})

export const REPORT_STATUSES = Object.freeze(['final', 'awaiting-confirmation'])

export const FINDING_SEVERITIES = Object.freeze(['info', 'warning', 'critical'])

export const PROPOSAL_STATUSES = Object.freeze(['pending', 'confirmed', 'rejected'])

export const PROPOSAL_TYPES = Object.freeze(['draft-document', 'batch-update', 'export', 'custom'])

function boundedString(value, max) {
  return typeof value === 'string' && value.length > 0 && value.length <= max ? value : ''
}

/** id 形态与锚点一致（[A-Za-z0-9] 开头 + _ . : -，1–64），非法返回 ''。 */
function boundedId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/.test(value) ? value : ''
}

function boundedList(values, maxItems, normalizeItem) {
  if (!Array.isArray(values)) return []
  const out = []
  for (const value of values) {
    if (out.length >= maxItems) break
    const item = normalizeItem(value)
    if (item) out.push(item)
  }
  return out
}

function normalizeMetric(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const id = boundedId(raw.id)
  const label = boundedString(raw.label, 64)
  const value = typeof raw.value === 'string' || typeof raw.value === 'number' ? raw.value : ''
  if (!id || !label || value === '') return null
  const metric = { id, label, value }
  const unit = boundedString(raw.unit, 32)
  if (unit) metric.unit = unit
  if (raw.trend === 'up' || raw.trend === 'down' || raw.trend === 'flat') metric.trend = raw.trend
  return metric
}

function normalizeFinding(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const id = boundedId(raw.id)
  const severity = FINDING_SEVERITIES.includes(raw.severity) ? raw.severity : ''
  const title = boundedString(raw.title, 200)
  if (!id || !severity || !title) return null
  const finding = { id, severity, title }
  const detail = boundedString(raw.detail, REPORT_LIMITS.MAX_SUMMARY_CHARS)
  if (detail) finding.detail = detail
  const targetRef = normalizeTargetRef(raw.targetRef)
  if (targetRef) finding.targetRef = targetRef
  const evidenceRefs = Array.isArray(raw.evidenceRefs)
    ? raw.evidenceRefs.filter(ref => typeof ref === 'string' && ref.length <= 64).slice(0, REPORT_LIMITS.MAX_EVIDENCE)
    : []
  finding.evidenceRefs = evidenceRefs
  return finding
}

function normalizeDetailBlock(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const id = boundedId(raw.id)
  const title = boundedString(raw.title, 200)
  if (!id || !title) return null
  if (raw.kind === 'text') {
    const text = boundedString(raw.text, REPORT_LIMITS.MAX_TEXT_CHARS)
    if (!text) return null
    return { id, title, kind: 'text', text }
  }
  if (raw.kind === 'table') {
    const headers = Array.isArray(raw.headers)
      ? raw.headers.filter(h => typeof h === 'string' && h.length > 0 && h.length <= 64).slice(0, 16)
      : []
    const rows = Array.isArray(raw.rows)
      ? raw.rows
          .filter(row => Array.isArray(row))
          .slice(0, 200)
          .map(row => row.filter(cell => typeof cell === 'string' || typeof cell === 'number').slice(0, 16))
      : []
    if (!headers.length) return null
    return { id, title, kind: 'table', headers, rows }
  }
  return null
}

function normalizeEvidence(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const id = boundedId(raw.id)
  const targetRef = normalizeTargetRef(raw.targetRef)
  if (!id || !targetRef) return null
  const evidence = { id, targetRef }
  const packId = boundedString(raw.packId, 128)
  if (packId) evidence.packId = packId
  if (Number.isFinite(raw.count) && raw.count >= 0 && raw.count <= 1_000_000) evidence.count = Math.floor(raw.count)
  const note = boundedString(raw.note, 256)
  if (note) evidence.note = note
  return evidence
}

function normalizeProposal(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const id = boundedId(raw.id)
  const type = PROPOSAL_TYPES.includes(raw.type) ? raw.type : ''
  const title = boundedString(raw.title, 200)
  if (!id || !type || !title) return null
  // 交接红线：涉及写入/生成的 Proposal 必须显式人工确认——契约层直接钉死。
  if (raw.requiresHumanConfirmation !== true) return null
  const proposal = {
    id,
    type,
    title,
    requiresHumanConfirmation: true,
    status: PROPOSAL_STATUSES.includes(raw.status) ? raw.status : 'pending',
  }
  const description = boundedString(raw.description, REPORT_LIMITS.MAX_SUMMARY_CHARS)
  if (description) proposal.description = description
  if (Number.isFinite(raw.itemCount) && raw.itemCount >= 0 && raw.itemCount <= 100000) {
    proposal.itemCount = Math.floor(raw.itemCount)
  }
  return proposal
}

/**
 * 归一化 ReportDocument。非法输入返回 null。
 * 结构（对齐 docs/tmp/webapp-agent-workbench-v2.html 报告视图）：
 * summary{conclusion, basis?, nextStep?} + metrics + findings + details
 * + proposal? + evidence + artifacts。
 */
export function normalizeReportDocument(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  if (raw.schemaVersion !== REPORT_DOCUMENT_SCHEMA_VERSION) return null
  const taskId = boundedId(raw.taskId)
  const workspaceKey = boundedString(raw.workspaceKey, 128)
  const title = boundedString(raw.title, REPORT_LIMITS.MAX_TITLE_CHARS)
  const status = REPORT_STATUSES.includes(raw.status) ? raw.status : ''
  if (!taskId || !workspaceKey || !title || !status) return null

  const dateish = value => (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value) ? value : '')
  const generatedAt = dateish(raw.generatedAt)
  const dataAsOf = dateish(raw.dataAsOf)
  if (!generatedAt || !dataAsOf) return null

  const summaryRaw = raw.summary && typeof raw.summary === 'object' && !Array.isArray(raw.summary) ? raw.summary : null
  if (!summaryRaw) return null
  const conclusion = boundedString(summaryRaw.conclusion, REPORT_LIMITS.MAX_SUMMARY_CHARS)
  if (!conclusion) return null
  const summary = { conclusion }
  const basis = boundedString(summaryRaw.basis, REPORT_LIMITS.MAX_SUMMARY_CHARS)
  if (basis) summary.basis = basis
  const nextStep = boundedString(summaryRaw.nextStep, REPORT_LIMITS.MAX_SUMMARY_CHARS)
  if (nextStep) summary.nextStep = nextStep

  const metrics = boundedList(raw.metrics, REPORT_LIMITS.MAX_METRICS, normalizeMetric)
  const findings = boundedList(raw.findings, REPORT_LIMITS.MAX_FINDINGS, normalizeFinding)
  const details = boundedList(raw.details, REPORT_LIMITS.MAX_DETAILS, normalizeDetailBlock)
  const proposal = normalizeProposal(raw.proposal)
  const evidence = boundedList(raw.evidence, REPORT_LIMITS.MAX_EVIDENCE, normalizeEvidence)
  const artifacts = boundedList(
    raw.artifacts,
    REPORT_LIMITS.MAX_ARTIFACTS,
    item => (item && typeof item === 'object' && !Array.isArray(item)
      ? (() => {
          const id = boundedId(item.id)
          const name = boundedString(item.name, 200)
          if (!id || !name) return null
          const entry = { id, name }
          const kind = boundedString(item.kind, 32)
          if (kind) entry.kind = kind
          return entry
        })()
      : null),
  )

  const doc = {
    schemaVersion: REPORT_DOCUMENT_SCHEMA_VERSION,
    taskId,
    workspaceKey,
    title,
    status,
    generatedAt,
    dataAsOf,
    summary,
    metrics,
    findings,
    details,
    evidence,
    artifacts,
  }
  if (proposal) doc.proposal = proposal
  return doc
}

/**
 * 报告自洽性校验：findings.evidenceRefs 必须能落到 evidence 条目；
 * 悬空引用返回错误列表（渲染层据此降级隐藏"定位"入口，而不是崩溃）。
 */
export function validateReportEvidenceRefs(doc) {
  const normalized = doc && typeof doc === 'object' ? doc : null
  if (!normalized) return ['report:missing']
  const evidenceIds = new Set(
    Array.isArray(normalized.evidence) ? normalized.evidence.map(entry => entry?.id).filter(Boolean) : [],
  )
  const errors = []
  const findings = Array.isArray(normalized.findings) ? normalized.findings : []
  for (const finding of findings) {
    for (const ref of finding?.evidenceRefs || []) {
      if (!evidenceIds.has(ref)) errors.push(`finding:${finding.id}:evidence-ref:${ref}`)
    }
  }
  return errors
}

/**
 * 证据定位能力投影（报告视图"定位页面"按钮形态）：
 * anchor → 宿主蒙板；selector → 弱定位；deeplink → 仅深链接。
 */
export function evidenceLocateLevels(doc) {
  const normalized = doc && typeof doc === 'object' ? doc : null
  const evidence = Array.isArray(normalized?.evidence) ? normalized.evidence : []
  const out = new Map()
  for (const entry of evidence) {
    if (entry?.id) out.set(entry.id, targetRefLocateLevel(entry.targetRef))
  }
  return out
}
