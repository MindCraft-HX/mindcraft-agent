function emptySummary() {
  return {
    total: 0,
    completed: 0,
    inProgress: 0,
    pending: 0,
    skipped: 0,
    failed: 0,
    cancelled: 0,
  }
}

function emptyResult() {
  return {
    isValid: false,
    explanation: '',
    steps: [],
    summary: emptySummary(),
  }
}

function normalizeStepStatus(status) {
  const raw = String(status || '').trim().toLowerCase()
  if (raw === 'completed' || raw === 'done') return 'completed'
  if (raw === 'in_progress' || raw === 'running' || raw === 'active') return 'in_progress'
  if (raw === 'skipped') return 'skipped'
  if (raw === 'failed' || raw === 'error') return 'failed'
  if (raw === 'cancelled' || raw === 'canceled' || raw === 'deleted') return 'cancelled'
  return 'pending'
}

export function parseUpdatePlanPayload(raw) {
  if (!raw || typeof raw !== 'string') return emptyResult()

  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch (_) {
    return emptyResult()
  }

  const obj = (
    parsed
    && typeof parsed === 'object'
    && !Array.isArray(parsed)
    && parsed.input
    && typeof parsed.input === 'object'
    && !Array.isArray(parsed.plan)
  )
    ? { ...parsed.input, ...parsed }
    : parsed

  const plan = Array.isArray(obj?.plan) ? obj.plan : []
  const steps = plan
    .map((item, index) => ({
      id: item?.id || `plan-step-${index}`,
      step: String(item?.step || item?.title || item?.content || '').trim(),
      status: normalizeStepStatus(item?.status),
    }))
    .filter(item => item.step)

  const summary = steps.reduce((acc, item) => {
    acc.total += 1
    if (item.status === 'completed') acc.completed += 1
    else if (item.status === 'in_progress') acc.inProgress += 1
    else if (item.status === 'skipped') acc.skipped += 1
    else if (item.status === 'failed') acc.failed += 1
    else if (item.status === 'cancelled') acc.cancelled += 1
    else acc.pending += 1
    return acc
  }, emptySummary())

  const explanation = String(obj?.explanation || '').trim()

  return {
    isValid: steps.length > 0 || Boolean(explanation),
    explanation,
    steps,
    summary,
  }
}
