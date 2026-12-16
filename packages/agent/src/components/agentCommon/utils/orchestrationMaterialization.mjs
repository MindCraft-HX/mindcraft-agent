export function ensureCliAgentProjectForOrchestration({
  cwd = '',
  findExisting,
  createAndActivate,
} = {}) {
  const normalizedCwd = String(cwd || '').trim()
  const existing = normalizedCwd ? findExisting?.(normalizedCwd) : null
  if (existing) return { project: existing, created: false }
  if (!normalizedCwd || typeof createAndActivate !== 'function') {
    return { project: null, created: false }
  }
  const project = createAndActivate(normalizedCwd) || null
  return { project, created: Boolean(project) }
}
