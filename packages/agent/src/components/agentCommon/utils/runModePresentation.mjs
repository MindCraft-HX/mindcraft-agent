const RUN_MODE_DEFINITIONS = Object.freeze({
  auto: Object.freeze({ rank: 0, labelKey: 'agent.runModeAuto' }),
  acceptEdits: Object.freeze({
    rank: 1,
    labelKey: 'agent.runModeEditAutomatically',
    descriptionKey: 'agent.runModeAcceptEditsDesc',
  }),
  ask: Object.freeze({ rank: 2, labelKey: 'agent.runModeAskBeforeEdits' }),
  readOnly: Object.freeze({
    rank: 3,
    labelKey: 'agent.runModeReadonly',
    descriptionKey: 'settings.sandbox.readOnlyDesc',
  }),
  plan: Object.freeze({ rank: 4, labelKey: 'agent.runModePlanMode' }),
})

/**
 * Shared presentation semantics for provider-owned run/permission mode ids.
 * Provider adapters keep their persisted and transport values; this module only
 * supplies localized labels, optional short explanations and deterministic order.
 */
export function presentRunMode(rawMode, { requireLabel = false } = {}) {
  const mode = typeof rawMode === 'string' ? { id: rawMode } : rawMode
  if (!mode || typeof mode !== 'object') return null
  const id = typeof mode.id === 'string' ? mode.id.trim() : ''
  if (!id) return null
  const definition = RUN_MODE_DEFINITIONS[mode.semantic]
  const labelKey = definition?.labelKey || mode.labelKey || ''
  if (!labelKey) {
    if (requireLabel) throw new Error(`Run mode ${id} requires a shared semantic or labelKey`)
    // Runtime-native ids and names must never become user-facing fallback copy.
    return null
  }
  return {
    ...mode,
    id,
    labelKey,
    ...(definition?.descriptionKey && !mode.descriptionKey
      ? { descriptionKey: definition.descriptionKey }
      : {}),
  }
}

export function presentRunModes(rawModes, options = {}) {
  if (!Array.isArray(rawModes)) return []
  return rawModes
    .map(mode => presentRunMode(mode, options))
    .filter(Boolean)
    .map((mode, index) => ({ mode, index }))
    .sort((a, b) => {
      const aRank = RUN_MODE_DEFINITIONS[a.mode.semantic]?.rank ?? Number.MAX_SAFE_INTEGER
      const bRank = RUN_MODE_DEFINITIONS[b.mode.semantic]?.rank ?? Number.MAX_SAFE_INTEGER
      return aRank - bRank || a.index - b.index
    })
    .map(entry => entry.mode)
}

export function autoRunMode(modes) {
  return (Array.isArray(modes) ? modes : []).find(mode => mode.semantic === 'auto') || null
}
