'use strict'

/** Windows environment keys are case-insensitive; scrub every spelling before account login/use. */
function omitEnvironmentKeys(env = {}, keys = []) {
  const blocked = new Set(keys.map(key => String(key).toLowerCase()))
  return Object.fromEntries(Object.entries(env || {}).filter(([key]) => !blocked.has(String(key).toLowerCase())))
}

function setEnvironmentKey(env, key, value) {
  const cleaned = omitEnvironmentKeys(env, [key])
  if (value !== undefined && value !== null && String(value) !== '') cleaned[key] = String(value)
  return cleaned
}

module.exports = { omitEnvironmentKeys, setEnvironmentKey }
