/**
 * Shared model-pill display helpers.
 *
 * Model ids stay provider-owned data; these helpers only normalize how an id is shown in
 * the shared status bar and model palette (and how reasoning-effort ids map to i18n keys).
 */

export const EFFORT_LABEL_KEYS = Object.freeze({
  minimal: 'slashCmd.effortMinimal',
  low: 'slashCmd.effortLow',
  medium: 'slashCmd.effortMedium',
  high: 'slashCmd.effortHigh',
  xhigh: 'slashCmd.effortXHigh',
  max: 'slashCmd.effortMax',
  ultra: 'slashCmd.effortUltra',
})

/** Label key for a reasoning-effort id, falling back to the caller's own key/name. */
export function effortLabelKey(id, fallback = '') {
  const key = String(id ?? '').trim().toLowerCase()
  return EFFORT_LABEL_KEYS[key] || fallback || ''
}

const DATE_SUFFIX_RE = /-20\d{6}/
const MAX_SHORT_LENGTH = 20

/**
 * Short display name for a model id:
 *   trim → strip a leading provider prefix (`*-` / `*_`) → cut at a `-YYYYMMDD` date suffix →
 *   otherwise cap long ids at 20 characters. Preview ids keep their suffix when the base name fits.
 */
export function shortModelName(model) {
  const raw = String(model ?? '').trim()
  if (!raw) return ''
  const name = raw.replace(/^claude[-_]/i, '')
  const dateMatch = DATE_SUFFIX_RE.exec(name)
  if (dateMatch && dateMatch.index > 0) return name.slice(0, dateMatch.index)
  const base = name.endsWith('-preview') ? name.slice(0, -'-preview'.length) : name
  if (base.length > MAX_SHORT_LENGTH) return name.slice(0, MAX_SHORT_LENGTH)
  return name
}
